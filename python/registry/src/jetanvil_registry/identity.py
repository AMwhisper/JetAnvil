"""Stable public identifiers for structurally valid Registry v2 records."""

from hashlib import sha256
from urllib.parse import quote

import rfc8785


def _segment(value: str) -> str:
    return quote(value, safe="+")


def _suffix(ref: str) -> str:
    return ref.split(":", 1)[1]


def _content_id(namespace: str, payload: dict) -> str:
    digest = sha256(rfc8785.dumps(payload)).hexdigest()
    return f"{namespace}:sha256:{digest}"


def coordinate_id(package: dict) -> str:
    fields = ("packageName", "architecture", "packageVersion")
    return "deb:" + ":".join(_segment(package[key]) for key in fields)


_NAMED = {
    "hardware": ("hw", "vendor", "key"),
    "platforms": ("platform", "vendor", "kind", "version"),
    "releases": ("release", "vendor", "product", "version", "channel"),
    "stacks": ("stack", "vendor", "key", "profile", "version"),
    "software": ("software", "vendor", "key"),
    "repositories": ("repo", "vendor", "family", "component"),
    "providers": ("provider", "vendor", "key"),
}


def record_id(collection: str, record: dict) -> str:
    if collection in _NAMED:
        namespace, *fields = _NAMED[collection]
        return ":".join([namespace, *(_segment(record[f]) for f in fields)])

    match collection:
        case "builds":
            parts = ["build", _suffix(record["softwareRef"]), _segment(record["versionRaw"])]
            if "variant" in record:
                parts.append(_segment(record["variant"]))
            return ":".join(parts)
        case "distributions":
            software_key = record["softwareRef"].rsplit(":", 1)[-1]
            return ":".join(["dist", record["publisher"], software_key,
                             record["channel"], _segment(record["releaseLabel"])])
        case "artifacts":
            return f"{record['format']}:sha256:{record['digests']['sha256']}"
        case "sourceSnapshots":
            return f"snapshot:{_suffix(record['sourceRef'])}:sha256:{record['sha256']}"
        case "repositoryIndexes":
            digest = record["snapshotRef"].rsplit(":", 1)[-1]
            return ":".join(["index", _suffix(record["repositoryRef"]), record["suite"],
                             record["component"], record["architecture"], "sha256", digest])
        case "relations":
            omitted = {"id", "evidenceRefs", "verificationRefs"}
            return _content_id("rel", {k: v for k, v in record.items() if k not in omitted})
        case "evidence" | "verifications":
            namespace = "ev" if collection == "evidence" else "verification"
            return _content_id(namespace, {k: v for k, v in record.items() if k != "id"})
        case "sources" | "capabilities":
            # These are registered keys; their spelling is checked by the schema.
            return record["id"]
        case _:
            raise ValueError(f"Unknown collection: {collection}")


def snapshot_id(data: dict) -> str:
    payload = {
        "schemaVersion": data["schemaVersion"],
        "metadata": {"normalizationVersion": data["metadata"]["normalizationVersion"]},
    }
    for name, records in data.items():
        if name not in payload:
            payload[name] = sorted(records, key=lambda row: row["id"])
    return _content_id("registry", payload)
