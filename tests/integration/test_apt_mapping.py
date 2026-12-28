"""Offline 0.1 APT mapping oracles. Requires Ubuntu's python3-apt."""

from collections import Counter
from itertools import product
from pathlib import Path

import apt_pkg
import pytest

from jetanvil_registry.identity import coordinate_id
from jetanvil_registry.structure import parse_json, validator

ROOT = Path(__file__).resolve().parents[2]
BASELINE = ROOT / "data/baseline/registry-0.1"
LEGACY = parse_json((BASELINE / "registry.json").read_bytes())
EXPECTED = parse_json((BASELINE / "expected.json").read_bytes())["apt"]
SAMPLE = parse_json((ROOT / "fixtures/registry/valid/migration.json").read_bytes())
ROWS = LEGACY["common_arm64"]
JP_BUILDS = {"6.2.1+b38", "6.2+b77", "6.1+b123"}
TRT_BUILD = "10.3.0.30-1+cuda12.5"
PREDICATES = {"Depends": "depends_on", "Conflicts": "conflicts_with"}


@pytest.fixture(scope="module", autouse=True)
def apt_parser():
    apt_pkg.init()


def coordinate(row):
    return {"packageName": row["Package"], "architecture": row["Architecture"],
            "packageVersion": row["Version"]}


def expression(raw):
    groups = []
    for group in apt_pkg.parse_depends(raw, False, "arm64"):
        alternatives = []
        for name, version, op in group:
            selector = {"packageName": name}
            if op:
                # libapt returns strict comparisons as single-character operators.
                selector.update(version=version, operator={"<": "<<", ">": ">>"}.get(op, op))
            alternatives.append(selector)
        groups.append({"anyOf": alternatives})
    return {"kind": "deb", "raw": raw, "groups": groups}


def test_coordinates_and_metapackage_roots():
    assert LEGACY["apt_suite"] == EXPECTED["suite"]
    assert len({r["Package"] for r in ROWS}) == EXPECTED["distinctPackages"]
    assert Counter(r["Architecture"] for r in ROWS) == EXPECTED["architectures"]
    assert len({coordinate_id(coordinate(r)) for r in ROWS}) == EXPECTED["coordinates"]
    assert len({r["SHA256"] for r in ROWS}) == EXPECTED["digests"] == len(ROWS)
    coord_schema = validator().evolve(schema={"$ref": "#/$defs/DebCoordinate"})
    digest_schema = validator().evolve(schema={"$ref": "#/$defs/Sha256"})
    for row in ROWS:
        coord_schema.validate(coordinate(row))
        digest_schema.validate(row["SHA256"])
    roles = {"nvidia-jetpack", "nvidia-jetpack-dev", "nvidia-jetpack-runtime"}
    roots = {(r["Package"], r["Version"]) for r in ROWS if r["Package"] in roles}
    assert len(roots) == EXPECTED["stackRoots"]
    assert roots == set(product(roles, JP_BUILDS))


@pytest.mark.parametrize("field", PREDICATES)
def test_all_debian_expressions(field):
    contract = validator().evolve(schema={"$ref": "#/$defs/DebExpression"})
    expressions = [expression(r[field]) for r in ROWS if field in r]
    for obj in expressions:
        contract.validate(obj)
    widths = [[len(g["anyOf"]) for g in obj["groups"]] for obj in expressions]
    histogram = Counter(size for row in widths for size in row)
    assert {
        "fields": len(expressions),
        "groups": sum(histogram.values()),
        "atoms": sum(map(sum, widths)),
        "orGroups": sum(count for size, count in histogram.items() if size > 1),
        "rowsWithOr": sum(max(row) > 1 for row in widths),
    } == EXPECTED[field]
    if field == "Depends":
        assert histogram == {1: 154, 2: 7, 10: 1, 11: 1}
        ops = Counter(a.get("operator") for obj in expressions
                      for g in obj["groups"] for a in g["anyOf"])
        assert ops == {"=": 140, None: 23, ">>": 9, "<<": 9, ">=": 8}


def test_unresolved_names_and_same_name_conflicts_are_valid_selectors():
    names = {r["Package"] for r in ROWS}
    groups = [{a["packageName"] for a in g["anyOf"]}
              for r in ROWS if "Depends" in r for g in expression(r["Depends"])["groups"]]
    targets = set.union(*groups)
    assert len(targets) == 82
    assert len(targets - names) == 57
    assert "libnvonnxparsers10" in targets - names
    assert sum(g.isdisjoint(names) for g in groups) == 77
    conflicts = Counter(r["Package"] for r in ROWS if "Conflicts" in r
                        for g in expression(r["Conflicts"])["groups"]
                        if g["anyOf"] == [{"packageName": r["Package"]}])
    assert conflicts == {"nvidia-cuda-dev": 3, "nvidia-tensorrt-dev": 3}


def test_jetpack_roots_pin_both_profiles_but_share_tensorrt():
    for row in ROWS:
        if row["Package"] == "nvidia-jetpack":
            assert apt_pkg.parse_depends(row["Depends"], False, "arm64") == [
                [("nvidia-jetpack-runtime", row["Version"], "=")],
                [("nvidia-jetpack-dev", row["Version"], "=")],
            ]
    # The same TensorRT dependency cannot identify a unique JetPack release.
    wrappers = {r["Version"]: r for r in ROWS if r["Package"] == "nvidia-tensorrt"}
    assert set(wrappers) == JP_BUILDS
    for row in wrappers.values():
        assert apt_pkg.parse_depends(row["Depends"], False, "arm64") == [
            [("tensorrt-libs", TRT_BUILD, "=")]
        ]
    assert all(edge["predicate"] != "has_stack" for edge in SAMPLE["relations"])


def test_sample_artifacts_and_edges_match_legacy_rows():
    index, = SAMPLE["repositoryIndexes"]
    assert (index["suite"], index["coverage"]) == (EXPECTED["suite"], "partial")
    stack, = SAMPLE["stacks"]
    assert stack["definition"] == {"kind": "metapackage", "root": coordinate(ROWS[30])}
    assert stack["profile"] == "full" and stack["version"] == "6.2.1+b38"
    by_digest = {a["digests"]["sha256"]: a for a in SAMPLE["artifacts"]}
    assert set(by_digest) == {ROWS[i]["SHA256"] for i in (30, 10, 21, 39)}
    evidence = {e["id"]: e for e in SAMPLE["evidence"]}
    for i in (30, 10, 21, 39):
        row = ROWS[i]
        artifact = by_digest[row["SHA256"]]
        assert artifact["id"] == "deb:sha256:" + row["SHA256"]
        assert coordinate_id(artifact) == coordinate_id(coordinate(row))
        assert artifact["filename"] == row["Filename"]
        assert artifact["integrityStatus"] == "declared"
        proof, = artifact["evidenceRefs"]
        assert evidence[proof]["locator"]["pointer"] == f"/common_arm64/{i}"
        assert evidence[proof]["raw"] == row
        edges = [r for r in SAMPLE["relations"] if r["subject"] == artifact["id"]]
        expected = {"listed_in": {"ref": index["id"]}}
        for field, predicate in PREDICATES.items():
            if field in row:
                expected[predicate] = expression(row[field])
        assert len(edges) == len(expected)
        assert {edge["predicate"]: edge["object"] for edge in edges} == expected
        assert all(edge["evidenceRefs"] == [proof] for edge in edges)
