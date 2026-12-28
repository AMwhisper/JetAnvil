"""Compare the TypeScript resolver to the independent P2.3 APT simulation."""

import json
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "examples/yolov8-tensorrt"
SNAPSHOT = ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json"


@pytest.fixture(scope="module")
def node():
    executable = shutil.which("node")
    if not executable or int(subprocess.check_output(
            [executable, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The cross-language resolver test requires Node.js 24+")
    return executable


@pytest.fixture(scope="module", params=[False, True], ids=["default", "plugins"])
def comparison(request, node):
    flags = ["--plugins"] if request.param else []
    oracle = json.loads(subprocess.check_output(
        [sys.executable, str(EXAMPLE / "trace.py"), "--simulate", *flags], cwd=ROOT, timeout=30))
    result = json.loads(subprocess.check_output(
        [node, str(EXAMPLE / "resolve.ts"), "--json", *flags], cwd=ROOT, timeout=30))

    graph = json.loads(SNAPSHOT.read_bytes())
    assert result["snapshotId"] == oracle["snapshotId"] == graph["metadata"]["snapshotId"]
    # trace.py reports package names. Only infer a version when the snapshot
    # supplies exactly one coordinate, including for the incremental scenario.
    versions = defaultdict(list)
    for artifact in graph["artifacts"]:
        if artifact["format"] == "deb":
            versions[artifact["packageName"]].append(artifact["packageVersion"])
    simulation = oracle["aptSimulation"]
    selected = set(simulation["dev"] + simulation["release"] + simulation["devAfterRelease"])
    assert all(len(versions[name]) == 1 for name in selected)
    return oracle, result["plans"], {name: versions[name][0] for name in selected}


@pytest.mark.parametrize("case,environment", [
    ("dev", "orin-nano-dev"),
    ("release", "orin-nano-release"),
    ("devAfterRelease", "orin-nano-dev"),
    ("releaseAfterRelease", "orin-nano-release"),
])
def test_resolver_matches_apt_and_inspected_providers(comparison, case, environment):
    oracle, plans, versions = comparison
    plan = plans[case]
    assert plan["ok"] is True, plan
    simulation = oracle["aptSimulation"]
    installs = [] if case == "releaseAfterRelease" else simulation[case]
    reused = simulation["release"] if case.endswith("AfterRelease") else []
    for action, names in (("install", installs), ("reuse", reused)):
        # Sorted lists preserve duplicate actions, unlike a dict keyed by name.
        actual = sorted((p["packageName"], p["packageVersion"]) for p in plan[action])
        assert actual == sorted((name, versions[name]) for name in names)

    expected = sorted(
        (phase, capability, item["provider"], item["package"], item["version"], item["file"], item["sha256"])
        for phase in ("build", "run")
        for capability, item in oracle[environment].get(phase, {}).items()
    )
    actual = sorted(
        (item["phase"], item["capability"], item["providerId"], item["packageName"],
         item["packageVersion"], item["filePath"], item["fileSha256"])
        for item in plan["capabilities"]
    )
    assert actual == expected


def test_custom_inventory_is_used_independently_for_each_environment(node, tmp_path):
    graph = json.loads(SNAPSHOT.read_bytes())
    release = json.loads(subprocess.check_output(
        [sys.executable, EXAMPLE / "trace.py", "--simulate"], timeout=30))["aptSimulation"]["release"]
    device = {
        "source": "simulated", "inventory": "complete", "memoryMiB": 8192, "engine": "missing",
        "target": {"hardwareRef": "hw:nvidia:jetson-orin-nano-series",
                   "platformRef": "platform:nvidia:l4t:36.4.4",
                   "releaseRef": "release:nvidia:jetpack:6.2.1:ga",
                   "mode": "native", "architecture": "arm64"},
        "installed": [{k: a[k] for k in ("packageName", "packageVersion", "architecture")}
                      for a in graph["artifacts"] if a["packageName"] in release],
    }
    path = tmp_path / "device.json"
    facts = tmp_path / "device-facts.json"
    # This version is outside the frozen snapshot and needs libapt comparison ranks.
    next(p for p in device["installed"] if p["packageName"] == "libc6")["packageVersion"] = "2.35-0ubuntu3.99"
    path.write_text(json.dumps(device))
    subprocess.run([sys.executable, ROOT / "tools/debian_facts.py", SNAPSHOT, "--device", path,
                    "--out", facts], check=True, timeout=30)
    command = [node, EXAMPLE / "resolve.ts", "--device", path, "--facts", facts, "--json", "--why", "libc6"]
    result = subprocess.run(command, capture_output=True, text=True, timeout=30)
    assert result.returncode == 1
    body = json.loads(result.stdout)
    assert set(body["plans"]) == {"dev", "release"}
    assert body["plans"]["dev"]["ok"] is True
    assert len(body["plans"]["dev"]["install"]) == 6
    assert body["explanations"]["dev"]["match"] == "inventory"
    blocked = body["plans"]["release"]
    assert not blocked["ok"] and "install" not in blocked
    assert blocked["diagnostics"][0]["code"] == "engine"
    path.write_text('{"installed": []}')
    invalid = subprocess.run(command, capture_output=True, text=True, timeout=30)
    assert invalid.returncode == 2 and "Invalid device inventory" in invalid.stderr
