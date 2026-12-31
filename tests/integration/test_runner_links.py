"""Exercise home-directory aliases through the real Runner protocol and local release locks."""

import json

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_project import ABORT, BEGIN, COMMIT, SECOND, STATUS, plan, upload
from test_runner_releases import HISTORY, ROLLBACK, SOURCE, publish

LINK_CONFLICT = -32065
DATA = {"app.py": b"pass\n"}
NAME = "Autoaim_2026"


def linked(name=NAME, data=DATA, **options):
    return {**plan(data, **options), "binding": SOURCE, "linkName": name}


def link_only(call, request, release):
    preview = call(STATUS, request)
    assert preview == {"linkPending": True, "directory": request["directory"], "current": True,
                       "previous": release, "needed": [], "removed": []}
    begin = call(BEGIN, request)
    token = begin.pop("token")
    assert begin.pop("releaseId") == release
    assert begin == preview
    return {"token": token}


@pytest.mark.parametrize("place", ["managed", "custom", "absolute"])
def test_project_shortcut_follows_stable_current_across_publish_and_rollback(tmp_path, place):
    directory = {"managed": None, "custom": "Robot projects/compiled",
                 "absolute": str(tmp_path / "shared" / "Robot")}[place]
    request = linked(directory=directory)
    target = {key: request[key] for key in runner.PROJECT_TARGET}
    root = tmp_path / target["directory"]
    alias = tmp_path / "JetAnvil" / NAME
    with session(tmp_path) as call:
        assert call(STATUS, request)["linkPending"]
        assert not list(tmp_path.iterdir())
        ticket = upload(call, request, DATA, [0])
        assert not alias.parent.exists()
        call(ABORT, ticket)
        assert not alias.parent.exists()
        first = call(COMMIT, upload(call, request, DATA, [0]))
        assert call(STATUS, request) == call(BEGIN, request) == first
        assert alias.readlink() == root / "current" and alias.samefile(root / "current")
        assert "linkName" not in json.loads((alias.resolve().parent / "manifest.json").read_bytes())
        other = {"app.py": b"print(1)\n"}
        second = call(COMMIT, upload(call, linked(data=other, directory=directory), other, [0]))
        assert (alias / "app.py").read_bytes() == other["app.py"]
        call(ROLLBACK, {**target, "expectedCurrent": second["previous"], "releaseId": first["previous"]})
        assert (alias / "app.py").read_bytes() == DATA["app.py"]
        assert call(STATUS, request) == first
        assert len(call(HISTORY, target)["releases"]) == 2


def test_add_rename_and_repair_shortcut_do_not_create_new_releases(tmp_path):
    request = linked()
    target = {key: request[key] for key in runner.PROJECT_TARGET}
    alias = tmp_path / "JetAnvil" / NAME
    new = alias.with_name("My.Robot-2")
    with session(tmp_path) as call:
        current = publish(call, DATA)
        history = call(HISTORY, target)
        ticket = link_only(call, request, current)
        assert not alias.parent.exists()
        call(ABORT, ticket)
        assert not alias.parent.exists()
        assert call(COMMIT, link_only(call, request, current))["previous"] == current
        ticket = link_only(call, linked(new.name), current)
        assert alias.is_dir() and not new.is_symlink()
        assert call(COMMIT, ticket)["previous"] == current
        assert not alias.is_symlink() and new.is_dir()
        new.unlink()
        call(COMMIT, link_only(call, linked(new.name), current))
        assert new.is_dir() and call(HISTORY, target) == history


@pytest.mark.parametrize("kind", ["file", "dir", "unrelated", "same-target"])
def test_existing_names_are_never_claimed_or_removed_on_rename(tmp_path, kind):
    request = linked()
    root = tmp_path / request["directory"]
    alias = tmp_path / "JetAnvil" / NAME
    with session(tmp_path) as call:
        current = call(COMMIT, upload(call, request, DATA, [0]))["previous"]
        alias.unlink()
        if kind == "file":
            alias.write_text("mine")
        elif kind == "dir":
            alias.mkdir()
        else:
            alias.symlink_to(root / "current" if kind == "same-target" else tmp_path / "missing")
        before = alias.lstat()
        call(STATUS, request, LINK_CONFLICT)
        call(COMMIT, link_only(call, linked("Elsewhere"), current))
        assert runner.project_identity(alias.lstat()) == runner.project_identity(before)
        assert alias.with_name("Elsewhere").samefile(root / "current")


def test_link_conflicts_and_concurrent_replacements_do_not_switch_release(tmp_path):
    alias = tmp_path / "JetAnvil" / NAME
    with session(tmp_path) as first, session(tmp_path) as second:
        a = linked()
        b = linked(project=SECOND)
        token = upload(second, b, DATA, [0])
        original = first(COMMIT, upload(first, a, DATA, [0]))
        second(COMMIT, token, LINK_CONFLICT)
        assert not (tmp_path / b["directory"] / "current").is_symlink()
        assert first(STATUS, a) == original
        update = {"app.py": b"raise SystemExit\n"}
        token = upload(first, linked("New", update), update, [0])
        conflict = alias.with_name("New")
        conflict.write_text("mine")
        first(COMMIT, token, LINK_CONFLICT)
        assert conflict.read_text() == "mine" and first(STATUS, a) == original
        token = link_only(first, linked("Next"), original["previous"])
        (alias / "app.py").write_bytes(b"changed")
        first(COMMIT, token, -32014)
        assert alias.is_symlink() and not alias.with_name("Next").is_symlink()


def test_invalid_names_and_unsafe_roots_are_rejected(tmp_path):
    with session(tmp_path) as call:
        for name in ("", None, 0, True, [], ".", "..", ".x", "/absolute", "a/b", "x\n", "é", "x" * 65):
            call(BEGIN, linked(name), -32602)
        for path in ("JetAnvil", f"JetAnvil/{NAME}/src", str(tmp_path / "JetAnvil" / NAME)):
            call(BEGIN, linked(directory=path), LINK_CONFLICT)
        assert not list(tmp_path.iterdir())
        folder = tmp_path / "JetAnvil"
        folder.symlink_to(tmp_path)
        call(STATUS, linked(), LINK_CONFLICT)
        folder.unlink()
        folder.mkdir()
        folder.chmod(0o777)
        call(STATUS, linked(), LINK_CONFLICT)
        assert not list(folder.iterdir())


def test_failed_publication_restores_alias_and_receipt(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    request = linked()
    alias = tmp_path / "JetAnvil" / NAME
    with session(tmp_path) as call:
        original = call(COMMIT, upload(call, request, DATA, [0]))

    def fail_publication(*args):
        raise runner.ProjectBusy

    monkeypatch.setattr(runner, "switch_project", fail_publication)
    deploy = runner.ProjectTransfer(linked("New", {"empty": b""}))
    try:
        assert deploy.plan(True)["linkPending"]
        with pytest.raises(runner.ProjectBusy):
            deploy.commit()
    finally:
        deploy.close()
    assert list(alias.parent.iterdir()) == [alias]
    with session(tmp_path) as call:
        assert call(STATUS, request) == original


def test_replaced_link_folder_blocks_release_until_new_preview(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    alias = tmp_path / "JetAnvil" / NAME
    request = linked(data={"empty": b""})
    write = runner.atomic_write

    def swap_after_link(folder, name, data):
        write(folder, name, data)
        if name == runner.PROJECT_LINK:
            alias.parent.rename(tmp_path / "moved")
            alias.parent.mkdir(mode=0o700)
            alias.write_text("mine")

    monkeypatch.setattr(runner, "atomic_write", swap_after_link)
    deploy = runner.ProjectTransfer(request)
    try:
        deploy.plan(True)
        with pytest.raises(runner.ProjectBusy):
            deploy.commit()
    finally:
        deploy.close()
    assert alias.read_text() == "mine" and not list((tmp_path / "moved").iterdir())
    assert not (tmp_path / request["directory"] / "current").is_symlink()


def test_user_file_racing_retirement_survives(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    alias = tmp_path / "JetAnvil" / NAME
    with session(tmp_path) as call:
        call(COMMIT, upload(call, linked(), DATA, [0]))
    receipt = runner.ProjectLink.receipt

    def swap_after_receipt(self, folder, name):
        result = receipt(self, folder, name)
        if name == NAME:
            alias.unlink()
            alias.write_text("mine")
        return result

    monkeypatch.setattr(runner.ProjectLink, "receipt", swap_after_receipt)
    deploy = runner.ProjectTransfer(linked("New"))
    try:
        deploy.plan(True)
        assert deploy.commit()["current"]
    finally:
        deploy.close()
    assert alias.read_text() == "mine" and alias.with_name("New").is_dir()
    assert sorted(p.name for p in alias.parent.iterdir()) == [NAME, "New"]
