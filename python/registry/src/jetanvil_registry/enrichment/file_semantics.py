"""Check static package and file evidence before accepting native providers."""

import posixpath

import rfc8785

from ..structure import Issue


_FP16_OPTIONS = {"--fp16", "--onnx", "--saveEngine", "--skipInference"}
_NATIVE = {"executable", "library"}


def _paths(raw: dict) -> dict[str, dict]:
    """Index untyped inspection data once. Ambiguous or malformed captures fail closed."""
    rows = raw.get("files")
    if not isinstance(rows, list):
        return {}
    result = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("path"), str) or row["path"] in result:
            return {}
        result[row["path"]] = row
    return result


def _canonical(path: str) -> bool:
    return (path.startswith("/") and not path.startswith("//") and path != "/"
            and "\x00" not in path and posixpath.normpath(path) == path)


def _check_artifacts(data: dict, inspections: dict, revisions: dict, issues: list[Issue]) -> dict:
    checks = {v["id"]: v for v in data["verifications"]}
    captured = {}
    files = {}
    for i, artifact in enumerate(data["artifacts"]):
        if "files" not in artifact:
            continue
        base = f"/artifacts/{i}"
        if artifact["integrityStatus"] != "verified" or artifact["architecture"] != "arm64":
            issues.append(Issue("file-integrity", base, "Expected a verified ARM64 DEB"))
        proofs = set(artifact["evidenceRefs"])
        digest_proofs = set()
        for key in artifact.get("verificationRefs", []):
            check = checks.get(key)
            if (check and check["subjectRef"] == artifact["id"] and check["method"] == "digest"
                    and check["result"] == "pass"):
                digest_proofs.update(check["evidenceRefs"])

        members = {}
        for j, item in enumerate(artifact["files"]):
            location = f"{base}/files/{j}"
            key = (artifact["id"], item["path"])
            if key in files or not _canonical(item["path"]) or not _canonical(item["member"]):
                issues.append(Issue("file-path", location, "Invalid or duplicate package file path"))
            files[key] = item
            if members.setdefault(item["member"], item["sha256"]) != item["sha256"]:
                issues.append(Issue("file-integrity", location, "Conflicting digests for one member"))
            ref = item["evidenceRef"]
            if ref not in digest_proofs:
                issues.append(Issue("file-integrity", location, "Missing matching package digest check"))
            proof = inspections.get(ref)
            digest = artifact["digests"]["sha256"]
            if not (proof and ref in proofs
                    and proof["locator"]["pointer"] == f"/inspections/{artifact['packageName']}"
                    and proof["raw"].get("packageSha256") == digest
                    and revisions.get(proof.get("upstreamSnapshotRef"), {}).get("sha256") == digest):
                issues.append(Issue("file-evidence", location + "/evidenceRef",
                                    "Missing or unrelated DEB inspection"))
                continue
            if ref not in captured:
                captured[ref] = _paths(proof["raw"])
            original = captured[ref].get(item["path"])
            observed = {k: v for k, v in item.items() if k != "evidenceRef"}
            # Python considers 1 and true equal. The captured JSON must distinguish them.
            if rfc8785.dumps(original) != rfc8785.dumps(observed):
                issues.append(Issue("file-evidence", location, "File differs from captured inspection"))
    return files


def _declarations(provider: dict, package: str, catalog: dict) -> dict:
    required = {"package": package, "path": provider["filePath"],
                "kind": provider["kind"], "adapter": provider["adapter"]}
    rules = {}
    for ref in provider["evidenceRefs"]:
        proof = catalog.get(ref)
        if not proof or proof["locator"]["pointer"] != f"/providers/{provider['key']}":
            continue
        rule = proof["raw"]
        if all(rule.get(k) == v for k, v in required.items()):
            rules[ref] = rule
    return rules


def _declared(edge: dict, file: dict, rule: dict) -> bool:
    target = edge["object"]["ref"]
    expected = {"phases": rule.get("phases")}
    if edge["predicate"] == "provides":
        if "precisions" in rule:
            expected["precisions"] = rule["precisions"]
        if rule.get("provides") != target:
            return False
        options = rule.get("requiredOptions", [])
        if not isinstance(options, list) or not all(o in file.get("embeddedOptions", []) for o in options):
            return False
    else:
        requires = rule.get("requires")
        if not isinstance(requires, list) or target not in requires:
            return False
    return edge.get("constraints") == expected


def _scope_matches(scope: dict, raw: dict) -> bool:
    return scope.keys() == raw.keys() and all(
        isinstance(raw[key], list) and all(isinstance(v, str) for v in raw[key])
        and sorted(values) == sorted(raw[key]) for key, values in scope.items()
    )


def check_files(data: dict) -> list[Issue]:
    """Validate file ownership, digest provenance and file-backed capability claims."""
    issues = []
    sources = {s["id"]: s["kind"] for s in data["sources"]}
    revisions = {s["id"]: s for s in data["sourceSnapshots"]}
    proofs = {"measurement": {}, "catalog": {}}
    for item in data["evidence"]:
        revision = revisions.get(item["snapshotRef"], {})
        kind = sources.get(revision.get("sourceRef"))
        if (kind in proofs and item["parseStatus"] == "parsed"
                and item["locator"]["kind"] == "jsonPointer" and isinstance(item["raw"], dict)):
            proofs[kind][item["id"]] = item

    files = _check_artifacts(data, proofs["measurement"], revisions, issues)
    scopes = {item["snapshotRef"]: item for item in proofs["catalog"].values()
              if item["locator"]["pointer"] == "/scope"}
    packages = {a["id"]: a["packageName"] for a in data["artifacts"] if "files" in a}
    native = {}
    required_edges = set()
    for i, provider in enumerate(data["providers"]):
        kind = provider["kind"]
        if "filePath" not in provider:
            if kind in _NATIVE:
                native[provider["id"]] = (None, {})
            continue
        base = f"/providers/{i}"
        file = files.get((provider.get("artifactRef"), provider["filePath"]))
        if not file or kind not in _NATIVE:
            issues.append(Issue("provider-file", base + "/filePath", "Expected an inspected DEB file"))
            continue
        rules = _declarations(provider, packages[provider["artifactRef"]], proofs["catalog"])
        native[provider["id"]] = (file, rules)
        for ref, rule in rules.items():
            scope = scopes.get(proofs["catalog"][ref]["snapshotRef"])
            if scope is None:
                continue
            if scope["id"] not in provider["evidenceRefs"]:
                issues.append(Issue("provider-scope", base, "Missing provider catalog scope"))
            needs = rule.get("requires")
            if (not isinstance(needs, list) or not all(isinstance(value, str) for value in needs)
                    or not isinstance(rule.get("provides"), str)):
                issues.append(Issue("file-evidence", base, "Invalid native capability declaration"))
                continue
            required_edges.add((provider["id"], "provides", rule["provides"]))
            required_edges.update((provider["id"], "requires", target) for target in needs)
        if file["evidenceRef"] not in provider["evidenceRefs"] or not rules:
            issues.append(Issue("file-evidence", base + "/evidenceRefs",
                                "Missing file evidence or matching provider declaration"))
        if kind == "executable" and (not file["executable"] or file["soname"]):
            issues.append(Issue("provider-file", base + "/filePath", "Expected an executable without SONAME"))
        if kind == "library" and not file["soname"]:
            issues.append(Issue("provider-file", base + "/filePath", "Expected a library with SONAME"))

    for i, edge in enumerate(data["relations"]):
        if edge["predicate"] not in {"provides", "requires"} or edge["subject"] not in native:
            continue
        base = f"/relations/{i}"
        file, rules = native[edge["subject"]]
        refs = edge["evidenceRefs"]
        if not file or file["evidenceRef"] not in refs:
            issues.append(Issue("file-evidence", base + "/evidenceRefs",
                                "Native capability requires its provider's file evidence"))
            continue
        declarations = [ref for ref in refs if ref in rules and _declared(edge, file, rules[ref])]
        if not declarations:
            issues.append(Issue("file-evidence", base + "/evidenceRefs",
                                "Capability differs from its inspected provider declaration"))
        for ref in declarations:
            scope = scopes.get(proofs["catalog"][ref]["snapshotRef"])
            if scope is None and "scope" not in edge:
                continue
            if edge.get("basis") != "declared":
                issues.append(Issue("file-evidence", base + "/basis", "Expected a static catalog declaration"))
            if not scope or scope["id"] not in refs or not _scope_matches(edge.get("scope", {}), scope["raw"]):
                issues.append(Issue("provider-scope", base + "/scope", "Scope differs from provider catalog"))
            required_edges.discard((edge["subject"], edge["predicate"], edge["object"]["ref"]))
        if (edge["predicate"] == "provides" and edge["object"]["ref"] == "tensorrt.engine.build"
                and "fp16" in edge.get("constraints", {}).get("precisions", [])):
            missing = _FP16_OPTIONS.difference(file.get("embeddedOptions", []))
            if missing:
                issues.append(Issue("provider-options", base + "/constraints",
                                    f"Missing static build options: {sorted(missing)}"))
    for provider, predicate, capability in sorted(required_edges):
        issues.append(Issue("file-evidence", "/relations", f"Missing {provider} {predicate} {capability}"))
    return issues
