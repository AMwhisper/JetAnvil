"""Behavior of candidate collection independent of live repositories."""

from hashlib import sha256

import pytest

from jetanvil_registry.enrichment.candidates import coverage, select_rows

pytest.importorskip("apt_pkg")


def _package(name, version="1", index="common", arch="arm64", **extra):
    digest = sha256(f"{index}/{name}/{version}/{arch}".encode()).hexdigest()
    return {"Package": name, "Version": version, "Architecture": arch,
            "SHA256": digest, "_index": index, **extra}


def test_all_matching_alternatives_are_collected_even_through_cycles():
    root = _package("root", Depends="native | virtual | absent", **{"Pre-Depends": "base"})
    base = _package("base", index="jammy-main", arch="all")
    native = _package("native", Depends="root")
    other = _package("other", Provides="virtual", Depends="another")
    another = _package("another", index="jammy-universe")
    rows = [root, native, base, another, native.copy(), other, _package("unused")]
    roots = {root["SHA256"]}
    expected = [native, other, root, base, another]
    assert select_rows(rows, roots) == expected
    assert select_rows(list(reversed(rows)), roots) == expected
    info = coverage(rows, roots)
    assert (info["groups"], info["atoms"], info["missingGroups"]) == (2, 4, [])
    assert info["missingNames"] == ["absent"]
    assert info["virtualMatches"] == [
        {"name": "virtual", "package": "other", "sha256": other["SHA256"], "version": ""}
    ]


def test_debian_versions_and_provided_versions_have_separate_meanings():
    root = _package("root", Depends="runtime (>= 2:1.0), parser (<< 1.0)")
    provider = _package("provider", Provides="runtime (= 2:1.0)")
    parser = _package("parser", "1.0~rc1")
    rows = [root, _package("runtime", "100.0"), _package("noversion", "5:1", Provides="runtime"),
            _package("parser", "1.0"), provider, parser]
    assert select_rows(rows, {root["SHA256"]}) == [parser, provider, root]


def test_roots_and_candidates_are_specific_to_jetpack_621():
    root = _package("root", Depends="nvidia-l4t-core, nvidia-l4t-kernel, nvidia-l4t-cudadebuggingsupport")
    active = _package("nvidia-l4t-core", "36.4.4-20250616085344", index="t234")
    future = _package("nvidia-l4t-core", "36.4.7-20250918154033", index="t234")
    kernel = _package("nvidia-l4t-kernel", "5.15.148-tegra-36.4.4-20250616085344", index="t234")
    debugging = _package("nvidia-l4t-cudadebuggingsupport", "12.6-34622040.0")
    rows = [active, future, kernel, root, debugging]
    assert select_rows(rows, {root["SHA256"]}) == [debugging, root, active, kernel]
    with pytest.raises(ValueError, match="out-of-scope"):
        select_rows(rows, {future["SHA256"]})


def test_multiarch_qualifiers_and_foreign_binaries():
    root = _package("root", Depends="python3:any, tool:arm64, native:native")
    allowed = _package("python3", **{"Multi-Arch": "allowed"})
    host = _package("tool", arch="amd64")
    rows = [root, _package("python3", "2"), host, _package("native")]
    info = coverage(rows, {root["SHA256"]})
    assert info["missingNames"] == ["tool"]
    assert [gap["alternatives"] for gap in info["missingGroups"]] == [["python3:any"], ["tool:arm64"]]
    tool = _package("tool")
    assert select_rows(rows + [allowed, tool], {root["SHA256"]}) == [rows[-1], allowed, root, tool]


def test_version_mismatch_is_not_a_missing_name():
    root = _package("root", **{"Pre-Depends": "core (>> 4) | no-such-package"})
    rows = [root, _package("core", "4")]
    info = coverage(rows, {root["SHA256"]})
    assert info["missingNames"] == ["no-such-package"]
    assert info["missingGroups"] == [{
        "subject": root["SHA256"], "package": "root", "field": "Pre-Depends", "group": 0,
        "alternatives": ["core (>> 4)", "no-such-package"],
    }]
    with pytest.raises(ValueError, match="root/Pre-Depends"):
        select_rows(rows, {root["SHA256"]})


@pytest.mark.parametrize("invalid", [
    {"Depends": "other |"}, {"Provides": "bad | good"}, {"Provides": "virtual (>= 1)"},
])
def test_invalid_control_fields_fail_closed(invalid):
    root = _package("root", **invalid)
    with pytest.raises(ValueError):
        select_rows([root, _package("other")], {root["SHA256"]})


def test_one_hash_cannot_carry_conflicting_metadata():
    row = _package("root")
    with pytest.raises(ValueError, match="conflicting index rows"):
        select_rows([row, dict(row, Depends="bad")], {row["SHA256"]})
