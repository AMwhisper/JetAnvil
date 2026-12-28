"""Exercise jetanvil.yaml through the public demo and preserve the P2.4 JSON output."""

import json
import shutil
import subprocess
from hashlib import sha256
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "examples/yolov8-tensorrt"
MULTI = EXAMPLE / "jetanvil.yaml"
SINGLE = EXAMPLE / "single/jetanvil.yaml"
# SHA-256 of stdout from the original TypeScript-only demo on both Node 24 and Node 26.
P24 = {
    (): "97b770cbf43c0b60d120292af08165cf3027b7166829c9fe868d1fdc75947ec7",
    ("--plugins",): "232188e92d5451388d8a245b76d9c101e78ef5dfe8865855482608a6f13d0daa",
}


@pytest.fixture(scope="module")
def node():
    executable = shutil.which("node")
    if not executable or int(subprocess.check_output(
            [executable, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The project demo requires Node.js 24+")
    return executable


def demo(node, *args, status=0):
    run = subprocess.run([node, EXAMPLE / "resolve.ts", "--json", *args],
                         cwd=ROOT, capture_output=True, timeout=30)
    assert run.returncode == status, run.stderr.decode()
    return run


@pytest.fixture(scope="module", params=list(P24), ids=["default", "plugins"])
def frozen(node, request):
    flags = request.param
    output = demo(node, *flags).stdout
    assert sha256(output).hexdigest() == P24[flags]
    return flags, json.loads(output)


@pytest.mark.parametrize("project,options,case", [
    (MULTI, (), "dev"),
    (SINGLE, (), "dev"),
    (MULTI, ("--env", "orin-nano-release"), "release"),
])
def test_selected_environment_matches_frozen_demo(node, frozen, project, options, case):
    flags, expected = frozen
    body = json.loads(demo(node, "--project", project, *options, *flags).stdout)
    plan = expected["plans"][case]
    assert body["snapshotId"] == expected["snapshotId"]
    assert body["plans"] == {plan["environment"]: plan}


def test_invalid_configuration_yields_no_plan(node, tmp_path):
    invalid = tmp_path / "jetanvil.yaml"
    invalid.write_text(MULTI.read_text() + "\nversion: 1\n")
    for args in [("--project", invalid), ("--project", MULTI, "--env", "unknown-env")]:
        result = demo(node, *args, status=2)
        assert not result.stdout and result.stderr


def test_selected_release_never_invents_an_engine_for_a_supplied_device(node, tmp_path):
    name = "orin-nano-release"
    inventory = tmp_path / "device.json"
    inventory.write_text(json.dumps({
        "source": "simulated", "inventory": "complete", "installed": [],
        "memoryMiB": 8192, "engine": "missing",
        "target": {"hardwareRef": "hw:nvidia:jetson-orin-nano-series",
                   "platformRef": "platform:nvidia:l4t:36.4.4",
                   "releaseRef": "release:nvidia:jetpack:6.2.1:ga",
                   "architecture": "arm64", "mode": "native"},
    }))
    run = demo(node, "--project", MULTI, "--env", name, "--device", inventory, status=1)
    plans = json.loads(run.stdout)["plans"]
    assert set(plans) == {name}
    failure = plans[name]
    assert not failure["ok"] and "install" not in failure
    assert {issue["code"] for issue in failure["diagnostics"]} == {"engine"}


def test_effective_configuration_exposes_lineage_and_overrides(node):
    result = demo(node, "--all", "--show-config")
    config = json.loads(result.stdout)
    assert "plans" not in config and config["defaultEnvironment"] == "orin-nano-dev"
    dev = config["environments"]["orin-nano-dev"]
    release = config["environments"]["orin-nano-release"]
    assert dev["lineage"] == ["orin-nano-dev"] and dev["inference"]["engine"] == "build"
    assert release["lineage"] == ["orin-nano-dev", "orin-nano-release"]
    assert release["inference"]["engine"] == "existing"
    assert release["origins"]["/inference/engine"] == "/environments/orin-nano-release/inference/engine"
    assert release["origins"]["/inference/precision"] == "/defaults/inference/precision"
    assert not any(k.startswith("build:") for k in release["needOrigins"])
    assert config["environments"].keys() == {"orin-nano-dev", "orin-nano-release"}
    assert not demo(node, "--all", "--env", "orin-nano-dev", status=2).stdout


def test_cli_uses_the_selected_yaml_and_propagates_why(node, tmp_path):
    path = tmp_path / "custom.yaml"
    path.write_text(MULTI.read_text().replace("plugins: false", "plugins: true")
                    .replace("orin-nano-release", "production"))
    data = json.loads(demo(node, "--project", path, "--env", "production",
                           "--why", "libnvinfer-plugin10").stdout)
    assert set(data["plans"]) == {"production"}
    plan = data["plans"]["production"]
    assert plan["environment"] == "production" and len(plan["install"]) == 40
    assert data["explanations"]["production"]["chain"][0] == "run:tensorrt.plugins"

    # Structural errors invalidate the whole project. An unresolved provider
    # belongs to the affected environment and does not suppress the other plan.
    path.write_text(path.read_text().replace("engine: existing", "engine: existing\n    capabilities: {run: [future.unavailable]}"))
    results = json.loads(demo(node, "--project", path, "--all", status=1).stdout)["plans"]
    assert results["orin-nano-dev"]["ok"]
    assert not results["production"]["ok"]
    assert results["production"]["diagnostics"][0]["code"] == "provider"


@pytest.mark.parametrize("args", [("--env",), ("--device", ""), ("--env", "dev", "--all")])
def test_cli_argument_errors_do_not_expose_internal_stack(node, args):
    result = demo(node, *args, status=2)
    assert not result.stdout and result.stderr and b"\n    at " not in result.stderr
