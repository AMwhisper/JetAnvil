"""Exercise the workspace transaction on real deployments with a disposable user-manager substitute."""

import os
import signal
import sys
import time
from contextlib import ExitStack
from pathlib import Path

import pytest

from fixture_wheel import wheel
from test_runner import runner
from test_runner_artifacts import session
from test_runner_environment import INSTALL, REQUEST, RESOLVE, SPEC
from test_runner_orchestration import POLICY, UPSTREAM, install
from test_runner_project import COMMIT, plan, upload
from test_runner_releases import SOURCE, TARGET, locked
from test_runner_services import CONTROL, manager, rejected
from test_runner_workspace import rpc

VERIFY = "workspace.verify"
ROLLBACK = "workspace.rollback"
ORDER = [UPSTREAM, TARGET]
LINKS = ["comm_node", "Autoaim_2026"]
UNITS = list(map(runner.service_name, ORDER))


def test_workspace_rpc_requires_bounded_unique_complete_members(tmp_path):
    item = {**UPSTREAM, "releaseId": "a" * 64, "expected": "b" * 64, "expectedCurrent": "a" * 64,
            "lockDigest": None, "state": "active"}
    other = {**item, **TARGET, "definition": "e" * 64}
    bad = [None, [], [item] * 33, [None], [item, item], [item, other],
           [item, {**item, "projectId": TARGET["projectId"]}]]
    for patch in ({"unit": "anything"}, {"runtime": {}}, {"expected": None}, {"state": "failed"},
                  {"directory": "../wrong"}, {"expectedCurrent": "f" * 64}, {"lockDigest": "bad"}):
        bad.append([{**item, **patch}])
    replies = rpc(tmp_path, *((VERIFY, {"members": value}) for value in bad), (ROLLBACK, {"members": [item]}))
    assert all(response["error"]["code"] == -32602 for response in replies)
    assert not list(tmp_path.iterdir())


class Workspace:
    def __init__(self, manager):
        self.manager = manager
        self.states = dict.fromkeys(UNITS, "inactive")
        self.actions = []
        self.failure = lambda action, unit: False
        self.unhealthy = set()

    def command(self, action, *args, login=False, deadline=None):
        if login or action == "daemon-reload":
            return self.manager.command(action, *args, login=login)
        unit = args[-1]
        path = self.manager.unit.with_name(unit)
        if action == "show":
            if not path.exists():
                return "LoadState=not-found\nActiveState=inactive"
            state = self.states.setdefault(unit, "inactive")
            props = f"LoadState=loaded\nFragmentPath={path}\nActiveState={state}"
            if state == "active" and unit not in self.unhealthy:
                revision = path.read_bytes().splitlines()[0].decode().split()[-1]
                props += f"\nMainPID=42\nStatusText=JetAnvil {revision} 42 healthy 0 1 {time.monotonic_ns() // 1000000}"
            return props
        assert action in ("start", "stop", "reset-failed")
        self.actions.append((action, unit))
        if self.failure(action, unit):
            raise runner.ServiceError(-32029)
        self.states[unit] = "active" if action == "start" else "inactive"
        return ""

    def status(self):
        return [self.manager.request(**target) for target in ORDER]

    def current(self):
        active = [self.manager.home / target["directory"] / "current" for target in ORDER]
        for name, current in zip(LINKS, active):
            assert (self.manager.home / "JetAnvil" / name).samefile(current)
        return [current.readlink().parent.name for current in active]

    def select(self, checkpoint=None):
        members = []
        for i, (target, status, current) in enumerate(zip(ORDER, self.status(), self.current())):
            member = checkpoint["members"][i] if checkpoint else {
                **target, "releaseId": status["releaseId"], "lockDigest": status["lockDigest"]}
            members.append({**member, "expected": status["revision"], "expectedCurrent": current,
                            "state": status["state"]})
        return {"members": members}

    def deploy(self, version, *, update=True, binding=None):
        self.states = dict.fromkeys(UNITS, "inactive")
        with session(self.manager.home) as call:
            for i, target in enumerate(ORDER):
                data = {"app.py": f"version = {version}\n".encode()}
                request = {**plan(data, project=target["projectId"]), "linkName": LINKS[i],
                           "binding": binding if i and binding else SOURCE}
                release = call(COMMIT, upload(call, request, data, [0]))["previous"]
                if update:
                    previous = self.manager.request(**target)["revision"]
                    policy = POLICY if not i else {**POLICY, "dependsOn": [UPSTREAM]}
                    install(self.manager, release, policy, target, previous)
        self.states = dict.fromkeys(UNITS, "active")


@pytest.fixture
def workspace(manager, monkeypatch):
    group = Workspace(manager)
    monkeypatch.setattr(runner, "service_command", group.command)
    with open(os.devnull) as stdin:
        monkeypatch.setattr(sys, "stdin", stdin)
        group.deploy(1)
        yield group


def test_workspace_captures_only_healthy_pins_and_verifies_without_mutation(workspace):
    selection = workspace.select()
    original = workspace.manager.unit.read_bytes()
    checkpoint = runner.workspace_request(VERIFY, selection)
    assert all(set(m) == {*runner.PROJECT_TARGET, "releaseId", "definition", "lockDigest"}
               for m in checkpoint["members"])
    assert "private" not in str(checkpoint)
    assert runner.workspace_request(VERIFY, workspace.select(checkpoint)) == checkpoint
    with rejected(-32058):
        runner.workspace_request(ROLLBACK, workspace.select(checkpoint))
    workspace.unhealthy.add(UNITS[1])
    with rejected(-32058):
        runner.workspace_request(VERIFY, selection)
    workspace.unhealthy.clear()
    workspace.deploy(2, update=False)
    with rejected(-32058):
        runner.workspace_request(VERIFY, {**selection, "members": [
            {**m, "releaseId": current, "expectedCurrent": current}
            for m, current in zip(selection["members"], workspace.current())]})
    assert not workspace.actions and workspace.manager.unit.read_bytes() == original


def test_workspace_rejects_partial_graph_wrong_order_and_late_drift_before_stopping(workspace):
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    workspace.deploy(2)
    current = workspace.current()
    a, b = workspace.select(checkpoint)["members"]
    for members in ([b, a], [a], [b], [a, {**b, "definition": "3" * 64}], [a, {**b, "lockDigest": "f" * 64}],
                    [a, {**b, "expectedCurrent": a["expectedCurrent"]}], [a, {**b, "expected": a["expected"]}],
                    [a, {**b, "state": "inactive"}], [a, {**b, "releaseId": a["releaseId"]}]):
        with rejected(-32058):
            runner.workspace_request(ROLLBACK, {"members": members})
    with ExitStack() as pins:
        runner.project_root(pins, TARGET, False)
        with rejected(-32058):
            runner.workspace_request(ROLLBACK, {"members": [a, b]})
    old = workspace.manager.home / b["directory"] / "releases" / b["releaseId"] / "files" / "app.py"
    old.write_text("changed\n")
    with rejected(-32058):
        runner.workspace_request(ROLLBACK, {"members": [a, b]})
    assert workspace.current() == current and not workspace.actions


def test_workspace_rebinds_service_and_environment_with_dependencies_and_autostart(workspace):
    home = workspace.manager.home
    wheel(home)
    with session(home) as call:
        lock = call(RESOLVE, REQUEST)
        spec = {**SPEC, "lock": lock["lock"]}
        env = call(INSTALL, {**REQUEST, **spec})
    binding = locked(spec)
    workspace.deploy(2, binding=binding)
    old = workspace.current()
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    workspace.deploy(3)
    workspace.manager.request(CONTROL, expected=workspace.status()[1]["revision"], action="enable")
    workspace.states[UNITS[1]] = "inactive"
    selected = workspace.select(checkpoint)
    assert runner.workspace_request(ROLLBACK, selected) == checkpoint
    assert workspace.actions == [("stop", UNITS[0]), ("start", UNITS[0]), ("start", UNITS[1])]
    assert workspace.current() == old
    statuses = workspace.status()
    assert all(s["health"]["state"] == "healthy" for s in statuses)
    assert [s["releaseId"] for s in statuses] == old
    assert statuses[1]["lockDigest"] == binding["lockDigest"] and statuses[1]["enabled"]
    assert runner.workspace_request(VERIFY, workspace.select()) == checkpoint
    with rejected(-32058):
        runner.workspace_request(ROLLBACK, selected)
    (Path(env["directory"]) / "pyvenv.cfg").write_text("changed")
    with rejected(-32058):
        runner.workspace_request(VERIFY, workspace.select())


@pytest.mark.parametrize("failure", ["stop", "switch", "unit", "start", "health"])
def test_workspace_compensates_partial_publication_and_startup(workspace, monkeypatch, failure):
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    workspace.deploy(2)
    # Both service pins and both 'current' links may differ before the transaction.
    workspace.deploy(3, update=False)
    original = workspace.select()
    units = [workspace.manager.unit.with_name(name) for name in UNITS]
    raw = [unit.read_bytes() for unit in units]
    fired = False

    def fail_once(where):
        nonlocal fired
        if not fired and where == failure:
            fired = True
            return True
        return False

    def command_failed(action, unit):
        if action == "stop" and unit == UNITS[0]:
            return fail_once("stop")
        if action == "start" and unit == UNITS[1]:
            if fail_once("health"):
                workspace.unhealthy.add(unit)
            else:
                workspace.unhealthy.discard(unit)
            return fail_once("start")
        return False

    workspace.failure = command_failed
    switch = runner.switch_project
    publish_unit = runner.UserService.publish

    def change_current(root, release, expected):
        switch(root, release, expected)
        if release == checkpoint["members"][1]["releaseId"] and fail_once("switch"):
            raise OSError("failed fsync after the second rename")

    def change_unit(service, data):
        if service.unit == UNITS[1] and fail_once("unit"):
            raise OSError("failed to publish the second unit")
        return publish_unit(service, data)

    monkeypatch.setattr(runner, "switch_project", change_current)
    monkeypatch.setattr(runner.UserService, "publish", change_unit)
    with rejected(-32059):
        runner.workspace_request(ROLLBACK, workspace.select(checkpoint))
    assert fired
    assert workspace.actions[:2] == [("stop", UNITS[1]), ("stop", UNITS[0])]
    assert workspace.select() == original
    assert [unit.read_bytes() for unit in units] == raw
    assert all(status["health"]["state"] == "healthy" for status in workspace.status())
    assert len(list(workspace.manager.path.glob("*.py"))) == 1


def test_workspace_marks_recovery_uncertain_if_previous_release_cannot_start(workspace):
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    workspace.deploy(2)
    before = workspace.current()
    workspace.failure = lambda action, unit: action == "start" and unit == UNITS[0]
    with rejected(-32060):
        runner.workspace_request(ROLLBACK, workspace.select(checkpoint))
    assert workspace.current() == before
    assert all(status["state"] == "inactive" for status in workspace.status())
    assert ("start", UNITS[1]) not in workspace.actions


def test_workspace_pin_current_split_hangup_protection_and_order(workspace):
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    original = workspace.select()
    workspace.deploy(2, update=False)
    handlers = [signal.getsignal(sig) for sig in (signal.SIGHUP, signal.SIGTERM)]

    def check_guard(action, unit):
        assert signal.getsignal(signal.SIGHUP) == signal.SIG_IGN
        assert signal.getsignal(signal.SIGTERM) == signal.SIG_IGN
        return False

    workspace.failure = check_guard
    assert runner.workspace_request(ROLLBACK, workspace.select(checkpoint)) == checkpoint
    assert [signal.getsignal(sig) for sig in (signal.SIGHUP, signal.SIGTERM)] == handlers
    assert workspace.select() == original
    assert workspace.actions == [("stop", UNITS[1]), ("stop", UNITS[0]), ("start", UNITS[0]), ("start", UNITS[1])]


def test_library_preflight_precedes_all_workspace_stops_but_never_runs_on_preview(workspace, monkeypatch):
    checkpoint = runner.workspace_request(VERIFY, workspace.select())
    workspace.deploy(2)
    current = workspace.current()
    original = runner.service_plan

    def check(stack, request, *, preflight=False):
        if preflight and request["releaseId"] == checkpoint["members"][1]["releaseId"]:
            raise runner.NativeLibraryError({"missing": ["libtest.so"], "versions": [], "packages": []})
        return original(stack, request)

    monkeypatch.setattr(runner, "service_plan", check)
    assert runner.workspace_request(VERIFY, workspace.select(checkpoint)) == checkpoint
    with pytest.raises(runner.NativeLibraryError):
        runner.workspace_request(ROLLBACK, workspace.select(checkpoint))
    assert not workspace.actions and workspace.current() == current
