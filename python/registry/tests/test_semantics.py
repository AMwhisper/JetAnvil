from copy import deepcopy
from itertools import chain

import pytest

from conftest import BASELINE, CASES, FIXTURES, mutated, sample
from jetanvil_registry.identity import coordinate_id, record_id, snapshot_id
from jetanvil_registry.semantics import validate


def materials(name):
    if name == "migration":
        return {"source:jetanvil:registry-0.1": BASELINE.read_bytes()}
    if name == "catalog":
        return {"source:example:catalog": (FIXTURES / "catalog-source.json").read_bytes()}
    return {}


@pytest.mark.parametrize("name", ["empty", "migration", "catalog"])
def test_valid(name):
    data = sample(name)
    before = deepcopy(data)
    assert not validate(data, materials=materials(name))
    assert data == before


@pytest.mark.parametrize("case", [c for c in CASES if c["error"] != "schema"], ids=lambda c: c["name"])
def test_semantic_diagnostic(case):
    issues = validate(mutated(case), materials=materials(case["base"]))
    assert case["error"] in {i.code for i in issues if i.severity == "error"}, issues


def test_identity_is_stable_across_repackaging():
    data = sample("migration")
    data["metadata"].update(generatedAt="2027-01-01T00:00:00Z", generatorVersion="next")
    for values in data.values():
        if isinstance(values, list):
            values.reverse()
    assert validate(data) == []
    data["metadata"]["parentSnapshotId"] = data["metadata"]["snapshotId"]
    assert {i.code for i in validate(data)} == {"identity"}


def test_key_encoding():
    row = {"softwareRef": "software:example:echo", "versionRaw": "1:2+build", "variant": "A/B%3A"}
    assert record_id("builds", row) == "build:example:echo:1%3A2+build:A%2FB%253A"
    coord = {"packageName": "tool", "architecture": "arm64", "packageVersion": "1:2+b38"}
    assert coordinate_id(coord) == "deb:tool:arm64:1%3A2+b38"


def test_relation_identity_includes_scope_but_not_proof():
    relation = sample("catalog")["relations"][0]
    relation.pop("verificationRefs")
    relation["evidenceRefs"].reverse()
    assert record_id("relations", relation) == relation["id"]
    relation["scope"]["modes"] = ["native"]
    assert record_id("relations", relation) != relation["id"]


def test_different_content_at_one_coordinate_is_preserved_and_reported():
    data = sample("migration")
    other = deepcopy(data["artifacts"][0])
    other["digests"]["sha256"] = "f" * 64
    other["id"] = record_id("artifacts", other)
    data["artifacts"].append(other)
    data["metadata"]["snapshotId"] = snapshot_id(data)
    issue, = validate(data)
    assert (issue.severity, issue.code) == ("warning", "coordinate-conflict")
    assert other["id"] in issue.message and data["artifacts"][0]["id"] in issue.message


def test_digest_record_must_verify_this_artifact():
    data = sample("catalog")
    artifact = data["artifacts"][0]
    check = dict(data["verifications"][0], method="digest", subjectRef=artifact["id"])
    check["id"] = record_id("verifications", check)
    data["verifications"].append(check)
    artifact.update(integrityStatus="verified", verificationRefs=[check["id"]])
    data["metadata"]["snapshotId"] = snapshot_id(data)
    assert not validate(data)
    artifact["verificationRefs"] = [data["verifications"][0]["id"]]
    assert "verification" in {issue.code for issue in validate(data)}


def test_missing_packages_remain_selectors():
    data = sample("migration")
    selectors = chain.from_iterable(
        g["anyOf"] for r in data["relations"] if r["predicate"] == "depends_on"
        for g in r["object"]["groups"]
    )
    assert "libnvonnxparsers10" in {item["packageName"] for item in selectors}
    assert "libnvonnxparsers10" not in {a["packageName"] for a in data["artifacts"]}
    assert not validate(data)


def test_schema_failure_preempts_graph_checks():
    assert {issue.code for issue in validate({"schemaVersion": 3})} == {"schema"}


@pytest.mark.parametrize("problem", ["channel", "owner"])
def test_published_as_cannot_bypass_inline_consistency(problem):
    data = sample("catalog")
    if problem == "channel":
        source = data["distributions"][1]
        target = data["artifacts"][0]
        del target["distributionRef"]
    else:
        target = data["distributions"][1]
        del target["buildRef"]
        other = dict(data["software"][0], id="software:other:echo", vendor="other")
        data["software"].append(other)
        source = dict(data["builds"][0], softwareRef=other["id"])
        source["id"] = record_id("builds", source)
        data["builds"].append(source)
    edge = dict(subject=source["id"], predicate="published_as", object={"ref": target["id"]},
                basis="declared", parseStatus="parsed", evidenceRefs=source["evidenceRefs"])
    edge["id"] = record_id("relations", edge)
    data["relations"].append(edge)
    data["metadata"]["snapshotId"] = snapshot_id(data)
    assert {issue.code for issue in validate(data)} == {problem}


def test_verification_scope_uses_sets():
    data = sample("catalog")
    edge = data["relations"][0]
    check = data["verifications"][0]
    edge["scope"]["architectures"] = ["arm64", "amd64"]
    check["scope"]["architectures"] = ["amd64", "arm64"]
    edge["id"] = record_id("relations", edge)
    check["subjectRef"] = edge["id"]
    check["id"] = record_id("verifications", check)
    edge["verificationRefs"] = [check["id"]]
    data["metadata"]["snapshotId"] = snapshot_id(data)
    assert not validate(data)
