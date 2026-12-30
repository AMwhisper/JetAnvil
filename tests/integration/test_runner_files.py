"""Exercise scoped remote file browsing and publication over real Runner pipes in temporary projects."""

import base64
import os
import re
import stat
import subprocess
from hashlib import sha256

import pytest

from test_runner_artifacts import LIMIT, session
from test_runner_project import SECOND, plan
from test_runner_releases import ROLLBACK, TARGET, publish, selection


LIST, BEGIN, CHUNK, COMMIT, ABORT = ("files." + name for name in ("list", "begin", "chunk", "commit", "abort"))
PAYLOAD = bytes(range(256)) * 1024 + b"END"
MAXIMUM = 8 * 1024**3


def item(release, path="", root="shared", **target):
    return {**TARGET, **target, "releaseId": release, "path": path, "root": root}


def upload(target, content):
    return {**target, "mode": "upload", "size": len(content), "sha256": sha256(content).hexdigest()}


def block(token, offset, data):
    return {"token": token, "offset": offset, "data": base64.b64encode(data).decode("ascii")}


def stage(call, target, content):
    state = call(BEGIN, upload(target, content))
    token = state.pop("token")
    assert re.fullmatch("[0-9a-f]{32}", token)
    assert state == {**target, "size": len(content)}
    for offset in range(0, len(content), LIMIT):
        part = content[offset:offset + LIMIT]
        assert call(CHUNK, block(token, offset, part)) == {"token": token, "offset": offset + len(part)}
    return {"token": token}


def download(call, target, expected):
    state = call(BEGIN, {**target, "mode": "download"})
    token = state.pop("token")
    assert state == {**target, "size": len(expected)}
    for offset in range(0, len(expected), LIMIT):
        part = expected[offset:offset + LIMIT]
        assert call(CHUNK, {"token": token, "offset": offset}) == block(token, offset + len(part), part)
    return call(COMMIT, {"token": token})


def receipt(target, content):
    return {**target, "size": len(content), "sha256": sha256(content).hexdigest()}


def test_files_require_a_current_owned_release_and_reject_invalid_boundaries(tmp_path):
    target = item("a" * 64)
    valid = upload({**target, "path": "x"}, b"a")
    with session(tmp_path) as call:
        call(LIST, target, -32013)
        call(BEGIN, valid, -32013)
        call(BEGIN, {**target, "mode": "download"}, -32602)
        for changes in ({"projectId": "someone"}, {"environment": "../other"}, {"root": "home"},
                        {"releaseId": None}, {"releaseId": "A" * 64}, {"other": True}):
            call(LIST, {**target, **changes}, -32602)
        for path in ("/etc/passwd", "..", "../x", "a/./b", "a//b", "a/.git", ".env", ".ssh/config",
                     "x/.secrets/read", "a:b", "x\\escape", "name ", "a /b", "a/ b", "x/\n", "x/\u008f",
                     "x/\u2028", "x/\u2029", "a/\u202efile", "a/\u200b", "a/\udc80", "x" * 256,
                     "/".join("d" for _ in range(65)), "/".join("🙂" * 63 for _ in range(9)), False, 1):
            call(LIST, {**target, "path": path}, -32602)
            call(BEGIN, {**valid, "path": path}, -32602)
        for changes in ({"size": MAXIMUM + 1}, {"size": True}, {"size": -1}, {"sha256": "../x"},
                        {"root": "current"}, {"mode": "download"}, {"mode": "append"}, {"overwrite": True}):
            call(BEGIN, {**valid, **changes}, -32602)
        assert not list(tmp_path.iterdir())
        release = publish(call)
        call(LIST, target, -32015)
        call(LIST, item(release, projectId=SECOND), -32013)
        call(LIST, item(release, directory="/etc/config"), -32013)
        assert not (tmp_path / TARGET["directory"] / "shared").exists()


def test_manifest_browsing_download_and_shared_files_persist_across_deployments_and_rollbacks(tmp_path):
    root = tmp_path / TARGET["directory"]
    shared = root / "shared"
    with session(tmp_path) as call:
        first = publish(call, {"src/算法.py": PAYLOAD, "empty": b"", ".env": b"not visible"})
        current = item(first, root="current")
        assert call(LIST, current) == {
            **current, "exists": True, "entries": [
                {"name": "src", "kind": "directory", "size": 0},
                {"name": "empty", "kind": "file", "size": 0}]}
        assert call(LIST, {**current, "path": "src"})["entries"] == [
            {"name": "算法.py", "kind": "file", "size": len(PAYLOAD)}]
        for path, content in (("src/算法.py", PAYLOAD), ("empty", b"")):
            target = {**current, "path": path}
            assert download(call, target, content) == receipt(target, content)
        assert call(LIST, item(first)) == {**item(first), "exists": False, "entries": []}
        assert not shared.exists()
        target = item(first, "项目 1/data/example.bin")
        token = stage(call, target, PAYLOAD)
        assert not shared.exists()
        assert call(COMMIT, token) == receipt(target, PAYLOAD)
        path = shared / target["path"]
        assert stat.S_IMODE(shared.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert path.read_bytes() == PAYLOAD
        call(BEGIN, upload(target, b"replacement"), -32035)
        empty = item(first, "empty.bin")
        assert call(COMMIT, stage(call, empty, b"")) == receipt(empty, b"")
        assert download(call, empty, b"") == receipt(empty, b"")
        assert call(LIST, item(first, "项目 1/data"))["entries"] == [
            {"name": "example.bin", "kind": "file", "size": len(PAYLOAD)}]
        assert call("project.inspect", TARGET)["integrity"] == "verified"
        second = publish(call, {"app.py": b"new"})
        call(BEGIN, {**target, "mode": "download"}, -32015)
        new_target = {**target, "releaseId": second}
        assert download(call, new_target, PAYLOAD) == receipt(new_target, PAYLOAD)
        call(ROLLBACK, selection(second, first))
        assert download(call, target, PAYLOAD) == receipt(target, PAYLOAD)


def test_download_never_commits_undeclared_or_modified_release_content(tmp_path):
    with session(tmp_path) as call:
        release = publish(call, {"data": b"original"})
        current = tmp_path / TARGET["directory"] / "current"
        (current / "secret").write_bytes(b"new")
        (current / "secret").chmod(0o600)
        (current / "unknown").mkdir(mode=0o700)
        assert [e["name"] for e in call(LIST, item(release, root="current"))["entries"]] == ["data"]
        call(LIST, item(release, "unknown", "current"), -32034)
        call(BEGIN, {**item(release, "secret", "current"), "mode": "download"}, -32034)
        (current / "data").write_bytes(b"tampered")
        state = call(BEGIN, {**item(release, "data", "current"), "mode": "download"})
        call(CHUNK, {"token": state["token"], "offset": 0})
        call(COMMIT, {"token": state["token"]}, -32036)
        (current / "data").unlink()
        (current / "data").symlink_to(current / "secret")
        call(BEGIN, {**item(release, "data", "current"), "mode": "download"}, -32034)


def test_anonymous_upload_discards_bad_sequences_wrong_digest_abort_and_eof(tmp_path):
    shared = tmp_path / TARGET["directory"] / "shared"
    with session(tmp_path) as call:
        target = item(publish(call), "nested/value")
        request = upload(target, b"abc")
        for changes in ({"offset": 1}, {"data": "YWJjZA=="}, {"token": "a" * 32}):
            token = call(BEGIN, request)["token"]
            call(CHUNK, {**block(token, 0, b"a"), **changes}, -32036)
            call(COMMIT, {"token": token}, -32036)
        token = call(BEGIN, request)["token"]
        call(CHUNK, {"token": token, "offset": 0}, -32036)
        for bad in ("", "*", "YQ", "YR==", base64.b64encode(b"x" * (LIMIT + 1)).decode()):
            token = call(BEGIN, request)["token"]
            call(CHUNK, {"token": token, "offset": 0, "data": bad}, -32602)
        token = call(BEGIN, request)["token"]
        call(CHUNK, block(token, 0, b"x"))
        call(COMMIT, {"token": token}, -32036)
        token = call(BEGIN, request)["token"]
        call(CHUNK, block(token, 0, b"ABC"))
        call(COMMIT, {"token": token}, -32036)
        assert call(ABORT, stage(call, target, b"abc")) == {"aborted": True}
        token = call(BEGIN, {**request, "size": MAXIMUM})["token"]
        call(CHUNK, block(token, 0, b"unfinished"))
    assert not shared.exists()
    with session(tmp_path) as call:
        call(COMMIT, {"token": token}, -32036)
        call(COMMIT, stage(call, target, b"retry"))
        assert (shared / target["path"]).read_bytes() == b"retry"


def test_remote_files_hide_unsafe_entries_and_never_follow_linked_paths(tmp_path):
    root = tmp_path / TARGET["directory"]
    shared = root / "shared"
    with session(tmp_path) as call:
        release = publish(call)
        outside = tmp_path / "outside"
        outside.mkdir(mode=0o700)
        shared.symlink_to(outside)
        call(LIST, item(release), -32034)
        call(BEGIN, upload(item(release, "escape"), b"bad"), -32034)
        shared.unlink()
        shared.mkdir(mode=0o700)
        (shared / "alias").symlink_to(outside)
        (shared / "file").symlink_to(root / "current/app.py")
        os.mkfifo(shared / "fifo", 0o600)
        (shared / "linked").write_bytes(b"x")
        (shared / "second").hardlink_to(shared / "linked")
        (shared / "writable").write_bytes(b"x")
        (shared / "writable").chmod(0o666)
        (shared / ".secret").write_bytes(b"x")
        (shared / "a\u202ex").write_bytes(b"x")
        assert not call(LIST, item(release))["entries"]
        for name in ("file", "fifo", "linked", "second", "writable", "alias/out"):
            call(BEGIN, {**item(release, name), "mode": "download"}, -32034)
        call(BEGIN, upload(item(release, "alias/out"), b"bad"), -32034)
        call(BEGIN, upload(item(release, "file"), b"bad"), -32035)
        assert not list(outside.iterdir())


def test_no_overwrite_under_concurrency_and_detect_external_parent_replacement(tmp_path):
    with session(tmp_path) as call, session(tmp_path) as other:
        target = item(publish(call), "folder/demo")
        a, b = stage(call, target, b"A"), stage(other, target, b"B")
        call(COMMIT, a)
        other(COMMIT, b, -32035)
        shared = tmp_path / TARGET["directory"] / "shared"
        assert (shared / target["path"]).read_bytes() == b"A"
        token = stage(call, {**target, "path": "folder/changed"}, b"bad")
        (shared / "folder").rename(shared / "original")
        (shared / "folder").mkdir(mode=0o700)
        call(COMMIT, token, -32015)
        assert not (shared / "folder/changed").exists()
        assert not (shared / "original/changed").exists()


@pytest.mark.parametrize("mutation", ["rewrite", "replace", "swap-current"])
def test_download_commit_checks_inode_and_release_and_blocks_cooperative_rollback(tmp_path, mutation):
    root = tmp_path / TARGET["directory"]
    with session(tmp_path) as call, session(tmp_path) as other:
        old = publish(call)
        current = publish(call, {"main": b"new"})
        target = item(current, "result")
        call(COMMIT, stage(call, target, b"from application"))
        token = call(BEGIN, {**target, "mode": "download"})["token"]
        other(ROLLBACK, selection(current, old), -32015)
        other("project.begin", plan({"some": b"other"}), -32015)
        call(CHUNK, {"token": token, "offset": 0})
        path = root / "shared/result"
        if mutation == "rewrite":
            path.write_bytes(b"from application")
        elif mutation == "replace":
            path.rename(path.with_name("previous"))
            path.write_bytes(b"from application")
        else:
            (root / "current").unlink()
            (root / "current").symlink_to(f"releases/{old}/files")
        call(COMMIT, {"token": token}, -32015)
        assert other("project.inspect", TARGET)["releaseId"] in (old, current)


def test_empty_missing_and_large_files_and_raw_directory_limit(tmp_path):
    with session(tmp_path) as call:
        target = item(publish(call), "large")
        shared = tmp_path / TARGET["directory"] / "shared"
        shared.mkdir(mode=0o700)
        assert not call(LIST, {**target, "path": "missing"})["exists"]
        path = shared / "large"
        with path.open("wb") as stream:
            stream.truncate(MAXIMUM)
        path.chmod(0o600)
        state = call(BEGIN, {**target, "mode": "download"})
        assert state["size"] == MAXIMUM
        token = state["token"]
        chunk = call(CHUNK, {"token": token, "offset": 0})
        assert base64.b64decode(chunk["data"]) == bytes(LIMIT)
        call(COMMIT, {"token": token}, -32036)
        with path.open("ab") as stream:
            stream.write(b"x")
        call(BEGIN, {**target, "mode": "download"}, -32034)
        for i in range(1999):
            (shared / str(i)).touch(mode=0o600)
        call(BEGIN, upload({**target, "path": "extra"}, b"new"), -32037)
        token = stage(call, {**target, "path": "nested/extra"}, b"new")
        call(COMMIT, token, -32037)
        assert not (shared / "nested").exists()
        (shared / "extra").touch(mode=0o600)
        call(LIST, item(target["releaseId"]), -32037)


def test_direct_custom_directory_remains_isolated_by_project_identity(tmp_path):
    with session(tmp_path) as call:
        project = {"projectId": SECOND, "directory": "apps/side project"}
        release = publish(call, directory=project["directory"], project=SECOND)
        target = item(release, "config.yaml", **project)
        call(COMMIT, stage(call, target, b"enabled: true"))
        assert (tmp_path / project["directory"] / "shared/config.yaml").read_bytes() == b"enabled: true"
        call(LIST, {**target, "path": "", "projectId": TARGET["projectId"]}, -32013)
        assert not (tmp_path / TARGET["directory"]).exists()


OVERLAY = """
umask 077
/usr/bin/mount -t tmpfs tmpfs "$1" && /usr/bin/mkdir "$1/upper" "$1/work" || exit
/usr/bin/mount -t overlay -o "lowerdir=$2,upperdir=$1/upper,workdir=$1/work,xino=off" overlay "$HOME" || exit
cd "$HOME" && shift 2 && exec "$@"
"""


@pytest.fixture
def overlay(tmp_path):
    """A home on an overlay root, where one mount has a st_dev for directories and another for files."""
    home, lower, layers = folders = [tmp_path / name for name in ("home", "lower", "layers")]
    for folder in folders:
        folder.mkdir(mode=0o700)
    wrap = ["/usr/bin/unshare", "--user", "--map-root-user", "--mount", "/bin/sh", "-c", OVERLAY, "sh",
            str(layers), str(lower)]
    check = "import os; open('probe', 'x').close(); print(os.stat('.').st_dev != os.stat('probe').st_dev)"
    probe = subprocess.run([*wrap, "/usr/bin/python3", "-I", "-c", check], cwd=home, capture_output=True,
                           env={"HOME": str(home), "PATH": ""}, text=True, timeout=10)
    if probe.returncode:
        pytest.skip("Overlay mounts need unprivileged user namespaces: " + probe.stderr.strip())
    assert probe.stdout == "True\n"
    return home, wrap


def test_overlay_root_files_can_be_listed_read_and_uploaded(overlay):
    home, wrap = overlay
    with session(home, wrap=wrap) as call:
        release = publish(call, {"src/app.py": PAYLOAD, "empty": b""})
        current = item(release, root="current")
        assert call(LIST, current)["entries"] == [{"name": "src", "kind": "directory", "size": 0},
                                                  {"name": "empty", "kind": "file", "size": 0}]
        assert call(LIST, {**current, "path": "src"})["entries"] == [
            {"name": "app.py", "kind": "file", "size": len(PAYLOAD)}]
        target = {**current, "path": "src/app.py"}
        assert download(call, target, PAYLOAD) == receipt(target, PAYLOAD)
        target = item(release, "data/example.bin")
        assert call(COMMIT, stage(call, target, PAYLOAD)) == receipt(target, PAYLOAD)
        assert download(call, target, PAYLOAD) == receipt(target, PAYLOAD)
        data = item(release, "data")
        example = {"name": "example.bin", "kind": "file", "size": len(PAYLOAD)}
        assert call(LIST, data)["entries"] == [example]

        # Another filesystem mounted over a file or a folder is still out of bounds.
        for name, content in (("file", b"over"), ("folder/inside", b"")):
            call(COMMIT, stage(call, item(release, "data/" + name), content))
        outside = home.with_name("lower")
        (outside / "secret").write_bytes(b"home")
        (outside / "secret").chmod(0o600)
        inside = home / TARGET["directory"] / "shared/data"
        for source, name in ((outside / "secret", "file"), (outside, "folder")):
            subprocess.run(["/usr/bin/nsenter", "--target", str(call.pid), "--user", "--preserve-credentials",
                            "--mount", "/usr/bin/mount", "--bind", str(source), str(inside / name)],
                           check=True, timeout=10)
        assert call(LIST, data)["entries"] == [example]
        call(BEGIN, {**item(release, "data/file"), "mode": "download"}, -32034)
        call(LIST, item(release, "data/folder"), -32034)
        call(BEGIN, {**item(release, "data/folder/secret"), "mode": "download"}, -32034)
