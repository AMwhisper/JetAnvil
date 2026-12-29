"""Exercise the standalone ROS installer with signed-index and extraction boundaries stubbed."""

import importlib.util
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest


SOURCE = Path(__file__).resolve().parents[2] / "python/runner/ros_install.py"
spec = importlib.util.spec_from_file_location("jetanvil_ros", SOURCE)
ros = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ros)
CHECK = {"distribution": "jazzy", "action": "check"}
PLAN = {**CHECK, "action": "plan"}
NAME = "ros-jazzy-rclpy_1%3a2.0-2_arm64.deb"
SUMMARY = "0 upgraded, 1 newly installed, 0 to remove and 7 not upgraded."
SIMULATION = f"{SUMMARY}\n'{ros.ROS}/pool/rclpy.deb' {NAME} 3 SHA256:{sha256(b'deb').hexdigest()}\n"


def underlay(path):
    index = path / "share/ament_index/resource_index/packages"
    index.mkdir(parents=True)
    for name in ("rclpy", "geometry_msgs", "ament_cmake", "rosidl_default_generators"):
        (index / name).touch()
    site = path / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
    for name in ("rclpy/_rclpy_pybind11.so", "geometry_msgs/geometry_msgs_s__rosidl_typesupport_c.so"):
        (site / name).parent.mkdir(parents=True)
        (site / name).write_bytes(b"bindings")


@pytest.fixture
def device(monkeypatch, tmp_path):
    monkeypatch.setattr(ros, "ROOT", tmp_path / "ros")
    monkeypatch.setattr(ros, "SYSTEM_UIDS", {os.geteuid()})
    monkeypatch.setattr(ros, "ARCH", "arm64")
    monkeypatch.setattr(ros.platform, "freedesktop_os_release", lambda: {"ID": "ubuntu", "VERSION_CODENAME": "noble"})
    monkeypatch.setattr(ros, "guard", lambda: None)
    monkeypatch.setattr(ros, "repositories", lambda work: {"work": work})
    monkeypatch.setattr(ros, "run", lambda *_: pytest.fail("unexpected package operation"))
    prior = os.umask(0o022)
    try:
        yield ros.ROOT / "jazzy"
    finally:
        os.umask(prior)


def test_cli_refuses_injection_without_interpreting_any_command():
    for request in ({**CHECK, "distribution": "../etc"}, {**PLAN, "source": "bad"}, {**CHECK, "action": "install"}):
        result = subprocess.run([sys.executable, "-I", "-B", "-c", SOURCE.read_text()],
                                input=json.dumps(request) + "\n", capture_output=True, text=True, check=True)
        assert json.loads(result.stdout)["status"] == "blocked"
        assert result.stderr == ""


@pytest.mark.parametrize("text", [
    SIMULATION.replace("0 upgraded", "1 upgraded"),
    SIMULATION.replace("0 to remove", "1 to remove"),
    SIMULATION.replace("1 newly", "2 newly"),
    SIMULATION.replace("SHA256", "MD5Sum"),
    SIMULATION.replace(ros.ROS, "https://example.org"),
    SIMULATION + "The following packages will be DOWNGRADED:\n",
    SIMULATION.replace("arm64", "amd64"),
    SIMULATION.replace(NAME, "../../" + NAME),
])
def test_unapproved_plan(text):
    with pytest.raises(ros.Blocked):
        ros.summarize(ros.archives_for(text))


def test_missing_and_existing_are_offline(device, monkeypatch):
    monkeypatch.setattr(ros, "repositories", lambda *_: pytest.fail("unexpected repository access"))
    assert ros.manage(CHECK)["status"] == "missing"
    assert not device.parent.exists()
    underlay(device)
    colcon = device / ros.TOOLS / "usr/bin/colcon"
    colcon.parent.mkdir(parents=True)
    colcon.write_bytes(b"colcon")
    colcon.chmod(0o755)
    for request in (CHECK, PLAN):
        assert ros.manage(request) == {"status": "ready", "managed": False}
    with pytest.raises(ros.Blocked, match="already present"):
        ros.manage({**PLAN, "action": "install", "digest": "0" * 64})
    assert not (device / ros.MARKER).exists()
    binding = next(device.rglob("_rclpy*.so"))
    binding.unlink()
    with pytest.raises(ros.Blocked, match="type support"):
        ros.manage(CHECK)
    device.chmod(0o777)
    with pytest.raises(ros.Blocked):
        ros.manage(CHECK)


def test_never_replace_a_link_or_even_an_empty_directory(device):
    device.parent.mkdir()
    device.symlink_to(device.parent / "elsewhere")
    with pytest.raises(ros.Blocked):
        ros.manage(PLAN)
    device.unlink()
    device.mkdir()
    staged = device.parent / "stage"
    staged.mkdir()
    with pytest.raises(ros.Blocked):
        ros.publish(staged, device)
    assert staged.exists() and not list(device.iterdir())


def test_install_preview_revalidation_receipt_and_cleanup(device, monkeypatch):
    writes = []
    body = b"bad"
    fail_probe = True

    def stub(argv, reason, env=None, timeout=120):
        if argv[0] == "apt-get":
            assert "--download-only" in argv and "--no-remove" in argv and "--no-upgrade" in argv
            if "--print-uris" in argv:
                return SIMULATION
            dest = env["work"] / "archives"
            dest.mkdir()
            (dest / NAME).write_bytes(body)
            writes.append("download")
        elif argv[:2] == ["dpkg-deb", "--extract"]:
            stage = Path(argv[-1])
            underlay(stage / "opt/ros/jazzy")
            (stage / "usr/bin").mkdir(parents=True)
            (stage / "usr/bin/colcon").write_bytes(b"colcon")
            (stage / "usr/bin/colcon").chmod(0o755)
            modules = stage / "usr/lib/python3/dist-packages"
            for name in ("yaml", "numpy", "colcon_core"):
                (modules / name).mkdir(parents=True)
            writes.append("extract")
        elif argv[0] == "colcon":
            assert "build" in argv and "--help" in argv
            assert ".jetanvil-tools/usr/bin" in env["PATH"]
        else:
            assert argv[0] == "/usr/bin/python3" and "geometry_msgs" in argv[-1]
            assert ".jetanvil-tools" not in env["PYTHONPATH"]
            support = Path(env["PYTHONPATH"].split(":")[-1])
            assert {p.name for p in support.iterdir() if p.is_dir()} == {"yaml", "numpy"}
            if fail_probe:
                raise ros.Blocked(reason)
        return ""

    monkeypatch.setattr(ros, "run", stub)
    monkeypatch.setattr(ros.os, "geteuid", lambda: 0)
    plan = ros.manage(PLAN)
    assert not device.parent.exists()
    assert plan["packages"] == ["ros-jazzy-rclpy=1:2.0-2"] and plan["bytes"] == 3
    install = {**PLAN, "action": "install", "digest": plan["digest"]}
    with pytest.raises(ros.Blocked, match="plan changed"):
        ros.manage({**install, "digest": "0" * 64})
    assert not writes
    with pytest.raises(ros.Blocked, match="differ"):
        ros.manage(install)
    assert writes == ["download"] and not device.parent.exists()
    body = b"deb"
    with pytest.raises(ros.Blocked, match="failed verification"):
        ros.manage(install)
    assert not device.parent.exists()
    fail_probe = False
    complete = ros.manage(install)
    assert complete == {**plan, "managed": True, "status": "ready"}
    assert complete == ros.manage(CHECK) == ros.manage(install)
    assert writes == ["download", "download", "extract", "download", "extract"]
    assert list(device.parent.parent.iterdir()) == [device.parent]
    manifest = device / ros.MARKER
    data = json.loads(manifest.read_bytes())
    data["archives"][0][1] += 1
    manifest.write_text(json.dumps(data))
    with pytest.raises(ros.Blocked):
        ros.manage(CHECK)
