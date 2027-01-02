"""Use a fake manager and a real pinned launcher. Never touch the workstation's login session."""

import os
import socket
import stat
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import pytest

from fixture_wheel import wheel
from test_runner import runner
from test_runner_artifacts import session
from test_runner_environment import INSTALL, REQUEST, RESOLVE, SPEC
from test_runner_process import WORKERS
from test_runner_releases import TARGET, UNLOCKED, locked, publish
from test_runner_workspace import BUNDLE


UNIT = "jetanvil-{projectId}-{environment}.service".format(**TARGET)
RUNTIME = {"type": "python", "entry": "app.py", "args": ["argument with spaces"], "env": {"SETTING": "private"}}
STATUS = "service.status"
CREATE = "service.install"
CONTROL = "service.control"
LOGS = "service.logs"


class Manager:
    def __init__(self, home):
        self.home = home
        self.path = home / ".jetanvil/services" / TARGET["projectId"] / TARGET["environment"]
        self.unit = home / ".config/systemd/user" / UNIT
        self.link = self.unit.parent / "default.target.wants" / UNIT
        self.state = "inactive"
        self.linger = False
        self.foreign = False
        self.fail = ""
        self.calls = []

    def command(self, action, *args, login=False):
        self.calls.append(action)
        if action == self.fail:
            raise runner.ServiceError(-32026 if action == "show" else -32029)
        if login:
            assert args[0] == str(os.geteuid())
            if action == "enable-linger":
                self.linger = True
            assert action in ("show-user", "enable-linger")
            return "yes" if self.linger else "no"
        if action == "daemon-reload":
            return ""
        assert args[-1] == UNIT
        if action == "show":
            if not self.unit.exists():
                return "LoadState=not-found\nActiveState=inactive"
            fragment = "foreign" if self.foreign else str(self.unit)
            state = "LoadState=loaded\nActiveState=" + self.state + "\nFragmentPath=" + fragment
            if self.state == "active":
                state += "\nMainPID=321\nNRestarts=2\nExecMainStartTimestampMonotonic=1000"
            return state
        assert action in ("start", "stop", "restart", "reset-failed")
        self.state = "active" if action in ("start", "restart") else "inactive"
        return ""

    def request(self, method=STATUS, **params):
        return runner.service_request(method, {**TARGET, **params})

    def control(self, action, revision):
        return self.request(CONTROL, action=action, expected=revision)

    def install(self, release=None, *, runtime=RUNTIME, restart="on-failure", expected=None):
        if release is None:
            with session(self.home) as call:
                release = publish(call)
        return self.request(CREATE, releaseId=release, runtime=runtime, restart=restart, expected=expected)

    def launch(self, revision):
        return subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", "-u", str(self.path / (revision + ".py")),
                                 "--jetanvil-service", revision],
                                cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, env={})


@pytest.fixture
def manager(tmp_path, monkeypatch):
    fake = Manager(tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setattr(runner, "service_command", fake.command)
    monkeypatch.setattr(runner, "__jetanvil_source__", BUNDLE["runner"], raising=False)
    return fake


@contextmanager
def rejected(code):
    with pytest.raises(runner.ServiceError) as exc:
        yield
    assert exc.value.code == code


def test_runtime_fallback_requires_private_directory_and_owned_socket(tmp_path, monkeypatch):
    parent = tmp_path / str(os.geteuid())
    parent.mkdir(mode=0o700)
    manager = parent / "systemd"
    manager.mkdir(mode=0o700)
    endpoint = manager / "private"
    assert runner.user_runtime_directory(tmp_path) is None
    endpoint.touch()
    assert runner.user_runtime_directory(tmp_path) is None
    endpoint.unlink()
    with socket.socket(socket.AF_UNIX) as sock:
        # Keep the bind address short even under long test checkout paths.
        monkeypatch.chdir(manager)
        sock.bind("private")
        assert runner.user_runtime_directory(tmp_path) == str(parent)
        parent.chmod(0o755)
        assert runner.user_runtime_directory(tmp_path) is None
        parent.chmod(0o700)
        manager.chmod(0o777)
        assert runner.user_runtime_directory(tmp_path) is None
        manager.chmod(0o700)
        actual = manager.rename(parent / "other")
        manager.symlink_to(actual)
        assert runner.user_runtime_directory(tmp_path) is None


def test_service_command_discovers_runtime_only_for_missing_user_session(monkeypatch):
    seen = []

    def command(args, **options):
        seen.append(options["env"])
        return subprocess.CompletedProcess(args, 0, b"", b"")

    monkeypatch.setattr(runner.subprocess, "run", command)
    monkeypatch.setattr(runner, "user_runtime_directory", lambda: "/run/user/test")
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/untrusted")
    runner.service_command("show")
    assert seen[-1]["XDG_RUNTIME_DIR"] == "/run/user/test"
    assert "DBUS_SESSION_BUS_ADDRESS" not in seen[-1]
    runner.service_command("show-user", "0", login=True)
    assert "XDG_RUNTIME_DIR" not in seen[-1]
    monkeypatch.setenv("XDG_RUNTIME_DIR", "/session")
    runner.service_command("show")
    assert seen[-1]["XDG_RUNTIME_DIR"] == "/session"


def test_service_rpc_handshake_unavailable_and_rejected_inputs(tmp_path):
    # An unavailable manager must not disable the other Runner capabilities.
    bundle = {**BUNDLE, "runner": BUNDLE["runner"].replace(
        'if __name__ == "__main__":', 'def service_command(*args, **kwargs): raise ServiceError(-32026)\n'
                                    'if __name__ == "__main__":')}
    with session(tmp_path, bundle=bundle) as call:
        status = call(STATUS, TARGET)
        assert not status["available"] and status["state"] == "unavailable" and status["unit"] == UNIT
        good = {**TARGET, "releaseId": "a" * 64, "expected": None, "runtime": RUNTIME, "restart": "no"}
        call(CREATE, good, -32026)
        for invalid in ({"unit": "other"}, {"command": "other"}, {"restart": "always"},
                        {"runtime": {**RUNTIME, "env": {"PATH": "other"}}},
                        {"runtime": {**RUNTIME, "entry": "../other"}}, {"expected": "invalid"}):
            call(CREATE, {**good, **invalid}, -32602)
        for method, invalid in ((CONTROL, {"action": "kill", "expected": "a" * 64}),
                                (CONTROL, {"action": "stop", "expected": None}), (LOGS, {"expected": "other"}),
                                (STATUS, {"projectId": "../../other"})):
            call(method, {**TARGET, **invalid}, -32602)
        assert not list(tmp_path.iterdir())


def test_install_manage_and_remove_one_revision(manager):
    assert manager.request()["state"] == "absent" and not list(manager.home.iterdir())
    status = manager.install()
    revision = status["revision"]
    assert status == manager.request()
    assert not status["enabled"] and status["state"] == "inactive"
    assert status["restart"] == "on-failure" and not status["linger"]
    assert "private" not in str(status) and "private" not in manager.unit.read_text()
    assert stat.S_IMODE(manager.unit.stat().st_mode) == 0o600
    for name in (".py", ".json"):
        assert stat.S_IMODE((manager.path / (revision + name)).stat().st_mode) == 0o600
    assert "Restart=on-failure" in manager.unit.read_text()
    assert "StartLimitBurst=5" in manager.unit.read_text()
    with rejected(-32027):
        manager.install(status["releaseId"])
    assert manager.control("enable", revision)["enabled"] and manager.link.readlink() == manager.unit
    assert "enable-linger" not in manager.calls
    manager.fail = "enable-linger"
    with rejected(-32031):
        manager.control("linger", revision)
    manager.fail = ""
    assert manager.control("linger", revision)["linger"] is True
    with rejected(-32028):
        manager.control("remove", revision)
    live = manager.control("start", revision)
    assert live["state"] == "active" and live["pid"] == 321 and live["restarts"] == 2
    assert live["startedAt"] and live["startedAt"] <= time.time() * 1000
    with rejected(-32028):
        manager.install(status["releaseId"], expected=revision)
    assert manager.control("restart", revision)["state"] == "active"
    assert manager.control("stop", revision)["state"] == "inactive"
    updated = manager.install(status["releaseId"], restart="no", expected=revision)
    assert updated["enabled"] and updated["revision"] != revision and updated["restart"] == "no"
    with rejected(-32027):
        manager.control("start", revision)
    revision = updated["revision"]
    assert not manager.control("disable", revision)["enabled"] and not manager.link.exists()
    manager.state = "failed"
    assert manager.control("remove", revision)["state"] == "absent"
    assert not manager.unit.exists() and not list(manager.path.iterdir())


def test_service_manifest_foreign_unit_and_link_drift_are_never_adopted(manager):
    status = manager.install()
    revision = status["revision"]
    manager.foreign = True
    with rejected(-32027):
        manager.control("start", revision)
    manager.foreign = False
    with rejected(-32027):
        manager.request(directory="elsewhere")
    for path in (manager.unit, manager.path / (revision + ".json"), manager.path / (revision + ".py")):
        original = path.read_bytes()
        path.write_bytes(original + b"x")
        with rejected(-32027):
            manager.control("remove", revision)
        assert path.read_bytes() == original + b"x"
        path.write_bytes(original)
    manager.link.parent.mkdir(mode=0o700)
    manager.link.symlink_to("/dev/null")
    with rejected(-32027):
        manager.control("disable", revision)
    assert manager.link.readlink() == Path("/dev/null")
    assert "start" not in manager.calls


@pytest.mark.parametrize("action", ["enable", "disable"])
@pytest.mark.parametrize("failure", ["daemon-reload", "fsync"])
def test_autostart_failure_restores_original_link_and_preserves_account(manager, monkeypatch, action, failure):
    status = manager.install()
    revision = status["revision"]
    if action == "disable":
        status = manager.control("enable", revision)
    manager.link.parent.mkdir(mode=0o700, exist_ok=True)
    other = manager.link.with_name("unrelated.service")
    other.symlink_to("/dev/null")

    def fail_sync(fd):
        raise OSError("sync failed")

    if failure == "fsync":
        monkeypatch.setattr(os, "fsync", fail_sync)
    else:
        manager.fail = failure
    with rejected(-32029):
        manager.control(action, revision)
    assert manager.request() == status
    assert other.readlink() == Path("/dev/null")
    assert not manager.linger and "enable-linger" not in manager.calls


@pytest.mark.parametrize("action", ["enable", "disable"])
def test_autostart_recovery_preserves_external_replacement(manager, monkeypatch, action):
    revision = manager.install()["revision"]
    if action == "disable":
        manager.control("enable", revision)

    def command(name, *args, **kwargs):
        if name == "daemon-reload":
            manager.link.unlink(missing_ok=True)
            manager.link.symlink_to("/dev/null")
            raise runner.ServiceError(-32029)
        return manager.command(name, *args, **kwargs)

    monkeypatch.setattr(runner, "service_command", command)
    with rejected(-32027):
        manager.control(action, revision)
    assert manager.link.readlink() == Path("/dev/null")


def test_service_rejects_invalid_release_and_failed_reload_preserves_previous(manager):
    with session(manager.home) as call:
        unusable = publish(call, binding=UNLOCKED)
        first = publish(call, {"app.py": b"print(1)\n"})
    with pytest.raises(runner.ReleaseUnavailable):
        manager.install(unusable)
    previous = manager.install(first)
    with session(manager.home) as call:
        second = publish(call, {"app.py": b"print(2)\n"})
    with pytest.raises(runner.ProjectDestinationError):
        manager.install(first, expected=previous["revision"])
    manager.fail = "daemon-reload"
    with rejected(-32029):
        manager.install(second, expected=previous["revision"])
    assert manager.request() == previous
    assert {p.name for p in manager.path.iterdir()} == {previous["revision"] + ext for ext in (".py", ".json")}
    old = manager.home / TARGET["directory"] / "releases" / first / "files/app.py"
    old.write_bytes(b"edited")
    with pytest.raises(runner.ProjectDestinationError):
        manager.control("start", previous["revision"])
    assert "start" not in manager.calls


def test_private_bounded_log_tail_retained_after_removal(manager):
    revision = manager.install()["revision"]
    assert manager.request(LOGS, expected=revision)["lines"] == []
    log = manager.path / "output.log"
    log.symlink_to(manager.unit)
    with rejected(-32030):
        manager.request(LOGS, expected=revision)
    log.unlink()
    log.write_text("old\n" * 110 + "\x1b[31msafe\x1b[0m\x00 text\n" + "🙂" * 600)
    log.chmod(0o600)
    result = manager.request(LOGS, expected=revision)
    assert result["truncated"] and len(result["lines"]) == 100
    assert result["lines"][-2:] == ["safe  text", "🙂" * 512]
    manager.control("remove", revision)
    assert log.exists()


@pytest.fixture
def notified(manager, monkeypatch):
    # Exercise the actual installed boot path, substituting the manager's readiness
    # handshake only. Isolated CI environments need not permit binding AF_UNIX sockets.
    source = BUNDLE["runner"].replace("        notify_service_ready()", "        print('READY=1', flush=True)")
    monkeypatch.setattr(runner, "__jetanvil_source__", source)
    return manager


def test_installed_python_workers_use_the_pinned_release_after_an_update(notified):
    with session(notified.home) as call:
        files = {**WORKERS, "src/node.py": WORKERS["src/node.py"] + b"open('camera_web.log', 'a').close()\n"}
        release = publish(call, files)
    runtime = {**RUNTIME, "entry": "src/app.py", "args": ["fork", "spawn", "forkserver"]}
    revision = notified.install(release, runtime=runtime)["revision"]
    with session(notified.home) as call:
        publish(call, {"app.py": b"print('new')\n"})
    for _ in range(2):
        with notified.launch(revision) as process:
            assert process.wait(timeout=5) == 0
        lines = (notified.path / "output.log").read_text().splitlines()
        assert lines[-4:] == ["worker 17"] * 3 + ["sibling 17"]
        assert not list(notified.home.rglob("__pycache__"))
        assert (notified.home / TARGET["directory"] / "releases" / release / "files/camera_web.log").exists()


def test_installed_binary_launch_keeps_exit_status_and_rotates_previous_logs(notified):
    manager = notified
    binary = {"type": "binary", "entry": "bin/check", "args": ["two words"], "env": {}}
    with session(manager.home) as call:
        release = publish(call, {"bin/check": b'#!/bin/sh\necho "$1" >&2\nexit 17\n'})
    status = manager.install(release, runtime=binary)
    log = manager.path / "output.log"
    log.write_bytes(b"a" * (1024 * 1024) + b"\n")
    log.chmod(0o600)
    with manager.launch(status["revision"]) as process:
        assert process.wait(timeout=4) == 17
    assert log.read_text().splitlines()[-2:] == ["READY=1", "two words"]
    assert (manager.path / "output.log.1").stat().st_size > 1024 * 1024


@pytest.mark.parametrize("mode", ["isolated", "ros2"])
def test_installed_launcher_pins_verified_code_and_venv_and_owns_process_lock(notified, monkeypatch, mode):
    manager = notified
    old = b"""#!/usr/bin/python3
import os, demo_pkg, sys, time
print('old', demo_pkg.version, os.getpid(), sys.argv[1], os.environ['SETTING'])
time.sleep(20)
"""
    wheel(manager.home)
    with session(manager.home) as call:
        spec = {**SPEC, "mode": mode, "lock": call(RESOLVE, {**REQUEST, "mode": mode})["lock"]}
        prefix = call(INSTALL, {**REQUEST, **spec})["directory"]
        release = publish(call, {"app.py": old}, locked(spec))
    with open(os.devnull) as stdin:
        monkeypatch.setattr(sys, "stdin", stdin)
        status = manager.install(release)
    assert status["lockDigest"] == locked(spec)["lockDigest"]
    with session(manager.home) as call:
        publish(call, {"app.py": b"print('new')\n"})
    revision = status["revision"]
    with manager.launch(revision) as process:
        try:
            for _ in range(200):
                lines = manager.request(LOGS, expected=revision)["lines"]
                # The program can have written half of its line.
                if any(line.startswith("old 1.0 ") and line.endswith(" private") for line in lines):
                    break
                time.sleep(0.02)
            assert lines[-2:] == ["READY=1", f"old 1.0 {process.pid} argument with spaces private"]
            with session(manager.home) as call:
                assert call("project.inspect", TARGET)["busy"]
        finally:
            process.terminate()
    with session(manager.home) as call:
        assert not call("project.inspect", TARGET)["busy"]
    (Path(prefix) / "unexpected").write_text("drift")
    with manager.launch(revision) as process:
        assert process.wait(timeout=5) != 0


def test_inactive_service_retains_its_release_until_explicitly_removed(manager):
    status = manager.install()
    with session(manager.home) as call:
        current = publish(call, {"app.py": b"print(1)\n"})
        selection = {**TARGET, "releaseId": status["releaseId"], "expectedCurrent": current}
        call("project.delete", selection, -32066)
        manager.control("remove", status["revision"])
        assert call("project.delete", selection)["deleted"]


def test_foreground_setup_checks_units_without_a_user_bus(manager):
    """Loss of the systemd bus must not turn an installed service into an absent one."""
    guarded = {**TARGET, "foregroundOnly": True}
    manager.fail = "show"
    assert manager.request(foregroundOnly=True)["state"] == "unavailable"
    assert not list(manager.home.iterdir())
    manager.fail = ""
    installed = manager.install()
    manager.control("start", installed["revision"])
    manager.fail = "show"
    assert manager.request()["state"] == "unavailable"
    with rejected(-32073):
        manager.request(foregroundOnly=True)
    with session(manager.home) as call:
        call("project.begin", {**guarded, "files": []}, -32602)
        files = [{"path": "other.py", "size": 0, "sha256": "a" * 64, "executable": False}]
        call("project.begin", {**guarded, "files": files}, -32073)
        call("project.status", {**guarded, "files": files}, -32602)
        call("project.begin", {**TARGET, "foregroundOnly": 1, "files": files}, -32602)
        call(STATUS, {**TARGET, "foregroundOnly": False}, -32602)
        assert call("project.status", {**TARGET, "files": files})["previous"] == installed["releaseId"]
    manager.unit.unlink()
    manager.link.parent.mkdir(mode=0o700, exist_ok=True)
    manager.link.symlink_to(manager.unit)
    with rejected(-32073):
        manager.request(foregroundOnly=True)
    assert manager.request(foregroundOnly=True, environment="other", directory="apps/other")["state"] == "unavailable"


def test_missing_native_dependency_cannot_install_or_restart_a_service(manager, monkeypatch):
    binary = {"type": "binary", "entry": "bin/check", "args": [], "env": {}}
    with session(manager.home) as call:
        release = publish(call, {"bin/check": b"#!/bin/sh\nexit 0\n"})
    report = {"missing": ["libtest.so.1"], "versions": [], "packages": []}
    monkeypatch.setattr(runner, "library_report", lambda *_, launch: report if launch else None)
    with pytest.raises(runner.NativeLibraryError):
        manager.install(release, runtime=binary)
    assert not manager.unit.exists()
    monkeypatch.setattr(runner, "library_report", lambda *_, **__: None)
    revision = manager.install(release, runtime=binary)["revision"]
    manager.control("start", revision)
    monkeypatch.setattr(runner, "library_report", lambda *_, launch: report if launch else None)
    with pytest.raises(runner.NativeLibraryError):
        manager.control("restart", revision)
    assert manager.state == "active" and "restart" not in manager.calls
    manager.control("stop", revision)
    assert manager.state == "inactive"
