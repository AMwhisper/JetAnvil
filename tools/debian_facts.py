#!/usr/bin/env python3
"""Build offline comparison ranks and virtual names for Core using system libapt."""

import argparse
import json
import re
import sys
from functools import cmp_to_key
from pathlib import Path
from tempfile import NamedTemporaryFile

try:
    import apt_pkg
except ImportError:
    sys.exit("Use /usr/bin/python3 with python3-apt to build Debian facts")


def version(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9][A-Za-z0-9.+:~-]*", value):
        raise ValueError(f"Invalid Debian version {value!r}")
    return value


def parse_provides(raw: str) -> list[dict]:
    """An unversioned Provides offers no version even when the DEB has one."""
    if not isinstance(raw, str) or "\0" in raw:
        raise ValueError("Expected a Provides declaration")
    groups = apt_pkg.parse_depends(raw, False, "arm64")
    if len(groups) != raw.count(",") + 1 or "|" in raw:
        raise ValueError(f"Incomplete or alternative Provides declaration {raw!r}")
    offers = []
    for group in groups:
        (name, offered, operator), = group
        if operator not in ("", "=") or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9+.-]*", name):
            raise ValueError(f"Unsupported Provides declaration {raw!r}")
        entry = {"packageName": name}
        if operator:
            entry["version"] = version(offered)
        offers.append(entry)
    return offers


def facts(graph: dict, installed: list[dict]) -> dict:
    apt_pkg.init()
    if graph["schemaVersion"] != 2 or not isinstance(installed, list):
        raise ValueError("Expected a Registry v2 snapshot and an installed package list")
    versions = set()
    provides = {}
    packages = [a for a in graph["artifacts"] if a["format"] == "deb"]
    for pkg in packages + installed:
        versions.add(version(pkg["packageVersion"]))
        if "debProvides" in pkg:
            raw = pkg["debProvides"]
            offers = parse_provides(raw)
            provides[raw] = offers
            versions.update(offer["version"] for offer in offers if "version" in offer)
    for edge in graph["relations"]:
        obj = edge["object"]
        if obj.get("kind") == "deb":
            for group in obj["groups"]:
                versions.update(version(atom["version"]) for atom in group["anyOf"] if "version" in atom)

    # Different strings may compare equal under Debian semantics, e.g. 1.01 and 1.1.
    ranks = {}
    previous = None
    rank = 0
    for item in sorted(versions, key=cmp_to_key(apt_pkg.version_compare)):
        if previous is not None and apt_pkg.version_compare(previous, item) != 0:
            rank += 1
        ranks[item] = rank
        previous = item
    return {"formatVersion": 1, "snapshotId": graph["metadata"]["snapshotId"],
            "ranks": ranks, "provides": provides}


def write_facts(out: Path, content: bytes, *inputs: Path | None):
    if out.is_symlink() or any(path and out.resolve() == path.resolve() for path in inputs):
        raise ValueError(f"Refusing to overwrite input or symlink {out}")
    if out.exists():
        old = out.read_bytes()
        if old == content:
            return
        prior = json.loads(old)
        if prior.get("formatVersion") != 1 or prior.keys() != {
                "formatVersion", "snapshotId", "ranks", "provides"}:
            raise ValueError(f"Refusing to overwrite unrelated file {out}")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = NamedTemporaryFile(dir=out.parent, delete=False)
    staged = Path(tmp.name)
    try:
        with tmp:
            tmp.write(content)
        staged.replace(out)
    finally:
        staged.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    device = parser.add_mutually_exclusive_group()
    device.add_argument("--device", type=Path, help="also include versions and Provides from installed[]")
    device.add_argument("--device-stdin", action="store_true", help="read installed[] as JSON from stdin")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check", type=Path, help="compare existing facts without writing")
    mode.add_argument("--out", type=Path, help="write comparison facts")
    mode.add_argument("--stdout", action="store_true", help="write only the comparison JSON to stdout")
    args = parser.parse_args()
    try:
        graph = json.loads(args.snapshot.read_bytes())
        if args.device_stdin:
            limit = 8 * 1024 * 1024
            raw = sys.stdin.buffer.read(limit + 1)
            if len(raw) > limit:
                raise ValueError("Device input exceeds 8 MiB")
            installed = json.loads(raw.decode("utf-8"))["installed"]
        else:
            installed = json.loads(args.device.read_bytes())["installed"] if args.device else []
        data = facts(graph, installed)
        content = (json.dumps(data, sort_keys=True, indent=2) + "\n").encode()
        if args.stdout:
            sys.stdout.buffer.write(content)
            return 0
        if args.check:
            if args.check.read_bytes() != content:
                raise ValueError(f"{args.check} differs from regenerated Debian facts")
        else:
            write_facts(args.out, content, args.snapshot, args.device)
        print(f"OK Debian facts ({len(data['ranks'])} versions, {len(data['provides'])} Provides declarations)")
        return 0
    except (OSError, KeyError, ValueError, AttributeError, TypeError, RecursionError, apt_pkg.Error) as exc:
        detail = "Invalid input or unavailable comparison facts" if args.device_stdin else exc
        print(f"Debian facts error: {detail}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
