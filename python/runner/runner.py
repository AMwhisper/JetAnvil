"""JetAnvil's read-only Linux runner. Run with /usr/bin/python3 -I -B -S runner.py."""

import hashlib
import json
import os
import re
import selectors
import stat
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MAX_REQUEST = 64 * 1024
MAX_RESPONSE = 8 * 1024 * 1024
MAX_FILE = 512 * 1024 * 1024
NAME = re.compile(r"[a-z0-9][a-z0-9+.-]*")
ARCH = re.compile(r"[a-z0-9][a-z0-9-]*")
FORMAT = (r"${Package}\t${Version}\t${Architecture}\t${db:Status-Status}\t"
          r"${db:Status-Eflag}\t${Multi-Arch}\t${Provides}\n")
DISCOVER = "device.discover"
INSPECT = "device.inspect"
SAMPLE = {"id": "orin-sample", "label": "Orin Nano 8GB sample",
          "architecture": "arm64", "model": "Jetson Orin Nano 8GB"}


def read_text(path: Path, limit: int = 65536) -> str:
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Input exceeds size limit")
    return data.decode("utf-8")


def optional(path: str) -> str:
    try:
        return read_text(Path(path)).strip("\0\r\n ")
    except (OSError, ValueError):
        return ""


def unique_keys(items: list[tuple]) -> dict:
    data = dict(items)
    if len(data) != len(items):
        raise ValueError("Duplicate JSON key")
    return data


def invalid_constant(_value: str) -> None:
    raise ValueError("Non-finite JSON number")


def decode(text: str):
    return json.loads(text, object_pairs_hook=unique_keys, parse_constant=invalid_constant)


def query(args: list[str], limit: int = 4 * 1024 * 1024) -> str:
    """Bound both the time and memory used by fixed read-only dpkg queries."""
    data = bytearray()
    end = time.monotonic() + 5
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, cwd="/", env={"LC_ALL": "C"}) as child:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                while True:
                    if not selector.select(end - time.monotonic()):
                        raise TimeoutError
                    part = os.read(child.stdout.fileno(), 65536)
                    if not part:
                        break
                    data.extend(part)
                    if len(data) > limit:
                        raise ValueError("Query exceeds size limit")
            if child.wait(timeout=end - time.monotonic()) != 0:
                raise OSError("Query failed")
        finally:
            if child.poll() is None:
                child.kill()
    return data.decode("utf-8")


def architecture() -> str:
    try:
        arch = query(["/usr/bin/dpkg", "--print-architecture"], 128).strip()
        if ARCH.fullmatch(arch):
            return arch
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    machine = os.uname().machine
    return {"aarch64": "arm64", "x86_64": "amd64"}.get(machine, machine)


def tree(key: str) -> list[str]:
    raw = optional("/sys/firmware/devicetree/base/" + key) or optional("/proc/device-tree/" + key)
    return [item for item in raw.split("\0") if item and len(item) <= 256 and item.isprintable()][:64]


def local_device() -> dict:
    device = {"id": "local", "label": "Local host", "architecture": architecture()}
    model = tree("model")
    if model:
        device["model"] = model[0]
    return device


def packages(arch: str, warnings: list[str]) -> tuple[str, list[dict]]:
    try:
        listing = query(["/usr/bin/dpkg-query", "-W", "-f", FORMAT])
    except (OSError, ValueError, subprocess.TimeoutExpired):
        warnings.append("Could not read a complete dpkg inventory within resource limits.")
        return "partial", []
    installed = {}
    foreign = rejected = 0
    for row in listing.splitlines():
        fields = row.split("\t")
        if len(fields) != 7:
            rejected += 1
            continue
        name, version, architecture, status, error, multi, provides = fields
        if status in ("config-files", "not-installed") and error == "ok":
            continue
        if (status != "installed" or error != "ok" or not NAME.fullmatch(name)
                or not ARCH.fullmatch(architecture) or not re.fullmatch(r"[0-9][A-Za-z0-9.+:~-]*", version)
                or multi not in ("", "no", "same", "foreign", "allowed") or len(row) > 16384):
            rejected += 1
            continue
        if architecture not in (arch, "all"):
            foreign += 1
            continue
        if name in installed:
            rejected += 1
            continue
        pkg = {"packageName": name, "packageVersion": version, "architecture": architecture}
        if multi:
            pkg["multiArch"] = multi
        if provides:
            pkg["debProvides"] = provides
        installed[name] = pkg
    if foreign:
        warnings.append(f"Excluded {foreign} foreign-architecture packages from the native inventory.")
    if rejected:
        warnings.append(f"Excluded {rejected} incomplete, malformed or duplicate dpkg records.")
    if not installed:
        warnings.append("No fully configured native packages were found.")
    state = "partial" if foreign or rejected or not installed else "complete"
    return state, list(installed.values())


def library_path(path: Path) -> bool:
    return path.anchor == "/" and ".." not in path.parts and path.parts[1:2] in (("usr",), ("lib",))


def catalog() -> dict[str, list[str]]:
    # This build-generated allowlist belongs to the installed extension. Neither
    # project configuration nor RPC parameters can add a file to the probe.
    source = ROOT / "catalog.json"
    if source.is_symlink():
        raise ValueError("Unexpected catalog symlink")
    rows = decode(read_text(source))
    if not isinstance(rows, list) or len(rows) > 128:
        raise ValueError("Invalid probe catalog")
    entries = {}
    for row in rows:
        if not isinstance(row, dict) or row.keys() != {"packageName", "path"}:
            raise ValueError("Invalid probe entry")
        name, path = row["packageName"], row["path"]
        if (not isinstance(name, str) or not NAME.fullmatch(name) or not isinstance(path, str)
                or not library_path(Path(path)) or str(Path(path)) != path or not path.isprintable()
                or path in entries.setdefault(name, [])):
            raise ValueError("Invalid probe path")
        entries[name].append(path)
    return entries


def digest(path: str) -> str:
    # CUDA and TensorRT libraries can be symlinks. Check the opened file as
    # well as the catalog path before hashing. Never load or execute the file.
    resolved = Path(path).resolve(strict=True)
    if not library_path(resolved):
        raise ValueError("Unsupported file location")
    fd = os.open(resolved, os.O_RDONLY | os.O_NONBLOCK | os.O_NOCTTY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        actual = Path(os.readlink(f"/proc/self/fd/{fd}"))
        before = os.fstat(fd)
        if not library_path(actual) or not stat.S_ISREG(before.st_mode) or before.st_size > MAX_FILE:
            raise ValueError("Unsupported file")
        sha = hashlib.sha256()
        size = 0
        while chunk := stream.read(1024 * 1024):
            size += len(chunk)
            if size > before.st_size:
                raise ValueError("File changed")
            sha.update(chunk)
        after = os.fstat(fd)
        if size != before.st_size or before.st_mtime_ns != after.st_mtime_ns:
            raise ValueError("File changed")
        return sha.hexdigest()


def observe_files(installed: list[dict], warnings: list[str]) -> None:
    try:
        probes = catalog()
    except (ValueError, OSError, RecursionError):
        warnings.append("Provider file catalog unavailable or invalid. File checks skipped.")
        return
    for pkg in installed:
        for path in probes.get(pkg["packageName"], []):
            try:
                item = {"path": path, "present": True, "sha256": digest(path)}
            except FileNotFoundError:
                item = {"path": path, "present": False}
            except (OSError, ValueError, RuntimeError):
                warnings.append(f"Could not verify provider file {path}.")
                continue
            pkg.setdefault("files", []).append(item)


def inspect_local() -> dict:
    device = local_device()
    warnings = []
    inventory, installed = packages(device["architecture"], warnings)
    observe_files(installed, warnings)
    markers = ("/.dockerenv", "/run/.containerenv", "/run/systemd/container")
    container = any(Path(path).exists() for path in markers)
    result = {
        "deviceId": "local", "capturedAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "architecture": device["architecture"], "mode": "container" if container else "native",
        "compatible": tree("compatible"), "inventory": inventory, "installed": installed,
        "warnings": warnings,
    }
    if "model" in device:
        result["model"] = device["model"]
    for line in optional("/etc/os-release").splitlines():
        if line.startswith("PRETTY_NAME="):
            result["os"] = line.partition("=")[2].strip("\"'")[:256]
            break
    tegra = optional("/etc/nv_tegra_release")
    release = re.match(r"#\s*R(\d+)\s+\(release\),\s*REVISION:\s*(\d+(?:\.\d+)*)(?:,|$)", tegra)
    if release:
        result["l4t"] = ".".join(release.groups())
    elif tegra:
        warnings.append("Unrecognized L4T release file.")
    for pkg in installed:
        if pkg["packageName"] == "nvidia-jetpack":
            result["jetpack"] = pkg["packageVersion"].split("-", 1)[0]
    total = re.search(r"^MemTotal:\s*(\d+)\s+kB$", optional("/proc/meminfo"), re.MULTILINE)
    if total:
        result["memoryMiB"] = int(total.group(1)) // 1024
    else:
        warnings.append("MemTotal was unavailable.")
    try:
        space = os.statvfs("/")
        result["freeBytes"] = max(0, space.f_bavail) * space.f_frsize
    except OSError:
        warnings.append("Root filesystem free space was unavailable.")
    return result


def packet(request_id, *, result=None, code=None, message=None) -> bytes:
    payload = {"result": result} if code is None else {"error": {"code": code, "message": message}}
    response = {"jsonrpc": "2.0", "id": request_id, **payload}
    return (json.dumps(response, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode()


class Session:
    initialized = False

    def handle(self, raw: bytes) -> bytes:
        try:
            request = decode(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            return packet(None, code=-32700, message="Invalid UTF-8 JSON.")
        if (not isinstance(request, dict) or request.get("jsonrpc") != "2.0"
                or type(request.get("id")) is not int or abs(request["id"]) > 2**53 - 1
                or not isinstance(request.get("method"), str)
                or request.keys() - {"id", "jsonrpc", "method", "params"}):
            return packet(None, code=-32600, message="Invalid request.")
        rid, method, params = request["id"], request["method"], request.get("params", {})
        if method not in ("initialize", DISCOVER, INSPECT):
            return packet(rid, code=-32601, message="Unknown method.")
        if method == "initialize":
            if self.initialized:
                return packet(rid, code=-32003, message="Runner already initialized.")
            if (not isinstance(params, dict) or params.keys() != {"protocolVersion"}
                    or type(params["protocolVersion"]) is not int):
                return packet(rid, code=-32602, message="Invalid initialization parameters.")
            if params["protocolVersion"] != 1:
                return packet(rid, code=-32002, message="Unsupported protocol version.")
            self.initialized = True
            return packet(rid, result={"protocolVersion": 1, "runnerVersion": "0.2.9",
                                       "capabilities": [DISCOVER, INSPECT]})
        if not self.initialized:
            return packet(rid, code=-32001, message="Initialize the runner first.")
        try:
            sample = ROOT / "orin-sample.json"
            if method == DISCOVER and params == {}:
                result = {"devices": [local_device()]}
                if sample.is_file() and not sample.is_symlink():
                    result["devices"].append(SAMPLE)
            elif method == INSPECT and params == {"deviceId": "local"}:
                result = inspect_local()
            elif (method == INSPECT and params == {"deviceId": SAMPLE["id"]}
                  and sample.is_file() and not sample.is_symlink()):
                result = decode(read_text(sample, MAX_RESPONSE))
                if not isinstance(result, dict) or result.get("deviceId") != SAMPLE["id"]:
                    raise ValueError("Invalid sample identity")
            else:
                return packet(rid, code=-32602, message="Invalid parameters or unknown device.")
            output = packet(rid, result=result)
            if len(output) <= MAX_RESPONSE:
                return output
            return packet(rid, code=-32603, message="Device response exceeds size limit.")
        except (OSError, ValueError, RecursionError):
            return packet(rid, code=-32603, message="Unable to inspect this device.")


def main() -> None:
    session = Session()
    while line := sys.stdin.buffer.readline(MAX_REQUEST + 1):
        if len(line) > MAX_REQUEST:
            while line and not line.endswith(b"\n"):
                line = sys.stdin.buffer.readline(MAX_REQUEST + 1)
            response = packet(None, code=-32600, message="Request exceeds size limit.")
        else:
            response = session.handle(line)
        sys.stdout.buffer.write(response)
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass
