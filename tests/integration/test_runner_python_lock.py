"""Resolve, verify and switch immutable Python generations using real pip and a local wheelhouse."""

import hashlib
import json
import os

from fixture_wheel import wheel
from test_runner_artifacts import session
from test_runner_environment import INSPECT, INSTALL, REQUEST, RESOLVE, SPEC
from test_runner_process import START, launch, read


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_resolution_updates_and_rollback_while_process_runs(tmp_path):
    script = b"""import demo_pkg, helper_pkg
print(demo_pkg.version, helper_pkg.version)
input()
print(demo_pkg.version, helper_pkg.version)
"""
    process = launch(tmp_path, {"src/app.py": script})
    direct = wheel(tmp_path, requires="helper-pkg>=1")
    helper = wheel(tmp_path, "helper_pkg")
    with session(tmp_path) as call:
        resolution = call(RESOLVE, REQUEST)
        assert resolution == call(RESOLVE, REQUEST)
        lock = resolution["lock"]
        assert set(resolution) == {"projectId", "environment", "lock"}
        assert resolution["projectId"] == REQUEST["projectId"] and resolution["environment"] == REQUEST["environment"]
        assert lock["platform"] == "linux-" + os.uname().machine
        assert lock["packages"] == [
            {"name": "demo-pkg", "version": "1.0", "sha256": digest(direct)},
            {"name": "helper-pkg", "version": "1.0", "sha256": digest(helper)},
        ]
        assert not (tmp_path / ".jetanvil/environments").exists()
        assert not list(tmp_path.glob(".jetanvil-resolve-*"))
        old = {**REQUEST, "lock": lock}
        identity = {**old, "version": 1, "pythonVersion": lock["pythonVersion"]}
        expected = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        assert call(INSPECT, old)["fingerprint"] == expected != call(INSPECT, REQUEST)["fingerprint"]
        wheel(tmp_path, version="1.1", requires="helper-pkg>=1")
        wheel(tmp_path, "helper_pkg", version="2.0")
        # Reinstalling a lock after newer compatible wheels appear must still use the original versions.
        ready = call(INSTALL, old)
        assert [r["version"] for r in ready["packages"]] == ["1.0", "1.0"]
        with session(tmp_path) as app:
            active = app(START, {**process, "pythonEnvironment": {**SPEC, "lock": lock}})
            read(app, active, b"1.0 1.0")
            candidate = call(RESOLVE, REQUEST)["lock"]
            new = call(INSTALL, {**REQUEST, "lock": candidate})
            assert new["directory"] != ready["directory"] and new["fingerprint"] != ready["fingerprint"]
            assert [r["version"] for r in new["packages"]] == ["1.1", "2.0"]
            assert call(INSPECT, old) == ready
            result, output = read(app, active, send=b"\n")
            assert result["exitCode"] == 0 and b"1.0 1.0" in output
        # Rollback to the intact generation is independent of package availability.
        direct.unlink()
        helper.unlink()
        assert call(INSTALL, old) == {**ready, "reused": True}
        assert call(INSPECT, {**REQUEST, "lock": candidate}) == new
    for chosen, expected in ((candidate, b"1.1 2.0"), (lock, b"1.0 1.0")):
        with session(tmp_path) as app:
            active = app(START, {**process, "pythonEnvironment": {**SPEC, "lock": chosen}})
            read(app, active, expected)
            assert read(app, active, send=b"\n")[0]["exitCode"] == 0


def test_lock_mismatch_fails_closed(tmp_path):
    wheel(tmp_path, requires="helper-pkg>=1")
    helper = wheel(tmp_path, "helper_pkg")
    with session(tmp_path) as call:
        lock = call(RESOLVE, REQUEST)["lock"]
        direct, indirect = lock["packages"]
        extra = wheel(tmp_path, name="extra")
        for packages in [
            [direct],  # The transitive package is absent from the lock but available in the source.
            [direct, {"name": "extra", "version": "1.0", "sha256": digest(extra)}, indirect],
            [direct, {**indirect, "sha256": "a" * 64}],
            [{**direct, "sha256": "0" * 64}, indirect],
        ]:
            request = {**REQUEST, "lock": {**lock, "packages": packages}}
            call(INSTALL, request, -32021)
            assert call(INSPECT, request)["status"] == "missing"
        outside = {**REQUEST, "lock": lock, "requirements": ["demo-pkg>=1.1"]}
        call(INSTALL, outside, -32021)
        assert call(INSPECT, outside)["status"] == "missing"
        helper.write_bytes(helper.read_bytes() + b"changed")
        call(INSTALL, {**REQUEST, "lock": lock}, -32021)
        assert not list((tmp_path / ".jetanvil/environments").glob("*/*/*"))


def test_lock_validation_applies_to_inspection_install_and_launch(tmp_path):
    process = launch(tmp_path)
    wheel(tmp_path, requires="helper-pkg>=1")
    wheel(tmp_path, "helper_pkg")
    with session(tmp_path) as call:
        lock = call(RESOLVE, REQUEST)["lock"]
        root, leaf = lock["packages"]
        call(RESOLVE, {**REQUEST, "lock": lock}, -32602)
        for invalid in [
            {}, None, {**lock, "path": "/tmp/other"},
            {**lock, "platform": "invalid"}, {**lock, "pythonVersion": "3.10"},
            *({**lock, "packages": entries} for entries in (
                [], [leaf], [leaf, root], [root, root], [root] * 513, [{**root, "url": "file:///tmp"}],
                [{**root, "name": "-r"}], [{**root, "version": "1.0\n-r file"}], [{**root, "sha256": 123}],
            )),
        ]:
            call(INSPECT, {**REQUEST, "lock": invalid}, -32602)
            call(INSTALL, {**REQUEST, "lock": invalid}, -32602)
        call(START, {**process, "pythonEnvironment": {**SPEC, "lock": {}}}, -32018)
        for other in ({**lock, "platform": "linux-other"}, {**lock, "pythonVersion": "3.8.1"}):
            call(INSTALL, {**REQUEST, "lock": other}, -32024)
            call(INSPECT, {**REQUEST, "lock": other}, -32024)
            call(START, {**process, "pythonEnvironment": {**SPEC, "lock": other}}, -32024)
        assert not (tmp_path / ".jetanvil/environments").exists()


def test_resolution_failure_removes_temporary_files(tmp_path):
    with session(tmp_path) as call:
        call(RESOLVE, REQUEST, -32021)
        path = wheel(tmp_path, requires="missing")
        call(RESOLVE, REQUEST, -32021)
        assert not list(tmp_path.glob(".jetanvil-resolve-*"))
        assert list(path.parent.iterdir()) == [path]
