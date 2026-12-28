import pytest

from conftest import CASES, FIXTURES, mutated, sample
from jetanvil_registry.structure import parse_json, validate_structure


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*/*.json")), ids=lambda p: p.name)
def test_sample(path):
    issues = validate_structure(parse_json(path.read_bytes()))
    assert bool(issues) == (path.parent.name == "invalid"), issues


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_shared_cases(case):
    issues = validate_structure(mutated(case))
    assert bool(issues) == (case["error"] == "schema"), issues


@pytest.mark.parametrize("raw", [b'{"a":1,"a":2}', b'NaN', b'Infinity', b'1e999', b'"\xff"'])
def test_strict_json(raw):
    with pytest.raises(ValueError):
        parse_json(raw)


@pytest.mark.parametrize("bad", [2**53, "\ud800"])
def test_canonicalization_domain(bad):
    data = sample("migration")
    data["evidence"][0]["raw"] = bad
    assert validate_structure(data)[0].code == "canonical-json"


def test_errors_locate_the_field():
    data = sample("empty")
    data["metadata"]["generatedAt"] = "invalid"
    assert validate_structure(data)[0].path == "/metadata/generatedAt"
