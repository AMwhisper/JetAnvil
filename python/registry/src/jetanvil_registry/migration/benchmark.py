"""Measure the generated graph in the units frozen by the P2.1 oracle."""

from collections import Counter
from hashlib import sha256

from ..identity import coordinate_id
from ..structure import parse_json, pointer
from .legacy import TABLES


def _expression_counts(edges: list[dict]) -> dict:
    widths = [[len(group["anyOf"]) for group in edge["object"]["groups"]] for edge in edges]
    return {
        "fields": len(edges),
        "groups": sum(map(len, widths)),
        "atoms": sum(map(sum, widths)),
        "orGroups": sum(size > 1 for row in widths for size in row),
        "rowsWithOr": sum(any(size > 1 for size in row) for row in widths),
    }


def measure(data: dict, raw: bytes) -> dict:
    """Use the original bytes for input identity, the migrated graph for every table."""
    legacy = parse_json(raw)
    rows = {table: [] for table in TABLES}
    rejected = []
    for proof in data["evidence"]:
        path = proof["locator"]["pointer"]
        parts = path.split("/")
        if len(parts) == 3 and parts[1] in rows:
            rows[parts[1]].append(proof["raw"])
        if path.startswith("/pytorch_all/") and "unparsedFragments" in proof:
            rejected.extend({"pointer": path, "raw": proof["raw"], "fragment": fragment}
                            for fragment in proof["unparsedFragments"])
    counts = {name: len(records) for name, records in rows.items()}
    torch = rows["pytorch_all"]
    names = {hw["id"]: hw["name"] for hw in data["hardware"]}
    scopes = [r["scope"]["hardwareRefs"] for r in data["relations"]
              if r["predicate"] == "targets_platform"]
    series = Counter(names[key] for scope in scopes for key in scope)
    channels = Counter(d["channel"] for d in data["distributions"])
    debs = [a for a in data["artifacts"] if a["format"] == "deb"]
    return {
        "sha256": sha256(raw).hexdigest(), "bytes": len(raw),
        "schema": legacy["schema"], "generated": legacy["generated"],
        "rows": dict(counts, total=sum(counts.values())),
        "archive": {
            "releases": len(data["releases"]), "platforms": len(data["platforms"]),
            "scopedRelations": len(scopes), "hardwareTriples": sum(series.values()),
            "series": dict(series),
        },
        "pytorch": {
            "nonNullVersions": sum(len(b["evidenceRefs"]) for b in data["builds"]),
            "distinctBuilds": len(data["builds"]),
            "nullVersions": sum(r["torch"] is None for r in torch),
            "nullContainers": sum(r["container"] is None for r in torch),
            "dashWheels": sum(r["wheel"] == "-" for r in torch),
            "containerLabels": channels["container"], "wheelLabels": channels["wheel"],
            "distributionMentions": len(data["distributions"]),
            "unparsed": sorted(rejected, key=lambda item: item["pointer"]),
        },
        "apt": {
            "suite": data["repositoryIndexes"][0]["suite"],
            "distinctPackages": len({a["packageName"] for a in debs}),
            "coordinates": len({coordinate_id(a) for a in debs}),
            "digests": len({a["digests"]["sha256"] for a in debs}),
            "architectures": dict(Counter(a["architecture"] for a in debs)),
            "stackRoots": len(data["stacks"]),
            "Depends": _expression_counts([r for r in data["relations"] if r["predicate"] == "depends_on"]),
            "Conflicts": _expression_counts([r for r in data["relations"] if r["predicate"] == "conflicts_with"]),
        },
    }


def check_expected(actual, expected, path=()) -> None:
    """Reject missing, unexpected or changed metrics with a precise diagnostic."""
    if isinstance(actual, dict) and isinstance(expected, dict):
        for key in sorted(actual.keys() | expected.keys()):
            child = (*path, key)
            if key not in expected or key not in actual:
                raise ValueError(f"benchmark {pointer(child)}: missing or unexpected metric")
            check_expected(actual[key], expected[key], child)
    elif type(actual) is not type(expected) or actual != expected:
        raise ValueError(f"benchmark {pointer(path)}: expected {expected!r}, got {actual!r}")
