"""Exercise the v1 binary index adapter without a live repository or APT cache."""

import sys
from hashlib import sha256

import pytest

from conftest import BASELINE, sample
from jetanvil_registry.migration.debian import _expression, map_debian
from jetanvil_registry.migration.graph import Graph
from jetanvil_registry.structure import parse_json


@pytest.fixture
def legacy_graph():
    raw = BASELINE.read_bytes()
    legacy = parse_json(raw)
    return legacy, Graph(legacy, sha256(raw).hexdigest())


def test_p21_apt_examples_are_preserved(legacy_graph):
    pytest.importorskip("apt_pkg")
    legacy, graph = legacy_graph
    map_debian(graph, legacy)
    actual = graph.finish()
    excerpt = sample("migration")
    subjects = {artifact["id"] for artifact in excerpt["artifacts"]}
    for collection in ("repositories", "repositoryIndexes", "artifacts", "stacks"):
        for entity in excerpt[collection]:
            assert entity in actual[collection]
    for edge in excerpt["relations"]:
        if edge["subject"] in subjects:
            assert edge in actual["relations"]


def test_multiarch_and_debian_operators_survive():
    pytest.importorskip("apt_pkg")
    raw = "libfoo:any (<< 2:1.2+b1) | libbar:arm64 (>> 1.0), tool:native, other"
    assert _expression(raw, "Depends", "/test") == {
        "kind": "deb",
        "raw": raw,
        "groups": [
            {"anyOf": [
                {"packageName": "libfoo", "architecture": "any", "operator": "<<", "version": "2:1.2+b1"},
                {"packageName": "libbar", "architecture": "arm64", "operator": ">>", "version": "1.0"},
            ]},
            {"anyOf": [{"packageName": "tool", "architecture": "native"}]},
            {"anyOf": [{"packageName": "other"}]},
        ],
    }


@pytest.mark.parametrize(("field", "raw"), [
    ("Conflicts", "foo | bar"),
    ("Depends", "foo ("),
    ("Depends", "foo,"),
    ("Depends", "foo, bar |"),
    ("Depends", "foo\x00bar"),
    ("Depends", "foo:any:arm64"),
    ("Depends", "foo (!= 1)"),
])
def test_invalid_dependency_identifies_source_field(legacy_graph, field, raw):
    pytest.importorskip("apt_pkg")
    legacy, graph = legacy_graph
    legacy["common_arm64"][0][field] = raw
    with pytest.raises(ValueError, match=f"/common_arm64/0/{field}"):
        map_debian(graph, legacy)


def test_repository_must_match_suite(legacy_graph):
    legacy, graph = legacy_graph
    legacy["apt_suite"] = "r35.4"
    with pytest.raises(ValueError, match="/sources/apt/url"):
        map_debian(graph, legacy)


def test_reject_non_arm64_package_in_binary_arm64(legacy_graph):
    legacy, graph = legacy_graph
    legacy["common_arm64"][0]["Architecture"] = "amd64"
    with pytest.raises(ValueError, match="/common_arm64/0/Architecture"):
        map_debian(graph, legacy)


def test_malformed_package_reports_legacy_row(legacy_graph):
    legacy, graph = legacy_graph
    legacy["common_arm64"][0]["Package"] = "bad name"
    with pytest.raises(ValueError, match="/common_arm64/0: invalid package coordinate"):
        map_debian(graph, legacy)


def test_missing_python_apt_explains_environment(monkeypatch):
    monkeypatch.setitem(sys.modules, "apt_pkg", None)
    with pytest.raises(ValueError, match="/test/Depends.*python3-apt"):
        _expression("tool", "Depends", "/test/Depends")


def test_duplicate_digest_cannot_change_dependency_declarations(legacy_graph):
    pytest.importorskip("apt_pkg")
    legacy, graph = legacy_graph
    legacy["common_arm64"].append(dict(legacy["common_arm64"][30], Depends="some-package"))
    with pytest.raises(ValueError, match="/common_arm64/48.*conflicting dependency"):
        map_debian(graph, legacy)
