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
        assert samples.snapshot()[0]["value"] == 85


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
