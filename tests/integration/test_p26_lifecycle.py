"""Check the offline task preview against the frozen P2.5 resolver demo."""

import json
import re
import shutil
import subprocess
from hashlib import sha256
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "examples/yolov8-tensorrt"
DEV = "orin-nano-dev"
RELEASE = "orin-nano-release"


@pytest.fixture(scope="module")
def node():
    executable = shutil.which("node")
    if not executable or int(subprocess.check_output(
            [executable, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The lifecycle preview requires Node.js 24+")
    return executable


def preview(node, *args, status=0):
    run = subprocess.run([node, EXAMPLE / "lifecycle.ts", "--json", *args],
                         cwd=ROOT, capture_output=True, timeout=30)
    assert run.returncode == status, run.stderr.decode()
    if status == 2:
        assert not run.stdout and run.stderr and b"\n    at " not in run.stderr
        return run.stderr.decode()
    body = json.loads(run.stdout)
    assert body["preview"] is True
    return body["plans"]


def steps(plan):
    by_id = {step["id"]: step for step in plan["steps"]}
    assert len(by_id) == len(plan["steps"])
    assert all(step["reason"].strip() for step in plan["steps"])
    return by_id


@pytest.mark.parametrize("flags", [(), ("--plugins",)], ids=["default", "plugins"])
def test_lifecycle_uses_the_full_p25_resolution(node, flags):
    # P2.5 independently pins the resolver output to the P2.4 demo byte digests.
    baseline = json.loads(subprocess.check_output(
        [node, EXAMPLE / "resolve.ts", "--json", *flags], cwd=ROOT, timeout=30))["plans"]
    for scenario, suffix in (("first", ""), ("after-release", "AfterRelease")):
        plans = preview(node, "--all", "--scenario", scenario, *flags)
        assert set(plans) == {DEV, RELEASE}
        for name, case in ((DEV, "dev"), (RELEASE, "release")):
            plan = plans[name]
            assert plan["ok"] and not plan["diagnostics"]
            assert plan["requested"] == ["deploy"]
            assert plan["resolution"] == baseline[case + suffix]
            tasks = steps(plan)
            pipeline = ["build", "deploy"] if name == DEV else ["deploy"]
            assert list(tasks) == ["configure", "prepare", *pipeline]
            assert tasks["deploy"]["dependsOn"] == (["build"] if name == DEV else ["prepare"])
            assert tasks["prepare"]["status"] == (
                "planned" if plan["resolution"]["install"] else "up-to-date")


def test_repeated_deployment_skips_work_but_preserves_both_requested_actions(node):
    plans = preview(node, "--all", "--scenario", "repeat", "--task", "run", "--task", "verify")
    for name in (DEV, RELEASE):
        plan = plans[name]
        assert plan["ok"] and not plan["resolution"]["install"]
        tasks = steps(plan)
        assert list(tasks)[-2:] == ["run", "verify"]
        for action in ("run", "verify"):
            assert tasks[action]["status"] == "planned"
            assert tasks[action]["dependsOn"] == ["deploy"]
        assert tasks["prepare"]["status"] == "up-to-date"
        assert ("build" in tasks) == (name == DEV)
        cached = ("build", "deploy") if name == DEV else ("deploy",)
        for action in cached:
            assert tasks[action]["status"] == "up-to-date"
            assert re.fullmatch("[a-f0-9]{64}", tasks[action]["fingerprint"])


def test_model_change_rebuilds_dev_and_blocks_stale_release(node):
    plans = preview(node, "--all", "--scenario", "model-changed", status=1)
    dev = steps(plans[DEV])
    assert plans[DEV]["ok"] and dev["prepare"]["status"] == "up-to-date"
    assert dev["build"]["status"] == dev["deploy"]["status"] == "planned"
    release = plans[RELEASE]
    tasks = steps(release)
    assert not release["ok"] and "build" not in tasks
    assert "engine" in {d["code"] for d in release["diagnostics"]}
    assert tasks["deploy"]["status"] == "blocked"


def test_independent_targets_and_custom_environment_names(node, tmp_path):
    single = EXAMPLE / "single/jetanvil.yaml"
    build = preview(node, "--project", single, "--task", "build")
    assert list(build) == [DEV]
    assert list(steps(build[DEV])) == ["configure", "prepare", "build"]
    custom = tmp_path / "jetanvil.yaml"
    custom.write_text((EXAMPLE / "jetanvil.yaml").read_text().replace(RELEASE, "production"))
    configured = preview(node, "--project", custom, "--env", "production", "--task", "configure")
    assert list(steps(configured["production"])) == ["configure"]
    assert "resolution" not in configured["production"]
    blocked = preview(node, "--project", custom, "--env", "production", "--task", "build", status=1)
    assert not blocked["production"]["ok"] and blocked["production"]["diagnostics"]


def device_file(tmp_path, engine):
    inventory = tmp_path / "device.json"
    inventory.write_text(json.dumps({
        "source": "simulated", "inventory": "complete", "installed": [],
        "memoryMiB": 8192, "engine": engine,
        "target": {"hardwareRef": "hw:nvidia:jetson-orin-nano-series",
                   "platformRef": "platform:nvidia:l4t:36.4.4",
                   "releaseRef": "release:nvidia:jetpack:6.2.1:ga",
                   "architecture": "arm64", "mode": "native"},
    }))
    return inventory


def test_explicit_device_does_not_inherit_simulated_engine_compatibility(node, tmp_path):
    inventory = device_file(tmp_path, "missing")
    release = preview(node, "--env", RELEASE, "--device", inventory, "--task", "verify", status=1)[RELEASE]
    assert not release["ok"]
    assert "engine" in {d["code"] for d in release["diagnostics"]}
    tasks = steps(release)
    assert "build" not in tasks
    assert tasks["deploy"]["status"] == tasks["verify"]["status"] == "blocked"


def test_build_fingerprint_tracks_bytes_at_the_same_path(node, tmp_path):
    model = tmp_path / "model.onnx"
    args = ("--device", device_file(tmp_path, "missing"), "--device-id", "board",
            "--task", "build", "--model", model)
    keys = []
    for payload in (b"\x00onnx\xff", b"\x00onnx\xfe"):
        model.write_bytes(payload)
        plan = preview(node, *args)[DEV]
        assert plan["inputs"]["modelSha256"] == sha256(payload).hexdigest()
        keys.append(steps(plan)["build"]["fingerprint"])
    assert keys[0] != keys[1]


def test_explicit_compatible_release_reads_files_and_receipt_without_writing(node, tmp_path):
    engine = tmp_path / "sample.engine"
    app = tmp_path / "sample.app"
    engine.write_bytes(b"engine\x00")
    app.write_bytes(b"app\xff")
    args = ("--env", RELEASE, "--device", device_file(tmp_path, "compatible"),
            "--device-id", "board", "--engine", engine, "--app", app)
    release = preview(node, *args)[RELEASE]
    digests = {"engineSha256": sha256(engine.read_bytes()).hexdigest(),
               "applicationSha256": sha256(app.read_bytes()).hexdigest()}
    assert release["inputs"] == {"deviceId": "board", **digests}
    tasks = steps(release)
    assert "build" not in tasks and tasks["deploy"]["status"] == "planned"

    # Supply a separate synthetic receipt for a completed deployment.
    inputs = tmp_path / "inputs.json"
    inputs.write_text(json.dumps({
        "deployed": digests,
        "previous": {
            "version": 1, "project": "yolov8-onnx", "environment": RELEASE,
            "deviceId": "board", "source": "simulated",
            "deploy": {"status": "succeeded", "fingerprint": tasks["deploy"]["fingerprint"]},
        },
    }))
    before = {p: p.read_bytes() for p in tmp_path.iterdir()}
    repeat = preview(node, *args, "--inputs", inputs)[RELEASE]
    assert steps(repeat)["deploy"]["status"] == "up-to-date"
    assert {p: p.read_bytes() for p in tmp_path.iterdir()} == before


def test_stale_declared_digest_cannot_override_current_model_bytes(node, tmp_path):
    model = tmp_path / "model.onnx"
    model.write_bytes(b"new")
    inputs = tmp_path / "inputs.json"
    inputs.write_text(json.dumps({"deviceId": "board", "modelSha256": sha256(b"old").hexdigest()}))
    error = preview(node, "--device", device_file(tmp_path, "missing"), "--inputs", inputs,
                    "--model", model, "--task", "build", status=2)
    assert "modelSha256" in error


@pytest.mark.parametrize("args", [
    ("--task", "unknown"), ("--env", DEV, "--all"), ("--scenario", "unknown"),
])
def test_invalid_selection_has_no_preview(node, args):
    preview(node, *args, status=2)
