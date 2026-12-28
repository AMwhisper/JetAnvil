"""Build a deterministic v2 graph using the same identity rules as validation."""

from ..identity import record_id, snapshot_id
from ..materials import legacy_origin, lookup, pointer_tokens
from ..structure import validator

BASELINE_REF = "source:jetanvil:registry-0.1"
UPSTREAM = {"archive": "archive", "torch": "compatibility", "apt": "apt"}


class Records:
    """Common ID and evidence merging rules for migration and enrichment."""

    records: dict[str, dict[str, dict]]

    def _source(self, ref: str, name: str, kind: str, url: str, sha256: str) -> str:
        self.add("sources", id=ref, name=name, kind=kind, url=url)
        return self.add("sourceSnapshots", sourceRef=ref, sha256=sha256,
                        signatureStatus="unverified")

    def add(self, collection: str, **fields) -> str:
        """Merge repeated observations without silently overwriting a conflicting fact."""
        key = record_id(collection, fields)
        record = {"id": key, **fields}
        previous = self.records[collection].get(key)
        if previous is not None:
            def facts(row):
                return {k: v for k, v in row.items() if k != "evidenceRefs"}

            if facts(previous) != facts(record):
                raise ValueError(f"{collection}: contradictory records for {key}")
            if "evidenceRefs" in record:
                previous["evidenceRefs"] = sorted(set(previous["evidenceRefs"] + record["evidenceRefs"]))
        else:
            self.records[collection][key] = record
        return key

    def relate(self, subject: str, predicate: str, obj: str | dict,
               evidence: str | list[str], *, basis: str = "declared",
               parse_status: str = "parsed", **fields) -> str:
        return self.add("relations", subject=subject, predicate=predicate,
                        object={"ref": obj} if isinstance(obj, str) else obj,
                        evidenceRefs=[evidence] if isinstance(evidence, str) else evidence,
                        basis=basis, parseStatus=parse_status, **fields)

    def snapshot(self, metadata: dict) -> dict:
        data = {
            "schemaVersion": 2,
            "metadata": metadata,
            **{name: [rows[key] for key in sorted(rows)] for name, rows in self.records.items()},
        }
        data["metadata"]["snapshotId"] = snapshot_id(data)
        return data


class Graph(Records):
    def __init__(self, legacy: dict, digest: str):
        self.legacy = legacy
        self.records: dict[str, dict[str, dict]] = {
            key: {} for key, spec in validator().schema["properties"].items()
            if spec.get("type") == "array"
        }
        self.baseline = self._source(BASELINE_REF, "JetAnvil Registry 0.1", "baseline",
                                     "urn:jetanvil:baseline:registry-0.1", digest)
        self.upstream = {
            key: self._source(f"source:nvidia:{key}", f"NVIDIA {key}", kind,
                              **legacy["sources"][key])
            for key, kind in UPSTREAM.items()
        }

    def evidence(self, pointer: str, *, status: str = "parsed",
                 fragments: list[str] | None = None, note: str | None = None) -> str:
        tokens = pointer_tokens(pointer)
        origin = legacy_origin(self.legacy, tokens)
        fields = {}
        if origin:
            fields["upstreamSnapshotRef"] = self.upstream[origin]
        if fragments:
            fields["unparsedFragments"] = fragments
        if note:
            fields["note"] = note
        return self.add("evidence", snapshotRef=self.baseline,
                        locator={"kind": "jsonPointer", "pointer": pointer},
                        raw=lookup(self.legacy, tokens),
                        parseStatus=status, **fields)

    def finish(self) -> dict:
        # Frozen migration recipe, independent of package upgrades.
        return self.snapshot({
            "generatedAt": self.legacy["generated"],
            "generatorVersion": "0.2.0",
            "normalizationVersion": "1",
            "description": "Migrated from Registry 0.1. generatedAt retains the input data timestamp.",
        })
