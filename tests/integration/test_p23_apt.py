"""Reconcile the checked-in APT graph without calling the capture or projection code."""

from collections import defaultdict
from hashlib import sha256
from pathlib import Path

import apt_pkg
import pytest

from jetanvil_registry.structure import parse_json

DATA = Path(__file__).resolve().parents[2] / "data"
BASE = parse_json((DATA / "baseline/registry-0.1/registry.json").read_bytes())["common_arm64"]
CAPTURE = DATA / "enrichment/jetpack-6.2.1/capture.json"
SNAPSHOT = DATA / "snapshots/registry-v2-jetpack-6.2.1.json"
INDEX_DIGESTS = {
    "common": "1624dba6de6fb5bd7a0d8d79c128a8dc5021999ffbc0b141816b91571d55f3d8",
    "t234": "57503d930313e8d94facd222cea6819543a597bbd35d97ef834fdf505d61ce23",
    "jammy-main": "b80d1f097198f4a2d80f84db0252263d902051a695040acbc085f033048bc9bb",
    "jammy-universe": "23c1928b7ec0f6a3e396f48f43b6995bdd01a71dd843a6cc89aada0bdaba485d",
}
FIELDS = {"Depends": "depends_on", "Pre-Depends": "pre_depends_on",
          "Conflicts": "conflicts_with", "Breaks": "breaks"}


@pytest.fixture(scope="module")
def capture():
    apt_pkg.init()
    return parse_json(CAPTURE.read_bytes())


@pytest.fixture(scope="module")
def graph():
    return parse_json(SNAPSHOT.read_bytes())


def test_indexes_artifacts_and_sizes(graph, capture):
    rows = capture["rows"]
    artifacts = {a["digests"]["sha256"]: a for a in graph["artifacts"]}
    assert len(artifacts) == len(rows) == len(graph["artifacts"])
    assert set(artifacts) == {row["SHA256"] for row in rows}
    for old in BASE:
        actual = next(row for row in rows if row["SHA256"] == old["SHA256"])
        assert old.items() <= actual.items()
    snapshots = {s["id"]: s for s in graph["sourceSnapshots"]}
    indexes = {i["id"]: snapshots[i["snapshotRef"]]["sha256"] for i in graph["repositoryIndexes"]}
    assert len(indexes) == 4 and set(indexes.values()) == set(INDEX_DIGESTS.values())
    assert {k: item["sha256"] for k, item in capture["indexes"].items()} == INDEX_DIGESTS
    for index in graph["repositoryIndexes"]:
        assert index["architecture"] == "arm64" and index["coverage"] == "partial"
        assert index["id"].endswith(":sha256:" + indexes[index["id"]])
    links = [r for r in graph["relations"] if r["predicate"] == "listed_in"]
    listed = {r["subject"]: indexes[r["object"]["ref"]] for r in links}
    assert len(links) == len(listed) == len(rows)
    proof_file = sha256(CAPTURE.read_bytes()).hexdigest()
    proofs = {e["id"]: e for e in graph["evidence"]
              if snapshots[e["snapshotRef"]]["sha256"] == proof_file}
    for position, row in enumerate(rows):
        package = artifacts[row["SHA256"]]
        assert package["id"] == "deb:sha256:" + row["SHA256"]
        assert listed[package["id"]] == INDEX_DIGESTS[row["_index"]]
        assert any(proofs[key]["raw"] == row and proofs[key]["locator"]["pointer"] == f"/rows/{position}"
                   for key in package["evidenceRefs"] if key in proofs)
        assert package["format"] == "deb"
        assert package["packageName"] == row["Package"]
        assert package["packageVersion"] == row["Version"]
        assert package["architecture"] == row["Architecture"] in {"arm64", "all"}
        assert package["filename"] == row["Filename"]
        assert package.get("multiArch") == row.get("Multi-Arch")
        assert package.get("debProvides") == row.get("Provides")
        assert package.get("debReplaces") == row.get("Replaces")
        assert package["sizeBytes"] == int(row["Size"])
        if "Installed-Size" in row:
            assert package["installedSizeBytes"] == int(row["Installed-Size"]) * 1024
        else:
            assert "installedSizeBytes" not in package
        if row["Package"].startswith("nvidia-l4t-") and row["Package"] != "nvidia-l4t-cudadebuggingsupport":
            assert row["Version"] == "36.4.4-20250616085344"


def _atom(selector):
    package = selector["packageName"]
    if "architecture" in selector:
        package += ":" + selector["architecture"]
    op = selector.get("operator", "")
    return package, selector.get("version", ""), {"<<": "<", ">>": ">"}.get(op, op)


@pytest.mark.parametrize("field", FIELDS)
def test_normalized_relations_round_trip_to_libapt(graph, capture, field):
    edges = [r for r in graph["relations"] if r["predicate"] == FIELDS[field]]
    by_subject = {r["subject"]: r for r in edges}
    source = {"deb:sha256:" + row["SHA256"]: row[field] for row in capture["rows"] if field in row}
    assert len(edges) == len(by_subject) > 0
    assert source.keys() == by_subject.keys()
    for subject, raw in source.items():
        expr = by_subject[subject]["object"]
        assert expr["kind"] == "deb" and expr["raw"] == raw
        groups = [[_atom(item) for item in group["anyOf"]] for group in expr["groups"]]
        assert groups == apt_pkg.parse_depends(raw, False, "arm64")


def _offer_map(rows):
    result = defaultdict(list)
    for row in rows:
        result[row["Package"]].append((row, row["Version"]))
        for provides in apt_pkg.parse_depends(row.get("Provides", ""), False, "arm64"):
            (name, version, _), = provides
            result[name].append((row, version))
    return result


def _matches(offers, group):
    for name, version, op in group:
        base, _, qualifier = name.partition(":")
        assert qualifier in ("", "any", "arm64", "native")
        for row, available in offers.get(base, []):
            if qualifier == "any" and row.get("Multi-Arch") != "allowed":
                continue
            if not op or (available and apt_pkg.check_dep(available, op, version)):
                yield row["SHA256"]


def test_original_gap_and_full_transitive_coverage(capture):
    rows = capture["rows"]
    original = _offer_map(BASE)
    offers = _offer_map(rows)
    groups = [group for row in BASE for group in apt_pkg.parse_depends(row.get("Depends", ""), False, "arm64")]
    assert len(groups) == 163
    targets = {name for group in groups for name, _, _ in group}
    assert len(targets - original.keys()) == 57
    assert sum(not any(_matches(original, group)) for group in groups) == 77
    assert len(targets - offers.keys()) == 25
    assert all(any(_matches(offers, group)) for group in groups)
    (owner, declared), = offers["libcudart.so.12-dev"]
    assert (owner["Package"], declared) == ("cuda-cudart-dev-12-6", "12.6.68")
    assert "libnvonnxparsers10" not in original and "libnvonnxparsers10" in offers

    # Traverse all alternatives, not just the first one that satisfies each group.
    by_digest = {row["SHA256"]: row for row in rows}
    pending = {row["SHA256"] for row in BASE}
    pending.update(item["packageSha256"] for item in capture["inspections"].values())
    visited = set()
    while pending:
        digest = pending.pop()
        visited.add(digest)
        row = by_digest[digest]
        for field in ("Depends", "Pre-Depends"):
            for group in apt_pkg.parse_depends(row.get(field, ""), False, "arm64"):
                candidates = set(_matches(offers, group))
                assert candidates, (row["Package"], field, group)
                pending.update(candidates - visited)
    assert visited == by_digest.keys()
