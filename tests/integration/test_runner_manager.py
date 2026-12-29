"""Use an isolated fake account. Never start a real systemd unit from pytest."""

import os
from types import SimpleNamespace

import pytest

from test_runner import runner
from test_runner_workspace import rpc


ID = "b" * 32
BOOT = "a" * 32


@pytest.fixture
def account(monkeypatch, tmp_path):
    model = SimpleNamespace(runtime=tmp_path / "runtime", running=False, occupied=False,
                            busy=False, calls=[], standard=False, invocation=ID)
    monkeypatch.setattr(runner, "SESSION_RUNTIME", model.runtime)
    monkeypatch.setattr(runner, "user_runtime_directory", lambda: str(model.runtime))
    monkeypatch.setattr(runner, "optional", lambda key: BOOT if key.endswith("/boot_id") else "tegra")
    mock_os = SimpleNamespace(**vars(os))
    def file_stat(fd):
        info = os.fstat(fd)
        return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_nlink=info.st_nlink, st_size=info.st_size,
                               st_ctime_ns=info.st_ctime_ns)

    mock_os.fstat = file_stat
    mock_os.geteuid = lambda: 0
    mock_os.uname = lambda: SimpleNamespace(machine="aarch64")
    mock_os.environ = {"HOME": "/root"}
    mock_os.access = lambda *args: True
    mock_os.path = SimpleNamespace(samefile=lambda *args: True, lexists=lambda path: path == model.runtime and model.running)
    monkeypatch.setattr(runner, "os", mock_os)

    def user(*args):
        if not (model.running or model.standard):
            raise runner.ServiceError(-32026)
        if args[0] == "list-units":
            manager = "init.scope loaded active running System and Service Manager"
            return manager + ("\napp.service loaded active running" if model.busy else "")
        return ""

    def system(tool, *args, **kwargs):
        if tool == "loginctl":
            return "session" if model.occupied else ""
        if tool == "systemctl" and args[0] == "show":
            unit = args[-1]
            if unit != runner.SESSION_UNIT:
                return "ActiveState=inactive"
            if not model.running:
                return "LoadState=not-found"
            return ("LoadState=loaded\nActiveState=active\nTransient=yes\nMainPID=300\n"
                    f"Description={runner.SESSION_DESCRIPTION}\nInvocationID={model.invocation}\n"
                    f"ActiveEnterTimestampMonotonic={int(runner.time.monotonic() * 1000000)}")
        model.calls.append((tool, *args))
        if tool == "systemd-run":
            model.runtime.mkdir()
            model.running = True
        else:
            assert tool == "systemctl" and args == ("stop", runner.SESSION_UNIT)
            model.running = False

    monkeypatch.setattr(runner, "manager_command", system)
    monkeypatch.setattr(runner, "service_command", user)
    return model


def control(action, expected):
    return runner.manager_request(runner.SESSION_CONTROL, {"action": action, "expected": expected})


def test_temporary_session_is_explicit_fixed_and_bound_to_the_invocation(account):
    status = runner.manager_request(runner.SESSION_STATUS, {})
    assert status == runner.session_view("missing", "no-manager", "start", BOOT)
    assert not account.calls
    with pytest.raises(runner.ServiceError):
        control("start", ID)
    active = control("start", BOOT)
    assert 1498 <= active["remainingSeconds"] <= 1500 and active["change"] == "stop"
    assert runner.inspect_user_manager()["token"] == ID
    command, = account.calls
    assert "--property=RuntimeMaxSec=1500" in command and "--collect" in command
    assert command[-3:] == ("/usr/lib/systemd/systemd", "--user", "--unit=basic.target")
    assert not any(s in command for s in ("sudo", "enable-linger", "enable", "/bin/sh"))
    with pytest.raises(runner.ServiceError):
        control("start", BOOT)
    with pytest.raises(runner.ServiceError):
        control("stop", BOOT)
    assert control("stop", ID) == status
    assert account.calls[-1] == ("systemctl", "stop", runner.SESSION_UNIT)


@pytest.mark.parametrize("conflict", ["busy", "occupied", "missing-proof", "replacement", "normal"])
def test_user_manager_refuses_other_sessions_and_active_work(account, conflict):
    if conflict == "normal":
        account.standard = True
        assert runner.inspect_user_manager()["state"] == "available"
    else:
        control("start", BOOT)
        if conflict == "missing-proof":
            (account.runtime / runner.SESSION_RECEIPT).unlink()
        elif conflict == "replacement":
            account.invocation = BOOT
        else:
            setattr(account, conflict, True)
    assert runner.inspect_user_manager()["change"] is None
    changes = account.calls.copy()
    for action, token in (("stop", ID), ("start", BOOT)):
        with pytest.raises(runner.ServiceError):
            control(action, token)
    assert account.calls == changes


def test_user_manager_requires_dedicated_idle_root_session(account, monkeypatch):
    account.occupied = True
    assert runner.inspect_user_manager()["reason"] == "occupied"
    with pytest.raises(runner.ServiceError):
        control("start", BOOT)
    monkeypatch.setattr(runner.os, "geteuid", lambda: 1000)
    assert runner.inspect_user_manager()["reason"] == "unsupported"
    assert not account.calls


def test_session_rpc_does_not_accept_units_commands_or_durations(tmp_path):
    start = {"action": "start", "expected": BOOT}
    cases = [{}, {**start, "action": "restart"}, {**start, "expected": "invalid"},
             {**start, "unit": "user@0"}, {**start, "duration": 0}, {**start, "command": "true"}]
    replies = rpc(tmp_path, ("session.status", start), *(("session.control", args) for args in cases))
    assert all(reply["error"]["code"] == -32602 for reply in replies)
