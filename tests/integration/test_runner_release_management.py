"""Release labels, comparisons and guarded removal using isolated SSH Runner homes."""

from hashlib import sha256

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_process import START, read
from test_runner_project import ABORT, BEGIN, COMMIT, SECOND, STATUS, plan, upload
from test_runner_releases import DATA, HISTORY, ROLLBACK, SOURCE, TARGET, VERIFY, publish, selection

DELETE = "project.delete"
STABLE = "project.stable"
COMPARE = "project.compare"


def deploy(call, data, *, metadata=None, project=None):
    request = {**plan(data, **({"project": project} if project else {})),
               "binding": SOURCE, "metadata": metadata or {}}
    ticket = upload(call, request, data, list(range(len(data))))
    return call(COMMIT, ticket)["previous"]


def records(call, target=TARGET):
    return {item["releaseId"]: item for item in call(HISTORY, target)["releases"]}


def test_release_metadata_validation_before_any_files_are_created(tmp_path):
    with session(tmp_path) as call:
        for invalid in (None, 42, [], {"unknown": ""}, {"name": ""}, {"name": "a" * 81}, {"name": " hi"},
                        {"name": "hi\ufeff"}, {"notes": "bad\x80log"}, {"notes": "line\nfeed"},
                        {"notes": "a\u2028b"}, {"notes": "a" * 501}, {"notes": True}, {"commit": "A" * 40},
                        {"commit": "f" * 41}, {"dirty": False}, {"commit": "a" * 64, "dirty": 0},
                        {"git": None}, {"git": "unknown"}, {"git": ["unavailable"]},
                        {"git": "no-commits", "dirty": False}, {"git": "not-tracked", "commit": "a" * 40},
                        {"git": "unavailable", "commit": "b" * 64, "dirty": True}):
            for method in (BEGIN, STATUS):
                call(method, {**plan(DATA), "metadata": invalid}, -32602)
        assert not list(tmp_path.iterdir())


def test_history_retains_each_git_observation_across_reconnect_and_rollback(tmp_path):
    with session(tmp_path) as call:
        releases = {deploy(call, {"v": state.encode()}, metadata={"git": state}): {"git": state}
                    for state in ("not-tracked", "no-commits", "unavailable")}
        previous = next(iter(releases))
        current = deploy(call, {"v": b"committed"}, metadata={"commit": "a" * 40, "dirty": False})
        call(ROLLBACK, selection(current, previous))
    with session(tmp_path) as call:
        history = records(call)
        for release_id, metadata in releases.items():
            assert history[release_id]["metadata"] == metadata
        assert history[current]["metadata"] == {"commit": "a" * 40, "dirty": False}


def test_numbers_survive_deletion_rollback_and_restart_without_renaming_older_releases(tmp_path):
    root = tmp_path / TARGET["directory"]
    metadata = {"name": "新版本 🚀", "notes": "Smoke test · 3", "commit": "abcde" * 8, "dirty": True}
    with session(tmp_path) as call:
        legacy = publish(call)
        first = deploy(call, {"src/v": b"one"}, metadata=metadata)
        folder = root / "releases" / first
        manifest = (folder / "manifest.json").read_bytes()
        assert sha256(manifest).hexdigest() == first
        extra = {**plan({"src/v": b"one"}), "binding": SOURCE, "metadata": {"name": "Ignored"}}
        assert "token" not in call(BEGIN, extra)
        link = call(BEGIN, {**extra, "linkName": "demo"})
        assert call(COMMIT, {"token": link["token"]})["previous"] == first
        call(ABORT, upload(call, {**plan(DATA), "metadata": {}}, DATA, [0]))
        other = deploy(call, DATA, project=SECOND)
        second = deploy(call, {"nested/src/v": b"two", "nested/empty": b""})
        history = records(call)
        assert "number" not in history[legacy] and "metadata" not in history[legacy]
        assert history[first]["number"] == 1 and history[first]["metadata"] == metadata
        assert history[second]["number"] == 2 and history[second]["metadata"] == {}
        other_target = {k: v for k, v in plan(DATA, project=SECOND).items() if k != "files"}
        assert records(call, other_target)[other]["number"] == 1
        current = selection(second, second)
        call(DELETE, current, -32066)
        assert call(STABLE, {**current, "stable": True}) == {
            **TARGET, "current": second, "releaseId": second, "stable": True}
        call(ROLLBACK, selection(second, first))
        assert (tmp_path / "JetAnvil/demo").resolve() == folder / "files"
        assert records(call)[second]["stable"]
        request = selection(first, second)
        call(DELETE, request, -32066)
        call(STABLE, {**current, "stable": False}, -32015)
        call(STABLE, {**request, "stable": 0}, -32602)
        call(STABLE, {**request, "stable": False})
        assert "stable" not in records(call)[second]
        call(DELETE, {**request, "path": "files"}, -32602)
        assert call(DELETE, request) == {**TARGET, "current": first, "releaseId": second, "deleted": True}
        assert not (root / "releases" / second).exists()
        assert (folder / "manifest.json").read_bytes() == manifest
        assert set(records(call)) == {first, legacy}
    with session(tmp_path) as call:
        third = deploy(call, DATA, metadata={"commit": "f" * 64, "dirty": False})
        assert records(call)[third]["number"] == 3
        assert call(VERIFY, selection(third, legacy))["diff"] == []
        counter = root / runner.PROJECT_COUNTER
        counter.write_bytes(b"{}")
        request = {**plan({"v": b"new"}), "metadata": {}}
        call(BEGIN, request, -32066)
        counter.unlink()
        call(BEGIN, request, -32066)


def test_comparison_is_current_to_target_and_text_reads_are_bound_to_verified_entries(tmp_path):
    old = {"added": b"", "app": "old 🐉\n".encode(), "bin/mode": b"pass", "same": b"x",
           "bad": b"\xff", "binary": b"\0", "large": b"v" * (256 * 1024 + 1)}
    new = {"app": b"new", "bin/mode": b"pass", "removed": b"bye", "same": b"x"}
    with session(tmp_path) as call:
        first = deploy(call, old)
        update = {**plan(new), "binding": SOURCE, "metadata": {}}
        update["files"][1]["executable"] = False
        second = call(COMMIT, upload(call, update, new, [0, 1, 2]))["previous"]
        request = selection(second, first)
        assert call(VERIFY, request)["diff"] == [
            {"path": "added", "kind": "added"}, {"path": "app", "kind": "modified"},
            {"path": "bad", "kind": "added"}, {"path": "bin/mode", "kind": "mode"},
            {"path": "binary", "kind": "added"}, {"path": "large", "kind": "added"},
            {"path": "removed", "kind": "removed"}]
        for path, before, after in (("app", "new", "old 🐉\n"), ("added", None, ""), ("removed", "bye", None)):
            assert call(COMPARE, {**request, "path": path}) == {
                **TARGET, "releaseId": first, "current": second, "path": path, "before": before, "after": after}
        for path in ("same", "bad", "binary", "large", "bin/mode", "unlisted"):
            call(COMPARE, {**request, "path": path}, -32067)
        call(COMPARE, {**request, "path": "../manifest.json"}, -32602)
        call(COMPARE, {**selection(first, second), "path": "app"}, -32015)
        root = tmp_path / TARGET["directory"]
        (root / "current/app").write_bytes(b"bad")
        call(COMPARE, {**request, "path": "app"}, -32025)
        (root / "releases" / second / "manifest.json").write_text("{}")
        assert "diff" not in call(VERIFY, request)
        assert call(ROLLBACK, request)["current"] == first


@pytest.mark.parametrize("damage", ["extra", "link", "missing", "changed", "stability", "lost_marker", "manifest"])
def test_removal_refuses_damaged_or_unmanaged_releases(tmp_path, damage):
    with session(tmp_path) as call:
        first = deploy(call, DATA)
        second = deploy(call, {"v": b"new"})
        root = tmp_path / TARGET["directory"]
        folder = root / "releases" / first
        outside = tmp_path / "keep"
        outside.write_bytes(b"important")
        if damage == "extra":
            (folder / "unknown").mkdir()
        elif damage == "link":
            (folder / "files" / "unknown").symlink_to(outside)
        elif damage == "missing":
            (folder / "files/app.py").unlink()
        elif damage == "changed":
            (folder / "files/app.py").write_bytes(b"edited")
        elif damage == "stability":
            (folder / runner.RELEASE_STABLE).write_bytes(b"{}")
        elif damage == "lost_marker":
            (folder / runner.RELEASE_STABLE).unlink()
        elif damage == "manifest":
            (folder / "manifest.json").write_bytes(b"{}")
        call(DELETE, selection(second, first), -32066)
        assert folder.is_dir() and outside.read_bytes() == b"important" and (root / "current/v").read_bytes() == b"new"


def test_release_pin_follows_an_open_project_shell_across_redeployment(tmp_path):
    with session(tmp_path) as call, session(tmp_path) as shell:
        first = deploy(call, DATA)
        app = shell(START, {**TARGET, "releaseId": first, "mode": "shell", "cols": 80, "rows": 24})
        second = deploy(call, {"v": b"new"})
        call(DELETE, selection(second, first), -32066)
        assert read(shell, app, send=b"exit\n")[0]["exitCode"] == 0
        assert call(DELETE, selection(second, first))["deleted"]
