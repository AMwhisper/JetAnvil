"""Multi-file deployments through the bundled SSH Runner using real pipes and private temporary homes."""

import base64
import re
import stat
from hashlib import sha256

import pytest

from test_runner_artifacts import LIMIT, session
from test_runner_workspace import DEV, RELEASE, rpc

STATUS = "project.status"
BEGIN = "project.begin"
CHUNK = "project.chunk"
COMMIT = "project.commit"
ABORT = "project.abort"
FIRST = "9b94dc8d-0553-4bc9-870a-7c0a0010e41b"
SECOND = "5089967c-2e48-4dc1-8cf6-a5a220b8f834"
SOURCE = {"bin/app": b"#!/bin/sh\ntouch must-not-run\n", "model.bin": b"x" * (LIMIT + 12),
          "src/__init__.py": b"", "src/settings file.yaml": b"version: 1\n"}


def plan(data=SOURCE, directory=None, project=FIRST, env=DEV):
    files = [{"path": path, "size": len(data[path]), "sha256": sha256(data[path]).hexdigest(),
              "executable": path.startswith("bin/")} for path in sorted(data, key=lambda s: s.encode("utf-16-be"))]
    return {"projectId": project, "environment": env,
            "directory": directory or f".jetanvil/projects/{project}/{env}", "files": files}


def chunk(token, index, data, offset=0):
    return {"token": token, "index": index, "offset": offset, "data": base64.b64encode(data).decode()}


def upload(call, request, contents, needed):
    preview = call(STATUS, request)
    assert not preview["current"] and preview["needed"] == needed
    begin = call(BEGIN, request)
    token = begin.pop("token")
    release = begin.pop("releaseId")
    assert re.fullmatch("[0-9a-f]{64}", release) and release != preview["previous"]
    assert re.fullmatch("[0-9a-f]{32}", token) and begin == preview
    for index in needed:
        data = contents[request["files"][index]["path"]]
        for offset in range(0, len(data), LIMIT):
            part = data[offset:offset + LIMIT]
            assert call(CHUNK, chunk(token, index, part, offset)) == {"index": index, "offset": offset + len(part)}
    return {"token": token}


def contents(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def test_project_incremental_transfer_isolated_at_custom_and_managed_paths(tmp_path):
    other = {"src/🔎.py": b"pass\n", "src/\ue000.py": b"", "说明.txt": b"test"}
    primary = plan()
    second = plan(other, str(tmp_path / "robot projects" / "metrics"), SECOND, RELEASE)
    a = tmp_path / primary["directory"] / "current"
    b = tmp_path / second["directory"] / "current"
    with session(tmp_path) as call:
        assert call(STATUS, primary) == {"current": False, "previous": None, "needed": list(range(4)),
                                         "removed": [], "directory": primary["directory"]}
        call(STATUS, second)
        assert not list(tmp_path.iterdir())
        ticket = upload(call, primary, SOURCE, [0, 1, 2, 3])
        assert not a.exists()
        result = call(COMMIT, ticket)
        assert re.fullmatch("[0-9a-f]{64}", result["previous"])
        assert result == call(STATUS, primary) == call(BEGIN, primary)
        assert result["current"] and result["needed"] == [] and result["removed"] == []
        assert a.readlink().as_posix() == f"releases/{result['previous']}/files"
        assert contents(a) == SOURCE
        assert stat.S_IMODE((a / "bin/app").stat().st_mode) == 0o700
        assert stat.S_IMODE((a / "src/__init__.py").stat().st_mode) == 0o600
        assert not (tmp_path / "must-not-run").exists()
        other_result = call(COMMIT, upload(call, second, other, [0, 1, 2]))
        old = a.resolve()
        updated = {**SOURCE, "src/settings file.yaml": b"version: 2\n"}
        del updated["src/__init__.py"]
        next_request = plan(updated)
        assert call(STATUS, next_request)["removed"] == ["src/__init__.py"]
        ticket = upload(call, next_request, updated, [2])
        assert a.resolve() == old
        assert call(COMMIT, ticket)["previous"] != result["previous"]
        assert a.resolve() != old
        assert contents(a) == updated and contents(old) == SOURCE
        assert not (a / "model.bin").samefile(old / "model.bin")
        assert call(STATUS, second) == other_result and contents(b) == other
        # Removing one more entry only changes the manifest and tree.
        del updated["src/settings file.yaml"]
        assert call(COMMIT, upload(call, plan(updated), updated, []))["current"]
        assert contents(a) == updated and contents(b) == other


def test_project_cancel_failure_eof_and_retry_leave_previous_release_intact(tmp_path):
    directory = "robot projects/dashboard"
    request = plan({"file": b"old"}, directory)
    update = plan({"file": b"new"}, directory)
    root = tmp_path / directory
    with session(tmp_path) as call:
        before = call(COMMIT, upload(call, request, {"file": b"old"}, [0]))
        original = contents(root)
        token = upload(call, update, {"file": b"new"}, [0])
        assert call(ABORT, token) == call(ABORT, token) == {"aborted": True}
        call(COMMIT, token, -32015)
        call(COMMIT, upload(call, update, {"file": b"bad"}, [0]), -32014)
        assert contents(root) == original
        call(COMMIT, {"token": call(BEGIN, update)["token"]}, -32014)
        token = call(BEGIN, update)["token"]
        call(CHUNK, chunk(token, 0, b"n", offset=1), -32014)
        token = call(BEGIN, update)["token"]
        call(CHUNK, chunk(token, 0, b"n"))
    assert contents(root) == original
    assert [d.name for d in (root / "releases").iterdir()] == [before["previous"]]
    with session(tmp_path) as call:
        assert call(STATUS, request) == before
        assert call(COMMIT, upload(call, update, {"file": b"new"}, [0]))["current"]


def test_project_verification_checks_actual_bytes_modes_and_extra_files(tmp_path):
    data = {"app": b"abc", "config": b"012"}
    request = plan(data)
    root = tmp_path / request["directory"] / "current"
    with session(tmp_path) as call:
        call(COMMIT, upload(call, request, data, [0, 1]))
        (root / "extra").write_text("drift")
        assert not call(STATUS, request)["current"]
        extra_release = root.resolve()
        call(COMMIT, upload(call, request, data, []))
        assert contents(root) == data and (extra_release / "extra").read_text() == "drift"
        (root / "config").chmod(0o700)
        assert call(STATUS, request)["needed"] == [1]
        (root / "config").chmod(0o600)
        (root / "app").write_bytes(b"xyz")
        ticket = upload(call, request, data, [0])
        previous = root.resolve()
        (root / "config").write_bytes(b"123")
        call(COMMIT, ticket, -32015)
        assert root.resolve() == previous
        call(COMMIT, upload(call, request, data, [0, 1]))
        assert contents(root) == data
        (root / "app").unlink()
        (root / "app").symlink_to(root / "config")
        call(STATUS, request, -32014)


def test_project_roots_reject_conflicting_owner_nesting_and_concurrent_publication(tmp_path):
    data = {"a": b""}
    request = plan(data, "apps/one")
    with session(tmp_path) as first, session(tmp_path) as second:
        ticket = upload(first, request, data, [0])
        second(BEGIN, request, -32015)
        # A concurrent, unrelated project is independent.
        other = plan(data, "apps/two", SECOND)
        second(COMMIT, upload(second, other, data, [0]))
        first(COMMIT, ticket)
        for conflict in [plan(data, "apps/one", SECOND), plan(data, "apps/one", env=RELEASE),
                         plan(data, "apps/one/sub", SECOND), plan(data, "apps", SECOND)]:
            second(BEGIN, conflict, -32013)
        assert first(STATUS, request)["current"]
        assert first(STATUS, other)["current"]
        current = tmp_path / "apps/one/current"
        current.unlink()
        current.symlink_to("../two/current")
        first(STATUS, request, -32013)
        assert first(STATUS, other)["current"]


def test_project_rejects_unowned_roots_symlinks_and_unsafe_destinations(tmp_path):
    (tmp_path / "foreign").mkdir()
    (tmp_path / "foreign/user-file").write_text("preserve")
    (tmp_path / "link").symlink_to("foreign")
    (tmp_path / "unsafe").mkdir()
    (tmp_path / "unsafe").chmod(0o777)
    managed = plan()["directory"]
    paths = ["/", "/usr", "/etc/deploy", "/dev/fd/0", "foreign", "link/sub", "unsafe/sub",
             "../outside", "a/./b", "a/../b", "/tmp//bad", "tmp\\bad", "tmp\0bad", "~/.ssh",
             ".ssh/folder", ".jetanvil/workspaces", ".jetanvil/projects/" + SECOND + "/" + DEV,
             str(tmp_path / managed), managed + "/../bad"]
    before = set(tmp_path.rglob("*"))
    responses = rpc(tmp_path, *((BEGIN, {**plan(), "directory": path}) for path in paths))
    assert all(res["error"]["code"] == -32013 for res in responses)
    assert set(tmp_path.rglob("*")) == before and (tmp_path / "foreign/user-file").read_text() == "preserve"


def test_project_manifest_rejects_invalid_paths_duplicates_and_noncanonical_metadata(tmp_path):
    req = plan({"alpha": b""})
    item = req["files"][0]
    invalid = [{"files": []}, {"files": [item, item]}, {"projectId": FIRST.upper()}, {"environment": "../a"},
               {"files": [item, {**item, "path": "alpha/child"}]},
               {"files": [item, {**item, "path": "aaa"}]}, {"arbitrary": "value"}]
    invalid.extend({"files": [{**item, **delta}]} for delta in (
        {"path": "/absolute"}, {"path": "../outside"}, {"path": ".git/config"},
        {"path": "src/.ssh/id"}, {"path": "src/\nfoo"}, {"path": "a" * 256}, {"path": "x//y"},
        {"path": "\ud801"}, {"sha256": "bad"}, {"size": True}, {"executable": 1}, {"size": 8 * 1024**3 + 1},
    ))
    responses = rpc(tmp_path, *((BEGIN, {**req, **patch}) for patch in invalid))
    assert all(res["error"]["code"] == -32602 for res in responses)
    assert not list(tmp_path.iterdir())


def test_untracked_paths_are_private_and_do_not_include_removed_or_missing_files(tmp_path):
    data = {"src/a": b"a", "src/b": b"b"}
    req = plan(data)
    root = tmp_path / req["directory"] / "current"
    with session(tmp_path) as call:
        call(COMMIT, upload(call, req, data, [0, 1]))
        narrowed = plan({"src/a": b"a"})
        assert "untracked" not in call(STATUS, narrowed)
        (root / "src/b").unlink()
        missing = call(STATUS, req)
        assert "untracked" not in missing and missing["needed"] == [1]
        assert "untracked" not in call(STATUS, narrowed)
        token = upload(call, narrowed, data, [])
        # Drift after an approved begin must prevent publication without exposing names.
        (root / "src/private-notes").write_text("private")
        call(COMMIT, token, -32015)
        report = call(STATUS, narrowed)
        assert report["untracked"] is True and not report["current"]
        assert report["removed"] == ["src/b"] and report["needed"] == []
        assert "private" not in str(report)
        previous = root.resolve()
        result = call(COMMIT, upload(call, narrowed, data, []))
        assert "untracked" not in result and result["current"]
        assert (previous / "src/private-notes").read_text() == "private"
        assert contents(root) == {"src/a": b"a"}


@pytest.mark.parametrize("symlink", [False, True])
def test_parent_create_race_reopens_and_checks_the_winning_directory(tmp_path, monkeypatch, symlink):
    from test_runner import runner

    monkeypatch.setenv("HOME", str(tmp_path))
    mkdir = runner.os.mkdir

    def race(path, mode=0o777, *, dir_fd=None):
        if path == "shared":
            if symlink:
                (tmp_path / path).symlink_to(tmp_path)
            else:
                mkdir(path, 0o700, dir_fd=dir_fd)
        return mkdir(path, mode, dir_fd=dir_fd)

    monkeypatch.setattr(runner.os, "mkdir", race)
    deployment = runner.ProjectTransfer(plan({"file": b""}, "shared/app"))
    try:
        if symlink:
            with pytest.raises(runner.ProjectDestinationError):
                deployment.plan(True)
            assert not (tmp_path / "app").exists()
        else:
            assert deployment.plan(True)["needed"] == [0]
            assert deployment.commit()["current"]
            assert (tmp_path / "shared/app/current/file").read_bytes() == b""
    finally:
        deployment.close()


@pytest.mark.parametrize("mutation", ["replace", "chmod", "symlink"])
def test_commit_rechecks_hashed_leaf_identity_without_following_links(tmp_path, monkeypatch, mutation):
    from test_runner import runner

    monkeypatch.setenv("HOME", str(tmp_path))
    request = plan({"src/app": b""}, "app")
    deployment = runner.ProjectTransfer(request)
    try:
        deployment.plan(True)
        original = runner.atomic_write

        def change_after_verification(folder, name, data):
            original(folder, name, data)
            leaf = tmp_path / "app/releases" / deployment.release_id / "files/src/app"
            if mutation == "replace":
                replacement = tmp_path / "other"
                replacement.touch(mode=0o600)
                replacement.replace(leaf)
            elif mutation == "chmod":
                leaf.chmod(0o700)
            else:
                leaf.unlink()
                leaf.symlink_to(tmp_path)

        monkeypatch.setattr(runner, "atomic_write", change_after_verification)
        with pytest.raises(runner.ProjectBusy):
            deployment.commit()
    finally:
        deployment.close()
    assert not (tmp_path / "app/current").is_symlink()
    assert not list((tmp_path / "app/releases").iterdir())
