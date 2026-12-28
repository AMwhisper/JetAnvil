"""Check offline Debian facts and compare every Core selector match with libapt."""

import json
import shutil
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

import apt_pkg
import pytest

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json"
FACTS = ROOT / "examples/yolov8-tensorrt/debian-facts.json"
TOOL = ROOT / "tools/debian_facts.py"


def run_tool(*args, success=True):
    result = subprocess.run([sys.executable, TOOL, SNAPSHOT, *args], cwd=ROOT, timeout=30,
                            capture_output=True, text=True)
    assert result.returncode == (0 if success else 1), result.stderr
    if not success:
        assert "Debian facts error" in result.stderr and "Traceback" not in result.stderr


def test_frozen_debian_facts_are_reproducible(tmp_path):
    run_tool("--check", FACTS)
    path = tmp_path / "facts.json"
    run_tool("--out", path)
    assert path.read_bytes() == FACTS.read_bytes()
    modified = path.read_bytes() + b" "
    path.write_bytes(modified)
    run_tool("--check", path, success=False)
    assert path.read_bytes() == modified


def test_device_adds_versions_and_provides(tmp_path):
    device = tmp_path / "device.json"
    out = tmp_path / "facts.json"
    declaration = "device-runtime (= 0005), device-extra"
    installed = {"packageName": "device-library", "packageVersion": "3:1~rc1",
                 "architecture": "arm64", "debProvides": declaration}
    device.write_text(json.dumps({"installed": [installed]}))
    before = json.loads(FACTS.read_bytes())
    run_tool("--device", device, "--out", out)
    run_tool("--device", device, "--check", out)
    after = json.loads(out.read_bytes())
    assert after["snapshotId"] == before["snapshotId"]
    assert after["ranks"].keys() - before["ranks"].keys() == {"3:1~rc1", "0005"}
    assert after["ranks"]["0005"] == after["ranks"]["5"]
    assert after["ranks"]["3:1~rc1"] > after["ranks"]["36.4.4-20250616085344"]
    assert after["provides"][declaration] == [
        {"packageName": "device-runtime", "version": "0005"}, {"packageName": "device-extra"}]
    original = device.read_bytes()
    run_tool("--device", device, "--out", device, success=False)
    assert device.read_bytes() == original


@pytest.mark.parametrize("change", [
    {"packageVersion": ""}, {"debProvides": "broken | other"},
    {"debProvides": "broken (= 1),"}, {"debProvides": "broken (>= 1)"},
])
def test_invalid_device_cannot_replace_valid_facts(tmp_path, change):
    device = tmp_path / "device.json"
    pkg = {"packageName": "device-library", "packageVersion": "5", "architecture": "arm64", **change}
    device.write_text(json.dumps({"installed": [pkg]}))
    out = tmp_path / "facts.json"
    out.write_bytes(FACTS.read_bytes())
    inode = out.stat().st_ino
    run_tool("--device", device, "--out", out, success=False)
    assert out.stat().st_ino == inode and out.read_bytes() == FACTS.read_bytes()


def test_core_matches_libapt_for_every_selector():
    node = shutil.which("node")
    if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("The cross-language Debian test requires Node.js 24+")

    # Return only matching artifact positions for each selector, including negative
    # predicates. Testing every DEB also detects spurious providers and false matches.
    program = """
      import { readFileSync } from "node:fs";
      import { DebianIndex } from "./packages/core/src/debian.ts";
      const [graph, facts] = process.argv.slice(1).map(path => JSON.parse(readFileSync(path, "utf8")));
      const index = new DebianIndex(facts, graph.metadata.snapshotId);
      const packages = graph.artifacts.filter(pkg => pkg.format === "deb");
      const selectors = graph.relations.flatMap(r => r.object.groups ?? []).flatMap(g => g.anyOf);
      const results = selectors.map(s => packages.flatMap((p, i) => index.matches(p, s, "arm64") ? [i] : []));
      console.log(JSON.stringify(results));
    """
    matches = json.loads(subprocess.check_output(
        [node, "--input-type=module", "-e", program, SNAPSHOT, FACTS], cwd=ROOT, timeout=30))
    graph = json.loads(SNAPSHOT.read_bytes())
    packages = [a for a in graph["artifacts"] if a["format"] == "deb"]
    assert len(packages) == 579
    apt_pkg.init()
    offers = defaultdict(list)
    for i, pkg in enumerate(packages):
        assert pkg["architecture"] in {"arm64", "all"}
        offers[pkg["packageName"]].append((i, pkg["packageVersion"]))
        for group in apt_pkg.parse_depends(pkg.get("debProvides", ""), False, "arm64"):
            (name, version, _), = group
            offers[name].append((i, version))

    count = 0
    for edge in graph["relations"]:
        if edge["object"].get("kind") != "deb":
            continue
        for group in apt_pkg.parse_depends(edge["object"]["raw"], False, "arm64"):
            for name, required, op in group:
                base, _, qualifier = name.partition(":")
                assert qualifier in ("", "native", "arm64", "any")
                expected = set()
                for i, available in offers[base]:
                    if qualifier == "any" and packages[i].get("multiArch") != "allowed":
                        continue
                    if not op or (available and apt_pkg.check_dep(available, op, required)):
                        expected.add(i)
                assert matches[count] == sorted(expected), (edge["id"], name, op, required)
                count += 1
    assert count == len(matches) == 2591
