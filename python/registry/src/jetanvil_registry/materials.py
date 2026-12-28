"""Verify evidence against caller-supplied bytes. Never dereference source URLs."""

import hashlib
import re
from typing import Any

import rfc8785

from .structure import Issue, parse_json


def pointer_tokens(pointer: str) -> list[str]:
    return [s.replace("~1", "/").replace("~0", "~") for s in pointer.split("/")[1:]]


def lookup(value: Any, tokens: list[str]) -> Any:
    for token in tokens:
        if isinstance(value, dict):
            value = value[token]
        elif isinstance(value, list) and re.fullmatch(r"0|[1-9][0-9]*", token):
            value = value[int(token)]
        else:
            raise KeyError(token)
    return value


def legacy_origin(document: dict, tokens: list[str]) -> str | None:
    if not tokens or document.get("schema") != 1:
        return None
    if tokens[0] == "sources" and len(tokens) > 1:
        return tokens[1]
    return {"orin_nano": "archive", "pytorch_all": "torch",
            "common_arm64": "apt", "apt_suite": "apt"}.get(tokens[0])


def check_materials(data: dict, materials: dict[str, bytes]) -> list[Issue]:
    """Bind each source to its matching snapshot, leaving other revisions unbound."""
    issues = []
    sources = {row["id"]: row for row in data["sources"]}
    snapshots = {row["id"]: row for row in data["sourceSnapshots"]}
    revisions = {(s["sourceRef"], s["sha256"]): s["id"] for s in snapshots.values()}
    bound = {}
    for ref, raw in materials.items():
        if ref not in sources:
            issues.append(Issue("source-unknown", "/sources", f"unknown source: {ref}"))
            continue
        revision = revisions.get((ref, hashlib.sha256(raw).hexdigest()))
        if revision is None:
            issues.append(Issue("source-digest", "/sourceSnapshots", f"no matching SHA-256 for {ref}"))
            continue
        bound[revision] = raw

    documents = {}
    for index, evidence in enumerate(data["evidence"]):
        revision = evidence["snapshotRef"]
        if revision not in bound:
            continue
        path = f"/evidence/{index}"
        locator = evidence["locator"]
        baseline = sources[snapshots[revision]["sourceRef"]]["kind"] == "baseline"
        if locator["kind"] != "jsonPointer":
            if baseline:
                issues.append(Issue("source-pointer", path + "/locator", "expected baseline JSON Pointer"))
            continue
        if revision not in documents:
            try:
                documents[revision] = parse_json(bound[revision])
            except (ValueError, RecursionError) as exc:
                issues.append(Issue("source-json", path + "/snapshotRef", str(exc)))
                del bound[revision]
                continue
        document = documents[revision]
        tokens = pointer_tokens(locator["pointer"])
        try:
            value = lookup(document, tokens)
        except (KeyError, IndexError, ValueError):
            issues.append(Issue("source-pointer", path + "/locator/pointer", "pointer does not resolve"))
            continue
        # Python equality treats True as 1, even in nested structures.
        try:
            matches = rfc8785.dumps(value) == rfc8785.dumps(evidence["raw"])
        except (ValueError, RecursionError):
            matches = False
        if not matches:
            issues.append(Issue("source-value", path + "/raw", "value differs from source"))

        if baseline and isinstance(document, dict) and (key := legacy_origin(document, tokens)):
            upstream = snapshots.get(evidence.get("upstreamSnapshotRef"), {})
            origin = sources.get(upstream.get("sourceRef"), {})
            records = document.get("sources")
            record = records.get(key) if isinstance(records, dict) else None
            if (not isinstance(record, dict) or not upstream or not origin
                    or upstream["sha256"] != record.get("sha256") or origin["url"] != record.get("url")):
                issues.append(Issue("source-upstream", path + "/upstreamSnapshotRef",
                                    f"expected the URL and digest of sources.{key}"))
    return issues
