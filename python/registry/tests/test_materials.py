import hashlib

import pytest

from conftest import BASELINE, FIXTURES, sample
from jetanvil_registry.materials import check_materials


@pytest.mark.parametrize("name,source", [
    ("migration", BASELINE),
    ("catalog", FIXTURES / "catalog-source.json"),
])
def test_bound_and_unbound(name, source):
    data = sample(name)
    ref = data["sources"][0]["id"]
    assert check_materials(data, {ref: source.read_bytes()}) == []
    assert check_materials(data, {}) == []
    assert check_materials(data, {ref: b"other"})[0].code == "source-digest"
    assert check_materials(data, {"source:missing": b""})[0].code == "source-unknown"


@pytest.mark.parametrize("change", ["url", "sha256", "swap", "missing"])
def test_upstream_must_match_source_table(change):
    data = sample("migration")
    if change == "url":
        data["sources"][1]["url"] = "https://example.invalid/"
    elif change == "sha256":
        data["sourceSnapshots"][1]["sha256"] = "f" * 64
    elif change == "swap":
        data["evidence"][0]["upstreamSnapshotRef"] = data["sourceSnapshots"][2]["id"]
    else:
        del data["evidence"][0]["upstreamSnapshotRef"]
    issues = check_materials(data, {data["sources"][0]["id"]: BASELINE.read_bytes()})
    assert [(i.code, i.path) for i in issues] == [("source-upstream", "/evidence/0/upstreamSnapshotRef")]


@pytest.mark.parametrize("pointer,raw,error", [
    ("", {"": [True], "~1": None}, None),
    ("/~01", None, None),
    ("//0", True, None),
    ("//0", 1, "source-value"),
    ("//00", True, "source-pointer"),
    ("//-1", True, "source-pointer"),
    ("//1", None, "source-pointer"),
    ("//0/nested", None, "source-pointer"),
    ("/missing", None, "source-pointer"),
])
def test_pointer_resolution(pointer, raw, error):
    data = sample("catalog")
    document = b'{"":[true],"~1":null}'
    data["sourceSnapshots"][0]["sha256"] = hashlib.sha256(document).hexdigest()
    data["evidence"] = [dict(data["evidence"][0], raw=raw,
                             locator={"kind": "jsonPointer", "pointer": pointer})]
    issues = check_materials(data, {data["sources"][0]["id"]: document})
    assert [i.code for i in issues] == ([error] if error else [])


def test_ambiguous_input_rejected_once_per_revision():
    data = sample("catalog")
    document = b'{"x":1,"x":2}'
    data["sourceSnapshots"][0]["sha256"] = hashlib.sha256(document).hexdigest()
    issues = check_materials(data, {data["sources"][0]["id"]: document})
    assert [i.code for i in issues] == ["source-json"]


def test_only_bound_revision_is_checked():
    data = sample("catalog")
    ref = data["sources"][0]["id"]
    other_bytes = b"{}"
    digest = hashlib.sha256(other_bytes).hexdigest()
    other_id = "snapshot:example:catalog:sha256:" + digest
    data["sourceSnapshots"].append(dict(data["sourceSnapshots"][0], id=other_id, sha256=digest))
    data["evidence"].append(dict(data["evidence"][0], snapshotRef=other_id))
    assert check_materials(data, {ref: (FIXTURES / "catalog-source.json").read_bytes()}) == []
    issues = check_materials(data, {ref: other_bytes})
    assert [(i.code, i.path) for i in issues] == [("source-pointer", "/evidence/2/locator/pointer")]


def test_non_json_baseline_locator_cannot_skip_raw_checks():
    data = sample("migration")
    data["evidence"][0]["locator"] = {"kind": "text", "selector": "row 2"}
    issues = check_materials(data, {data["sources"][0]["id"]: BASELINE.read_bytes()})
    assert [i.code for i in issues] == ["source-pointer"]
