"""Focused tests for links between package, inspection and provider evidence."""

from copy import deepcopy

import pytest

from conftest import sample
from jetanvil_registry.enrichment.file_semantics import check_files


@pytest.fixture
def graph():
    digest = "a" * 64
    binary = "deb:sha256:" + digest
    target = "/usr/bin/trtexec"
    observed = {
        "path": target, "member": target, "sha256": "b" * 64, "sizeBytes": 64,
        "executable": True, "machine": "AArch64", "needed": [], "soname": None,
        "embeddedOptions": ["--onnx", "--saveEngine", "--fp16", "--skipInference"],
    }
    return {
        "sources": [{"id": "measurement", "kind": "measurement"},
                    {"id": "catalog", "kind": "catalog"}, {"id": "deb", "kind": "apt"}],
        "sourceSnapshots": [
            {"id": "measured", "sourceRef": "measurement"},
            {"id": "declared", "sourceRef": "catalog"},
            {"id": "binary", "sourceRef": "deb", "sha256": digest},
        ],
        "artifacts": [{
            "id": binary, "format": "deb", "architecture": "arm64", "packageName": "example",
            "integrityStatus": "verified", "digests": {"sha256": digest},
            "evidenceRefs": ["inspection"], "verificationRefs": ["check"],
            "files": [dict(deepcopy(observed), evidenceRef="inspection")],
        }],
        "evidence": [{
            "id": "inspection", "parseStatus": "parsed",
            "snapshotRef": "measured", "upstreamSnapshotRef": "binary",
            "locator": {"kind": "jsonPointer", "pointer": "/inspections/example"},
            "raw": {"packageSha256": digest, "files": [observed]},
        }, {
            "id": "declaration", "parseStatus": "parsed", "snapshotRef": "declared",
            "locator": {"kind": "jsonPointer", "pointer": "/providers/trtexec"},
            "raw": {"package": "example", "kind": "executable", "adapter": "trtexec",
                    "path": target, "phases": ["build"], "precisions": ["fp16"],
                    "provides": "tensorrt.engine.build", "requires": ["tensorrt.onnx.parse"]},
        }],
        "verifications": [{
            "id": "check", "method": "digest", "subjectRef": binary, "result": "pass",
            "evidenceRefs": ["inspection"],
        }],
        "providers": [{
            "id": "provider:example:trtexec", "key": "trtexec", "adapter": "trtexec",
            "kind": "executable", "filePath": target, "artifactRef": binary,
            "evidenceRefs": ["declaration", "inspection"],
        }],
        "relations": [{
            "subject": "provider:example:trtexec", "predicate": "provides",
            "object": {"ref": "tensorrt.engine.build"},
            "constraints": {"phases": ["build"], "precisions": ["fp16"]},
            "evidenceRefs": ["declaration", "inspection"],
        }],
    }


def codes(data):
    return {i.code for i in check_files(data)}


def test_valid_file_and_legacy_catalog(graph):
    assert not check_files(graph)
    assert not check_files(sample("catalog"))
    assert not check_files(sample("migration"))


@pytest.mark.parametrize("field,change,code", [
    ("artifacts", {"integrityStatus": "declared"}, "file-integrity"),
    ("artifacts", {"architecture": "amd64"}, "file-integrity"),
    ("artifacts", {"verificationRefs": ["missing"]}, "file-integrity"),
    ("artifacts", {"evidenceRefs": ["missing"]}, "file-evidence"),
    ("artifacts", {"packageName": "someone-else"}, "file-evidence"),
    ("artifacts", {"digests": {"sha256": "f" * 64}}, "file-evidence"),
    ("verifications", {"subjectRef": "another-artifact"}, "file-integrity"),
    ("verifications", {"method": "inspection"}, "file-integrity"),
    ("verifications", {"result": "fail"}, "file-integrity"),
    ("verifications", {"evidenceRefs": ["another-proof"]}, "file-integrity"),
    ("evidence", {"id": "unrelated"}, "file-evidence"),
    ("evidence", {"parseStatus": "unparsed"}, "file-evidence"),
    ("providers", {"artifactRef": "somewhere-else"}, "provider-file"),
    ("providers", {"filePath": "/another/program"}, "provider-file"),
    ("providers", {"kind": "library"}, "provider-file"),
    ("providers", {"evidenceRefs": ["declaration"]}, "file-evidence"),
    ("relations", {"evidenceRefs": ["declaration"]}, "file-evidence"),
])
def test_unrelated_or_missing_proof(graph, field, change, code):
    graph[field][0].update(change)
    assert code in codes(graph)


@pytest.mark.parametrize("value", [None, [], ["x"], {"packageSha256": "a" * 64, "files": [None]},
                                   {"packageSha256": "a" * 64, "files": [{"path": []}]}])
def test_raw_json_cannot_bypass_inspection(graph, value):
    graph["evidence"][0]["raw"] = value
    assert "file-evidence" in codes(graph)


def test_captured_json_types_and_attributes_must_agree(graph):
    graph["evidence"][0]["raw"]["files"][0]["executable"] = 1
    assert "file-evidence" in codes(graph)


def test_changed_member_hash(graph):
    graph["artifacts"][0]["files"][0]["sha256"] = "f" * 64
    assert "file-evidence" in codes(graph)


def test_ambiguous_inspection(graph):
    raw = graph["evidence"][0]["raw"]
    raw["files"].append(deepcopy(raw["files"][0]))
    assert "file-evidence" in codes(graph)


def test_duplicate_path_within_one_package(graph):
    artifact = graph["artifacts"][0]
    artifact["files"].append(deepcopy(artifact["files"][0]))
    assert "file-path" in codes(graph)


def test_no_provider_path_cannot_support_build(graph):
    del graph["providers"][0]["filePath"]
    assert "file-evidence" in codes(graph)


@pytest.mark.parametrize("field,value", [("soname", "library.so.1"), ("executable", False)])
def test_executable_must_not_be_a_library(graph, field, value):
    graph["artifacts"][0]["files"][0][field] = value
    graph["evidence"][0]["raw"]["files"][0][field] = value
    assert "provider-file" in codes(graph)


@pytest.mark.parametrize("flag", ["--onnx", "--fp16", "--saveEngine", "--skipInference"])
def test_fp16_options_must_actually_be_present(graph, flag):
    graph["artifacts"][0]["files"][0]["embeddedOptions"].remove(flag)
    graph["evidence"][0]["raw"]["files"][0]["embeddedOptions"].remove(flag)
    assert "provider-options" in codes(graph)


@pytest.mark.parametrize("field,value", [
    ("package", "unrelated"), ("kind", "library"), ("path", "/other/trtexec"),
    ("adapter", "some.tool"), ("phases", ["run"]), ("precisions", ["int8"]),
    ("provides", "tensorrt.runtime"), ("requiredOptions", ["--int8"]),
])
def test_declaration_must_match_file_and_relation(graph, field, value):
    graph["evidence"][1]["raw"][field] = value
    assert "file-evidence" in codes(graph)


@pytest.mark.parametrize("field,value", [
    ("object", {"ref": "tensorrt.runtime"}), ("constraints", {"phases": ["run"]}),
    ("evidenceRefs", ["declaration"]), ("evidenceRefs", ["inspection"]),
])
def test_only_declared_requirements_for_the_same_provider(graph, field, value):
    edge = graph["relations"][0]
    edge.update(predicate="requires", object={"ref": "tensorrt.onnx.parse"},
                constraints={"phases": ["build"]})
    assert not check_files(graph)
    edge[field] = value
    assert "file-evidence" in codes(graph)


@pytest.mark.parametrize("field", ["upstreamSnapshotRef", "snapshotRef"])
def test_wrong_source_or_binary(graph, field):
    graph["evidence"][0][field] = "declared"
    assert "file-evidence" in codes(graph)


def test_library_may_be_resolved_through_a_link(graph):
    file = graph["artifacts"][0]["files"][0]
    file.update(path="/lib/libexample.so.1", member="/lib/libexample.so.1.0",
                soname="libexample.so.1", executable=False)
    file.pop("embeddedOptions")
    graph["evidence"][0]["raw"]["files"][0] = {k: v for k, v in file.items() if k != "evidenceRef"}
    provider = graph["providers"][0]
    provider.update(filePath=file["path"], kind="library", adapter="elf")
    rule = graph["evidence"][1]["raw"]
    rule.update(path=provider["filePath"], adapter="elf", kind="library", provides="tensorrt.runtime")
    rule.pop("precisions")
    graph["relations"][0].update(object={"ref": "tensorrt.runtime"}, constraints={"phases": ["build"]})
    assert not check_files(graph)
