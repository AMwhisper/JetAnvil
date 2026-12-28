"""Offline transformation of original collector bytes into a validated v2 snapshot."""

import json
from hashlib import sha256

from ..semantics import validate
from ..structure import Issue, parse_json
from .debian import map_debian
from .graph import BASELINE_REF, Graph
from .legacy import check_legacy
from .tables import map_archive, map_pytorch


def migrate(raw: bytes) -> tuple[dict, list[Issue]]:
    """Return the validated graph and nonfatal diagnostics. Never open a URL."""
    legacy = parse_json(raw)
    check_legacy(legacy)
    graph = Graph(legacy, sha256(raw).hexdigest())
    map_archive(graph, legacy)
    map_pytorch(graph, legacy)
    map_debian(graph, legacy)

    # Local SDK Manager exports have no verified hardware mapping in Registry 0.1.
    for i in range(len(legacy["local_sw"])):
        graph.evidence(f"/local_sw/{i}", status="unparsed",
                       note="Local manifest preserved without compatibility claims.")

    data = graph.finish()
    issues = validate(data, materials={BASELINE_REF: raw})
    for issue in issues:
        if issue.severity == "error":
            raise ValueError(f"{issue.code} {issue.path}: {issue.message}")
    for item in data["evidence"]:
        if item["parseStatus"] != "parsed":
            detail = item.get("note") or repr(item["unparsedFragments"])
            issues.append(Issue(item["parseStatus"], item["locator"]["pointer"], detail, "warning"))
    return data, issues


def serialize(data: dict) -> bytes:
    """Stable, inspectable UTF-8 representation. Identity uses RFC 8785 separately."""
    return (json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
