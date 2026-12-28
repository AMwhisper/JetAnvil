"""Reproduce package and ELF evidence from a local cache of signed ARM64 inputs."""

import gzip
import hashlib
import lzma
from datetime import datetime, timezone
from pathlib import Path

from .candidates import select_rows
from .files import inspect_deb
from .signed import verify_index

_JETSON = "https://repo.download.nvidia.com/jetson/"
_UBUNTU = "https://ports.ubuntu.com/ubuntu-ports/"
# Index ID -> vendor, base URL, distribution, component, cache names and signed label.
INDEXES = {
    "common": ("nvidia", _JETSON + "common/", "r36.4", "main",
               "common-InRelease", "common-Packages.gz", "L4T Jetson r36.4"),
    "t234": ("nvidia", _JETSON + "t234/", "r36.4", "main",
             "t234-InRelease", "t234-Packages.gz", "L4T Jetson T234 r36.4"),
    "jammy-main": ("ubuntu", _UBUNTU, "jammy", "main",
                   "jammy-InRelease", "jammy-main", "Ubuntu"),
    "jammy-universe": ("ubuntu", _UBUNTU, "jammy", "universe",
                       "jammy-InRelease", "jammy-universe", "Ubuntu"),
}
_FIELDS = ("Package", "Version", "Architecture", "Filename", "SHA256", "Size", "Installed-Size",
           "Multi-Arch", "Depends", "Pre-Depends", "Provides", "Conflicts", "Breaks", "Replaces")


def index_rows(cache: Path, name: str) -> tuple[dict, list[dict]]:
    try:
        import apt_pkg
    except ImportError as exc:
        raise ValueError("Index capture requires system python3-apt") from exc

    vendor, base, suite, component, release, packages, label = INDEXES[name]
    result = verify_index(cache / release, cache / packages, vendor=vendor, suite=suite,
                          component=component, jetson_key=cache / "jetson.asc")
    if result["label"] != label:
        raise ValueError(f"{name}: signed repository label differs")
    raw = (cache / packages).read_bytes()
    if hashlib.sha256(raw).hexdigest() != result["sha256"]:
        raise ValueError(f"{name}: Packages changed during capture")
    unpacked = (gzip if vendor == "nvidia" else lzma).decompress(raw)
    rows = []
    for paragraph in unpacked.strip().split(b"\n\n"):
        section = apt_pkg.TagSection(paragraph + b"\n")
        row = {key: section[key] for key in _FIELDS if key in section}
        rows.append({"_index": name, **row})
    url = f"{base}dists/{suite}/"
    result.update(url=url + result["indexPath"], inReleaseUrl=url + "InRelease", rowCount=len(rows))
    return result, rows


def capture(cache: Path, parent: dict, catalog: dict) -> dict:
    """Read only local files. Capture time is kept separate from upstream release dates."""
    if parent["metadata"]["snapshotId"] != catalog["parentSnapshotId"]:
        raise ValueError("The selected JetPack catalog requires the pinned parent snapshot")
    indexes, rows = {}, []
    for name in INDEXES:
        indexes[name], entries = index_rows(cache, name)
        rows.extend(entries)
    roots = {row["digests"]["sha256"] for row in parent["artifacts"]}
    roots.update(target["sha256"] for target in catalog["inspect"].values())
    selected = select_rows(rows, roots)
    packages = {r["SHA256"]: r for r in selected}
    inspections = {}
    for name, request in catalog["inspect"].items():
        digest = request["sha256"]
        package = packages[digest]
        if name != package["Package"] or "/" in name:
            raise ValueError(f"{name}: inspection request differs from the pinned package")
        files = inspect_deb(cache / "debs" / f"{name}.deb", package, request["paths"])
        inspections[name] = {"packageSha256": digest, "files": files}
    checked = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    return {"checkedAt": checked, "indexes": indexes, "rows": selected, "inspections": inspections}
