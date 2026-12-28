"""Reproduce the evidence release, follow native files and exercise both project phases."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from jetanvil_registry.cli import main
from jetanvil_registry.enrichment.project import enrich
from jetanvil_registry.identity import record_id, snapshot_id
from jetanvil_registry.migration import serialize
from jetanvil_registry.semantics import validate
from jetanvil_registry.structure import parse_json

ROOT = Path(__file__).resolve().parents[2]
PROFILE = ROOT / "data/enrichment/jetpack-6.2.1"
PARENT = ROOT / "data/snapshots/registry-v2.json"
SNAPSHOT = ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json"
MATERIALS = {
    "source:jetanvil:registry-0.1": (ROOT / "data/baseline/registry-0.1/registry.json").read_bytes(),
    "source:jetanvil:jp621:capture": (PROFILE / "capture.json").read_bytes(),
    "source:jetanvil:jp621:catalog": (PROFILE / "catalog.json").read_bytes(),
}


def test_replay_and_all_original_evidence():
    raw = PARENT.read_bytes()
    graph, report = enrich(raw, PROFILE)
    assert serialize(graph) == SNAPSHOT.read_bytes()
    parent = parse_json(raw)
    assert graph["metadata"]["parentSnapshotId"] == parent["metadata"]["snapshotId"]
    for key, rows in parent.items():
        if isinstance(rows, list):
            assert {r["id"] for r in rows} <= {r["id"] for r in graph[key]}
    assert validate(graph, materials=MATERIALS) == []
    assert report["groups"] == 1890 and report["atoms"] == 1966
    assert report["original"]["groups"] == 163
    assert len(report["before"]["missingGroups"]) == 77
    assert len(report["before"]["missingNames"]) == 57
    assert not report["missingGroups"] and not report["original"]["missingGroups"]
    assert len(report["original"]["missingNames"]) == 25


def test_observed_elf_files_and_declared_capabilities():
    graph = parse_json(SNAPSHOT.read_bytes())
    debs = {a["id"]: a for a in graph["artifacts"] if "files" in a}
    files = [item for deb in debs.values() for item in deb["files"]]
    assert len(debs) == 15 and len(files) == 32 and len({f["sha256"] for f in files}) == 31
    assert all(f["machine"] == "AArch64" for f in files)
    assert {lib for f in files for lib in f["needed"]} <= {Path(f["path"]).name for f in files}
    assert {v["method"] for v in graph["verifications"]} == {"digest", "signature", "inspection"}
    assert {v["subjectRef"] for v in graph["verifications"] if v["method"] == "inspection"} == debs.keys()
    claims = [r for r in graph["relations"] if r["predicate"] == "provides"]
    assert len(claims) == len(graph["providers"]) == 8
    assert {r["object"]["ref"] for r in claims} == {c["id"] for c in graph["capabilities"]}
    for provider in graph["providers"]:
        edge, = [r for r in claims if r["subject"] == provider["id"]]
        deb = debs[provider["artifactRef"]]
        file, = [f for f in deb["files"] if f["path"] == provider["filePath"]]
        assert file["evidenceRef"] in edge["evidenceRefs"] and edge["basis"] == "declared"
        if edge["object"]["ref"] == "tensorrt.engine.build":
            assert deb["packageName"] == "libnvinfer-bin"
            assert edge["constraints"] == {"phases": ["build"], "precisions": ["fp16"]}
            assert {"--onnx", "--fp16", "--saveEngine", "--skipInference"} <= set(file["embeddedOptions"])
        if edge["object"]["ref"] == "tensorrt.runtime":
            assert {"libcudla.so.1", "libnvdla_compiler.so"} <= set(file["needed"])
            assert not any(r["subject"] == deb["id"] and r["predicate"] == "depends_on"
                           for r in graph["relations"])


def test_rehashing_cannot_expand_a_declaration_or_erase_a_requirement():
    graph = parse_json(SNAPSHOT.read_bytes())
    edge = next(r for r in graph["relations"] if r["object"].get("ref") == "tensorrt.engine.build")
    edge["scope"]["releaseRefs"] = ["release:nvidia:jetpack:5.1.1:ga"]
    edge["id"] = record_id("relations", edge)
    graph["relations"].remove(next(r for r in graph["relations"] if r["predicate"] == "requires"))
    graph["metadata"]["snapshotId"] = snapshot_id(graph)
    issues = validate(graph, materials=MATERIALS)
    assert {i.code for i in issues} == {"provider-scope", "file-evidence"}


@pytest.mark.parametrize("bad", ["parent", "catalog", "capture"])
def test_cannot_replace_output_when_an_input_drifts(tmp_path, bad, capsys):
    parent = tmp_path / "parent.json"
    out = tmp_path / "output.json"
    out.write_bytes(SNAPSHOT.read_bytes())
    inode = out.stat().st_ino
    for key, source in [("parent", PARENT), ("capture", PROFILE / "capture.json"),
                        ("catalog", PROFILE / "catalog.json")]:
        (tmp_path / f"{key}.json").write_bytes(source.read_bytes() + (b" " if key == bad else b""))
    assert main(["enrich", str(parent), "--profile", str(tmp_path), "--out", str(out)]) == 1
    assert f"{bad}: SHA256" in capsys.readouterr().err
    assert out.stat().st_ino == inode and out.read_bytes() == SNAPSHOT.read_bytes()


def test_parent_overwrite_protection(tmp_path):
    parent = tmp_path / "parent.json"
    parent.write_bytes(PARENT.read_bytes())
    alias = tmp_path / "alias.json"
    alias.hardlink_to(parent)
    other = tmp_path / "copy.json"
    other.write_bytes(parent.read_bytes())
    for path in (parent, alias, other):
        assert main(["enrich", str(parent), "--profile", str(PROFILE), "--out", str(path)]) == 1
        assert path.read_bytes() == PARENT.read_bytes()


@pytest.mark.parametrize("plugins", [False, True])
def test_isolated_development_and_release_plans(plugins):
    script = ROOT / "examples/yolov8-tensorrt/trace.py"
    args = [sys.executable, str(script), "--simulate"]
    if plugins:
        args.append("--plugins")
    result = json.loads(subprocess.check_output(args))
    dev, release = result["orin-nano-dev"], result["orin-nano-release"]
    assert not result["deviceVerified"] and result["precision"] == "prefer_fp16"
    assert release["requireExistingEngine"] and "build" not in release
    assert dev["run"] == release["run"]
    assert {"tensorrt.engine.build", "tensorrt.onnx.parse"}.isdisjoint(release["run"])
    assert dev["build"]["tensorrt.engine.build"]["file"] == "/usr/src/tensorrt/bin/trtexec"
    assert dev["build"]["tensorrt.onnx.parse"]["package"] == "libnvonnxparsers10"
    assert release["run"]["tensorrt.runtime"]["version"] == "10.3.0.30-1+cuda12.5"
    assert ("tensorrt.plugins" in release["run"]) == plugins
    assert ("tensorrt.plugins" in dev["build"]) == plugins
    sim = result["aptSimulation"]
    assert len(sim["release"]) == 39 + int(plugins) and len(sim["dev"]) == 45
    assert not sim["releaseOnly"] and sim["devOnly"] == sim["devAfterRelease"]
    additional = {"libnvinfer-bin", "libnvonnxparsers10", "libnvinfer-lean10",
                  "libnvinfer-dispatch10", "libnvinfer-vc-plugin10"}
    if not plugins:
        additional.add("libnvinfer-plugin10")
    assert set(sim["devAfterRelease"]) == additional
    assert not any("torch" in name for name in sim["dev"])
    assert sim["unmatchedNeeded"] == {"release": [], "dev": []}


def test_cache_reinspection_must_not_silently_fall_back_to_replay(tmp_path, capsys):
    out = tmp_path / "checked.json"
    out.write_bytes(SNAPSHOT.read_bytes())
    (tmp_path / "common-InRelease").write_bytes(b"truncated metadata")
    command = ["enrich", str(PARENT), "--profile", str(PROFILE), "--verify-cache", str(tmp_path)]
    assert main([*command, "--out", str(out)]) == 1
    assert "clearsigned" in capsys.readouterr().err
    assert out.read_bytes() == SNAPSHOT.read_bytes()


def test_changed_reinspection_must_fail_before_output(tmp_path, monkeypatch, capsys):
    measured = parse_json((PROFILE / "capture.json").read_bytes())
    measured["inspections"]["libnvinfer-bin"]["files"][0]["sha256"] = "0" * 64
    monkeypatch.setattr("jetanvil_registry.enrichment.project.capture", lambda *_: measured)
    out = tmp_path / "new.json"
    assert main(["enrich", str(PARENT), "--profile", str(PROFILE),
                 "--verify-cache", str(tmp_path), "--out", str(out)]) == 1
    assert "Reinspection differs" in capsys.readouterr().err
    assert not out.exists()
