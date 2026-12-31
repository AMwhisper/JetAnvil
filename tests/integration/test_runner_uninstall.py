"""Project-wide removal over real NDJSON pipes. Only disposable homes and a fake service manager."""

import json
import os
from pathlib import Path

import pytest

from fixture_wheel import wheel
from test_runner import runner
from test_runner_artifacts import session
from test_runner_environment import INSTALL, REQUEST
from test_runner_orchestration import POLICY, UPSTREAM, graph, install
from test_runner_process import START, launch, stop
from test_runner_project import COMMIT, FIRST, SECOND, plan, upload
from test_runner_release_management import STABLE, deploy
from test_runner_releases import DATA, SOURCE, TARGET, publish, selection
from test_runner_ros2 import PROVIDER, bundle, consumer, provider
from test_runner_services import CREATE, RUNTIME, manager
from test_runner_workspace import DEV, RELEASE

PREVIEW = "project.uninstallPreview"
REMOVE = "project.uninstall"
PROJECT = {"projectId": FIRST, "targets": []}


def confirm(preview, request=PROJECT):
    return {**request, "digest": preview["digest"]}


def publish_link(call, name, **target):
    request = {**plan(DATA, **target), "binding": SOURCE, "metadata": {}, "linkName": name}
    return call(COMMIT, upload(call, request, DATA, [0]))["previous"]


def test_uninstall_empty_and_invalid_request_never_create_state(tmp_path):
    with session(tmp_path) as call:
        preview = call(PREVIEW, PROJECT)
        assert not preview["items"] and not preview["blockers"]
        call(REMOVE, confirm(preview), -32068)
        call(REMOVE, PROJECT, -32602)
        call(PREVIEW, confirm(preview), -32602)
        direct = {"environment": DEV, "directory": "apps/demo"}
        for bad in (None, {}, {**PROJECT, "projectId": "../project"}, {**PROJECT, "extra": True},
                    {**PROJECT, "targets": [direct, direct]}, {**PROJECT, "targets": [TARGET]},
                    {**PROJECT, "targets": [{**direct, "directory": "../elsewhere"}]}):
            call(PREVIEW, bad, -32602)
        for invalid in (None, "f", "A" * 64, ["abcdef"]):
            call(REMOVE, {**PROJECT, "digest": invalid}, -32602)
    assert not list(tmp_path.iterdir())


def test_uninstall_discovery_all_versions_nested_and_direct_with_alias_and_shared(tmp_path):
    root = tmp_path / TARGET["directory"]
    nested = f".jetanvil/projects/{FIRST}/{RELEASE}/nested/base"
    direct = "custom/legacy"
    request = {**PROJECT, "targets": [{"environment": "legacy", "directory": direct}]}
    with session(tmp_path) as call:
        stable = publish_link(call, "Offline")
        call(STABLE, {**selection(stable, stable), "stable": True})
        current = deploy(call, {"main": b"updated"})
        publish(call, env=RELEASE, directory=nested)
        publish(call, env="legacy", directory=direct)
        publish_link(call, "Custom", env="removed", directory="device/old")
        publish_link(call, "Other", project=SECOND)
        shared = root / "shared"
        shared.mkdir(mode=0o700)
        (shared / "input.dat").write_bytes(b"fixture")
        (shared / "input.dat").chmod(0o600)
        preview = call(PREVIEW, request)
        assert not preview["blockers"]
        items = {item["path"]: item for item in preview["items"]}
        assert set(items) == {TARGET["directory"], TARGET["directory"] + "/shared", nested, direct, "device/old",
                              "JetAnvil/Offline", "JetAnvil/Custom"}
        assert items[TARGET["directory"]] == {
            "environment": DEV, "kind": "deployment", "path": TARGET["directory"], "files": 2,
            "bytes": len(DATA["app.py"]) + len(b"updated"), "stableIds": [stable],
            "current": current, "releaseIds": sorted([current, stable]),
        }
        assert items[TARGET["directory"] + "/shared"]["bytes"] == 7
        assert (shared / "input.dat").read_bytes() == b"fixture"
        call(REMOVE, {**request, "digest": "0" * 64}, -32069)
        call(REMOVE, confirm(preview), -32069)
    with session(tmp_path) as call:
        assert call(PREVIEW, request) == preview
        assert call(REMOVE, confirm(preview, request)) == {"projectId": FIRST, "digest": preview["digest"],
                                                          "removed": True}
        assert not call(PREVIEW, request)["items"]
    assert not root.parent.exists()
    assert not (tmp_path / direct).exists() and not (tmp_path / "device/old").exists()
    assert not (tmp_path / "JetAnvil/Offline").is_symlink() and not (tmp_path / "JetAnvil/Custom").is_symlink()
    assert (tmp_path / "JetAnvil/Other/app.py").read_bytes() == DATA["app.py"]
    assert not list(tmp_path.rglob(".uninstall-*"))


def test_uninstall_rechecks_stability_shared_and_unlisted_environments(tmp_path):
    with session(tmp_path) as call:
        first = deploy(call, DATA)
        preview = call(PREVIEW, PROJECT)
        call(STABLE, {**selection(first, first), "stable": True})
        call(REMOVE, confirm(preview), -32069)
        root = tmp_path / TARGET["directory"]
        shared = root / "shared"
        shared.mkdir(mode=0o700)
        (shared / "data").write_bytes(b"one")
        (shared / "data").chmod(0o600)
        preview = call(PREVIEW, PROJECT)
        (shared / "data").write_bytes(b"two")
        call(REMOVE, confirm(preview), -32069)
        preview = call(PREVIEW, PROJECT)
        publish(call, env=RELEASE)
        call(REMOVE, confirm(preview), -32069)
        assert (shared / "data").read_bytes() == b"two"
        assert (root / "current/app.py").read_bytes() == DATA["app.py"]


@pytest.mark.parametrize("damage", ["unknown", "owner", "counter", "link", "replacement", "release",
                                    "shared", "hardlink", "extra", "changed", "marker"])
def test_uninstall_refuses_unsafe_data_in_any_environment(tmp_path, damage):
    outside = tmp_path / "personal"
    outside.write_bytes(b"untouched")
    with session(tmp_path) as call:
        publish(call, env=RELEASE)
        revision = publish_link(call, "Offline")
        root = tmp_path / TARGET["directory"]
        previous = call(PREVIEW, PROJECT)
        if damage == "unknown":
            (root / "notes").write_bytes(b"private")
        elif damage in ("owner", "counter"):
            (root / (runner.PROJECT_OWNER if damage == "owner" else runner.PROJECT_COUNTER)).write_text("{}")
        elif damage in ("link", "replacement"):
            alias = tmp_path / "JetAnvil/Offline"
            replacement = tmp_path / "replacement"
            replacement.symlink_to(outside if damage == "link" else root / "current")
            replacement.replace(alias)
        elif damage == "release":
            (root / "releases" / ("a" * 64)).mkdir(mode=0o700)
        elif damage in ("shared", "hardlink", "marker"):
            shared = root / "shared"
            shared.mkdir(mode=0o700)
            if damage == "shared":
                (shared / "external").symlink_to(outside)
            elif damage == "hardlink":
                os.link(outside, shared / "external")
            else:
                (shared / runner.PROJECT_OWNER).write_text("{}")
        else:
            (root / "current" / ("app.py" if damage == "changed" else "extra")).write_bytes(b"modified")
        assert call(PREVIEW, PROJECT)["blockers"]
        call(REMOVE, confirm(previous), -32068)
        assert (root / "releases" / revision).is_dir()
        assert (root.parent / RELEASE / "current/app.py").read_bytes() == DATA["app.py"]
        assert outside.read_bytes() == b"untouched"


@pytest.mark.parametrize("mode", ["run", "debug", "shell"])
def test_uninstall_preserves_live_app_debug_and_shell(tmp_path, mode):
    request = launch(tmp_path, mode=mode)
    with session(tmp_path) as call, session(tmp_path) as other:
        previous = call(PREVIEW, PROJECT)
        active = other(START, request)
        assert call(PREVIEW, PROJECT)["blockers"]
        call(REMOVE, confirm(previous), -32068)
        stop(other, active)
        preview = call(PREVIEW, PROJECT)
        assert not preview["blockers"]
        assert call(REMOVE, confirm(preview))["removed"]
    assert not (tmp_path / ".jetanvil/processes" / FIRST).exists()


def test_uninstall_validates_python_receipts_leaving_other_project_and_wheel_cache(tmp_path):
    wheel(tmp_path)
    with session(tmp_path) as call:
        ready = Path(call(INSTALL, REQUEST)["directory"])
        other = Path(call(INSTALL, {**REQUEST, "projectId": SECOND})["directory"])
        preview = call(PREVIEW, PROJECT)
        assert not preview["blockers"]
        assert [item["kind"] for item in preview["items"]] == ["python"]
        assert preview["items"][0]["files"] > 1
        (ready / "foreign").write_bytes(b"no")
        call(REMOVE, confirm(preview), -32068)
        assert call(PREVIEW, PROJECT)["blockers"]
        (ready / "foreign").unlink()
        assert call(REMOVE, confirm(call(PREVIEW, PROJECT)))["removed"]
        assert other.exists() and not ready.parent.parent.exists() and list(tmp_path.rglob("*.whl"))


def test_uninstall_requires_removed_service_then_includes_rotated_logs(manager):
    status = manager.install()
    with session(manager.home) as call:
        blocked = call(PREVIEW, PROJECT)
        assert "services" in blocked["blockers"][0]
        call(REMOVE, confirm(blocked), -32068)
        assert manager.unit.exists()
        for name in ("output.log", "output.log.1"):
            log = manager.path / name
            log.write_bytes(b"test")
            log.chmod(0o600)
        manager.control("remove", status["revision"])
        preview = call(PREVIEW, PROJECT)
        assert not preview["blockers"]
        assert any(item["kind"] == "logs" and item["files"] == 2 and item["bytes"] == 8
                   for item in preview["items"])
        assert call(REMOVE, confirm(preview))["removed"]
        assert not manager.path.parent.exists()


def test_uninstall_checks_stopped_service_dependents_even_after_manual_unit_loss(graph):
    with session(graph.home) as call:
        first = publish(call)
        second = publish(call, project=SECOND)
        other = {**PROJECT, "projectId": SECOND}
        preview = call(PREVIEW, other)
        upstream = install(graph, second, target=UPSTREAM)
        install(graph, first, {**POLICY, "dependsOn": [UPSTREAM]})
        graph.unit.with_name(upstream["unit"]).unlink()
        folder = graph.path.parent.parent / SECOND / DEV
        for file in folder.iterdir():
            file.unlink()
        assert "dependent service" in call(PREVIEW, other)["blockers"][0]
        call(REMOVE, confirm(preview, other), -32068)
        assert (graph.home / UPSTREAM["directory"]).exists()


def test_ros_provider_is_protected_by_consumer_shell_and_stopped_service(manager, bundle):
    request = {"projectId": SECOND, "targets": [{"environment": DEV, "directory": PROVIDER["directory"]}]}
    with session(manager.home, bundle) as call, session(manager.home, bundle) as other:
        external = provider(call)
        app = consumer(call, external)
        preview = other(PREVIEW, request)
        assert len(preview["items"]) == 1
        del app["runtime"]
        shell = call(START, dict(app, mode="shell"))
        assert other(PREVIEW, request)["blockers"]
        other(REMOVE, confirm(preview, request), -32068)
        stop(call, shell)
        assert other(PREVIEW, request) == preview
        status = manager.request(CREATE, releaseId=app["releaseId"], runtime=RUNTIME, restart="no",
                                 ros2=app["ros2"], expected=None)
        assert "dependent service" in other(PREVIEW, request)["blockers"][0]
        other(REMOVE, confirm(preview, request), -32068)
        manager.control("remove", status["revision"])
        assert other(REMOVE, confirm(preview, request))["removed"]
        assert (manager.home / TARGET["directory"] / "current/app.py").is_file()


def test_uninstall_rolls_back_staging_if_private_tree_changed(manager, monkeypatch):
    root = manager.home / TARGET["directory"]
    with session(manager.home) as call:
        publish(call)
        preview = call(PREVIEW, PROJECT)
    move = runner.move_private

    def late_edit(folder, name, destination):
        move(folder, name, destination)
        if destination.startswith(".uninstall-"):
            (root.parent.parent / destination / DEV / "late").write_bytes(b"keep me")

    monkeypatch.setattr(runner, "move_private", late_edit)
    response = json.loads(runner.uninstall_request(1, REMOVE, confirm(preview)))
    assert response["error"]["code"] == -32068
    assert (root / "late").read_bytes() == b"keep me"
    assert (root / "current/app.py").read_bytes() == DATA["app.py"]
    assert not list(manager.home.rglob(".uninstall-*"))


def test_uninstall_reports_partial_without_republishing_incomplete_root(manager, monkeypatch):
    with session(manager.home) as call:
        publish(call)
        publish(call, project=SECOND)
        preview = call(PREVIEW, PROJECT)

    def fail_removal(*_):
        raise OSError("injected failure")

    monkeypatch.setattr(runner, "remove_uninstall_tree", fail_removal)
    response = json.loads(runner.uninstall_request(1, REMOVE, confirm(preview)))
    assert response["error"]["code"] == -32070
    assert not (manager.home / TARGET["directory"]).exists()
    assert (manager.home / UPSTREAM["directory"] / "current/app.py").read_bytes() == DATA["app.py"]
    assert len(list(manager.home.rglob(".uninstall-*"))) == 1
    with session(manager.home) as call:
        blocked = call(PREVIEW, PROJECT)
        assert not blocked["items"] and ".uninstall-" + FIRST in blocked["blockers"][0]


@pytest.mark.parametrize("path", ["JetAnvil", "custom", ".jetanvil/services"])
def test_uninstall_reports_leftovers_for_missing_directories(tmp_path, path):
    parent = tmp_path
    for part in path.split("/"):
        parent /= part
        parent.mkdir(mode=0o700)
    request = {**PROJECT, "targets": [{"environment": DEV, "directory": "custom/app"}]}
    with session(tmp_path) as call:
        (parent / (".uninstall-" + SECOND + "-" + "a" * 32)).mkdir()
        assert not call(PREVIEW, request)["blockers"]
        (parent / (".uninstall-" + FIRST + "-" + "b" * 32)).mkdir()
        assert "incomplete" in call(PREVIEW, request)["blockers"][0]


def test_uninstall_rechecks_absent_service_graph_before_staging(manager, monkeypatch):
    with session(manager.home) as call:
        release = publish(call)
        preview = call(PREVIEW, PROJECT)
    inventory = runner.UninstallPlan.inventory

    def concurrent_install(self, base, category):
        if category == "projects":
            manager.install(release)
        inventory(self, base, category)

    monkeypatch.setattr(runner.UninstallPlan, "inventory", concurrent_install)
    response = json.loads(runner.uninstall_request(1, REMOVE, confirm(preview)))
    assert response["error"]["code"] == -32068
    assert manager.unit.exists() and (manager.home / TARGET["directory"] / "current/app.py").exists()
    assert not list(manager.home.rglob(".uninstall-*"))


def test_uninstall_rechecks_missing_uuid_after_staging(manager, monkeypatch):
    with session(manager.home) as call:
        publish(call)
        publish(call, project=SECOND)
        (manager.home / ".jetanvil/environments").mkdir(mode=0o700)
        preview = call(PREVIEW, {**PROJECT, "projectId": SECOND})
    parent = manager.home / ".jetanvil/projects"
    move = runner.move_private

    def late_environment(folder, name, destination):
        move(folder, name, destination)
        if destination.startswith(".uninstall-"):
            (manager.home / ".jetanvil/environments" / SECOND).mkdir(mode=0o700)

    monkeypatch.setattr(runner, "move_private", late_environment)
    request = confirm(preview, {**PROJECT, "projectId": SECOND})
    response = json.loads(runner.uninstall_request(1, REMOVE, request))
    assert response["error"]["code"] == -32068
    assert (parent / SECOND / DEV / "current/app.py").exists() and not list(parent.glob(".uninstall-*"))


def test_uninstall_preview_leaves_the_environment_as_it_is(tmp_path):
    wheel(tmp_path)
    with session(tmp_path) as call:
        folder = Path(call(INSTALL, REQUEST)["directory"])
        (folder / runner.ENV_STAMP).unlink(missing_ok=True)
        times = lambda: sorted((path.name, path.stat().st_ctime_ns) for path in (folder, *folder.iterdir()))
        before = times()
        assert not call(PREVIEW, PROJECT)["blockers"] and times() == before


@pytest.mark.parametrize("same_minor", [True, False])
def test_uninstall_verifies_original_venv_after_python_update(tmp_path, same_minor):
    from hashlib import sha256

    wheel(tmp_path)
    with session(tmp_path) as call:
        folder = Path(call(INSTALL, REQUEST)["directory"])
        info = folder / runner.ENV_RECEIPT
        receipt = json.loads(info.read_text())
        identity = receipt["identity"]
        major, minor, patch = map(int, identity["pythonVersion"].split("."))
        identity["pythonVersion"] = f"{major}.{minor if same_minor else minor + 1}.{patch + 1}"
        info.write_bytes(runner.canonical(receipt))
        folder = folder.rename(folder.with_name(sha256(runner.canonical(identity)).hexdigest()))
        preview = call(PREVIEW, PROJECT)
        if same_minor:
            assert not preview["blockers"]
            assert call(REMOVE, confirm(preview))["removed"]
            assert not folder.exists()
        else:
            assert f"Python {major}.{minor + 1}" in preview["blockers"][0]
            call(REMOVE, confirm(preview), -32068)
            assert folder.exists()
