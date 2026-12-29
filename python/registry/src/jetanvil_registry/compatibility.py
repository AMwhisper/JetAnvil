"""Build the offline JetPack compatibility table without extending the scope of any Provider."""

from hashlib import sha256
import json
import re

from .structure import parse_json

# Pin the reviewed evidence, as for the DEB projection. Never fetch the source URLs here.
PARENT_SHA256 = "f68a3ca88cdaa1e55a709be45645ae94b07a87d7d547aee9d7e8195798747c92"
PROFILE_SHA256 = "ebad353b3205e8fc08757986433df61857c0a5bbc108833a5d1afc90c72ca920"


def _project(graph: dict, profile: dict) -> dict:
    snapshot = graph["metadata"]["snapshotId"]
    if profile["parentSnapshotId"] != snapshot:
        raise ValueError("compatibility profile references another parent")
    hardware = {r["id"]: r["key"] for r in graph["hardware"]}
    releases = {r["id"]: r for r in graph["releases"]}
    platforms = {r["id"]: r for r in graph["platforms"]}
    rows = []
    for edge in graph["relations"]:
        if edge["predicate"] != "targets_platform":
            continue
        release = releases[edge["subject"]]
        platform = platforms[edge["object"]["ref"]]
        if (edge["parseStatus"] != "parsed" or set(edge["scope"]) != {"hardwareRefs"}
                or release["product"] != "jetpack" or platform["kind"] != "l4t"):
            raise ValueError("cannot project this platform relation without losing scope")
        rows.append({
            "jetpack": release["version"], "channel": release["channel"], "l4t": platform["version"],
            "hardware": [hardware[ref] for ref in edge["scope"]["hardwareRefs"]],
        })
    # New platform mappings are explicit additions, never inferred from neighboring BSPs.
    for extra in profile["additionalPlatforms"]:
        rows.append({key: extra[key] for key in ("jetpack", "channel", "l4t", "hardware")})

    stacks = {}
    for stack in profile["stacks"]:
        versions = stack["components"]
        if (set(versions) != {"cuda", "tensorrt", "cudnn"}
                or not all(re.fullmatch(r"[0-9]+\.[0-9]+", v) for v in [stack["ubuntu"], *versions.values()])):
            raise ValueError("expected Ubuntu and CUDA, TensorRT, cuDNN major.minor versions")
        for key, link in stack["sources"].items():
            if key in stacks or not link.startswith("https://developer.nvidia.com/embedded/jetpack"):
                raise ValueError(f"duplicate or invalid JetPack source for {key}")
            stacks[key] = {"ubuntu": stack["ubuntu"], "components": versions, "source": link}

    seen = set()
    for row in rows:
        key = f"{row['jetpack']}:{row['channel']}"
        ref = (key, row["l4t"])
        scope = row["hardware"]
        if ref in seen or key not in stacks:
            raise ValueError(f"duplicate platform or missing stack for {ref}")
        if not scope or len(set(scope)) != len(scope) or not set(scope).issubset(hardware.values()):
            raise ValueError(f"invalid hardware scope for {ref}")
        row["hardware"] = sorted(scope)
        row.update(stacks[key])
        seen.add(ref)
    if {key for key, _ in seen} != set(stacks):
        raise ValueError("stack without a platform mapping")
    rows.sort(key=lambda row: tuple(map(int, row["l4t"].split("."))))
    return {"schemaVersion": 1, "parentSnapshotId": snapshot, "releases": rows}


def compatibility(parent: bytes, profile: bytes) -> bytes:
    if sha256(parent).hexdigest() != PARENT_SHA256 or sha256(profile).hexdigest() != PROFILE_SHA256:
        raise ValueError("SHA256 differs from the frozen JetPack compatibility inputs")
    catalog = _project(parse_json(parent), parse_json(profile))
    return (json.dumps(catalog, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
