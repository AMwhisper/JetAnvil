"""Drive the same display settings over loopback from outside both runtimes."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.client
import json
import socket
import subprocess
import time
from types import SimpleNamespace

import pytest

from test_visualization_http import native
from test_visualization_session import get, port, viz, wait, write


def state(s):
    return json.loads(get(s)[1])["parameters"]


@contextmanager
def application(kind, request):
    device = port()
    if kind == "python":
        specs = {"grid": viz.Parameter(False), "size": viz.Parameter(2, 0, 9),
                 "opacity": viz.Parameter(.5, 0, 1)}
        with viz.start(port=device, parameters=specs, preview=True) as s:
            def execute(action):
                def handle(name, value):
                    if action == "fail":
                        raise ValueError("must stay private")
                    return action != "reject"

                return s.poll(handle) or "idle"

            yield s, execute
        return
    exe = request.getfixturevalue("native").with_name("controls")
    with subprocess.Popen([exe, str(device)], cwd=exe.parent, env={"PATH": "/nonexistent"},
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True) as proc:
        def execute(action):
            proc.stdin.write(action + "\n")
            proc.stdin.flush()
            if action == "exit":
                assert proc.wait(timeout=3) == 0
                return
            outcome, count, reason = proc.stdout.readline().rstrip("\n").split(" ", 2)
            s.calls, s.parameter_error = int(count), reason
            return outcome

        try:
            s = SimpleNamespace(port=device, write_key=proc.stdout.readline().strip())
            assert len(s.write_key) == 64
            s.session_id = json.loads(get(s)[1])["session"]
            yield s, execute
        finally:
            proc.stdin.close()
            try:
                assert proc.wait(timeout=3) == 0
                errors = proc.stderr.read()
                assert "must stay private" not in errors and s.write_key not in errors
            except subprocess.TimeoutExpired:
                proc.kill()
                raise


@pytest.fixture(params=["python", "cpp"])
def panel(request):
    with application(request.param, request) as pair:
        yield pair


def test_control_claim_takeover_release(panel):
    s, poll = panel
    assert poll("apply") == "idle"
    assert s.write_key.encode() not in get(s)[1]
    with socket.create_connection(("127.0.0.1", s.port), 3) as sock:
        sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        response = http.client.HTTPResponse(sock)
        response.begin()
        assert "frame-ancestors 'none'" in response.getheader("Content-Security-Policy")
        response.read()
    for opts in (dict(origin=None), dict(origin="http://invalid.test"), dict(host="127.0.0.1:99999"),
                 dict(host="localhost:15200"), dict(host="127.0.0.1:0123"), dict(raw="{}" + " " * 2047),
                 dict(raw='{"key":1,"key":2}'), dict(raw='{"n":01}'), dict(raw='{}!')):
        assert write(s, "claim", key=s.write_key, **opts) == 403
    assert write(s, "claim", session="invalid", key=s.write_key) == {"status": "wrong_session"}
    assert write(s, "claim", key="bad") == {"status": "denied"}
    assert write(s, "claim", key="bad") == {"status": "slow_down"}
    claimed = write(s, "claim", key=s.write_key, host="127.0.0.1:15001")
    assert claimed["status"] == "claimed" and claimed["grant"] == 1
    token = claimed["token"]
    assert len(token) == 64 and token != s.write_key and token.encode() not in get(s)[1]
    assert write(s, "verify", token=token) == {"status": "verified", "grant": 1}
    second = write(s, "claim", key=s.write_key)
    assert second["grant"] == 2
    assert write(s, "release", token=token)["status"] == "denied"
    assert write(s, "release", token=second["token"])["status"] == "released"
    assert write(s, "verify", token=second["token"])["status"] == "denied"
    assert state(s)["grant"] == 3


def test_header_and_body_boundaries(panel):
    s, _ = panel
    for header in ("Content-Length: 2", "Transfer-Encoding: chunked", "Content-Encoding: gzip",
                   "Origin: http://127.0.0.1", "Host: 127.0.0.1", "Sec-Fetch-Site: cross-site"):
        with socket.create_connection(("127.0.0.1", s.port), timeout=2) as sock:
            req = ("POST /api/claim HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://127.0.0.1\r\n"
                   "Content-Type: application/json\r\nContent-Length: 2\r\n" + header + "\r\n\r\n{}")
            sock.sendall(req.encode())
            assert sock.recv(512).startswith(b"HTTP/1.1 4")
    assert state(s)["grant"] == 0


def test_parameter_revisions_and_failure(panel):
    s, poll = panel
    token = write(s, "claim", key=s.write_key)["token"]
    items = state(s)["items"]
    assert items[0] == dict(name="grid", kind="bool", value=False, minimum=None, maximum=None, revision=0, last=None)
    assert [item["kind"] for item in items] == ["bool", "int", "float"]
    for name, value in (("grid", 1), ("size", False), ("size", 2.5), ("size", 10), ("opacity", 1.1), ("x", 0)):
        assert write(s, "change", token=token, name=name, operation="1" * 32,
                     revision=0, value=value) == {"status": "invalid"}

    with ThreadPoolExecutor(1) as pool:
        cases = [
            ("grid", True, "apply", "applied", True),
            ("size", 8, "reject", "rejected", 2),
            ("opacity", 0.25, "fail", "failed", None),
            ("opacity", 1, "apply", "applied", 1.0),
        ]
        for seq, (name, value, action, expected, confirmed) in enumerate(cases, 1):
            i = ["grid", "size", "opacity"].index(name)
            old = state(s)["items"][i]
            fields = dict(name=name, value=value, operation=str(seq) * 32, revision=old["revision"], token=token)
            future = pool.submit(write, s, "change", **fields)
            wait(lambda: state(s).get("pending"))
            assert write(s, "change", **fields)["status"] == "busy"
            assert state(s)["items"][i] == old
            assert poll(action) == expected
            receipt = dict(name=name, operation=fields["operation"], seq=seq, status=expected)
            assert future.result() == receipt
            item = state(s)["items"][i]
            assert item["revision"] == old["revision"] + 1 and item["last"] == receipt
            assert item["value"] == confirmed and not state(s)["unknown"]
            assert bool(s.parameter_error) == (expected == "failed")
            assert b"must stay private" not in get(s)[1]
            assert write(s, "change", **fields)["status"] == "stale"
            assert write(s, "change", **dict(fields, revision=item["revision"]))["status"] == "stale"
            assert poll("apply") == "idle"


def test_takeover_during_wait(panel):
    s, poll = panel
    token = write(s, "claim", key=s.write_key)["token"]
    fields = dict(token=token, name="size", value=5, operation="c" * 32, revision=0)
    reply = write(s, "change", **fields)
    assert reply == dict(name="size", seq=1, operation="c" * 32, status="waiting")
    new = write(s, "claim", key=s.write_key)
    assert write(s, "verify", token=token)["status"] == "denied"
    assert state(s)["pending"]["operation"] == fields["operation"]
    assert poll("apply") == "applied"
    wait(lambda: not state(s).get("pending"))
    assert state(s)["items"][1]["last"] == dict(reply, status="applied")
    assert write(s, "change", **dict(fields, token=new["token"]))["status"] == "stale"
    assert poll("apply") == "idle"


def send_and_disconnect(s, fields):
    body = json.dumps(dict(session=s.session_id, **fields)).encode()
    request = (f"POST /api/change HTTP/1.1\r\nHost: 127.0.0.1:{s.port}\r\nOrigin: http://127.0.0.1:{s.port}\r\n"
               f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n").encode()
    with socket.create_connection(("127.0.0.1", s.port), 3) as sock:
        sock.sendall(request + body[:5])
        assert "pending" not in state(s)
        sock.sendall(body[5:])
        wait(lambda: state(s).get("pending"))


@pytest.mark.parametrize("end", ["close", "exit"])
def test_cpp_callbacks_allow_migration_disconnect_and_shutdown(request, end):
    with application("cpp", request) as (s, poll):
        token = write(s, "claim", key=s.write_key)["token"]
        for i, command in enumerate(["thread", "apply", "fork", "slow", end]):
            fields = dict(token=token, name="grid", operation=str(i) * 32, revision=i, value=bool(i % 2))
            send_and_disconnect(s, fields)
            if command == "slow":
                with ThreadPoolExecutor(1) as pool:
                    future = pool.submit(poll, command)
                    wait(lambda: json.loads(get(s)[1])["samples"][0]["value"] == i + 1)
                    assert not future.done() and state(s)["pending"]["seq"] == i + 1
                    assert write(s, "change", **fields)["status"] == "busy"
                    assert future.result() == "applied"
            elif command == "exit":
                poll(command)
                return
            else:
                assert poll(command) == "applied"
            assert s.calls == i + 1
            if command != "close":
                assert state(s)["items"][0]["revision"] == i + 1
