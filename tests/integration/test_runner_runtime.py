"""What the adaptation check asks a device. The query installs and changes nothing."""
import os
import platform
import sys

import pytest

from test_runner import runner
from test_runner_artifacts import session


def test_device_runtime_rejects_anything_but_plain_names(tmp_path):
    with session(tmp_path) as call:
        for params in ([], None, {}, {"imports": []}, {"imports": [], "packages": [], "command": "x"},
                       {"imports": "json", "packages": []}, {"imports": ["os; print(1)"], "packages": []},
                       {"imports": ["a.b..c"], "packages": []}, {"imports": ["-c"], "packages": []},
                       {"imports": [1], "packages": []}, {"imports": ["json"] * 65, "packages": []},
                       {"imports": [], "packages": ["libc6=1"]}, {"imports": [], "packages": ["--help"]},
                       {"imports": [], "packages": ["../x"]}, {"imports": [], "packages": ["a"] * 257}):
            call("device.runtime", params, -32602)
        result = call("device.runtime", {"imports": [], "packages": []})
        assert result["python"].startswith("3.") and result["machine"] == platform.machine()
        assert result["glibc"] == platform.libc_ver()[1] and result["freeBytes"] > 0
        assert result["imports"] == result["packages"] == []
        assert all(name.isalpha() for name in result["ros"])
        assert all("rclpy" in modules for modules in result["ros"].values())
    assert not list(tmp_path.iterdir())


def test_several_imports_keep_their_order(monkeypatch):
    names = ["json", "re", "nowhere_a", "os", "nowhere_b", "sys", "io"]
    monkeypatch.setattr(runner, "import_check",
                        lambda name: {"name": name, "status": "missing" if "nowhere" in name else "ready"})
    result = runner.device_runtime({"imports": [*names, "json"], "packages": []})
    assert [row["name"] for row in result["imports"]] == names
    assert [row["name"] for row in result["imports"] if row["status"] == "missing"] == ["nowhere_a", "nowhere_b"]


def test_ros_distributions_come_with_their_python_modules(monkeypatch, tmp_path):
    python = f"python{sys.version_info.major}.{sys.version_info.minor}"
    for name in ("jazzy", "humble", "backup-1", "empty"):
        (tmp_path / name).mkdir()
        if name != "empty":
            (tmp_path / name / "setup.bash").touch()
    for path in ("jazzy/lib/%s/site-packages/rclpy/__init__.py", "jazzy/local/lib/%s/dist-packages/cv_bridge/x.py",
                 "jazzy/lib/%s/site-packages/launch.py", "jazzy/lib/%s/site-packages/rclpy-7.1.egg-info/PKG-INFO",
                 "humble/lib/python3.1/site-packages/rclpy/__init__.py"):
        path = tmp_path / (path % python if "%s" in path else path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    monkeypatch.setattr(runner, "ROS_ROOT", tmp_path)
    # Humble was built for another Python here, so a program finds none of its modules.
    assert runner.device_runtime({"imports": [], "packages": []})["ros"] == {
        "humble": [], "jazzy": ["cv_bridge", "launch", "rclpy"]}
    monkeypatch.setattr(runner, "ROS_ROOT", tmp_path / "none")
    assert runner.device_runtime({"imports": [], "packages": []})["ros"] == {}


def test_imports_run_like_a_started_program(monkeypatch, tmp_path):
    site = tmp_path / ".local/lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages"
    site.mkdir(parents=True)
    (site / "camera.py").write_text("print('Welcome')\n__version__ = '2.0'\n")
    (site / "broken.py").write_text("import nowhere_at_all\n")
    (site / "loud.py").write_text("raise OSError('libgxiapi.so: cannot open\\nshared object file')\n")
    (site / "quits.py").write_text("import os; os._exit(3)\n")
    (site / "leaves.py").write_text("raise SystemExit('bye')\n")
    monkeypatch.setenv("HOME", str(tmp_path))
    real = runner.subprocess.run

    def run(argv, **options):
        # The tests may run in an environment of their own. Its Python knows the same folder of the user.
        return real([getattr(sys, "_base_executable", sys.executable), *argv[1:]], **options)

    monkeypatch.setattr(runner.subprocess, "run", run)
    assert runner.import_check("camera") == {"name": "camera", "status": "ready", "version": "2.0"}
    assert runner.import_check("json")["status"] == "ready"
    assert runner.import_check("no_camera") == {"name": "no_camera", "status": "missing",
                                                "error": "No module named 'no_camera'"}
    assert runner.import_check("broken")["status"] == "failed"
    assert runner.import_check("loud")["error"] == "OSError: libgxiapi.so: cannot open shared object file"
    assert runner.import_check("quits") == {"name": "quits", "status": "failed",
                                            "error": "The import ended the interpreter."}
    assert runner.import_check("leaves")["error"] == "SystemExit: bye"


def test_a_slow_import_is_stopped(monkeypatch):
    def run(argv, **options):
        raise runner.subprocess.TimeoutExpired(argv, options["timeout"])

    monkeypatch.setattr(runner.subprocess, "run", run)
    assert runner.import_check("slow")["error"].endswith("within 20 seconds.")


@pytest.mark.skipif(not os.path.exists("/usr/bin/apt-cache"), reason="Requires apt")
def test_system_packages_report_what_is_installed_and_offered():
    result = runner.device_runtime({"imports": [], "packages": ["libc6", "not-a-real-package", "libc6"]})
    assert [row["name"] for row in result["packages"]] == ["libc6", "not-a-real-package"]
    assert result["packages"][0]["installed"] and result["packages"][1] == {"name": "not-a-real-package"}


def test_an_unreadable_package_database_does_not_hide_the_rest(monkeypatch):
    def fail(*args, **kwargs):
        raise runner.AptError(-32050)

    monkeypatch.setattr(runner, "apt_run", fail)
    result = runner.device_runtime({"imports": ["json"], "packages": ["libc6"]})
    assert result["aptUnavailable"] is True and result["packages"] == []
    assert result["imports"][0]["status"] == "ready"


def test_l4t_release_is_read_from_the_device_file():
    line = "# R39 (release), REVISION: 2.0, GCID: 1, BOARD: generic, EABI: aarch64"
    assert runner.l4t_release(line) == "39.2.0"
    assert runner.l4t_release("") is None and runner.l4t_release("# R39 (beta)") is None
