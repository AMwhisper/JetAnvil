"""Run real visualization children on ephemeral Linux loopback ports."""
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import threading
import time

import pytest

SDK = Path(__file__).resolve().parents[2] / "python/visualization"
sys.path.insert(0, str(SDK))
import jetanvil_viz as viz
from jetanvil_viz import _child, _wire
sys.path.pop(0)


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get(s, path="/api/snapshot", method="GET", host=None):
    client = http.client.HTTPConnection("127.0.0.1", s.port, timeout=2)
    try:
        client.request(method, path, headers={"Host": host} if host else {})
        res = client.getresponse()
        assert res.getheader("Cache-Control") == "no-store"
        return res.status, res.read()
    finally:
        client.close()


def wait(predicate, timeout=3):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.02)
    pytest.fail("Timed out waiting for a visualization state transition")


def latest(s):
    data = json.loads(get(s)[1])
    assert data["session"] == s.session_id
    return {row["stream"]: row for row in data["samples"]}


def test_sessions_and_read_only_routes():
    with viz.start(port=port()) as a, viz.start(port=port()) as b:
        assert a.active and b.active and a.session_id != b.session_id
        assert os.getpgid(a._proc.pid) == os.getpgrp()
        assert a.value("fps", 6, label="<img onerror=alert(1)>", unit="Hz")
        assert b.value("fps", 12)
        wait(lambda: latest(a) and latest(b))
        assert latest(a)["fps"]["value"] == 6
        assert latest(b)["fps"]["value"] == 12
        assert get(a, "/", "HEAD", "127.0.0.1:15000") == (200, b"")
        assert b"Live values" in get(a, "/")[1]
        assert b"textContent" in get(a, "/view.js")[1]
        assert b"color-scheme" in get(a, "/view.css")[1]
        assert get(a, "/../_child.py")[0] == 404
        assert get(a, method="POST")[0] == 405
        assert get(a, host="untrusted.invalid")[0] == 403
        a.close()
        assert a._proc.returncode == 0
        assert not a.active and not a.value("x", 0)
        assert b.active
        with viz.start(port=a.port) as restarted:
            assert restarted.active and not latest(restarted)
    assert not a.error and not b.error


def test_bad_input_does_not_poison_transport():
    with viz.start(port=port()) as s:
        assert s.value("count", 10)
        for value in (2**53, False, object(), -2**53):
            assert not s.value("count", value)
        for label in ("", "图" * 45, "\ud800", "line\nbreak"):
            assert not s.value("bad", 1, label=label)
        assert not s.value("count", 0, unit="ms")
        assert s.value("count", float("nan"))
        wait(lambda: latest(s).get("count", {}).get("seq") == 1)
        assert latest(s)["count"]["value"] is None
        for i in range(63):
            assert s.value("x" + str(i), i)
        assert not s.value("extra", 65)
        assert s.value("count", 12)
        wait(lambda: latest(s)["count"]["value"] == 12)
    assert not s.error


def test_port_collision_and_unexpected_exit():
    with viz.start(port=port()) as s:
        with viz.start(port=s.port) as conflict:
            assert conflict.error and not conflict.active and not conflict.value("d", 0)
        assert get(s)[0] == 200
        s._proc.kill()
        wait(lambda: s.error)
        assert not s.value("fps", 42)
    assert s._proc.returncode == -signal.SIGKILL


def test_nonreading_child_and_bounded_shutdown():
    with viz.start(port=port()) as s:
        os.kill(s._proc.pid, signal.SIGSTOP)
        try:
            before = time.monotonic()
            assert s.value("counter", 1000)
            s.close()
            assert time.monotonic() - before < 3
            assert s._proc.returncode is not None
        finally:
            if s._proc.poll() is None:
                s._proc.kill()
                s._proc.wait(3)


def test_forked_worker_cannot_own_or_retain_the_service():
    with viz.start(port=port()) as s:
        r, w = os.pipe()
        pid = os.fork()
        if pid == 0:
            os.close(w)
            ok = not s.active and not s.value("worker", 4) and s._link.closed
            s.close()
            os.read(r, 1)
            os._exit(0 if ok else 1)
        os.close(r)
        try:
            assert s.value("parent", 2)
            wait(lambda: latest(s))
            s.close()
            assert not s.error and s._proc.returncode == 0
        finally:
            os.close(w)
            assert os.waitpid(pid, 0)[1] == 0


def test_interrupt_closes_cleanly_while_draining():
    script = """
import os, signal, sys
sys.path.insert(0, sys.argv[1])
import jetanvil_viz as viz
s = viz.start(port=int(sys.argv[2]))
assert s.active
try:
    with s:
        assert s.value("final", 7)
        os.killpg(os.getpgrp(), signal.SIGINT)
except KeyboardInterrupt:
    assert s._proc.returncode == 0 and not s.error
else:
    raise AssertionError("expected interrupt")
"""
    result = subprocess.run([sys.executable, "-I", "-c", script, str(SDK), str(port())],
                            capture_output=True, start_new_session=True, timeout=8, text=True)
    assert result.returncode == 0, result.stderr


def test_collect_accepts_final_sample_and_close_before_preview_eof():
    from concurrent.futures import ThreadPoolExecutor

    a, b = socket.socketpair()
    c, d = socket.socketpair()
    with a, b, c, d, ThreadPoolExecutor(1) as pool:
        pub = _wire.Link(a, c, "4" * 32, previews=())
        child = _wire.Link(b, d, previews=())
        future = pool.submit(child.handshake)
        pub.handshake()
        future.result()
        fields = dict(v=1, session=pub.session, payload_length=0)
        pub.send("control", dict(fields, type="sample", stream="count", label="Total",
                                 t_us=10, seq=0, unit="", value=85))
        pub.send("control", dict(fields, type="close", reason="done"))
        samples = _child.Samples()
        assert _child.collect(child, os.getppid(), samples)
        assert samples.snapshot()[0][0]["value"] == 85


def test_publisher_worker_start_failure_is_nonfatal(monkeypatch):
    def reject(_):
        raise RuntimeError("No thread available")

    monkeypatch.setattr(threading.Thread, "start", reject)
    with viz.start(port=port()) as s:
        assert s.error and not s.active and not s.value("x", 0)
    s.close()
    assert s._proc.returncode is not None


def test_missing_interpreter(monkeypatch):
    monkeypatch.setattr(sys, "executable", None)
    with viz.start(port=port()) as s:
        assert not s.active and s.error and s._proc is None


def test_publisher_offers_latest_while_writer_is_paused(monkeypatch):
    writing, release = threading.Event(), threading.Event()
    send = _wire.Link.send

    def pause(link, channel, h, payload=b""):
        if h["type"] == "sample":
            writing.set()
            assert release.wait(5)
        return send(link, channel, h, payload)

    monkeypatch.setattr(_wire.Link, "send", pause)
    with viz.start(port=port()) as s:
        try:
            assert s.value("counter", 0) and writing.wait(3)
            for n in range(1, 1001):
                assert s.value("counter", n)
            assert len(s._pending) == 1 and s.dropped == 999
        finally:
            release.set()
        wait(lambda: latest(s).get("counter", {}).get("value") == 1000)
    assert not s.error


def watch(s, status=200):
    client = http.client.HTTPConnection("127.0.0.1", s.port, timeout=3)
    client.request("GET", "/stream.mjpg")
    response = client.getresponse()
    assert response.status == status
    if status == 200:
        assert response.getheader("Cross-Origin-Resource-Policy") == "same-origin"
    return response


def part(response):
    assert response.readline().strip() == b"--ja-frame"
    assert response.readline().strip() == b"Content-Type: image/jpeg"
    size = int(response.readline().split(b":")[1])
    assert not response.readline().strip()
    data = response.read(size)
    assert response.read(2) == b"\r\n"
    return data


def test_watch_limits_and_retirement():
    with viz.start(port=port()) as s:
        assert get(s, "/stream.mjpg")[0] == 404
        assert not s.image(None)
    with viz.start(port=port(), preview=True) as s:
        assert not s.value("video", 1)
        assert not s.image(None) and not s.image_error
        assert get(s, "/stream.mjpg", host="other.invalid")[0] == 403
        with watch(s) as a, watch(s), watch(s), watch(s, 503):
            wait(lambda: s._encoder.enabled)
            assert s.value("demo", 7)
            wait(lambda: latest(s))
            s.close()
            assert a.read() == b""
        assert not s.error and s._proc.returncode == 0


def test_demand_changes_and_preview_loss_preserve_values():
    with viz.start(port=port(), preview=True) as s:
        with watch(s):
            wait(lambda: s._encoder.enabled)
        wait(lambda: not s._encoder.enabled)
        with watch(s):
            wait(lambda: s._encoder.enabled)
            s._encoder.lane.abort()
            wait(lambda: json.loads(get(s)[1])["preview"] == "ended")
        with watch(s, 503):
            assert s.value("x", 3)
            wait(lambda: latest(s))
    assert not s.error


def test_real_jpeg_noncontiguous_and_shared():
    np = pytest.importorskip("numpy")
    cv2 = pytest.importorskip("cv2")
    with viz.start(port=port(), preview=True) as s, watch(s) as a, watch(s) as b:
        wait(lambda: s._encoder.enabled)
        for invalid in (None, np.zeros((8, 8)), np.zeros((8, 8, 4), np.uint8),
                        np.zeros((4097, 3), np.uint8), np.zeros((0, 2), np.uint8)):
            assert not s.image(invalid) and s.image_error
        data = np.full((20, 32, 3), 123, np.uint8)
        assert s.image(data[:, ::2])
        data.fill(0)
        assert not s.image(data)
        first = part(a)
        assert first == part(b)
        frame = cv2.imdecode(np.frombuffer(first, np.uint8), cv2.IMREAD_COLOR)
        assert frame.shape == (20, 16, 3) and abs(frame.mean() - 123) < 2
        wait(lambda: s.image(data[:, :, 0]))
        assert part(b) != first
    assert not s.error


def test_missing_encoder_preserves_values(monkeypatch):
    np = pytest.importorskip("numpy")
    monkeypatch.setitem(sys.modules, "cv2", None)
    with viz.start(port=port(), preview=True) as s, watch(s):
        wait(lambda: s.image(np.zeros((3, 3), np.uint8)))
        wait(lambda: s.image_error)
        assert not s.image(None) and s.value("x", 42)
        wait(lambda: latest(s))
        wait(lambda: json.loads(get(s)[1])["preview"] == "ended")
    assert not s.error


def test_stuck_encoder_never_blocks_shutdown_or_process_exit():
    script = """
import http.client, sys, threading, time
sys.path.insert(0, sys.argv[1])
from jetanvil_viz import start, _preview
busy = threading.Event()
def hang(frame):
    busy.set()
    threading.Event().wait()
_preview._jpeg = hang
with start(port=int(sys.argv[2]), preview=True) as s:
    client = http.client.HTTPConnection("127.0.0.1", s.port, timeout=2)
    client.request("GET", "/stream.mjpg")
    response = client.getresponse()
    assert response.status == 200
    deadline = time.monotonic() + 2
    while not s._encoder.enabled and time.monotonic() < deadline:
        time.sleep(.01)
    assert s._encoder.enabled
    with s._encoder.condition:
        s._encoder.pending = (0, 0, None)
        s._encoder.condition.notify()
    assert busy.wait(2)
    assert s.value("still_alive", 1)
assert not s.error and s._proc.returncode == 0
"""
    result = subprocess.run([sys.executable, "-I", "-c", script, str(SDK), str(port())],
                            capture_output=True, timeout=6, text=True)
    assert result.returncode == 0, result.stderr


def test_slow_viewer_does_not_hold_up_others(monkeypatch):
    from jetanvil_viz import _preview

    monkeypatch.setattr(_preview, "_jpeg", lambda item: b"\xff\xd8" + bytes([item]) * 3_000_000)
    with viz.start(port=port(), preview=True) as s, watch(s), watch(s) as fast:
        wait(lambda: s._encoder.enabled)
        for n in range(4):
            with s._encoder.condition:
                s._encoder.pending = (n, n, n)
                s._encoder.condition.notify()
            assert part(fast)[-1] == n
            assert s.value("received", n)
            wait(lambda: latest(s).get("received", {}).get("value") == n)
    assert not s.error


def test_partial_reverse_message_only_disables_video(monkeypatch):
    def broken(_):
        raise _wire.ProtocolError("truncated")

    monkeypatch.setattr(_wire.Link, "read_demand", broken)
    with viz.start(port=port(), preview=True) as s, watch(s):
        wait(lambda: s.image_error)
        assert s.value("ok", 1)
        wait(lambda: latest(s))
    assert not s.error


def test_cross_site_navigation_and_stale_subscriber():
    with viz.start(port=port(), preview=True) as s:
        for path, status in (("/", 200), ("/stream.mjpg", 403), ("/stream.mjpg?session=old", 404)):
            client = http.client.HTTPConnection("127.0.0.1", s.port, timeout=2)
            client.request("GET", path, headers={"Sec-Fetch-Site": "cross-site"})
            with client.getresponse() as res:
                assert res.status == status
            client.close()


def test_preview_timeout_does_not_retire_control():
    from concurrent.futures import ThreadPoolExecutor

    a, b = socket.socketpair()
    c, d = socket.socketpair()
    with a, b, c, d, ThreadPoolExecutor(1) as pool:
        pub = _wire.Link(a, c, "4" * 32)
        child = _wire.Link(b, d)
        future = pool.submit(child.handshake)
        pub.handshake()
        future.result()
        lane = child.preview_lane()
        d.settimeout(.05)
        c.sendall(b"\x00\x00")
        with pytest.raises(TimeoutError):
            lane.receive("preview")
        assert lane.closed and child.active
        b.sendall(b"\x00\x00")
        b.shutdown(socket.SHUT_WR)
        with pytest.raises(_wire.ProtocolError, match="truncated"):
            pub.read_demand()
        fields = dict(v=1, session=pub.session, payload_length=0)
        pub.send("control", dict(fields, type="sample", stream="x", label="X",
                                 t_us=1, seq=0, unit="", value=23))
        pub.send("control", dict(fields, type="close", reason="done"))
        assert child.receive("control")[0]["value"] == 23
        assert child.receive("control")[0]["type"] == "close"


def test_no_numpy_and_oversize_frame(monkeypatch):
    from jetanvil_viz import _preview
    with viz.start(port=port(), preview=True) as s, watch(s):
        wait(lambda: s._encoder.enabled)
        monkeypatch.setitem(sys.modules, "numpy", None)
        assert not s.image(None) and "NumPy" in s.image_error
        monkeypatch.setattr(_preview, "_jpeg", lambda frame: None)
        with s._encoder.condition:
            s._encoder.pending = (0, 0, None)
            s._encoder.condition.notify()
        wait(lambda: s.images_dropped)
        assert "4 MiB" in s.image_error and s.active


def test_history_and_expiry():
    ms = 0
    samples = _child.Samples(clock=lambda: ms * 1_000_000)
    for value in (1, None, 2):
        samples.publish({"value": value, "stream": "x"})
        ms += 50
    assert samples.snapshot(["x"])[1]["x"] == [(50, 2, True)]
    ms = 250
    samples.publish({"value": None, "stream": "x"})
    ms = 4000
    samples.publish({"value": 0, "stream": "x"})
    assert samples.snapshot(["x"])[1]["x"] == [(3900, 2, True), (3750, None, True), (0, 0, False)]
    ms = 64000
    rows, history = samples.snapshot(["x"])
    assert rows[0]["age_ms"] == 60000 and not history["x"]
    for i in range(450):
        samples.publish({"value": i, "stream": "x"})
        ms += 200
    assert len(samples._history["x"]) == 300
    assert len(samples.snapshot(["x"])[1]["x"]) == 299


def test_history_query_scope_and_limits():
    with viz.start(port=port()) as s:
        for i in range(5):
            assert s.value("x" + str(i), -1.7e308)
        wait(lambda: len(latest(s)) == 5)
        assert not json.loads(get(s)[1])["history"]
        path = f"/api/snapshot?session={s.session_id}&history="
        for bad in ("", "x1,x1", "x1,", "x1&x2", "X", "x0,x1,x2,x3,x4"):
            assert get(s, path + bad)[0] == 400
        assert get(s, path + "unknown")[0] == 404
        assert get(s, path.replace(s.session_id, "0" * 32) + "x0")[0] == 409
        data = json.loads(get(s, path + "x0,x1,x2,x3")[1])
        assert len(data["history"]) == 4
        assert data["history"]["x0"][0][1:] == [-1.7e308, False]
        assert data["samples"][0]["age_ms"] >= 0


def test_snapshot_budget_at_capacity():
    ms = 0
    samples = _child.Samples(clock=lambda: ms * 1_000_000)
    keys = ["s" * 62 + f"{index:02}" for index in range(64)]
    for key in keys:
        count = 300 if key in keys[:4] else 1
        for i in range(count):
            ms = i * 200 if count > 1 else 59800
            h = dict(v=1, session="f" * 32, type="sample", payload_length=0, stream=key,
                     label="🎵" * 32, unit="°" * 16, value=-1.7976931348623157e308,
                     t_us=_wire.MAX_INT, seq=_wire.MAX_INT)
            _wire.validate(h)
            samples.publish(h)
    rows, history = samples.snapshot(keys[:4])
    assert all(len(points) == 300 for points in history.values())
    payload = dict(session="f" * 32, preview="ready", samples=rows, history=history)
    assert len(json.dumps(payload, ensure_ascii=False).encode()) < 131072
