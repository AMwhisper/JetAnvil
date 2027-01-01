"""Real desktop socket checks and a deterministic clock for dashboard grants."""
from concurrent.futures import ThreadPoolExecutor
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from types import SimpleNamespace

import pytest

from test_visualization_session import get, port, viz, wait, write
from jetanvil_viz import __main__ as desktop, _access, _controls, _tickets


def test_busy_desktop_only_scans_complete_listeners(monkeypatch):
    header = b"  sl  local_address rem_address st\n"
    listener = b"  0: 0100007F:13EC 00000000:0000 0A 0 0 0 0 0 42\n"
    closed = listener.replace(b" 0A ", b" 06 ")
    table = header + listener + closed * 60000
    assert len(table) > 2**21
    monkeypatch.setattr(desktop, "open", lambda *_: io.BytesIO(table), raising=False)
    assert list(desktop._rows("tcp")) == [listener.split()]
    for table in (b"", header + b"  1: xx yy zz\n", header + listener[:-1], header + b"x" * 1024):
        with pytest.raises(ValueError):
            list(desktop._rows("tcp"))


@pytest.fixture
def dashboard():
    with viz.start(port=port(), parameters={"grid": viz.Parameter(True)}) as session:
        assert session.active
        assert get(session)[0] == 200
        yield session


def issue(session):
    owner = desktop._listener(session.port)
    assert owner[0] == session._proc.pid
    return desktop._request(owner, session.port)


def test_only_issuing_session_can_redeem_once(dashboard):
    s = dashboard
    active = write(s, "claim", key=s.write_key)["token"]
    first = issue(s)
    data = issue(s)
    assert data["session"] == s.session_id
    assert data["ticket"] not in (active, first["ticket"], s.write_key)
    assert write(s, "redeem", **first)["status"] == "denied"
    assert write(s, "redeem", origin=None, **data) == 403
    assert write(s, "redeem", **data, extra=True)["status"] == "denied"
    with viz.start(port=port(), parameters={"grid": viz.Parameter(False)}) as other:
        assert write(other, "redeem", **data)["status"] == "wrong_session"
        assert write(other, "redeem", ticket=data["ticket"])["status"] == "denied"
    assert write(s, "verify", token=active)["status"] == "verified"
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: write(s, "redeem", **data), range(2)))
    assert sum(item["status"] == "claimed" for item in results) == 1
    token = next(item["token"] for item in results if item["status"] == "claimed")
    assert write(s, "redeem", **data)["status"] == "denied"
    assert write(s, "verify", token=active)["status"] == "denied"
    assert write(s, "release", token=active)["status"] == "denied"
    assert write(s, "verify", token=token)["status"] == "verified"
    for value in (data["ticket"], active, token, s.write_key):
        assert value.encode() not in get(s)[1]
    assert write(s, "release", token=token)["status"] == "released"
    assert write(s, "verify", token=token)["status"] == "denied"


def test_expiry_and_cancellation_are_specific_to_the_invitation(monkeypatch):
    clock = [0.]
    monkeypatch.setattr(_access, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    a, b = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    with a, b:
        _controls.send(a, dict(key="a"*64, session="b"*32, specs={"grid": dict(initial=True)}))
        panel = _access.Panel(b, "b"*32)
        assert _controls.receive(a)["ready"]
        expired = panel.invitation()
        clock[0] = 30.
        assert panel.handle(b"/api/redeem", expired)["status"] == "denied"
        old = panel.invitation()
        current = panel.invitation()
        assert panel.invitation(old["ticket"]) == {}
        clock[0] = 59.99
        holder = panel.handle(b"/api/redeem", current)["token"]
        verify = dict(session=current["session"], token=holder)
        clock[0] = 100.
        assert panel.handle(b"/api/verify", verify)["status"] == "verified"
        clock[0] = 140.
        assert panel.handle(b"/api/verify", dict(verify, other=1))["status"] == "invalid"
        clock[0] = 3600.
        assert panel.handle(b"/api/verify", verify) == {"status": "verified", "grant": 1}
        assert panel.handle(b"/api/release", verify)["status"] == "released"
        assert panel.snapshot["grant"] == 2
        assert panel.handle(b"/api/verify", verify)["status"] == "denied"


def test_desktop_opener_never_prints_a_key_and_cancels_on_failure(dashboard, monkeypatch, capsys):
    s = dashboard
    attempts = []

    def launch(args, **kwargs):
        assert args[0] == "xdg-open"
        prefix = f"http://127.0.0.1:{s.port}/#ja-v1-{s.session_id}-"
        assert args[1].startswith(prefix)
        assert s.write_key not in args[1]
        assert kwargs["stdout"] == kwargs["stderr"] == subprocess.DEVNULL
        attempts.append(args[1][len(prefix):])
        return SimpleNamespace(returncode=int(len(attempts) == 1))

    monkeypatch.setattr(desktop.subprocess, "run", launch)
    assert not desktop.open_dashboard(s.port)
    assert write(s, "redeem", ticket=attempts[0])["status"] == "denied"
    assert desktop.open_dashboard(s.port)
    assert write(s, "redeem", ticket=attempts[1])["status"] == "claimed"
    assert capsys.readouterr() == ("", "")


def test_owner_change_before_browser_open_fails_closed(dashboard, monkeypatch):
    owner = desktop._listener(dashboard.port)
    identities = iter([owner, (owner[0], b"different")])
    monkeypatch.setattr(desktop, "_listener", lambda _: next(identities))
    monkeypatch.setattr(desktop.subprocess, "run", lambda *a, **kw: pytest.fail("Browser must stay closed"))
    assert not desktop.open_dashboard(dashboard.port)


def test_read_only_service_does_not_accept_invitations():
    with viz.start(port=port()) as session:
        with pytest.raises(ValueError):
            desktop._listener(session.port)
        assert write(session, "redeem", ticket="a"*64) == 405
        result = subprocess.run([sys.executable, "-B", "-m", "jetanvil_viz", "open",
                                 "--port", str(session.port)], cwd=Path(viz.__file__).parents[1],
                                capture_output=True, timeout=5)
        assert result.returncode and result.stdout == b"" and b"Cannot open" in result.stderr


def test_local_request_checks_kernel_pid_and_strict_records(dashboard):
    addr = _tickets.address(dashboard._proc.pid)
    message = dict(pid=os.getpid(), port=dashboard.port)
    data = json.dumps(message).encode()
    for payload in (data+b" "*512, data[:-1]+b',"pid":1}', b"[]", b"{}", b"null",
                    json.dumps(dict(message, cancel=None)).encode(),
                    json.dumps(dict(message, port=dashboard.port+1)).encode(),
                    json.dumps(dict(message, pid=os.getpid()+1)).encode()):
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as connection:
            connection.settimeout(1)
            connection.connect(addr)
            connection.send(payload)
            assert connection.recv(513) == b""
    assert issue(dashboard)["session"] == dashboard.session_id


def test_managed_service_rejects_other_callers_even_under_the_same_uid(monkeypatch):
    monkeypatch.setenv("JETANVIL_VIZ_RUNNER_PID", str(os.getpid()+1))
    with viz.start(port=port(), parameters={"grid": viz.Parameter(True)}) as s:
        assert get(s)[0] == 200
        with pytest.raises((OSError, ValueError)):
            issue(s)
        assert get(s)[0] == 200

def test_takeover_does_not_wait_for_or_repeat_an_accepted_edit(dashboard):
    import select

    s = dashboard
    first = write(s, "claim", key=s.write_key)
    item = json.loads(get(s)[1])["parameters"]["items"][0]
    edit = dict(name=item["name"], revision=0, value=False, operation="a" * 32)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(write, s, "change", token=first["token"], **edit)
        assert select.select([s._application.sock], [], [], 1)[0]
        assert future.result(timeout=3)["status"] == "waiting"
        second = write(s, "redeem", **issue(s))
        assert second["grant"] > first["grant"]
        assert write(s, "change", token=first["token"], **edit)["status"] == "denied"
        assert write(s, "change", token=second["token"], **edit)["status"] == "busy"
        calls = []
        assert s.poll(lambda *args: calls.append(args) is None) == "applied"
        assert calls == [(item["name"], False)]
        wait(lambda: not json.loads(get(s)[1])["parameters"].get("pending"))
        snapshot = json.loads(get(s)[1])["parameters"]
        assert snapshot["grant"] == second["grant"]
        assert snapshot["items"][0]["revision"] == 1
