"""A measured Packages row must agree with the DEB and its normalized selectors."""

import sys
from copy import deepcopy

import pytest

from conftest import ROOT, sample
from jetanvil_registry.enrichment.deb_semantics import check_debs
from jetanvil_registry.structure import parse_json


@pytest.fixture(scope="module")
def snapshot():
    return parse_json((ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json").read_bytes())


@pytest.fixture
def graph(snapshot):
    pytest.importorskip("apt_pkg")
    # The captured perl package has all four predicates and every optional metadata field.
    package = next(a for a in snapshot["artifacts"] if a["packageName"] == "perl")
    evidence = [ev for ev in snapshot["evidence"] if ev["id"] in package["evidenceRefs"]]
    evidence.extend(ev for ev in snapshot["evidence"]
                    if ev["locator"].get("pointer", "").startswith("/indexes/"))
    return deepcopy(dict(snapshot, evidence=evidence, artifacts=[package],
                         relations=[r for r in snapshot["relations"] if r["subject"] == package["id"]]))


def test_whole_capture_including_merged_rows(snapshot):
    pytest.importorskip("apt_pkg")
    assert not check_debs(snapshot)


def test_only_measurement_rows_need_libapt(snapshot, monkeypatch):
    monkeypatch.setitem(sys.modules, "apt_pkg", None)
    assert not check_debs(sample("migration"))
    assert not check_debs(sample("catalog"))
    assert not check_debs(dict(snapshot, sources=[{"id": "unrelated", "kind": "measurement"}],
                               sourceSnapshots=[dict(s, sourceRef="unrelated")
                                                for s in snapshot["sourceSnapshots"]]))
    issues = check_debs(snapshot)
    assert len(issues) == 1 and "python3-apt" in issues[0].message


@pytest.mark.parametrize("key", [
    "name", "packageName", "packageVersion", "architecture", "filename", "multiArch",
    "sizeBytes", "installedSizeBytes", "debProvides", "debReplaces",
])
def test_projected_fields_must_match(graph, key):
    artifact = graph["artifacts"][0]
    artifact[key] = artifact[key] + 1 if key.endswith("Bytes") else "wrong"
    assert [i.path for i in check_debs(graph)] == [f"/artifacts/0/{key}"]


def test_absent_provides_is_not_a_virtual_provider(graph):
    graph["evidence"][0]["raw"].pop("Provides")
    graph["artifacts"][0]["debProvides"] = "libnvinfer10 (= 42)"
    assert [i.path for i in check_debs(graph)] == ["/artifacts/0/debProvides"]


@pytest.mark.parametrize("predicate", ["depends_on", "pre_depends_on", "conflicts_with", "breaks"])
@pytest.mark.parametrize("change", ["raw", "groups", "evidence", "missing", "duplicate"])
def test_each_declaration_is_checked_against_its_own_row(graph, predicate, change):
    edges = graph["relations"]
    edge = next(e for e in edges if e["predicate"] == predicate)
    if change == "raw":
        edge["object"]["raw"] = "wrong"
    elif change == "groups":
        edge["object"]["groups"][0]["anyOf"][0]["packageName"] = "wrong"
    elif change == "evidence":
        edge["evidenceRefs"] = [graph["evidence"][1]["id"]]
    elif change == "missing":
        edges.remove(edge)
    else:
        edges.append(deepcopy(edge))
    assert [i.code for i in check_debs(graph)] == ["deb-expression"]


@pytest.mark.parametrize("value", [None, True, 42, [], {}, {"Package": []}])
def test_untyped_raw_json_cannot_raise(graph, value):
    graph["evidence"][0]["raw"] = value
    assert [i.path for i in check_debs(graph)] == ["/evidence/0/raw"]


@pytest.mark.parametrize("field,value", [
    ("Size", True), ("Size", "1" * 5000), ("Installed-Size", "10.0"), ("Size", "-1"),
    ("Depends", []), ("Depends", "foo ("), ("Pre-Depends", "foo |"), ("Conflicts", "foo | bar"),
    ("Provides", None), ("Breaks", "foo\x00bar"), ("SHA256", "a" * 64), ("_index", "wrong"),
])
def test_malformed_or_unrelated_packages_fields(graph, field, value):
    graph["evidence"][0]["raw"][field] = value
    assert "deb-evidence" in {i.code for i in check_debs(graph)}


@pytest.mark.parametrize("change", ["owner", "reused", "subject", "upstream", "index", "partial"])
def test_row_must_bind_one_deb_and_its_index(graph, change):
    proof = graph["evidence"][0]
    if change == "owner":
        graph["artifacts"][0]["evidenceRefs"] = ["another"]
    elif change == "reused":
        graph["artifacts"].append(dict(graph["artifacts"][0], id="another"))
    elif change == "subject":
        graph["relations"][0]["subject"] = "another"
    elif change == "upstream":
        proof["upstreamSnapshotRef"] = "another"
    elif change == "index":
        graph["repositoryIndexes"] = []
    else:
        proof["parseStatus"] = "partial"
    assert "deb-evidence" in {i.code for i in check_debs(graph)}
