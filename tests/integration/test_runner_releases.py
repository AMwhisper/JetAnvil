"""Exercise the SSH release history and rollback protocol with disposable projects and wheelhouses."""

import json
import os
from hashlib import sha256
from pathlib import Path

import pytest

from fixture_wheel import wheel
from test_runner_artifacts import session
from test_runner_environment import INSPECT, INSTALL, REQUEST, RESOLVE, SPEC
from test_runner_process import START, read
from test_runner_project import ABORT, BEGIN, COMMIT, SECOND, STATUS, plan, upload
from test_runner_workspace import BUNDLE

HISTORY = "project.history"
VERIFY = "project.verify"
ROLLBACK = "project.rollback"
DATA = {"app.py": b"pass\n"}
TARGET = {k: v for k, v in plan(DATA).items() if k != "files"}
SOURCE = {"kind": "source"}
UNLOCKED = {"kind": "unlocked"}


def selection(current, release):
    return {**TARGET, "expectedCurrent": current, "releaseId": release}


def locked(spec):
    identity = {k: TARGET[k] for k in ("projectId", "environment")}
    payload = json.dumps({**identity, "input": spec}, sort_keys=True, separators=(",", ":")).encode()
    return {"kind": "locked", "pythonEnvironment": spec, "lockDigest": sha256(payload).hexdigest()}


def publish(call, data=DATA, binding=SOURCE, needed=None, **target):
    request = {**plan(data, **target), "binding": binding}
    token = upload(call, request, data, list(range(len(data))) if needed is None else needed)
    return call(COMMIT, token)["previous"]


def test_history_is_private_read_only_and_bound_to_the_requested_target(tmp_path):
    with session(tmp_path) as call:
        assert call(HISTORY, TARGET) == {**TARGET, "current": None, "skipped": 0, "releases": []}
        call(ROLLBACK, selection("a" * 64, "b" * 64), -32015)
        call(HISTORY, {**TARGET, "directory": "../outside"}, -32013)
        call(HISTORY, {**TARGET, "files": []}, -32602)
        call(ROLLBACK, selection("a" * 64, "a" * 64), -32602)
        for invalid in (TARGET, selection(None, "a" * 64), selection("a" * 64, "../release"),
                        {**selection("a" * 64, "b" * 64), "binding": SOURCE}):
            call(VERIFY, invalid, -32602)
        for binding in (None, {}, {"kind": "legacy"}, {"kind": "locked"}, locked(SPEC),
                        {**SOURCE, "pythonEnvironment": SPEC}, {**UNLOCKED, "lockDigest": "0" * 64}):
            call(BEGIN, {**plan(DATA), "binding": binding}, -32602)
        oversized = {**plan({f"{i:04}" + "x" * 235: b"" for i in range(1400)}), "binding": SOURCE}
        assert 480 * 1024 < len(json.dumps(oversized, separators=(",", ":"))) < 512 * 1024
        call(BEGIN, oversized, -32602)
        assert not list(tmp_path.iterdir())
        first = publish(call)
        second = publish(call, project=SECOND)
        call(HISTORY, {**TARGET, "projectId": SECOND}, -32013)
        call(VERIFY, selection(first, second), -32025)
        result = call(HISTORY, TARGET)
        item, = result["releases"]
        assert item["createdAt"] > 0
        assert item == {"releaseId": first, "createdAt": item["createdAt"], "kind": "source",
                        "files": 1, "bytes": len(DATA["app.py"])}
        assert call(VERIFY, selection(first, first)) == {**plan(DATA), "binding": SOURCE,
                                                         "current": first, "releaseId": first}
        assert call(HISTORY, TARGET) == result


def test_legacy_and_unlocked_releases_are_visible_but_cannot_be_activated(tmp_path):
    root = tmp_path / TARGET["directory"]
    with session(tmp_path) as call:
        release = call(COMMIT, upload(call, plan(DATA), DATA, [0]))["previous"]
        # Reproduce the exact P2.23 format without a deployment timestamp.
        folder = root / "releases" / release
        saved = json.loads((folder / "manifest.json").read_bytes())
        del saved["createdAt"]
        raw = json.dumps(saved, sort_keys=True, separators=(",", ":")).encode()
        (folder / "manifest.json").write_bytes(raw)
        legacy = sha256(raw).hexdigest()
        folder.rename(folder.with_name(legacy))
        (root / "current").unlink()
        (root / "current").symlink_to(f"releases/{legacy}/files")
        assert call(STATUS, plan(DATA))["current"]
        unlocked = publish(call, binding=UNLOCKED, needed=[])
        source = publish(call, needed=[])
        assert call(BEGIN, {**plan(DATA), "binding": SOURCE})["current"]
        assert call(STATUS, plan(DATA))["previous"] == source
        history = call(HISTORY, TARGET)
        assert history["current"] == source and not history["skipped"]
        assert history["releases"][-1]["createdAt"] == 0
        assert {item["releaseId"]: item["kind"] for item in history["releases"]} == {
            legacy: "legacy", unlocked: "unlocked", source: "source"}
        for unusable in (legacy, unlocked):
            call(VERIFY, selection(source, unusable), -32025)
            call(ROLLBACK, selection(source, unusable), -32025)
        assert call(HISTORY, TARGET) == history


def test_each_release_says_which_of_its_programs_start_with_its_environment(tmp_path):
    """One name can be a compiled program in a release and a Python node in the next one."""
    script = b"#!/usr/bin/python3\nimport demo_pkg, sys\nprint('node', demo_pkg.version, sys.prefix)\n"
    compiled = b"\x7fELF" + bytes(200)
    programs = {"bin/compiled": compiled, "bin/empty": b"", "bin/env": b"#!/usr/bin/env python3\n",
                # The option follows right after the part that is read.
                "bin/long": b"#!/" + b"x" * 117 + b"/python3 -I\n", "bin/node": script, "bin/node.v2": script,
                "bin/options": b"#!/usr/bin/python3 -I\n", "bin/text": b"print(1)\n",
                "bin/wrapper": b"#!/bin/sh\necho native \"$VIRTUAL_ENV\"\n", "share/example.py": script}
    inspect = {key: TARGET[key] for key in ("projectId", "environment", "directory")}
    wheel(tmp_path)
    with session(tmp_path) as call:
        specs, prefixes = {}, {}
        for mode in ("system-site", "ros2"):
            specs[mode] = {**SPEC, "mode": mode, "lock": call(RESOLVE, {**REQUEST, "mode": mode})["lock"]}
            prefixes[mode] = call(INSTALL, {**REQUEST, **specs[mode]})["directory"]
        assert prefixes["ros2"] != prefixes["system-site"]
        # JetAnvil 0.2.58 deployed this. Its node never saw the environment, so the release does not ask for it.
        earlier = publish(call, programs, locked(specs["system-site"]))
        assert "nodes" not in call(VERIFY, selection(earlier, earlier)) and "nodes" not in call("project.inspect", inspect)
        first = publish(call, {**programs, "bin/node": compiled}, locked(specs["ros2"]), [4])
        assert call(VERIFY, selection(first, first))["nodes"] == ["bin/env", "bin/node.v2"]
        second = publish(call, programs, locked(specs["ros2"]), [4])
        nodes = ["bin/env", "bin/node", "bin/node.v2"]
        assert call(VERIFY, selection(second, second))["nodes"] == call("project.inspect", inspect)["nodes"] == nodes
        assert call(VERIFY, selection(second, first))["nodes"] == ["bin/env", "bin/node.v2"]

    def start(call, release, entry, kind="python", mode="ros2", error=None):
        runtime = {"type": kind, "entry": entry, "args": [], "env": {}}
        environment = {"pythonEnvironment": specs[mode]} if kind == "python" else {}
        request = {**inspect, "releaseId": release, "mode": "run", "cols": 80, "rows": 24, "runtime": runtime, **environment}
        begun = call(START, request, error)
        return None if error else read(call, begun)[1].split()

    with session(tmp_path) as call:
        assert start(call, second, "bin/node") == [b"node", b"1.0", prefixes["ros2"].encode()]
    with session(tmp_path) as call:
        # A plain source file is no program of a build, so only Python can be meant.
        assert start(call, second, "share/example.py")[:2] == [b"node", b"1.0"]
    with session(tmp_path) as call:
        assert start(call, second, "bin/wrapper", "binary") == [b"native"]
    with session(tmp_path) as call:
        # Nothing but a Python script gets there, even if a caller is wrong about it.
        for entry in ("bin/compiled", "bin/wrapper", "bin/options", "bin/long", "bin/text", "bin/empty"):
            start(call, second, entry, error=-32016)
        assert call(ROLLBACK, selection(second, first))["nodes"] == ["bin/env", "bin/node.v2"]
        start(call, first, "bin/node", error=-32016)


def test_a_rollback_reads_everything_before_it_switches(tmp_path):
    line = "def release_nodes(source, saved):\n"
    assert BUNDLE["runner"].count(line) == 1
    unreadable = {**BUNDLE, "runner": BUNDLE["runner"].replace(line, line + "    raise OSError\n")}
    with session(tmp_path) as call:
        first = publish(call)
        second = publish(call, {"app.py": b"print(2)\n"})
    with session(tmp_path, unreadable) as call:
        call(ROLLBACK, selection(second, first), -32025)
        assert call(HISTORY, TARGET)["current"] == second
    with session(tmp_path) as call:
        assert call(ROLLBACK, selection(second, first))["current"] == first


def test_history_is_bounded_sorted_and_keeps_an_old_active_release(tmp_path):
    root = tmp_path / TARGET["directory"]
    with session(tmp_path) as call:
        ids = [publish(call, {"v": str(i).encode()}) for i in range(52)]
        call(ROLLBACK, selection(ids[-1], ids[0]))
        (root / "releases" / ("e" * 64)).symlink_to(root / "releases" / ids[0])
        (root / "releases" / "draft").mkdir()
        history = call(HISTORY, TARGET)
        assert len(history["releases"]) == 50 and history["skipped"] == 4
        assert history["current"] == ids[0]
        retained = {item["releaseId"] for item in history["releases"]}
        assert {ids[0], ids[-1]} <= retained <= set(ids)
        stamps = [item["createdAt"] for item in history["releases"]]
        assert stamps == sorted(stamps, reverse=True)


def test_rollback_checks_exclusive_access_exact_pointer_and_complete_source_tree(tmp_path):
    root = tmp_path / TARGET["directory"]
    with session(tmp_path) as call, session(tmp_path) as other:
        first = publish(call)
        second = publish(call, {"v": b"next"})
        request = selection(second, first)
        token = upload(call, plan(DATA), DATA, [0])
        call(HISTORY, TARGET, -32015)
        other(ROLLBACK, request, -32015)
        call(ABORT, token)
        call(ROLLBACK, selection("0" * 64, first), -32015)
        call(ROLLBACK, selection(second, "0" * 64), -32025)
        old = root / "releases" / first / "files"
        app = old / "app.py"
        app.write_bytes(b"fail\n")
        call(ROLLBACK, request, -32025)
        app.write_bytes(DATA["app.py"])
        app.chmod(0o700)
        call(ROLLBACK, request, -32025)
        app.chmod(0o600)
        (old / "extra").symlink_to(app)
        call(ROLLBACK, request, -32025)
        (old / "extra").unlink()
        assert call(VERIFY, request)["current"] == second
        # A corrupt active manifest must not prevent independent recovery.
        (root / "releases" / second / "manifest.json").write_text("{}")
        report = call(HISTORY, TARGET)
        assert report["skipped"] == 1 and report["current"] == second
        assert report["releases"][0]["releaseId"] == first
        assert call(ROLLBACK, request) == {**plan(DATA), "binding": SOURCE, "current": first, "releaseId": first}
        assert (root / "current").resolve() == old
        assert (root / "releases" / second / "files/v").read_bytes() == b"next"
        call(ROLLBACK, selection(first, second), -32025)
        call(ROLLBACK, request, -32015)
        assert not list(root.glob(".pending-*"))


@pytest.mark.parametrize("fault", ["root", "file", "replace"])
def test_rollback_rechecks_pinned_project_and_cleans_failed_pointer_switch(tmp_path, monkeypatch, fault):
    from test_runner import runner

    with session(tmp_path) as call:
        first = publish(call)
        second = publish(call, {"v": b"next"})
    root = tmp_path / TARGET["directory"]
    monkeypatch.setenv("HOME", str(tmp_path))

    def intervene(_saved):
        if fault == "root":
            root.rename(tmp_path / "detached")
        elif fault == "file":
            (root / "releases" / first / "files/app.py").write_bytes(b"fail\n")

    def failed_switch(*args, **kwargs):
        raise OSError("Cannot replace current")

    monkeypatch.setattr(runner, "require_release_environment", intervene)
    monkeypatch.setattr(runner.os, "replace", failed_switch)
    with pytest.raises(OSError if fault == "replace" else runner.ProjectBusy):
        runner.project_versions(ROLLBACK, selection(second, first))
    parent = tmp_path / "detached" if fault == "root" else root
    assert (parent / "current").resolve() == parent / "releases" / second / "files"
    assert not list(parent.glob(".pending-*"))


def test_process_start_enforces_release_binding_for_python_and_shell_but_allows_binary(tmp_path):
    wheel(tmp_path)
    data = {**DATA, "bin/app": b"#!/bin/sh\necho native\n"}
    shell = {**TARGET, "mode": "shell", "rows": 24, "cols": 80}
    python = {**shell, "mode": "run", "runtime": {"type": "python", "entry": "app.py", "args": [], "env": {}}}
    with session(tmp_path) as call:
        spec = {**SPEC, "requirements": ["demo-pkg==1.0"]}
        binding = locked({**spec, "lock": call(RESOLVE, {**REQUEST, **spec})["lock"]})
        exact = binding["pythonEnvironment"]
        ready = call(INSTALL, {**REQUEST, **exact})
        source = publish(call, data)
        for launch in (shell, python):
            call(START, {**launch, "releaseId": source, "pythonEnvironment": exact}, -32016)
        unlocked = publish(call, data, UNLOCKED, [])
        with session(tmp_path) as runner:
            app = runner(START, {**python, "releaseId": unlocked, "pythonEnvironment": exact})
            assert read(runner, app)[0]["exitCode"] == 0
        release = publish(call, data, binding, [])
        for launch in (shell, python):
            call(START, {**launch, "releaseId": release}, -32016)
            call(START, {**launch, "releaseId": release, "pythonEnvironment": spec}, -32016)
        with session(tmp_path) as runner:
            terminal = runner(START, {**shell, "releaseId": release, "pythonEnvironment": exact})
            result, output = read(runner, terminal, send=b"command -v python\nexit\n")
            assert result["exitCode"] == 0 and f"{ready['directory']}/bin/python".encode() in output
        binary = {**python["runtime"], "type": "binary", "entry": "bin/app"}
        app = call(START, {**python, "releaseId": release, "runtime": binary})
        result, output = read(call, app)
        assert result["exitCode"] == 0 and b"native" in output


def test_frozen_lock_preserves_original_source_digest_and_uses_offline_generation(tmp_path):
    wheel(tmp_path)
    with session(tmp_path) as call:
        spec = {**SPEC, "requirements": ["demo-pkg==1.0"]}
        actual = {**spec, "lock": call(RESOLVE, {**REQUEST, **spec})["lock"]}
        original = {**actual, "source": "pypi"}
        binding = {**locked(original), "lockSource": "pypi", "pythonEnvironment": actual}
        for invalid in ({**SOURCE, "lockSource": "pypi"}, {**UNLOCKED, "lockSource": "pypi"},
                        {**locked(actual), "lockSource": "pypi"}, {**locked(actual), "lockSource": "wheelhouse"},
                        {**binding, "lockSource": "other"}):
            call(BEGIN, {**plan(DATA), "binding": invalid}, -32602)
        call(INSTALL, {**REQUEST, **actual})
        release = publish(call, binding=binding)
        source = publish(call, needed=[])
        restored = call(ROLLBACK, selection(source, release))
        assert restored["binding"] == binding
        assert call(INSPECT, {**REQUEST, **original})["status"] == "missing"
        request = {**TARGET, "releaseId": release, "mode": "run", "rows": 24, "cols": 80,
                   "runtime": {"type": "python", "entry": "app.py", "args": [], "env": {}}}
        call(START, {**request, "pythonEnvironment": original}, -32016)
        app = call(START, {**request, "pythonEnvironment": actual})
        assert read(call, app)[0]["exitCode"] == 0


def test_locked_rollback_reuses_existing_environment_and_leaves_running_process_pinned(tmp_path):
    data = {"app.py": b"""import demo_pkg
def show():
    print(open("v").read(), demo_pkg.version)
show()
input()
show()
""", "v": b"old"}
    new_data = {**data, "v": b"new"}
    original = wheel(tmp_path)
    spec = {**SPEC, "requirements": ["demo-pkg>=1.0"]}
    with session(tmp_path) as call:
        old = locked({**spec, "lock": call(RESOLVE, {**REQUEST, **spec})["lock"]})
        old_env = {**REQUEST, **old["pythonEnvironment"]}
        for invalid in ({**old, "lockDigest": "0" * 64}, {**old, "unknown": 1}):
            call(BEGIN, {**plan(data), "binding": invalid}, -32602)
        call(BEGIN, {**plan(data, project=SECOND), "binding": old}, -32602)
        call(COMMIT, upload(call, {**plan(data), "binding": old}, data, [0, 1]), -32022)
        assert not call(HISTORY, TARGET)["releases"] and call(INSPECT, old_env)["status"] == "missing"
        ready = call(INSTALL, old_env)
        first = publish(call, data, old)
        wheel(tmp_path, version="1.1")
        new = locked({**spec, "lock": call(RESOLVE, {**REQUEST, **spec})["lock"]})
        call(INSTALL, {**REQUEST, **new["pythonEnvironment"]})
        second = publish(call, data, new, [])
        third = publish(call, new_data, new, [1])
        assert len({first, second, third}) == 3
        summaries = {item["releaseId"]: item for item in call(HISTORY, TARGET)["releases"]}
        for release, binding in ((first, old), (second, new), (third, new)):
            item = summaries[release]
            assert item["kind"] == "locked" and item["lockDigest"] == binding["lockDigest"]
            assert item["packageCount"] == 1 and item["pythonVersion"] == ready["pythonVersion"]
        original.unlink()
        runtime = {**TARGET, "mode": "run", "rows": 24, "cols": 80,
                   "runtime": {"type": "python", "entry": "app.py", "args": [], "env": {}}}
        call(START, {**runtime, "releaseId": third, "pythonEnvironment": old["pythonEnvironment"]}, -32016)
        with session(tmp_path) as running:
            app = running(START, {**runtime, "releaseId": third, "pythonEnvironment": new["pythonEnvironment"]})
            read(running, app, b"new 1.1")
            request = selection(third, first)
            verified = call(VERIFY, request)
            assert verified.pop("diff") == [{"path": "v", "kind": "modified"}]
            assert verified == {**plan(data), "binding": old, "current": third, "releaseId": first}
            restored = call(ROLLBACK, request)
            assert restored == {**verified, "current": first}
            result, tail = read(running, app, send=b"\n")
            assert result["exitCode"] == 0 and b"new 1.1" in tail
        with session(tmp_path) as running:
            app = running(START, {**runtime, "releaseId": first,
                                  "pythonEnvironment": restored["binding"]["pythonEnvironment"]})
            read(running, app, b"old 1.0")
            assert read(running, app, send=b"\n")[0]["exitCode"] == 0
        call(ROLLBACK, selection(first, third))
        package = next(Path(ready["directory"]).glob("lib/*/site-packages/demo_pkg/__init__.py"))
        package.write_text("version = '0.0'\n")
        call(VERIFY, request, -32022)
        call(ROLLBACK, request, -32022)
        assert call(HISTORY, TARGET)["current"] == third


def test_begin_identifies_release_even_if_sync_fails_after_switch(tmp_path, monkeypatch):
    from test_runner import runner

    wheel(tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(runner, "environment_guard", lambda install: lambda: None)
    with session(tmp_path) as call:
        binding = locked({**SPEC, "lock": call(RESOLVE, REQUEST)["lock"]})
        # A candidate binding may be reviewed before creating its environment.
        initial = {**plan(DATA), "binding": binding}
        assert call(STATUS, initial)["previous"] is None
        call(COMMIT, upload(call, initial, DATA, [0]), -32022)
        assert call(HISTORY, TARGET)["current"] is None
        call(INSTALL, {**REQUEST, **binding["pythonEnvironment"]})
        first = publish(call, binding=binding)

    # The second deployment uses the same lock, with only an empty file added.
    request = {**plan({**DATA, "empty": b""}), "binding": binding}
    transfer = runner.ProjectTransfer(request)
    sync = os.fsync

    def fail_after_switch(fd):
        if fd == transfer.root:
            raise OSError("lost confirmation after pointer switch")
        sync(fd)

    try:
        pending = transfer.plan(True)
        expected = pending["releaseId"]
        assert pending["previous"] == first and expected != first
        monkeypatch.setattr(runner.os, "fsync", fail_after_switch)
        with pytest.raises(OSError, match="lost confirmation"):
            transfer.commit()
    finally:
        transfer.close()
    with session(tmp_path) as call:
        verified = call(VERIFY, selection(expected, expected))
        assert verified == {**request, "current": expected, "releaseId": expected}
        call(VERIFY, selection(first, first), -32015)
        assert call(BEGIN, request) == call(STATUS, request)
