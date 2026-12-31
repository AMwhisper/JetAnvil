"""Exercise ROS 2 prefixes through real PTYs and an installed launcher, using private test trees."""

import json
import os
import sys

import pytest

from fixture_wheel import wheel
from test_runner import runner
from test_runner_artifacts import session
from test_runner_environment import INSTALL, REQUEST, SPEC
from test_runner_process import START, launch, read, stop
from test_runner_project import SECOND, plan
from test_runner_releases import SOURCE, TARGET, UNLOCKED, publish
from test_runner_services import CREATE, RUNTIME, manager
from test_runner_workspace import BUNDLE


MARKER = "share/ament_index/resource_index/packages"
SITE = f"lib/python{sys.version_info.major}.{sys.version_info.minor}/site-packages"
DIST = f"local/lib/python{sys.version_info.major}.{sys.version_info.minor}/dist-packages"
PROVIDER = {key: value for key, value in plan(project=SECOND, directory="robot apps/provider").items() if key != "files"}
ROS = {"distribution": "humble"}
TRAP = b'touch "$HOME/unsupported-hook"\n'
APP = b"""import os, json, custom_message, local_node, base_node
print(json.dumps([custom_message.value, local_node.value, base_node.value, dict(os.environ)]))
"""


@pytest.fixture
def bundle(tmp_path, monkeypatch):
    root = tmp_path / "ros"
    prefix = root / "humble"
    for folder in ("bin", "lib", MARKER, DIST):
        (prefix / folder).mkdir(parents=True, exist_ok=True)
    (prefix / MARKER / "base_node").touch()
    (prefix / DIST / "base_node.py").write_text("value = 'base'\n")
    (prefix / DIST / "custom_message.py").write_text("value = 'wrong'\n")
    (prefix / "setup.bash").write_bytes(TRAP)
    (tmp_path / ".bashrc").write_bytes(TRAP)
    for path in [root, *root.rglob("*")]:
        if path.is_dir():
            path.chmod(0o755)
    # Test the bundled runner with our fake underlay, without any runtime override on the device.
    source = BUNDLE["runner"].replace('ROS_ROOT = Path("/opt/ros")', f"ROS_ROOT = Path({str(root)!r})")
    source = source.replace('ROS_SYSTEM_UIDS = {0, os.stat("/").st_uid}', 'ROS_SYSTEM_UIDS = {os.geteuid()}')
    monkeypatch.setattr(runner, "ROS_ROOT", root)
    monkeypatch.setattr(runner, "ROS_SYSTEM_UIDS", {os.geteuid()})
    return {**BUNDLE, "runner": source}


def provider(call, binding=SOURCE):
    files = {f"install/{MARKER}/custom_message": b"", f"install/{SITE}/custom_message.py": b"value = 'pinned'\n",
             f"install/{SITE}/local_node.py": b"value = 'wrong'\n", "install/setup.bash": TRAP,
             "server.py": b"print('running')\ninput()\n"}
    release = publish(call, files, binding, project=SECOND, directory=PROVIDER["directory"])
    return {**PROVIDER, "overlay": "install", "releaseId": release}


def consumer(call, external):
    files = {"app.py": APP, f"dist/merged install/{MARKER}/local_node": b"", "dist/merged install/setup.bash": TRAP,
             f"dist/merged install/{SITE}/local_node.py": b"value = 'local'\n", "dist/merged install/bin/tool": b""}
    ros = {**ROS, "overlay": "dist/merged install", "provider": external, "domainId": 232}
    return {**TARGET, "releaseId": publish(call, files), "mode": "run", "cols": 80, "rows": 24,
            "ros2": ros, "runtime": {**RUNTIME, "env": {"RMW_IMPLEMENTATION": "rmw_fixture"}}}


def retained(home, target):
    return home / target["directory"] / "releases" / target["releaseId"] / "files"


def test_verified_merged_overlays_in_order_while_provider_is_running(tmp_path, bundle):
    home = tmp_path / "SSH home"
    home.mkdir(mode=0o700)
    (home / ".bashrc").write_bytes(TRAP)
    with session(home, bundle) as server, session(home, bundle) as client:
        external = provider(server)
        app = consumer(client, external)
        launch_server = {**PROVIDER, "releaseId": external["releaseId"], "mode": "run", "cols": 80, "rows": 24,
                         "runtime": {**RUNTIME, "entry": "server.py"}, "ros2": {**ROS, "overlay": "install"}}
        active = server(START, launch_server)
        read(server, active, b"running")
        (retained(home, external) / "provider.log").touch()
        state, output = read(client, client(START, app))
        assert state["exitCode"] == 0, output
        custom, local, base, env = json.loads(output)
        assert (custom, local, base) == ("pinned", "local", "base")
        own = retained(home, app) / "dist/merged install"
        other = retained(home, external) / "install"
        system = tmp_path / "ros/humble"
        prefixes = [str(own), str(other), str(system)]
        for key in ("AMENT_PREFIX_PATH", "COLCON_PREFIX_PATH", "CMAKE_PREFIX_PATH"):
            assert env[key].split(":") == prefixes
        assert env["PATH"].split(":")[:2] == [str(own / "bin"), str(system / "bin")]
        assert env["LD_LIBRARY_PATH"].split(":") == [path + "/lib" for path in prefixes]
        assert env["PYTHONPATH"].split(":") == [str(own / SITE), str(other / SITE), str(system / DIST)]
        assert env["ROS_VERSION"] == "2" and env["ROS_PYTHON_VERSION"] == "3"
        assert env["ROS_DISTRO"] == "humble" and env["ROS_DOMAIN_ID"] == "232"
        assert env["RMW_IMPLEMENTATION"] == "rmw_fixture"
        assert "VIRTUAL_ENV" not in env and env["PYTHONNOUSERSITE"] == env["PYTHONDONTWRITEBYTECODE"] == "1"
        stop(server, active)
    assert not list(tmp_path.rglob("__pycache__")) and not (home / "unsupported-hook").exists()


def test_ros_binary_and_isolated_python_debug_and_shell(tmp_path, bundle):
    binary = b'#!/bin/sh\nprintf "%s %s %s" "$ROS_DISTRO" "$ROS_DOMAIN_ID" "$VIRTUAL_ENV"\n'
    app = launch(tmp_path, {"bin/node": binary, "src/app.py": b"import base_node, demo_pkg\n"})
    app.update(ros2=ROS)
    wheel(tmp_path)
    with session(tmp_path, bundle) as call:
        venv = call(INSTALL, REQUEST)["directory"]
        runtime = {**app["runtime"], "type": "binary", "entry": "bin/node"}
        call(START, dict(app, runtime=runtime, pythonEnvironment=SPEC), -32018)
        state, output = read(call, call(START, dict(app, runtime=runtime)))
        assert state["exitCode"] == 0 and output == b"humble 0 "
    app.update(pythonEnvironment=SPEC)
    with session(tmp_path, bundle) as call:
        start = call(START, dict(app, mode="debug"))
        read(call, start, b"(Pdb)")
        read(call, start, b"(Pdb)", b"next\n")
        _, out = read(call, start, b"(Pdb)", b"p (base_node.value, demo_pkg.version)\n")
        assert b"('base', '1.0')" in out
        stop(call, start)
    with session(tmp_path, bundle) as call:
        del app["runtime"]
        start = call(START, dict(app, mode="shell"))
        state, output = read(call, start, send=b'echo "$ROS_DISTRO $VIRTUAL_ENV"; exit\n')
        assert state["exitCode"] == 0 and f"humble {venv}".encode() in output
    assert not (tmp_path / "unsupported-hook").exists()


def test_ros_rejects_unsafe_prefixes_missing_index_and_environment_injection(tmp_path, bundle):
    app = launch(tmp_path)
    with session(tmp_path, bundle) as call:
        for invalid in [None, {}, {**ROS, "script": "setup.sh"}, {"distribution": "Humble"},
                        {"distribution": "../elsewhere"}, {"distribution": "x" * 33},
                        *({**ROS, "domainId": n} for n in (-1, 233, True, 1.2, None)),
                        *({**ROS, "overlay": p} for p in ("../a", "/a", "~a", ".a", "a/*", "t/ dir", "a\u200e")),
                        *({**ROS, "provider": p} for p in (None, {}, {**PROVIDER, "releaseId": "current"},
                          {**TARGET, "releaseId": app["releaseId"], "overlay": "a", "environment": "other"}))]:
            call(START, dict(app, ros2=invalid), -32018)
        for name in ("ROS_DOMAIN_ID", "COLCON_PREFIX_PATH", "CMAKE_PREFIX_PATH", "AMENT_PREFIX_PATH",
                     "ROS_DISTRO", "LD_LIBRARY_PATH", "PYTHONPATH", "PATH"):
            call(START, dict(app, ros2=ROS, runtime={**app["runtime"], "env": {name: "override"}}), -32018)
        call(START, dict(app, ros2={"distribution": "missing"}), -32040)
        call(START, dict(app, ros2={**ROS, "overlay": "src"}), -32041)
        (tmp_path / "ros/humble" / MARKER / "base_node").unlink()
        call(START, dict(app, ros2=ROS), -32040)


def test_provider_must_be_current_verified_and_owned_even_when_only_used_as_a_library(tmp_path, bundle):
    with session(tmp_path, bundle) as call:
        external = provider(call, UNLOCKED)
        app = consumer(call, external)
        for invalid in [{"directory": "wrong"}, {"environment": "other"}, {"releaseId": app["releaseId"]}]:
            call(START, dict(app, ros2={**ROS, "provider": {**external, **invalid}}), -32042)
        call(START, dict(app, ros2={**ROS, "provider": {**external, "overlay": "other"}}), -32041)
        root = retained(tmp_path, external) / "install"
        (root / "extra").symlink_to(tmp_path)
        call(START, app, -32042)
        (root / "extra").unlink()
        module = root / SITE / "custom_message.py"
        data = module.read_bytes()
        module.write_bytes(b"modified")
        call(START, app, -32042)
        module.write_bytes(data)
        state, _ = read(call, call(START, app))
        assert state["exitCode"] == 0
    with session(tmp_path, bundle) as call:
        publish(call, {"new": b"new"}, project=SECOND, directory=PROVIDER["directory"])
        call(START, app, -32042)


def test_active_consumer_pins_another_projects_ros_release(tmp_path, bundle):
    with session(tmp_path, bundle) as call, session(tmp_path, bundle) as other:
        external = provider(call)
        app = consumer(call, external)
        del app["runtime"]
        shell = call(START, dict(app, mode="shell"))
        current = publish(other, {"new": b"new"}, project=SECOND, directory=PROVIDER["directory"])
        request = {**PROVIDER, "releaseId": external["releaseId"], "expectedCurrent": current}
        other("project.delete", request, -32066)
        stop(call, shell)
        assert other("project.delete", request)["deleted"]


@pytest.mark.parametrize("binding", [UNLOCKED, SOURCE])
def test_installed_ros_service_rechecks_and_pins_provider_without_importing_its_runtime(
        tmp_path, manager, monkeypatch, bundle, binding):
    source = bundle["runner"].replace("        notify_service_ready()", "        print('READY=1', flush=True)")
    monkeypatch.setattr(runner, "__jetanvil_source__", source)
    with session(tmp_path) as call:
        external = provider(call, binding)
        app = consumer(call, external)
    install = {"releaseId": app["releaseId"], "runtime": RUNTIME, "restart": "no", "ros2": app["ros2"]}
    if binding == UNLOCKED:
        with pytest.raises(runner.RosRuntimeError) as exc:
            manager.request(CREATE, **install, expected=None)
        assert exc.value.code == -32042 and not manager.unit.exists()
        return
    status = manager.request(CREATE, **install, expected=None)
    assert status["ros2"] == manager.request()["ros2"] == install["ros2"]
    revision = status["revision"]
    with session(tmp_path) as call:
        current = publish(call, {"new": b"new"}, project=SECOND, directory=PROVIDER["directory"])
        call("project.delete", {**PROVIDER, "releaseId": external["releaseId"], "expectedCurrent": current}, -32066)
    with pytest.raises(runner.RosRuntimeError) as exc:
        manager.request(CREATE, **install, expected=revision)
    assert exc.value.code == -32042 and manager.request() == status
    with manager.launch(revision) as process:
        assert process.wait(timeout=5) == 0
    log = manager.path / "output.log"
    assert json.loads(log.read_text().splitlines()[-1])[:3] == ["pinned", "local", "base"]
    (retained(tmp_path, external) / "install" / SITE / "custom_message.py").write_text("tampered\n")
    with manager.launch(revision) as process:
        assert process.wait(timeout=5) != 0
    assert "ROS 2 provider release unavailable" in log.read_text().splitlines()[-1]
