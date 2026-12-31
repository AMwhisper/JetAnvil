"""Exercise incremental artifact transfers over the actual SSH Runner's NDJSON pipes."""

import base64
import json
import os
import re
import select
import stat
import subprocess
from contextlib import contextmanager
from hashlib import sha256

import pytest

from test_runner_workspace import BASE, BOOTSTRAP, BUNDLE, DEV, INIT, KEY, PREPARE, RELEASE, packed, rpc

STATUS = "artifact.status"
BEGIN = "artifact.begin"
CHUNK = "artifact.chunk"
COMMIT = "artifact.commit"
ABORT = "artifact.abort"
LIMIT = 256 * 1024
APP = b"#!/bin/sh\ntouch must-never-be-executed\n"
DEVELOP = {"model": bytes(range(256)) * 1024 + b"ONNX", "application": APP}
PACKAGE = {"application": APP, "engine": b"TensorRT FP16"}


@contextmanager
def session(home, bundle=BUNDLE, wrap=()):
    """Keep one runner process alive so the session token comes from the runner."""
    with subprocess.Popen([*wrap, "/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP],
                          cwd=home, env={"HOME": str(home), "PATH": ""}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        process.stdin.write(packed(bundle) + b"\n")
        rid = 0

        def call(method, params, error=None):
            nonlocal rid
            rid += 1
            request = {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}
            process.stdin.write(json.dumps(request).encode() + b"\n")
            process.stdin.flush()
            # Creating a virtual environment takes a Jetson more than five seconds.
            assert select.select([process.stdout], [], [], 30)[0]
            response = json.loads(process.stdout.readline())
            assert response["id"] == rid and response["jsonrpc"] == "2.0"
            if error is not None:
                assert response["error"]["code"] == error
            else:
                assert "result" in response, response
                return response["result"]

        call.pid = process.pid
        try:
            call(*INIT)
            yield call
        finally:
            process.stdin.close()
            assert process.wait(timeout=5) == 0 and not process.stderr.read()


def workspace(env=DEV, revision=1):
    engine = "build" if env == DEV else "existing"
    config = json.dumps({"version": 1, "project": "yolov8-onnx", "environment": env,
                         "configuration": {"inference": {"engine": engine}, "revision": revision}})
    return {"projectKey": KEY, "environment": env, "sha256": sha256(config.encode()).hexdigest(),
            "config": config}


def plan(params, data=DEVELOP):
    files = [{"role": role, "size": len(content), "sha256": sha256(content).hexdigest()}
             for role, content in data.items()]
    return {**{k: v for k, v in params.items() if k != "config"}, "files": files}


def chunk(token, role, data, offset=0):
    return {"token": token, "role": role, "offset": offset, "data": base64.b64encode(data).decode()}


def upload(call, request, data, needed):
    reply = call(BEGIN, request)
    token = reply.pop("token")
    assert re.fullmatch("[0-9a-f]{32}", token)
    assert reply == {"files": request["files"], "current": False, "needed": needed}
    for role in needed:
        for offset in range(0, len(data[role]), LIMIT):
            part = data[role][offset:offset + LIMIT]
            assert call(CHUNK, chunk(token, role, part, offset)) == {"role": role, "offset": offset + len(part)}
    return {"token": token}


def staged_names(folder):
    """An upload has no name before it is complete. Filesystems such as overlayfs cannot do that, so there the
    Runner uses a private name, and only that one may exist."""
    names = [p.name for p in folder.iterdir()]
    try:
        os.close(os.open(folder, os.O_TMPFILE | os.O_RDWR, 0o600))
    except OSError:
        names = [name for name in names if not name.startswith(".pending-")]
    return names


@pytest.mark.parametrize("env,data", [(DEV, DEVELOP), (RELEASE, PACKAGE)])
def test_incremental_sync_and_configuration_only_republication(tmp_path, env, data):
    params = workspace(env)
    request = plan(params, data)
    inputs = tmp_path / BASE / env / "inputs"
    manifest = inputs / "artifacts.json"
    objects = inputs / "objects"
    with session(tmp_path) as call:
        call(STATUS, request, -32005)
        assert not list(tmp_path.iterdir())
        call(PREPARE, params)
        assert call(STATUS, request) == {"files": request["files"], "current": False, "needed": list(data)}
        assert not objects.exists()
        token = upload(call, request, data, list(data))
        assert not manifest.exists() and not staged_names(objects)
        current = {"files": request["files"], "current": True, "needed": []}
        assert call(COMMIT, token) == current
        assert json.loads(manifest.read_bytes()) == {"version": 1, **request}
        for item in request["files"]:
            assert (objects / item["sha256"]).read_bytes() == data[item["role"]]
        before = {p: p.stat().st_mtime_ns for p in inputs.rglob("*")}
        assert call(BEGIN, request) == call(STATUS, request) == current
        assert before == {p: p.stat().st_mtime_ns for p in inputs.rglob("*")}
        assert all(stat.S_IMODE(p.stat().st_mode) == (0o700 if p.is_dir() else 0o600) for p in before)
        changed = workspace(env, 2)
        call(PREPARE, changed)
        call(BEGIN, request, -32005)
        new = plan(changed, data)
        assert call(COMMIT, upload(call, new, data, [])) == current
        different = {**data, "application": APP + b"v2"}
        updated = plan(changed, different)
        pending = upload(call, updated, different, ["application"])
        assert json.loads(manifest.read_bytes()) == {"version": 1, **new}
        call(COMMIT, pending)
        assert json.loads(manifest.read_bytes()) == {"version": 1, **updated}
        assert len(list(objects.iterdir())) == 3
        assert not (tmp_path / "must-never-be-executed").exists()


def test_cancellation_eof_wrong_hash_and_retry_are_atomic(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    inputs = tmp_path / BASE / RELEASE / "inputs"
    manifest = inputs / "artifacts.json"
    with session(tmp_path) as call:
        call(PREPARE, params)
        token = upload(call, request, PACKAGE, list(PACKAGE))
        assert call(ABORT, token) == {"aborted": True}
        call(COMMIT, token, -32005)
        pending = call(BEGIN, request)
        call(CHUNK, chunk(pending["token"], "application", APP[:3]))
    assert not manifest.exists() and not list((inputs / "objects").iterdir())
    with session(tmp_path) as call:
        call(COMMIT, {"token": pending["token"]}, -32005)
        call(COMMIT, upload(call, request, PACKAGE, list(PACKAGE)))
        previous = {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()}
        altered = {"application": b"abc", "engine": b"123"}
        updated = plan(params, altered)
        bad = upload(call, updated, {**altered, "engine": b"321"}, list(altered))
        call(COMMIT, bad, -32005)
        assert previous == {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()}
        assert call(COMMIT, upload(call, updated, altered, list(altered)))["current"]


def test_repair_corrupt_object_recheck_cached_content_and_config_on_commit(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    inputs = tmp_path / BASE / RELEASE / "inputs"
    app, engine = [inputs / "objects" / f["sha256"] for f in request["files"]]
    with session(tmp_path) as call:
        call(PREPARE, params)
        call(COMMIT, upload(call, request, PACKAGE, list(PACKAGE)))
        app.write_bytes(b"x" * len(APP))
        assert call(STATUS, request)["needed"] == ["application"]
        pending = upload(call, request, PACKAGE, ["application"])
        engine.write_bytes(b"x")
        call(COMMIT, pending, -32005)
        assert app.read_bytes() != APP
        call(COMMIT, upload(call, request, PACKAGE, list(PACKAGE)))
        assert app.read_bytes() == APP and engine.read_bytes() == PACKAGE["engine"]
        app.unlink()
        pending = upload(call, request, PACKAGE, ["application"])
        rpc(tmp_path, (PREPARE, workspace(RELEASE, 2)))
        call(COMMIT, pending, -32005)
        assert not app.exists()


def test_shared_digest_for_multiple_roles_needs_both_and_stores_one(tmp_path):
    params = workspace()
    same = {"model": b"x", "application": b"x"}
    request = plan(params, same)
    with session(tmp_path) as call:
        call(PREPARE, params)
        call(COMMIT, upload(call, request, same, list(same)))
        assert call(STATUS, request)["current"]
        assert len(list((tmp_path / BASE / DEV / "inputs/objects").iterdir())) == 1


def test_rejects_invalid_roles_aliases_sizes_paths_and_chunks(tmp_path):
    params = workspace()
    request = plan(params)
    model, app = request["files"]
    with session(tmp_path) as call:
        call(PREPARE, params)
        call(BEGIN, plan(params, PACKAGE), -32005)
        for files in ([], [model], [app, model], [app, app], [model, app, app], None):
            call(BEGIN, {**request, "files": files}, -32602)
        for delta in ({"size": 0}, {"size": True}, {"size": 8 * 1024**3 + 1}, {"sha256": "../bad"},
                      {"path": "/tmp"}, {"role": ["model"]}, {"sha256": app["sha256"]}):
            call(BEGIN, {**request, "files": [{**model, **delta}, app]}, -32602)
        call(BEGIN, {**request, "environment": ".."}, -32602)
        call(BEGIN, {**request, "path": "/tmp"}, -32602)
        allowed = {**request, "files": [{**model, "size": 8 * 1024**3}, app]}
        assert call(STATUS, allowed)["needed"] == list(DEVELOP)
        assert not (tmp_path / BASE / DEV / "inputs/objects").exists()
        for delta, code in [({"offset": 1}, -32005), ({"offset": False}, -32602),
                            ({"role": "application"}, -32005), ({"token": "0" * 32}, -32005),
                            ({"data": "YQ==\n"}, -32602), ({"data": ""}, -32602),
                            ({"data": "YR=="}, -32602), ({"data": "#"}, -32602),
                            ({"data": base64.b64encode(b"x" * (LIMIT + 1)).decode()}, -32602)]:
            token = call(BEGIN, request)["token"]
            call(CHUNK, {**chunk(token, "model", b"x"), **delta}, code)
            call(ABORT, {"token": token}, -32005)
        token = call(BEGIN, request)["token"]
        call(COMMIT, {"token": token}, -32005)
        assert not list((tmp_path / BASE / DEV / "inputs/objects").iterdir())


@pytest.mark.parametrize("kind", ["directory", "manifest", "symlink", "hardlink", "foreign", "permissions"])
def test_refuses_unsafe_artifact_storage_and_does_not_touch_foreign_content(tmp_path, kind):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    inputs = tmp_path / BASE / RELEASE / "inputs"
    objects = inputs / "objects"
    with session(tmp_path) as call:
        call(PREPARE, params)
        target = tmp_path / "untouched"
        if kind == "directory":
            target.mkdir(0o700)
            objects.symlink_to(target)
        else:
            objects.mkdir(0o700)
            target.write_bytes(APP)
            target.chmod(0o600)
            path = objects / request["files"][0]["sha256"]
            if kind == "manifest":
                (inputs / "artifacts.json").symlink_to(target)
            elif kind == "symlink":
                path.symlink_to(target)
            elif kind == "hardlink":
                os.link(target, path)
            else:
                path.write_bytes(b"unowned")
                path.chmod(0o600 if kind == "foreign" else 0o644)
        before = {p: p.stat().st_mtime_ns for p in tmp_path.rglob("*")}
        call(STATUS, request, -32005)
        call(BEGIN, request, -32005)
        assert before == {p: p.stat().st_mtime_ns for p in tmp_path.rglob("*")}


def test_concurrent_publication_rejects_outdated_transaction(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    newer = {**PACKAGE, "application": b"version two"}
    updated = plan(params, newer)
    with session(tmp_path) as first, session(tmp_path) as second:
        first(PREPARE, params)
        pending = upload(first, request, PACKAGE, list(PACKAGE))
        second(COMMIT, upload(second, updated, newer, list(newer)))
        first(COMMIT, pending, -32005)
        assert first(STATUS, updated)["current"]
        assert second(STATUS, request)["needed"] == ["application"]


# Some Jetson images use overlayfs. Emulate EOPNOTSUPP only for O_TMPFILE.
OVERLAY = {**BUNDLE, "runner": """
import os, errno
original_open = os.open
def overlay_open(path, flags, *args, **kwargs):
    if flags & os.O_TMPFILE == os.O_TMPFILE:
        raise OSError(errno.EOPNOTSUPP, 'overlay')
    return original_open(path, flags, *args, **kwargs)
os.open = overlay_open
""" + BUNDLE["runner"]}


def test_overlay_publication_and_cleanup(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    folder = tmp_path / BASE / RELEASE / "inputs/objects"
    with session(tmp_path, OVERLAY) as call:
        call(PREPARE, params)
        pending = upload(call, request, PACKAGE, list(PACKAGE))
        files = list(folder.iterdir())
        assert len(files) == 2 and all(p.name.startswith(".pending-") for p in files)
        assert all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in files)
        call(ABORT, pending)
        assert not list(folder.iterdir())
        bad = upload(call, request, {**PACKAGE, "application": b"X" * len(APP)}, list(PACKAGE))
        call(COMMIT, bad, -32005)
        assert not list(folder.iterdir())
        upload(call, request, PACKAGE, list(PACKAGE))
    assert not list(folder.iterdir())
    with session(tmp_path, OVERLAY) as call:
        assert call(COMMIT, upload(call, request, PACKAGE, list(PACKAGE)))["current"]
        assert {p.name for p in folder.iterdir()} == {f["sha256"] for f in request["files"]}
        assert all(p.stat().st_nlink == 1 for p in folder.iterdir())


def test_overlay_rejects_linked_stage(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    folder = tmp_path / BASE / RELEASE / "inputs/objects"
    with session(tmp_path, OVERLAY) as call:
        call(PREPARE, params)
        pending = upload(call, request, PACKAGE, list(PACKAGE))
        for p in folder.iterdir():
            os.link(p, tmp_path / p.name)
        call(COMMIT, pending, -32005)
        assert not list(folder.iterdir())
        assert not (folder.parent / "artifacts.json").exists()


def test_overlay_stage_replacement_preserves_foreign_file_and_fails_closed(tmp_path):
    params = workspace(RELEASE)
    request = plan(params, PACKAGE)
    folder = tmp_path / BASE / RELEASE / "inputs/objects"
    with session(tmp_path, OVERLAY) as call:
        call(PREPARE, params)
        pending = upload(call, request, PACKAGE, list(PACKAGE))
        paths = set(folder.iterdir())
        for path in paths:
            path.rename(tmp_path / path.name)
            path.write_bytes(b"foreign file")
        call(COMMIT, pending, -32005)
        assert set(folder.iterdir()) == paths
        assert all(p.read_bytes() == b"foreign file" for p in paths)
        assert not (folder.parent / "artifacts.json").exists()
