from hashlib import sha256

import pytest

from conftest import ROOT
from jetanvil_registry.cli import main
from jetanvil_registry.compatibility import _project, compatibility
from jetanvil_registry.structure import parse_json

PARENT = ROOT / "data/snapshots/registry-v2-jetpack-6.2.1.json"
PROFILE = ROOT / "data/enrichment/jetpack.json"
CATALOG = ROOT / "data/snapshots/jetpack.json"
COMMAND = ["compatibility", str(PARENT), "--profile", str(PROFILE)]


@pytest.fixture(scope="module")
def graph():
    return parse_json(PARENT.read_bytes())


def test_complete_projection(graph):
    generated = compatibility(PARENT.read_bytes(), PROFILE.read_bytes())
    assert generated == CATALOG.read_bytes()
    catalog = parse_json(generated)
    assert catalog["parentSnapshotId"] == graph["metadata"]["snapshotId"]
    rows = catalog["releases"]
    assert len(rows) == len({r["l4t"] for r in rows}) == 19
    assert all("jetson-orin-nano-series" in r["hardware"] for r in rows)
    assert all(set(r) == {"jetpack", "channel", "l4t", "hardware", "ubuntu", "components", "source"}
               for r in rows)
    mapped = {(r["jetpack"], r["channel"], r["l4t"]): set(r["hardware"]) for r in rows}
    for edge in graph["relations"]:
        if edge["predicate"] == "targets_platform":
            version, channel = edge["subject"].split(":")[-2:]
            key = (version, channel, edge["object"]["ref"].split(":")[-1])
            assert mapped.pop(key) == {hw.split(":")[-1] for hw in edge["scope"]["hardwareRefs"]}
    assert set(mapped) == {("5.1.5", "ga", "35.6.2"), ("7.2", "ga", "39.2"),
                           ("7.2.1", "ga", "39.2.1"), ("7.2.2", "ga", "39.2.2")}


def test_channels_multiple_bsps_and_sdk_boundaries():
    by_l4t = {r["l4t"]: r for r in parse_json(CATALOG.read_bytes())["releases"]}
    assert by_l4t["35.6.1"]["jetpack"] == by_l4t["35.6.2"]["jetpack"] == "5.1.5"
    assert by_l4t["36.2"]["jetpack"] == by_l4t["36.3"]["jetpack"] == "6.0"
    assert by_l4t["36.2"]["channel"] == "dp"
    assert by_l4t["36.3"]["channel"] == "ga"
    for l4t, ubuntu, cuda, trt, cudnn in [
        ("35.3.1", "20.04", "11.4", "8.5", "8.6"),
        ("36.3", "22.04", "12.2", "8.6", "8.9"),
        ("36.4.4", "22.04", "12.6", "10.3", "9.3"),
        ("39.2.1", "24.04", "13.2", "10.16", "9.20"),
        ("39.2.2", "24.04", "13.2", "11.4", "9.20"),
    ]:
        assert by_l4t[l4t]["ubuntu"] == ubuntu
        assert by_l4t[l4t]["components"] == {"cuda": cuda, "tensorrt": trt, "cudnn": cudnn}
    assert all(r["jetpack"] not in {"7.0", "7.1"} for r in by_l4t.values())
    assert "jetson-agx-xavier-series" not in by_l4t["39.2.2"]["hardware"]


@pytest.mark.parametrize("change_parent", [True, False])
def test_pinned_inputs(change_parent):
    parent, profile = PARENT.read_bytes(), PROFILE.read_bytes()
    with pytest.raises(ValueError, match="SHA256"):
        compatibility(parent + b" " if change_parent else parent, profile if change_parent else profile + b" ")


def test_review_rejects_inconsistencies(graph):
    profile = parse_json(PROFILE.read_bytes())
    profile["additionalPlatforms"].append(profile["additionalPlatforms"][0])
    with pytest.raises(ValueError, match="duplicate platform"):
        _project(graph, profile)
    profile["additionalPlatforms"].pop()
    profile["additionalPlatforms"][0]["hardware"].append("unknown")
    with pytest.raises(ValueError, match="hardware scope"):
        _project(graph, profile)
    profile["additionalPlatforms"][0]["hardware"].pop()
    del profile["stacks"][1]["sources"]["6.0:dp"]
    with pytest.raises(ValueError, match="missing stack"):
        _project(graph, profile)


def test_check_and_write(tmp_path):
    target = tmp_path / "dist/jetpack.json"
    assert main([*COMMAND, "--out", str(target)]) == 0
    assert target.read_bytes() == CATALOG.read_bytes()
    assert main([*COMMAND, "--check", str(target)]) == 0
    target.write_bytes(b"{}")
    assert main([*COMMAND, "--check", str(target)]) == 1
    assert main([*COMMAND, "--out", str(target)]) == 1
    assert target.read_bytes() == b"{}"
    link = tmp_path / "link"
    link.symlink_to(target)
    assert main([*COMMAND, "--out", str(link)]) == 1
    assert link.is_symlink() and target.read_bytes() == b"{}"
    previous = tmp_path / "parent.json"
    previous.write_bytes(PARENT.read_bytes())
    assert main([*COMMAND, "--out", str(previous)]) == 1
    assert sha256(previous.read_bytes()).digest() == sha256(PARENT.read_bytes()).digest()
