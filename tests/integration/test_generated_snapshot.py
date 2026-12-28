"""Compare the materialized v2 graph with the frozen 0.1 oracle, without the migrator."""

from collections import Counter
from pathlib import Path

import apt_pkg
import pytest

from jetanvil_registry.semantics import validate
from jetanvil_registry.structure import parse_json

DATA = Path(__file__).resolve().parents[2] / "data"
BASE = DATA / "baseline/registry-0.1"
RAW = (BASE / "registry.json").read_bytes()
LEGACY = parse_json(RAW)
EXPECTED = parse_json((BASE / "expected.json").read_bytes())
ORIGINS = {"orin_nano": "archive", "pytorch_all": "torch", "common_arm64": "apt"}
DEBIAN = {"Depends": "depends_on", "Conflicts": "conflicts_with"}


@pytest.fixture(scope="module")
def graph():
    return parse_json((DATA / "snapshots/registry-v2.json").read_bytes())


@pytest.fixture(scope="module")
def proofs(graph):
    by_pointer = {e["locator"]["pointer"]: e for e in graph["evidence"]}
    assert len(by_pointer) == len(graph["evidence"])
    return by_pointer


def test_original_bytes_and_all_row_proofs(graph, proofs):
    assert validate(graph, materials={"source:jetanvil:registry-0.1": RAW}) == []
    assert len(RAW) == EXPECTED["bytes"]
    assert (LEGACY["schema"], LEGACY["generated"]) == (EXPECTED["schema"], EXPECTED["generated"])
    revisions = {s["sourceRef"]: s for s in graph["sourceSnapshots"]}
    assert len(graph["sources"]) == len(graph["sourceSnapshots"]) == len(revisions) == 4
    assert all("capturedAt" not in s and s["signatureStatus"] == "unverified" for s in revisions.values())
    baseline = revisions["source:jetanvil:registry-0.1"]
    assert baseline["sha256"] == EXPECTED["sha256"]
    assert all(e["snapshotRef"] == baseline["id"] for e in proofs.values())
    counts = {table: sum(p.startswith(f"/{table}/") and p.count("/") == 2 for p in proofs)
              for table in (*ORIGINS, "local_sw")}
    assert dict(counts, total=sum(counts.values())) == EXPECTED["rows"]
    for table, source in ORIGINS.items():
        for i, row in enumerate(LEGACY[table]):
            proof = proofs[f"/{table}/{i}"]
            assert proof["raw"] == row
            assert proof["upstreamSnapshotRef"] == revisions[f"source:nvidia:{source}"]["id"]


def test_only_claims_supported_by_the_three_tables(graph):
    assert not graph["verifications"] and not graph["capabilities"] and not graph["providers"]
    assert Counter(e["predicate"] for e in graph["relations"]) == {
        "targets_platform": EXPECTED["archive"]["scopedRelations"],
        "supports": EXPECTED["pytorch"]["distributionMentions"],
        "listed_in": EXPECTED["apt"]["digests"],
        **{predicate: EXPECTED["apt"][field]["fields"] for field, predicate in DEBIAN.items()},
    }
    for edge in graph["relations"]:
        assert edge["basis"] == ("observed" if edge["predicate"] == "listed_in" else "declared")


def test_archive_each_series_is_scoped_to_its_original_row(graph, proofs):
    hardware = {h["id"]: h for h in graph["hardware"]}
    releases = {r["id"]: r for r in graph["releases"]}
    platforms = {p["id"]: p for p in graph["platforms"]}
    edges = {e["subject"]: e for e in graph["relations"] if e["predicate"] == "targets_platform"}
    series = Counter()
    assert len(hardware) == len(EXPECTED["archive"]["series"])
    for i, row in enumerate(LEGACY["orin_nano"]):
        version, _, suffix = row["jetpack"].partition(" ")
        release = releases[f"release:nvidia:jetpack:{version}:{'dp' if suffix else 'ga'}"]
        platform = platforms["platform:nvidia:l4t:" + row["l4t"]]
        edge = edges[release["id"]]
        proof = proofs[f"/orin_nano/{i}"]["id"]
        assert release["evidenceRefs"] == platform["evidenceRefs"] == edge["evidenceRefs"] == [proof]
        assert edge["object"] == {"ref": platform["id"]}
        scoped = [hardware[key] for key in edge["scope"]["hardwareRefs"]]
        assert [h["name"] for h in scoped] == [s.strip() for s in row["hardware"].split(",") if s.strip()]
        assert all(h["kind"] == "series" and proof in h["evidenceRefs"] for h in scoped)
        series.update(h["name"] for h in scoped)
    assert {
        "releases": len(releases), "platforms": len(platforms), "scopedRelations": len(edges),
        "hardwareTriples": sum(series.values()), "series": series,
    } == EXPECTED["archive"]


def test_torch_builds_labels_and_exact_or_series_claims(graph, proofs):
    software, = graph["software"]
    assert software["id"] == "software:pytorch:pytorch"
    builds = {b["versionRaw"]: b for b in graph["builds"]}
    labels = {(d["channel"], d["releaseLabel"]): d for d in graph["distributions"]}
    support = {e["subject"]: e for e in graph["relations"] if e["predicate"] == "supports"}
    assert len(labels) == len(graph["distributions"]) == len(support)
    assert len(builds) == len(graph["builds"])
    rows = [proofs[f"/pytorch_all/{i}"] for i in range(len(LEGACY["pytorch_all"]))]
    bad = {(e["pointer"], e["fragment"]) for e in EXPECTED["pytorch"]["unparsed"]}
    for i, proof in enumerate(rows):
        row = proof["raw"]
        build = builds[row["torch"]] if row["torch"] is not None else None
        if build:
            assert build["softwareRef"] == software["id"] and proof["id"] in build["evidenceRefs"]
        version, _, suffix = row["jetpack"].partition(" ")
        for channel in ("container", "wheel"):
            if row[channel] in (None, "-"):
                continue
            for label in row[channel].split(", "):
                if (f"/pytorch_all/{i}/{channel}", label) in bad:
                    continue
                dist = labels[channel, label]
                assert dist["softwareRef"] == software["id"] and dist["publisher"] == "nvidia"
                assert dist.get("buildRef") == (build["id"] if build else None)
                edge = support[dist["id"]]
                assert proof["id"] in dist["evidenceRefs"] and proof["id"] in edge["evidenceRefs"]
                assert edge["object"] == {
                    "kind": "releaseSelector", "vendor": "nvidia", "product": "jetpack",
                    "version": version, "channel": "dp" if suffix else "ga",
                    "match": "series" if version.endswith(".x") else "exact",
                }
    channels = Counter(channel for channel, _ in labels)
    assert {
        "nonNullVersions": sum(len(b["evidenceRefs"]) for b in builds.values()),
        "distinctBuilds": len(builds), "nullVersions": sum(e["raw"]["torch"] is None for e in rows),
        "nullContainers": sum(e["raw"]["container"] is None for e in rows),
        "dashWheels": sum(e["raw"]["wheel"] == "-" for e in rows),
        "containerLabels": channels["container"], "wheelLabels": channels["wheel"],
        "distributionMentions": len(labels),
        "unparsed": [{"pointer": p, "raw": e["raw"], "fragment": f} for p, e in proofs.items()
                     if isinstance(e["raw"], str) and e["parseStatus"] == "partial"
                     for f in e["unparsedFragments"]],
    } == EXPECTED["pytorch"]


def test_deb_artifacts_and_stack_roots(graph, proofs):
    repo, = graph["repositories"]
    index, = graph["repositoryIndexes"]
    assert index["repositoryRef"] == repo["id"] == "repo:nvidia:jetson:common"
    assert index["snapshotRef"] == proofs["/sources/apt"]["upstreamSnapshotRef"]
    assert (index["component"], index["architecture"], index["coverage"]) == ("main", "arm64", "partial")
    artifacts = {a["digests"]["sha256"]: a for a in graph["artifacts"]}
    stacks = {(s["profile"], s["version"]): s for s in graph["stacks"]}
    roles = {"nvidia-jetpack": "full", "nvidia-jetpack-dev": "dev", "nvidia-jetpack-runtime": "runtime"}
    listings = {r["subject"]: r for r in graph["relations"] if r["predicate"] == "listed_in"}
    for i, row in enumerate(LEGACY["common_arm64"]):
        proof = proofs[f"/common_arm64/{i}"]["id"]
        artifact = artifacts[row["SHA256"]]
        assert artifact["format"] == "deb" and artifact["integrityStatus"] == "declared"
        assert artifact["filename"] == row["Filename"]
        coordinate = {"packageName": row["Package"], "packageVersion": row["Version"],
                      "architecture": row["Architecture"]}
        assert {k: artifact[k] for k in coordinate} == coordinate
        listing = listings[artifact["id"]]
        assert listing["object"] == {"ref": index["id"]}
        assert listing["evidenceRefs"] == artifact["evidenceRefs"] == [proof]
        if row["Package"] in roles:
            stack = stacks[roles[row["Package"]], row["Version"]]
            assert stack["definition"] == {"kind": "metapackage", "root": coordinate}
            assert stack["evidenceRefs"] == [proof]
    assert {
        "suite": index["suite"], "distinctPackages": len({a["packageName"] for a in artifacts.values()}),
        "coordinates": len({(a["packageName"], a["architecture"], a["packageVersion"])
                            for a in artifacts.values()}),
        "digests": len(artifacts), "architectures": Counter(a["architecture"] for a in artifacts.values()),
        "stackRoots": len(graph["stacks"]),
    } == {k: v for k, v in EXPECTED["apt"].items() if k not in DEBIAN}


def _apt_atom(selector):
    name = selector["packageName"]
    if "architecture" in selector:
        name += ":" + selector["architecture"]
    op = selector.get("operator", "")
    return name, selector.get("version", ""), {"<<": "<", ">>": ">"}.get(op, op)


@pytest.mark.parametrize("field", DEBIAN)
def test_debian_expression_roundtrip(graph, proofs, field):
    apt_pkg.init()
    edges = {r["subject"]: r for r in graph["relations"] if r["predicate"] == DEBIAN[field]}
    widths = []
    for i, row in enumerate(LEGACY["common_arm64"]):
        if field not in row:
            continue
        edge = edges["deb:sha256:" + row["SHA256"]]
        assert edge["evidenceRefs"] == [proofs[f"/common_arm64/{i}"]["id"]]
        obj = edge["object"]
        assert obj["raw"] == row[field]
        # Reverse the v2 operator normalization, preserving the order of alternatives.
        parsed = [[_apt_atom(a) for a in group["anyOf"]] for group in obj["groups"]]
        assert parsed == apt_pkg.parse_depends(row[field], False, "arm64")
        widths.append([len(g) for g in parsed])
    assert {
        "fields": len(edges), "groups": sum(map(len, widths)), "atoms": sum(map(sum, widths)),
        "orGroups": sum(size > 1 for row in widths for size in row),
        "rowsWithOr": sum(max(row) > 1 for row in widths),
    } == EXPECTED["apt"][field]
