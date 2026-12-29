"""Supervised service tests use temporary releases and a fake per-account user manager."""

import os
import signal
import socket
import subprocess
import time

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_project import SECOND, plan
from test_runner_releases import TARGET, publish
from test_runner_services import BUNDLE, CONTROL, CREATE, RUNTIME, manager, rejected


UPSTREAM = {k: v for k, v in plan(project=SECOND).items() if k != "files"}
PROCESS = {"type": "process", "timeoutSeconds": 3, "intervalSeconds": 1, "retries": 2}
TCP = {**PROCESS, "type": "tcp", "port": 40123}
POLICY = {"health": PROCESS, "dependsOn": []}
STOPPED = {"state": "stopped", "checkedAt": None, "failures": 0}
APP = b"import os, time\nprint('Application pid', os.getpid())\ntime.sleep(30)\n"


def install(manager, release, policy=POLICY, target=TARGET, expected=None, restart="on-failure"):
    return manager.request(CREATE, **target, releaseId=release, runtime=RUNTIME, restart=restart,
                           orchestration=policy, expected=expected)


def test_orchestration_rejects_arbitrary_targets_probes_and_excessive_budgets(manager):
    malformed = [None, "always", {}, {**POLICY, "unknown": True}, {"health": PROCESS},
                 {**POLICY, "dependsOn": None}, {**POLICY, "dependsOn": [TARGET]},
                 {**POLICY, "dependsOn": [{**TARGET, "directory": "elsewhere"}]},
                 {**POLICY, "dependsOn": [UPSTREAM, {**UPSTREAM, "directory": "another"}]},
                 {**POLICY, "dependsOn": [{**UPSTREAM, "name": "other"}]},
                 {**POLICY, "dependsOn": [{**UPSTREAM, "directory": "../outside"}]},
                 {**POLICY, "dependsOn": [{**UPSTREAM, "environment": f"env{i}", "directory": f"p{i}"}
                                          for i in range(17)]}]
    bad = [None, {}, {"type": "process"}, {**PROCESS, "port": 3}, {**PROCESS, "type": "tcp"},
           {**TCP, "host": "example.org"}, {**TCP, "command": "hello"}, {**PROCESS, "type": "exec"}]
    for key, maximum in (("intervalSeconds", 30), ("timeoutSeconds", 120), ("retries", 10), ("port", 65535)):
        bad.extend({**TCP, key: v} for v in (0, True, 1.5, "1", maximum + 1))
    malformed.extend({**POLICY, "health": v} for v in bad)
    for policy in malformed:
        with pytest.raises(ValueError):
            install(manager, "a" * 64, policy)
    assert not manager.calls and not list(manager.home.iterdir())


@pytest.fixture
def graph(manager, monkeypatch):
    # Read the real, independently installed receipts. Only manager responses are fake.
    def command(action, *args, deadline=None, login=False):
        if action == "show" and args[-1] != manager.unit.name:
            unit = manager.unit.with_name(args[-1])
            if not unit.exists():
                return "LoadState=not-found\nActiveState=inactive"
            return "LoadState=loaded\nActiveState=inactive\nFragmentPath=" + str(unit)
        return manager.command(action, *args, login=login)

    monkeypatch.setattr(runner, "service_command", command)
    return manager


def test_supervision_install_requires_verified_supervised_graph_and_does_not_start_dependencies(graph):
    with session(graph.home) as call:
        first = publish(call)
        second = publish(call, project=SECOND)
    dependent = {**POLICY, "dependsOn": [UPSTREAM]}
    with rejected(-32032):
        install(graph, first, dependent)
    plain = graph.install(first)
    assert "orchestration" not in plain and "health" not in plain
    with rejected(-32032):
        install(graph, second, {**POLICY, "dependsOn": [TARGET]}, UPSTREAM)
    graph.control("remove", plain["revision"])
    upstream = install(graph, second, target=UPSTREAM)
    with rejected(-32032):
        install(graph, first, {**POLICY, "dependsOn": [{**UPSTREAM, "directory": "another"}]})
    status = install(graph, first, dependent, restart="no")
    assert status["health"] == STOPPED and status["orchestration"] == dependent
    assert graph.request() == status and not status["enabled"]
    unit = graph.unit.read_text()
    assert "KillMode=mixed\n" in unit
    assert "After=" + upstream["unit"] + "\n" in unit and "Restart=no\n" in unit
    assert not any(key in unit for key in ("Requires=", "Wants=", "private", "argument with spaces"))
    with rejected(-32032):
        install(graph, second, {**POLICY, "dependsOn": [TARGET]}, UPSTREAM, upstream["revision"])
    assert graph.request(**UPSTREAM) == upstream
    assert "start" not in graph.calls and "enable-linger" not in graph.calls
    # An explicit update to a P2.25-style service really removes supervision.
    updated = graph.install(first, expected=status["revision"])
    assert "health" not in updated and "After=" not in graph.unit.read_text()
    assert "KillMode=control-group\n" in graph.unit.read_text()


def test_graph_walk_detects_indirect_cycles_and_bounds_shared_subgraphs(monkeypatch):
    def target(index):
        return {**TARGET, "environment": "env" + str(index), "directory": "p" + str(index)}

    def lookup(node, deadline):
        called.append(node)
        return {"orchestration": {**POLICY, "dependsOn": edges[node["environment"]]}}

    monkeypatch.setattr(runner, "dependency_status", lookup)
    root = {**target(0), "orchestration": {**POLICY, "dependsOn": [target(1), target(2)]}}
    called = []
    edges = {"env1": [target(2)], "env2": [target(0)]}
    with rejected(-32032):
        runner.validate_service_graph(root)
    edges["env2"] = []
    called.clear()
    runner.validate_service_graph(root)
    assert called == [target(1), target(2)]
    edges = {f"env{i}": [target(i + 1)] for i in range(1, 65)}
    with rejected(-32032):
        runner.validate_service_graph(root)


def test_reverse_dependencies_survive_workspace_switch_and_block_removal_or_downgrade(graph):
    with session(graph.home) as call:
        upstream = install(graph, publish(call, project=SECOND), target=UPSTREAM)
        child = install(graph, publish(call), {**POLICY, "dependsOn": [UPSTREAM]})
    # Neither RPC carries a workspace, profile or list of downstream members.
    selection = {**UPSTREAM, "expected": upstream["revision"]}
    with rejected(-32033):
        graph.request(CONTROL, **selection, action="remove")
    with rejected(-32033):
        graph.request(CREATE, **selection, runtime=RUNTIME, releaseId=upstream["releaseId"], restart="no")
    assert graph.request(**UPSTREAM) == upstream
    # Copied or linked unit files have no verified receipt for the new identity.
    copied = graph.unit.with_name(runner.service_name({**TARGET, "environment": "copied"}))
    copied.write_bytes(graph.unit.read_bytes())
    copied.chmod(0o600)
    alias = graph.unit.with_name(runner.service_name({**TARGET, "environment": "alias"}))
    alias.symlink_to(copied)
    graph.control("remove", child["revision"])
    assert graph.request(CONTROL, **selection, action="remove")["state"] == "absent"
    assert copied.is_file() and alias.readlink() == copied


def test_status_never_reuses_a_previous_invocation_or_stale_heartbeat(manager, monkeypatch):
    with session(manager.home) as call:
        status = install(manager, publish(call))
    messages = []
    monkeypatch.setattr(runner, "notify_service", messages.append)
    monitor = runner.ServiceMonitor(status["revision"], POLICY)
    monitor.report("healthy", ready=True)
    ready, text = messages.pop().splitlines()
    assert ready == "READY=1"
    props = {"ActiveState": "active", "MainPID": str(os.getpid()), "StatusText": text.removeprefix("STATUS=")}
    health = runner.service_health(props, status["revision"], 1)
    assert health["state"] == "healthy" and health["failures"] == 0 and health["checkedAt"] > 0
    for changed in ({"MainPID": "0"}, {"StatusText": "untrusted"},
                    {"StatusText": props["StatusText"].rsplit(" ", 1)[0] + " 0"}):
        assert runner.service_health({**props, **changed}, status["revision"], 1)["state"] == "unhealthy"
    assert runner.service_health(props, "f" * 64, 1)["state"] == "unhealthy"
    assert runner.service_health({**props, "ActiveState": "inactive"}, status["revision"], 1) == STOPPED


def test_tcp_probe_is_ipv4_loopback_only_and_sends_no_payload(monkeypatch):
    class Probe:
        def __init__(self, family, kind):
            assert family == socket.AF_INET and kind == socket.SOCK_STREAM

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def settimeout(self, seconds):
            assert 0 < seconds <= 1

        def connect(self, endpoint):
            assert endpoint == ("127.0.0.1", TCP["port"])
            if blocked:
                raise ConnectionRefusedError

    class Child:
        pid = os.getpid()

        def poll(self):
            return None

    monkeypatch.setattr(socket, "socket", Probe)
    blocked = False
    assert runner.service_probe(Child(), TCP)
    blocked = True
    assert not runner.service_probe(Child(), TCP)


def test_late_probe_does_not_publish_readiness(monkeypatch):
    clock = [0.0]
    messages = []

    class Child:
        def wait(self, timeout):
            clock[0] += timeout
            raise subprocess.TimeoutExpired("child", timeout)

    def late(*args):
        clock[0] += 3
        return True

    monkeypatch.setattr(runner.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(runner, "service_probe", late)
    monkeypatch.setattr(runner, "notify_service", messages.append)
    assert runner.ServiceMonitor("a" * 64, POLICY).watch(Child()) == 1
    assert len(messages) == 1 and "unhealthy" in messages[0] and "READY=1" not in messages[0]


# Exercise the actual installed supervisor across subprocesses. Only manager
# datagrams, status replies and the synthetic listener availability are simulated.
STUB = '''
def notify_service(message):
    print(message, flush=True)

def service_command(action, *args, **kwargs):
    if action != "show":
        raise RuntimeError
    return (Path(os.environ["HOME"]) / "upstream").read_text()

process_probe = service_probe
def service_probe(child, health):
    if health["type"] == "tcp" and (Path(os.environ["HOME"]) / "closed").exists():
        return False
    return process_probe(child, {"type": "process"})
'''


@pytest.fixture
def supervised(graph, monkeypatch):
    marker = 'if __name__ == "__main__":'
    source = BUNDLE["runner"].replace(marker, STUB + "\n" + marker)
    monkeypatch.setattr(runner, "__jetanvil_source__", source)
    return graph


def wait_for(manager, text):
    log = manager.path / "output.log"
    for _ in range(400):
        if log.exists() and text in log.read_text():
            return log.read_text()
        time.sleep(0.01)
    pytest.fail("Missing " + text + " in " + (log.read_text() if log.exists() else "empty log"))


def test_unready_tcp_never_signals_ready_before_the_startup_deadline(supervised):
    host = supervised
    with session(host.home) as call:
        status = install(host, publish(call, {"app.py": APP}),
                         {**POLICY, "health": {**TCP, "timeoutSeconds": 1, "retries": 1}})
    (host.home / "closed").touch()
    started = time.monotonic()
    with host.launch(status["revision"]) as proc:
        assert proc.wait(timeout=4) == 1
    assert time.monotonic() - started >= 1
    assert "READY=1" not in wait_for(host, "Service health: unhealthy")


def test_supervisor_rechecks_health_after_ready_and_stops_only_its_child(supervised):
    host = supervised
    with session(host.home) as call:
        status = install(host, publish(call, {"app.py": APP}), {**POLICY, "health": TCP})
    with host.launch(status["revision"]) as proc:
        try:
            log = wait_for(host, "READY=1")
            pid = int(log.split("Application pid ")[1].splitlines()[0])
            with session(host.home) as call:
                assert call("project.inspect", TARGET)["busy"]
                # The running supervisor must not hold a publication lock.
                publish(call, {"app.py": b"pass\n"})
            (host.home / "closed").touch()
            wait_for(host, "Service health: degraded")
            assert proc.poll() is None
            assert proc.wait(timeout=4) == 1
            assert wait_for(host, "Service health: unhealthy").count("READY=1") == 1
            with pytest.raises(ProcessLookupError):
                os.kill(pid, 0)
        finally:
            proc.terminate()
    with session(host.home) as call:
        assert not call("project.inspect", TARGET)["busy"]


def test_supervised_process_waits_for_verified_dependency_and_stops_on_loss(supervised):
    host = supervised
    with session(host.home) as call:
        upstream = install(host, publish(call, project=SECOND), target=UPSTREAM)
        status = install(host, publish(call, {"app.py": APP}), {**POLICY, "dependsOn": [UPSTREAM]})
    file = host.home / "upstream"
    file.write_text("LoadState=not-found")
    with host.launch(status["revision"]) as proc:
        try:
            assert "Application pid" not in wait_for(host, "Service health: waiting")
            revision = upstream["revision"]
            tick = time.monotonic_ns() // 1000000
            file.write_text(f"LoadState=loaded\nFragmentPath={host.unit.with_name(upstream['unit'])}\n"
                            f"ActiveState=active\nMainPID=123\nStatusText=JetAnvil {revision} 123 healthy 0 1 {tick}")
            wait_for(host, "READY=1")
            file.write_text("LoadState=not-found")
            assert proc.wait(timeout=4) == 1
            assert wait_for(host, "READY=1").count("Service health: waiting") == 2
        finally:
            proc.terminate()


def test_supervisor_terminates_application_and_releases_lock_on_stop(supervised):
    host = supervised
    app = b"""import signal, time, os
def shutdown(*args):
    time.sleep(0.4)
    print("Graceful exit")
    raise SystemExit(0)
signal.signal(signal.SIGTERM, shutdown)
print('Application pid', os.getpid())
time.sleep(30)
"""
    with session(host.home) as call:
        status = install(host, publish(call, {"app.py": app}))
    with host.launch(status["revision"]) as proc:
        try:
            log = wait_for(host, "READY=1")
            pid = int(log.split("Application pid ")[1].splitlines()[0])
            proc.send_signal(signal.SIGTERM)
            assert proc.wait(timeout=4) == 0
            assert "Graceful exit" in (host.path / "output.log").read_text()
            with pytest.raises(ProcessLookupError):
                os.kill(pid, 0)
        finally:
            proc.kill()
