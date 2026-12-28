#!/usr/bin/env python3
"""Populate a cache for the frozen JetPack 6.2.1 capture. No packages are installed."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from typing import BinaryIO, NamedTuple
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python/registry/src"))
try:
    from jetanvil_registry.enrichment.capture import INDEXES
finally:
    sys.path.pop(0)

CAPTURE = ROOT / "data/enrichment/jetpack-6.2.1/capture.json"
CAPTURE_SHA256 = "e764ba5ba17c7e460f87116e94c17c35acd84e48fb96f693236110c6856e52a4"
KEY_SHA256 = "576f852981855e5c6cfb9b625ffb51b984ca451f1181b2e70435b005034fad55"


class Asset(NamedTuple):
    url: str
    sha256: str
    size: int | None = None


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def plan(capture: Path) -> dict[str, Asset]:
    raw = capture.read_bytes()
    if hashlib.sha256(raw).hexdigest() != CAPTURE_SHA256:
        raise ValueError("capture.json differs from the pinned JetPack 6.2.1 capture")
    data = json.loads(raw)
    assets = {"jetson.asc": Asset(
        "https://repo.download.nvidia.com/jetson/jetson-ota-public.asc", KEY_SHA256)}
    for name, (_, base, suite, _, release, packages, _) in INDEXES.items():
        source = data["indexes"][name]
        prefix = f"{base}dists/{suite}/"
        if (source["inReleaseUrl"] != prefix + "InRelease"
                or source["url"] != prefix + source["indexPath"]):
            raise ValueError(f"{name}: unexpected repository path")
        signed = Asset(source["inReleaseUrl"], source["inReleaseSha256"])
        if assets.setdefault(release, signed) != signed:
            raise ValueError(f"{name}: inconsistent shared InRelease")
        assets[packages] = Asset(source["url"], source["sha256"], source["sizeBytes"])

    rows = {row["SHA256"]: row for row in data["rows"]}
    for name, inspection in data["inspections"].items():
        row = rows[inspection["packageSha256"]]
        if row["Package"] != name or not re.fullmatch(r"[a-z0-9][a-z0-9+.-]+", name):
            raise ValueError(f"Unexpected package name: {name}")
        base = INDEXES[row["_index"]][1]
        assets[f"debs/{name}.deb"] = Asset(base + row["Filename"], row["SHA256"], int(row["Size"]))
    return assets


def _verify(stream: BinaryIO, asset: Asset, output: BinaryIO | None = None) -> None:
    digest = hashlib.sha256()
    total = 0
    while chunk := stream.read(1024 * 1024):
        total += len(chunk)
        # Only InRelease and the public key have no recorded length.
        if total > (asset.size or 2 * 1024 * 1024):
            raise ValueError(f"Unexpected size for {asset.url}")
        digest.update(chunk)
        if output is not None:
            output.write(chunk)
    if (asset.size is not None and total != asset.size) or digest.hexdigest() != asset.sha256:
        raise ValueError(f"Size or SHA256 mismatch for {asset.url}")


def fetch(path: Path, asset: Asset) -> bool:
    """Return True for a download, False for a verified cache hit."""
    url = urlsplit(asset.url)
    if (url.scheme != "https" or url.netloc not in {"repo.download.nvidia.com", "ports.ubuntu.com"}
            or url.query or url.fragment or ".." in url.path.split("/")):
        raise ValueError(f"Unexpected source URL: {asset.url}")
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError(f"Refusing a symlink in cache: {path}")
    if path.exists():
        with path.open("rb") as cached:
            _verify(cached, asset)
        return False

    path.parent.mkdir(parents=True, exist_ok=True)
    opener = build_opener(NoRedirect())
    tmp = NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False)
    try:
        with tmp, opener.open(asset.url, timeout=90) as response:
            _verify(response, asset, tmp)
            tmp.flush()
            os.fsync(tmp.fileno())
        # A concurrent writer cannot replace a previously verified asset.
        os.link(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path, metavar="CACHE_DIR")
    cache = parser.parse_args().cache
    try:
        assets = plan(CAPTURE)
        downloaded = 0
        for filename, asset in assets.items():
            downloaded += fetch(cache / filename, asset)
        print(f"Verified {len(assets)} cache files ({downloaded} downloaded)")
        return 0
    except (OSError, ValueError) as exc:
        print(f"Cache verification failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
