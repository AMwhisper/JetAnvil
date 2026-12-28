"""Project the reviewed JetPack 6.2.1 evidence into a child of the P2.2 graph."""

from hashlib import sha256
from pathlib import Path

from .. import __version__
from ..materials import lookup, pointer_tokens
from ..migration.debian import _expression
from ..migration.graph import Records
from ..semantics import validate
from ..structure import parse_json
from .candidates import coverage, select_rows
from .capture import INDEXES, capture

# These pin an evidence release, not network locations to refresh automatically.
PINS = {
    "parent": "4557523f1ee6f1b4d14ab458a4eb66f7d7e06744afbbeb94f42535f89e3c23de",
    "capture": "e764ba5ba17c7e460f87116e94c17c35acd84e48fb96f693236110c6856e52a4",
    "catalog": "9fefff034264b97443b6bf962e9e7f27705caf420d7ff4bc7a252cb88929b1f7",
}
SOURCES = {k: f"source:jetanvil:jp621:{k}" for k in ("capture", "catalog")}
_RELATIONS = {"Depends": "depends_on", "Pre-Depends": "pre_depends_on",
              "Conflicts": "conflicts_with", "Breaks": "breaks"}


def _pinned(key: str, raw: bytes) -> dict:
    if sha256(raw).hexdigest() != PINS[key]:
        raise ValueError(f"{key}: SHA256 differs from the frozen JetPack 6.2.1 inputs")
    return parse_json(raw)


class _Projection(Records):
    def __init__(self, parent: dict, inputs: dict):
        self.records = {k: {r["id"]: r for r in rows}
                        for k, rows in parent.items() if isinstance(rows, list)}
        self.inputs = inputs
        self.checked = inputs["capture"]["checkedAt"]
        self.revisions = {
            key: self._source(ref, f"JetAnvil JetPack 6.2.1 {key}",
                              "catalog" if key == "catalog" else "measurement",
                              f"urn:jetanvil:jp621:{key}", PINS[key])
            for key, ref in SOURCES.items()
        }
        self.indexes = {}

    def proof(self, doc: str, path: str, upstream: str | None = None) -> str:
        extra = {"upstreamSnapshotRef": upstream} if upstream else {}
        return self.add("evidence", snapshotRef=self.revisions[doc],
                        locator={"kind": "jsonPointer", "pointer": path},
                        raw=lookup(self.inputs[doc], pointer_tokens(path)),
                        parseStatus="parsed", **extra)

    def verify(self, subject: str, method: str, proof: str) -> str:
        return self.add("verifications", subjectRef=subject, method=method, result="pass",
                        checkedAt=self.checked, evidenceRefs=[proof])

    def index(self, key: str, info: dict):
        vendor, base, suite, component, *_ = INDEXES[key]
        nvidia = vendor == "nvidia"
        release = self._source(f"source:{vendor}:inrelease:{key}", f"{key} InRelease", "apt",
                               info["inReleaseUrl"], info["inReleaseSha256"])
        self.records["sourceSnapshots"][release]["signatureStatus"] = "verified"
        source = "source:nvidia:apt" if key == "common" else f"source:{vendor}:apt:{key}"
        revision = self._source(source, "NVIDIA apt" if key == "common" else f"{key} Packages",
                                "apt", info["url"], info["sha256"])
        proof = self.proof("capture", f"/indexes/{key}", release)
        self.verify(release, "signature", proof)
        self.verify(revision, "digest", proof)
        repo = self.add("repositories", name=f"NVIDIA Jetson {key}" if nvidia else "Ubuntu ports",
                        vendor=vendor, family="jetson" if nvidia else "ubuntu",
                        component=key if nvidia else "ports", kind="apt",
                        baseUrl=base, evidenceRefs=[proof])
        index = self.add("repositoryIndexes", repositoryRef=repo, snapshotRef=revision, suite=suite,
                         name=f"{suite} {component} arm64", component=component, architecture="arm64",
                         coverage="partial", evidenceRefs=[proof])
        self.indexes[key] = index, revision

    def package(self, number: int, row: dict):
        index, revision = self.indexes[row["_index"]]
        proof = self.proof("capture", f"/rows/{number}", revision)
        artifact_id = self.add(
            "artifacts", name=row["Package"], format="deb", digests={"sha256": row["SHA256"]},
            integrityStatus="declared", filename=row["Filename"], packageName=row["Package"],
            packageVersion=row["Version"], architecture=row["Architecture"], evidenceRefs=[proof],
        )
        artifact = self.records["artifacts"][artifact_id]
        artifact["sizeBytes"] = int(row["Size"])
        if "Installed-Size" in row:
            artifact["installedSizeBytes"] = int(row["Installed-Size"]) * 1024
        for field, key in (("Multi-Arch", "multiArch"), ("Provides", "debProvides"),
                           ("Replaces", "debReplaces")):
            if field in row:
                artifact[key] = row[field]
        self.relate(artifact_id, "listed_in", index, proof, basis="observed")
        for field, predicate in _RELATIONS.items():
            if field in row:
                obj = _expression(row[field], field, f"/rows/{number}/{field}")
                self.relate(artifact_id, predicate, obj, proof)

    def inspection(self, name: str, observation: dict, row: dict) -> str:
        digest = observation["packageSha256"]
        ref = "deb:sha256:" + digest
        artifact = self.records["artifacts"][ref]
        vendor, base, *_ = INDEXES[row["_index"]]
        source = self._source(f"source:{vendor}:deb:{name}", f"{name} DEB", "apt",
                              base + row["Filename"], digest)
        proof = self.proof("capture", f"/inspections/{name}", source)
        artifact["evidenceRefs"].append(proof)
        artifact.update(integrityStatus="verified", verificationRefs=[self.verify(ref, "digest", proof)],
                        files=[dict(item, evidenceRef=proof) for item in observation["files"]])
        self.verify(ref, "inspection", proof)
        return proof

    def providers(self, proofs: dict[str, str]):
        catalog = self.inputs["catalog"]
        scope_ref = self.proof("catalog", "/scope")
        for key, description in catalog["capabilities"].items():
            self.add("capabilities", id=key, name=key, description=description,
                     evidenceRefs=[self.proof("catalog", f"/capabilities/{key}")])
        for key, rule in catalog["providers"].items():
            name = rule["package"]
            artifact = "deb:sha256:" + catalog["inspect"][name]["sha256"]
            item, = [f for f in self.records["artifacts"][artifact]["files"] if f["path"] == rule["path"]]
            if set(rule.get("requiredOptions", [])) - set(item.get("embeddedOptions", [])):
                raise ValueError(f"{name}: required option absent from inspected binary")
            refs = [proofs[name], self.proof("catalog", f"/providers/{key}"), scope_ref]
            provider = self.add("providers", vendor="nvidia", key=key, name=rule["name"],
                                kind=rule["kind"], adapter=rule["adapter"], artifactRef=artifact,
                                filePath=rule["path"], evidenceRefs=refs)
            constraints = {k: rule[k] for k in ("phases", "precisions") if k in rule}
            self.relate(provider, "provides", rule["provides"], refs,
                        scope=catalog["scope"], constraints=constraints)
            for requirement in rule["requires"]:
                self.relate(provider, "requires", requirement, refs,
                            scope=catalog["scope"], constraints={"phases": rule["phases"]})

    def build(self) -> dict:
        observations = self.inputs["capture"]
        for name, info in observations["indexes"].items():
            self.index(name, info)
        rows = observations["rows"]
        for number, row in enumerate(rows):
            self.package(number, row)
        by_hash = {row["SHA256"]: row for row in rows}
        proofs = {name: self.inspection(name, obs, by_hash[obs["packageSha256"]])
                  for name, obs in observations["inspections"].items()}
        self.providers(proofs)
        return self.snapshot({
            "parentSnapshotId": self.inputs["catalog"]["parentSnapshotId"],
            "generatedAt": self.checked, "generatorVersion": __version__, "normalizationVersion": "2",
            "description": "JetPack 6.2.1 on Orin Nano. APT candidates and static ARM64 file evidence only.",
        })


def enrich(parent_bytes: bytes, profile: Path, cache: Path | None = None) -> tuple[dict, dict]:
    """Replay reviewed observations, optionally repeating signature and ELF inspections."""
    parent = _pinned("parent", parent_bytes)
    raw = {name: (profile / f"{name}.json").read_bytes() for name in SOURCES}
    inputs = {name: _pinned(name, value) for name, value in raw.items()}
    catalog, saved = inputs["catalog"], inputs["capture"]
    if catalog["parentSnapshotId"] != parent["metadata"]["snapshotId"]:
        raise ValueError("Catalog and parent disagree")
    if cache is not None:
        repeated = capture(cache, parent, catalog)
        if dict(repeated, checkedAt=saved["checkedAt"]) != saved:
            raise ValueError("Reinspection differs from the reviewed capture")

    original = {a["digests"]["sha256"] for a in parent["artifacts"]}
    roots = original | {target["sha256"] for target in catalog["inspect"].values()}
    rows = saved["rows"]
    if select_rows(rows, roots) != rows:
        raise ValueError("Unreachable or inconsistent package candidates")
    graph = _Projection(parent, inputs).build()
    issues = validate(graph, materials={SOURCES[k]: v for k, v in raw.items()})
    if issues:
        problem = issues[0]
        raise ValueError(f"{problem.code} {problem.path}: {problem.message}")
    report = coverage(rows, {row["SHA256"] for row in rows})
    prior = [ev["raw"] for ev in parent["evidence"]
             if ev["locator"].get("pointer", "").startswith("/common_arm64/")]
    report["before"] = coverage(prior, original)
    report["original"] = coverage(rows, original)
    return graph, report
