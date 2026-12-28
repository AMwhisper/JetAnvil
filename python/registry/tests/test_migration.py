"""Exercise normalization on variations of the collector format, not just the golden file."""

import json
from copy import deepcopy
from hashlib import sha256

import pytest

from conftest import BASELINE
from jetanvil_registry.migration import migrate
from jetanvil_registry.migration.graph import Graph
from jetanvil_registry.migration.legacy import check_legacy
from jetanvil_registry.migration.tables import map_archive, map_pytorch
from jetanvil_registry.structure import parse_json


@pytest.fixture
def legacy():
    return parse_json(BASELINE.read_bytes())


def tables(legacy):
    digest = sha256(json.dumps(legacy).encode()).hexdigest()
    graph = Graph(legacy, digest)
    map_archive(graph, legacy)
    map_pytorch(graph, legacy)
    return graph.finish()


@pytest.mark.parametrize(("key", "bad"), [
    ("schema", True), ("schema", 2), ("generated", "2026-13-40T00:00:00Z"),
    ("sources", {}), ("apt_suite", "r36"), ("common_arm64", []),
    ("local_sw", None), ("orin_nano", [None]), ("pytorch_all", [{}]),
])
def test_invalid_collector_shape_is_rejected(legacy, key, bad):
    legacy[key] = bad
    with pytest.raises(ValueError, match="/" + key):
        check_legacy(legacy)


def test_missing_keys_are_not_silently_treated_as_nulls(legacy):
    del legacy["pytorch_all"][0]["torch"]
    with pytest.raises(ValueError, match="/pytorch_all/0.*torch"):
        check_legacy(legacy)


def test_swapped_upstream_sources_are_rejected(legacy):
    src = legacy["sources"]
    src["archive"], src["torch"] = src["torch"], src["archive"]
    with pytest.raises(ValueError, match="/sources/.*?/url"):
        check_legacy(legacy)


def test_repeated_fact_merges_row_proofs_without_duplicate_edge(legacy):
    legacy["orin_nano"].append(deepcopy(legacy["orin_nano"][2]))
    legacy["pytorch_all"].append(deepcopy(legacy["pytorch_all"][37]))
    graph = tables(legacy)
    assert len(graph["releases"]) == 15
    assert len(graph["distributions"]) == 64
    for subject in ["release:nvidia:jetpack:6.2.1:ga", "dist:nvidia:pytorch:wheel:23.05"]:
        edge, = [e for e in graph["relations"] if e["subject"] == subject]
        assert len(set(edge["evidenceRefs"])) == 2


def test_ambiguous_build_for_a_label_does_not_use_last_writer(legacy):
    legacy["pytorch_all"].append(dict(legacy["pytorch_all"][37], torch="2.0.1"))
    with pytest.raises(ValueError, match="contradictory records for dist:nvidia:pytorch:wheel:23.05"):
        tables(legacy)


def test_invalid_label_with_no_valid_fragment_remains_unparsed(legacy):
    legacy["pytorch_all"][42]["wheel"] = "24.13"
    graph = tables(legacy)
    issue, = [e for e in graph["evidence"] if e["parseStatus"] != "parsed"]
    assert issue["parseStatus"] == "unparsed"
    assert issue["unparsedFragments"] == ["24.13"]
    assert not any(d["releaseLabel"] == "24.13" for d in graph["distributions"])


def test_unrecognized_preview_never_becomes_ga(legacy):
    legacy["pytorch_all"][31]["jetpack"] = "6.0 Experimental"
    with pytest.raises(ValueError, match="/pytorch_all/31/jetpack"):
        tables(legacy)


@pytest.mark.parametrize("field,value", [
    ("hardware", " , "), ("hardware", "Jetson Orin Nano 8GB"),
    ("l4t", "unknown"), ("jetpack", "5.1.x"),
])
def test_cannot_invent_archive_facts(legacy, field, value):
    legacy["orin_nano"][1][field] = value
    with pytest.raises(ValueError, match=f"/orin_nano/1/{field}"):
        tables(legacy)


def test_unmapped_local_manifest_retains_raw_without_fabricating_devices(legacy):
    pytest.importorskip("apt_pkg")
    manifest = {"file": "manifest.json", "schema": None, "components": [{"id": "local-only"}]}
    legacy["local_sw"].append(manifest)
    data, issues = migrate(json.dumps(legacy).encode())
    proof, = [e for e in data["evidence"] if e["locator"]["pointer"] == "/local_sw/0"]
    assert proof["raw"] == manifest and "upstreamSnapshotRef" not in proof
    assert any(i.path == "/local_sw/0" and i.code == "unparsed" for i in issues)
    assert len(data["hardware"]) == 5 and not data["providers"]
