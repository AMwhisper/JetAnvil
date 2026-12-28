"""Frozen migration expectations, independent of the future v2 producer."""

import re
from collections import Counter
from hashlib import sha256
from pathlib import Path

from jetanvil_registry.identity import record_id
from jetanvil_registry.semantics import validate
from jetanvil_registry.structure import parse_json, validator

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / "data/baseline/registry-0.1"
RAW = (BASE / "registry.json").read_bytes()
LEGACY = parse_json(RAW)
EXPECTED = parse_json((BASE / "expected.json").read_bytes())
EXCERPT = parse_json((ROOT / "fixtures/registry/valid/migration.json").read_bytes())
ARCHIVE = LEGACY["orin_nano"]
TORCH = LEGACY["pytorch_all"]


def test_preserved_bytes_and_table_counts():
    for line in (BASE / "SHA256SUMS").read_text().splitlines():
        digest, filename = line.split()
        assert sha256((BASE / filename).read_bytes()).hexdigest() == digest
    assert sha256(RAW).hexdigest() == EXPECTED["sha256"]
    assert len(RAW) == EXPECTED["bytes"]
    assert LEGACY["schema"] == EXPECTED["schema"]
    assert LEGACY["generated"] == EXPECTED["generated"]
    rows = {key: len(LEGACY[key]) for key in ("orin_nano", "pytorch_all", "common_arm64", "local_sw")}
    assert dict(rows, total=sum(rows.values())) == EXPECTED["rows"]


def _release_key(raw):
    version, _, suffix = raw.partition(" ")
    return version, {"": "ga", "DP": "dp", "Developer Preview": "dp"}[suffix]


def _series(row):
    return [item.strip() for item in row["hardware"].split(",") if item.strip()]


def test_archive_scope_stays_row_local():
    triples = {(_release_key(r["jetpack"]), r["l4t"], hw) for r in ARCHIVE for hw in _series(r)}
    assert {
        "releases": len({r for r, _, _ in triples}),
        "platforms": len({p for _, p, _ in triples}),
        "scopedRelations": len({(r, p) for r, p, _ in triples}),
        "hardwareTriples": len(triples),
        "series": Counter(hw for _, _, hw in triples),
    } == EXPECTED["archive"]
    assert sum(row["hardware"].endswith(",") for row in ARCHIVE) == 8
    assert {r for r, _, _ in triples if r[0] == "6.0"} == {("6.0", "dp"), ("6.0", "ga")}
    assert all(len(_series(row)) == (5 if row["jetpack"].startswith("5.") else 3) for row in ARCHIVE)


def test_pytorch_builds_and_channels():
    builds, mentions, rejected = [], [], []
    for index, row in enumerate(TORCH):
        if row["torch"] is not None:
            builds.append(record_id("builds", {
                "softwareRef": "software:pytorch:pytorch", "versionRaw": row["torch"],
            }))
        for channel in ("container", "wheel"):
            raw = row[channel]
            if raw in (None, "-"):
                continue
            for token in raw.split(", "):
                if re.fullmatch(r"[0-9]{2}\.(?:0[1-9]|1[0-2])", token):
                    mentions.append((channel, token))
                else:
                    rejected.append({"pointer": f"/pytorch_all/{index}/{channel}",
                                     "raw": raw, "fragment": token})
    counts = Counter(channel for channel, _ in mentions)
    assert {
        "nonNullVersions": len(builds),
        "distinctBuilds": len(set(builds)),
        "nullVersions": sum(r["torch"] is None for r in TORCH),
        "nullContainers": sum(r["container"] is None for r in TORCH),
        "dashWheels": sum(r["wheel"] == "-" for r in TORCH),
        "containerLabels": counts["container"],
        "wheelLabels": counts["wheel"],
        "distributionMentions": len(mentions),
        "unparsed": rejected,
    } == EXPECTED["pytorch"]
    assert len(set(mentions)) == 64
    assert len({label for _, label in mentions}) == 51
    assert ("wheel", "22.09") in mentions and ("wheel", "22.10") not in mentions
    assert TORCH[0] == {"torch": None, "container": "26.12", "wheel": "-", "jetpack": "7.1"}
    assert {(r["container"], r["jetpack"]) for r in TORCH
            if r["torch"] == "2.8.0a0+5228986c39"} == {("25.05", "6.2"), ("25.06", "6.2")}


def test_exact_and_series_release_selectors_are_distinct():
    selector = validator().evolve(schema={"$ref": "#/$defs/ReleaseSelector"})
    keys = Counter(_release_key(r["jetpack"]) for r in TORCH)
    assert keys["6.0", "dp"] == 5 and keys["6.0", "ga"] == 4
    assert keys["6.2", "ga"] == 5 and keys["6.2.1", "ga"] == 0
    for version, channel in keys:
        selector.validate({"kind": "releaseSelector", "vendor": "nvidia", "product": "jetpack",
                           "version": version, "channel": channel,
                           "match": "series" if version.endswith(".x") else "exact"})


def test_excerpt_evidence_preserves_sources_and_anomaly():
    assert validate(EXCERPT, materials={"source:jetanvil:registry-0.1": RAW}) == []
    assert all("capturedAt" not in s and s["signatureStatus"] == "unverified"
               for s in EXCERPT["sourceSnapshots"])
    assert not EXCERPT["verifications"]
    partial, = [e for e in EXCERPT["evidence"] if e["parseStatus"] == "partial"]
    assert partial["locator"]["pointer"] == "/pytorch_all/42/wheel"
    assert partial["raw"] == TORCH[42]["wheel"] and partial["unparsedFragments"] == ["22,10"]


def test_jetpack_platform_and_apt_are_separate_claims():
    edge, = [r for r in EXCERPT["relations"] if r["predicate"] == "targets_platform"]
    assert edge["subject"] == "release:nvidia:jetpack:6.2.1:ga"
    assert edge["object"]["ref"] == "platform:nvidia:l4t:36.4.4"
    hardware = {row["id"]: row for row in EXCERPT["hardware"]}
    assert {hardware[key]["name"] for key in edge["scope"]["hardwareRefs"]} == set(_series(ARCHIVE[2]))
    assert all(hw["kind"] == "series" for hw in hardware.values())
    assert EXCERPT["stacks"][0]["definition"]["root"] == {
        "packageName": "nvidia-jetpack", "architecture": "arm64", "packageVersion": "6.2.1+b38",
    }
    assert not any(r["predicate"] == "has_stack" for r in EXCERPT["relations"])


def test_wheel_label_does_not_prove_availability():
    wheel, = [d for d in EXCERPT["distributions"] if d["channel"] == "wheel"]
    assert wheel["buildRef"] == "build:pytorch:pytorch:2.0.0"
    assert wheel["releaseLabel"] == TORCH[37]["wheel"] == "23.05"
    support, = [r for r in EXCERPT["relations"] if r["subject"] == wheel["id"]]
    assert support["predicate"] == "supports"
    assert support["object"]["version"] == TORCH[37]["jetpack"] == "5.1.x"
    assert support["object"]["match"] == "series"
    candidates = [r for r in ARCHIVE if r["jetpack"].startswith("5.1.")]
    assert {r["jetpack"] for r in candidates} == {f"5.1.{n}" for n in range(1, 9)}
    assert all(r["l4t"].startswith("35.") for r in candidates)
    assert {i["suite"] for i in EXCERPT["repositoryIndexes"]} == {"r36.4"}
    container, = [d for d in EXCERPT["distributions"] if d["channel"] == "container"]
    assert container["releaseLabel"] == "26.12" and "buildRef" not in container
    assert {a["format"] for a in EXCERPT["artifacts"]} == {"deb"}
