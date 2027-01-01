"""Exercise the fixed SSH bootstrap with an isolated remote home and real NDJSON pipes."""
import json
import os
import stat
import subprocess
import zlib
from base64 import b64encode
from hashlib import sha256
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BOOTSTRAP = (ROOT / "python/runner/bootstrap.py").read_text()
SAMPLE = json.loads((ROOT / "examples/yolov8-tensorrt/orin-sample.json").read_bytes())
BUNDLE = {"runner": (ROOT / "python/runner/runner.py").read_text(), "catalog": [], "sample": SAMPLE}
INIT = ("initialize", {"protocolVersion": 1})
STATUS = "workspace.status"
PREPARE = "workspace.prepare"
DEV = "orin-nano-dev"
RELEASE = "orin-nano-release"
KEY = "0123456789abcdef" * 2
BASE = Path(".jetanvil/workspaces") / KEY


def payload(env=DEV, key=KEY, rev=1):
    config = json.dumps({"version": 1, "project": "YOLOv8 · ONNX", "environment": env,
                         "configuration": {"model": {"path": "models/yolov8.onnx"}, "revision": rev}},
                        ensure_ascii=False, indent=2) + "\n"
    return {"projectKey": key, "environment": env, "sha256": sha256(config.encode()).hexdigest(), "config": config}


def status(params):
    return STATUS, {k: v for k, v in params.items() if k != "config"}


def packed(bundle):
    """The first line of a connection, just as the Controller sends it."""
    return b64encode(zlib.compress(json.dumps(bundle).encode()))


def invoke(home, frames, bundle=BUNDLE):
    assert "'" not in BOOTSTRAP
    line = bundle if isinstance(bundle, bytes) else packed(bundle)
    return subprocess.run(["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP],
                          cwd=home, env={"HOME": str(home), "PATH": ""}, capture_output=True, timeout=15,
                          input=b"\n".join([line, *frames]) + b"\n")


def rpc(home, *operations):
    frames = [json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params}).encode()
              for n, (method, params) in enumerate([INIT, *operations])]
    child = invoke(home, frames)
    assert child.returncode == 0 and not child.stderr
    replies = list(map(json.loads, child.stdout.splitlines()))
    assert [r["id"] for r in replies] == list(range(len(frames)))
    root = os.stat("/")
    identity = Path("/proc/sys/kernel/random/boot_id").read_bytes()
    identity += f":{os.geteuid()}:{root.st_dev}:{root.st_ino}".encode()
    assert replies[0]["result"].pop("workerTarget") == sha256(identity).hexdigest()
    assert replies[0]["result"] == {"protocolVersion": 1, "runnerVersion": "0.2.55",
                                    "capabilities": ["device.discover", "device.inspect", STATUS, PREPARE,
                                                     "artifact.status", "artifact.begin", "artifact.chunk",
                                                     "artifact.commit", "artifact.abort",
                                                     "engine.start", "engine.poll", "engine.cancel",
                                                     "deployment.start", "deployment.poll", "deployment.cancel",
                                                     "deployment.frame", "video.start", "video.frame",
                                                     "video.poll", "video.finish", "video.cancel", "video.next",
                                                     "project.status", "project.begin", "project.chunk",
                                                     "project.commit", "project.abort",
                                                     "process.start", "process.poll", "process.stop",
                                                     "debug.start", "debug.poll", "debug.stop",
                                                     "project.inspect", "device.sample",
                                                     "environment.inspect", "environment.install", "environment.resolve",
                                                     "environment.prepare",
                                                     "project.history", "project.verify", "project.rollback",
                                                     "project.stable", "project.delete", "project.compare",
                                                     "service.status", "service.install", "service.control",
                                                     "service.logs", "files.list", "files.begin", "files.chunk",
                                                     "files.commit", "files.abort", "apt.inspect", "apt.install",
                                                     "workspace.verify", "workspace.rollback",
                                                     "session.status", "session.control",
                                                     "debugpy.inspect", "debugpy.install",
                                                     "project.uninstallPreview", "project.uninstall",
                                                     "device.headless", "web.probe", "device.runtime",
                                                     "process.dashboard", "project.libraries"]}
    assert all(r["jsonrpc"] == "2.0" and ("result" in r) != ("error" in r) for r in replies)
    return replies[1:]


def test_ssh_resources_are_in_memory_and_status_does_not_create_a_workspace(tmp_path):
    for name in ("orin-sample.json", "catalog.json"):
        (tmp_path / name).write_text("invalid cwd resource")
    original = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    discover, real, simulated, absent = rpc(
        tmp_path, ("device.discover", {}), ("device.inspect", {"deviceId": "local"}),
        ("device.inspect", {"deviceId": "orin-sample"}), status(payload()),
    )
    assert [d["id"] for d in discover["result"]["devices"]] == ["local", "orin-sample"]
    assert real["result"]["deviceId"] == "local"
    assert all("catalog" not in warning for warning in real["result"]["warnings"])
    assert simulated["result"] == SAMPLE
    assert absent["result"] == {"path": f"~/{BASE}/{DEV}", "environment": DEV,
                                "state": "missing", "changed": False}
    assert original == {p.name: p.read_bytes() for p in tmp_path.iterdir()}


@pytest.mark.parametrize("bad", [{"sample": {"deviceId": "local"}}, {"path": "/tmp"},
                                  {"catalog": None}, {"runner": "x" * (512 * 1024)},
                                  json.dumps(BUNDLE).encode(), b64encode(b"no zlib stream"), b"not base64!",
                                  packed(BUNDLE)[:4096], b64encode(b"x" * (512 * 1024))])
def test_bootstrap_rejects_invalid_or_oversized_bundles(tmp_path, bad):
    result = invoke(tmp_path, [], bad if isinstance(bad, bytes) else {**BUNDLE, **bad})
    assert result.returncode != 0 and not result.stdout
    assert b"Invalid JetAnvil Runner bundle" in result.stderr
    assert not list(tmp_path.iterdir())


def test_preparation_is_idempotent_and_isolates_environments_and_projects(tmp_path):
    dev, release, other = payload(), payload(RELEASE), payload(key="b" * 32)
    first, ready, missing, second, separate = rpc(
        tmp_path, (PREPARE, dev), status(dev), status(release), (PREPARE, release), (PREPARE, other),
    )
    assert ready["result"] == {**first["result"], "changed": False}
    assert missing["result"]["state"] == "missing"
    for params, result in [(dev, first), (release, second), (other, separate)]:
        relative = BASE.parent / params["projectKey"] / params["environment"]
        path = tmp_path / relative
        assert result["result"] == {"path": f"~/{relative}", "environment": params["environment"],
                                    "state": "ready", "changed": True, "sha256": params["sha256"]}
        assert set(f.name for f in path.iterdir()) == {"manifest.json", "inputs", "build", "deploy", "logs"}
        assert (path / "inputs/environment.json").read_bytes() == params["config"].encode()
        assert json.loads((path / "manifest.json").read_bytes()) == {
            "version": 1, "projectKey": params["projectKey"], "environment": params["environment"],
            "sha256": params["sha256"],
        }
    for path in tmp_path.rglob("*"):
        assert stat.S_IMODE(path.stat().st_mode) == (0o700 if path.is_dir() else 0o600)
    root = tmp_path / BASE / DEV
    sentinel = root / "build/engine"
    sentinel.write_bytes(b"preserved")
    before = {p: p.stat().st_mtime_ns for p in root.rglob("*")}
    repeated, = rpc(tmp_path, (PREPARE, dev))
    assert repeated["result"] == ready["result"]
    assert before == {p: p.stat().st_mtime_ns for p in root.rglob("*")}
    changed = payload(rev=2)
    stale, updated, previous = rpc(tmp_path, status(changed), (PREPARE, changed), status(dev))
    assert stale["result"]["state"] == previous["result"]["state"] == "stale"
    assert stale["result"]["sha256"] == dev["sha256"]
    assert updated["result"]["state"] == "ready" and updated["result"]["changed"]
    assert previous["result"]["sha256"] == changed["sha256"]
    assert (root / "inputs/environment.json").read_bytes() == changed["config"].encode()
    assert (tmp_path / BASE / RELEASE / "inputs/environment.json").read_bytes() == release["config"].encode()
    assert sentinel.read_bytes() == b"preserved"


def test_workspace_rejects_unsafe_paths_bad_params_and_digest_before_writing(tmp_path):
    params = payload()
    changes = [
        {"projectKey": "../path"}, {"projectKey": "A" * 32}, {"projectKey": "a" * 31},
        {"environment": "/tmp"}, {"environment": ".."}, {"environment": "a/b"}, {"environment": "."},
        {"environment": "bad\0"}, {"environment": "a" * 65}, {"environment": RELEASE},
        {"sha256": "0" * 64}, {"sha256": None}, {"config": None}, {"command": "unexpected"},
    ]
    for invalid in ["bad json", "{}", '{"version":1,"version":1}',
                    json.dumps({**json.loads(params["config"]), "version": True})]:
        changes.append({"config": invalid, "sha256": sha256(invalid.encode()).hexdigest()})
    operations = [(PREPARE, {**params, **delta}) for delta in changes]
    replies = rpc(tmp_path, *operations, (STATUS, params), (PREPARE, []), ("workspace.delete", {}))
    assert all(r["error"]["code"] == -32602 for r in replies[:-1])
    assert replies[-1]["error"]["code"] == -32601
    assert not list(tmp_path.iterdir())


def test_ssh_workspace_actions_require_handshake_and_bounded_frames(tmp_path):
    request = {"jsonrpc": "2.0", "id": 1, "method": PREPARE, "params": payload()}
    handshake = {**request, "id": 2, "method": INIT[0], "params": INIT[1]}
    child = invoke(tmp_path, [json.dumps(request).encode(), json.dumps(handshake).encode(),
                              b"x" * (512 * 1024 + 1), json.dumps(request).encode()])
    denied, initialized, oversize, ok = map(json.loads, child.stdout.splitlines())
    assert denied["error"]["code"] == -32001
    assert initialized["result"]["protocolVersion"] == 1
    assert oversize["error"]["code"] == -32600
    assert ok["result"]["changed"]


@pytest.mark.parametrize("part", [".jetanvil", BASE.parent, BASE, BASE / DEV, BASE / DEV / "inputs",
                                  BASE / DEV / "build", BASE / DEV / "manifest.json",
                                  BASE / DEV / "inputs/environment.json"])
def test_refuses_symlinked_directories_and_files(tmp_path, part):
    params = payload()
    rpc(tmp_path, (PREPARE, params))
    link = tmp_path / part
    target = tmp_path / "untouched"
    link.rename(target)
    link.symlink_to(target)
    before = {p: p.stat().st_mtime_ns for p in tmp_path.rglob("*")}
    replies = rpc(tmp_path, status(params), (PREPARE, payload(rev=2)))
    assert all(r["error"]["code"] == -32004 for r in replies)
    assert before == {p: p.stat().st_mtime_ns for p in tmp_path.rglob("*")}


def test_refuses_unowned_workspace_hard_links_and_modified_config(tmp_path):
    params = payload()
    rpc(tmp_path, (PREPARE, params))
    root = tmp_path / BASE / DEV
    config = root / "inputs/environment.json"
    original = config.read_bytes()
    hard = tmp_path / "other"
    os.link(config, hard)
    denied, = rpc(tmp_path, (PREPARE, payload(rev=2)))
    assert denied["error"]["code"] == -32004 and hard.read_bytes() == original
    hard.unlink()
    config.write_bytes(b"user data")
    stale, denied = rpc(tmp_path, status(params), (PREPARE, params))
    assert stale["result"]["state"] == "stale"
    assert denied["error"]["code"] == -32004 and config.read_bytes() == b"user data"
    config.write_bytes(original)
    (root / "manifest.json").unlink()
    denied, = rpc(tmp_path, (PREPARE, payload(rev=2)))
    assert denied["error"]["code"] == -32004 and config.read_bytes() == original


@pytest.mark.parametrize("commit_config", [False, True])
def test_only_an_explicit_prepare_finishes_an_interrupted_update(tmp_path, commit_config):
    first, second = payload(), payload(rev=2)
    rpc(tmp_path, (PREPARE, first))
    root = tmp_path / BASE / DEV
    marker = root / "manifest.json"
    manifest = json.loads(marker.read_bytes())
    marker.write_text(json.dumps({**manifest, "pending": second["sha256"]}))
    config = root / "inputs/environment.json"
    if commit_config:
        config.write_text(second["config"])
    before = config.read_bytes(), marker.read_bytes()
    check, = rpc(tmp_path, status(second))
    assert check["result"]["state"] == "stale" and not check["result"]["changed"]
    assert (config.read_bytes(), marker.read_bytes()) == before
    prepared, current = rpc(tmp_path, (PREPARE, second), status(second))
    assert prepared["result"]["changed"] and current["result"]["state"] == "ready"
    assert config.read_text() == second["config"]
    assert "pending" not in json.loads(marker.read_bytes())
