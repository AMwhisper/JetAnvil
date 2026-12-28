"""The production CLI must reproduce the checked-in snapshot and fail closed."""

import json
from pathlib import Path

import pytest

from jetanvil_registry.cli import main
from jetanvil_registry.migration import migrate, serialize
from jetanvil_registry.migration.benchmark import check_expected, measure
from jetanvil_registry.structure import parse_json

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / "data/baseline/registry-0.1"
RAW = (BASE / "registry.json").read_bytes()
EXPECTED = BASE / "expected.json"
SNAPSHOT = ROOT / "data/snapshots/registry-v2.json"
COMMAND = ["migrate", str(BASE / "registry.json"), "--expect", str(EXPECTED)]


def test_graph_matches_the_frozen_benchmark_and_p21_excerpt():
    graph, issues = migrate(RAW)
    assert [(i.code, i.path) for i in issues] == [("partial", "/pytorch_all/42/wheel")]
    assert measure(graph, RAW) == parse_json(EXPECTED.read_bytes())
    assert serialize(graph) == SNAPSHOT.read_bytes()
    excerpt = parse_json((ROOT / "fixtures/registry/valid/migration.json").read_bytes())
    for collection, rows in excerpt.items():
        if not isinstance(rows, list):
            continue
        by_id = {record["id"]: record for record in graph[collection]}
        for row in rows:
            migrated = by_id[row["id"]]
            for key, value in row.items():
                if key == "evidenceRefs":
                    assert set(value) <= set(migrated[key])
                else:
                    assert migrated[key] == value
    referenced = {ref for rows in graph.values() if isinstance(rows, list)
                  for row in rows for ref in row.get("evidenceRefs", [])}
    assert referenced == {item["id"] for item in graph["evidence"]}


def test_checked_generation_and_read_only_comparison(tmp_path, capsys):
    path = tmp_path / "nested/snapshot.json"
    assert main([*COMMAND, "--out", str(path)]) == 0
    output = capsys.readouterr()
    assert "benchmark matched" in output.out
    assert "/pytorch_all/42/wheel" in output.err and "22,10" in output.err
    assert path.read_bytes() == SNAPSHOT.read_bytes()
    inode = path.stat().st_ino
    assert main([*COMMAND, "--out", str(path)]) == 0
    assert main([*COMMAND, "--check", str(path)]) == 0
    assert path.stat().st_ino == inode
    path.write_bytes(b"modified")
    assert main([*COMMAND, "--check", str(path)]) == 1
    assert path.read_bytes() == b"modified"


def test_failed_benchmark_leaves_previous_file_intact(tmp_path, capsys):
    expected = parse_json(EXPECTED.read_bytes())
    expected["apt"]["Depends"]["atoms"] -= 1
    wrong = tmp_path / "expected.json"
    wrong.write_text(json.dumps(expected))
    out = tmp_path / "release.json"
    previous = (ROOT / "fixtures/registry/valid/empty.json").read_bytes()
    out.write_bytes(previous)
    assert main([*COMMAND[:2], "--expect", str(wrong), "--out", str(out)]) == 1
    assert "/apt/Depends/atoms" in capsys.readouterr().err
    assert out.read_bytes() == previous


def test_unrelated_data_and_input_are_never_replaced(tmp_path):
    source = tmp_path / "legacy.json"
    source.write_bytes(RAW)
    assert main(["migrate", str(source), "--out", str(source)]) == 1
    assert source.read_bytes() == RAW
    other = tmp_path / "other.json"
    other.write_text('{"schemaVersion": 2, "settings": {}}')
    assert main([*COMMAND, "--out", str(other)]) == 1
    assert other.read_text() == '{"schemaVersion": 2, "settings": {}}'


def test_interrupted_atomic_replacement_removes_temporary_file(tmp_path, monkeypatch):
    target = tmp_path / "registry.json"
    previous = (ROOT / "fixtures/registry/valid/empty.json").read_bytes()
    target.write_bytes(previous)

    def fail_replace(*_args):
        raise OSError("simulated failure")

    monkeypatch.setattr("jetanvil_registry.cli.os.replace", fail_replace)
    assert main([*COMMAND, "--out", str(target)]) == 2
    assert target.read_bytes() == previous
    assert list(tmp_path.iterdir()) == [target]


@pytest.mark.parametrize("expected", [{"schema": True}, {"schema": 1, "extra": 2}, {}])
def test_frozen_metrics_are_exact(expected):
    with pytest.raises(ValueError, match="benchmark"):
        check_expected({"schema": 1}, expected)
