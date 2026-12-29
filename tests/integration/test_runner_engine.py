"""Drive engine jobs through real Runner pipes on a CPU-only workstation."""

import json
import os
import re
import stat
from hashlib import sha256
from types import SimpleNamespace

import pytest

from test_runner import runner
from test_runner_artifacts import COMMIT, OVERLAY, PACKAGE, plan, session, upload
from test_runner_workspace import BASE, BUNDLE, DEV, KEY, PREPARE, RELEASE

START = "engine.start"
POLL = "engine.poll"
CANCEL = "engine.cancel"
FILES = {"model": b"opaque ONNX fixture", "application": b"do not execute"}
FINGERPRINT = "a" * 64


def config(env, path="models/yolov8.onnx", precision="fp16"):
    effective = {"environment": {"name": env, "target": {"architecture": "arm64", "jetpack": "6.2.1"}},
                 "model": {"format": "onnx", "path": path, "inputShape": [1, 3, 640, 640]},
                 "inference": {"engine": "build" if env == DEV else "existing", "backend": "tensorrt",
                               "precision": precision, "plugins": False}}
    text = json.dumps({"version": 1, "environment": env, "project": "yolov8", "configuration": effective})
    return {"projectKey": KEY, "environment": env, "sha256": sha256(text.encode()).hexdigest(), "config": text}


def prepare(call, operation="build", mode="simulation", origin=None, **options):
    params = config(DEV if operation == "build" else RELEASE, **options)
    call(PREPARE, params)
    data = PACKAGE if operation == "verify" else FILES
    request = plan(params, data)
    if operation != "reuse":
        call(COMMIT, upload(call, request, data, list(data)))
    else:
        request["source"] = {"environment": DEV, "sha256": config(DEV)["sha256"], "engineSha256": origin}
    return {**request, "mode": mode, "operation": operation, "fingerprint": FINGERPRINT}


def finish(call, params, *, failed=False):
    job = call(START, params)
    assert re.fullmatch("[a-f0-9]{32}", job["jobId"])
    logs = []
    for _ in range(100):
        reply = call(POLL, job)
        assert reply["jobId"] == job["jobId"]
        logs.extend(reply["logs"])
        if reply["status"] != "running":
            break
        assert "result" not in reply and "error" not in reply
    assert 1 <= len(logs) <= 512
    for sequence, event in enumerate(logs, 1):
        assert event["sequence"] == sequence
        assert event["stream"] in ("system", "stdout", "stderr")
        assert event["text"].isprintable() and 1 <= len(event["text"]) <= 4096
    if failed:
        assert reply["status"] == "failed" and "result" not in reply and reply["error"].isprintable()
        return reply["error"], logs
    assert reply["status"] == "succeeded", reply
    result = reply["result"]
    assert all(result[k] == params[k] for k in ("operation", "mode", "fingerprint"))
    return result, logs


@pytest.mark.parametrize("bundle", [BUNDLE, OVERLAY], ids=["anonymous", "overlay"])
def test_simulation_cache_revalidation_and_release_copy(tmp_path, bundle):
    dev = tmp_path / BASE / DEV
    release = tmp_path / BASE / RELEASE
    with session(tmp_path, bundle) as call:
        build = prepare(call)
        result, events = finish(call, build)
        assert any(e["stream"] == "stdout" and "Simulation" in e["text"] for e in events)
        assert not result["cached"] and result["path"] == f"build/{result['sha256']}.engine"
        engine = dev / result["path"]
        data = engine.read_bytes()
        assert data.startswith(b"JetAnvil simulation only")
        assert len(data) == result["size"] and sha256(data).hexdigest() == result["sha256"]
        assert stat.S_IMODE(engine.stat().st_mode) == 0o600
        receipt = dev / "build/engine.json"
        assert json.loads(receipt.read_bytes())["request"] == build
        before = receipt.stat().st_mtime_ns, engine.stat().st_mtime_ns
        cached, logs = finish(call, build)
        assert cached == {**result, "cached": True} and not any(e["stream"] == "stdout" for e in logs)
        assert before == (receipt.stat().st_mtime_ns, engine.stat().st_mtime_ns)
        reuse = prepare(call, "reuse", origin=result["sha256"])
        reused, _ = finish(call, reuse)
        destination = release / reused["path"]
        assert destination.read_bytes() == data and not os.path.samefile(destination, engine)
        assert not (release / "inputs/artifacts.json").exists()
        assert finish(call, reuse)[0]["cached"]
        engine.write_bytes(b"X" * len(data))
        finish(call, reuse, failed=True)
        assert destination.read_bytes() == data
        assert finish(call, build)[0] == result and engine.read_bytes() == data
        changed = {**build, "fingerprint": "f" * 64}
        assert not finish(call, changed)[0]["cached"]
        call(START, reuse, -32007)


def test_external_verification_is_digest_only_and_synchronized(tmp_path):
    root = tmp_path / BASE / RELEASE
    with session(tmp_path) as call:
        request = prepare(call, "verify", mode="native")
        result, logs = finish(call, request)
        expected = sha256(PACKAGE["engine"]).hexdigest()
        assert result["path"] == f"inputs/objects/{expected}"
        assert result["sha256"] == expected and not result["cached"]
        assert all(e["stream"] == "system" for e in logs)
        assert not list((root / "build").iterdir())
        assert not (tmp_path / "must-never-be-executed").exists()
        (root / result["path"]).write_bytes(b"tampered")
        finish(call, request, failed=True)


def test_application_only_sync_refreshes_verified_development_receipt_without_rebuilding(tmp_path):
    root = tmp_path / BASE / DEV
    with session(tmp_path) as call:
        build = prepare(call)
        result, _ = finish(call, build)
        engine = root / result["path"]
        before = engine.stat().st_mtime_ns
        changed = {**FILES, "application": b"new application"}
        artifacts = plan(config(DEV), changed)
        call(COMMIT, upload(call, artifacts, changed, ["application"]))
        reuse = prepare(call, "reuse", origin=result["sha256"])
        reuse["files"] = artifacts["files"]
        call(START, reuse, -32007)
        current = {**build, **artifacts}
        cached, logs = finish(call, current)
        assert cached == {**result, "cached": True} and engine.stat().st_mtime_ns == before
        assert not any(entry["stream"] == "stdout" for entry in logs)
        assert json.loads((root / "build/engine.json").read_bytes())["request"] == current
        assert finish(call, reuse)[0]["sha256"] == result["sha256"]


def test_engine_jobs_refuse_untrusted_fields_unknown_ids_stale_inputs_and_unsafe_receipt(tmp_path):
    root = tmp_path / BASE / DEV
    with session(tmp_path) as call:
        request = prepare(call)
        for changes in ({"command": "id"}, {"env": {}}, {"path": "/tmp"}, {"source": {}},
                        {"operation": "run"}, {"mode": "auto"}, {"operation": "verify"},
                        {"fingerprint": "short"}, {"files": []}, {"environment": ".."}):
            call(START, {**request, **changes}, -32602)
        call(START, {**request, "sha256": "0" * 64}, -32007)
        call(POLL, {"jobId": "a" * 32, "delay": 30}, -32602)
        call(CANCEL, {"jobId": "a" * 32}, -32007)
        external = tmp_path / "foreign"
        external.write_bytes(b"never replace")
        receipt = root / "build/engine.json"
        receipt.symlink_to(external)
        call(START, request, -32007)
        assert external.read_bytes() == b"never replace"
        receipt.unlink()
        model = root / "inputs/objects" / request["files"][0]["sha256"]
        model.write_bytes(b"corrupt")
        finish(call, request, failed=True)
        call(PREPARE, config(DEV, precision="fp32"))
        call(START, {**request, "sha256": config(DEV, precision="fp32")["sha256"]}, -32007)
        assert not list((root / "build").iterdir())


def test_reuse_rejects_cross_mode_invalid_source_and_incompatible_target(tmp_path):
    with session(tmp_path) as call:
        build = prepare(call)
        result, _ = finish(call, build)
        request = prepare(call, "reuse", origin=result["sha256"])
        for changes in ({"engineSha256": "1" * 64}, {"sha256": "c" * 64}):
            call(START, {**request, "source": {**request["source"], **changes}}, -32007)
        with session(tmp_path, fake_native(tmp_path, "success")) as native:
            native(START, {**request, "mode": "native"}, -32007)
        changed = prepare(call, "reuse", origin=result["sha256"], path="models/other.onnx")
        call(START, changed, -32007)
        assert not list((tmp_path / BASE / RELEASE / "build").iterdir())


def fake_native(home, behavior, *, explicit=False):
    """Substitute a fixed test binary and platform probe in this child only."""
    executable = home / "test-trtexec"
    executable.write_text(f"""#!/usr/bin/python3 -I
import os, sys, time
from pathlib import Path
assert len(sys.argv) == {4 if explicit else 5}
assert sys.argv[1].startswith("--onnx=/proc/self/fd/")
assert sys.argv[2:-2] == {[] if explicit else ['--fp16']} and sys.argv[-1] == "--skipInference"
assert sys.argv[-2].startswith("--saveEngine=/proc/self/fd/")
assert Path(sys.argv[1].split("=", 1)[1]).read_bytes() == {FILES['model']!r}
assert sys.stdin.read() == "" and "HOME" not in os.environ
Path({str(home / 'pid')!r}).write_text(str(os.getpid()))
behavior = {behavior!r}
print("progress", flush=True)
print("warning" + chr(27) + chr(127) + chr(1) + " sanitized", file=sys.stderr)
if behavior == "wait":
    time.sleep(30)
if behavior == "exit":
    raise SystemExit(42)
if behavior == "verbose":
    os.write(1, b"split " + bytes([0xe2, 0x82]))
    time.sleep(0.08)
    os.write(1, bytes([0xac, 10]))
    for line in range(3000):
        print("step", line)
if behavior != "empty":
    Path(sys.argv[-2].split("=", 1)[1]).write_bytes(b"fixture engine")
""")
    executable.chmod(0o700)
    tool = {"path": str(executable), "version": "11.4.1.31-1+cuda13.4" if explicit else "10.3.0.30-1+cuda12.5",
            "precisionMode": "explicit-fp16" if explicit else "fp16-flag"}
    overrides = f"engine_tool = lambda mode: ('e' * 64, {tool!r})\n"
    if explicit:
        # Substitute only the SDK. The production graph checks run in a real
        # isolated child with the same pinned descriptor as the test builder.
        sdk = f"""
from types import SimpleNamespace as Obj
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert open(sys.argv[1], 'rb').read() == {FILES['model']!r}
assert sys.argv[2] == "11.4.1.31"
case = {behavior!r}
class Logger:
    ERROR = 3
    def __init__(self, level): pass
half = Obj(dtype="half")
full = Obj(dtype="float")
conv = Obj(type="conv", get_input=lambda i: full if case == 'fp32' else half,
           get_output=lambda i: full if case == 'mixed' else half)
net = Obj(num_inputs=1, num_outputs=1, num_layers=2,
          get_input=lambda i: half if case == 'io' else full, get_output=lambda i: full,
          get_layer=lambda i: conv if i and case != 'casts' else Obj(type="cast"))
trt = Obj(__version__="11.4.1.30" if case == 'mismatch' else "11.4.1.31",
          Logger=Logger, Builder=lambda _: Obj(create_network=lambda _: net),
          OnnxParser=lambda n,l: Obj(parse_from_file=lambda path: path==sys.argv[1] and case != 'parse'),
          DataType=Obj(FLOAT="float", HALF="half"),
          LayerType=Obj(CONVOLUTION="conv", MATRIX_MULTIPLY="matmul"))
"""
        overrides += f"EXPLICIT_FP16_PROBE = EXPLICIT_FP16_PROBE.replace('import tensorrt as trt', {sdk!r})\n"
    marker = 'if __name__ == "__main__":'
    return {**BUNDLE, "runner": BUNDLE["runner"].replace(marker, overrides + marker)}


@pytest.mark.parametrize("major", ["10", "11"])
def test_selects_package_owned_tool_and_matching_parser(monkeypatch, major):
    version = "11.4.1.31-1+cuda13.4" if major == "11" else "10.3.0.30-1+cuda12.5"
    path = "/usr/bin/trtexec" if major == "11" else "/usr/src/tensorrt/bin/trtexec"
    names = ["libnvinfer-bin", "libnvinfer" + major, "libnvonnxparsers" + major]
    if major == "11":
        names.append("python3-libnvinfer")
    installed = [{"packageName": name, "packageVersion": version, "architecture": "arm64"} for name in names]
    tool = SimpleNamespace(st_uid=0, st_mode=stat.S_IFREG | 0o755)
    files = [path]
    monkeypatch.setattr(runner, "query", lambda args: "\n".join(files))
    monkeypatch.setattr(runner, "digest", lambda _: FINGERPRINT)
    monkeypatch.setattr(runner, "os", SimpleNamespace(stat=lambda *args, **kwargs: tool,
                                                     access=lambda *_: True, X_OK=os.X_OK))
    assert runner.tensorrt_tool(installed) == {
        "path": path, "version": version, "sha256": FINGERPRINT,
        "precisionMode": "explicit-fp16" if major == "11" else "fp16-flag",
    }
    for index in range(len(names)):
        assert runner.tensorrt_tool(installed[:index] + installed[index+1:]) is None
    for change in ({"packageVersion": "9.9"}, {"architecture": "amd64"}):
        assert runner.tensorrt_tool(installed[:-1] + [{**installed[-1], **change}]) is None
    tool.st_uid = 1000
    assert runner.tensorrt_tool(installed) is None
    tool.st_uid, tool.st_mode = 0, stat.S_IFREG | 0o775
    assert runner.tensorrt_tool(installed) is None
    tool.st_mode = stat.S_IFLNK | 0o755
    assert runner.tensorrt_tool(installed) is None
    tool.st_mode = stat.S_IFREG | 0o755
    files.clear()
    assert runner.tensorrt_tool(installed) is None


@pytest.mark.parametrize("behavior", ["success", "fp32", "mixed", "io", "casts", "parse", "mismatch"])
def test_trt11_requires_typed_compute_before_invoking_builder(tmp_path, behavior):
    with session(tmp_path, fake_native(tmp_path, behavior, explicit=True)) as call:
        request = prepare(call, mode="native")
        result, logs = finish(call, request, failed=behavior != "success")
        if behavior != "success":
            assert "explicit FP16 ONNX" in result
            assert not (tmp_path / "pid").exists()
            assert not list((tmp_path / BASE / DEV / "build").iterdir())
            return
        assert any("Verified 1 FP16" in event["text"] for event in logs)
        assert finish(call, request)[0]["cached"]
        reuse = prepare(call, "reuse", mode="native", origin=result["sha256"])
        assert finish(call, reuse)[0]["sha256"] == result["sha256"]


@pytest.mark.parametrize("behavior", ["success", "exit", "empty", "timeout"])
def test_fixed_native_process_argv_streams_and_failures(tmp_path, behavior):
    bundle = fake_native(tmp_path, "wait" if behavior == "timeout" else behavior)
    if behavior == "timeout":
        bundle["runner"] = bundle["runner"].replace("else 1800)", "else 0.4)")
    with session(tmp_path, bundle) as call:
        request = prepare(call, mode="native")
        result, logs = finish(call, request, failed=behavior != "success")
        assert {event["stream"] for event in logs} == {"stdout", "stderr", "system"}
        root = tmp_path / BASE / DEV
        if behavior == "success":
            assert (root / result["path"]).read_bytes() == b"fixture engine"
            assert result["sha256"] == sha256(b"fixture engine").hexdigest()
        else:
            assert not list((root / "build").iterdir())
            if behavior == "timeout":
                assert "timed out" in result
            if behavior == "exit":
                assert "status 42" in result


def test_split_utf8_line_and_log_limit_are_reported(tmp_path):
    with session(tmp_path, fake_native(tmp_path, "verbose")) as call:
        _, logs = finish(call, prepare(call, mode="native"))
        assert any(e["text"] == "split €" for e in logs)
        assert any(e["stream"] == "system" and "truncated" in e["text"] for e in logs)


def test_mutation_during_build_cannot_publish_an_engine(tmp_path):
    with session(tmp_path) as call:
        request = prepare(call)
        job = call(START, request)
        root = tmp_path / BASE / DEV
        for _ in range(50):
            if any(e["stream"] == "stdout" for e in call(POLL, job)["logs"]):
                break
        (root / "inputs/objects" / request["files"][0]["sha256"]).write_bytes(b"changed")
        for _ in range(50):
            reply = call(POLL, job)
            if reply["status"] != "running":
                break
        assert reply["status"] == "failed"
        assert not list((root / "build").iterdir())


@pytest.mark.parametrize("action", ["cancel", "eof"])
def test_cancel_and_disconnect_reap_active_native_child(tmp_path, action):
    with session(tmp_path, fake_native(tmp_path, "wait")) as call:
        request = prepare(call, mode="native")
        job = call(START, request)
        for _ in range(50):
            if any(e["stream"] == "stdout" for e in call(POLL, job)["logs"]):
                break
        pid = int((tmp_path / "pid").read_text())
        if action == "cancel":
            assert call(CANCEL, job) == {"canceled": True}
            call(POLL, job, -32007)
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)
    assert not list((tmp_path / BASE / DEV / "build").iterdir())
