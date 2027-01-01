"""Run real visualization children on ephemeral Linux loopback ports."""
import http.client
import io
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
from jetanvil_viz import _child, _session, _wire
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


def test_titles_and_device_ports(monkeypatch):
    monkeypatch.delattr(sys.modules["__main__"], "__file__", raising=False)
    title = "图" * 42 + "ab"
    with viz.start(port=port(), title=title) as a, viz.start(port=port()) as b:
        for session, expected in ((a, title), (b, "")):
            data = json.loads(get(session, host="127.0.0.1:15000")[1])
            assert (data["title"], data["port"]) == (expected, session.port)
    # A full-width space comes with many Chinese names. A name needs something to see, though.
    assert _session._name_ok("电机\u3000温度") and _session._name_ok("🛠️")
    for invisible in ("\u3000", "\u200b", "\ufe0f", "\u200d\ufe0f"):
        assert not _session._name_ok(invisible)
    for bad in ("", "  ", "a\nb", "x\x7f", "\ud800", title + "c", "a\u0085b", "ab\u202ec"):
        with pytest.raises(ValueError):
            viz.start(port=port(), title=bad)


def test_run_title_uses_the_verified_link_for_the_pinned_entry(tmp_path, monkeypatch):
    deployment = tmp_path / ".jetanvil/projects/3f0c/default"
    entry = deployment / "releases" / ("a" * 64) / "files/src/main.py"
    entry.parent.mkdir(parents=True)
    entry.touch()
    alias = tmp_path / "JetAnvil/Autoaim_2026"
    alias.parent.mkdir()
    current = deployment / "current"
    current.symlink_to(entry.parents[1])
    alias.symlink_to(current)
    assert _session._project_title(entry, tmp_path) == ""
    receipt = deployment / ".jetanvil-link.json"

    def record():
        info = alias.lstat()
        identity = [info.st_dev, info.st_ino, info.st_ctime_ns]
        receipt.write_text(json.dumps(dict(name=alias.name, identity=identity)))

    record()
    # The running process keeps its original directory even if another version goes live.
    current.unlink()
    other = deployment / "releases" / ("b" * 64) / "files"
    other.mkdir(parents=True)
    current.symlink_to(other)
    monkeypatch.setenv("HOME", str(tmp_path))
    fd = os.open(entry.parent, os.O_DIRECTORY)
    try:
        monkeypatch.setattr(sys.modules["__main__"], "__file__", f"/proc/self/fd/{fd}/main.py", raising=False)
        with viz.start(port=port()) as s:
            snapshot = get(s)[1]
            assert json.loads(snapshot)["title"] == alias.name
            assert str(tmp_path).encode() not in snapshot
    finally:
        os.close(fd)
    alias.rename(alias.with_suffix(".old"))
    alias.symlink_to(current)
    assert _session._project_title(entry, tmp_path) == ""  # New link, old identity.
    alias.unlink()
    alias.symlink_to(other)
    record()
    assert _session._project_title(entry, tmp_path) == ""  # Matching identity, wrong target.


def test_project_title_fallbacks(tmp_path):
    home = tmp_path / "private"
    custom = home / "JetAnvil/comm_node/releases" / ("a" * 64) / "files/src/main.py"
    custom.parent.mkdir(parents=True)
    custom.touch()
    assert _session._project_title(custom, home) == "comm_node"
    (home / ".git").mkdir()
    for entry in (home / "main.py", tmp_path / "main.py"):
        entry.touch()
        assert _session._project_title(entry, home) == ""
    project = home / "desktop"
    script = project / "src/tools/sub/main.py"
    script.parent.mkdir(parents=True)
    script.touch()
    assert _session._project_title(script, home) == "sub"
    (project / "requirements.txt").touch()
    assert _session._project_title(script, home) == "desktop"
    deeper = script.parent / "nested/main.py"
    deeper.parent.mkdir()
    deeper.touch()
    assert _session._project_title(deeper, home) == "nested"
    # A home folder on another disk is reached through a link. Its real folder names the owner as well.
    link = tmp_path / "home"
    link.symlink_to(home)
    assert _session._project_title(home / "main.py", link) == ""
    assert _session._project_title(deeper, link) == "nested"
    command = home / "tools/bin/lens-view"
    command.parent.mkdir(parents=True)
    command.touch()
    assert _session._project_title(command, home) == "lens-view"


def test_original_names_and_stable_metadata():
    name = "电机 温度"
    longest = "é" * 64
    with viz.start(port=port()) as s:
        assert s.value("fps_2", 1, label="FPS", unit="Hz")
        assert s.value("fps_2", 2)
        assert not s.value("fps_2", 3, unit="")
        assert not s.value("fps_2", 3, label="Rate")
        assert s.value("fps_2", 4, unit="Hz")
        assert s.value(name, 10) and s.value("FPS", 30) and s.value(longest, 42)
        for bad in ("", "  ", "A\nB", "\ud800", longest + "a"):
            assert not s.value(bad, 1, label="Valid")
        wait(lambda: len(latest(s)) == 4)
        rows = latest(s)
        fps = rows.pop("fps_2")
        assert (fps["label"], fps["unit"], fps["seq"], fps["value"]) == ("FPS", "Hz", 2, 4)
        assert {row["label"] for row in rows.values()} == {name, "FPS", longest}
        generated = next(key for key, row in rows.items() if row["label"] == name)
        # A literal name matching the generated ID must never merge streams, in either order.
        assert not s.value(generated, 20, label=name)
        assert s.value(name, 21)
        wait(lambda: latest(s)[generated]["value"] == 21)
    with viz.start(port=port()) as s:
        assert s.value(generated, 22, label=name)
        assert not s.value(name, 23)
        wait(lambda: latest(s))
        assert latest(s)[generated]["value"] == 22


def test_numpy_scalar_samples(capsys):
    np = pytest.importorskip("numpy")
    with viz.start(port=port()) as s:
        for invalid in (np.array([2]), np.array(2), np.bool_(True), np.datetime64("2020-01-01"),
                        np.timedelta64(3, "ns"), np.complex64(3), np.uint64(2**53)):
            assert not s.value("bad", invalid)
        warning, = capsys.readouterr().err.splitlines()
        assert "item()" in warning
        values = [np.int32(-2), np.uint64(2**53 - 1), np.float16(1.5), np.float32(2.5),
                  np.float64(-4.5), np.longdouble(5.5), np.float32(np.nan), np.float64(np.inf)]
        for i, value in enumerate(values):
            assert s.value(f"x{i}", value)
        wait(lambda: len(latest(s)) == len(values))
        rows = latest(s)
        assert [rows[f"x{i}"]["value"] for i in range(len(values))] == [
            -2, 2**53 - 1, 1.5, 2.5, -4.5, 5.5, None, None]


def test_rejections_warn_once_per_stream_and_tolerate_closed_stderr(capsys, monkeypatch):
    with viz.start(port=port()) as s:
        for name in ("one", "two"):
            assert not s.value(name, True)
            assert not s.value(name, 1j)
            assert s.value(name, None)
        warnings = capsys.readouterr().err.splitlines()
        assert len(warnings) == 2 and all("int(" in line for line in warnings)
        closed = io.StringIO()
        closed.close()
        with monkeypatch.context() as mp:
            mp.setattr(sys, "stderr", closed)
            assert not s.value("three", object())
        assert s.value("three", 0)
        with monkeypatch.context() as mp:
            mp.setattr(sys, "stderr", None)
            assert not s.value("four", object())
        assert not capsys.readouterr().out


def test_bad_input_does_not_poison_transport(capsys):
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
        assert "float(x)" in capsys.readouterr().err
        for i in range(100):
            assert not s.value(f"extra-{i}", 65)
        assert len(capsys.readouterr().err.splitlines()) == 1
        assert s.value("count", 12)
        wait(lambda: latest(s)["count"]["value"] == 12)
    assert not s.error


def test_port_collision_and_unexpected_exit(capsys):
    with viz.start(port=port()) as s:
        with viz.start(port=s.port) as conflict:
            assert conflict.error and not conflict.active and not conflict.value("d", 0)
            assert "already in use" in conflict.error
            warning, = capsys.readouterr().err.splitlines()
            assert str(s.port) in warning and "already in use" in warning
        assert get(s)[0] == 200
        s._proc.kill()
        wait(lambda: s.error)
        assert not s.value("fps", 42)
    assert s._proc.returncode == -signal.SIGKILL


def test_restart_right_after_a_crash():
    number = port()
    code = ("import sys, time; sys.path.insert(0, sys.argv[1]); import jetanvil_viz as viz\n"
            "s = viz.start(port=int(sys.argv[2]))\nprint(s.active, flush=True); time.sleep(20)")
    with subprocess.Popen([sys.executable, "-B", "-c", code, str(SDK), str(number)], stdout=subprocess.PIPE,
                          text=True) as crashed:
        try:
            assert crashed.stdout.readline() == "True\n"
        finally:
            crashed.kill()
    # The service of the crashed run still holds the port for some 50 ms.
    with viz.start(port=number) as s:
        assert s.active, s.error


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


def test_watch_limits_and_retirement(capsys):
    with viz.start(port=port()) as s:
        assert get(s, "/stream.mjpg")[0] == 404
        assert not s.image(None)
        assert s.value("video", 1)
        wait(lambda: "video" in latest(s))
    with viz.start(port=port(), preview=True) as s:
        assert s.value("video", 1)
        wait(lambda: latest(s))
        sample, = latest(s).values()
        assert sample["stream"] != "video" and sample["label"] == "video"
        assert not s.image(None) and not s.image_error
        assert not capsys.readouterr().err
        assert get(s, "/stream.mjpg", host="other.invalid")[0] == 403
        with watch(s) as a, watch(s), watch(s), watch(s, 503):
            wait(lambda: s._encoder.enabled)
            assert s.value("demo", 7)
            wait(lambda: "demo" in latest(s))
            s.close()
            assert a.read() == b""
        assert not s.error and s._proc.returncode == 0


def test_preview_cadence_accommodates_camera_jitter():
    from jetanvil_viz._preview import _next_frame

    planned = accepted = 0
    for now in range(0, 10_000_000_000, 33_000_000):
        if now >= planned:
            planned = _next_frame(planned, now)
            assert planned >= now + 50_000_000
            accepted += 1
    assert accepted == 100
    later = planned + 3_000_000_000
    assert _next_frame(planned, later) == later + 100_000_000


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


def test_real_jpeg_noncontiguous_and_shared(capsys):
    np = pytest.importorskip("numpy")
    cv2 = pytest.importorskip("cv2")
    with viz.start(port=port(), preview=True) as s, watch(s) as a, watch(s) as b:
        wait(lambda: s._encoder.enabled)
        for invalid in (None, np.zeros((8, 8)), np.zeros((8, 8, 4), np.uint8),
                        np.zeros((4097, 3), np.uint8), np.zeros((0, 2), np.uint8)):
            assert not s.image(invalid) and s.image_error
        assert len(capsys.readouterr().err.splitlines()) == 1
        data = np.full((20, 32, 3), 123, np.uint8)
        assert s.image(data[:, ::2])
        data.fill(0)
        assert not s.image(data)
        assert not capsys.readouterr().err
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
    payload = dict(session="f" * 32, title='"' * 128, port=65535, preview="ready", samples=rows, history=history)
    assert len(json.dumps(payload, ensure_ascii=False).encode()) < 131072


def write(s, action, *, origin="local", host=None, raw=None, session=None, **fields):
    client = http.client.HTTPConnection("127.0.0.1", s.port, timeout=5)
    headers = {"Content-Type": "application/json", "Host": host or f"127.0.0.1:{s.port}"}
    if origin:
        headers["Origin"] = "http://" + headers["Host"] if origin == "local" else origin
    payload = raw if raw is not None else json.dumps(dict(session=session or s.session_id, **fields))
    try:
        client.request("POST", "/api/" + action, payload, headers=headers)
        with client.getresponse() as response:
            assert response.getheader("Cache-Control") == "no-store"
            assert response.getheader("Connection") == "close"
            if response.status == 200:
                assert "frame-ancestors 'none'" in response.getheader("Content-Security-Policy")
                return json.loads(response.read())
            return response.status
    finally:
        client.close()


def test_authorization_and_no_secret_disclosure():
    with viz.start(port=port()) as s:
        assert s.write_key is None and write(s, "claim") == 405
        assert "parameters" not in json.loads(get(s)[1])
    with viz.start(port=port(), parameters={"grid": viz.Parameter(True)}) as s:
        assert s.active
        key = s.write_key
        assert len(key) == 64 and key not in repr(s) and key not in str(s._proc.args)
        assert key.encode() not in get(s)[1]
        for opts in (dict(origin=None), dict(origin="http://test.invalid"),
                     dict(host="127.0.0.1:99999"), dict(host="localhost:15100"),
                     dict(host="127.0.0.1:5100", origin="http://127.0.0.1:15100"),
                     dict(raw="{}" + " " * 2047), dict(raw='{"key":1,"key":2}')):
            assert write(s, "claim", key=key, **opts) == 403
        assert write(s, "claim", key=key, session="b" * 32)["status"] == "wrong_session"
        assert write(s, "claim", key="bad")["status"] == "denied"
        assert write(s, "claim", key="still-wrong")["status"] == "slow_down"
        time.sleep(.55)
        result = write(s, "claim", key=key, host="127.0.0.1:15100")
        token = result["token"]
        assert token != key and token.encode() not in get(s)[1]
        assert write(s, "change", token=key)["status"] == "denied"
        time.sleep(.55)
        latest = write(s, "claim", key=key)
        assert latest["grant"] > result["grant"]
        assert write(s, "release", token=token)["status"] == "denied"
        token = latest["token"]
        assert write(s, "release", token=token)["status"] == "released"
        assert write(s, "change", token=token)["status"] == "denied"
    assert s.write_key is None and not s.error


def test_change_from_browser_and_busy():
    from concurrent.futures import ThreadPoolExecutor
    import select

    with viz.start(port=port(), parameters={"grid": viz.Parameter(False)}, preview=True) as s, watch(s):
        token = write(s, "claim", key=s.write_key)["token"]
        fields = dict(token=token, name="grid", revision=0, value=True, operation="1" * 32)
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(write, s, "change", **fields)
            assert select.select([s._application.sock], [], [], 1)[0]
            assert write(s, "change", **fields)["status"] == "busy"
            assert write(s, "verify", token=token)["status"] == "verified"
            assert not json.loads(get(s)[1])["parameters"]["items"][0]["value"]
            assert s.poll(lambda name, value: name == "grid" and value) == "applied"
            assert future.result()["status"] == "applied"
            item = json.loads(get(s)[1])["parameters"]["items"][0]
            assert item["value"] and item["revision"] == 1
            assert write(s, "change", **fields)["status"] == "stale"
            fields.update(revision=1, value=False, operation="2" * 32)
            future = pool.submit(write, s, "change", **fields)
            assert select.select([s._application.sock], [], [], 1)[0]
            assert s.poll(lambda *_: False) == "rejected"
            assert future.result()["status"] == "rejected"
            rejected = json.loads(get(s)[1])["parameters"]["items"][0]
            assert rejected["revision"] == 2 and rejected["value"] == item["value"]
            assert rejected["last"]["operation"] == "2" * 32
            assert rejected["last"]["status"] == "rejected"
            # Even a previously unseen edit from before the rejection cannot arrive late.
            assert write(s, "change", **dict(fields, operation="3" * 32))["status"] == "stale"
            assert s.poll(None) is None
    assert not s.error


def test_slow_application_updates_the_snapshot_without_another_post():
    with viz.start(port=port(), parameters={"n": viz.Parameter(1, 0, 5)}) as s:
        token = write(s, "claim", key=s.write_key)["token"]
        fields = dict(token=token, name="n", revision=0, value=2, operation="a" * 32)
        assert write(s, "change", **dict(fields, operation="bad"))["status"] == "invalid"
        assert write(s, "change", **fields)["status"] == "waiting"
        pending = json.loads(get(s)[1])["parameters"]["pending"]
        assert pending["operation"] == fields["operation"] and pending["seconds"] >= 0
        assert write(s, "change", **fields)["status"] == "busy"
        calls = []
        assert s.poll(lambda *args: calls.append(args) is None) == "applied"
        wait(lambda: not json.loads(get(s)[1])["parameters"].get("pending"))
        last = json.loads(get(s)[1])["parameters"]["items"][0]["last"]
        assert last == dict(name="n", operation=fields["operation"], seq=1, status="applied")
        assert write(s, "change", **fields)["status"] == "stale"
        assert write(s, "change", **dict(fields, revision=1))["status"] == "stale"
        assert calls == [("n", 2)] and s.poll(None) is None
        assert s.value("count", 2)
        wait(lambda: latest(s))
    assert not s.error


def test_bad_write_headers():
    with viz.start(port=port(), parameters={"grid": viz.Parameter(True)}) as s:
        for header in ("Content-Length: 2", "Transfer-Encoding: chunked", "Content-Encoding: gzip",
                       "Origin: http://127.0.0.1", "Host: 127.0.0.1"):
            with socket.create_connection(("127.0.0.1", s.port), timeout=2) as sock:
                req = ("POST /api/claim HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://127.0.0.1\r\n"
                       "Content-Type: application/json\r\nContent-Length: 2\r\n" + header + "\r\n\r\n{}")
                sock.sendall(req.encode())
                assert sock.recv(512).startswith(b"HTTP/1.1 4")


def test_control_survives_idle_time_and_denials_until_takeover(monkeypatch):
    from jetanvil_viz import _access, _controls
    from types import SimpleNamespace

    clock = [100.]
    monkeypatch.setattr(_access, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    a, b = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    with a, b:
        msg = dict(session="a" * 32, key="b" * 64)
        _controls.send(a, dict(msg, specs={"grid": dict(initial=True)}))
        panel = _access.Panel(b, msg["session"])
        assert _controls.receive(a)["ready"]
        first = panel.handle(b"/api/claim", msg)["token"]
        clock[0] = 159.9
        assert panel.snapshot["items"][0]["value"]
        assert panel.handle(b"/api/claim", dict(msg, key="wrong"))["status"] == "denied"
        clock[0] = 500.
        assert panel.handle(b"/api/verify", dict(session=msg["session"], token=first))["status"] == "verified"
        assert panel.handle(b"/api/claim", msg)["token"] != first
        assert panel.handle(b"/api/release", dict(session=msg["session"], token=first))["status"] == "denied"


def test_callback_failure_diagnostic_is_sanitized(capsys):
    from concurrent.futures import ThreadPoolExecutor
    import select

    def fail(*_):
        raise RuntimeError("private settings")

    with viz.start(port=port(), parameters={"grid": viz.Parameter(False)}) as s:
        token = write(s, "claim", key=s.write_key)["token"]
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(write, s, "change", token=token, name="grid", value=True,
                                 revision=0, operation="a" * 32)
            assert select.select([s._application.sock], [], [], 1)[0]
            assert s.poll(fail) == "failed"
            assert future.result()["status"] == "failed"
            assert "handler" in s.parameter_error and "private" not in s.parameter_error
            shown = capsys.readouterr().err
            assert "private settings" in shown and "in fail" in shown  # The line that failed.
            assert b"private" not in get(s)[1]
            item = json.loads(get(s)[1])["parameters"]["items"][0]
            assert item["value"] is None and item["last"]["status"] == "failed"
            future = pool.submit(write, s, "change", token=token, name="grid", value=True,
                                 revision=1, operation="b" * 32)
            assert select.select([s._application.sock], [], [], 1)[0]
            assert s.poll(lambda *_: True) == "applied"
            assert future.result()["status"] == "applied"
            assert s.parameter_error is None


def test_copy_source_package_and_handshake_failure(tmp_path, monkeypatch):
    import shutil
    from jetanvil_viz import _controls

    shutil.copytree(SDK / "jetanvil_viz", tmp_path / "jetanvil_viz")
    script = """
import sys
sys.path.insert(0, sys.argv[1])
import jetanvil_viz as viz
with viz.start(port=int(sys.argv[2]), parameters={"grid": viz.Parameter(True)}) as s:
    assert s.active and s.write_key
    assert s.poll(None) is None
"""
    subprocess.run([sys.executable, "-I", "-c", script, str(tmp_path), str(port())], check=True, timeout=8)
    monkeypatch.setattr(_controls, "receive", lambda sock: {})
    with viz.start(port=port(), parameters={"grid": viz.Parameter(False)}) as disabled:
        assert not disabled.active and disabled.write_key is None
        assert disabled._application.sock.fileno() < 0 and disabled._proc.returncode is not None


def test_session_names_missing_web_files_before_launch(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(_session, "__file__", str(tmp_path / "_session.py"))
    (tmp_path / "index.html").write_text("ok")
    monkeypatch.setattr(_session.Session, "_open", lambda _: pytest.fail("Should not launch a child"))
    with viz.start(port=port()) as session:
        assert not session.active
        assert session.error == "Missing dashboard files in jetanvil_viz: parameters.js, view.css, view.js"
    assert "parameters.js" in capsys.readouterr().err
