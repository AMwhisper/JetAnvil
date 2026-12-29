"""Bounded application probes and private diagnostics, with no real user service manager."""

import json
import os
import socket
import stat
import time
from contextlib import ExitStack

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_orchestration import PROCESS, graph, install, supervised, wait_for
from test_runner_releases import publish
from test_runner_services import CREATE, RUNTIME, manager


HTTP = {**PROCESS, "type": "http", "port": 45678, "path": "/health/live", "jsonField": "status", "expected": "ok"}
HEARTBEAT = {**PROCESS, "type": "heartbeat", "maxAgeSeconds": 1}
GOOD = b'{"status":"ok"}'
OK = b"HTTP/1.1 200 OK\r\n"


def policy(health):
    return {"health": health, "dependsOn": []}


def test_application_probe_validation_is_closed_and_reserves_the_heartbeat_descriptor(manager):
    bad = [{**HTTP, "host": "localhost"}, {**HTTP, "url": "http://localhost"}, {**HTTP, "headers": {}},
           {**HTTP, "port": 65536}, {**HTTP, "method": "POST"}, {**HEARTBEAT, "path": "/tmp/progress"},
           {**HEARTBEAT, "port": 123}, {**PROCESS, "maxAgeSeconds": 3}]
    for key in ("port", "path", "jsonField", "expected"):
        bad.append({k: v for k, v in HTTP.items() if k != key})
    for key, values in {
        "path": ["", "/", "a", "//x", "/x/", "/x//b", "/../b", "/a.b", "/a?x=2", "/a#x", "/%2f", "/a\nX",
                 "/" + "a" * 96, "http://localhost", "/nonasciié", 4],
        "jsonField": ["", "a.b", "_a", "a" * 33, 123],
        "expected": ["", "ok\r\n", "a" * 33, True, 3],
    }.items():
        bad.extend({**HTTP, key: item} for item in values)
    bad.extend({**HEARTBEAT, "maxAgeSeconds": age} for age in (0, -1, 301, True, "1", 1.5))
    for invalid in bad:
        with pytest.raises(ValueError):
            install(manager, "1" * 64, policy(invalid))
    with pytest.raises(ValueError):
        manager.request(CREATE, expected=None, releaseId="1" * 64, restart="no", orchestration=policy(HEARTBEAT),
                        runtime={**RUNTIME, "env": {"JETANVIL_HEARTBEAT_FD": "2"}})
    assert not manager.calls


def probe(monkeypatch, response, *, clock_step=0, refused=False):
    clock = [0.0]
    chunks = bytearray(response)

    class Stream:
        def __init__(self, family, kind):
            assert family == socket.AF_INET and kind == socket.SOCK_STREAM

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def settimeout(self, seconds):
            assert 0 < seconds <= 1

        def connect(self, address):
            assert address == ("127.0.0.1", HTTP["port"])
            if refused:
                raise ConnectionRefusedError

        def sendall(self, data):
            assert data == (b"GET /health/live HTTP/1.1\r\nHost: 127.0.0.1:45678\r\n"
                            b"Accept: application/json\r\nConnection: close\r\n\r\n")

        def recv(self, count):
            clock[0] += clock_step
            n = min(count, 7)
            block = chunks[:n]
            del chunks[:n]
            return bytes(block)

    monkeypatch.setenv("HTTP_PROXY", "http://example.invalid")
    monkeypatch.setattr(socket, "socket", Stream)
    monkeypatch.setattr(time, "monotonic", lambda: clock[0])
    return runner.http_probe(HTTP, float("inf"))


@pytest.mark.parametrize("raw", [
    OK + b"Content-Length: 15\r\n\r\n" + GOOD,
    OK + b"Connection: close\r\n\r\n" + GOOD,
    b"HTTP/1.0 200 OK\r\n\r\n" + GOOD,
    OK + b"Transfer-Encoding: chunked\r\n\r\n8\r\n" + GOOD[:8] + b"\r\n7\r\n" + GOOD[8:] + b"\r\n0\r\n\r\n",
])
def test_http_accepts_only_a_complete_bounded_response(monkeypatch, raw):
    assert probe(monkeypatch, raw) == (None, {})


@pytest.mark.parametrize(("raw", "reason"), [
    (b"HTTP/1.1 302 Found\r\nLocation: http://example.invalid\r\n\r\n", "http-status"),
    (b"HTTP/1.1 503 Private response\r\n\r\n" + GOOD, "http-status"),
    (b"HTTP/1.1 0200 OK\r\n\r\n" + GOOD, "http-invalid"),
    (OK + b"Content-Length: 15\r\nContent-Length: 15\r\n\r\n" + GOOD, "http-invalid"),
    (OK + b"Content-Length: 15\r\nTransfer-Encoding: chunked\r\n\r\n" + GOOD, "http-invalid"),
    (OK + b"Transfer-Encoding: chunked\r\n\r\nF\r\n" + GOOD + b"\r\n", "http-invalid"),
    (OK + b"Content-Encoding: gzip\r\n\r\n" + GOOD, "http-invalid"),
    (OK + b"Content-Length: 16\r\n\r\n" + GOOD, "http-invalid"),
    (OK + b"Content-Length: 16385\r\n\r\n", "http-too-large"),
    (OK + b"Transfer-Encoding: chunked\r\n\r\n4001\r\n", "http-too-large"),
    (OK + b"\r\n" + b"x" * 16385, "http-too-large"),
    (OK + b"X: " + b"v" * 8200, "http-too-large"),
    (OK + b"\r\n\xff", "json-invalid"),
    (OK + b'\r\n{"status":"ok","status":"ok"}', "json-invalid"),
    (OK + b'\r\n{"status":NaN}', "json-invalid"),
    (OK + b"\r\n[]", "json-field"),
    (OK + b'\r\n{"child":{"status":"ok"}}', "json-field"),
    (OK + b'\r\n{"status":true}', "json-field"),
    (OK + b'\r\n{"status":"OK"}', "json-mismatch"),
    (OK + b'\r\n{"status":"Private response"}', "json-mismatch"),
])
def test_http_rejects_redirects_ambiguous_framing_and_wrong_json_without_leaking_payload(monkeypatch, raw, reason):
    result = probe(monkeypatch, raw)
    assert result[0] == reason and "Private" not in str(result)
    if reason.startswith("json-"):
        assert result[1] == {"httpStatus": 200}


def test_http_budget_covers_the_whole_exchange(monkeypatch):
    assert probe(monkeypatch, OK + b"\r\n" + GOOD, clock_step=0.2) == ("http-timeout", {})
    assert probe(monkeypatch, b"", refused=True) == ("http-connect", {})


def test_http_success_cannot_mark_an_exited_application_ready(monkeypatch):
    alive = iter((True, False))
    monkeypatch.setattr(runner, "service_probe", lambda *_: next(alive))
    monkeypatch.setattr(runner, "http_probe", lambda *_: (None, {}))
    monitor = runner.ServiceMonitor("a" * 64, policy(HTTP))
    assert monitor.probe(None, float("inf")) == ("process-unavailable", {})


def test_private_diagnostic_ring_recovery_order_coalescing_and_revision_cleanup(manager, monkeypatch):
    with session(manager.home) as call:
        release = publish(call)
    status = install(manager, release, policy(HTTP))
    revision = status["revision"]
    file = manager.path / (revision + runner.DIAGNOSTIC_SUFFIX)
    monkeypatch.setattr(runner, "notify_service", lambda message: None)
    with ExitStack() as stack:
        fd = os.open(manager.path, runner.DIR_FLAGS)
        stack.callback(os.close, fd)
        monitor = runner.ServiceMonitor(revision, status["orchestration"], fd)
        monitor.report("healthy", ready=True)
        monitor.report("degraded", 1, code="json-mismatch", httpStatus=200)
        monitor.report("degraded", 2, code="json-mismatch", httpStatus=200)
        monitor.report("unhealthy", 3, code="json-mismatch", httpStatus=200)
        restarted = runner.ServiceMonitor(revision, status["orchestration"], fd)
        restarted.report("healthy", ready=True)
        restarted.report("healthy")
        events = manager.request()["diagnostics"]
        assert [(e["state"], e["code"], e["failures"]) for e in events] == [
            ("healthy", "ready", 0), ("degraded", "json-mismatch", 1),
            ("unhealthy", "json-mismatch", 3), ("healthy", "recovered", 0)]
        assert events[1]["httpStatus"] == 200 and stat.S_IMODE(file.stat().st_mode) == 0o600
        restarted.report("degraded", 1, code="http-status", httpStatus=503)
        restarted.report("degraded", 2, code="http-status", httpStatus=503)
        restarted.report("degraded", 3, code="http-status", httpStatus=403)
        assert [e["httpStatus"] for e in manager.request()["diagnostics"][4:]] == [503, 403]
        for _ in range(10):
            restarted.report("degraded", 1, code="http-timeout")
            restarted.report("healthy")
        restarted.record(1, "unhealthy", 1, "process-exit", {"exitCode": -9})
        events = manager.request()["diagnostics"]
        assert len(events) == len({e["id"] for e in events}) == 16
        assert events[-1]["at"] == 1 and events[-1]["exitCode"] == -9
    clean = manager.install(release, expected=revision)
    assert not file.exists() and "diagnostics" not in clean


def test_invalid_diagnostics_are_ignored_and_cannot_block_controls(manager):
    with session(manager.home) as call:
        status = install(manager, publish(call), policy(HTTP))
    revision = status["revision"]
    path = manager.path / (revision + runner.DIAGNOSTIC_SUFFIX)
    base = {"id": "a" * 16, "at": 100, "failures": 1, "code": "json-mismatch", "state": "degraded"}
    for changed in ({"id": "wrong"}, {"at": True}, {"code": "private"}, {"unknown": "private"},
                    {"dependency": 0}, {"exitCode": 0}, {"httpStatus": 600}, {"code": "heartbeat-missing"}):
        path.write_text(json.dumps({"revision": revision, "events": [{**base, **changed}]}))
        path.chmod(0o600)
        assert manager.request() == status
    path.write_text(json.dumps({"revision": revision, "events": [base, base]}))
    assert manager.request() == status
    path.unlink()
    path.symlink_to(manager.unit)
    assert manager.request() == status
    assert manager.control("remove", revision)["state"] == "absent"


@pytest.fixture
def unix_datagrams():
    # Restricted CI can still exercise the parser and the durable supervisor state.
    with ExitStack() as stack, ExitStack() as pins:
        try:
            channel = runner.ApplicationHeartbeat(stack, pins, {})
            channel.drain(os.getpid())
        except PermissionError:
            pytest.skip("This sandbox forbids UNIX socket credentials, timestamps or recvmsg")
        yield channel


def test_heartbeat_rejects_malformed_wrong_sender_and_delayed_datagrams(unix_datagrams, monkeypatch):
    channel, pid = unix_datagrams, os.getpid()
    assert not os.get_blocking(channel.fd)
    assert channel.failure(pid, 1) == "heartbeat-missing"
    for message in (b"ok\\n", b"ok with extra data", b"\xff", b"OK"):
        os.write(channel.fd, message)
    assert channel.failure(pid, 1) == "heartbeat-missing"
    os.write(channel.fd, b"ok")
    assert channel.failure(pid + 1, 1) == "heartbeat-missing"
    os.write(channel.fd, b"ok")
    with monkeypatch.context() as patch:
        wall = time.time_ns() + 2 * 10**9
        patch.setattr(time, "time_ns", lambda: wall)
        assert channel.failure(pid, 1) == "heartbeat-stale"
    os.write(channel.fd, b"ok")
    assert channel.failure(pid, 1) is None
    mono = time.monotonic_ns() + 2 * 10**9
    monkeypatch.setattr(time, "monotonic_ns", lambda: mono)
    assert channel.failure(pid, 1) == "heartbeat-stale"


def test_installed_heartbeat_uses_private_application_fd_and_expires_without_progress(supervised, unix_datagrams):
    app = b"""import os, time
fd = int(os.environ.pop("JETANVIL_HEARTBEAT_FD"))
os.set_inheritable(fd, False)
assert not os.get_blocking(fd)
os.write(fd, b"ok")
time.sleep(30)
"""
    with session(supervised.home) as call:
        status = install(supervised, publish(call, {"app.py": app}), policy(HEARTBEAT))
    with supervised.launch(status["revision"]) as proc:
        try:
            wait_for(supervised, "READY=1")
            assert proc.wait(timeout=5) == 1
        finally:
            proc.terminate()
    events = supervised.request()["diagnostics"]
    assert [(e["state"], e["code"]) for e in events] == [
        ("healthy", "ready"), ("degraded", "heartbeat-stale"), ("unhealthy", "heartbeat-stale")]


def test_descendant_cannot_keep_the_service_healthy(supervised, unix_datagrams):
    app = b"""import os, time
if os.fork() == 0:
    os.write(int(os.environ["JETANVIL_HEARTBEAT_FD"]), b"ok")
    os._exit(0)
os.wait()
time.sleep(30)
"""
    with session(supervised.home) as call:
        status = install(supervised, publish(call, {"app.py": app}), policy({**HEARTBEAT, "timeoutSeconds": 1}))
    with supervised.launch(status["revision"]) as proc:
        try:
            assert proc.wait(timeout=4) == 1
        finally:
            proc.terminate()
    assert [e["code"] for e in supervised.request()["diagnostics"]] == ["heartbeat-missing", "startup-timeout"]


def test_failed_application_launch_and_exit_code_are_diagnosed(supervised):
    with session(supervised.home) as call:
        status = install(supervised, publish(call, {"app.py": b"raise SystemExit(12)"}), policy(PROCESS))
    with supervised.launch(status["revision"]) as proc:
        assert proc.wait(timeout=4) == 12
    event, = supervised.request()["diagnostics"]
    assert event["code"] == "process-exit" and event["exitCode"] == 12
    app = supervised.home / status["directory"] / "releases" / status["releaseId"] / "files/app.py"
    app.write_bytes(b"untrusted")
    with supervised.launch(status["revision"]) as proc:
        assert proc.wait(timeout=4) != 0
    assert supervised.request()["diagnostics"][-1]["code"] == "launch-failed"
