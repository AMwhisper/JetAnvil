from pathlib import Path

from jetanvil_registry.structure import parse_json

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = ROOT / "fixtures/registry"
BASELINE = ROOT / "data/baseline/registry-0.1/registry.json"
CASES = parse_json((FIXTURES / "cases.json").read_bytes())


def sample(name):
    return parse_json((FIXTURES / "valid" / f"{name}.json").read_bytes())


def mutated(case):
    data = sample(case["base"])
    parent = data
    *parts, last = case["path"][1:].split("/")
    for key in parts:
        parent = parent[int(key)] if isinstance(parent, list) else parent[key]
    key = int(last) if isinstance(parent, list) else last
    if "value" in case:
        parent[key] = case["value"]
    else:
        del parent[key]
    return data
