"""Read deployment summaries through the SSH bootstrap, independently of source files."""
import os

import pytest

from test_runner_artifacts import session
from test_runner_process import START, launch, read, stop
from test_runner_project import ABORT, COMMIT, SECOND, SOURCE, contents, plan, upload
from test_runner_workspace import RELEASE

INSPECT = "project.inspect"


def target(request):
    return {k: request[k] for k in ("projectId", "environment", "directory")}


def test_standalone_runner_cannot_inspect_releases(tmp_path):
    from test_runner import INIT, request, run

    _, response = run(tmp_path, INIT, request(1, INSPECT, **target(plan())))
    assert response["error"]["code"] == -32601


def test_inspection_is_read_only_for_missing_and_published_projects(tmp_path):
    first = plan()
    second = plan({"note": b""}, str(tmp_path / "custom projects" / "two"), SECOND)
    with session(tmp_path) as call:
        for req in first, second:
            assert call(INSPECT, target(req)) == {**target(req), "busy": False, "releaseId": None,
                                                 "integrity": "missing", "files": 0, "bytes": 0}
        assert not list(tmp_path.iterdir())
        release = call(COMMIT, upload(call, first, SOURCE, [0, 1, 2, 3]))["previous"]
        other = call(COMMIT, upload(call, second, {"note": b""}, [0]))["previous"]
        before = contents(tmp_path)
        timestamps = {p: p.lstat().st_ctime_ns for p in tmp_path.rglob("*")}
        assert call(INSPECT, target(first)) == {**target(first), "busy": False, "releaseId": release,
                                               "integrity": "verified", "files": 4,
                                               "bytes": sum(map(len, SOURCE.values()))}
        assert call(INSPECT, target(second)) == {**target(second), "busy": False, "releaseId": other,
                                                "integrity": "verified", "files": 1, "bytes": 0}
        assert before == contents(tmp_path)
        assert timestamps == {p: p.lstat().st_ctime_ns for p in tmp_path.rglob("*")}


@pytest.mark.parametrize("change", ["delete", "same-size", "mode", "untracked"])
def test_inspection_detects_drift_without_exposing_filenames(tmp_path, change):
    data = {"private/value.txt": b"abc"}
    req = plan(data)
    root = tmp_path / req["directory"] / "current"
    with session(tmp_path) as call:
        release = call(COMMIT, upload(call, req, data, [0]))["previous"]
        file = root / "private/value.txt"
        if change == "delete":
            file.unlink()
        elif change == "same-size":
            file.write_bytes(b"xyz")
        elif change == "mode":
            file.chmod(0o700)
        else:
            (root / "extra").touch()
        assert call(INSPECT, target(req)) == {**target(req), "busy": False, "releaseId": release,
                                             "integrity": "changed", "files": 1, "bytes": 3}


def test_inspection_rejects_unsafe_identity_links_and_invalid_manifest(tmp_path):
    req = plan({"file": b""}, "apps/one")
    scope = target(req)
    root = tmp_path / scope["directory"]
    with session(tmp_path) as call:
        for invalid in ([], {}, req, dict(scope, pid=123), dict(scope, projectId="../x"),
                        dict(scope, environment="constructor")):
            call(INSPECT, invalid, -32602)
        for path in ["/etc/test", "../outside", ".ssh/keys"]:
            call(INSPECT, dict(scope, directory=path), -32013)
        assert not list(tmp_path.iterdir())
        release = call(COMMIT, upload(call, req, {"file": b""}, [0]))["previous"]
        call(INSPECT, dict(scope, projectId=SECOND), -32013)
        call(INSPECT, dict(scope, environment=RELEASE), -32013)
        call(INSPECT, dict(scope, directory="apps/one/sub"), -32013)
        current = root / "current"
        (current / "file").unlink()
        (current / "file").symlink_to(tmp_path / "secret")
        call(INSPECT, scope, -32019)
        (root / "releases" / release / "manifest.json").write_bytes(b"{}")
        call(INSPECT, scope, -32013)
        current.unlink()
        current.symlink_to("../two/current")
        call(INSPECT, scope, -32013)
        assert call(INSPECT, target(plan(project=SECOND)))["integrity"] == "missing"


def test_inspection_does_not_discard_upload_or_steal_its_lock(tmp_path):
    req = plan({"file": b"pending"}, "apps/one")
    with session(tmp_path) as uploader, session(tmp_path) as peer:
        ticket = upload(uploader, req, {"file": b"pending"}, [0])
        uploader(INSPECT, target(req), -32015)
        peer(INSPECT, target(req), -32015)
        assert uploader(ABORT, ticket) == {"aborted": True}
        assert peer(INSPECT, target(req))["integrity"] == "missing"


def test_observe_application_lock_across_ssh_sessions_without_pids_or_terminal_output(tmp_path):
    request = launch(tmp_path)
    with session(tmp_path) as call, session(tmp_path) as app, session(tmp_path) as shell:
        scope = target(request)
        before = call(INSPECT, scope)
        assert not before["busy"]
        terminal = shell(START, {**{k: v for k, v in request.items() if k != "runtime"}, "mode": "shell"})
        assert call(INSPECT, scope) == before
        process = app(START, request)
        read(app, process, b"ready")
        app(INSPECT, scope, -32017)
        assert call(INSPECT, scope) == dict(before, busy=True)
        # Locks follow the project UUID and environment across deployment roots.
        alternate = call(INSPECT, dict(scope, directory="another/dir"))
        assert alternate["busy"] and alternate["integrity"] == "missing"
        for other in plan(project=SECOND), plan(env=RELEASE):
            assert not call(INSPECT, target(other))["busy"]
        stop(app, process)
        assert call(INSPECT, scope) == before
        stop(shell, terminal)


def test_inspection_rechecks_current_after_hashing(tmp_path, monkeypatch):
    from test_runner import runner

    request = launch(tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    original = runner.project_content
    current = tmp_path / request["directory"] / "current"

    def switch_after_read(root, item):
        identity = original(root, item)
        if current.is_symlink():
            os.unlink(current)
        return identity

    monkeypatch.setattr(runner, "project_content", switch_after_read)
    with pytest.raises(runner.ProjectBusy):
        runner.inspect_project(target(request))


def test_inaccessible_lock_table_does_not_report_a_running_app_as_idle(tmp_path, monkeypatch):
    from test_runner import runner

    request = launch(tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))

    def deny(path, mode):
        assert path == "/proc/locks" and mode == "rb"
        raise PermissionError

    with session(tmp_path) as peer:
        process = peer(START, request)
        monkeypatch.setattr(runner, "open", deny, raising=False)
        with pytest.raises(PermissionError):
            runner.inspect_project(target(request))
        stop(peer, process)
