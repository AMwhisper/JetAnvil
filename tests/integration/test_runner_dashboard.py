"""Exercise dashboard invitations through a real Runner-owned PTY. All traffic stays local."""
from contextlib import ExitStack
import http.client
import json
import os
from pathlib import Path
import re
import select
import socket
import struct
import subprocess
import time
from types import SimpleNamespace

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_process import START, launch, poll, read, stop
from test_runner_project import SECOND
from test_visualization_http import native
from jetanvil_viz import __main__ as desktop


DASHBOARD = "process.dashboard"
SDK = Path(__file__).resolve().parents[2] / "python/visualization/jetanvil_viz"
APP = b"""
import os, socket, time
from jetanvil_viz import start, Parameter
assert int(os.environ["JETANVIL_VIZ_RUNNER_PID"]) == os.getppid()
with socket.socket() as unused:
    unused.bind(("127.0.0.1", 0))
    port = unused.getsockname()[1]
def apply(name, value):
    print("applied", name, value)
    return True
with start(port=port, parameters={"grid":Parameter(False)}) as board:
    assert board.active
    print(port, board._proc.pid, "ready")
    while board.active:
        board.poll(apply)
        time.sleep(.01)
"""


def deployed(home, project=None):
    files = {"src/jetanvil_viz/" + p.name: p.read_bytes() for p in SDK.iterdir()
             if p.suffix in (".py", ".html", ".css", ".js")}
    request = launch(home, {**files, "src/app.py": APP}, project=project)
    # Project variables must not choose the process authorized to obtain invitations.
    request["runtime"]["env"]["JETANVIL_VIZ_RUNNER_PID"] = str(os.getpid())
    return request


def started(call, request):
    handle = call(START, request)
    _, output = read(call, handle, b"ready")
    port, pid = map(int, re.search(rb"(\d+) (\d+) ready", output).groups())
    return handle, dict(sessionId=handle["sessionId"], listenerPid=pid, port=port)


def post(port, action, body):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        client.request("POST", "/api/" + action, json.dumps(body), headers={
            "Origin": f"http://127.0.0.1:{port}", "Content-Type": "application/json"})
        with client.getresponse() as reply:
            assert reply.status == 200 and reply.getheader("Cache-Control") == "no-store"
            return json.loads(reply.read())
    finally:
        client.close()


def test_real_run_can_redeem_once_cancel_and_change_only_its_own_dashboard(tmp_path):
    first, second = deployed(tmp_path), deployed(tmp_path, SECOND)
    with session(tmp_path) as a, session(tmp_path) as b, session(tmp_path) as probe:
        app, one = started(a, first)
        other, two = started(b, second)
        port = one["port"]
        assert one["listenerPid"] != app["pid"]
        assert probe("web.probe", {"pid": app["pid"], "port": port}) == {
            "status": "verified", "wildcard": False, "pid": one["listenerPid"]}
        assert probe(DASHBOARD, one) == {}
        assert a(DASHBOARD, two) == {}
        assert a(DASHBOARD, {**two, "sessionId": app["sessionId"]}) == {}
        assert a(DASHBOARD, {**one, "listenerPid": app["pid"]}) == {}
        invitation = a(DASHBOARD, one)
        assert invitation.keys() == {"session", "ticket"}
        assert re.fullmatch("[a-f0-9]{32}", invitation["session"])
        assert re.fullmatch("[a-f0-9]{64}", invitation["ticket"])
        assert post(two["port"], "redeem", invitation)["status"] == "wrong_session"
        assert a(DASHBOARD, {**one, "cancel": invitation["ticket"]}) == {}
        assert post(port, "redeem", invitation)["status"] == "denied"
        current = a(DASHBOARD, one)
        assert a(DASHBOARD, {**one, "cancel": invitation["ticket"]}) == {}
        claim = post(port, "redeem", current)
        assert claim["status"] == "claimed"
        assert post(port, "redeem", current)["status"] == "denied"
        change = dict(session=current["session"], token=claim["token"], name="grid", value=True, revision=0)
        assert post(port, "change", change)["status"] == "invalid"
        change["operation"] = "1" * 32
        result = post(port, "change", change)
        assert result["status"] == "applied" and result["operation"] == change["operation"]
        _, output = read(a, app, b"applied grid True")
        assert not re.search(rb"[a-f0-9]{64}", output)
        assert poll(b, other)[0]["status"] == "running"
        stop(a, app)
        assert a(DASHBOARD, one) == {}
        stop(b, other)


def test_matching_uid_alone_cannot_claim_or_cancel_a_run_invitation(tmp_path):
    request = deployed(tmp_path)
    with session(tmp_path) as call:
        handle, params = started(call, request)
        invitation = call(DASHBOARD, params)
        address = b"\0jetanvil-viz-v1-" + str(params["listenerPid"]).encode()
        for pid, extra in ((os.getpid(), {}), (call.pid, {}), (os.getpid(), {"cancel": invitation["ticket"]})):
            with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as peer:
                peer.settimeout(1)
                peer.connect(address)
                try:
                    peer.send(json.dumps({"pid": pid, "port": params["port"], **extra}).encode())
                    assert peer.recv(513) in (b"", b"{}")
                except (ConnectionResetError, BrokenPipeError):
                    pass
        assert post(params["port"], "redeem", invitation)["status"] == "claimed"
        stop(call, handle)


# Simulate a local dashboard that stalls, returns a malformed packet or moves the TCP listener.
PEER = rb"""
import json, os, socket, struct, sys, time
def bind(port):
    http = socket.socket()
    http.bind(("127.0.0.1", port))
    http.listen()
    return http
http = bind(0)
port = http.getsockname()[1]
gate = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
gate.bind(b"\0jetanvil-viz-v1-" + str(os.getpid()).encode())
gate.listen()
print(port, os.getpid(), "ready")
for mode in sys.argv[1:]:
    with gate.accept()[0] as conn:
        pid, uid, _ = struct.unpack("iII", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        assert pid == os.getppid() and uid == os.geteuid()
        msg = json.loads(conn.recv(513))
        assert msg == {"pid":pid, "port":port}
        valid = json.dumps({"session":"b"*32, "ticket":"c"*64}).encode()
        if mode == "timeout":
            time.sleep(2)
            continue
        if mode == "replace":
            http.close()
            http = bind(port)
        answer = {"bad":b"\xff", "empty":b"{}", "extra":valid[:-1] + b',"extra":true}',
                  "duplicate":b'{"session":"1",' + valid[1:], "large":valid.ljust(513),
                  "ticket":valid.replace(b"c"*64, b"C"*64), "session":valid.replace(b"b"*32,b"b"*31),
                  "list":b"[]", "limit":valid.ljust(512)}.get(mode, valid)
        conn.send(answer)
input()
"""


def test_only_well_formed_local_packets_pass_and_replaced_listener_is_refused(tmp_path):
    request = launch(tmp_path, {"src/app.py": PEER})
    faults = ["bad", "empty", "extra", "duplicate", "large", "ticket", "session", "list", "replace"]
    request["runtime"]["args"] = [*faults, "limit", "timeout"]
    with session(tmp_path) as call:
        handle, params = started(call, request)
        for patch in ({"cancel": None}, {"cancel": "0" * 63}, {"cancel": "A" * 64}, {"extra": 1},
                      {"port": False}, {"port": 65536}, {"listenerPid": True}, {"listenerPid": -1}):
            assert call(DASHBOARD, {**params, **patch}) == {}
        for _ in faults:
            assert call(DASHBOARD, params) == {}
        assert call(DASHBOARD, params) == {"session": "b" * 32, "ticket": "c" * 64}
        start = time.monotonic()
        assert call(DASHBOARD, params) == {}
        assert .3 < time.monotonic() - start < 1.5
        assert poll(call, handle)[0]["status"] == "running"
        stop(call, handle)


def test_reject_wildcard_shared_and_ambiguous_listeners(monkeypatch, tmp_path):
    child = SimpleNamespace(pid=100, poll=lambda: None)
    loopback = runner.IPV4_LOOPBACK
    monkeypatch.setattr(runner, "TCP_TABLES", tmp_path)

    def table(name, rows):
        header = "sl local_address remote_address st flags timer retry uid timeout inode\n"
        entries = "".join(f"0: {address}:1F90 remote 0A 0 0 0 0 0 {n}\n"
                          for n, address in enumerate(rows, 1234))
        (tmp_path / name).write_text(header + entries)

    table("tcp", [loopback])
    table("tcp6", [])
    monkeypatch.setattr(runner, "web_owner", lambda pid, inode: 101)
    assert runner.dashboard_listener(child, 8080, 101) == "1234"
    # A descendant may still hold the socket when its owning application exits mid-lookup.
    exiting = SimpleNamespace(pid=100, poll=iter((None, 0)).__next__)
    with pytest.raises(ValueError):
        runner.dashboard_listener(exiting, 8080, 101)
    for port, pid in ((8081, 101), (8080, 100)):
        with pytest.raises(ValueError):
            runner.dashboard_listener(child, port, pid)
    for ipv4, ipv6 in [(["00000000"], []), ([loopback, loopback], []), ([loopback], ["0" * 32]),
                       ([loopback], ["0" * 16 + "FFFF0000" + loopback])]:
        table("tcp", ipv4)
        table("tcp6", ipv6)
        with pytest.raises(ValueError):
            runner.dashboard_listener(child, 8080, 101)


def test_busy_listener_check_bounds_only_the_listener_section(monkeypatch, tmp_path):
    monkeypatch.setattr(runner, "TCP_TABLES", tmp_path)
    monkeypatch.setattr(runner, "web_owner", lambda pid, inode: 101)
    child = SimpleNamespace(pid=100, poll=lambda: None)
    header = "sl local_address remote_address st flags timer retry uid timeout inode\n"
    listener = f"0: {runner.IPV4_LOOPBACK}:1F90 remote 0A 0 0 0 0 0 1234\n"
    # TIME_WAIT can dwarf the listener list. Neither table should need to reach EOF.
    tail = "1: 00000000:1F90 remote 06 0 0 0 0 0 0\n" * 60000
    assert len(tail) > 2 * 1024 * 1024
    (tmp_path / "tcp").write_text(header + listener + tail)
    (tmp_path / "tcp6").write_text(header + tail)
    assert runner.web_listeners(8080) == {"1234": False}
    assert runner.dashboard_listener(child, 8080, 101) == "1234"

    # A second owner beyond the old limit must still invalidate a match.
    others = listener.replace(":1F90", ":1F91") * 60000
    assert len(others) > 2 * 1024 * 1024
    for extra in (others + listener.replace("1234", "2345"), listener[:-1], "bad\n", "0" * 1024):
        (tmp_path / "tcp").write_text(header + listener + extra)
        with pytest.raises(ValueError):
            runner.dashboard_listener(child, 8080, 101)


@pytest.mark.parametrize(("pid", "uid"), [(22, 0), (21, 1)])
def test_never_send_a_request_to_a_different_unix_peer(monkeypatch, pid, uid):
    process = object.__new__(runner.TerminalProcess)
    process.session_id = "a" * 32
    process.child = SimpleNamespace(pid=20, poll=lambda: None)
    params = {"sessionId": process.session_id, "port": 8080, "listenerPid": 21}
    connections = []

    class Peer:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            pass

        def settimeout(self, timeout):
            assert 0 < timeout <= .5

        def connect(self, address):
            connections.append(address)

        def getsockopt(self, level, name, size):
            assert (level, name, size) == (socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            return struct.pack("iII", pid, os.geteuid() + uid, 0)

        def send(self, data):
            pytest.fail("transmitted to an unverified peer")

    monkeypatch.setattr(runner.socket, "socket", lambda *_: Peer())
    monkeypatch.setattr(runner, "dashboard_listener", lambda *_: "1234")
    for mode in ("debug", "shell", "run"):
        process.mode = mode
        assert runner.process_dashboard(process, params) == {}
    assert connections == [b"\0jetanvil-viz-v1-21-8080"]


def reserve_ports():
    with socket.socket() as a, socket.socket() as b:
        a.bind(("127.0.0.1", 0))
        b.bind(("127.0.0.1", 0))
        return [sock.getsockname()[1] for sock in (a, b)]


def test_native_invitation_packets(native):
    first, second = reserve_ports()
    env = os.environ.copy()
    env.pop("JETANVIL_VIZ_RUNNER_PID", None)
    with subprocess.Popen([native.with_name("pages"), str(first), str(second)], env=env,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as app:
        assert select.select([app.stdout], [], [], 5)[0]
        assert app.stdout.readline().strip() == f"{app.pid} ready".encode()

        def send(data, ancillary=()):
            with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as peer:
                peer.settimeout(2)
                peer.connect(f"\0jetanvil-viz-v1-{app.pid}-{first}".encode())
                peer.sendmsg([data], ancillary)
                return peer.recv(513)

        pid = os.getpid()
        body = json.dumps(dict(pid=pid, port=first)).encode()
        old = json.loads(send(body))
        current = json.loads(send(body))
        assert post(first, "redeem", old)["status"] == "denied"
        for invalid in (body.ljust(513), body + b"{}", body[:-1] + b', "cancel": false}',
                        body[:-1] + f', "port": {first}}}'.encode(), json.dumps(dict(pid=pid, port=second)).encode()):
            assert not send(invalid)
        assert not send(body, [(socket.SOL_SOCKET, socket.SCM_RIGHTS, struct.pack("i", app.stdin.fileno()))])
        assert post(first, "redeem", current)["status"] == "claimed"
        # The optional desktop opener can address either native port without starting a Python server.
        for port in first, second:
            owner = desktop._listener(port)
            assert owner[0] == app.pid
            invitation = desktop._request(owner, port)
            assert post(port, "redeem", invitation)["status"] == "claimed"
        app.stdin.close()
        assert app.wait(timeout=3) == 0


def test_native_invitation_per_port(tmp_path, native):
    ports = reserve_ports()
    request = launch(tmp_path, {"bin/pages": native.with_name("pages").read_bytes()}, entry="bin/pages")
    request["runtime"].update(type="binary", args=list(map(str, ports)))
    with session(tmp_path) as call:
        handle = call(START, request)
        _, output = read(call, handle, b"ready")
        pid = handle["pid"]
        assert f"{pid} ready".encode() in output
        one, two = [dict(sessionId=handle["sessionId"], listenerPid=pid, port=p) for p in ports]
        first, second = call(DASHBOARD, one), call(DASHBOARD, two)
        assert first["session"] != second["session"]
        assert post(ports[0], "redeem", second)["status"] == "wrong_session"
        assert call(DASHBOARD, {**one, "cancel": first["ticket"]}) == {}
        assert post(ports[0], "redeem", first)["status"] == "denied"
        fresh = call(DASHBOARD, one)
        assert call(DASHBOARD, {**one, "cancel": first["ticket"]}) == {}
        assert post(ports[0], "redeem", fresh)["status"] == "claimed"
        assert post(ports[0], "redeem", fresh)["status"] == "denied"

        # This test process shares the UID, but only the launching Runner may issue or cancel.
        address = f"\0jetanvil-viz-v1-{pid}-{ports[1]}".encode()
        for caller, fields in ((os.getpid(), {}), (call.pid, {}), (os.getpid(), {"cancel": second["ticket"]})):
            with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as peer:
                peer.settimeout(1)
                peer.connect(address)
                try:
                    peer.send(json.dumps(dict(pid=caller, port=ports[1], **fields)).encode())
                    assert not peer.recv(513)
                except (ConnectionResetError, BrokenPipeError):
                    # Rejecting a peer before reading its packet can reset the local socket.
                    pass
        read(call, handle, b"first closed", b"close\n")
        assert call(DASHBOARD, one) == {}
        claim = post(ports[1], "redeem", second)
        assert claim["status"] == "claimed"
        assert post(ports[1], "change", dict(token=claim["token"], session=second["session"],
                    operation="2" * 32, name="grid", value=True, revision=0))["status"] == "applied"
        # Three unrelated idle peers must not exhaust the Runner's 500 ms invitation budget.
        with ExitStack() as stack:
            for _ in range(3):
                idle = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET))
                idle.settimeout(1)
                idle.connect(address)
            again = call(DASHBOARD, two)
            assert "ticket" in again
        assert post(ports[1], "redeem", again)["grant"] == claim["grant"] + 1
        assert post(ports[1], "verify", dict(token=claim["token"], session=second["session"]))["status"] == "denied"
        stop(call, handle)
