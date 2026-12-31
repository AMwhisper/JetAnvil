"""The manifest still owns deployed files. Runtime output stays with its release."""

import os
import socket

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_inspection import INSPECT
from test_runner_links import link_only, linked
from test_runner_process import START, launch, read
from test_runner_project import COMMIT, STATUS, plan, upload
from test_runner_release_management import DELETE, STABLE, deploy
from test_runner_releases import DATA, ROLLBACK, SOURCE, TARGET, UNLOCKED, VERIFY, selection
from test_runner_uninstall import PREVIEW, PROJECT


def test_runtime_output_survives_restart_and_rollback_without_becoming_deployment_data(tmp_path):
    with session(tmp_path) as call:
        first = deploy(call, DATA)
        old = (tmp_path / TARGET["directory"] / "current").resolve()
        (old / "camera_web.log").write_text("record")
        assert call(STATUS, {**plan(DATA), "binding": SOURCE})["current"]
        assert call(INSPECT, TARGET)["integrity"] == "verified"
        assert call(COMMIT, link_only(call, linked(), first))["previous"] == first
        assert call(STATUS, {**plan(DATA), "binding": UNLOCKED})["untracked"]
        new = {"app.py": b"print(2)\n"}
        assert call(STATUS, plan(new))["untracked"]
        second = deploy(call, new)
        assert not (tmp_path / TARGET["directory"] / "current/camera_web.log").exists()
        request = selection(second, first)
        assert call(VERIFY, request)["files"] == plan(DATA)["files"]
        for stable in (True, False):
            assert call(STABLE, {**request, "stable": stable})["stable"] is stable
        call(DELETE, request, -32066)
        assert call(PREVIEW, PROJECT)["blockers"]
        assert call(ROLLBACK, request)["current"] == first
        assert (old / "camera_web.log").read_text() == "record"


def test_only_the_old_release_can_gain_logs_during_publication(tmp_path):
    root = tmp_path / TARGET["directory"]
    new = {"app.py": b"print(2)\n"}
    with session(tmp_path) as call:
        first = deploy(call, DATA)
        token = upload(call, plan(new), new, [0])
        draft, = (p for p in (root / "releases").iterdir() if p.name != first)
        (draft / "files/extra.log").touch()
        call(COMMIT, token, -32015)
        token = upload(call, plan(new), new, [0])
        (root / "current/late.log").touch()
        assert call(COMMIT, token)["current"]
        assert not (root / "current/late.log").exists()


def test_device_outputs_include_empty_folders_and_ipc_but_never_supply_a_cwd(tmp_path, monkeypatch):
    request = launch(tmp_path, {"src/app.py": b"print('ready')"})
    root = tmp_path / request["directory"] / "current"
    monkeypatch.chdir(root)
    os.mkdir("results", 0o700)
    os.mkdir("results/empty")
    os.chmod("results/empty", 0o777)
    os.mkfifo("video")
    with socket.socket(socket.AF_UNIX) as ipc:
        ipc.bind("camera.ipc")
        os.chmod("camera.ipc", 0o777)
    for name in ("run.log.1", "state.db-wal", "calibration.yaml", "poses.npz", "last.pth",
                 "results/frame.jpg", "src/best.engine", "bag.mcap", "events.out.tfevents.0"):
        (root / name).touch()
        (root / name).chmod(0o664)
    (root / "run.log.1").chmod(0o666)
    with session(tmp_path) as call:
        call(START, dict(request, runtime={**request["runtime"], "cwd": "results"}), -32016)
        assert b"ready" in read(call, call(START, request))[1]


@pytest.mark.parametrize("kind", ["import.py", "extra.pyc", "lib.so", "lib.so.1.2", "no-suffix",
                                  "executable", "hardlink", "symlink", "deep", "edited", "cache"])
def test_runtime_outputs_do_not_relax_source_or_link_checks(tmp_path, kind):
    data = {"src/app.py": b"pass", "saved.log": b"saved"}
    request = launch(tmp_path, data)
    root = tmp_path / request["directory"] / "current"
    folder = root / "src/results"
    folder.mkdir()
    path = folder / "extra.log"
    if kind == "edited":
        (root / "saved.log").write_bytes(b"other")
    elif kind == "symlink":
        path.symlink_to(root / "saved.log")
    elif kind == "hardlink":
        (tmp_path / "outside").touch()
        os.link(tmp_path / "outside", path)
    elif kind == "deep":
        (folder / ("d/" * 32)).mkdir(parents=True)
    elif kind == "cache":
        (root / "src/__pycache__").mkdir()
        (root / "src/__pycache__/helper.cpython-310.pyc").touch()
    elif kind == "executable":
        path.touch()
        path.chmod(0o700)
    else:
        (folder / kind).touch()
    with session(tmp_path) as call:
        assert not call(STATUS, plan(data))["current"]
        assert call(INSPECT, TARGET)["integrity"] == "changed"
        call(START, request, -32016)


def test_only_a_vanished_output_may_be_ignored(tmp_path):
    (tmp_path / "image.jpg").touch()
    fd = os.open(tmp_path, runner.DIR_FLAGS)
    try:
        mount = runner.mount_id(fd)
        assert not runner.project_output(fd, "image.jpg", mount + 1)
        assert runner.project_output(fd, "rotated.log", mount)
    finally:
        os.close(fd)


@pytest.mark.parametrize("step", ["before-stat", "before-scan"])
def test_rotating_output_disappears_while_pinned(tmp_path, monkeypatch, step):
    output = tmp_path / "rotation.tmp"
    if step == "before-stat":
        output.touch()
    else:
        output.mkdir()
    original = os.open

    def rotating_open(path, flags, *, dir_fd):
        if path == "." and step == "before-scan":
            output.rmdir()
            raise FileNotFoundError
        fd = original(path, flags, dir_fd=dir_fd)
        if path == output.name and step == "before-stat":
            output.unlink()
        return fd

    root = os.open(tmp_path, runner.DIR_FLAGS)
    try:
        with monkeypatch.context() as patch:
            patch.setattr(os, "open", rotating_open)
            assert runner.project_output(root, output.name, runner.mount_id(root))
        assert not output.exists()
    finally:
        os.close(root)
