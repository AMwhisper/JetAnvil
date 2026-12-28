"""Static evidence from digest-bound DEBs. Never install or execute package contents."""

import hashlib
import mmap
import os
import posixpath
import re
import subprocess
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory, TemporaryFile
from typing import BinaryIO


_OPTIONS = ("--onnx", "--fp16", "--saveEngine", "--loadEngine", "--skipInference",
            "--shapes", "--minShapes", "--optShapes", "--maxShapes")


def _copy_digest(source: BinaryIO, destination: Path) -> str:
    digest = hashlib.sha256()
    with destination.open("wb") as output:
        while block := source.read(1024 * 1024):
            digest.update(block)
            output.write(block)
    return digest.hexdigest()


def _run(*args, stdout=subprocess.PIPE) -> str:
    result = subprocess.run(args, stdout=stdout, stderr=subprocess.PIPE, text=True,
                            env={**os.environ, "LC_ALL": "C"})
    if result.returncode or "Error:" in result.stderr:
        raise ValueError(f"{args[0]} failed: {result.stderr.strip()}")
    return result.stdout or ""


def _verify(path: Path, package: dict, archive: Path) -> None:
    if package["Architecture"] != "arm64":
        raise ValueError("expected an arm64 DEB")
    if path.stat().st_size != int(package["Size"]):
        raise ValueError("DEB size differs from Packages")
    # Inspect the same bytes we hash, even if the caller replaces the source path.
    with path.open("rb") as source:
        if _copy_digest(source, archive) != package["SHA256"]:
            raise ValueError("DEB SHA256 differs from Packages")
    fields = ("Package", "Version", "Architecture")
    control = _run("dpkg-deb", "--field", archive, *fields)
    actual = dict(line.split(": ", 1) for line in control.splitlines())
    for name in fields:
        if actual.get(name) != package[name]:
            raise ValueError(f"DEB {name} differs from Packages")


def _members(archive: tarfile.TarFile) -> dict[str, tarfile.TarInfo]:
    members = {}
    for entry in archive:
        if entry.name.startswith("/") or ".." in entry.name.split("/"):
            raise ValueError(f"invalid archive member: {entry.name}")
        path = posixpath.normpath("/" + entry.name)
        if path in members:
            raise ValueError(f"duplicate archive member: {path}")
        members[path] = entry
    return members


def _resolve(members: dict[str, tarfile.TarInfo], target: str) -> tuple[str, tarfile.TarInfo]:
    if not target.startswith("/") or target.startswith("//") or posixpath.normpath(target) != target:
        raise ValueError(f"expected a canonical absolute path: {target}")
    # Resolve only names from this package. Never follow a link on the host.
    path, seen = target, set()
    while path in members:
        if path in seen:
            raise ValueError(f"link cycle for {target}")
        seen.add(path)
        entry = members[path]
        if entry.isreg():
            return path, entry
        if not (entry.issym() or entry.islnk()):
            raise ValueError(f"expected a regular file: {target}")
        base = posixpath.dirname(path) if entry.issym() else "/"
        path = posixpath.normpath(posixpath.join(base, entry.linkname))
    raise ValueError(f"missing package member: {path}")


def _elf(file: Path, target: str) -> dict:
    # readelf also accepts ar archives and would describe their nested members.
    with file.open("rb") as source:
        if source.read(4) != b"\x7fELF":
            raise ValueError(f"expected an ELF file: {target}")
    info = _run("readelf", "--wide", "--file-header", "--dynamic", file)
    if not all(re.search(pattern, info, re.M) for pattern in (
        r"^\s*Class:\s+ELF64$", r"^\s*Machine:\s+AArch64$",
        r"^\s*Data:.*little endian$", r"^\s*Type:\s+(EXEC|DYN)\b",
    )):
        raise ValueError(f"expected a little-endian AArch64 ELF executable or library: {target}")
    soname = re.search(r"\(SONAME\).*?\[([^\]]+)\]", info)
    fields = {
        "machine": "AArch64",
        "needed": re.findall(r"\(NEEDED\).*?\[([^\]]+)\]", info),
        "soname": soname.group(1) if soname else None,
    }
    if posixpath.basename(target) == "trtexec":
        # An embedded option token records only a static observation.
        with file.open("rb") as source, mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) as data:
            fields["embeddedOptions"] = [
                option for option in _OPTIONS if data.find(b"\0" + option.encode() + b"\0") >= 0
            ]
    return fields


def inspect_deb(path: Path, package: dict, targets: list[str]) -> list[dict]:
    """Inspect absolute paths in request order, including package-local library links."""
    if (not targets or any(not isinstance(path, str) for path in targets)
            or len(set(targets)) != len(targets)):
        raise ValueError("expected a nonempty list of unique target paths")
    records = []
    try:
        with TemporaryDirectory() as directory, TemporaryFile() as payload:
            archive = Path(directory) / "package.deb"
            scratch = Path(directory) / "member"
            _verify(path, package, archive)
            # Stream to anonymous storage so links appearing after their targets can
            # resolve in a single decompression. No archive name becomes a host path.
            _run("dpkg-deb", "--fsys-tarfile", archive, stdout=payload)
            payload.seek(0)
            with tarfile.open(fileobj=payload, mode="r:") as contents:
                members = _members(contents)
                for target in targets:
                    resolved, entry = _resolve(members, target)
                    with contents.extractfile(entry) as source:
                        digest = _copy_digest(source, scratch)
                    records.append({
                        "path": target, "member": resolved, "sha256": digest,
                        "sizeBytes": entry.size, "executable": bool(entry.mode & 0o111),
                        **_elf(scratch, target),
                    })
    except (OSError, tarfile.TarError, KeyError, TypeError) as exc:
        raise ValueError(f"cannot inspect {path}: {exc}") from exc
    return records
