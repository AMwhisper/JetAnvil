"""Cross-record rules for Registry v2. Selectors never require a local target."""

from collections import defaultdict

from .enrichment.deb_semantics import check_debs
from .enrichment.file_semantics import check_files
from .identity import coordinate_id, record_id, snapshot_id
from .materials import check_materials
from .structure import Issue, validate_structure

# The allowed endpoints of entity relations. A selector has no target ID.
_ENDPOINTS = {
    "member_of": ({"hardware"}, {"hardware"}),
    "uses_soc": ({"hardware"}, {"hardware"}),
    "targets_platform": ({"releases"}, {"platforms"}),
    "supports": ({"distributions", "builds", "releases", "stacks", "providers"},
                 {"releases", "hardware", "platforms"}),
    "has_stack": ({"releases"}, {"stacks"}),
    "listed_in": ({"artifacts"}, {"repositoryIndexes"}),
    "provides": ({"providers"}, {"capabilities"}),
    "requires": ({"providers", "stacks", "builds", "distributions"}, {"capabilities"}),
    "depends_on": ({"artifacts"}, set()),
    "pre_depends_on": ({"artifacts"}, set()),
    "breaks": ({"artifacts"}, set()),
    "conflicts_with": ({"artifacts"}, set()),
}
_PUBLISHED_AS = {"software": "builds", "builds": "distributions", "distributions": "artifacts"}
_REFS = {
    "softwareRef": "software", "buildRef": "builds", "distributionRef": "distributions",
    "artifactRef": "artifacts", "repositoryRef": "repositories", "sourceRef": "sources",
    "snapshotRef": "sourceSnapshots", "upstreamSnapshotRef": "sourceSnapshots",
}
_SCOPE = {"hardwareRefs": "hardware", "platformRefs": "platforms", "releaseRefs": "releases"}


def _scope(record: dict) -> dict[str, set]:
    return {key: set(values) for key, values in record.get("scope", {}).items()}


class _Graph:
    def __init__(self, data: dict):
        self.issues: list[Issue] = []
        self.kind: dict[str, str] = {}
        self.rows: dict[str, dict] = {}
        self.checks = defaultdict(list)
        self.coordinates = defaultdict(set)
        self.entries = [
            (group, row, f"/{group}/{i}")
            for group, rows in data.items() if group not in ("schemaVersion", "metadata")
            for i, row in enumerate(rows)
        ]
        for group, row, path in self.entries:
            key = row["id"]
            if key in self.rows:
                self.error("duplicate-id", path + "/id", key)
            else:
                self.kind[key] = group
                self.rows[key] = row
            if group == "verifications":
                self.checks[row["subjectRef"]].append(row)
            if group == "artifacts" and row["format"] == "deb":
                self.coordinates[coordinate_id(row)].add(key)

    def error(self, code: str, path: str, message: str):
        self.issues.append(Issue(code, path, message))

    def reference(self, key: str, expected: set[str], path: str) -> dict | None:
        group = self.kind.get(key)
        if group is None:
            self.error("missing-ref", path, key)
        elif group not in expected:
            self.error("ref-type", path, f"{key} must belong to {sorted(expected)}")
        else:
            return self.rows[key]
        return None

    def references(self, row: dict, path: str):
        for field, group in _REFS.items():
            if field in row:
                self.reference(row[field], {group}, f"{path}/{field}")
        for field, group in _SCOPE.items():
            for i, key in enumerate(row.get("scope", {}).get(field, [])):
                self.reference(key, {group}, f"{path}/scope/{field}/{i}")
        for i, key in enumerate(row.get("definition", {}).get("componentRefs", [])):
            self.reference(key, {"builds", "distributions", "artifacts"},
                           f"{path}/definition/componentRefs/{i}")
        usable = False
        for i, key in enumerate(row.get("evidenceRefs", [])):
            ev = self.reference(key, {"evidence"}, f"{path}/evidenceRefs/{i}")
            if ev and ev["parseStatus"] in {"parsed", "partial"}:
                usable = True
        if "evidenceRefs" in row and not usable:
            self.error("unusable-evidence", path + "/evidenceRefs", "No usable evidence")

    def publication(self, source: dict, target: dict, path: str):
        """Check the same invariant for inline references and explicit edges."""
        group = self.kind[target["id"]]
        owner = {"builds": "softwareRef", "distributions": "buildRef",
                 "artifacts": "distributionRef"}[group]
        if target.get(owner, source["id"]) != source["id"]:
            self.error("owner", path, "Contradicts the publication owner")
        if group == "distributions" and source["softwareRef"] != target["softwareRef"]:
            self.error("owner", path, "Build belongs to different software")
        if group == "artifacts":
            channel = {"oci": "container"}.get(target["format"], target["format"])
            if channel != source["channel"]:
                self.error("channel", path, "Channel disagrees with format")

    def relation(self, row: dict, path: str):
        subject, predicate, obj = row["subject"], row["predicate"], row["object"]
        if predicate == "published_as":
            src = set(_PUBLISHED_AS)
            dst = {_PUBLISHED_AS.get(self.kind.get(subject), "")}
        else:
            src, dst = _ENDPOINTS[predicate]
        source = self.reference(subject, src, path + "/subject")
        if "ref" in obj:
            target = self.reference(obj["ref"], dst, path + "/object/ref")
            if predicate == "uses_soc" and target and target["kind"] != "soc":
                self.error("ref-type", path + "/object/ref", "Expected a SoC")
            if predicate == "published_as" and source and target:
                self.publication(source, target, path + "/object/ref")
        elif obj["kind"] == "releaseSelector":
            if obj["version"].endswith(".x") != (obj["match"] == "series"):
                self.error("selector", path + "/object/version", "Series selectors require .x")
        else:
            if source and source["format"] != "deb":
                self.error("ref-type", path + "/subject", "Expected a DEB artifact")
            if predicate in {"conflicts_with", "breaks"} and any(len(g["anyOf"]) != 1 for g in obj["groups"]):
                self.error("selector", path + "/object/groups", "Each conflict is independent")

    def verification(self, group: str, row: dict, path: str):
        if group == "verifications":
            allowed = set(self.kind.values()) - {"sources", "evidence", "verifications"}
            self.reference(row["subjectRef"], allowed, path + "/subjectRef")
        if group == "sourceSnapshots" and row["signatureStatus"] in {"verified", "failed"}:
            expected = "pass" if row["signatureStatus"] == "verified" else "fail"
            if not any(v["method"] == "signature" and v["result"] == expected
                       for v in self.checks[row["id"]]):
                self.error("verification", path + "/signatureStatus", "Missing signature check")
        for i, key in enumerate(row.get("verificationRefs", [])):
            location = f"{path}/verificationRefs/{i}"
            check = self.reference(key, {"verifications"}, location)
            if not check:
                continue
            valid = check["subjectRef"] == row["id"]
            if group == "relations":
                valid &= check["result"] == "pass" and _scope(check) == _scope(row)
                valid &= check["method"] in {"installation", "execution", "inspection"}
            elif row["integrityStatus"] != "declared":
                result = "pass" if row["integrityStatus"] == "verified" else "fail"
                valid &= check["method"] == "digest" and check["result"] == result
            if not valid:
                self.error("verification", location, "Check target, result, method or scope disagrees")

    def check(self):
        for group, row, path in self.entries:
            expected = record_id(group, row)
            if row["id"] != expected:
                self.error("identity", path + "/id", f"Expected {expected}")
            self.references(row, path)
            self.verification(group, row, path)
            if group == "relations":
                self.relation(row, path)
            elif group == "distributions" and self.kind.get(row.get("buildRef")) == "builds":
                self.publication(self.rows[row["buildRef"]], row, path + "/buildRef")
            elif group == "artifacts" and self.kind.get(row.get("distributionRef")) == "distributions":
                self.publication(self.rows[row["distributionRef"]], row, path + "/distributionRef")
            elif group == "evidence" and row.get("upstreamSnapshotRef") == row["snapshotRef"]:
                self.error("provenance", path + "/upstreamSnapshotRef", "Self-referencing origin")
        for coordinate, keys in self.coordinates.items():
            if len(keys) > 1:
                self.issues.append(Issue("coordinate-conflict", "/artifacts",
                                         f"{coordinate}: {sorted(keys)}", "warning"))


def validate(data, *, materials: dict[str, bytes] | None = None) -> list[Issue]:
    """Check structure before following references. Never fetch material implicitly."""
    issues = validate_structure(data)
    if issues:
        return issues
    graph = _Graph(data)
    graph.check()
    graph.issues.extend(check_debs(data))
    graph.issues.extend(check_files(data))
    meta = data["metadata"]
    expected = snapshot_id(data)
    if meta["snapshotId"] != expected:
        graph.error("snapshot-id", "/metadata/snapshotId", f"Expected {expected}")
    if meta.get("parentSnapshotId") == meta["snapshotId"]:
        graph.error("identity", "/metadata/parentSnapshotId", "Self-referencing parent")
    if materials:
        graph.issues.extend(check_materials(data, materials))
    return graph.issues
