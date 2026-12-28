"""Bind P2.3 DEB fields and dependency expressions to captured Packages rows."""

import re
from collections import defaultdict

from ..structure import Issue

_REQUIRED = {"_index", "Package", "Version", "Architecture", "Filename", "SHA256", "Size"}
_CAPTURE = "source:jetanvil:jp621:capture"
_FIELDS = {
    "name": "Package", "packageName": "Package", "packageVersion": "Version", "architecture": "Architecture",
    "filename": "Filename", "multiArch": "Multi-Arch", "debProvides": "Provides",
    "debReplaces": "Replaces",
}
_DECLARATIONS = {
    "depends_on": "Depends", "pre_depends_on": "Pre-Depends",
    "conflicts_with": "Conflicts", "breaks": "Breaks",
}


def _fields(raw: dict) -> dict:
    # Evidence.raw is arbitrary JSON. Reject non-string fields before invoking
    # libapt or converting a size (in particular, bool is an int in Python).
    if (not isinstance(raw, dict) or not _REQUIRED.issubset(raw)
            or not all(isinstance(v, str) and v and "\x00" not in v for v in raw.values())):
        raise ValueError("Expected a complete Packages row with nonempty text fields")
    fields = {key: raw.get(field) for key, field in _FIELDS.items()}
    for field, key, factor in (("Size", "sizeBytes", 1), ("Installed-Size", "installedSizeBytes", 1024)):
        value = raw.get(field)
        if value is not None and not re.fullmatch(r"[0-9]{1,16}", value):
            raise ValueError(f"Invalid {field} in Packages")
        fields[key] = int(value) * factor if value is not None else None
    return fields


def _declarations(raw: dict, path: str) -> dict:
    # Migration calls graph validation too. Load its parser only for new rows.
    from ..migration.debian import _expression

    expected = {}
    for predicate, field in _DECLARATIONS.items():
        if field in raw:
            expected[predicate] = _expression(raw[field], field, f"{path}/{field}")
    return expected


def _matches_index(ev: dict, index: dict, proofs: dict) -> bool:
    if index.get("snapshotRef") != ev.get("upstreamSnapshotRef"):
        return False
    pointer = "/indexes/" + ev["raw"]["_index"]
    return any(proofs[k]["snapshotRef"] == ev["snapshotRef"]
               and proofs[k]["parseStatus"] == "parsed"
               and proofs[k]["locator"].get("pointer") == pointer
               for k in index.get("evidenceRefs", []) if k in proofs)


def check_debs(data: dict) -> list[Issue]:
    """Check each measured row in both directions, including merged baseline evidence."""
    if not any(s["id"] == _CAPTURE and s["kind"] == "measurement" for s in data["sources"]):
        return []
    revisions = {s["id"] for s in data["sourceSnapshots"] if s["sourceRef"] == _CAPTURE}
    rows = {ev["id"]: (i, ev) for i, ev in enumerate(data["evidence"])
            if ev["snapshotRef"] in revisions and ev["locator"]["kind"] == "jsonPointer"
            and ev["locator"]["pointer"].startswith("/rows/")}
    if not rows:
        return []

    issues = []
    owners = {}
    for i, artifact in enumerate(data["artifacts"]):
        for ref in artifact["evidenceRefs"]:
            if ref in rows:
                if ref in owners or artifact["format"] != "deb":
                    issues.append(Issue("deb-evidence", f"/artifacts/{i}/evidenceRefs",
                                        "Each Packages row must identify exactly one DEB"))
                else:
                    owners[ref] = (i, artifact)

    edges = defaultdict(list)
    for i, edge in enumerate(data["relations"]):
        if edge["predicate"] in _DECLARATIONS or edge["predicate"] == "listed_in":
            edges[edge["subject"]].append((i, edge))
            for ref in edge["evidenceRefs"]:
                if ref in owners and owners[ref][1]["id"] != edge["subject"]:
                    issues.append(Issue("deb-evidence", f"/relations/{i}/evidenceRefs",
                                        "Packages row belongs to another DEB"))

    indexes = {index["id"]: index for index in data["repositoryIndexes"]}
    proofs = {ev["id"]: ev for ev in data["evidence"]}
    for ref, (i, ev) in rows.items():
        path = f"/evidence/{i}"
        if (ref not in owners or ev["parseStatus"] != "parsed"
                or not re.fullmatch(r"/rows/(0|[1-9][0-9]*)", ev["locator"]["pointer"])):
            issues.append(Issue("deb-evidence", path, "Expected a parsed Packages row linked to a DEB"))
            continue
        raw = ev["raw"]
        try:
            fields = _fields(raw)
            expected = _declarations(raw, path + "/raw")
        except ValueError as exc:
            issues.append(Issue("deb-evidence", path + "/raw", str(exc)))
            if isinstance(exc.__cause__, ImportError):
                return issues  # One python3-apt diagnostic suffices for the entire capture.
            continue
        number, artifact = owners[ref]
        base = f"/artifacts/{number}"
        if artifact["digests"]["sha256"] != raw["SHA256"]:
            issues.append(Issue("deb-evidence", base + "/digests/sha256", "DEB differs from Packages"))
        for key, value in fields.items():
            if artifact.get(key) != value:
                issues.append(Issue("deb-evidence", f"{base}/{key}", "Field differs from Packages"))

        listed = False
        for j, edge in edges[artifact["id"]]:
            location = f"/relations/{j}"
            predicate = edge["predicate"]
            if predicate == "listed_in":
                if ref not in edge["evidenceRefs"]:
                    continue  # This DEB may also occur in other indexes.
                index = indexes.get(edge["object"].get("ref"), {})
                if _matches_index(ev, index, proofs):
                    listed = True
                else:
                    issues.append(Issue("deb-evidence", location, "Row belongs to another index"))
            elif (expected.pop(predicate, None) != edge["object"]
                  or ref not in edge["evidenceRefs"] or edge["parseStatus"] != "parsed"
                  or edge["basis"] != "declared"):
                issues.append(Issue("deb-expression", location, f"{predicate} differs from Packages"))
        if not listed:
            issues.append(Issue("deb-evidence", path, "Missing matching Packages index membership"))
        for predicate in expected:
            issues.append(Issue("deb-expression", path + "/raw", f"Missing {predicate} declaration"))
    return issues
