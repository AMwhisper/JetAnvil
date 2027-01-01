"""Linux inspection, SSH workspaces, verified releases and interactive SSH sessions."""

import base64
import codecs
import errno
import fcntl
import hashlib
import heapq
import io
import json
import os
import re
import secrets
import select
import selectors
import signal
import socket
import shutil
import stat
import struct
import subprocess
import sys
import sysconfig
import tempfile
import termios
import threading
import time
import unicodedata
from collections import deque
from contextlib import ExitStack, contextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path

BUNDLE = globals().get("__jetanvil_bundle__")
ROOT = Path(__file__).resolve().parent if BUNDLE is None else None
MAX_REQUEST = (64 if BUNDLE is None else 512) * 1024
MAX_RESPONSE = 8 * 1024 * 1024
MAX_FILE = 1024 * 1024 * 1024  # TensorRT 11 ships a ~910 MB libnvinfer on ARM64.
NAME = re.compile(r"[a-z0-9][a-z0-9+.-]*")
ARCH = re.compile(r"[a-z0-9][a-z0-9-]*")
FORMAT = (r"${Package}\t${Version}\t${Architecture}\t${db:Status-Status}\t"
          r"${db:Status-Eflag}\t${Multi-Arch}\t${Provides}\n")
DISCOVER = "device.discover"
INSPECT = "device.inspect"
DEVICE_SAMPLE = "device.sample"
DEVICE_HEADLESS = "device.headless"
DEVICE_RUNTIME = "device.runtime"
WEB_PROBE = "web.probe"
APT_INSPECT = "apt.inspect"
APT_INSTALL = "apt.install"
ENV_INSPECT = "environment.inspect"
ENV_INSTALL = "environment.install"
ENV_RESOLVE = "environment.resolve"
ENV_PREPARE = "environment.prepare"
STATUS = "workspace.status"
PREPARE = "workspace.prepare"
ART_STATUS = "artifact.status"
BEGIN = "artifact.begin"
CHUNK = "artifact.chunk"
COMMIT = "artifact.commit"
ABORT = "artifact.abort"
ARTIFACT_METHODS = (ART_STATUS, BEGIN, CHUNK, COMMIT, ABORT)
PROJECT_STATUS = "project.status"
PROJECT_BEGIN = "project.begin"
PROJECT_CHUNK = "project.chunk"
PROJECT_COMMIT = "project.commit"
PROJECT_ABORT = "project.abort"
PROJECT_METHODS = (PROJECT_STATUS, PROJECT_BEGIN, PROJECT_CHUNK, PROJECT_COMMIT, PROJECT_ABORT)
PROJECT_INSPECT = "project.inspect"
PROJECT_LIBRARIES = "project.libraries"
PROJECT_HISTORY = "project.history"
PROJECT_VERIFY = "project.verify"
PROJECT_ROLLBACK = "project.rollback"
PROJECT_STABLE = "project.stable"
PROJECT_DELETE = "project.delete"
PROJECT_COMPARE = "project.compare"
UNINSTALL_PREVIEW = "project.uninstallPreview"
PROJECT_UNINSTALL = "project.uninstall"
RELEASE_METHODS = (PROJECT_HISTORY, PROJECT_VERIFY, PROJECT_ROLLBACK, PROJECT_STABLE, PROJECT_DELETE, PROJECT_COMPARE)
SERVICE_STATUS = "service.status"
SERVICE_INSTALL = "service.install"
SERVICE_CONTROL = "service.control"
SERVICE_LOGS = "service.logs"
SERVICE_METHODS = (SERVICE_STATUS, SERVICE_INSTALL, SERVICE_CONTROL, SERVICE_LOGS)
SESSION_STATUS = "session.status"
SESSION_CONTROL = "session.control"
WORKSPACE_VERIFY = "workspace.verify"
WORKSPACE_ROLLBACK = "workspace.rollback"
WORKSPACE_METHODS = (WORKSPACE_VERIFY, WORKSPACE_ROLLBACK)
FILES_LIST = "files.list"
FILES_BEGIN = "files.begin"
FILES_CHUNK = "files.chunk"
FILES_COMMIT = "files.commit"
FILES_ABORT = "files.abort"
FILES_METHODS = (FILES_LIST, FILES_BEGIN, FILES_CHUNK, FILES_COMMIT, FILES_ABORT)
PROCESS_START = "process.start"
PROCESS_POLL = "process.poll"
PROCESS_STOP = "process.stop"
PROCESS_METHODS = (PROCESS_START, PROCESS_POLL, PROCESS_STOP)
PROCESS_DASHBOARD = "process.dashboard"
DEBUG_START = "debug.start"
DEBUG_POLL = "debug.poll"
DEBUG_STOP = "debug.stop"
DEBUG_METHODS = (DEBUG_START, DEBUG_POLL, DEBUG_STOP)
DEBUGPY_INSPECT = "debugpy.inspect"
DEBUGPY_INSTALL = "debugpy.install"
START = "engine.start"
POLL = "engine.poll"
CANCEL = "engine.cancel"
ENGINE_METHODS = (START, POLL, CANCEL)
DEPLOY_START = "deployment.start"
DEPLOY_POLL = "deployment.poll"
DEPLOY_CANCEL = "deployment.cancel"
DEPLOY_METHODS = (DEPLOY_START, DEPLOY_POLL, DEPLOY_CANCEL)
DEPLOY_FRAME = "deployment.frame"
VIDEO_START = "video.start"
VIDEO_FRAME = "video.frame"
VIDEO_POLL = "video.poll"
VIDEO_FINISH = "video.finish"
VIDEO_CANCEL = "video.cancel"
VIDEO_NEXT = "video.next"
VIDEO_METHODS = (VIDEO_START, VIDEO_FRAME, VIDEO_POLL, VIDEO_FINISH, VIDEO_CANCEL, VIDEO_NEXT)
METHODS = [DISCOVER, INSPECT]
if BUNDLE is not None:
    METHODS.extend((STATUS, PREPARE, *ARTIFACT_METHODS, *ENGINE_METHODS, *DEPLOY_METHODS, DEPLOY_FRAME,
                    *VIDEO_METHODS, *PROJECT_METHODS, *PROCESS_METHODS, *DEBUG_METHODS, PROJECT_INSPECT, DEVICE_SAMPLE,
                    ENV_INSPECT, ENV_INSTALL, ENV_RESOLVE, ENV_PREPARE, *RELEASE_METHODS, *SERVICE_METHODS, *FILES_METHODS,
                    APT_INSPECT, APT_INSTALL, *WORKSPACE_METHODS, SESSION_STATUS, SESSION_CONTROL,
                    DEBUGPY_INSPECT, DEBUGPY_INSTALL, UNINSTALL_PREVIEW, PROJECT_UNINSTALL,
                    DEVICE_HEADLESS, WEB_PROBE, DEVICE_RUNTIME, PROCESS_DASHBOARD, PROJECT_LIBRARIES))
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


def query(args: list[str], limit: int = 4 * 1024 * 1024, timeout: float = 5,
          *, env=None, cwd="/", merge_errors=False) -> str:
    """Bound both the time and memory used by system queries."""
    data = bytearray()
    end = time.monotonic() + timeout
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT if merge_errors else subprocess.DEVNULL,
                          cwd=cwd, env=env or {"LC_ALL": "C"}) as child:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                while True:
                    if time.monotonic() >= end or not selector.select(end - time.monotonic()):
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
    if BUNDLE is None:
        source = ROOT / "catalog.json"
        if source.is_symlink():
            raise ValueError("Unexpected catalog symlink")
        rows = decode(read_text(source))
    else:
        rows = BUNDLE["catalog"]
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


def jetson_probe(installed):
    # Read fixed OS paths and package evidence. Inspection never starts a user
    # manager, loads a model, initializes CUDA or executes the build tool.
    release = dict(line.split("=", 1) for line in optional("/etc/os-release").splitlines() if "=" in line)
    ubuntu = release.get("VERSION_ID", "").strip('"') if release.get("ID", "").strip('"') == "ubuntu" else ""
    tracking = ("children" if process_children_file().is_file() else
                "proc-stat" if Path("/proc/self/stat").is_file() and hasattr(os, "waitid") else "unavailable")
    runtime = ("session" if os.environ.get("XDG_RUNTIME_DIR") else
               "discovered" if user_runtime_directory() else "missing")
    result = {"kernel": os.uname().release, "ubuntu": ubuntu or "unknown",
              "processTracking": tracking, "userRuntime": runtime}
    tool = tensorrt_tool(installed)
    if tool:
        result["tool"] = tool
    return result


def l4t_release(text):
    release = re.match(r"#\s*R(\d+)\s+\(release\),\s*REVISION:\s*(\d+(?:\.\d+)*)(?:,|$)", text)
    return ".".join(release.groups()) if release else None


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
    release = l4t_release(tegra)
    if release:
        result["l4t"] = release
        if device["architecture"] == "arm64":
            result["jetson"] = jetson_probe(installed)
    elif tegra:
        warnings.append("Unrecognized L4T release file.")
    for pkg in installed:
        if pkg["packageName"] == "nvidia-jetpack":
            # NVIDIA publishes both 6.2.1+b38 and 6.2.1-b38. Keep the full
            # Debian coordinate in installed[] for independent checks.
            result["jetpack"] = re.sub(r"^(\d+\.\d+(?:\.\d+)?)[+-]b\d+(?:-[\d.]+)?$", r"\1", pkg["packageVersion"])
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


def packet(request_id, *, result=None, code=None, message=None, data=None) -> bytes:
    payload = {"result": result} if code is None else {"error": {"code": code, "message": message}}
    if code is not None and data is not None:
        payload["error"]["data"] = data
    response = {"jsonrpc": "2.0", "id": request_id, **payload}
    return (json.dumps(response, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode()


PROJECT_KEY = re.compile(r"[a-f0-9]{32}")
ENVIRONMENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
SHA256 = re.compile(r"[a-f0-9]{64}")
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
WORK_DIRS = ("inputs", "build", "deploy", "logs")
MANIFEST = "manifest.json"
CONFIG = "environment.json"
ARTIFACTS = "artifacts.json"
ROLE_PAIRS = {"build": ["model", "application"], "existing": ["application", "engine"]}
MAX_ARTIFACT = 8 * 1024 ** 3
MAX_CHUNK = 256 * 1024


def workspace_params(params, prepare: bool) -> bytes | None:
    keys = {"projectKey": PROJECT_KEY, "environment": ENVIRONMENT, "sha256": SHA256}
    if (not isinstance(params, dict) or params.keys() != (keys.keys() | ({"config"} if prepare else set()))
            or any(not isinstance(params[k], str) or not pattern.fullmatch(params[k])
                   for k, pattern in keys.items())):
        raise ValueError
    if not prepare:
        return None
    text = params["config"]
    if not isinstance(text, str):
        raise ValueError
    data = text.encode("utf-8")
    if hashlib.sha256(data).hexdigest() != params["sha256"]:
        raise ValueError
    checked_configuration(text, params["environment"])
    return data


def checked_configuration(text: str, environment: str) -> dict:
    obj = decode(text)
    if (not isinstance(obj, dict) or obj.keys() != {"version", "project", "environment", "configuration"}
            or type(obj["version"]) is not int or obj["version"] != 1
            or not isinstance(obj["project"], str) or not obj["project"].strip()
            or obj["environment"] != environment or not isinstance(obj["configuration"], dict)):
        raise ValueError
    return obj["configuration"]


def directory(stack: ExitStack, parent: int, name: str, create: bool) -> int | None:
    """Walk one fixed component, retaining the directory descriptor for all subsequent I/O."""
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    try:
        fd = os.open(name, DIR_FLAGS, dir_fd=parent)
    except FileNotFoundError:
        if create:
            raise
        return None
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError
    return fd


@contextmanager
def private_file(folder: int, name: str, limit: int):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_NOCTTY, dir_fd=folder)
    except FileNotFoundError:
        yield None
        return
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > limit):
            raise ValueError
        with os.fdopen(fd, "rb", closefd=False) as stream:
            yield stream
            if os.fstat(fd).st_ctime_ns != info.st_ctime_ns:
                raise ValueError
    finally:
        os.close(fd)


def workspace_file(folder: int, name: str, limit: int) -> bytes | None:
    with private_file(folder, name, limit) as stream:
        if stream is None:
            return None
        data = stream.read(limit + 1)
        if len(data) > limit or len(data) != os.fstat(stream.fileno()).st_size:
            raise ValueError
        return data


def atomic_write(folder: int, name: str, data: bytes) -> None:
    temporary = ".pending-" + secrets.token_hex(16)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(temporary, flags, 0o600, dir_fd=folder)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(fd, 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)
        os.fsync(folder)
    except BaseException:
        try:
            os.unlink(temporary, dir_fd=folder)
        except FileNotFoundError:
            pass
        raise


def open_workspace(stack: ExitStack, params: dict, data: bytes | None = None, *, exclusive=False):
    """Return the result and descriptors for the lifetime of stack."""
    key, environment, expected = params["projectKey"], params["environment"], params["sha256"]
    parts = (".jetanvil", "workspaces", key)
    identity = {"version": 1, "projectKey": key, "environment": environment}
    result = {"path": "/".join(("~", *parts, environment)), "environment": environment,
              "state": "missing", "changed": False}
    prepare = data is not None
    home = os.environ.get("HOME", "")
    if not os.path.isabs(home) or home == "/":
        raise ValueError
    parent = os.open(home, DIR_FLAGS)
    stack.callback(os.close, parent)
    if os.fstat(parent).st_uid != os.geteuid():
        raise ValueError
    for part in parts:
        parent = directory(stack, parent, part, prepare)
        if parent is None:
            return result, None, None, None
    # Concurrent sessions must not race to adopt or replace one another's inputs.
    lock = fcntl.LOCK_EX if prepare or exclusive else fcntl.LOCK_SH
    fcntl.flock(parent, lock | fcntl.LOCK_NB)
    root = directory(stack, parent, environment, False)
    if root is None:
        if not prepare:
            return result, None, None, None
        os.mkdir(environment, 0o700, dir_fd=parent)
        root = directory(stack, parent, environment, False)
        if root is None:
            raise ValueError
        manifest = {**identity, "sha256": expected, "pending": expected}
        atomic_write(root, MANIFEST, json.dumps(manifest).encode())
    else:
        manifest = decode((workspace_file(root, MANIFEST, 1024) or b"").decode("utf-8"))
        if (not isinstance(manifest, dict) or type(manifest.get("version")) is not int
                or any(manifest.get(k) != v for k, v in identity.items())
                or manifest.keys() - {"version", "projectKey", "environment", "sha256", "pending"}
                or "sha256" not in manifest
                or any(not isinstance(manifest[k], str) or not SHA256.fullmatch(manifest[k])
                       for k in ("sha256", "pending") if k in manifest)):
            raise ValueError
    folders = {part: directory(stack, root, part, False) for part in WORK_DIRS}
    inputs = folders["inputs"]
    previous = workspace_file(inputs, CONFIG, MAX_REQUEST) if inputs is not None else None
    actual = hashlib.sha256(previous).hexdigest() if previous is not None else None
    if actual is not None:
        result["sha256"] = actual
    complete = (None not in folders.values() and "pending" not in manifest
                and expected == actual == manifest["sha256"])
    result["state"] = "ready" if complete else "stale"
    if complete or not prepare:
        return result, inputs, previous, folders
    # Accept either side of an interrupted write. Never overwrite unrelated
    # or externally edited configuration, even if it matches a new request.
    if actual is not None and actual not in (manifest["sha256"], manifest.get("pending")):
        raise ValueError
    for part, fd in folders.items():
        if fd is None:
            folders[part] = directory(stack, root, part, True)
    inputs = folders["inputs"]
    if actual != expected:
        pending = {**identity, "sha256": actual or expected, "pending": expected}
        if manifest != pending:
            atomic_write(root, MANIFEST, json.dumps(pending).encode())
        atomic_write(inputs, CONFIG, data)
        if workspace_file(inputs, CONFIG, MAX_REQUEST) != data:
            raise ValueError
    final = {**identity, "sha256": expected}
    atomic_write(root, MANIFEST, json.dumps(final).encode())
    return {**result, "state": "ready", "sha256": expected, "changed": True}, inputs, data, folders


def workspace(params: dict, data: bytes | None) -> dict:
    with ExitStack() as stack:
        return open_workspace(stack, params, data)[0]


def decoded_chunk(encoded):
    if not isinstance(encoded, str):
        raise ValueError
    data = base64.b64decode(encoded, validate=True)
    if not 1 <= len(data) <= MAX_CHUNK or base64.b64encode(data).decode() != encoded:
        raise ValueError
    return data


def artifact_params(method: str, params: dict) -> bytes | None:
    if not isinstance(params, dict):
        raise ValueError
    if method in (ART_STATUS, BEGIN):
        workspace_params({k: v for k, v in params.items() if k != "files"}, False)
        files = params.get("files")
        if not isinstance(files, list) or len(files) != 2:
            raise ValueError
        sizes = {}
        for item in files:
            if (not isinstance(item, dict) or item.keys() != {"role", "size", "sha256"}
                    or type(item["size"]) is not int or not 1 <= item["size"] <= MAX_ARTIFACT
                    or not isinstance(item["sha256"], str) or not SHA256.fullmatch(item["sha256"])
                    or sizes.setdefault(item["sha256"], item["size"]) != item["size"]):
                raise ValueError
        if [item["role"] for item in files] not in ROLE_PAIRS.values():
            raise ValueError
        return None
    keys = {"token", "role", "offset", "data"} if method == CHUNK else {"token"}
    if (params.keys() != keys or not isinstance(params["token"], str)
            or not PROJECT_KEY.fullmatch(params["token"])):
        raise ValueError
    if method == CHUNK:
        if (params["role"] not in ("model", "application", "engine")
                or type(params["offset"]) is not int or not 0 <= params["offset"] < MAX_ARTIFACT
                or not isinstance(params["data"], str)):
            raise ValueError
        return decoded_chunk(params["data"])
    return None


def artifact_workspace(stack: ExitStack, params: dict, *, create=False, exclusive=False):
    state, inputs, config, _ = open_workspace(stack, params, exclusive=exclusive)
    if state["state"] != "ready":
        raise ValueError
    configuration = checked_configuration(config.decode("utf-8"), params["environment"])
    inference = configuration.get("inference")
    if (not isinstance(inference, dict) or not isinstance(inference.get("engine"), str)
            or ROLE_PAIRS.get(inference["engine"]) != [f["role"] for f in params["files"]]):
        raise ValueError
    previous = artifact_manifest(inputs, params)
    objects = directory(stack, inputs, "objects", create)
    return inputs, objects, previous


def artifact_manifest(inputs: int, params: dict):
    raw = workspace_file(inputs, ARTIFACTS, 4096)
    previous = None
    if raw is not None:
        previous = decode(raw.decode("utf-8"))
        if (not isinstance(previous, dict) or type(previous.get("version")) is not int
                or previous["version"] != 1 or previous.get("projectKey") != params["projectKey"]
                or previous.get("environment") != params["environment"]):
            raise ValueError
        artifact_params(ART_STATUS, {k: v for k, v in previous.items() if k != "version"})
    return previous


def stream_digest(stream, size, checkpoint=None):
    digest = hashlib.sha256()
    while data := stream.read(MAX_CHUNK):
        if checkpoint:
            checkpoint()
        digest.update(data)
        if stream.tell() > size:
            raise ValueError
    if stream.tell() != size:
        raise ValueError
    return digest.hexdigest()


def verified(stream, item: dict, checkpoint=None) -> bool:
    return (os.fstat(stream.fileno()).st_size == item["size"]
            and stream_digest(stream, item["size"], checkpoint) == item["sha256"])


def object_status(objects: int | None, item: dict, previous: dict | None) -> str:
    """A digest-shaped name alone is insufficient evidence for replacing a file."""
    if objects is None:
        return "missing"
    with private_file(objects, item["sha256"], MAX_ARTIFACT) as stream:
        if stream is None:
            return "missing"
        if verified(stream, item):
            return "verified"
        if previous and any(f["sha256"] == item["sha256"] and f["size"] == item["size"]
                            for f in previous["files"]):
            return "corrupt"
        raise ValueError


class UnsupportedStaging(Exception):
    """The remote filesystem cannot safely publish a staged file."""


class PrivateStage(io.BufferedRandom):
    """Fallback on overlay mounts without O_TMPFILE. Pin and publish by fd."""

    def __init__(self, folder):
        name = ".pending-" + secrets.token_hex(16)
        flags = os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW
        fd = os.open(name, flags, 0o600, dir_fd=folder)
        with ExitStack() as guard:
            guard.callback(os.unlink, name, dir_fd=folder)
            raw = guard.enter_context(io.FileIO(fd, "r+b"))
            os.fchmod(fd, 0o600)
            super().__init__(raw)
            self.pending = (folder, name)
            guard.pop_all()

    def check_name(self):
        folder, name = self.pending
        actual = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if not os.path.samestat(actual, os.fstat(self.fileno())):
            raise ValueError
        return folder, name

    def unname(self):
        if self.pending:
            folder, name = self.check_name()
            os.unlink(name, dir_fd=folder)
            self.pending = None

    def close(self):
        try:
            if not self.closed:
                # A removed or replaced temporary name is no longer ours.
                with suppress(FileNotFoundError, ValueError):
                    self.unname()
        finally:
            super().close()


def staged_links(stream):
    return int(isinstance(stream, PrivateStage) and bool(stream.pending))


def link_staged(objects, stream, name):
    info = os.fstat(stream.fileno())
    if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
            or info.st_uid != os.geteuid() or info.st_nlink != staged_links(stream)):
        raise ValueError
    try:
        if isinstance(stream, PrivateStage):
            stream.check_name()
        os.link(f"/proc/self/fd/{stream.fileno()}", name, dst_dir_fd=objects, follow_symlinks=True)
        if isinstance(stream, PrivateStage):
            stream.unname()
    except OSError as exc:
        if exc.errno in (errno.ENOENT, errno.EPERM, errno.EXDEV, errno.EOPNOTSUPP):
            raise UnsupportedStaging from exc
        raise


def staged_file(folder):
    if not hasattr(os, "O_TMPFILE"):
        return PrivateStage(folder)
    try:
        fd = os.open(".", os.O_TMPFILE | os.O_RDWR, 0o600, dir_fd=folder)
    except OSError as exc:
        if exc.errno in (errno.EOPNOTSUPP, errno.EISDIR, errno.EINVAL):
            return PrivateStage(folder)
        raise
    try:
        os.fchmod(fd, 0o600)
        return os.fdopen(fd, "w+b")
    except BaseException:
        os.close(fd)
        raise


class Transfer:
    """Discard unpublished staged data on abort or EOF."""

    def __init__(self, params, previous, objects, needed):
        self.token = secrets.token_hex(16)
        self.params = params
        self.previous = previous
        self.remaining = [f for f in params["files"] if f["role"] in needed]
        self.staged = {}
        self.objects = os.dup(objects)

    def close(self):
        for stream in self.staged.values():
            with suppress(OSError):
                stream.close()
        os.close(self.objects)

    def chunk(self, params, data):
        role, offset = params["role"], params["offset"]
        if not self.remaining or role != self.remaining[0]["role"]:
            raise ValueError
        size = self.remaining[0]["size"]
        if offset + len(data) > size:
            raise ValueError
        if role not in self.staged:
            self.staged[role] = staged_file(self.objects)
        stream = self.staged[role]
        if stream.tell() != offset or stream.write(data) != len(data):
            raise ValueError
        if stream.tell() == size:
            self.remaining.pop(0)
        return {"role": role, "offset": stream.tell()}

    def commit(self):
        if self.remaining:
            raise ValueError
        files = self.params["files"]
        # Check the bytes actually written, including duplicate roles of the same digest.
        for item in files:
            stream = self.staged.get(item["role"])
            if stream is not None:
                stream.flush()
                os.fsync(stream.fileno())
                stream.seek(0)
                if not verified(stream, item):
                    raise ValueError
        # Uploads hold no project lock. Reject a concurrent prepare or publication
        # and check cached objects again under the exclusive publication lock.
        with ExitStack() as stack:
            inputs, objects, previous = artifact_workspace(stack, self.params, exclusive=True)
            if objects is None or not os.path.sameopenfile(self.objects, objects) or previous != self.previous:
                raise ValueError
            replacements = {}
            for item in files:
                state = object_status(objects, item, previous)
                if state != "verified":
                    if item["role"] not in self.staged:
                        raise ValueError
                    replacements[item["sha256"]] = (state, self.staged[item["role"]])
            for digest, (state, stream) in replacements.items():
                if state == "missing":
                    link_staged(objects, stream, digest)
                else:
                    temporary = ".pending-" + secrets.token_hex(16)
                    link_staged(objects, stream, temporary)
                    try:
                        os.replace(temporary, digest, src_dir_fd=objects, dst_dir_fd=objects)
                    finally:
                        with suppress(FileNotFoundError):
                            os.unlink(temporary, dir_fd=objects)
            os.fsync(objects)
            manifest = {"version": 1, **self.params}
            if previous != manifest:
                atomic_write(inputs, ARTIFACTS, json.dumps(manifest).encode())
        return {"files": files, "needed": [], "current": True}


# Project v2 deploys only regular files. No project-provided path reaches a shell.
PROJECT_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
PROJECT_ENV = re.compile(r"[a-z][a-z0-9_-]{0,63}")
PROJECT_OWNER = ".jetanvil-project.json"
PROJECT_COUNTER = ".jetanvil-number.json"
RELEASE_STABLE = "stable.json"
MAX_RELEASE_NUMBER = (1 << 53) - 1
MAX_COMPARE_BYTES = 256 * 1024
PROJECT_LINK = ".jetanvil-link.json"
PROJECT_LINK_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
PROJECT_TARGET = {"projectId", "environment", "directory"}
MAX_PROJECT_MANIFEST = 480 * 1024
HISTORY_LIMIT = 50
PROJECT_SYSTEM = frozenset("bin boot dev etc lib lib32 lib64 libx32 proc root run sbin snap sys usr var".split())


class ProjectDestinationError(Exception):
    """Refuse unsafe roots, invalid ownership and arbitrary current links."""


class ProjectLinkError(Exception):
    """The requested home-directory shortcut is unsafe or belongs to someone else."""


class ProjectBusy(Exception):
    """A concurrent writer or changed destination invalidated the transfer."""


class ReleaseUnavailable(Exception):
    """A release cannot be restored from its original source and environment."""


class ReleaseProtected(Exception):
    """A retained release or its management data cannot safely be changed."""


class ComparisonUnavailable(Exception):
    """Only small changed UTF-8 files can be opened in the text diff editor."""


def project_metadata(metadata):
    if not isinstance(metadata, dict) or metadata.keys() - {"name", "notes", "commit", "dirty", "git"}:
        raise ValueError
    for key, limit in (("name", 80), ("notes", 500)):
        if key in metadata:
            text = metadata[key]
            if (not isinstance(text, str) or not 1 <= len(text) <= limit or text.strip() != text
                    or text.strip("\ufeff") != text or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]", text)):
                raise ValueError
    if "commit" in metadata and (not isinstance(metadata["commit"], str)
                                 or not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", metadata["commit"])):
        raise ValueError
    if "dirty" in metadata and ("commit" not in metadata or type(metadata["dirty"]) is not bool):
        raise ValueError
    if "git" in metadata and ("commit" in metadata
                              or metadata["git"] not in ("no-commits", "not-tracked", "unavailable")):
        raise ValueError


def project_parts(path):
    if (not isinstance(path, str) or not 1 <= len(path) <= 1024 or path != path.strip()
            or re.search(r"[:\\\x00-\x1f\x7f]", path)):
        raise ValueError
    parts = path.split("/")
    if len(parts) > 64 or any(p in ("", ".", "..") or len(p.encode()) > 255 for p in parts):
        raise ValueError
    return parts


def project_files(files):
    if not isinstance(files, list) or not 1 <= len(files) <= 2000:
        raise ValueError
    seen = set()
    last = b""
    for item in files:
        if (not isinstance(item, dict) or item.keys() != {"path", "size", "sha256", "executable"}
                or type(item["size"]) is not int or not 0 <= item["size"] <= MAX_ARTIFACT
                or not isinstance(item["sha256"], str) or not SHA256.fullmatch(item["sha256"])
                or type(item["executable"]) is not bool):
            raise ValueError
        parts = project_parts(item["path"])
        # Match JavaScript's default ordering, including supplementary characters.
        key = item["path"].encode("utf-16-be")
        if (key <= last or any(p.lower() in (".git", ".ssh", ".jetanvil") for p in parts)
                or any("/".join(parts[:i]) in seen for i in range(1, len(parts)))):
            raise ValueError
        last = key
        seen.add(item["path"])


def project_identity_params(params):
    if (not isinstance(params["projectId"], str) or not PROJECT_ID.fullmatch(params["projectId"])
            or not isinstance(params["environment"], str) or not PROJECT_ENV.fullmatch(params["environment"])
            or params["environment"] in ("constructor", "prototype")):
        raise ValueError


def project_target(params):
    project_identity_params(params)
    if not isinstance(params["directory"], str) or len(params["directory"]) > 1024:
        raise ValueError


def project_binding(params, *, check_platform=True):
    """Validate a closed deployment binding and its project-scoped lock digest."""
    if "binding" not in params:
        return
    # Match the Controller's UTF-8 budget including the lock. Apply the same
    # limit to retained manifests before returning any source list over RPC.
    payload = {key: params[key] for key in PROJECT_TARGET | {"files", "binding"}}
    if len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()) > MAX_PROJECT_MANIFEST:
        raise ValueError
    binding = params["binding"]
    if not isinstance(binding, dict):
        raise ValueError
    if binding.keys() == {"kind"} and binding["kind"] in ("source", "unlocked"):
        return
    if (binding.keys() - {"lockSource"} != {"kind", "lockDigest", "pythonEnvironment"}
            or binding["kind"] != "locked"
            or not isinstance(binding["pythonEnvironment"], dict) or "lock" not in binding["pythonEnvironment"]):
        raise ValueError
    spec = binding["pythonEnvironment"]
    environment_spec(spec, check_platform=check_platform)
    if "lockSource" in binding:
        # A frozen lock can be satisfied from a local copy of its exact wheels.
        # Preserve its original digest, but always inspect and launch the actual venv.
        source = binding["lockSource"]
        if source not in ("wheelhouse", "pypi") or source == spec["source"]:
            raise ValueError
        spec = {**spec, "source": source}
    identity = {"projectId": params["projectId"], "environment": params["environment"], "input": spec}
    if binding["lockDigest"] != hashlib.sha256(canonical(identity)).hexdigest():
        raise ValueError


def require_release_environment(params):
    binding = params.get("binding")
    if binding and binding["kind"] == "locked":
        spec = binding["pythonEnvironment"]
        environment_spec(spec)
        if python_environment(params, spec)["status"] != "ready":
            raise PythonEnvironmentError(-32022)


def project_params(method, params):
    if not isinstance(params, dict):
        raise ValueError
    if method in (PROJECT_STATUS, PROJECT_BEGIN):
        if method == PROJECT_BEGIN and params.get("foregroundOnly") is True:
            params = {key: value for key, value in params.items() if key != "foregroundOnly"}
        if params.keys() - {"binding", "linkName", "metadata"} != PROJECT_TARGET | {"files"}:
            raise ValueError
        if "metadata" in params:
            project_metadata(params["metadata"])
        if "linkName" in params and (not isinstance(params["linkName"], str)
                                     or not PROJECT_LINK_NAME.fullmatch(params["linkName"])):
            raise ValueError
        project_target(params)
        project_files(params["files"])
        project_binding(params)
        return None
    keys = {"token", "index", "offset", "data"} if method == PROJECT_CHUNK else {"token"}
    if (params.keys() != keys or not isinstance(params["token"], str)
            or not PROJECT_KEY.fullmatch(params["token"])):
        raise ValueError
    if method == PROJECT_CHUNK:
        if (type(params["index"]) is not int or not 0 <= params["index"] < 2000
                or type(params["offset"]) is not int or not 0 <= params["offset"] < MAX_ARTIFACT):
            raise ValueError
        return decoded_chunk(params["data"])
    return None


def project_destination(params):
    path = params["directory"]
    absolute = path.startswith("/")
    parts = project_parts(path[1:] if absolute else path)
    managed = [".jetanvil", "projects", params["projectId"], params["environment"]]
    if absolute:
        if len(parts) < 2 or parts[0] in PROJECT_SYSTEM:
            raise ProjectDestinationError
    elif parts[:4] == managed:
        if any(p.startswith(".") for p in parts[4:]):
            raise ProjectDestinationError
        return parts, False
    if parts[0].startswith("~") or any(p.startswith(".") for p in parts):
        raise ProjectDestinationError
    return parts, absolute


def project_folder(stack, parts, absolute, create, *, recheck=False, exclusive=False):
    """Pin every ancestor, refusing links, writable shared parents and nested deployments."""
    home = os.environ.get("HOME", "")
    if not home.startswith("/") or home == "/" or os.path.normpath(home) != home:
        raise ProjectDestinationError
    prefix = [] if absolute else home[1:].split("/")
    parent = os.open("/", DIR_FLAGS)
    stack.callback(os.close, parent)
    # User namespaces may expose the root filesystem's owner as an unmapped UID.
    system_uids = (0, os.fstat(parent).st_uid)
    path = prefix + parts
    for i, part in enumerate(path):
        try:
            fd = os.open(part, DIR_FLAGS, dir_fd=parent)
        except FileNotFoundError:
            if i < len(prefix):
                raise ProjectDestinationError
            if not create:
                return None
            # An independent project can create a shared ancestor at the same time.
            # Reopen and validate the winner exactly as for a pre-existing directory.
            with suppress(FileExistsError):
                os.mkdir(part, 0o700, dir_fd=parent)
            fd = os.open(part, DIR_FLAGS, dir_fd=parent)
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        last = i == len(path) - 1
        sticky_tmp = i == 0 and part == "tmp" and info.st_uid in system_uids and info.st_mode & stat.S_ISVTX
        if ((info.st_uid != os.geteuid() and info.st_uid not in system_uids)
                or (info.st_mode & 0o022 and not sticky_tmp)
                or ((last or i == len(prefix) - 1) and info.st_uid != os.geteuid())):
            raise ProjectDestinationError
        if not recheck and info.st_uid == os.geteuid():
            # Shared ancestor locks let independent projects publish concurrently
            # but stop one transaction from claiming a parent of another.
            try:
                writer = last and exclusive
                fcntl.flock(fd, (fcntl.LOCK_EX if writer else fcntl.LOCK_SH) | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ProjectBusy
        parent = fd
        if not last:
            try:
                os.stat(PROJECT_OWNER, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            raise ProjectDestinationError
    return parent


def project_root(stack, params, create, *, recheck=False, exclusive=False):
    parts, absolute = project_destination(params)
    parent = project_folder(stack, parts, absolute, create, recheck=recheck, exclusive=create or exclusive)
    if parent is None:
        return None, None
    identity = canonical({"version": 1, "projectId": params["projectId"], "environment": params["environment"]})
    owner = workspace_file(parent, PROJECT_OWNER, 512)
    if owner is None:
        with os.scandir(parent) as entries:
            if next(entries, None) is not None:
                raise ProjectDestinationError
        if not create:
            return None, None
        atomic_write(parent, PROJECT_OWNER, identity)
    elif owner != identity:
        raise ProjectDestinationError
    releases = directory(stack, parent, "releases", create)
    return parent, releases


def current_project(root):
    if root is None:
        return None
    try:
        target = os.readlink("current", dir_fd=root)
    except FileNotFoundError:
        return None
    match = re.fullmatch(r"releases/([0-9a-f]{64})/files", target)
    if not match:
        raise ProjectDestinationError
    return match[1]


def project_parent(stack, root, path, create=False):
    parts = path.split("/")
    for part in parts[:-1]:
        root = directory(stack, root, part, create)
        if root is None:
            raise FileNotFoundError
    return root, parts[-1]


def project_mode(item):
    return 0o700 if item["executable"] else 0o600


def project_identity(info):
    return info.st_dev, info.st_ino, info.st_ctime_ns


def project_content(root, item, output=None):
    """Return the verified inode identity. Copy without sharing writable inodes."""
    with ExitStack() as stack:
        try:
            parent, name = project_parent(stack, root, item["path"])
            fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_NOCTTY, dir_fd=parent)
        except FileNotFoundError:
            return None
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
            raise ValueError
        if info.st_size != item["size"] or stat.S_IMODE(info.st_mode) != project_mode(item):
            return None
        digest = hashlib.sha256()
        remaining = item["size"]
        while remaining:
            part = os.read(fd, min(MAX_CHUNK, remaining))
            if not part:
                return None
            digest.update(part)
            if output is not None and output.write(part) != len(part):
                raise OSError
            remaining -= len(part)
        identity = project_identity(info)
        if project_identity(os.fstat(fd)) != identity or digest.hexdigest() != item["sha256"]:
            return None
        return identity


# Options in that line are a reason to leave the program to the system. So is a line that goes on after these bytes.
PROGRAM_HEAD = 128
PYTHON_LINE = re.compile(rb"#![ \t]*(?:/usr/bin/env[ \t]+|/\S*/)python3?(?:\.\d+)?[ \t]*\r?\n")


def python_script(source, path):
    """Whether the first line of a verified file names Python. Only the file itself can say it. The sources of the
    project may have changed since then."""
    with ExitStack() as stack:
        parent, name = project_parent(stack, source, path)
        fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_NOCTTY, dir_fd=parent)
        stack.callback(os.close, fd)
        head = os.read(fd, PROGRAM_HEAD)
        return bool(PYTHON_LINE.match(head if len(head) == PROGRAM_HEAD else head + b"\n"))


def release_nodes(source, saved):
    """The Python programs that start with the environment of a verified release. Older environments were never
    meant for nodes, so their releases start as they always did."""
    if saved.get("binding", {}).get("pythonEnvironment", {}).get("mode") != "ros2":
        return {}
    return {"nodes": [item["path"] for item in saved["files"]
                      if item["executable"] and python_script(source, item["path"])]}


LOADABLE_OUTPUT = re.compile(r"\.(?:py|pyc|so(?:\.[0-9]+)*)\Z", re.IGNORECASE)


def project_output(folder, name, mount, depth=0):
    """Classify additions without reading recordings or opening a live IPC endpoint for I/O."""
    try:
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=folder)
    except FileNotFoundError:
        # A running project may rotate its own log between readdir and open.
        return True
    with ExitStack() as stack:
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        mode = info.st_mode
        # A rotated file can disappear after open. A live hard link still fails.
        if not info.st_nlink:
            return True
        # Release ancestors are private (0700). A daemon's umask can be zero.
        if info.st_uid != os.geteuid() or mode & 0o7000 or mount_id(fd) != mount:
            return False
        if stat.S_ISDIR(mode):
            if depth >= 32:
                return False
            try:
                child = os.open(".", DIR_FLAGS, dir_fd=fd)
            except FileNotFoundError:
                return True
            stack.callback(os.close, child)
            with os.scandir(child) as entries:
                return all(project_output(child, item.name, mount, depth + 1) for item in entries)
        if info.st_nlink != 1 or LOADABLE_OUTPUT.search(name):
            return False
        if stat.S_ISSOCK(mode) or stat.S_ISFIFO(mode):
            return True
        return stat.S_ISREG(mode) and not mode & 0o111 and "." in name.strip(".")


def project_tree(root, files, identities=None, *, outputs=False):
    """Only retained releases may contain runtime output. Drafts and removals require an exact tree."""
    expected = {}
    mount = None
    for item in files:
        node = expected
        parts = item["path"].split("/")
        for part in parts[:-1]:
            node = node.setdefault(part, {})
        node[parts[-1]] = (item["path"], project_mode(item))

    def matches(folder, tree):
        nonlocal mount
        count = 0
        with os.scandir(folder) as entries:
            for entry in entries:
                if entry.name not in tree:
                    if not outputs:
                        return False
                    if mount is None:
                        mount = mount_id(root)
                    if not project_output(folder, entry.name, mount):
                        return False
                    continue
                count += 1
                children = tree[entry.name]
                if isinstance(children, dict):
                    if not entry.is_dir(follow_symlinks=False):
                        return False
                    with ExitStack() as stack:
                        child = directory(stack, folder, entry.name, False)
                        if child is None or not matches(child, children):
                            return False
                elif identities is not None:
                    path, mode = children
                    info = entry.stat(follow_symlinks=False)
                    if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != mode
                            or project_identity(info) != identities[path]):
                        raise ProjectBusy
                elif not entry.is_file(follow_symlinks=False):
                    return False
        # A missing entry is drift, but never an untracked addition.
        if identities is not None and count != len(tree):
            raise ProjectBusy
        return True
    return matches(root, expected)


def project_release(stack, releases, release_id, params, *, folder=None):
    """Share the same canonical release and ownership checks for publication and execution."""
    if release_id is None:
        return {}, None
    if releases is None:
        raise ProjectDestinationError
    release = folder if folder is not None else directory(stack, releases, release_id, False)
    if release is None:
        raise ProjectDestinationError
    raw = workspace_file(release, MANIFEST, MAX_RESPONSE)
    if raw is None or hashlib.sha256(raw).hexdigest() != release_id:
        raise ProjectDestinationError
    saved = decode(raw.decode())
    if (not isinstance(saved, dict)
            or saved.keys() - {"createdAt", "binding", "metadata", "number"} != PROJECT_TARGET | {"version", "files", "nonce"}
            or any(saved[key] != params[key] for key in PROJECT_TARGET)
            or type(saved["version"]) is not int or saved["version"] != 1
            or not isinstance(saved["nonce"], str) or not PROJECT_KEY.fullmatch(saved["nonce"])
            or type(saved.get("createdAt", 0)) is not int
            or not (1 if "binding" in saved else 0) <= saved.get("createdAt", 0) <= 8_640_000_000_000_000):
        raise ProjectDestinationError
    if "number" in saved or "metadata" in saved:
        if type(saved.get("number")) is not int or not 1 <= saved["number"] <= MAX_RELEASE_NUMBER:
            raise ProjectDestinationError
        project_metadata(saved.get("metadata"))
    project_files(saved["files"])
    # A device upgrade can leave a valid lock for a different Python version.
    # Keep the history visible and check platform compatibility at activation.
    project_binding(saved, check_platform=False)
    source = directory(stack, release, "files", False)
    if source is None:
        raise ProjectDestinationError
    return saved, source


def switch_project(root, release_id, expected_current):
    """The single publication point for both a fresh release and a rollback."""
    pending = ".pending-" + secrets.token_hex(16)
    os.symlink(f"releases/{release_id}/files", pending, dir_fd=root)
    try:
        if current_project(root) != expected_current:
            raise ProjectBusy
        os.replace(pending, "current", src_dir_fd=root, dst_dir_fd=root)
    except BaseException:
        with suppress(FileNotFoundError):
            os.unlink(pending, dir_fd=root)
        raise


def recheck_project(stack, params, root, releases, expected_current):
    """Detect out-of-band substitutions while the cooperative project lock is held."""
    current, versions = project_root(stack, params, False, recheck=True)
    if (versions is None or not os.path.sameopenfile(current, root)
            or not os.path.sameopenfile(versions, releases) or current_project(current) != expected_current):
        raise ProjectBusy
    return versions


def counter_record(params, number):
    # The high-water mark survives deleting the newest release and restoring older ones.
    identity = canonical({**{key: params[key] for key in PROJECT_TARGET}, "number": number})
    return canonical({"version": 1, "number": number, "sha256": hashlib.sha256(identity).hexdigest()})


def project_counter(root, releases, params):
    try:
        raw = workspace_file(root, PROJECT_COUNTER, 256)
        if raw is None:
            # Only an empty or pre-numbering project may initialize a counter.
            with os.scandir(releases) as entries:
                for entry in entries:
                    if SHA256.fullmatch(entry.name):
                        with ExitStack() as stack:
                            saved, _ = project_release(stack, releases, entry.name, params)
                            if "number" in saved:
                                raise ReleaseProtected
            return 0
        data = decode(raw.decode())
        if (not isinstance(data, dict) or type(data.get("number")) is not int
                or not 1 <= data["number"] <= MAX_RELEASE_NUMBER or raw != counter_record(params, data["number"])):
            raise ReleaseProtected
        return data["number"]
    except (OSError, ValueError, ProjectDestinationError, RecursionError) as exc:
        raise ReleaseProtected from exc


def stability_record(release_id, stable):
    return canonical({"version": 1, "releaseId": release_id, "stable": stable})


def release_stable(folder, release_id, saved):
    raw = workspace_file(folder, RELEASE_STABLE, 256)
    if raw is None and "number" not in saved:
        return False
    for stable in (True, False):
        if raw == stability_record(release_id, stable):
            return stable
    raise ValueError


def release_summary(releases, release_id, params):
    with ExitStack() as stack:
        folder = directory(stack, releases, release_id, False)
        if folder is None:
            raise ProjectDestinationError
        saved, _ = project_release(stack, releases, release_id, params, folder=folder)
        stable = release_stable(folder, release_id, saved)
    binding = saved.get("binding", {"kind": "legacy"})
    summary = {"releaseId": release_id, "createdAt": saved.get("createdAt", 0),
               "files": len(saved["files"]), "bytes": sum(item["size"] for item in saved["files"]),
               "kind": binding["kind"]}
    if "number" in saved:
        summary.update(number=saved["number"], metadata=saved["metadata"])
    if stable:
        summary["stable"] = True
    if binding["kind"] == "locked":
        lock = binding["pythonEnvironment"]["lock"]
        summary.update(lockDigest=binding["lockDigest"], pythonVersion=lock["pythonVersion"],
                       packageCount=len(lock["packages"]))
    return summary


def project_history(params, root, releases, current):
    """Read only manifests. Retain the active release even after rollback to an older version."""
    newest = []
    count = 0
    seen_current = current is None
    if releases is not None:
        with os.scandir(releases) as entries:
            for entry in entries:
                count += 1
                active = entry.name == current
                seen_current |= active
                if not SHA256.fullmatch(entry.name):
                    continue
                try:
                    summary = release_summary(releases, entry.name, params)
                except (ProjectDestinationError, OSError, ValueError, RecursionError):
                    continue
                heapq.heappush(newest, (active, summary["createdAt"], entry.name, summary))
                if len(newest) > HISTORY_LIMIT:
                    heapq.heappop(newest)
        with ExitStack() as stack:
            recheck_project(stack, params, root, releases, current)
    newest.sort(key=lambda row: (row[1], row[2]), reverse=True)
    return {**params, "current": current, "releases": [row[3] for row in newest],
            "skipped": count - len(newest) + int(not seen_current)}


def project_selection(params, method):
    keys = {"expectedCurrent", "releaseId"}
    extra = {PROJECT_STABLE: {"stable"}, PROJECT_COMPARE: {"path"}}.get(method, set())
    if (not isinstance(params, dict) or params.keys() != PROJECT_TARGET | keys | extra
            or any(not isinstance(params[k], str) or not SHA256.fullmatch(params[k]) for k in keys)
            or (method in (PROJECT_ROLLBACK, PROJECT_COMPARE) and params["expectedCurrent"] == params["releaseId"])
            or (method == PROJECT_STABLE and type(params["stable"]) is not bool)):
        raise ValueError
    if method == PROJECT_COMPARE:
        project_parts(params["path"])
    project_target(params)


def release_diff(before, after):
    origin = {item["path"]: item for item in before}
    target = {item["path"]: item for item in after}
    diff = []
    for path in sorted(origin.keys() | target.keys(), key=lambda p: p.encode("utf-16-be")):
        if path not in origin:
            kind = "added"
        elif path not in target:
            kind = "removed"
        elif any(origin[path][key] != target[path][key] for key in ("sha256", "size")):
            kind = "modified"
        elif origin[path]["executable"] != target[path]["executable"]:
            kind = "mode"
        else:
            continue
        diff.append({"path": path, "kind": kind})
    return diff


def compare_text(source, files, path):
    item = next((item for item in files if item["path"] == path), None)
    if item is None:
        return None
    if item["size"] > MAX_COMPARE_BYTES:
        raise ComparisonUnavailable
    data = io.BytesIO()
    if project_content(source, item, data) is None:
        raise ReleaseUnavailable
    try:
        text = data.getvalue().decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ComparisonUnavailable from exc
    if "\x00" in text:
        raise ComparisonUnavailable
    return text


def move_private(folder, source, destination):
    """Stage privately within the pinned directory. Never replace a racing writer's entry."""
    import ctypes

    rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    if rename is None:
        raise OSError(errno.ENOSYS, "Atomic retirement is unavailable.")
    if rename(folder, source.encode(), folder, destination.encode(), 1):  # RENAME_NOREPLACE
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


def require_no_service_reference(stack, release_id):
    """Installed services pin both the launch release and any ROS provider, even when stopped."""
    _, home = environment_home(stack)
    base = directory(stack, home, ".jetanvil", False)
    graph = directory(stack, base, "services", False) if base is not None else None
    if graph is None:
        return
    fcntl.flock(graph, fcntl.LOCK_SH | fcntl.LOCK_NB)
    # Inspect immutable receipts under the graph lock, independent of XDG_CONFIG_HOME.
    for project in os.listdir(graph):
        if not PROJECT_ID.fullmatch(project):
            continue
        with ExitStack() as project_stack:
            parent = directory(project_stack, graph, project, False)
            if parent is None:
                raise ReleaseProtected
            for environment in os.listdir(parent):
                if not PROJECT_ENV.fullmatch(environment):
                    continue
                with ExitStack() as env_stack:
                    folder = directory(env_stack, parent, environment, False)
                    if folder is None:
                        raise ReleaseProtected
                    revisions = {name.split(".")[0] for name in os.listdir(folder)
                                 if re.fullmatch(r"[a-f0-9]{64}\.(?:py|json)", name)}
                    for revision in revisions:
                        request = service_receipt(folder, revision)["request"]
                        provider = request.get("ros2", {}).get("provider", {})
                        if release_id in (request["releaseId"], provider.get("releaseId")):
                            raise ReleaseProtected


def remove_release_files(source, identities):
    # Only unlink verified manifest entries. Never recursively delete an arbitrary tree.
    parents = set()
    for path, identity in identities.items():
        with ExitStack() as stack:
            parent, name = project_parent(stack, source, path)
            if project_identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) != identity:
                raise ReleaseProtected
            os.unlink(name, dir_fd=parent)
        while "/" in path:
            path = path.rsplit("/", 1)[0]
            parents.add(path)
    for path in sorted(parents, reverse=True):
        with ExitStack() as stack:
            parent, name = project_parent(stack, source, path)
            os.rmdir(name, dir_fd=parent)


def manage_release(stack, method, params, root, releases, current, saved, source, identities):
    release_id = params["releaseId"]
    folder = directory(stack, releases, release_id, False)
    if folder is None or set(os.listdir(folder)) - {MANIFEST, "files", RELEASE_STABLE}:
        raise ReleaseProtected
    stable = release_stable(folder, release_id, saved)
    _, check = project_release(stack, releases, release_id, params, folder=folder)
    if not os.path.sameopenfile(check, source):
        raise ProjectBusy
    if method == PROJECT_STABLE:
        if stable != params["stable"]:
            atomic_write(folder, RELEASE_STABLE, stability_record(release_id, params["stable"]))
        return {"stable": params["stable"]}
    if stable or release_id == current:
        raise ReleaseProtected
    # Check that current still exists and keep all cooperative publishers and launches out.
    project_release(stack, releases, current, params)
    fcntl.flock(source, fcntl.LOCK_EX | fcntl.LOCK_NB)
    require_no_service_reference(stack, release_id)
    pending = ".deleting-" + secrets.token_hex(16)
    move_private(releases, release_id, pending)
    try:
        recheck_project(stack, params, root, releases, current)
        staged = directory(stack, releases, pending, False)
        if (staged is None or not os.path.sameopenfile(staged, folder)
                or set(os.listdir(staged)) - {MANIFEST, "files", RELEASE_STABLE}
                or release_stable(staged, release_id, saved)):
            raise ReleaseProtected
        _, check = project_release(stack, releases, release_id, params, folder=staged)
        if not os.path.sameopenfile(check, source) or not project_tree(check, saved["files"], identities):
            raise ReleaseProtected
    except BaseException:
        move_private(releases, pending, release_id)
        raise
    # Once removal starts a partial tree must never reappear as a retained release.
    remove_release_files(source, identities)
    os.rmdir("files", dir_fd=folder)
    os.unlink(MANIFEST, dir_fd=folder)
    if RELEASE_STABLE in os.listdir(folder):
        os.unlink(RELEASE_STABLE, dir_fd=folder)
    os.rmdir(pending, dir_fd=releases)
    os.fsync(releases)
    return {"deleted": True}


def project_versions(method, params):
    """Verify retained sources and the exact bound Python generation without installing anything."""
    rollback = method == PROJECT_ROLLBACK
    management = method in (PROJECT_STABLE, PROJECT_DELETE)
    with ExitStack() as stack:
        try:
            root, releases = project_root(stack, params, False, exclusive=rollback or management)
            current = current_project(root)
        except (OSError, ValueError) as exc:
            raise ProjectDestinationError from exc
        if method == PROJECT_HISTORY:
            return project_history(params, root, releases, current)
        if current != params["expectedCurrent"]:
            raise ProjectBusy
        release_id = params["releaseId"]
        identity = {key: params[key] for key in PROJECT_TARGET}
        identity.update(current=current, releaseId=release_id)
        try:
            saved, source = project_release(stack, releases, release_id, params)
            files = saved["files"]
            if method == PROJECT_COMPARE:
                active, origin = project_release(stack, releases, current, params)
                path = params["path"]
                if not any(item["path"] == path and item["kind"] != "mode"
                           for item in release_diff(active["files"], files)):
                    raise ComparisonUnavailable
                before = compare_text(origin, active["files"], path)
                after = compare_text(source, files, path)
                versions = recheck_project(stack, params, root, releases, current)
                for key, pinned in ((current, origin), (release_id, source)):
                    _, check = project_release(stack, versions, key, params)
                    if not os.path.sameopenfile(check, pinned):
                        raise ProjectBusy
                return {**identity, "path": path, "before": before, "after": after}
            if not management and saved.get("binding", {}).get("kind") not in ("source", "locked"):
                raise ReleaseUnavailable
            identities = {item["path"]: project_content(source, item) for item in files}
            if None in identities.values():
                raise ReleaseUnavailable
            if not management:
                require_release_environment(saved)
            versions = recheck_project(stack, params, root, releases, current)
            _, target = project_release(stack, versions, release_id, params)
            if not os.path.sameopenfile(target, source):
                raise ProjectBusy
            if not project_tree(target, files, identities, outputs=method != PROJECT_DELETE):
                raise ReleaseUnavailable
            if management:
                action = manage_release(stack, method, params, root, versions, current, saved, target, identities)
                return {**identity, **action}
            # Read this before the switch. A failure afterwards would hide that it took place.
            nodes = release_nodes(target, saved)
        except (ProjectDestinationError, ReleaseUnavailable, OSError, ValueError, RecursionError) as exc:
            if management:
                raise ReleaseProtected from exc
            raise ReleaseUnavailable from exc
        if rollback:
            switch_project(root, release_id, current)
            os.fsync(root)
            identity["current"] = release_id
        elif current != release_id:
            # A broken active release must not block recovery from a verified target.
            with suppress(ProjectDestinationError, OSError, ValueError, RecursionError):
                active, _ = project_release(stack, versions, current, params)
                identity["diff"] = release_diff(active["files"], files)
        return {**identity, "files": files, "binding": saved["binding"], **nodes}


FILE_TARGET = PROJECT_TARGET | {"root", "releaseId", "path"}
MAX_REMOTE_ENTRIES = 2000


class RemoteFileError(Exception):
    messages = {
        -32034: "Remote file unavailable, unsafe or changed.",
        -32035: "This file already exists. Choose a different name.",
        -32036: "Invalid or incomplete transfer, or digest mismatch.",
        -32037: "Directory exceeds 2000 entries.",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


def remote_parts(path):
    parts = project_parts(path)
    if (len(path.encode("utf-16-le")) > 2048 or any(p.startswith(".") or p.strip() != p for p in parts)
            or any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in path)):
        raise ValueError
    return parts


def remote_file_params(method, params):
    if not isinstance(params, dict):
        raise ValueError
    if method in (FILES_LIST, FILES_BEGIN):
        keys = FILE_TARGET
        if method == FILES_BEGIN:
            if params.get("mode") not in ("upload", "download"):
                raise ValueError
            keys = keys | {"mode"}
            if params["mode"] == "upload":
                keys |= {"size", "sha256"}
                if (params.get("root") != "shared" or type(params.get("size")) is not int
                        or not 0 <= params["size"] <= MAX_ARTIFACT or not isinstance(params.get("sha256"), str)
                        or not SHA256.fullmatch(params["sha256"])):
                    raise ValueError
        if (params.keys() != keys or params["root"] not in ("current", "shared")
                or not isinstance(params["releaseId"], str) or not SHA256.fullmatch(params["releaseId"])):
            raise ValueError
        project_target(params)
        if method == FILES_BEGIN or params["path"] != "":
            remote_parts(params["path"])
        return None
    if not isinstance(params.get("token"), str) or not PROJECT_KEY.fullmatch(params["token"]):
        raise ValueError
    if method == FILES_CHUNK:
        if (params.keys() - {"data"} != {"token", "offset"} or type(params["offset"]) is not int
                or not 0 <= params["offset"] < MAX_ARTIFACT):
            raise ValueError
        return decoded_chunk(params["data"]) if "data" in params else None
    if params.keys() != {"token"}:
        raise ValueError
    return None


def remote_kind(info):
    mode = info.st_mode
    if info.st_uid != os.geteuid() or mode & 0o7022 or not mode & 0o400:
        return None
    if stat.S_ISDIR(mode) and mode & 0o100:
        return "directory"
    if stat.S_ISREG(mode) and info.st_nlink == 1 and info.st_size <= MAX_ARTIFACT:
        return "file"
    return None


def same_mount(parent, child):
    """An overlay root can report one st_dev for its directories and another for regular files."""
    return os.fstat(parent).st_dev == os.fstat(child).st_dev or mount_id(parent) == mount_id(child)


def remote_slot(parent, name):
    try:
        os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        # Do not publish a new entry that would make this directory unlistable.
        with os.scandir(parent) as entries:
            for count, _ in enumerate(entries, 1):
                if count >= MAX_REMOTE_ENTRIES:
                    raise RemoteFileError(-32037)
    else:
        raise FileExistsError


def remote_walk(stack, parent, components, *, create=False):
    """Pin each ancestor, returning the deepest existing one without creating it on reads."""
    for index, part in enumerate(components):
        if create:
            try:
                remote_slot(parent, part)
                os.mkdir(part, 0o700, dir_fd=parent)
                os.fsync(parent)
            except FileExistsError:
                pass
        try:
            child = os.open(part, DIR_FLAGS, dir_fd=parent)
        except FileNotFoundError:
            if create:
                raise ProjectBusy
            return parent, index
        stack.callback(os.close, child)
        if remote_kind(os.fstat(child)) != "directory" or not same_mount(parent, child):
            raise ValueError
        parent = child
    return parent, len(components)


class RemoteFiles:
    """Only the active release's manifest and its sibling shared/ tree are addressable."""

    def __init__(self, params):
        self.stack = ExitStack()
        self.target = {key: params[key] for key in FILE_TARGET}
        self.mode = params.get("mode", "list")
        self.current = params["root"] == "current"
        self.expected = params.get("sha256")
        self.size = params.get("size")
        self.token = secrets.token_hex(16)
        self.digest = hashlib.sha256()

    def close(self):
        with suppress(OSError):
            self.stack.close()

    def begin(self):
        try:
            self.root, self.releases = project_root(self.stack, self.target, False)
            current = current_project(self.root)
            if not current:
                raise ProjectDestinationError
            if current != self.target["releaseId"]:
                raise ProjectBusy
            saved, self.source = project_release(self.stack, self.releases, current, self.target)
        except (ValueError, OSError, RecursionError) as exc:
            raise ProjectDestinationError from exc

        path = self.target["path"]
        self.components = [] if self.current else ["shared"]
        if path:
            self.components.extend(path.split("/"))
        if self.mode != "list":
            self.name = self.components.pop()
        self.parent, self.depth = remote_walk(self.stack, self.base(), self.components)
        missing = self.depth < len(self.components)
        if self.mode == "list":
            entries = [] if missing else self.listing(saved["files"])
            self.recheck()
            return {**self.target, "exists": not missing, "entries": entries}

        if self.mode == "upload":
            if not missing:
                try:
                    remote_slot(self.parent, self.name)
                except FileExistsError as exc:
                    raise RemoteFileError(-32035) from exc
            # No shared directory or final filename is needed until commit.
            self.stream = self.stack.enter_context(staged_file(self.root))
        else:
            if missing:
                raise ValueError
            info = os.stat(self.name, dir_fd=self.parent, follow_symlinks=False)
            if remote_kind(info) != "file":
                raise ValueError
            if self.current:
                item = next((f for f in saved["files"] if f["path"] == path), None)
                if (not item or info.st_size != item["size"] or stat.S_IMODE(info.st_mode) != project_mode(item)):
                    raise ValueError
                self.expected = item["sha256"]
            fd = os.open(self.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, dir_fd=self.parent)
            self.stream = self.stack.enter_context(os.fdopen(fd, "rb"))
            self.size = info.st_size
            if project_identity(os.fstat(fd)) != project_identity(info):
                raise ProjectBusy
            if not same_mount(self.parent, fd):
                raise ValueError
        self.identity = project_identity(os.fstat(self.stream.fileno()))
        return {**self.target, "token": self.token, "size": self.size}

    def base(self):
        return self.source if self.current else self.root

    def mounted_here(self, name):
        """Compare a directory entry without opening a file, device or FIFO for reading."""
        with ExitStack() as stack:
            child = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=self.parent)
            stack.callback(os.close, child)
            return same_mount(self.parent, child)

    def listing(self, files):
        path = self.target["path"]
        prefix = path + "/" if path else ""
        expected = {}
        if self.current:
            for item in files:
                if item["path"].startswith(prefix):
                    name, separator, _ = item["path"][len(prefix):].partition("/")
                    expected[name] = None if separator else item
            if not expected:
                raise ValueError
        rows = []
        parent = os.fstat(self.parent)
        with os.scandir(self.parent) as entries:
            for index, entry in enumerate(entries):
                if index >= MAX_REMOTE_ENTRIES:
                    raise RemoteFileError(-32037)
                try:
                    remote_parts(prefix + entry.name)
                    info = entry.stat(follow_symlinks=False)
                    kind = remote_kind(info)
                    if kind is None or (info.st_dev != parent.st_dev and not self.mounted_here(entry.name)):
                        continue
                except (ValueError, FileNotFoundError):
                    continue
                if self.current:
                    item = expected.get(entry.name)
                    if entry.name not in expected or (kind == "directory") != (item is None):
                        continue
                    if item and (item["size"] != info.st_size or stat.S_IMODE(info.st_mode) != project_mode(item)):
                        continue
                rows.append({"name": entry.name, "kind": kind, "size": info.st_size if kind == "file" else 0})
        if project_identity(os.fstat(self.parent)) != project_identity(parent):
            raise ProjectBusy
        return sorted(rows, key=lambda item: (item["kind"], item["name"].encode("utf-16-be")))

    def recheck(self):
        with ExitStack() as stack:
            release = self.target["releaseId"]
            versions = recheck_project(stack, self.target, self.root, self.releases, release)
            _, source = project_release(stack, versions, release, self.target)
            if not os.path.sameopenfile(source, self.source):
                raise ProjectBusy
            folder, count = remote_walk(stack, self.base(), self.components[:self.depth])
            if count != self.depth or not os.path.sameopenfile(folder, self.parent):
                raise ProjectBusy

    def check_file(self):
        if current_project(self.root) != self.target["releaseId"]:
            raise ProjectBusy
        info = os.fstat(self.stream.fileno())
        if project_identity(info) != self.identity:
            raise ProjectBusy
        if self.mode == "download":
            actual = os.stat(self.name, dir_fd=self.parent, follow_symlinks=False)
            if project_identity(actual) != self.identity or info.st_size != self.size:
                raise ProjectBusy
        elif info.st_nlink != staged_links(self.stream) or info.st_size != self.stream.tell():
            raise ValueError

    def chunk(self, params, data):
        offset = self.stream.tell()
        remaining = self.size - offset
        if params["offset"] != offset or not remaining or (data is None) != (self.mode == "download"):
            raise RemoteFileError(-32036)
        self.check_file()
        if self.mode == "upload":
            if len(data) > remaining:
                raise RemoteFileError(-32036)
            if self.stream.write(data) != len(data):
                raise OSError
            self.stream.flush()
            # Hash the staged bytes incrementally. A multi-GiB commit needs no
            # second full-file pass or unbounded RPC timeout.
            stored = os.pread(self.stream.fileno(), len(data), offset)
            if stored != data:
                raise RemoteFileError(-32036)
            self.identity = project_identity(os.fstat(self.stream.fileno()))
        else:
            data = self.stream.read(min(MAX_CHUNK, remaining))
            if len(data) != min(MAX_CHUNK, remaining):
                raise ProjectBusy
            self.check_file()
        self.digest.update(data)
        result = {"token": self.token, "offset": self.stream.tell()}
        if self.mode == "download":
            result["data"] = base64.b64encode(data).decode("ascii")
        return result

    def commit(self):
        digest = self.digest.hexdigest()
        if self.stream.tell() != self.size or (self.expected is not None and digest != self.expected):
            raise RemoteFileError(-32036)
        if self.mode == "upload":
            os.fsync(self.stream.fileno())
            # Use the pinned per-project releases directory as a short-lived
            # writer mutex. Do not upgrade or drop the shared deployment lock.
            try:
                fcntl.flock(self.releases, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ProjectBusy from exc
        self.recheck()
        self.check_file()
        if self.mode == "upload":
            parent, _ = remote_walk(self.stack, self.parent, self.components[self.depth:], create=True)
            # linkat publishes the verified inode atomically, without replacing
            # any same-name file, symlink or directory created during upload.
            try:
                remote_slot(parent, self.name)
                link_staged(parent, self.stream, self.name)
            except FileExistsError as exc:
                raise RemoteFileError(-32035) from exc
            os.fsync(parent)
        return {**self.target, "size": self.size, "sha256": digest}


class ProjectLink:
    """A stable, user-facing alias. Only 'current' changes on publish and rollback."""

    def __init__(self, params, name):
        self.name = name
        root = Path(os.environ.get("HOME", "")) / params["directory"]
        alias = Path(os.environ.get("HOME", "")) / "JetAnvil" / name
        if root == alias or root in alias.parents or alias in root.parents:
            raise ProjectLinkError
        self.target = str(root / "current")

    def inspect(self, stack, root, create=False):
        """A pre-existing link, even to this exact path, must have a matching private receipt."""
        try:
            folder = project_folder(stack, ["JetAnvil"], False, create)
            if folder is not None:
                try:
                    os.stat(PROJECT_OWNER, dir_fd=folder, follow_symlinks=False)
                except FileNotFoundError:
                    pass
                else:
                    raise ProjectLinkError
            saved = workspace_file(root, PROJECT_LINK, 512) if root is not None else None
            previous = None
            if saved is not None:
                record = decode(saved.decode())
                if (not isinstance(record, dict) or record.keys() != {"name", "identity"}
                        or not isinstance(record["name"], str) or not PROJECT_LINK_NAME.fullmatch(record["name"])
                        or not isinstance(record["identity"], list) or len(record["identity"]) != 3
                        or not all(type(n) is int for n in record["identity"])):
                    raise ProjectLinkError
                previous = record["name"]
            observed = self.receipt(folder, self.name) if folder is not None else None
            if observed is not None and observed != saved:
                raise ProjectLinkError
            if not create:
                self.folder, self.saved, self.previous = folder, saved, previous
                self.pending = observed is None
            elif (self.saved != saved or self.pending != (observed is None)
                  or (self.folder is not None and not os.path.sameopenfile(self.folder, folder))):
                raise ProjectBusy
            return folder
        except (ProjectDestinationError, OSError, ValueError, RecursionError) as exc:
            raise ProjectLinkError from exc

    def receipt(self, folder, name):
        try:
            info = os.stat(name, dir_fd=folder, follow_symlinks=False)
        except FileNotFoundError:
            return None
        if (not stat.S_ISLNK(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
                or os.readlink(name, dir_fd=folder) != self.target):
            raise ProjectLinkError
        return canonical({"name": name, "identity": project_identity(info)})

    def retire(self, folder, name, expected):
        # Leave any user replacement alone, including a newly created symlink
        # with the same target. Never unlink the public name after checking it:
        # another writer could have replaced it between the check and unlink.
        with suppress(ProjectLinkError, FileNotFoundError), ExitStack() as stack:
            pinned = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=folder)
            stack.callback(os.close, pinned)
            if not expected or self.receipt(folder, name) != expected:
                return
            pending = ".retiring-" + secrets.token_hex(16)
            move_private(folder, name, pending)
            if os.path.samestat(os.fstat(pinned), os.stat(pending, dir_fd=folder, follow_symlinks=False)):
                os.unlink(pending, dir_fd=folder)
            else:
                move_private(folder, pending, name)
            os.fsync(folder)

    @contextmanager
    def publish(self, stack, root):
        folder = self.inspect(stack, root, create=True)
        if not self.pending:
            yield
            return
        # symlinkat fails atomically on any occupied name. Keep the old link
        # until the single 'current' publication point has succeeded.
        try:
            os.symlink(self.target, self.name, dir_fd=folder)
        except OSError as exc:
            raise ProjectLinkError from exc
        receipt = self.receipt(folder, self.name)
        if receipt is None:
            raise ProjectBusy
        try:
            os.fsync(folder)
            atomic_write(root, PROJECT_LINK, receipt)
            linked = project_folder(stack, ["JetAnvil"], False, False, recheck=True)
            if (linked is None or not os.path.sameopenfile(folder, linked)
                    or self.receipt(linked, self.name) != receipt):
                raise ProjectBusy
            yield
        except BaseException:
            self.retire(folder, self.name, receipt)
            if workspace_file(root, PROJECT_LINK, 512) == receipt:
                if self.saved is None:
                    os.unlink(PROJECT_LINK, dir_fd=root)
                else:
                    atomic_write(root, PROJECT_LINK, self.saved)
            raise
        if self.previous and self.previous != self.name:
            self.retire(folder, self.previous, self.saved)


class ProjectTransfer:
    """Build a separate tree per release and publish it with one relative pointer switch."""

    def __init__(self, params):
        # Local link preferences do not change the release identity or the
        # on-disk manifest used by old clients and service launchers.
        self.params = {key: value for key, value in params.items() if key not in ("linkName", "foregroundOnly")}
        self.foreground_only = params.get("foregroundOnly", False)
        self.link = ProjectLink(params, params["linkName"]) if "linkName" in params else None
        self.files = params["files"]
        self.token = secrets.token_hex(16)
        self.stack = ExitStack()
        self.output = None
        self.published = False

    def close(self):
        if self.output is not None:
            with suppress(OSError):
                self.output.close()
        self.stack.close()

    def plan(self, begin):
        try:
            self.root, self.releases = project_root(self.stack, self.params, begin)
            if self.foreground_only:
                # Service installation needs this project's shared lock. Check again under the
                # exclusive lock to cover a new service between approval and project.begin.
                service_request(SERVICE_STATUS, {**{k: self.params[k] for k in PROJECT_TARGET},
                                                 "foregroundOnly": True})
            self.previous = current_project(self.root)
            saved, self.source = project_release(self.stack, self.releases, self.previous, self.params)
            previous = {item["path"]: item for item in saved.get("files", [])}
        except (OSError, ValueError) as exc:
            if isinstance(exc, OSError) and exc.errno in (errno.ENOSPC, errno.EDQUOT):
                raise
            raise ProjectDestinationError from exc
        if self.link:
            self.link.inspect(self.stack, self.root)
        needed, identities = [], {}
        for index, item in enumerate(self.files):
            path = item["path"]
            identity = project_content(self.source, item) if previous.get(path) == item else None
            if identity is None:
                needed.append(index)
            else:
                identities[path] = identity
        wanted = {f["path"] for f in self.files}
        removed = [path for path in previous if path not in wanted]
        self.previous_entries = previous.values()
        verified = identities if not needed and not removed else None
        # Omitted bindings preserve the file-only comparison used by older clients.
        same_binding = "binding" not in self.params or self.params["binding"] == saved.get("binding")
        # When publishing a different release, keep the existing warning that
        # untracked files (including runtime output) stay with the old release.
        reuse = verified is not None and same_binding
        self.untracked = self.previous is not None and not project_tree(
            self.source, self.previous_entries, verified, outputs=reuse)
        current = reuse and not self.untracked
        result = {"directory": self.params["directory"], "current": current,
                  "needed": needed, "removed": removed, "previous": self.previous}
        if self.untracked:
            result["untracked"] = True
        if self.link and self.link.pending:
            result["linkPending"] = True
        if begin and (not current or result.get("linkPending")):
            self.link_only = current
            self.needed = set(needed)
            self.remaining = deque(i for i in needed if self.files[i]["size"])
            result["token"] = self.token
            if current:
                self.release_id = self.previous
                result["releaseId"] = self.release_id
                self.target = self.source
                return result
            if "metadata" in self.params:
                last = project_counter(self.root, self.releases, self.params)
                if last >= MAX_RELEASE_NUMBER or last < saved.get("number", 0):
                    raise ReleaseProtected
                self.params["number"] = last + 1
            self.manifest = canonical({"version": 1, **self.params, "nonce": secrets.token_hex(16),
                                       "createdAt": time.time_ns() // 1_000_000})
            self.release_id = hashlib.sha256(self.manifest).hexdigest()
            # Recovery must distinguish two deployments that use the same Python lock.
            result["releaseId"] = self.release_id
            os.mkdir(self.release_id, 0o700, dir_fd=self.releases)
            self.release = directory(self.stack, self.releases, self.release_id, False)
            self.stack.callback(self.discard)
            self.target = directory(self.stack, self.release, "files", True)
        return result

    def discard(self):
        # Only our randomly named, still-pinned, unpublished draft can be removed.
        if self.published:
            return
        with suppress(OSError):
            path = f"/proc/self/fd/{self.releases}/{self.release_id}"
            if os.path.samestat(os.fstat(self.release), os.lstat(path)):
                shutil.rmtree(path)

    def new_file(self, item):
        with ExitStack() as stack:
            parent, name = project_parent(stack, self.target, item["path"], True)
            fd = os.open(name, os.O_EXCL | os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            return os.fdopen(fd, "wb")

    @staticmethod
    def finish_file(stream, item):
        stream.flush()
        os.fchmod(stream.fileno(), project_mode(item))
        os.fsync(stream.fileno())

    def chunk(self, params, data):
        index = params["index"]
        if not self.remaining or self.remaining[0] != index:
            raise ValueError
        item = self.files[index]
        if self.output is None:
            self.output = self.new_file(item)
        if self.output.tell() != params["offset"] or self.output.tell() + len(data) > item["size"]:
            raise ValueError
        if self.output.write(data) != len(data):
            raise OSError
        offset = self.output.tell()
        if offset == item["size"]:
            self.finish_file(self.output, item)
            self.output.close()
            self.output = None
            self.remaining.popleft()
        return {"index": index, "offset": offset}

    def commit(self):
        if self.remaining:
            raise ValueError
        if not self.link_only:
            self.finish_draft()
        identities = {item["path"]: project_content(self.target, item) for item in self.files}
        if None in identities.values():
            raise ValueError
        require_release_environment(self.params)
        if not self.link_only:
            atomic_write(self.release, MANIFEST, self.manifest)
            if "number" in self.params:
                atomic_write(self.release, RELEASE_STABLE, stability_record(self.release_id, False))
            os.fsync(self.target)
            os.fsync(self.releases)
        # Reopen the destination before publishing to detect parent swaps,
        # changed ownership, a replaced draft or an out-of-band pointer edit.
        with ExitStack() as stack:
            if self.link:
                stack.enter_context(self.link.publish(stack, self.root))
            releases = recheck_project(stack, self.params, self.root, self.releases, self.previous)
            if self.link_only:
                _, target = project_release(stack, releases, self.release_id, self.params)
            else:
                release = directory(stack, releases, self.release_id, False)
                if (release is None or not os.path.sameopenfile(release, self.release)
                        or workspace_file(release, MANIFEST, MAX_RESPONSE) != self.manifest):
                    raise ProjectBusy
                target = directory(stack, release, "files", False)
            if target is None or not os.path.sameopenfile(target, self.target):
                raise ProjectBusy
            if (not self.link_only and self.previous and not self.untracked
                    and not project_tree(self.source, self.previous_entries, outputs=True)):
                raise ProjectBusy
            if not project_tree(target, self.files, identities, outputs=self.link_only):
                raise ProjectBusy
            if not self.link_only:
                if "number" in self.params:
                    number = self.params["number"]
                    expected = counter_record(self.params, number - 1) if number > 1 else None
                    if workspace_file(self.root, PROJECT_COUNTER, 256) != expected:
                        raise ReleaseProtected
                    # Persist before switching current. A crash can leave a gap but never a reused number.
                    atomic_write(self.root, PROJECT_COUNTER, counter_record(self.params, number))
                switch_project(self.root, self.release_id, self.previous)
            self.published = True
        os.fsync(self.root)
        return {"directory": self.params["directory"], "needed": [], "removed": [],
                "current": True, "previous": self.release_id}

    def finish_draft(self):
        for index, item in enumerate(self.files):
            if index in self.needed and item["size"]:
                continue
            with self.new_file(item) as stream:
                if index not in self.needed and not project_content(self.source, item, stream):
                    raise ProjectBusy
                self.finish_file(stream, item)


TRTEXEC = "/usr/src/tensorrt/bin/trtexec"
TRTEXEC_11 = "/usr/bin/trtexec"
RECEIPT = "engine.json"
SIMULATION = """
import os, sys, time
print("Simulation: preparing a synthetic FP16 engine marker.")
time.sleep(0.65)
os.write(int(sys.argv[1]), ("JetAnvil simulation only: FP16 " + sys.argv[2]).encode())
print("Simulation complete. This marker is not a TensorRT engine.")
"""


class ToolUnavailable(Exception):
    pass


class ModelPrecisionError(Exception):
    pass


class JobCanceled(Exception):
    pass


def tensorrt_tool(installed=None):
    """Select a package-owned tool without executing it or consulting the SSH user's PATH."""
    if installed is None:
        _, installed = packages("arm64", [])
    versions = {p["packageName"]: p["packageVersion"] for p in installed if p["architecture"] == "arm64"}
    version = versions.get("libnvinfer-bin", "")
    match = re.fullmatch(r"(?:[0-9]+:)?(10|11)\.[0-9][A-Za-z0-9.+~-]*", version)
    if not match:
        return None
    major = match[1]
    required = ["libnvinfer" + major, "libnvonnxparsers" + major]
    if major == "11":
        required.append("python3-libnvinfer")
    if any(versions.get(package) != version for package in required):
        return None
    path = TRTEXEC_11 if major == "11" else TRTEXEC
    try:
        paths = query(["/usr/bin/dpkg-query", "-L", "libnvinfer-bin:arm64"]).splitlines()
        info = os.stat(path, follow_symlinks=False)
        if (path not in paths or not stat.S_ISREG(info.st_mode) or info.st_uid != 0
                or info.st_mode & 0o022 or not os.access(path, os.X_OK)):
            return None
        return {"path": path, "version": version, "sha256": digest(path),
                "precisionMode": "explicit-fp16" if major == "11" else "fp16-flag"}
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
        return None


def engine_tool(mode):
    if mode == "simulation":
        return hashlib.sha256(SIMULATION.encode()).hexdigest(), None
    release = optional("/etc/nv_tegra_release")
    if os.uname().machine != "aarch64" or not release:
        raise ToolUnavailable
    tool = tensorrt_tool()
    if tool is None:
        raise ToolUnavailable
    # The same model bytes can produce different plans under different typing rules.
    identity = [tool, release, tree("compatible"), tree("model")]
    return hashlib.sha256(canonical(identity)).hexdigest(), tool


def engine_params(method, params):
    if not isinstance(params, dict):
        raise ValueError
    if method != START:
        if (params.keys() != {"jobId"} or not isinstance(params["jobId"], str)
                or not PROJECT_KEY.fullmatch(params["jobId"])):
            raise ValueError
        return
    op = params.get("operation")
    if (op not in ("build", "reuse", "verify") or params.get("mode") not in ("native", "simulation")
            or not isinstance(params.get("fingerprint"), str) or not SHA256.fullmatch(params["fingerprint"])):
        raise ValueError
    extra = {"mode", "operation", "fingerprint"}
    if op == "reuse":
        extra.add("source")
        source = params.get("source")
        if (not isinstance(source, dict) or source.keys() != {"environment", "sha256", "engineSha256"}
                or source["environment"] == params.get("environment")
                or not isinstance(source["engineSha256"], str) or not SHA256.fullmatch(source["engineSha256"])):
            raise ValueError
        workspace_params({"environment": source["environment"], "sha256": source["sha256"],
                          "projectKey": params.get("projectKey")}, False)
    artifact_params(ART_STATUS, {k: v for k, v in params.items() if k not in extra})
    if (params["files"][0]["role"] == "model") != (op != "verify"):
        raise ValueError


def engine_receipt(build, params):
    raw = workspace_file(build, RECEIPT, 8192)
    if raw is None:
        return None
    value = decode(raw.decode("utf-8"))
    if (not isinstance(value, dict) or value.keys() != {"version", "request", "tool", "engine"}
            or type(value["version"]) is not int or value["version"] != 1
            or not isinstance(value["tool"], str) or not SHA256.fullmatch(value["tool"])):
        raise ValueError
    request, engine = value["request"], value["engine"]
    engine_params(START, request)
    if (request["operation"] == "verify" or request["projectKey"] != params["projectKey"]
            or request["environment"] != params["environment"] or not isinstance(engine, dict)
            or engine.keys() != {"sha256", "size"} or not isinstance(engine["sha256"], str)
            or not SHA256.fullmatch(engine["sha256"]) or type(engine["size"]) is not int
            or not 1 <= engine["size"] <= MAX_ARTIFACT):
        raise ValueError
    return value


def engine_profile(config, params):
    body = checked_configuration(config.decode("utf-8"), params["environment"])
    environment = body.get("environment", {})
    target = environment.get("target", body.get("target")) if isinstance(environment, dict) else None
    inference, model = body.get("inference"), body.get("model")
    expected = "build" if params["operation"] == "build" else "existing"
    if (not isinstance(target, dict) or target.get("architecture") != "arm64"
            or not isinstance(inference, dict) or inference.get("engine") != expected
            or inference.get("backend") != "tensorrt" or inference.get("precision") != "fp16"
            or inference.get("plugins", False) is not False):
        raise ValueError
    if params["operation"] != "verify" and (
            not isinstance(model, dict) or model.get("format") != "onnx"
            or not isinstance(model.get("path"), str) or not model["path"].lower().endswith(".onnx")):
        raise ValueError
    return target, model, {k: v for k, v in inference.items() if k != "engine"}


class EngineWorkspace:
    """Keep project and build directory locks while resolving or publishing a job."""

    def __init__(self, stack, params, tool, *, source=False, locked=False):
        state, inputs, config, folders = open_workspace(stack, params)
        if state["state"] != "ready":
            raise ValueError
        self.build, self.deploy = folders["build"], folders["deploy"]
        if not locked:
            fcntl.flock(self.build, (fcntl.LOCK_SH if source else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        self.profile = engine_profile(config, params)
        self.params = params
        self.identity = {"version": 1, "request": params, "tool": tool}
        op = params["operation"]
        self.receipt = None if op == "verify" else engine_receipt(self.build, params)
        self.cached = None
        if self.receipt and self.receipt["tool"] == tool:
            previous = self.receipt["request"]
            # The application belongs to the deployment manifest, not the FP16 recipe.
            # Only an explicit dev build may rebind its receipt after an app-only sync.
            if op == "build" and not source:
                previous = {**previous, "files": [previous["files"][0], params["files"][1]]}
            if previous == params:
                self.cached = self.receipt["engine"]
        if op == "reuse":
            origin = params["source"]
            request = {k: v for k, v in params.items() if k != "source"}
            request.update(operation="build", environment=origin["environment"], sha256=origin["sha256"])
            self.source = EngineWorkspace(stack, request, tool, source=True, locked=locked)
            if (self.source.profile != self.profile or self.source.cached is None
                    or self.source.cached["sha256"] != origin["engineSha256"]):
                raise ValueError
            self.objects = self.source.objects
        else:
            expected = {k: params[k] for k in ("projectKey", "environment", "sha256", "files")}
            if artifact_manifest(inputs, params) != {"version": 1, **expected}:
                raise ValueError
            self.objects = directory(stack, inputs, "objects", False)
            if self.objects is None:
                raise ValueError

    def recheck(self):
        """Detect out-of-band changes despite the cooperative workspace locks."""
        with ExitStack() as stack:
            current = EngineWorkspace(stack, self.params, self.identity["tool"], locked=True)
            if (current.receipt != self.receipt or not os.path.sameopenfile(self.build, current.build)
                    or not os.path.sameopenfile(self.objects, current.objects)
                    or not os.path.sameopenfile(self.deploy, current.deploy)):
                raise ValueError
            if self.params["operation"] == "reuse" and (
                    current.source.receipt != self.source.receipt
                    or not os.path.sameopenfile(self.source.build, current.source.build)):
                raise ValueError

    def publish(self, stream, engine, checkpoint):
        name = engine["sha256"] + ".engine"
        repair = False
        with private_file(self.build, name, MAX_ARTIFACT) as existing:
            if existing is None:
                checkpoint()
                link_staged(self.build, stream, name)
            elif not verified(existing, engine, checkpoint):
                if not self.receipt or self.receipt["engine"] != engine:
                    raise ValueError
                # Close the descriptor before replacing this owned, corrupt file.
                repair = True
        if repair:
            checkpoint()
            pending = ".pending-" + secrets.token_hex(16)
            link_staged(self.build, stream, pending)
            try:
                os.replace(pending, name, src_dir_fd=self.build, dst_dir_fd=self.build)
            finally:
                with suppress(FileNotFoundError):
                    os.unlink(pending, dir_fd=self.build)
        os.fsync(self.build)
        checkpoint()
        atomic_write(self.build, RECEIPT, json.dumps({**self.identity, "engine": engine}).encode())


class CheckedInputs:
    """Pin verified read-only descriptors and detect a switch before publication."""

    def __init__(self, stack, workspace, checkpoint):
        self.stack = stack
        self.workspace = workspace
        self.checkpoint = checkpoint
        self.files = []

    def open(self, folder, name, item):
        stream = self.stack.enter_context(private_file(folder, name, MAX_ARTIFACT))
        if stream is None or not verified(stream, item, self.checkpoint):
            raise ValueError
        stream.seek(0)
        self.files.append((folder, name, os.fstat(stream.fileno())))
        return stream

    def recheck(self):
        self.checkpoint()
        self.workspace.recheck()
        for folder, name, original in self.files:
            current = os.stat(name, dir_fd=folder, follow_symlinks=False)
            if not os.path.samestat(original, current) or current.st_ctime_ns != original.st_ctime_ns:
                raise ValueError


class LastLine:
    """Capture only the final nonempty stdout line, independently of log truncation."""

    def __init__(self, limit):
        self.limit = limit
        self.partial = self.line = b""

    def feed(self, chunk):
        pieces = chunk.split(b"\n")
        for index, piece in enumerate(pieces):
            self.partial = (self.partial + piece)[:self.limit + 1]
            if index < len(pieces) - 1 or not chunk:
                if self.partial.strip() or len(self.partial) > self.limit:
                    self.line = self.partial
                self.partial = b""

    def json(self):
        if len(self.line) > self.limit:
            raise ValueError
        return decode(self.line.decode("utf-8"))


class RemoteJob:
    """One bounded producer. The NDJSON session remains responsive to cancel and EOF."""

    def __init__(self, params):
        self.job_id = secrets.token_hex(16)
        self.params = params
        self.logs = deque()
        self.sequence = 0
        self.condition = threading.Condition()
        self.stop = threading.Event()
        self.status = "running"
        self.details = {}
        self.stack = ExitStack()
        try:
            self.preflight()
            self.worker = threading.Thread(target=self.run, name="jetanvil-" + self.category)
            self.worker.start()
        except BaseException:
            self.stack.close()
            raise

    def checkpoint(self):
        if self.stop.is_set():
            raise JobCanceled
        if time.monotonic() >= self.deadline:
            raise TimeoutError

    def log(self, stream, text):
        text = "".join(c if c.isprintable() else " " for c in text).strip()
        # 2048 Unicode characters fit within 4096 UTF-16 code units in the client.
        for offset in range(0, len(text), 2048):
            if self.sequence >= 512:
                return
            if stream != "system" and self.sequence >= 510:
                if self.sequence == 510:
                    self.log("system", self.category.capitalize() + " output truncated after 510 log entries.")
                return
            with self.condition:
                self.sequence += 1
                self.logs.append({"sequence": self.sequence, "stream": stream, "text": text[offset:offset+2048]})
                self.condition.notify()

    def poll(self):
        with self.condition:
            if not self.logs and self.status == "running":
                self.condition.wait(timeout=0.1)
            return self.response()

    def response(self):
        logs = [self.logs.popleft() for _ in range(min(64, len(self.logs)))]
        status = "running" if self.logs else self.status
        return {"jobId": self.job_id, "status": status, "logs": logs,
                **(self.details if status != "running" else {})}

    def close(self):
        self.stop.set()
        self.worker.join()
        return self.status == "canceled"

    def run(self):
        try:
            with self.stack:
                self.log("system", f"{self.mode.capitalize()} {self.category} {self.params['operation']} started.")
                result = self.execute()
            status, details = "succeeded", {"result": result}
            self.log("system", self.category.capitalize() + " integrity checks passed.")
        except JobCanceled:
            status, details = "canceled", {}
        except TimeoutError:
            status, details = "failed", {"error": self.category.capitalize() + " job timed out."}
        except (CaptureFailure, ModelPrecisionError) as error:
            status, details = "failed", {"error": str(error)}
        except subprocess.CalledProcessError as error:
            code = error.returncode
            reason = f"exited with status {code}" if code > 0 else f"was terminated by signal {-code}"
            message = f"{self.category.capitalize()} process {reason}."
            self.log("system", message)
            status, details = "failed", {"error": message}
        except Exception:
            message = self.category.capitalize() + " job failed a process, storage or integrity check."
            status, details = "failed", {"error": message}
        with self.condition:
            self.status, self.details = status, details
            self.condition.notify()

    def invoke(self, args, fds, report_limit=0):
        final_line = LastLine(report_limit) if report_limit else None
        self.checkpoint()
        with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              cwd="/", env={"LC_ALL": "C"}, start_new_session=True, pass_fds=fds) as child:
            try:
                with selectors.DefaultSelector() as selector:
                    selector.register(child.stdout, selectors.EVENT_READ, "stdout")
                    selector.register(child.stderr, selectors.EVENT_READ, "stderr")
                    decoders = {s: codecs.getincrementaldecoder("utf-8")("replace") for s in ("stdout", "stderr")}
                    pending = {"stdout": "", "stderr": ""}
                    while selector.get_map() or child.poll() is None:
                        self.checkpoint()
                        for key, _ in selector.select(timeout=0.05):
                            chunk = os.read(key.fd, 8192)
                            if not chunk:
                                selector.unregister(key.fd)
                            if final_line is not None and key.data == "stdout":
                                final_line.feed(chunk)
                            if self.sequence > 510:
                                continue
                            channel = key.data
                            text = pending[channel] + decoders[channel].decode(chunk, final=not chunk)
                            lines = re.split(r"[\r\n]", text)
                            last = lines.pop() if chunk else ""
                            for line in lines:
                                self.log(channel, line)
                            while len(last) > 2048:
                                self.log(channel, last[:2048])
                                last = last[2048:]
                            pending[channel] = last
                    if child.returncode != 0:
                        raise subprocess.CalledProcessError(child.returncode, self.category)
            finally:
                if child.poll() is None:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGKILL)
                    child.wait()

        if final_line is not None:
            return final_line.json()


# TensorRT 11 removed --fp16. Inspect the parsed, strongly typed graph before
# building. A cast or a half initializer alone is not evidence of FP16 compute.
# Keep the native parser in a cancellable child, outside the stdlib-only Runner.
EXPLICIT_FP16_PROBE = """
import os, sys
os.environ["CUDA_CACHE_DISABLE"] = "1"
import tensorrt as trt

if trt.__version__ != sys.argv[2]:
    sys.exit("TensorRT Python version differs from the installed builder.")
logger = trt.Logger(trt.Logger.ERROR)
builder = trt.Builder(logger)
network = builder.create_network(0)
parser = trt.OnnxParser(network, logger)
if not parser.parse_from_file(sys.argv[1]):
    sys.exit("Cannot parse the ONNX model with TensorRT.")
if (network.num_inputs != 1 or network.num_outputs != 1
        or network.get_input(0).dtype != trt.DataType.FLOAT
        or network.get_output(0).dtype != trt.DataType.FLOAT):
    sys.exit("The YOLOv8 application requires one FP32 input and one FP32 output.")
compute = 0
for index in range(network.num_layers):
    layer = network.get_layer(index)
    if layer.type in (trt.LayerType.CONVOLUTION, trt.LayerType.MATRIX_MULTIPLY):
        if layer.get_input(0).dtype != trt.DataType.HALF or layer.get_output(0).dtype != trt.DataType.HALF:
            sys.exit("Found non-FP16 convolution or matrix multiplication in ONNX.")
        compute += 1
if not compute:
    sys.exit("No FP16 convolution or matrix multiplication in ONNX.")
print(f"Verified {compute} FP16 convolution/matrix layers and FP32 I/O in the TensorRT network.")
"""


class EngineJob(RemoteJob):
    category = "engine"

    def preflight(self):
        self.mode = self.params["mode"]
        self.tool, self.builder = (None, None) if self.params["operation"] == "verify" else engine_tool(self.mode)
        self.deadline = time.monotonic() + (30 if self.mode == "simulation" else 1800)
        self.workspace = EngineWorkspace(self.stack, self.params, self.tool)

    def process(self, model, output):
        output_fd = output.fileno()
        if self.params["mode"] == "simulation":
            args = ["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", SIMULATION,
                    str(output_fd), self.params["files"][0]["sha256"]]
            fds = (output_fd,)
        else:
            source = f"/proc/self/fd/{model.fileno()}"
            flags = ["--fp16"]
            if self.builder["precisionMode"] == "explicit-fp16":
                self.log("system", "Checking explicitly typed FP16 ONNX for TensorRT 11.")
                version = self.builder["version"].split(":")[-1].split("-")[0].split("+")[0]
                try:
                    self.invoke(["/usr/bin/python3", "-I", "-B", "-c", EXPLICIT_FP16_PROBE, source, version],
                                (model.fileno(),))
                except subprocess.CalledProcessError as exc:
                    raise ModelPrecisionError("TensorRT 11 requires explicit FP16 ONNX with FP32 I/O. "
                                              "Check the parser log and Python bindings.") from exc
                flags = []
            args = [self.builder["path"], f"--onnx={source}", *flags,
                    f"--saveEngine=/proc/self/fd/{output_fd}", "--skipInference"]
            fds = (model.fileno(), output_fd)
        self.invoke(args, fds)

    def result(self, engine, cached):
        fields = {k: self.params[k] for k in ("operation", "mode", "fingerprint")}
        digest = engine["sha256"]
        path = "inputs/objects/" + digest if fields["operation"] == "verify" else f"build/{digest}.engine"
        return {**fields, "sha256": digest, "size": engine["size"], "path": path, "cached": cached}

    def execute(self):
        with ExitStack() as stack:
            workspace = self.workspace
            op = self.params["operation"]
            self.checkpoint()
            files = self.params["files"]
            pinned = CheckedInputs(stack, workspace, self.checkpoint)
            checked_file, recheck = pinned.open, pinned.recheck
            streams = [checked_file(workspace.objects, item["sha256"], item) for item in files]
            if op == "verify":
                recheck()
                self.log("system", "Verified the external engine without deserializing it.")
                return self.result(files[1], False)
            if op == "reuse":
                origin = workspace.source.cached
                source = checked_file(workspace.source.build, origin["sha256"] + ".engine", origin)
            if workspace.cached:
                name = workspace.cached["sha256"] + ".engine"
                with private_file(workspace.build, name, MAX_ARTIFACT) as cached:
                    if cached is not None and verified(cached, workspace.cached, self.checkpoint):
                        recheck()
                        if workspace.receipt["request"] != self.params:
                            atomic_write(workspace.build, RECEIPT, json.dumps(
                                {**workspace.identity, "engine": workspace.cached}).encode())
                        self.log("system", "Verified a matching cached engine.")
                        return self.result(workspace.cached, True)
            output = stack.enter_context(staged_file(workspace.build))
            if op == "build":
                self.process(streams[0], output)
            else:
                self.log("system", "Copying the verified development engine.")
                while part := source.read(MAX_CHUNK):
                    self.checkpoint()
                    output.write(part)
            output.flush()
            os.fsync(output.fileno())
            info = os.fstat(output.fileno())
            if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                    or info.st_nlink != staged_links(output) or not 1 <= info.st_size <= MAX_ARTIFACT):
                raise ValueError
            output.seek(0)
            engine = {"size": info.st_size, "sha256": stream_digest(output, info.st_size, self.checkpoint)}
            if op == "reuse" and engine != origin:
                raise ValueError
            if self.mode == "native" and engine_tool(self.mode)[0] != self.tool:
                raise ModelPrecisionError("TensorRT changed during this operation. Refresh the SSH host.")
            recheck()
            workspace.publish(output, engine, self.checkpoint)
            return self.result(engine, False)


COMPATIBILITY = "compatibility.json"
ACTIVE = "active.json"
LATEST = "latest.json"
VIDEO = "video.json"
MAX_VIDEO_FRAMES = 100000
INPUT_SHAPE = [1, 3, 640, 640]
FRAME_SIZE = 640 * 640 * 3  # Packed RGB8, no header or row padding.
ELF_MACHINE = 183  # EM_AARCH64
SIMULATED_APPLICATION = """
import json, sys, time
operation = sys.argv[1]
print("Simulation only. No uploaded application or engine is executed.")
time.sleep(0.65 if operation == "run" else 0.15)
report = {"version": 1, "operation": operation}
if operation == "check":
    report.update(compatible=True, inputShape=[1, 3, 640, 640])
else:
    report.update(frames=1, detections=2, maxScore=0.875, latencyMs=1.5)
print(json.dumps(report))
"""
SIMULATED_IMAGE_APPLICATION = """
import json, time
print("Simulation only. Fixed cup and spoon examples, independent of the image. No inference was performed.")
time.sleep(0.65)
boxes = [
    {"classId": 41, "score": 0.94, "x1": 184, "y1": 125, "x2": 436, "y2": 436},
    {"classId": 44, "score": 0.78, "x1": 347, "y1": 176, "x2": 453, "y2": 454}
]
print(json.dumps({"version": 2, "operation": "run", "frames": 1, "detections": 2,
                  "maxScore": 0.94, "latencyMs": 1.5, "boxes": boxes, "timingsMs": [1.3, 1.4, 1.5, 1.6, 1.7]}))
"""


class FrameError(Exception):
    pass


class Frame:
    """A single session-local frame. Only the next matching run can take ownership."""

    def __init__(self, digest):
        self.digest = digest
        self.data = bytearray()

    def append(self, digest, offset, data):
        if (digest != self.digest or offset != len(self.data)
                or len(data) != min(MAX_CHUNK, FRAME_SIZE - offset)):
            raise ValueError
        self.data.extend(data)
        if len(self.data) == FRAME_SIZE and hashlib.sha256(self.data).hexdigest() != digest:
            raise ValueError
        return {"imageSha256": digest, "offset": len(self.data)}

    def descriptor(self, stack):
        """Expose a sealed, read-only Linux memfd to the checked application."""
        try:
            fd = os.memfd_create("jetanvil-rgb8", os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
            with os.fdopen(fd, "wb") as stream:
                os.fchmod(fd, 0o400)
                if stream.write(self.data) != FRAME_SIZE:
                    raise FrameError
                stream.flush()
                seals = fcntl.F_SEAL_SEAL | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_GROW | fcntl.F_SEAL_WRITE
                fcntl.fcntl(fd, fcntl.F_ADD_SEALS, seals)
                readonly = os.open(f"/proc/self/fd/{fd}", os.O_RDONLY)
                stack.callback(os.close, readonly)
            if hashlib.sha256(os.pread(readonly, FRAME_SIZE, 0)).hexdigest() != self.digest:
                raise FrameError
            return readonly
        except (AttributeError, OSError) as error:
            raise FrameError from error


def deployment_params(method, params):
    if method != DEPLOY_START:
        engine_params(POLL, params)
        return
    if not isinstance(params, dict) or params.get("operation") not in ("check", "deploy", "run", "verify"):
        raise ValueError
    patterns = {"engineSha256": SHA256, "fingerprint": SHA256}
    if params["operation"] in ("run", "verify") and "imageSha256" in params:
        patterns["imageSha256"] = SHA256
    if params["operation"] == "verify":
        patterns.update(runId=PROJECT_KEY, resultSha256=SHA256)
    if (params.keys() != patterns.keys() | {"operation", "engine", "engineSize"}
            or any(not isinstance(params[k], str) or not p.fullmatch(params[k]) for k, p in patterns.items())
            or type(params["engineSize"]) is not int or not 1 <= params["engineSize"] <= MAX_ARTIFACT):
        raise ValueError
    engine_params(START, params["engine"])


def canonical(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def runtime_identity(mode):
    if mode == "simulation":
        return hashlib.sha256(SIMULATED_APPLICATION.encode()).hexdigest()
    release = optional("/etc/nv_tegra_release")
    if os.uname().machine != "aarch64" or not release:
        raise ToolUnavailable
    return hashlib.sha256(canonical([release, os.uname().release, tree("model"), tree("compatible")])).hexdigest()


def require_native_app(stream):
    header = os.pread(stream.fileno(), 64, 0)
    if (len(header) != 64 or header[:7] != b"\x7fELF\x02\x01\x01"
            or int.from_bytes(header[16:18], "little") not in (2, 3)
            or int.from_bytes(header[18:20], "little") != ELF_MACHINE
            or int.from_bytes(header[20:24], "little") != 1
            or int.from_bytes(header[52:54], "little") != 64):
        raise ToolUnavailable


def require_shape(shape):
    if shape != INPUT_SHAPE or any(type(n) is not int for n in shape):
        raise ValueError


def require_summary(summary, image_sha=None):
    fields = {"frames", "detections", "maxScore", "latencyMs"}
    if image_sha is not None:
        fields.update(("imageSha256", "boxes", "timingsMs"))
    if (not isinstance(summary, dict) or summary.keys() != fields
            or type(summary["frames"]) is not int or summary["frames"] != 1
            or type(summary["detections"]) is not int or not 0 <= summary["detections"] <= 8400
            or type(summary["maxScore"]) not in (int, float) or not 0 <= summary["maxScore"] <= 1
            or type(summary["latencyMs"]) not in (int, float) or not 0 <= summary["latencyMs"] <= 300000):
        raise ValueError
    if image_sha is None:
        return
    timings, boxes = summary["timingsMs"], summary["boxes"]
    if (summary["imageSha256"] != image_sha
            or not isinstance(timings, list) or len(timings) != 5
            or any(type(t) not in (int, float) or not 0 < t <= 300000 for t in timings)
            or abs(summary["latencyMs"] - sum(timings) / 5) > 0.0010000001
            or not isinstance(boxes, list) or len(boxes) != summary["detections"]):
        raise ValueError
    require_boxes(boxes, summary["maxScore"])


def require_boxes(boxes, max_score=1):
    if not isinstance(boxes, list) or len(boxes) > 100:
        raise ValueError
    for box in boxes:
        if (not isinstance(box, dict) or box.keys() != {"classId", "score", "x1", "y1", "x2", "y2"}
                or type(box["classId"]) is not int or not 0 <= box["classId"] <= 79
                or any(type(box[k]) not in (int, float) for k in ("score", "x1", "y1", "x2", "y2"))
                or not 0 <= box["score"] <= max_score
                or not 0 <= box["x1"] < box["x2"] <= 640 or not 0 <= box["y1"] < box["y2"] <= 640):
            raise ValueError


def application_report(operation, value, image_sha=None):
    version = 2 if image_sha is not None else 1
    if (not isinstance(value, dict) or type(value.get("version")) is not int or value["version"] != version
            or value.get("operation") != operation):
        raise ValueError
    if operation == "check":
        if value.keys() != {"version", "operation", "compatible", "inputShape"} or value["compatible"] is not True:
            raise ValueError
        require_shape(value["inputShape"])
        return None
    summary = {k: v for k, v in value.items() if k not in ("version", "operation")}
    if image_sha is not None:
        if "imageSha256" in summary:
            raise ValueError
        summary["imageSha256"] = image_sha
    require_summary(summary, image_sha)
    return summary


def deployment_record(folder, name, engine):
    """Accept only canonical JetAnvil records owned by this project and environment."""
    raw = workspace_file(folder, name, 65536 if name == LATEST else 16384)
    if raw is None:
        return None
    value = decode(raw.decode("utf-8"))
    if not isinstance(value, dict) or canonical(value) != raw:
        raise ValueError
    identifiers = {"runtime": SHA256, "checkId": PROJECT_KEY}
    if name in (ACTIVE, LATEST, VIDEO):
        identifiers["activationId"] = PROJECT_KEY
    keys = {"version", "request"}
    if name == COMPATIBILITY and value.get("pending") is True:
        keys.add("pending")
    if name == LATEST:
        identifiers["runId"] = PROJECT_KEY
        if "imageSha256" in value:
            identifiers["imageSha256"] = SHA256
        if "summary" in value:
            keys.add("summary")
            require_summary(value["summary"], value.get("imageSha256"))
    if name == VIDEO:
        identifiers.update(runId=PROJECT_KEY, videoSha256=SHA256)
        if "summary" in value:
            keys.add("summary")
            identifiers["transcriptSha256"] = SHA256
            summary = value["summary"]
            if (not isinstance(summary, dict) or summary.keys() != {"frames", "detections", "meanLatencyMs"}
                    or type(summary["frames"]) is not int or not 1 <= summary["frames"] <= MAX_VIDEO_FRAMES
                    or type(summary["detections"]) is not int
                    or not 0 <= summary["detections"] <= 100 * summary["frames"]
                    or type(summary["meanLatencyMs"]) not in (int, float)
                    or not 0 < summary["meanLatencyMs"] <= 300000):
                raise ValueError
    if (value.keys() != keys | identifiers.keys() or type(value["version"]) is not int or value["version"] != 1
            or any(not isinstance(value[k], str) or not p.fullmatch(value[k]) for k, p in identifiers.items())):
        raise ValueError
    request = value["request"]
    if not isinstance(request, dict) or "operation" in request:
        raise ValueError
    deployment_params(DEPLOY_START, {**request, "operation": "check"})
    if any(request["engine"][k] != engine[k] for k in ("environment", "projectKey")):
        raise ValueError
    return value


class DeploymentJob(RemoteJob):
    category = "deployment"

    def __init__(self, params, frame=None):
        self.frame = frame
        super().__init__(params)

    def preflight(self):
        self.op = self.params["operation"]
        request = self.params["engine"]
        self.mode = request["mode"]
        self.image_sha = self.params.get("imageSha256")
        self.image_fd = None
        if self.op == "run" and self.image_sha is not None:
            if self.frame is None or self.frame.digest != self.image_sha or len(self.frame.data) != FRAME_SIZE:
                raise FrameError
            if self.mode == "native":
                self.image_fd = self.frame.descriptor(self.stack)
        self.frame = None
        self.deadline = time.monotonic() + (30 if self.mode == "simulation" else 300)
        runtime = runtime_identity(self.mode)
        tool = None if request["operation"] == "verify" else engine_tool(self.mode)[0]
        self.workspace = EngineWorkspace(self.stack, request, tool)
        self.pinned = CheckedInputs(self.stack, self.workspace, self.checkpoint)
        self.folder = self.workspace.deploy
        self.object_dir = None
        model = self.workspace.profile[1]
        if not isinstance(model, dict) or model.get("format") != "onnx":
            raise ValueError
        require_shape(model.get("inputShape"))
        self.engine = {"sha256": self.params["engineSha256"], "size": self.params["engineSize"]}
        self.app = next(item for item in request["files"] if item["role"] == "application")
        if request["operation"] == "verify":
            if request["files"][1] != {**self.engine, "role": "engine"}:
                raise ValueError
        elif self.workspace.cached != self.engine or self.workspace.receipt["request"] != request:
            raise ValueError
        elif request["operation"] == "reuse" and self.workspace.source.cached != self.engine:
            raise ValueError
        if self.mode == "native":
            with private_file(self.workspace.objects, self.app["sha256"], MAX_ARTIFACT) as stream:
                if stream is None:
                    raise ValueError
                require_native_app(stream)
        binding = {k: self.params[k] for k in ("engine", "engineSha256", "engineSize", "fingerprint")}
        self.identity = {"version": 1, "request": binding, "runtime": runtime}
        self.records = {}
        check = self.read(COMPATIBILITY)
        self.checked = bool(check and check == {**self.identity, "checkId": check["checkId"]})
        if self.op == "check":
            # Re-run every explicit native check: shared libraries may have changed.
            # Keep an unchanged activation valid only after a successful recheck.
            if self.mode == "native" or not self.checked:
                check_id = check["checkId"] if self.checked else secrets.token_hex(16)
                self.checked = False
                self.write(COMPATIBILITY, {**self.identity, "checkId": check_id, "pending": True})
            return
        if not self.checked:
            raise ValueError
        active = self.read(ACTIVE)
        self.active = bool(active and active == {**check, "activationId": active["activationId"]})
        if self.op == "deploy":
            return
        if not self.active:
            raise ValueError
        self.prepare_result(active)

    def prepare_result(self, active):
        latest = self.read(LATEST)
        binding = {**active, "imageSha256": self.image_sha} if self.image_sha is not None else active
        if self.op == "run":
            # Invalidate the prior success even if the new job is canceled before its first poll.
            self.write(LATEST, {**binding, "runId": secrets.token_hex(16)})
        elif (not latest or "summary" not in latest
              or latest != {**binding, "runId": self.params["runId"], "summary": latest["summary"]}
              or hashlib.sha256(canonical(latest)).hexdigest() != self.params["resultSha256"]):
            raise ValueError

    def read(self, name):
        record = deployment_record(self.folder, name, self.params["engine"])
        self.records[name] = record
        return record

    def recheck(self):
        self.pinned.recheck()
        if self.object_dir is not None:
            with ExitStack() as stack:
                objects = directory(stack, self.folder, "objects", False)
                if objects is None or not os.path.sameopenfile(self.object_dir, objects):
                    raise ValueError
        for name, previous in self.records.items():
            if deployment_record(self.folder, name, self.params["engine"]) != previous:
                raise ValueError

    def write(self, name, value):
        self.recheck()
        atomic_write(self.folder, name, canonical(value))
        self.records[name] = value

    def copy(self, source, item, output):
        source.seek(0)
        while part := source.read(MAX_CHUNK):
            self.checkpoint()
            if output.tell() + len(part) > item["size"] or output.write(part) != len(part):
                raise ValueError
        output.flush()
        os.fsync(output.fileno())
        output.seek(0)
        if not verified(output, item, self.checkpoint):
            raise ValueError

    def executable(self, app):
        # No permanent executable and no writable descriptor left at exec time.
        with staged_file(self.folder) as copy:
            if isinstance(copy, PrivateStage):
                copy.unname()
            self.copy(app, self.app, copy)
            require_native_app(copy)
            os.fchmod(copy.fileno(), 0o500)
            executable = os.open(f"/proc/self/fd/{copy.fileno()}", os.O_RDONLY)
            self.stack.callback(os.close, executable)
        return executable

    def application(self, app, engine):
        self.recheck()
        limit = 32768 if self.image_sha is not None else 8192
        if self.mode == "simulation":
            program = SIMULATED_IMAGE_APPLICATION if self.image_sha is not None else SIMULATED_APPLICATION
            args = ["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", program, self.op]
            value = self.invoke(args, (), report_limit=limit)
        else:
            executable = self.executable(app)
            action = "--check-engine" if self.op == "check" else "--infer"
            args = [f"/proc/self/fd/{executable}", action, "--engine", f"/proc/self/fd/{engine.fileno()}"]
            fds = (executable, engine.fileno())
            if self.image_fd is not None:
                args.extend(("--image", f"/proc/self/fd/{self.image_fd}"))
                fds += (self.image_fd,)
            self.recheck()
            value = self.invoke(args, fds, report_limit=limit)
        return application_report(self.op, value, self.image_sha)

    def inputs(self):
        request = self.params["engine"]
        files = {item["role"]: self.pinned.open(self.workspace.objects, item["sha256"], item)
                 for item in request["files"]}
        if request["operation"] == "reuse":
            source = self.workspace.source
            self.pinned.open(source.build, source.cached["sha256"] + ".engine", source.cached)
        if request["operation"] != "verify":
            files["engine"] = self.pinned.open(self.workspace.build, self.engine["sha256"] + ".engine", self.engine)
        return files["application"], files["engine"]

    def deployed(self, app, engine):
        publish = self.op == "deploy" and not self.active
        objects = directory(self.stack, self.folder, "objects", publish)
        if objects is None:
            raise ValueError
        self.object_dir = objects
        pair = []
        for source, item in ((app, self.app), (engine, self.engine)):
            name = item["sha256"]
            if publish:
                with private_file(objects, name, MAX_ARTIFACT) as existing:
                    if existing is None:
                        with staged_file(objects) as output:
                            self.copy(source, item, output)
                            self.checkpoint()
                            link_staged(objects, output, name)
            pair.append(self.pinned.open(objects, name, item))
        if publish:
            os.fsync(objects)
            self.write(ACTIVE, {**self.records[COMPATIBILITY], "activationId": secrets.token_hex(16)})
        return pair

    def execute(self):
        app, engine = self.inputs()
        result = {"operation": self.op, "mode": self.mode, "fingerprint": self.params["fingerprint"],
                  "engineSha256": self.engine["sha256"], "applicationSha256": self.app["sha256"],
                  "compatible": True, "cached": False}
        if self.op == "check":
            result["cached"] = self.checked
            if not self.checked:
                self.application(app, engine)
                self.write(COMPATIBILITY, {**self.identity, "checkId": self.records[COMPATIBILITY]["checkId"]})
        else:
            app, engine = self.deployed(app, engine)
            if self.op == "deploy":
                result["cached"] = self.active
            else:
                latest = self.records[LATEST]
                if self.op == "run":
                    latest = {**latest, "summary": self.application(app, engine)}
                    self.write(LATEST, latest)
                result.update(runId=latest["runId"], resultSha256=hashlib.sha256(canonical(latest)).hexdigest(),
                              summary=latest["summary"], cached=self.op == "verify")
        if result["cached"]:
            self.recheck()
        return result


GPU_LOAD = ("/sys/devices/platform/bus@0/17000000.gpu/load", "/sys/devices/platform/17000000.gpu/load",
            "/sys/devices/platform/gpu.0/load", "/sys/devices/gpu.0/load",
            "/sys/devices/platform/host1x/gpu.0/load", "/sys/class/devfreq/17000000.gpu/device/load")
THERMAL = Path("/sys/class/thermal")


def telemetry():
    """Observe this host in either mode. Missing sensors are never simulated."""
    sample = dict(gpuPercent=None, memoryUsedMiB=None, memoryTotalMiB=None, temperatureC=None, sensor=None)
    for path in GPU_LOAD:
        raw = optional(path)
        if re.fullmatch(r"[0-9]{1,4}", raw) and int(raw) <= 1000:
            sample["gpuPercent"] = int(raw) / 10  # Tegra load is expressed in per mille.
            break
    memory = dict(re.findall(r"^(MemTotal|MemAvailable):\s*([0-9]{1,13}) kB$", optional("/proc/meminfo"), re.M))
    if "MemTotal" in memory and "MemAvailable" in memory:
        total, available = int(memory["MemTotal"]), int(memory["MemAvailable"])
        if 0 <= available <= total and 1 <= total // 1024 < 2**31:
            sample.update(memoryUsedMiB=(total - available) // 1024, memoryTotalMiB=total // 1024)
    priority = ("gpu", "tj", "cpu", "x86_pkg", "soc")
    best = len(priority) + 1
    with suppress(OSError):
        for zone in sorted(THERMAL.glob("thermal_zone[0-9]*")):
            sensor = optional(str(zone / "type")).strip()
            raw = optional(str(zone / "temp"))
            if (not re.fullmatch(r"[A-Za-z0-9_. -]{1,64}", sensor) or not re.fullmatch(r"-?[0-9]{1,6}", raw)
                    or not -100000 <= int(raw) <= 250000):
                continue
            rank = next((i for i, name in enumerate(priority) if sensor.lower().startswith(name)), len(priority))
            if rank < best:
                sample.update(temperatureC=int(raw) / 1000, sensor=sensor)
                best = rank
            if best == 0:
                break
    return sample


CPU_ROOT = Path("/sys/devices/system/cpu")
HWMON = Path("/sys/class/hwmon")
GPU_CLOCK = ("/sys/class/devfreq/17000000.gpu/cur_freq",
             "/sys/devices/platform/bus@0/17000000.gpu/devfreq/17000000.gpu/cur_freq",
             "/sys/devices/platform/17000000.gpu/devfreq/17000000.gpu/cur_freq",
             "/sys/class/devfreq/gpu.0/cur_freq")


def cpu_ticks():
    # user, nice, system, idle, iowait, irq, softirq, steal. Guest times are
    # already included in user and nice. Only read the aggregate line.
    try:
        with open("/proc/stat", "rb") as stream:
            fields = stream.readline(512).split()
    except OSError:
        return None
    if (len(fields) >= 9 and fields[0] == b"cpu"
            and all(value.isdigit() and len(value) <= 20 for value in fields[1:9])):
        return tuple(map(int, fields[1:9]))
    return None


def cpu_usage(previous, current):
    if previous is None or current is None:
        return None
    delta = [new - old for new, old in zip(current, previous)]
    total = sum(delta)
    if min(delta) < 0 or not total:
        return None
    return round(100 * (total - delta[3] - delta[4]) / total, 2)


def sensor_value(path, maximum):
    raw = optional(str(path))
    if re.fullmatch(r"[0-9]{1,12}", raw) and int(raw) <= maximum:
        return int(raw)
    return None


def cpu_clock():
    frequencies = []
    with suppress(OSError):
        for cpu in CPU_ROOT.glob("cpu[0-9]*"):
            if optional(str(cpu / "online")) not in ("", "1"):
                continue
            for field in ("scaling_cur_freq", "cpuinfo_cur_freq"):
                khz = sensor_value(cpu / "cpufreq" / field, 20_000_000)
                if khz:
                    frequencies.append(khz)
                    break
    return round(sum(frequencies) / len(frequencies) / 1000, 3) if frequencies else None


def module_power():
    # On Orin Nano and NX only VDD_IN covers the whole module. Never add the
    # component rails or assume a particular hwmon number or channel order.
    with suppress(OSError):
        for device in HWMON.glob("hwmon[0-9]*"):
            if optional(str(device / "name")) != "ina3221":
                continue
            for channel in range(1, 4):
                if optional(str(device / f"power{channel}_label")) == "VDD_IN":
                    microwatts = sensor_value(device / f"power{channel}_input", 1_000_000_000)
                    if microwatts is not None:
                        return microwatts / 1_000_000
                if optional(str(device / f"in{channel}_label")) == "VDD_IN":
                    mv = sensor_value(device / f"in{channel}_input", 100_000)
                    ma = sensor_value(device / f"curr{channel}_input", 100_000)
                    if mv and ma is not None and mv * ma <= 1_000_000_000:
                        return mv * ma / 1_000_000
    return None


def workstation_gpu(sample):
    """Read one discrete GPU. Board power is distinct from Jetson module power."""
    try:
        raw = query(["/usr/bin/nvidia-smi", "-i", "0",
                     "--query-gpu=utilization.gpu,clocks.current.graphics,temperature.gpu,power.draw",
                     "--format=csv,noheader,nounits"], limit=512, timeout=0.75)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return
    rows = raw.splitlines()
    if len(rows) != 1 or len(fields := rows[0].split(",")) != 4:
        return
    for field, name, low, high in zip(fields, ("gpuPercent", "gpuMHz", "temperatureC", "powerW"),
                                     (0, 0, -100, 0), (100, 20_000, 250, 1000)):
        value = field.strip()
        if (sample[name] is None and re.fullmatch(r"-?[0-9]{1,6}(?:\.[0-9]{1,9})?", value)
                and low <= float(value) <= high):
            sample[name] = float(value)
            if name == "temperatureC":
                sample["sensor"] = "NVIDIA GPU 0"
            elif name == "powerW":
                sample["powerSource"] = "NVIDIA GPU 0"
            else:
                sample["gpuSource"] = "NVIDIA GPU 0"


def device_sample(previous):
    current = cpu_ticks()
    sample = telemetry()
    sample.update(cpuPercent=cpu_usage(previous, current), cpuMHz=cpu_clock(), gpuMHz=None,
                  powerW=module_power(), powerSource=None, gpuSource=None)
    if sample["powerW"] is not None:
        sample["powerSource"] = "VDD_IN"
    for path in GPU_CLOCK:
        hz = sensor_value(path, 20_000_000_000)
        if hz is not None:
            sample["gpuMHz"] = hz / 1_000_000
            break
    if sample["gpuPercent"] is not None or sample["gpuMHz"] is not None:
        sample["gpuSource"] = "Tegra"
    elif os.uname().machine in ("x86_64", "i686"):
        workstation_gpu(sample)
    return sample, current


class VideoProcess:
    """One persistent trusted app. Multiplex all three pipes to avoid blocking cancellation."""

    def __init__(self, job, app, engine):
        executable = job.executable(app)
        job.recheck()
        self.job = job
        self.selector = job.stack.enter_context(selectors.DefaultSelector())
        self.child = subprocess.Popen(
            [f"/proc/self/fd/{executable}", "--video", "--engine", f"/proc/self/fd/{engine.fileno()}"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0, cwd="/",
            env={"LC_ALL": "C"}, start_new_session=True, pass_fds=(executable, engine.fileno()))
        job.stack.callback(self.close)
        os.set_blocking(self.child.stdin.fileno(), False)
        self.selector.register(self.child.stdout, selectors.EVENT_READ)
        self.selector.register(self.child.stderr, selectors.EVENT_READ)
        self.report = None
        self.pending = None

    def close(self):
        if self.child.poll() is None:
            with suppress(ProcessLookupError):
                os.killpg(self.child.pid, signal.SIGKILL)
        self.child.wait()
        for pipe in (self.child.stdin, self.child.stdout, self.child.stderr):
            pipe.close()

    def pump(self, wait=0.0, *, finishing=False):
        self.job.checkpoint()
        for key, _ in self.selector.select(timeout=wait):
            if key.fileobj is self.child.stdin:
                try:
                    count = os.write(key.fd, self.pending)
                except BlockingIOError:
                    continue
                self.pending = self.pending[count:]
                if not self.pending:
                    self.selector.unregister(key.fd)
                continue
            data = os.read(key.fd, 8192)
            if not data:
                self.selector.unregister(key.fd)
                if key.fileobj is self.child.stdout and not finishing:
                    raise ValueError
            elif key.fileobj is self.child.stderr:
                if self.job.sequence <= 510:
                    for line in data.decode("utf-8", errors="replace").splitlines():
                        self.job.log("stderr", line)
            else:
                if self.report is None or self.pending:
                    raise ValueError
                self.report.extend(data)
                if len(self.report) > 32769 or b"\n" in self.report[:-1]:
                    raise ValueError
        code = self.child.poll()
        if code:
            raise subprocess.CalledProcessError(code, "video")
        if code is not None and not finishing:
            raise ValueError

    def infer(self, index, pixels):
        self.report = bytearray()
        self.pending = memoryview(pixels)
        self.selector.register(self.child.stdin, selectors.EVENT_WRITE)
        while not self.report.endswith(b"\n"):
            self.pump(0.05)
        value = decode(self.report.decode("utf-8"))
        self.report = self.pending = None
        if (not isinstance(value, dict) or value.keys() != {"version", "operation", "index", "latencyMs", "boxes"}
                or type(value["version"]) is not int or value["version"] != 3 or value["operation"] != "video"
                or type(value["index"]) is not int or value["index"] != index
                or type(value["latencyMs"]) not in (int, float) or not 0 < value["latencyMs"] <= 300000):
            raise ValueError
        require_boxes(value["boxes"])
        return value["latencyMs"], value["boxes"]

    def finish(self):
        self.child.stdin.close()
        while self.selector.get_map() or self.child.poll() is None:
            self.pump(0.05, finishing=True)
        if self.child.returncode:
            raise subprocess.CalledProcessError(self.child.returncode, "video")


LIVE_BYTES = 640 * 360 * 3
LIVE_BORDER = bytes([114]) * (640 * 140 * 3)
LIVE_STALL = 8
LIVE_RETRIES = (0.25, 0.5, 1.0)
FFMPEG = "/usr/bin/ffmpeg"
GSTREAMER = "/usr/bin/gst-launch-1.0"


class CaptureFailure(Exception):
    """Only fixed diagnostics belong here. Decoder output may contain private URLs."""


def valid_rtsp(url):
    if not isinstance(url, str) or len(url) > 1024:
        return False
    match = re.fullmatch(r"rtsp://([A-Za-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?(/[A-Za-z0-9_./~-]*)?", url)
    if not match or (match[2] and int(match[2]) > 65535):
        return False
    labels = match[1].split(".")
    if re.fullmatch(r"[0-9.]+", match[1]):
        return len(labels) == 4 and all(re.fullmatch(r"0|[1-9][0-9]{0,2}", v) and int(v) < 256 for v in labels)
    return all(1 <= len(label) <= 63 and label[0] != "-" and label[-1] != "-" for label in labels)


def require_capture(source):
    if (not isinstance(source, dict) or source.get("kind") not in ("usb", "csi", "rtsp", "sample")
            or type(source.get("fps")) is not int or not 1 <= source["fps"] <= 30):
        raise CaptureFailure("Choose a supported live source and a frame rate from 1 to 30.")
    kind = source["kind"]
    fields = {"kind", "fps"}
    if kind == "rtsp":
        fields.add("url")
        if not valid_rtsp(source.get("url")):
            raise CaptureFailure("Use rtsp://host[:port]/path without credentials, query parameters or fragments.")
    elif kind != "sample":
        fields.add("device")
        if type(source.get("device")) is not int or not 0 <= source["device"] <= 63:
            raise CaptureFailure("Camera device must be an integer from 0 to 63.")
    if source.keys() != fields:
        raise CaptureFailure("Unexpected live capture settings.")
    binary = GSTREAMER if kind == "csi" else FFMPEG
    try:
        info = os.stat(binary, follow_symlinks=False)
        if (not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022 or not os.access(binary, os.X_OK)
                or (info.st_uid != 0 and os.access(binary, os.W_OK))):
            raise OSError
    except OSError:
        raise CaptureFailure(f"Install a trusted system executable at {binary} on the target.") from None


def capture_command(source, fd):
    kind = source["kind"]
    if kind == "csi":
        return [GSTREAMER, "-q", "nvarguscamerasrc", f"sensor-id={source['device']}", "!",
                "video/x-raw(memory:NVMM)", "!", "nvvidconv", "!", "video/x-raw,width=640,height=360,format=BGRx",
                "!", "videoconvert", "!", "video/x-raw,format=RGB", "!", "fdsink", f"fd={fd}", "sync=false"]
    args = [FFMPEG, "-nostdin", "-loglevel", "error", "-filter_threads", "1", "-threads", "1"]
    if kind == "sample":
        args += ["-re", "-f", "lavfi", "-i", f"testsrc2=size=640x360:rate={source['fps']}"]
    elif kind == "usb":
        args += ["-f", "v4l2", "-i", f"/dev/video{source['device']}"]
    else:
        args += ["-f", "rtsp", "-rtsp_transport", "tcp", "-allowed_media_types", "video",
                 "-analyzeduration", "500000", "-probesize", "1048576", "-i", source["url"]]
    scale = "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2:color=0x727272"
    return args + ["-map", "0:v:0", "-an", "-sn", "-dn", "-vf", scale, "-vsync", "0",
                   "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", f"pipe:{fd}"]


@contextmanager
def capture_pipe(source):
    # A dedicated pipe keeps GStreamer and driver diagnostics out of the RGB stream.
    reader, writer = os.pipe()
    try:
        with subprocess.Popen(capture_command(source, writer), stdin=subprocess.DEVNULL,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, pass_fds=(writer,),
                              cwd="/", env={"LC_ALL": "C"}, start_new_session=True) as child:
            os.close(writer)
            writer = None
            try:
                yield reader
            finally:
                if child.poll() is None:
                    with suppress(ProcessLookupError):
                        os.killpg(child.pid, signal.SIGTERM)
                    try:
                        child.wait(timeout=0.4)
                    except subprocess.TimeoutExpired:
                        with suppress(ProcessLookupError):
                            os.killpg(child.pid, signal.SIGKILL)
    finally:
        os.close(reader)
        if writer is not None:
            os.close(writer)


class LiveCapture:
    """Continuously drain the camera into one replaceable slot, independent of inference."""

    def __init__(self, job, source):
        self.job, self.source = job, source
        self.halt = threading.Event()
        self.latest = self.failure = None
        self.dropped = self.reconnects = 0
        self.earliest = 0.0
        self.reader = threading.Thread(target=self.run, name="jetanvil-capture")
        self.reader.start()
        job.stack.callback(self.close)

    def close(self):
        self.halt.set()
        self.reader.join()

    def drain(self, fd):
        with selectors.DefaultSelector() as selector:
            selector.register(fd, selectors.EVENT_READ)
            first = True
            data = bytearray()
            deadline = time.monotonic() + LIVE_STALL
            while not self.halt.is_set():
                if time.monotonic() >= deadline:
                    raise TimeoutError
                if not selector.select(timeout=0.05):
                    continue
                part = os.read(fd, min(65536, LIVE_BYTES - len(data)))
                if not part:
                    raise EOFError
                data.extend(part)
                if len(data) == LIVE_BYTES:
                    now = time.monotonic()
                    with self.job.condition:
                        if first:
                            self.job.log("system", "Live capture resumed." if self.reconnects else "Live capture ready.")
                            first = False
                        if self.latest is not None:
                            self.dropped += 1
                        self.latest = (now, data)
                        self.job.condition.notify_all()
                    deadline = now + LIVE_STALL
                    data = bytearray()

    def run(self):
        try:
            while not self.halt.is_set():
                try:
                    with capture_pipe(self.source) as fd:
                        self.drain(fd)
                    return
                except (OSError, EOFError):
                    if self.halt.is_set():
                        return
                    with self.job.condition:
                        if self.latest is not None:
                            self.dropped += 1
                            self.latest = None
                        if self.reconnects >= len(LIVE_RETRIES):
                            break
                        delay = LIVE_RETRIES[self.reconnects]
                        self.reconnects += 1
                        self.job.log("system", f"Live capture reconnecting ({self.reconnects}/{len(LIVE_RETRIES)}) "
                                               "after signal loss.")
                    if self.halt.wait(delay):
                        return
        finally:
            if not self.halt.is_set():
                advice = {"sample": "Check FFmpeg and its testsrc2 filter.",
                          "usb": "Check the USB device number, permissions and V4L2 support.",
                          "csi": "Check the CSI sensor ID and NVIDIA Argus service.",
                          "rtsp": "Check the RTSP stream, network connectivity and TCP support."}
                self.failure = "Live capture stopped. " + advice[self.source["kind"]]

    def take(self):
        # Called under the job condition, only after the host requests another frame.
        now = time.monotonic()
        if self.latest is None or now < self.earliest:
            return None
        (captured, data), self.latest = self.latest, None
        self.earliest = now + 1 / self.source["fps"]
        pixels = LIVE_BORDER + data + LIVE_BORDER
        frame = Frame(hashlib.sha256(pixels).hexdigest())
        frame.data, frame.captured = pixels, captured
        return frame


class VideoJob(DeploymentJob):
    """Only a delivered ready/frame event grants permission to send the next frame."""
    category = "video"

    def preflight(self):
        self.end = time.monotonic() + 1800
        self.count = 0
        self.event = self.buffer = None
        self.capture = None
        self.requested = False
        self.accepting = self.finishing = False
        self.last_activity = time.monotonic()
        super().preflight()
        self.deadline = min(self.end, time.monotonic() + 300)

    def checkpoint(self):
        super().checkpoint()
        if self.capture and self.capture.failure:
            raise CaptureFailure(self.capture.failure)

    def prepare_result(self, active):
        previous = self.read(VIDEO)
        identity = {**active, "videoSha256": self.params["videoSha256"]}
        if self.op == "run":
            self.write(VIDEO, {**identity, "runId": secrets.token_hex(16)})
        elif (not previous or "summary" not in previous
              or previous != {**identity, "runId": self.params["runId"], "summary": previous["summary"],
                              "transcriptSha256": previous["transcriptSha256"]}
              or hashlib.sha256(canonical(previous)).hexdigest() != self.params["resultSha256"]):
            raise ValueError

    def poll(self):
        with self.condition:
            self.last_activity = time.monotonic()
            if not self.logs and self.status == "running" and self.event is None:
                self.condition.wait(timeout=0.1)
            response = self.response()
            if self.status == "running" and self.event is not None:
                response.update(self.event)
                self.event = None
                self.accepting = True
            return response

    def receive(self, method, params):
        with self.condition:
            if not self.accepting or self.status != "running":
                raise ValueError
            self.last_activity = time.monotonic()
            if method == VIDEO_FINISH:
                if params.keys() != {"jobId"} or self.buffer is not None or self.count == 0:
                    raise ValueError
                self.accepting = False
                self.finishing = True
                self.condition.notify()
                return {"finishing": True}
            if self.count >= MAX_VIDEO_FRAMES:
                raise OverflowError
            if method == VIDEO_NEXT:
                if not self.capture or params.keys() != {"jobId"}:
                    raise ValueError
                self.accepting = False
                self.requested = True
                self.condition.notify_all()
                return {"requested": True}
            if self.capture:
                raise ValueError
            if (params.keys() != {"jobId", "index", "imageSha256", "offset", "data"}
                    or type(params["index"]) is not int or params["index"] != self.count + 1
                    or type(params["offset"]) is not int or not 0 <= params["offset"] < FRAME_SIZE
                    or not isinstance(params["imageSha256"], str) or not SHA256.fullmatch(params["imageSha256"])):
                raise ValueError
            if self.buffer is None:
                self.buffer = Frame(params["imageSha256"])
            progress = self.buffer.append(params["imageSha256"], params["offset"], decoded_chunk(params["data"]))
            if progress["offset"] == FRAME_SIZE:
                self.accepting = False
                self.condition.notify()
            return {"jobId": self.job_id, "index": params["index"], **progress}

    def next_frame(self, process, event):
        self.deadline = self.end
        while True:
            self.checkpoint()
            if process:
                process.pump()
            with self.condition:
                if event and (self.count or not self.capture or self.capture.latest is not None):
                    self.event, event = event, None
                    self.last_activity = time.monotonic()
                    self.condition.notify_all()
                if time.monotonic() - self.last_activity > 60:
                    raise TimeoutError
                if self.requested:
                    self.buffer = self.capture.take()
                    self.requested = self.buffer is None
                if self.finishing or (self.buffer is not None and len(self.buffer.data) == FRAME_SIZE):
                    self.deadline = min(self.end, time.monotonic() + 300)
                    frame, self.buffer = self.buffer, None
                    return frame
                # A fresh camera frame may be waiting just before the FPS limit.
                # Wake at the next delivery time even if the source is slower.
                wait = 0.05
                if self.requested and self.capture.latest is not None:
                    wait = min(wait, max(0, self.capture.earliest - time.monotonic()))
                self.condition.wait(timeout=wait)

    def stream(self, app, engine):
        process = None
        if self.mode == "native":
            process = VideoProcess(self, app, engine)
        else:
            self.log("system", "Simulation only. Moving cup and spoon boxes are synthetic. Sensors report this host.")
        if "capture" in self.params:
            self.capture = LiveCapture(self, self.params["capture"])
        event = {"status": "ready"}
        detections, duration = 0, 0.0
        transcript = hashlib.sha256()
        while frame := self.next_frame(process, event):
            self.recheck()
            self.count += 1
            if process is not None:
                latency, boxes = process.infer(self.count, frame.data)
            else:
                dx = 4 * ((self.count - 1) % 17)
                latency = 1.5
                boxes = [dict(classId=41, score=0.94, x1=202 - dx, y1=106, x2=480 - dx, y2=446),
                         dict(classId=44, score=0.78, x1=382 - dx, y1=164, x2=498 - dx, y2=468)]
            observation = {"index": self.count, "imageSha256": frame.digest, "latencyMs": latency,
                           "boxes": boxes, "telemetry": telemetry()}
            if self.capture:
                observation["live"] = dict(dropped=self.capture.dropped, reconnects=self.capture.reconnects,
                                           ageMs=int((time.monotonic() - frame.captured) * 1000))
            transcript.update(canonical(observation) + b"\n")
            if self.capture:
                rgb = memoryview(frame.data)[len(LIVE_BORDER):-len(LIVE_BORDER)]
                observation["live"]["rgb"] = base64.b64encode(rgb).decode("ascii")
                del rgb
            duration += latency
            detections += len(boxes)
            event = {"status": "frame", "frame": observation}
            del frame
        if self.capture:
            self.capture.close()
        if process:
            process.finish()
        summary = dict(frames=self.count, detections=detections, meanLatencyMs=duration / self.count)
        self.write(VIDEO, {**self.records[VIDEO], "summary": summary, "transcriptSha256": transcript.hexdigest()})

    def execute(self):
        app, engine = self.deployed(*self.inputs())
        self.recheck()
        if self.op == "run":
            self.stream(app, engine)
        record = self.records[VIDEO]
        return {"operation": self.op, "mode": self.mode, "fingerprint": self.params["fingerprint"],
                "engineSha256": self.engine["sha256"], "applicationSha256": self.app["sha256"],
                "videoSha256": record["videoSha256"], "runId": record["runId"],
                "resultSha256": hashlib.sha256(canonical(record)).hexdigest(), **record["summary"]}


# APT operates on the SSH device as a whole. Neither project files nor the RPC
# can supply a repository, path, package file, command line or privilege adapter.
APT_GET = ("/usr/bin/apt-get",)
APT_CACHE = ("/usr/bin/apt-cache",)
APT_DPKG_QUERY = ("/usr/bin/dpkg-query",)
# With sudo's default env_reset, a plain environment assignment can disappear.
APT_PRIVILEGE = () if os.geteuid() == 0 else ("/usr/bin/sudo", "-n", "--preserve-env=DEBIAN_FRONTEND", "--")
# Match Core's literal compiler package. Queries qualify the architecture and installs pin the version.
APT_NAME = re.compile(r"g\+\+|[a-z0-9][a-z0-9+.-]{0,126}[a-z0-9.]")
APT_CONSTRAINT = re.compile(r"(>=|<=|<<|>>|=)(.+)")
APT_OPERATOR = {">=": "ge", "<=": "le", "<<": "lt", ">>": "gt", "=": "eq"}
APT_FORMAT = r"${db:Status-Abbrev}\t${Package}\t${Architecture}\t${Version}\n"
APT_READ = ("-o", "Dir::Cache::pkgcache=", "-o", "Dir::Cache::srcpkgcache=")


class AptError(Exception):
    messages = {
        -32050: "APT or dpkg information unavailable. Check the package database on the device.",
        -32051: "The APT plan changed or is blocked. Review the current plan before installing.",
        -32052: "Installing APT packages requires root or non-interactive sudo on the device.",
        -32053: "APT installation or verification failed. Check the device before retrying.",
        -32054: "The package manager is busy. Wait for it to finish and review the plan again.",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


def apt_version(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        return False
    epoch, colon, rest = value.partition(":")
    if colon:
        if not re.fullmatch(r"[0-9]+", epoch) or int(epoch) > 2147483647:
            return False
    else:
        rest = value
    upstream, dash, revision = rest.rpartition("-")
    if dash and not re.fullmatch(r"[A-Za-z0-9.+~]+", revision):
        return False
    return bool(re.fullmatch(r"[0-9][A-Za-z0-9.+:~-]*", upstream if dash else rest))


def apt_params(method, params):
    keys = {"requirements", "digest"} if method == APT_INSTALL else {"requirements"}
    if (not isinstance(params, dict) or params.keys() != keys
            or not isinstance(params["requirements"], list) or not 1 <= len(params["requirements"]) <= 128
            or ("digest" in params and (not isinstance(params["digest"], str)
                                        or not SHA256.fullmatch(params["digest"])))):
        raise ValueError
    seen = set()
    for item in params["requirements"]:
        if (not isinstance(item, dict) or item.keys() != {"name", "constraints", "allowChanges"}
                or not isinstance(item["name"], str) or not APT_NAME.fullmatch(item["name"])
                or item["name"] in seen or type(item["allowChanges"]) is not bool
                or not isinstance(item["constraints"], list) or len(item["constraints"]) > 32):
            raise ValueError
        seen.add(item["name"])
        terms = set()
        for term in item["constraints"]:
            match = isinstance(term, str) and APT_CONSTRAINT.fullmatch(term)
            if not match or not apt_version(match[2]) or term in terms:
                raise ValueError
            terms.add(term)


def apt_run(argv, *, install=False):
    # Never echo repository URLs, package-manager logs, passwords or maintainer
    # script output over RPC. Keep the SSH process environment out of APT.
    if not install and argv[:2] != ["/usr/bin/dpkg", "--compare-versions"]:
        return query(argv, timeout=30)
    env = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "DEBIAN_FRONTEND": "noninteractive"}
    args = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, cwd="/", env=env)
    if not install:
        result = subprocess.run(argv, stderr=subprocess.DEVNULL, timeout=3, **args)
        if result.returncode not in (0, 1):
            raise AptError(-32050)
        return result.returncode == 0
    # Do not kill dpkg halfway through a transaction on an SSH disconnect.
    # APT takes its own system lock. Never retry a failed or interrupted write.
    with tempfile.TemporaryFile() as log:
        try:
            result = subprocess.run([*APT_PRIVILEGE, *argv], stderr=log, start_new_session=True, **args)
        except (FileNotFoundError, PermissionError) as error:
            raise AptError(-32052 if APT_PRIVILEGE else -32053) from error
        if result.returncode:
            log.seek(0)
            text = log.read(8192).lower()
            if any(msg in text for msg in (b"could not get lock", b"unable to acquire the dpkg frontend lock",
                                           b"unable to lock directory", b"is another process using it")):
                raise AptError(-32054)
            if (APT_PRIVILEGE and result.returncode == 1) or b"permission denied" in text:
                raise AptError(-32052)
            raise AptError(-32053)


def apt_inventory(architecture):
    raw = apt_run([*APT_DPKG_QUERY, "-W", "-f", APT_FORMAT])
    installed, held = {}, set()
    for line in raw.splitlines():
        state, name, arch, version = line.split("\t")
        # Ignore removed packages, but never configure pending packages as a
        # side effect. A hold can exist even when a package is not installed.
        if state not in ("ii ", "hi ", "rc ", "un ", "pn ", "hn ", "hc ") or not NAME.fullmatch(name):
            raise AptError(-32050)
        if state.startswith("h"):
            held.add(name)
        if state[1] == "i":
            if not ARCH.fullmatch(arch) or not version or (name, arch) in installed:
                raise AptError(-32050)
            installed[name, arch] = version
    native = {name: v for (name, arch), v in installed.items() if arch in (architecture, "all")}
    if len(native) != sum(arch in (architecture, "all") for name, arch in installed):
        raise AptError(-32050)
    return installed, native, held, hashlib.sha256(raw.encode()).hexdigest()


def apt_candidates(requirements, architecture):
    names = {req["name"] for req in requirements}
    raw = apt_run([*APT_CACHE, *APT_READ, "policy", *(name + ":" + architecture for name in sorted(names))])
    candidates = {}
    name = None
    for line in raw.splitlines():
        if line and not line.startswith(" "):
            if name:
                raise AptError(-32050)
            name = line.removesuffix(":").removesuffix(":" + architecture)
            if name not in names or not line.endswith(":") or name in candidates:
                raise AptError(-32050)
        elif line.startswith("  Candidate: "):
            value = line.split(": ", 1)[1]
            if not name or (value != "(none)" and not apt_version(value)):
                raise AptError(-32050)
            candidates[name] = None if value == "(none)" else value
            name = None
    if name:
        raise AptError(-32050)
    return candidates


def apt_command(pins, *, simulate):
    # Pin every new package, including transitive dependencies. Trivial-only
    # refuses additional operations that would require an interactive prompt.
    return [*APT_GET, *(["--simulate", *APT_READ] if simulate else []),
            "--trivial-only", "--no-upgrade", "--no-remove", "--no-install-recommends",
            "-o", "APT::Get::Assume-Yes=false", "-o", "APT::Get::AllowUnauthenticated=false",
            "-o", "APT::Get::Allow-Downgrades=false", "-o", "APT::Get::Allow-Change-Held-Packages=false",
            "-o", "APT::Get::AutomaticRemove=false",
            "-o", "DPkg::Lock::Timeout=0", "-o", "Dpkg::Use-Pty=0",
            "install", *(name + "=" + pins[name] for name in sorted(pins))]


def apt_simulate(pins, architecture, installed, held):
    # --no-upgrade protects named packages only. Reject implicit upgrades,
    # removals, held or foreign packages, pending configuration and partial output.
    summary = None
    changes, configured = {}, {}
    raw = apt_run(apt_command(pins, simulate=True))
    for line in raw.splitlines():
        if summary is None:
            found = re.fullmatch(r"0 upgraded, ([0-9]{1,3}) newly installed, 0 to remove and [0-9]+ not upgraded\.", line)
            if found:
                summary = int(found[1])
            elif (line.startswith(("Inst ", "Conf ", "Remv ", "Purg ", "E:", "The following held packages",
                                   "The following packages will be REMOVED", "The following packages will be DOWNGRADED"))
                  or re.match(r"^[0-9]+ upgraded,", line)):
                raise ValueError
            continue
        match = re.fullmatch(r"(Inst|Conf) (\S+) \((\S+) (.*?)\[([a-z0-9-]+)\]\)(?: \[[^\]]*\])*", line)
        if not match:
            raise ValueError
        action, name, version, origin, arch = match.groups()
        collection = changes if action == "Inst" else configured
        if (arch not in (architecture, "all") or not APT_NAME.fullmatch(name) or not apt_version(version)
                or name in installed or name in held or name in collection or len(collection) >= 512
                or (action == "Conf" and name not in changes)):
            raise ValueError
        collection[name] = (version, arch, origin)
    if (summary != len(changes) or changes != configured
            or any(name not in changes or changes[name][0] != version for name, version in pins.items())):
        raise ValueError
    return changes


def apt_plan(requirements):
    architecture = apt_run(["/usr/bin/dpkg", "--print-architecture"]).strip()
    if not ARCH.fullmatch(architecture) or len(architecture) > 32:
        raise AptError(-32050)
    installed, native, held, state = apt_inventory(architecture)
    candidates = apt_candidates(requirements, architecture)
    result = dict(architecture=architecture, packages=[], install=[], status="ready")
    missing = {}
    for req in requirements:
        name = req["name"]
        row = {"name": name}
        current, candidate = native.get(name), candidates.get(name)
        if current:
            if not apt_version(current):
                raise AptError(-32050)
            row["installed"] = current
        if candidate:
            row["candidate"] = candidate
        version = current or candidate
        valid = bool(version)
        for term in req["constraints"]:
            op, bound = APT_CONSTRAINT.fullmatch(term).groups()
            if valid and not apt_run(["/usr/bin/dpkg", "--compare-versions", version, APT_OPERATOR[op], bound]):
                valid = False
        if current and valid:
            row["status"] = "installed"
        elif name in held or not valid:
            row["status"] = "held" if name in held else "conflict" if version else "unavailable"
            result.update(status="blocked", reason="Review unavailable, held or incompatible APT packages. "
                          "Existing packages will not be changed.")
        else:
            row["status"] = "missing"
            missing[name] = candidate
        result["packages"].append(row)
    additions = {}
    if missing and result["status"] != "blocked":
        try:
            additions = apt_simulate(missing, architecture, native, held)
            selected = {name: info[0] for name, info in additions.items()}
            if selected != missing and apt_simulate(selected, architecture, native, held) != additions:
                raise ValueError
        except (OSError, ValueError, subprocess.SubprocessError):
            result.update(status="blocked", reason="APT could not verify a complete install of new native packages "
                          "without removals, version changes or changes to held packages.")
        else:
            result.update(status="missing", install=[dict(name=k, version=selected[k]) for k in sorted(selected)])
    # Bind the simulation's architecture and origin too, without exposing
    # repository labels or URLs on the wire.
    result["digest"] = hashlib.sha256(canonical([requirements, state, additions, result])).hexdigest()
    expected = installed | {(name, arch): version for name, (version, arch, _) in additions.items()}
    return result, expected, held, state


def apt_request(params):
    requirements = params["requirements"]
    plan, expected, held, inventory = apt_plan(requirements)
    if "digest" not in params:
        return plan
    pins = {item["name"]: item["version"] for item in plan["install"]}
    if (plan["status"] != "missing" or params["digest"] != plan["digest"]
            or any(not req["allowChanges"] and req["name"] in pins for req in requirements)):
        raise AptError(-32051)
    # Simulation does not hold the dpkg lock. Catch concurrent transactions
    # during resolution before crossing the privilege boundary.
    if apt_inventory(plan["architecture"])[3] != inventory:
        raise AptError(-32051)
    try:
        apt_run(apt_command(pins, simulate=False), install=True)
        result, after, holds, _ = apt_plan(requirements)
        if (result["status"] != "ready" or result["architecture"] != plan["architecture"]
                or held != holds or after != expected):
            raise AptError(-32053)
        return result
    except AptError as error:
        if error.code in (-32052, -32054):
            raise
        raise AptError(-32053) from error
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise AptError(-32053) from error


ENV_RECEIPT = ".jetanvil-environment.json"
ENV_STAMP = ".jetanvil-environment-stamp.json"
PY_NAME = r"[a-z0-9]+(?:-[a-z0-9]+)*"
PY_CONSTRAINT = r"(?:==|<=|>=|<|>)[0-9]+(?:\.[0-9]+)*"
PY_REQUIREMENT = re.compile(rf"({PY_NAME})(?:{PY_CONSTRAINT}(?:,{PY_CONSTRAINT})*)?")
PY_VERSION = ".".join(map(str, sys.version_info[:3]))
PY_LIB = f"python{sys.version_info.major}.{sys.version_info.minor}"
PY_PLATFORM = sysconfig.get_platform()
SYSTEM_PACKAGES = [f"/usr/local/lib/{PY_LIB}/dist-packages", "/usr/lib/python3/dist-packages"]


class PythonEnvironmentError(Exception):
    messages = {
        -32020: "Python venv or pip is unavailable on this device.",
        -32021: "Wheel resolution, installation or dependency verification failed.",
        -32022: "Python environment is missing, changed or inaccessible.",
        -32023: "Python environment is busy.",
        -32024: "Python lock requires a different Python version or platform.",
        -32071: "Insufficient free space for the Python environment.",
        -32072: "A Python module failed to import or timed out.",
    }

    def __init__(self, code, data=None):
        super().__init__(self.messages[code])
        self.code = code
        self.data = data


def validate_python_lock(lock, requirements, *, check_platform=True):
    if (not isinstance(lock, dict) or lock.keys() != {"pythonVersion", "platform", "packages"}
            or not isinstance(lock["pythonVersion"], str)
            or not re.fullmatch(r"3\.[0-9]{1,3}\.[0-9]{1,3}", lock["pythonVersion"])
            or not isinstance(lock["platform"], str)
            or not re.fullmatch(r"linux-[a-z0-9][a-z0-9._-]{0,63}", lock["platform"])
            or not isinstance(lock["packages"], list) or not 1 <= len(lock["packages"]) <= 512):
        raise ValueError
    previous = ""
    names = set()
    for item in lock["packages"]:
        if (not isinstance(item, dict) or item.keys() != {"name", "version", "sha256"}
                or not isinstance(item["name"], str) or len(item["name"]) > 256
                or not re.fullmatch(PY_NAME, item["name"])
                or item["name"] <= previous or not isinstance(item["version"], str)
                or not re.fullmatch(r"[0-9][A-Za-z0-9!+_.-]{0,127}", item["version"])
                or not isinstance(item["sha256"], str) or not SHA256.fullmatch(item["sha256"])):
            raise ValueError
        previous = item["name"]
        names.add(previous)
    if any(PY_REQUIREMENT.fullmatch(r)[1] not in names for r in requirements):
        raise ValueError
    if check_platform and (lock["pythonVersion"] != PY_VERSION or lock["platform"] != PY_PLATFORM):
        raise PythonEnvironmentError(-32024)


def environment_spec(spec, *, check_platform=True):
    if (not isinstance(spec, dict) or spec.keys() - {"lock"} != {"mode", "source", "requirements"}
            or spec["mode"] not in ("isolated", "system-site", "ros2") or spec["source"] not in ("wheelhouse", "pypi")
            or not isinstance(spec["requirements"], list) or not 1 <= len(spec["requirements"]) <= 128
            or any(not isinstance(r, str) or len(r) > 256 or not PY_REQUIREMENT.fullmatch(r)
                   for r in spec["requirements"])):
        raise ValueError
    if "lock" in spec:
        validate_python_lock(spec["lock"], spec["requirements"], check_platform=check_platform)


# Ubuntu can supply python3-pip without ensurepip. Import the system tool in
# the venv interpreter, without exposing its system packages to the resolver.
# -S prevents executing installed .pth files during installation and checking.
PIP_BOOTSTRAP = r"""
import os, sys
root, source = sys.argv[1:3]
del sys.argv[1:3]
if sys.executable != os.path.join(root, "bin", "python") or root == sys.base_prefix:
    sys.exit(70)
sys.prefix = sys.exec_prefix = root
lib = "python%d.%d" % sys.version_info[:2]
sites = ["/usr/lib/python3/dist-packages", "/usr/local/lib/" + lib + "/dist-packages",
         "/usr/lib/" + lib + "/site-packages"]
sys.path.extend(sites)
try:
    from pip._internal.cli.main import main
    from pip._internal.network.session import PipSession
    from pip._vendor.packaging.requirements import Requirement
except ImportError:
    sys.exit(70)
del sys.path[-len(sites):]
site = os.path.join(root, "lib", lib, "site-packages")
sys.path.append(site)

# Also reject direct references from transitive wheel metadata. --no-index
# alone still allows a dependency to supply an explicit download URL.
parse = Requirement.__init__
def index_requirement(self, *args, **kwargs):
    parse(self, *args, **kwargs)
    if self.url:
        raise ValueError("Direct dependencies are disabled.")
Requirement.__init__ = index_requirement
if source in ("wheelhouse", "prepared"):
    def offline(event, args):
        if event in ("socket.connect", "socket.getaddrinfo"):
            raise PermissionError
    sys.addaudithook(offline)
    if source == "prepared":
        # pip filters filenames before installing. Independently check the installed WHEEL
        # declarations against this interpreter before importing any project package.
        from email.parser import Parser
        from importlib.metadata import distributions
        from pip._vendor.packaging.tags import parse_tag, sys_tags
        supported = set(sys_tags())
        for dist in distributions(path=[site]):
            info = Parser().parsestr(dist.read_text("WHEEL") or "")
            if not any(supported.intersection(parse_tag(tag)) for tag in info.get_all("Tag", [])):
                sys.exit(1)
else:
    # Requests calls send again on redirect. Keep both the index and files
    # on the approved HTTPS endpoints, with certificate verification enabled.
    from urllib.parse import urlsplit
    send = PipSession.send
    def approved_download(self, request, **kwargs):
        url = urlsplit(request.url)
        if (url.scheme != "https" or not kwargs.get("verify", True)
                or not ((url.netloc == "pypi.org" and url.path.startswith("/simple/"))
                        or (url.netloc == "files.pythonhosted.org" and url.path.startswith("/packages/")))):
            raise ValueError("Package source is not allowed.")
        return send(self, request, **kwargs)
    PipSession.send = approved_download

# An environment for ROS 2 nodes limits NumPy by a constraint. That gives way only if nothing fits below it and a
# chosen package, or the project, names a newer version. What pip reports about a failure cannot tell, because it
# concerns the last attempt and can leave out the package in need.
try:
    from pip._internal.resolution.resolvelib.resolver import Resolver
    from pip._vendor.resolvelib import ResolutionImpossible
    resolve = Resolver.resolve
except (ImportError, AttributeError):
    pass
else:
    def names_newer(result, limit):
        chosen = list(result.mapping.values())
        for criterion in result.criteria.values():
            for requirement, parent in criterion.information:
                asked = requirement.get_candidate_lookup()[1]
                if requirement.project_name != "numpy" or not asked or not (parent is None or parent in chosen):
                    continue
                for bound in asked.specifier:
                    major = bound.version.split(".")[0]
                    if bound.operator in ("==", "===", "~=", ">=", ">") and major.isdigit() and int(major) >= limit:
                        return True
        return False

    def resolve_below(self, requirements, *args, **kwargs):
        try:
            return resolve(self, requirements, *args, **kwargs)
        except Exception as exc:
            limits = [int(bound.version) for item in requirements if item.constraint for bound in item.specifier]
            # A broken file or a lost connection is no reason to look further. Neither is a wheel that was set aside
            # as inconsistent. It can be the very one that fits.
            if (not limits or not isinstance(exc.__cause__, ResolutionImpossible)
                    or getattr(self.factory, "_build_failures", True)):
                raise
            chosen = resolve(self, [item for item in requirements if not item.constraint], *args, **kwargs)
            if not names_newer(self._result, min(limits)):
                raise
            return chosen
    Resolver.resolve = resolve_below
sys.exit(main(sys.argv[1:]))
"""


def environment_guard(install):
    """One budget covers resolution, installation and full-tree verification. PyTorch with CUDA alone has
    more than 3 GB to download and 6 GB to verify, which takes over six minutes on an Orin Nano."""
    deadline = time.monotonic() + (1800 if install else 300)
    watcher = select.poll()
    watcher.register(sys.stdin, select.POLLHUP | select.POLLERR)
    if not install and watcher.poll(0):
        # A read-only caller may have sent a complete batch and closed only stdin.
        watcher.unregister(sys.stdin)
    watcher.register(sys.stdout, select.POLLHUP | select.POLLERR)

    def check(wait_ms=0):
        if watcher.poll(wait_ms):
            raise SystemExit(0)
        if time.monotonic() >= deadline:
            raise PythonEnvironmentError(-32021 if install else -32022)

    return check


def environment_command(command, root, check, failure, *, home=None):
    """Only fixed commands. Never send pip logs, credentials or unbounded output over RPC."""
    check()
    env = {"HOME": home or os.environ["HOME"], "LC_ALL": "C.UTF-8", "PATH": "/usr/bin:/bin", "TMPDIR": str(root),
           "PIP_CONFIG_FILE": "/dev/null", "NETRC": "/dev/null"}
    child = subprocess.Popen(command, env=env, cwd="/", stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True, umask=0o077)
    try:
        while child.poll() is None:
            check(50)
    finally:
        if child.poll() is None:
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)
            child.wait()
    if child.returncode:
        raise PythonEnvironmentError(-32020 if failure == -32021 and child.returncode == 70 else failure)


def verify_interpreter(root, folder):
    if (root.resolve(strict=True) != root or not os.path.samestat(root.stat(), os.fstat(folder))
            or (root / "bin").is_symlink() or (root / "pyvenv.cfg").is_symlink()
            or not (root / "bin/python").samefile("/usr/bin/python3")
            or not (root / "bin/python3").samefile("/usr/bin/python3")):
        raise ValueError


def python_index(source):
    if source == "wheelhouse":
        wheels = Path(os.environ["HOME"], ".jetanvil", "wheels")
        # Never let pip read an HTML link index, directory alias or symlink here.
        if (wheels.parent.is_symlink() or not wheels.parent.is_dir()
                or wheels.parent.stat().st_uid != os.geteuid() or stat.S_IMODE(wheels.parent.stat().st_mode) != 0o700
                or wheels.is_symlink() or not wheels.is_dir() or wheels.stat().st_uid != os.geteuid()
                or any(p.is_symlink() or not p.is_file() or p.suffix != ".whl" for p in wheels.iterdir())):
            raise PythonEnvironmentError(-32021)
        return ["--no-index", "--find-links=" + str(wheels)]
    return ["--index-url=https://pypi.org/simple"]


def create_python_venv(root, folder, check):
    # The final path matters: generated console scripts embed an absolute interpreter.
    environment_command(["/usr/bin/python3", "-I", "-B", "-m", "venv", "--without-pip", str(root)],
                        root, check, -32020)
    verify_interpreter(root, folder)


def run_pip(root, check, source, *args):
    environment_command([str(root / "bin/python"), "-I", "-B", "-S", "-c", PIP_BOOTSTRAP, str(root), source,
                         "--isolated", "--disable-pip-version-check", "--no-input", "--no-cache-dir",
                         "--retries=1", *args], root, check, -32021)


def numpy_limit(spec):
    """OpenCV, cv_bridge and others from apt fail to import with a newer major version of NumPy than they were built
    for. An environment for ROS 2 nodes stands in front of them, so it stays below that, unless the project itself
    names a newer one."""
    from importlib import metadata

    if spec["mode"] != "ros2":
        return None
    found = next(iter(metadata.distributions(name="numpy", path=SYSTEM_PACKAGES)), None)
    major = re.match(r"\d{1,3}(?=\.)", found.version or "") if found else None
    if not major:
        return None
    limit = int(major[0]) + 1
    named = [item for item in spec["requirements"] if PY_REQUIREMENT.fullmatch(item)[1] == "numpy"]
    if any(int(bound) >= limit for item in named for bound in re.findall(r"(?:==|>=|>)(\d+)", item)):
        return None
    return limit


def run_resolver(root, check, spec, *args):
    """Choose versions. pip installs nothing before all of them are known."""
    limit = numpy_limit(spec)
    if limit is None:
        return run_pip(root, check, spec["source"], *args)
    with tempfile.NamedTemporaryFile("w", dir=root, prefix=".bounds-") as bounds:
        bounds.write(f"numpy<{limit}\n")
        bounds.flush()
        run_pip(root, check, spec["source"], *args, "--constraint", bounds.name)


def wheel_info(stream, check, expected=None):
    """Read the archive's own metadata only after verifying any approved digest."""
    from email.parser import BytesHeaderParser
    from zipfile import BadZipFile, ZipFile
    from zlib import error as CompressionError

    size = os.fstat(stream.fileno()).st_size
    if size <= 0 or (expected and (size > MAX_ARTIFACT or size != expected.get("size", size))):
        raise ValueError
    stream.seek(0)
    digest = stream_digest(stream, size, check)
    if expected and digest != expected["sha256"]:
        raise ValueError
    try:
        with ZipFile(stream) as archive:
            metadata, = [item for item in archive.infolist()
                         if re.fullmatch(r"[^/]+\.dist-info/METADATA", item.filename)]
            if metadata.file_size > 8 * 1024 * 1024:
                raise ValueError
            headers = BytesHeaderParser().parsebytes(archive.read(metadata))
            name, = headers.get_all("Name", [])
            version, = headers.get_all("Version", [])
            package = {"name": re.sub(r"[-_.]+", "-", str(name)).lower(),
                       "version": str(version), "sha256": digest}
            if expected and any(expected[k] != v for k, v in package.items()):
                raise ValueError
            return package, size, sum(item.file_size for item in archive.infolist())
    except (BadZipFile, CompressionError, RuntimeError, EOFError) as exc:
        raise ValueError from exc


def wheel_lock(wheels, requirements, check, details=None):
    """Use the selected archive's metadata and exact bytes, never its filename as a package assertion."""
    packages = []
    try:
        for path in wheels.iterdir():
            check()
            if path.is_symlink() or not path.is_file() or path.suffix != ".whl" or len(packages) >= 512:
                raise ValueError
            with path.open("rb") as stream:
                package, size, expanded = wheel_info(stream, check)
            packages.append(package)
            if details is not None:
                details.append(({**package, "filename": path.name, "url": "", "size": size}, expanded))
        packages.sort(key=lambda p: p["name"])
        lock = {"pythonVersion": PY_VERSION, "platform": PY_PLATFORM, "packages": packages}
        validate_python_lock(lock, requirements)
        return lock
    except (OSError, ValueError):
        raise PythonEnvironmentError(-32021)


def frozen_links(root, folder, wheels):
    """Give pip only approved local files, including the digest it must check when opening each one."""
    links = root / "approved.html"
    links.write_text("<!doctype html>\n" + "".join(
        f'<a href="{(folder / w["filename"]).as_uri()}#sha256={w["sha256"]}">wheel</a>\n' for w in wheels
    ), encoding="ascii")
    return ["--no-index", "--find-links=" + str(links)]


def locked_wheelhouse(root, lock, check):
    # Two files for the very same version can be compatible. Follow the original digest.
    source = Path(os.environ["HOME"], ".jetanvil", "wheels")
    pins = {pkg["name"]: pkg for pkg in lock["packages"]}
    choices = []
    for path in source.iterdir():
        check()
        pin = pins.get(re.sub(r"[-_.]+", "-", path.name.split("-", 1)[0]).lower())
        if pin:
            with path.open("rb") as stream:
                if stream_digest(stream, os.fstat(stream.fileno()).st_size, check) == pin["sha256"]:
                    choices.append({**pin, "filename": path.name})
    return frozen_links(root, source, choices)


WHEEL_NAME = re.compile(r"([a-zA-Z0-9_][a-zA-Z0-9_.]*)-([0-9][a-zA-Z0-9_.!+]*)-(?:\d[a-zA-Z0-9_]*-)?"
                        r"[a-zA-Z0-9_.]+-[a-zA-Z0-9_.]+-[a-zA-Z0-9_.]+\.whl")
WHEEL_ORIGIN = "https://files.pythonhosted.org"
WHEEL_MAX_AGE = 7 * 86400


def validate_wheels(wheels, source, lock):
    pins = lock["packages"]
    if not isinstance(wheels, list) or len(wheels) != len(pins):
        raise ValueError
    for wheel, pin in zip(wheels, pins):
        if (not isinstance(wheel, dict) or wheel.keys() - {"size"} != pin.keys() | {"filename", "url"}
                or any(wheel[k] != v for k, v in pin.items())
                or "size" in wheel and (type(wheel["size"]) is not int or not 0 < wheel["size"] <= MAX_ARTIFACT)):
            raise ValueError
        name, url = wheel["filename"], wheel["url"]
        match = isinstance(name, str) and len(name) <= 255 and WHEEL_NAME.fullmatch(name)
        if (not match or re.sub(r"[_.]+", "-", match[1]).lower() != pin["name"] or match[2] != pin["version"]
                or not isinstance(url, str) or len(url) > 2048):
            raise ValueError
        if source == "wheelhouse":
            if url:
                raise ValueError
        elif not re.fullmatch(re.escape(WHEEL_ORIGIN) + r"/packages/(?:[a-zA-Z0-9_-]+/)+" + re.escape(name), url):
            raise ValueError


COMPILE_SITE = r"""
import os, py_compile, sys
for base, dirs, files in os.walk(sys.argv[1]):
    for name in files:
        path = os.path.join(base, name)
        if name.endswith(".py") and not os.path.islink(path):
            # Optional examples may use syntax from a different Python. Leave them as source.
            py_compile.compile(path, quiet=2, invalidation_mode=py_compile.PycInvalidationMode.CHECKED_HASH)
"""

# A module can terminate Python with exit status zero. Require an explicit completion marker.
# Never copy arbitrary exception text, paths or stderr into the RPC reply.
IMPORT_PROBE = r"""
import importlib, re, sys
module, marker = sys.argv[1:]
try:
    importlib.import_module(module)
    answer = "ok"
except BaseException as exc:
    answer = type(exc).__name__
    if isinstance(exc, ModuleNotFoundError) and exc.name and exc.name != module and re.fullmatch(
            r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", exc.name, re.ASCII) and len(exc.name) <= 96:
        answer = "missing:" + exc.name
    elif isinstance(exc, (ImportError, OSError)):
        missing = re.match(r"([\w+.-]+\.so(?:\.\d+)*): cannot open shared object file", str(exc), re.ASCII)
        if missing:
            answer = missing[1]
with open(marker, "x", encoding="ascii") as f:
    f.write(answer)
"""


def verify_imports(root, folder, identity, check, imports):
    """Run approved module names after inventory checks, including when reusing an environment."""
    for index, module in enumerate(imports):
        deadline = time.monotonic() + 120

        def bounded(wait_ms=0):
            check(wait_ms)
            if time.monotonic() >= deadline:
                raise PythonEnvironmentError(-32072, {"index": index, "reason": "timeout"})

        with tempfile.TemporaryDirectory() as home:
            marker = Path(home, "imported")
            command = [str(root / "bin/python"), "-I", "-B", "-c", IMPORT_PROBE, module, str(marker)]
            try:
                environment_command(command, home, bounded, -32072, home=home)
            except PythonEnvironmentError as exc:
                if exc.code == -32072 and exc.data is None:
                    raise PythonEnvironmentError(-32072, {"index": index, "reason": "exited"}) from exc
                raise
            fd = os.open(home, DIR_FLAGS)
            try:
                answer = (workspace_file(fd, "imported", 128) or b"exited").decode("ascii")
            finally:
                os.close(fd)
            if answer != "ok":
                if not re.fullmatch(r"[A-Za-z]\w{0,63}(?:Error|Exit)|[A-Za-z0-9_][\w+.-]{0,95}\.so(?:\.\d+)*"
                                    r"|missing:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*", answer, re.ASCII):
                    answer = "exited"
                raise PythonEnvironmentError(-32072, {"index": index, "reason": answer})
    if imports:
        verify_interpreter(root, folder)
        verified_environment(folder, identity, check)


def expire_wheel_plans(parent, keep, check):
    """Only retire our own flat, inactive plan directories. Unrecognized content is left alone."""
    cutoff = time.time() - WHEEL_MAX_AGE
    with os.scandir(parent) as plans:
        for plan in plans:
            check()
            if plan.name == keep or not SHA256.fullmatch(plan.name):
                continue
            with suppress(OSError, ValueError), ExitStack() as stack:
                folder = directory(stack, parent, plan.name, False)
                if folder is None or mount_id(folder) != mount_id(parent):
                    continue
                fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if os.fstat(folder).st_mtime < cutoff:
                    remove_wheel_plan(parent, plan.name, folder)


def remove_wheel_plan(parent, key, folder):
    """Best effort, with the plan locked. Check the entire directory before removing any file."""
    with suppress(OSError, ValueError, KeyError, TypeError, RecursionError):
        if (mount_id(folder) != mount_id(parent)
                or not os.path.samestat(os.stat(key, dir_fd=parent, follow_symlinks=False), os.fstat(folder))):
            return
        saved = workspace_file(folder, ".plan", MAX_REQUEST)
        if not saved or hashlib.sha256(saved).hexdigest() != key:
            return
        names = {item["filename"] for item in decode(saved.decode())["wheels"]}
        entries = set(os.listdir(folder)) - {".plan"}
        for name in entries:
            if not ((name in names and WHEEL_NAME.fullmatch(name))
                    or re.fullmatch(r"\.part-[a-f0-9]{32}", name)):
                return
            with private_file(folder, name, MAX_ARTIFACT) as stream:
                if not stream or mount_id(stream.fileno()) != mount_id(folder):
                    return
        for name in entries:
            os.unlink(name, dir_fd=folder)
        os.unlink(".plan", dir_fd=folder)
        if os.path.samestat(os.stat(key, dir_fd=parent, follow_symlinks=False), os.fstat(folder)):
            os.rmdir(key, dir_fd=parent)


def wheel_plan_folder(stack, request, wheels, check, create):
    home, parent = environment_home(stack)
    saved = canonical({"request": request, "wheels": wheels})
    key = hashlib.sha256(saved).hexdigest()
    for name in (".jetanvil", "wheel-cache"):
        parent = directory(stack, parent, name, create)
        if parent is None:
            raise ValueError
    if create:
        expire_wheel_plans(parent, key, check)
    folder = directory(stack, parent, key, create)
    root = home / ".jetanvil" / "wheel-cache" / key
    if folder is None or root.resolve() != root or mount_id(folder) != mount_id(parent):
        raise ValueError
    try:
        fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise PythonEnvironmentError(-32023)
    if not os.path.samestat(os.stat(key, dir_fd=parent, follow_symlinks=False), os.fstat(folder)):
        raise ValueError
    record = workspace_file(folder, ".plan", MAX_REQUEST)
    if record is None and create and not os.listdir(folder):
        atomic_write(folder, ".plan", saved)
    elif record != saved:
        raise ValueError
    os.utime(folder)
    return root, folder, lambda: remove_wheel_plan(parent, key, folder)


def installation_space(request):
    # The download cache and the destination environment need not share a filesystem.
    with ExitStack() as stack:
        _, folder = environment_home(stack)
        for part in (".jetanvil", "environments", request["projectId"], request["environment"]):
            child = directory(stack, folder, part, False)
            if child is None:
                break
            folder = child
        return shutil.disk_usage(folder).free


def require_space(root, count):
    if count > shutil.disk_usage(root).free:
        raise PythonEnvironmentError(-32071)


def require_wheel_cache_space(folder, wheels, check):
    """Estimate missing downloads on the locked cache volume, independently of installation space."""
    needed = 0
    for wheel in wheels:
        check()
        size = wheel.get("size")
        if size is not None:
            with private_file(folder, wheel["filename"], MAX_ARTIFACT) as cached:
                # Size only informs this estimate. Each fetch still checks the digest and
                # rechecks space before replacing a corrupt file or accepting a new size.
                if cached is None or os.fstat(cached.fileno()).st_size != size:
                    needed += size
    require_space(folder, needed)


@contextmanager
def wheel_source(wheel):
    if not wheel["url"]:
        python_index("wheelhouse")
        path = Path(os.environ["HOME"], ".jetanvil", "wheels", wheel["filename"])
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                raise ValueError
            yield stream, info.st_size
    else:
        from http import client
        connection = client.HTTPSConnection("files.pythonhosted.org", timeout=15)
        try:
            connection.request("GET", wheel["url"][len(WHEEL_ORIGIN):])
            with connection.getresponse() as response:
                if response.status in (408, 429, 500, 502, 503, 504):
                    raise ConnectionError
                if response.status != 200:
                    raise ValueError
                yield response, response.length
        except (client.IncompleteRead, client.RemoteDisconnected) as exc:
            raise ConnectionError from exc
        except client.HTTPException as exc:
            raise ValueError from exc
        finally:
            connection.close()


def fetch_wheel(root, folder, wheel, check):
    name = wheel["filename"]
    with private_file(folder, name, MAX_ARTIFACT) as cached:
        if cached:
            # Discard damaged bytes only once a complete, verified replacement exists.
            try:
                _, size, expanded = wheel_info(cached, check, wheel)
                return size, expanded, True
            except ValueError:
                pass
    # Retry interrupted transfers, but never a complete response with the wrong digest.
    for attempt in range(3):
        check()
        try:
            return download_wheel(root, folder, wheel, check)
        except OSError as exc:
            transient = (isinstance(exc, (ConnectionError, TimeoutError)) or
                         isinstance(exc, socket.gaierror) and exc.errno == socket.EAI_AGAIN or
                         exc.errno in (errno.ENETDOWN, errno.ENETUNREACH, errno.EHOSTUNREACH))
            if not wheel["url"] or not transient or attempt == 2:
                raise
            check(250 << attempt)


def download_wheel(root, folder, wheel, check):
    name = wheel["filename"]
    require_space(root, wheel.get("size", 1))
    with wheel_source(wheel) as (source, length):
        if length is not None:
            if length != wheel.get("size", length) or not 0 < length <= MAX_ARTIFACT:
                raise ValueError
            require_space(root, length)
        pending = ".part-" + secrets.token_hex(16)
        fd = os.open(pending, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=folder)
        try:
            with os.fdopen(fd, "w+b") as stream:
                while data := source.read(MAX_CHUNK):
                    check()
                    if stream.tell() + len(data) > wheel.get("size", MAX_ARTIFACT):
                        raise ValueError
                    stream.write(data)
                stream.flush()
                # Fixed-size HTTP reads may quietly return EOF before the promised byte count.
                if wheel["url"] and stream.tell() < (length or wheel.get("size", 0)):
                    raise ConnectionError
                _, size, expanded = wheel_info(stream, check, wheel)
                if length is not None and length != size:
                    raise ValueError
                os.fsync(stream.fileno())
            check()
            os.replace(pending, name, src_dir_fd=folder, dst_dir_fd=folder)
            os.fsync(folder)
            return size, expanded, False
        finally:
            with suppress(FileNotFoundError):
                os.unlink(pending, dir_fd=folder)


def prepare_environment(params, spec):
    """One RPC per wheel, so the controller can report progress and retry after an interrupted session."""
    if spec["mode"] != "isolated":
        raise ValueError
    request = params["request"]
    action = params.get("action")
    fields = {"action", "request"}
    if action == "preview":
        if params.keys() != fields or spec["source"] != "wheelhouse":
            raise ValueError
        return resolve_python_environment(request, spec, preview=True)
    wheels = params.get("wheels")
    if "lock" not in spec or not isinstance(wheels, list):
        raise ValueError
    fields.add("wheels")
    if action == "fetch":
        index = params.get("index")
        if params.keys() != fields | {"index"} or type(index) is not int or not 0 <= index < len(wheels):
            raise ValueError
    elif action == "install":
        imports = params.get("imports", [])
        if (params.keys() - {"imports"} != fields or not isinstance(imports, list) or len(imports) > 64
                or any(not isinstance(name, str) or not re.fullmatch(
                    r"[A-Za-z_]\w{0,63}(?:\.[A-Za-z_]\w{0,63}){0,7}", name, re.ASCII) for name in imports)):
            raise ValueError
        if not wheels:
            return python_environment(request, spec, True, imports=imports, reuse_only=True)
    else:
        raise ValueError
    validate_wheels(wheels, spec["source"], spec["lock"])
    check = environment_guard(True)
    try:
        with ExitStack() as stack:
            for sig in (signal.SIGHUP, signal.SIGTERM):
                stack.callback(signal.signal, sig, signal.signal(sig, disconnect_terminal))
            root, folder, cleanup = wheel_plan_folder(stack, request, wheels, check, action == "fetch")
            if action == "fetch":
                # The Controller starts at zero even on resume. Scan the plan once per attempt.
                if index == 0:
                    require_wheel_cache_space(folder, wheels, check)
                size, expanded, reused = fetch_wheel(root, folder, wheels[index], check)
                return {"index": index, "bytes": size, "expandedBytes": expanded, "reused": reused,
                        "freeBytes": installation_space(request)}
            expanded = 0
            for wheel in wheels:
                with private_file(folder, wheel["filename"], MAX_ARTIFACT) as stream:
                    if not stream:
                        raise ValueError
                    expanded += wheel_info(stream, check, wheel)[2]
            try:
                result = python_environment(request, spec, True, prepared=(root, wheels, expanded), imports=imports)
            except PythonEnvironmentError as exc:
                # A failed import still leaves the verified prefix available for a retry.
                if exc.code == -32072:
                    cleanup()
                raise
            cleanup()
            return result
    except OSError as exc:
        raise PythonEnvironmentError(-32071 if exc.errno in (errno.ENOSPC, errno.EDQUOT) else -32021)
    except (ValueError, RuntimeError, subprocess.SubprocessError):
        raise PythonEnvironmentError(-32021)


def resolve_python_environment(project, spec, *, preview=False):
    """Resolve against the target interpreter without creating a persistent generation."""
    check = environment_guard(True)
    try:
        with ExitStack() as stack:
            for sig in (signal.SIGHUP, signal.SIGTERM):
                stack.callback(signal.signal, sig, signal.signal(sig, disconnect_terminal))
            home, _ = environment_home(stack)
            index = python_index(spec["source"])
            root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=home, prefix=".jetanvil-resolve-")))
            fd = os.open(root, DIR_FLAGS)
            stack.callback(os.close, fd)
            create_python_venv(root, fd, check)
            wheels = root / "wheels"
            if preview and "lock" in spec:
                index = locked_wheelhouse(root, spec["lock"], check)
            run_resolver(root, check, spec, "download", "--only-binary=:all:", "--dest", str(wheels),
                         *index, *spec["requirements"])
            details = [] if preview else None
            lock = wheel_lock(wheels, spec["requirements"], check, details)
            if preview:
                if lock != spec.get("lock", lock):
                    raise PythonEnvironmentError(-32021)
                files = sorted((w for w, _ in details), key=lambda w: w["name"])
                validate_wheels(files, "wheelhouse", lock)
                expanded = sum(n for _, n in details)
            else:
                return {"projectId": project["projectId"], "environment": project["environment"], "lock": lock}
        return {"wheels": files, "expandedBytes": expanded, "freeBytes": installation_space(project)}
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        raise PythonEnvironmentError(-32021)


def install_packages(root, folder, identity, check, prepared=None):
    source = "wheelhouse" if prepared else identity["source"]
    create_python_venv(root, folder, check)
    with ExitStack() as stack:
        if prepared:
            cache, wheels, _ = prepared
            stage = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=root)))
            index = frozen_links(stage, cache, wheels)
        else:
            index = python_index(source)
        if not prepared and "lock" in identity:
            # Fetch only the approved pins, then resolve the original roots against
            # this verified directory offline. Missing transitive wheels cannot fall
            # back to the index. An extra unrelated pin fails the inventory check.
            stage = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=root)))
            pins = stage / "pins.txt"
            pins.write_text("".join(f"{p['name']}=={p['version']} --hash=sha256:{p['sha256']}\n"
                                    for p in identity["lock"]["packages"]), encoding="ascii")
            wheels = stage / "wheels"
            run_pip(root, check, source, "download", "--only-binary=:all:", "--require-hashes", "--no-deps",
                    "--dest", str(wheels), *index, "-r", str(pins))
            if wheel_lock(wheels, identity["requirements"], check) != identity["lock"]:
                raise PythonEnvironmentError(-32021)
            source = "wheelhouse"
            index = ["--no-index", "--find-links=" + str(wheels)]
        install = ("install", "--ignore-installed", "--only-binary=:all:", "--no-compile", *index,
                   *identity["requirements"])
        if prepared or "lock" in identity:
            run_pip(root, check, source, *install)
        else:
            run_resolver(root, check, identity, *install)
    verify_interpreter(root, folder)
    run_pip(root, check, "prepared" if prepared else source, "check")
    if prepared:
        # Only compile the verified, newly installed private site, before sealing the receipt.
        # Do not execute site hooks, follow links or touch older generations.
        site = root / "lib" / PY_LIB / "site-packages"
        environment_command([str(root / "bin/python"), "-I", "-B", "-S", "-c", COMPILE_SITE, str(site)],
                            root, check, -32021)
    # System packages are optional at runtime; declared wheels and their
    # dependencies must always resolve inside this project's private prefix.
    if identity["mode"] != "isolated":
        config = root / "pyvenv.cfg"
        data = config.read_text()
        if "include-system-site-packages = false" not in data:
            raise PythonEnvironmentError(-32020)
        config.write_text(data.replace("include-system-site-packages = false", "include-system-site-packages = true"))


def environment_receipt(folder, identity, check):
    """Hash content, modes and approved venv links, without importing installed code."""
    from importlib import metadata

    links = {"bin/python": "python3", "bin/python3": "/usr/bin/python3",
             "bin/" + PY_LIB: "python3", "lib64": "lib"}
    digest = hashlib.sha256()
    for path, dirs, files, fd in os.fwalk(".", dir_fd=folder):
        dirs.sort()
        for name in sorted(dirs + files):
            key = os.path.relpath(os.path.join(path, name))
            if key in (ENV_RECEIPT, ENV_STAMP):
                continue
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            check()
            if info.st_uid != os.geteuid():
                raise ValueError
            digest.update(canonical([key, info.st_mode]))
            if stat.S_ISLNK(info.st_mode):
                if os.readlink(name, dir_fd=fd) != links.get(key):
                    raise ValueError
                digest.update(canonical(links[key]))
            elif not stat.S_ISDIR(info.st_mode):
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise ValueError
                item = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                with os.fdopen(item, "rb") as stream:
                    digest.update(canonical(info.st_size))
                    while chunk := stream.read(1024 * 1024):
                        digest.update(chunk)
                        check()
                    if os.fstat(item).st_ctime_ns != info.st_ctime_ns:
                        raise ValueError

    site = f"/proc/self/fd/{folder}/lib/{PY_LIB}/site-packages"
    packages = {}
    for dist in metadata.distributions(path=[site]):
        name = re.sub(r"[-_.]+", "-", dist.name or "").lower()
        version = dist.version or ""
        if (not re.fullmatch(PY_NAME, name) or len(name) > 256 or name in packages or len(packages) >= 2048
                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9!+_.-]{0,127}", version)):
            raise ValueError
        packages[name] = version
    if any(PY_REQUIREMENT.fullmatch(r)[1] not in packages for r in identity["requirements"]):
        raise ValueError
    inventory = [{"name": name, "version": packages[name]} for name in sorted(packages)]
    if "lock" in identity and inventory != [{"name": p["name"], "version": p["version"]}
                                             for p in identity["lock"]["packages"]]:
        raise ValueError
    return {"identity": identity, "packages": inventory, "sha256": digest.hexdigest()}


def environment_stat(folder, check):
    """A digest of what every change leaves behind, without reading a file, and the time of the last change."""
    digest, newest = hashlib.sha256(), 0
    for path, dirs, files, fd in os.fwalk(".", dir_fd=folder):
        dirs.sort()
        for name in sorted(dirs + files):
            key = os.path.relpath(os.path.join(path, name))
            if key in (ENV_RECEIPT, ENV_STAMP):
                continue
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            check()
            newest = max(newest, info.st_ctime_ns)
            digest.update(canonical([key, info.st_mode, info.st_uid, info.st_nlink, info.st_size,
                                     info.st_mtime_ns, info.st_ctime_ns]))
    return digest.hexdigest(), newest


def environment_stamp(saved, state):
    return canonical({"receipt": hashlib.sha256(saved).hexdigest(), "stat": state[0]})


def remember_environment(folder, saved, state, check):
    """Note that a complete check has just passed. A file that changed a moment ago could change again within
    the same tick of the clock, so such an environment is read once more the next time."""
    if state[1] < time.time_ns() - 100_000_000 and environment_stat(folder, check) == state:
        with suppress(OSError):
            atomic_write(folder, ENV_STAMP, environment_stamp(saved, state))


def verified_environment(folder, identity, check, remember=True):
    """The receipt of an environment that still matches it. Everything else raises ValueError.

    An environment with PyTorch has gigabytes, and reading them takes longer than starting the program. After
    a complete check, the times of all files tell whether something changed, as in the index of Git. The change
    time follows every write, and no program can set it back."""
    saved = workspace_file(folder, ENV_RECEIPT, 1024 * 1024)
    if not saved:
        raise ValueError
    state = environment_stat(folder, check)
    try:
        stamp = workspace_file(folder, ENV_STAMP, 1024)
    except (OSError, ValueError):
        stamp = None
    if stamp == environment_stamp(saved, state):
        receipt = decode(saved.decode())
        if receipt["identity"] != identity:
            raise ValueError
        return receipt
    receipt = environment_receipt(folder, identity, check)
    if saved != canonical(receipt):
        raise ValueError
    if remember:
        remember_environment(folder, saved, state, check)
    return receipt


def environment_home(stack):
    home = Path(os.environ.get("HOME", ""))
    if (not home.is_absolute() or home == Path("/") or home.resolve(strict=True) != home
            or not str(home).isprintable() or ":" in str(home)):
        raise ValueError
    fd = os.open(home, DIR_FLAGS)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or info.st_mode & 0o022:
        raise ValueError
    return home, fd


def python_environment(project, spec, install=False, *, prepared=None, imports=(), reuse_only=False):
    identity = {"version": 1, "pythonVersion": PY_VERSION, "projectId": project["projectId"],
                "environment": project["environment"], **spec, "requirements": sorted(set(spec["requirements"]))}
    fingerprint = hashlib.sha256(canonical(identity)).hexdigest()
    parts = (".jetanvil", "environments", project["projectId"], project["environment"])
    check = environment_guard(install)
    try:
        with ExitStack() as stack:
            home, parent = environment_home(stack)
            root = home.joinpath(*parts, fingerprint)
            result = {"projectId": project["projectId"], "environment": project["environment"], "reused": False,
                      "pythonVersion": PY_VERSION, "directory": str(root), "fingerprint": fingerprint,
                      "status": "missing", "packages": []}
            for index, part in enumerate(parts):
                parent = directory(stack, parent, part, install and not reuse_only)
                if parent is None:
                    if reuse_only:
                        raise PythonEnvironmentError(-32022)
                    return result
                if index == 2:
                    # Prevent a new sibling environment while uninstall owns the UUID directory.
                    try:
                        fcntl.flock(parent, fcntl.LOCK_SH | fcntl.LOCK_NB)
                    except BlockingIOError as exc:
                        raise PythonEnvironmentError(-32023) from exc
            lock = fcntl.LOCK_EX if install else fcntl.LOCK_SH
            try:
                fcntl.flock(parent, lock | fcntl.LOCK_NB)
            except BlockingIOError:
                raise PythonEnvironmentError(-32023)
            folder = directory(stack, parent, fingerprint, False)
            if install and (folder is None or imports):
                for sig in (signal.SIGHUP, signal.SIGTERM):
                    stack.callback(signal.signal, sig, signal.signal(sig, disconnect_terminal))
            if folder is not None:
                try:
                    verify_interpreter(root, folder)
                    receipt = verified_environment(folder, identity, check)
                    if reuse_only or prepared:
                        # Older lock-based installs may never have checked the installed WHEEL tags.
                        run_pip(root, check, "prepared", "check")
                        verified_environment(folder, identity, check)
                    verify_imports(root, folder, identity, check, imports)
                    return {**result, "status": "ready", "packages": receipt["packages"], "reused": install}
                except (OSError, ValueError, RuntimeError):
                    if install:
                        raise PythonEnvironmentError(-32022)
                    return {**result, "status": "changed"}
            if reuse_only:
                raise PythonEnvironmentError(-32022)
            if not install:
                return result
            if prepared:
                # Cache and environment roots can live on different filesystems.
                require_space(root.parent, prepared[2])
            os.mkdir(fingerprint, 0o700, dir_fd=parent)
            folder = directory(stack, parent, fingerprint, False)
            if folder is None:
                raise ValueError
            try:
                install_packages(root, folder, identity, check, prepared)
                state = environment_stat(folder, check)
                try:
                    receipt = environment_receipt(folder, identity, check)
                except ValueError:
                    raise PythonEnvironmentError(-32021)
                check()
                saved = canonical(receipt)
                atomic_write(folder, ENV_RECEIPT, saved)
                remember_environment(folder, saved, state, check)
            except BaseException:
                # Only remove a directory we just created. Never touch an older
                # fingerprint, a changed tree or a path substituted mid-install.
                path = f"/proc/self/fd/{parent}/{fingerprint}"
                if os.path.samestat(os.lstat(path), os.fstat(folder)):
                    shutil.rmtree(path)
                raise
            # A missing external library can break imports even when the installation is complete.
            # Keep the verified generation so a later attempt need not download or unpack it again.
            verify_imports(root, folder, identity, check, imports)
            return {**result, "status": "ready", "packages": receipt["packages"]}
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        raise PythonEnvironmentError(-32022)


PROCESS_KEYS = {"projectId", "environment", "directory", "releaseId", "mode", "cols", "rows"}
RESERVED_ENV = {"PATH", "HOME", "SHELL", "TERM", "PWD", "USER", "LOGNAME", "IFS", "ENV", "BASH_ENV", "VIRTUAL_ENV"}
MAX_TERMINAL_READ = 65536
MAX_TERMINAL_WRITE = 4096


def terminal_size(params):
    cols, rows = params["cols"], params["rows"]
    if type(cols) is not int or type(rows) is not int or not 2 <= cols <= 1000 or not 1 <= rows <= 500:
        raise ValueError
    return struct.pack("HHHH", rows, cols, 0, 0)


def runtime_text(value):
    return isinstance(value, str) and "\0" not in value and len(value.encode()) <= 4096


ROS_ROOT = Path("/opt/ros")
# The root filesystem owner may be unmapped in a user namespace.
ROS_SYSTEM_UIDS = {0, os.stat("/").st_uid}
ROS_MARKERS = "share/ament_index/resource_index/packages"
ROS_PACKAGE = re.compile("[A-Za-z][A-Za-z0-9_-]{0,127}")


class RosRuntimeError(Exception):
    messages = {
        -32040: "ROS 2 distribution unavailable. Check the device installation under /opt/ros.",
        -32041: "ROS 2 overlay missing or invalid. Deploy a merged install with an ament package index.",
        -32042: "ROS 2 provider release unavailable or changed. Verify the provider deployment.",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


def ros_overlay_path(path):
    remote_parts(path)
    if path.startswith("~") or any(c in "*?[]{}" for c in path):
        raise ValueError


def ros_params(params):
    ros = params["ros2"]
    if (not isinstance(ros, dict) or ros.keys() - {"domainId", "overlay", "provider"} != {"distribution"}
            or not isinstance(ros["distribution"], str) or not re.fullmatch("[a-z][a-z0-9_]{0,31}", ros["distribution"])
            or type(ros.get("domainId", 0)) is not int or not 0 <= ros.get("domainId", 0) <= 232):
        raise ValueError
    if "overlay" in ros:
        ros_overlay_path(ros["overlay"])
    if "provider" in ros:
        provider = ros["provider"]
        if (not isinstance(provider, dict) or provider.keys() != PROJECT_TARGET | {"releaseId", "overlay"}
                or provider["projectId"] == params["projectId"]
                or not isinstance(provider["releaseId"], str) or not SHA256.fullmatch(provider["releaseId"])):
            raise ValueError
        project_target(provider)
        project_destination(provider)
        ros_overlay_path(provider["overlay"])


def process_params(params):
    if not isinstance(params, dict) or params.get("mode") not in ("run", "debug", "shell"):
        raise ValueError
    shell = params["mode"] == "shell"
    optional = {"pythonEnvironment", "ros2"}
    if shell:
        optional.add("shellPrompt")
    if (params.keys() - optional != (PROCESS_KEYS if shell else PROCESS_KEYS | {"runtime"})
            or not isinstance(params["releaseId"], str) or not SHA256.fullmatch(params["releaseId"])):
        raise ValueError
    project_target(params)
    terminal_size(params)
    if "pythonEnvironment" in params:
        environment_spec(params["pythonEnvironment"])
    if "ros2" in params:
        ros_params(params)
    if shell:
        if "shellPrompt" in params:
            prompt = params["shellPrompt"]
            if (not isinstance(prompt, dict) or prompt.keys() != {"host", "project"}
                    or not isinstance(prompt["host"], str) or not re.fullmatch(r"[A-Za-z0-9_.@:-]{1,518}", prompt["host"])
                    or not runtime_text(prompt["project"]) or not prompt["project"].strip()
                    or re.search(r"[\x00-\x1f\x7f]", prompt["project"])):
                raise ValueError
        return
    runtime = params["runtime"]
    if (not isinstance(runtime, dict) or runtime.keys() - {"cwd"} != {"type", "entry", "args", "env"}
            or runtime["type"] not in ("python", "binary")
            or ((params["mode"] == "debug" or "pythonEnvironment" in params) and runtime["type"] != "python")
            or not isinstance(runtime["args"], list) or len(runtime["args"]) > 128
            or not all(map(runtime_text, runtime["args"]))
            or not isinstance(runtime["env"], dict) or len(runtime["env"]) > 64):
        raise ValueError
    project_parts(runtime["entry"])
    if "cwd" in runtime:
        project_parts(runtime["cwd"])
    for name, value in runtime["env"].items():
        if (not re.fullmatch("[A-Z_][A-Z0-9_]{0,63}", name)
                or ("ros2" in params and (name.startswith(("ROS_", "AMENT_", "COLCON_")) or name == "CMAKE_PREFIX_PATH"))
                or name in RESERVED_ENV or name.startswith(("PYTHON", "LD_")) or not runtime_text(value)):
            raise ValueError


def process_directory(stack, params, create):
    home = os.open(os.environ["HOME"], DIR_FLAGS)
    stack.callback(os.close, home)
    parent = home
    for index, part in enumerate((".jetanvil", "processes", params["projectId"], params["environment"])):
        parent = directory(stack, parent, part, create)
        if parent is None:
            return None
        if index == 2:
            try:
                fcntl.flock(parent, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ProjectBusy from exc
    return parent


def lock_process(stack, params):
    """One application or debugger for this account's UUID and environment, across directories."""
    parent = process_directory(stack, params, True)
    try:
        fcntl.flock(parent, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return parent
    except BlockingIOError:
        raise ProjectBusy


def process_busy(stack, params):
    """Observe the account's application lock without competing with an incoming launch."""
    folder = process_directory(stack, params, False)
    if folder is None:
        return False
    info = os.fstat(folder)
    # Linux exposes flock owners in this PID namespace. Only match the device
    # and inode of our pinned private directory, never return a process list.
    key = f"{os.major(info.st_dev):02x}:{os.minor(info.st_dev):02x}:{info.st_ino}".encode()
    with open("/proc/locks", "rb") as locks:
        for line in locks:
            fields = line.split()
            if (len(fields) >= 6 and fields[1:4] == [b"FLOCK", b"ADVISORY", b"WRITE"]
                    and fields[5] == key):
                return True
    return False


def inspect_project(params):
    """Report just the active release and integrity, independently of local files or approvals."""
    with ExitStack() as stack:
        try:
            root, releases = project_root(stack, params, False)
            release_id = current_project(root)
            saved, source = project_release(stack, releases, release_id, params)
            files = saved.get("files", [])
        except (OSError, ValueError) as exc:
            raise ProjectDestinationError from exc
        integrity = "missing"
        if release_id is not None:
            identities = {item["path"]: project_content(source, item) for item in files}
            verified = (None not in identities.values()
                        and project_tree(source, files, identities, outputs=True))
            integrity = "verified" if verified else "changed"
            versions = recheck_project(stack, params, root, releases, release_id)
            _, active = project_release(stack, versions, release_id, params)
            if not os.path.sameopenfile(active, source):
                raise ProjectBusy
        nodes = release_nodes(source, saved) if integrity == "verified" else {}
        return {**params, "releaseId": release_id, "integrity": integrity, "files": len(files),
                "bytes": sum(item["size"] for item in files), "busy": process_busy(stack, params), **nodes}


def ros_distribution(name):
    """Only the fixed system underlay is trusted. Never source a setup script or user profile."""
    prefix = ROS_ROOT / name
    packages = prefix / ROS_MARKERS
    try:
        if packages.resolve(strict=True) != packages:
            raise ValueError
        path = packages
        while True:
            info = path.stat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid not in ROS_SYSTEM_UIDS or info.st_mode & 0o022:
                raise ValueError
            if path == ROS_ROOT:
                break
            path = path.parent
        with os.scandir(packages) as entries:
            if not any(ROS_PACKAGE.fullmatch(item.name) and item.is_file(follow_symlinks=False) for item in entries):
                raise ValueError
    except (OSError, ValueError, RuntimeError) as exc:
        raise RosRuntimeError(-32040) from exc
    return prefix


def release_path(target, directory_fd, relative=""):
    """Bind host paths to the verified release, never its mutable 'current' symlink."""
    root = Path(os.environ["HOME"]) / target["directory"] / "releases" / target["releaseId"] / "files"
    path = root / relative
    if (os.readlink(f"/proc/self/fd/{directory_fd}") != str(path) or ":" in str(root)
            or any(not c.isprintable() and unicodedata.category(c) != "Zs" for c in str(root))
            or not os.path.samestat(path.lstat(), os.fstat(directory_fd))):
        raise ProjectDestinationError
    return root


def ros_overlay(source, target, paths, overlay):
    marker = f"{overlay}/{ROS_MARKERS}/"
    if not any(path.startswith(marker) and ROS_PACKAGE.fullmatch(path[len(marker):]) for path in paths):
        raise RosRuntimeError(-32041)
    try:
        return release_path(target, source) / overlay
    except ProjectDestinationError as exc:
        raise RosRuntimeError(-32041) from exc


def launch_identities(source, items):
    identities = {}
    for item in items:
        identity = project_content(source, item)
        if identity is None:
            raise ProjectDestinationError
        identities[item["path"]] = identity
    return identities


def pin_release(lifetime, source):
    """Keep the files in use without holding the publication lock across the session."""
    if lifetime is not None:
        fd = os.dup(source)
        lifetime.callback(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)


def ros_provider(stack, target, *, pinned, service, lifetime):
    """Pin just the provider's verified release. Never acquire its process mutex or import its venv."""
    try:
        root, releases = project_root(stack, target, False)
        release = target["releaseId"]
        if not pinned and current_project(root) != release:
            raise ProjectDestinationError
        saved, source = project_release(stack, releases, release, target)
        pin_release(lifetime, source)
        if service and saved.get("binding", {}).get("kind") not in ("source", "locked"):
            raise ProjectDestinationError
        paths = launch_identities(source, saved["files"])
        if (not project_tree(source, saved["files"], paths, outputs=True)
                or (not pinned and current_project(root) != release)):
            raise ProjectDestinationError
        return ros_overlay(source, target, paths, target["overlay"])
    except (ProjectDestinationError, OSError, ValueError, RecursionError) as exc:
        raise RosRuntimeError(-32042) from exc


def ros_environment(stack, params, source, files, *, pinned, service, lifetime):
    ros = params["ros2"]
    prefixes = [ros_distribution(ros["distribution"])]
    if "provider" in ros:
        prefixes.insert(0, ros_provider(stack, ros["provider"], pinned=pinned, service=service, lifetime=lifetime))
    if "overlay" in ros:
        prefixes.insert(0, ros_overlay(source, params, files, ros["overlay"]))
    # Follow merged-install precedence without evaluating generated environment hooks.
    # Include only existing, real directories. Empty path entries would also import the cwd.
    py = f"python{sys.version_info.major}.{sys.version_info.minor}"
    multiarch = sysconfig.get_config_var("MULTIARCH")
    libs = ["lib", "opt/rviz_ogre_vendor/lib"]
    if multiarch:
        libs.append("lib/" + multiarch)
    groups = {"PATH": ["bin"], "LD_LIBRARY_PATH": libs,
              "PYTHONPATH": [f"lib/{py}/site-packages", f"local/lib/{py}/dist-packages",
                             f"lib/{py}/dist-packages", f"local/lib/{py}/site-packages"]}
    paths = os.pathsep.join(map(str, prefixes))
    env = dict(ROS_VERSION="2", ROS_PYTHON_VERSION="3", ROS_DISTRO=ros["distribution"],
               ROS_DOMAIN_ID=str(ros.get("domainId", 0)), AMENT_PREFIX_PATH=paths, COLCON_PREFIX_PATH=paths,
               CMAKE_PREFIX_PATH=paths, PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1")
    for name, folders in groups.items():
        values = []
        for prefix in prefixes:
            for relative in folders:
                path = prefix / relative
                if path.is_dir() and path.resolve(strict=True) == path:
                    values.append(str(path))
        if values:
            env[name] = os.pathsep.join(values)
    return env


def execution_files(stack, params, *, pinned=False, service=False, lifetime=None):
    """Only a previously approved service may keep using a non-current, immutable release."""
    try:
        root, releases = project_root(stack, params, False)
        release_id = params["releaseId"]
        if not pinned and current_project(root) != release_id:
            raise ProjectDestinationError
        saved, source = project_release(stack, releases, release_id, params)
        pin_release(lifetime, source)
        # Check the actual release under the launch lock, even when a client has
        # already verified it. Binary entry points never activate a Python prefix.
        runtime = params.get("runtime", {})
        binding = saved.get("binding", {})
        if binding.get("kind") == "source" and "pythonEnvironment" in params:
            raise ProjectDestinationError
        if (binding.get("kind") == "locked" and runtime.get("type") != "binary"
                and params.get("pythonEnvironment") != binding["pythonEnvironment"]):
            raise ProjectDestinationError
        files = {item["path"]: item for item in saved["files"]}
        identities = launch_identities(source, saved["files"])
        cwd = source
        if "cwd" in runtime:
            if not any(path.startswith(runtime["cwd"] + "/") for path in files):
                raise ProjectDestinationError
            cwd, _ = project_parent(stack, source, runtime["cwd"] + "/_")
        if runtime:
            entry = runtime["entry"]
            if entry not in files:
                raise ProjectDestinationError
            parent, _ = project_parent(stack, source, entry)
            # A caller can be wrong about an older release. Its compiled program must never reach Python.
            if (params.get("pythonEnvironment", {}).get("mode") == "ros2" and files[entry]["executable"]
                    and not python_script(source, entry)):
                raise ProjectDestinationError
        ros = (ros_environment(stack, params, source, files, pinned=pinned, service=service, lifetime=lifetime)
               if "ros2" in params else {})
        if (not project_tree(source, files.values(), identities, outputs=True)
                or (not pinned and current_project(root) != release_id)):
            raise ProjectDestinationError
        if not runtime:
            return ["/bin/bash", "--noprofile", "--norc", "-i"], cwd, (), ros
        # Workers and shell wrappers reopen __file__ or $0 without inheriting
        # our descriptors. Never resolve the movable "current" shortcut.
        filename = release_path(params, parent, os.path.dirname(entry)) / entry
        if project_identity(filename.lstat()) != identities[entry]:
            raise ProjectDestinationError
        if runtime["type"] == "python":
            command = ["/usr/bin/python3", "-B", "-u"]
            if params["mode"] == "debug":
                command.extend(["-m", "pdb"])
            return [*command, str(filename), *runtime["args"]], cwd, (), ros
        if not files[entry]["executable"]:
            raise ProjectDestinationError
        return [str(filename), *runtime["args"]], cwd, (), ros
    except (ValueError, OSError, RecursionError) as exc:
        raise ProjectDestinationError from exc


# Only inspect the native glibc ABI. Never take a loader path or command from a project.
SYSTEM_LOADERS = {
    "x86_64": (62, "/lib64/ld-linux-x86-64.so.2", "x86-64", "amd64"),
    "aarch64": (183, "/lib/ld-linux-aarch64.so.1", "AArch64", "arm64"),
}
LIBRARY_TOKEN = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,126}")


def binary_headers(fd, machine, loader):
    """Read only the load map, interpreter, dynamic tags and strings of a native ELF64."""
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_size < 64:
        return None

    def read(offset, size):
        if size > 1024 * 1024 or offset + size > info.st_size:
            raise ValueError
        result = os.pread(fd, size, offset)
        if len(result) != size:
            raise ValueError
        return result

    head = read(0, 64)
    if head[:7] != b"\x7fELF\x02\x01\x01" or struct.unpack_from("<HH", head, 16) not in ((2, machine), (3, machine)):
        return None
    start, = struct.unpack_from("<Q", head, 32)
    size, count = struct.unpack_from("<HH", head, 54)
    if size != 56 or not 1 <= count <= 128:
        return None
    loads = []
    dynamic = interpreter = None
    for kind, _, offset, address, _, length, _, _ in struct.iter_unpack("<IIQQQQQQ", read(start, size * count)):
        if kind == 1:
            loads.append((address, offset, length))
        elif kind == 2:
            if dynamic or not length or length > 65536 or length % 16:
                return None
            dynamic = offset, address, length
        elif kind == 3:
            if interpreter or length > 256 or read(offset, length) != loader.encode() + b"\0":
                return None
            interpreter = loader
    if not dynamic or not interpreter:
        return None

    def file_offset(address, length):
        # The loader uses virtual addresses. Reject ambiguous or inconsistent mappings.
        found, = (offset + address - base for base, offset, size in loads
                  if base <= address and address + length <= base + size)
        return found

    offset, address, length = dynamic
    if file_offset(address, length) != offset:
        return None
    values = {}
    needed = []
    for tag, value in struct.iter_unpack("<qQ", read(offset, length)):
        if tag == 0:
            break
        if tag in (0x6ffffefb, 0x6ffffefc):  # DT_DEPAUDIT / DT_AUDIT can run hooks even in trace mode.
            return None
        if tag == 1:
            needed.append(value)
        if tag in (5, 10, 15, 29):
            if tag in values:
                return None
            values[tag] = value
    else:
        return None
    if not 0 < len(needed) <= 256 or not values.get(10) or 5 not in values:
        return None
    # Large C++ programs export megabytes of strings. Read only the requested names.
    size = values[10]
    base = file_offset(values[5], size)
    if base + size > info.st_size:
        return None

    def name(index):
        if index >= size:
            raise ValueError
        raw = read(base + index, min(size - index, 4096))
        return raw[:raw.index(b"\0")].decode("utf-8")

    search = values.get(29, values.get(15))  # RUNPATH supersedes RPATH.
    return [name(index) for index in needed], name(search) if search is not None else None


def static_libraries(path, cwd, search, abi, needed, runpath):
    """File-only deployment. No loader, shell, project code or execution of the entry."""
    cache = query(["/sbin/ldconfig", "-p"])
    available = set()
    names = set(needed)
    for line in cache.splitlines():
        match = re.fullmatch(r"\s+(\S+) \(([^)]*)\) => (/\S+)", line)
        if match and match[1] in names and abi in match[2] and Path(match[3]).is_file():
            available.add(match[1])
    folders = [Path("/lib"), Path("/usr/lib")]
    multi = sysconfig.get_config_var("MULTIARCH")
    if multi:
        folders += [folder / multi for folder in folders]
    for value in (search, runpath):
        if value is None:
            continue
        for folder in value.split(":"):
            folder = folder.replace("${ORIGIN}", str(path.parent)).replace("$ORIGIN", str(path.parent))
            if "$" in folder or len(folders) >= 64:
                return None
            folders.append(cwd / folder)
    return [n for n in needed if LIBRARY_TOKEN.fullmatch(n) and n not in available
            and not any((folder / n).is_file() for folder in folders)]


def launch_libraries(path, cwd, search, loader):
    """Only after execution approval. Query the system loader, including transitive requirements."""
    env = {"LC_ALL": "C", "LD_TRACE_LOADED_OBJECTS": "1", "GLIBC_TUNABLES": "glibc.rtld.dynamic_sort=1"}
    if search:
        env["LD_LIBRARY_PATH"] = search
    # Missing libraries and version errors can both return zero, on different streams.
    raw = query([loader, str(path)], limit=128 * 1024, env=env, cwd=cwd, merge_errors=True)
    missing = re.findall(r"^\t(\S+) => not found$", raw, re.M)
    versions = re.findall(r": version \x60([^'\n]+)' not found \(required by [^\n]+\)$", raw, re.M)
    return missing, versions


def library_report(path, cwd, ros, *, launch):
    """Return only bounded identifiers. Inconclusive and unsupported probes are not success claims."""
    abi = SYSTEM_LOADERS.get(os.uname().machine)
    if not abi:
        return None
    machine, loader, label, arch = abi
    try:
        with ExitStack() as stack:
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
            stack.callback(os.close, fd)
            headers = binary_headers(fd, machine, loader)
            if headers is None or project_identity(os.fstat(fd)) != project_identity(os.lstat(path)):
                return None
            path = Path(path).resolve(strict=True)
            folder = Path(f"/proc/self/fd/{cwd}")
            search = ros.get("LD_LIBRARY_PATH")
            if launch:
                missing, versions = launch_libraries(path, folder, search, loader)
            else:
                missing = static_libraries(path, folder, search, label, *headers)
                if missing is None:
                    return None
                versions = []
    except (OSError, ValueError, subprocess.TimeoutExpired, RuntimeError):
        return None

    def tokens(values):
        return list(dict.fromkeys(item for item in values if LIBRARY_TOKEN.fullmatch(item)))[:16]

    missing, versions = tokens(missing), tokens(versions)
    if not missing and not versions:
        return None
    suggestions = []
    # Do not infer an installable package from a SONAME alone, or substitute a different ABI.
    names = ["libjsoncpp" + match[1] for item in missing
             if (match := re.fullmatch(r"libjsoncpp\.so\.([0-9]{1,4})", item))]
    if names:
        with suppress(AptError, ValueError, OSError, subprocess.TimeoutExpired):
            candidates = apt_candidates([{"name": name} for name in names], arch)
            suggestions = [name for name in names if candidates.get(name)]
    return {"missing": missing, "versions": versions, "packages": suggestions}


def project_libraries(params):
    if not isinstance(params, dict) or params.keys() != {"request", "check"} or params["check"] not in ("files", "launch"):
        raise ValueError
    request = params["request"]
    process_params(request)
    if request["mode"] != "run" or request["runtime"]["type"] != "binary":
        raise ValueError
    # Verify and pin this exact release without competing for the running process's lock.
    with ExitStack() as stack:
        command, cwd, _, ros = execution_files(stack, request, lifetime=stack)
        return library_report(command[0], cwd, ros, launch=params["check"] == "launch")


class NativeLibraryError(Exception):
    pass


def controlling_terminal():
    # Popen creates a new session before this hook, with the slave already on fd 0.
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def process_children_file():
    return Path(f"/proc/self/task/{os.getpid()}/children")


def has_children():
    # WNOWAIT leaves the leader's exit status for Popen.poll(). A None result
    # means there are live children but none has exited yet.
    try:
        os.waitid(os.P_ALL, 0, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    except ChildProcessError:
        return False
    return True


def child_pids(children, child):
    if children is not None:
        return [int(pid) for pid in children.read_bytes().split()]
    # Some Tegra kernels omit CONFIG_PROC_CHILDREN. Only scan on teardown,
    # using PPid as a hint. stop_children still verifies ownership via waitpid.
    parent = str(os.getpid()).encode()
    pids = set() if child.returncode is not None else {child.pid}
    with os.scandir("/proc") as entries:
        for entry in entries:
            if not entry.name.isdecimal() or int(entry.name) <= 0:
                continue
            try:
                # The comm field can contain spaces, newlines and ')' itself.
                fields = (Path(entry.path) / "stat").read_bytes().rpartition(b")")[2].split(None, 2)
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
            if len(fields) == 3 and fields[1] == parent:
                pids.add(int(entry.name))
    return pids


def supervise_children():
    # One runner per PTY or debugger. Adopt orphaned descendants, including shell jobs in
    # other process groups, rather than signaling an arbitrary PID or session.
    import ctypes
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError
    children = process_children_file()
    try:
        busy = bool(children.read_bytes().strip())
    except FileNotFoundError:
        children = None
        busy = has_children()
    if busy:
        raise ProjectBusy
    return children


def stop_children(child, children, *, grace=0.25):
    """Only reap children of this dedicated runner. Never use a PID supplied by an RPC."""
    start = time.monotonic()
    notified = set()
    while True:
        child.poll()
        pids = child_pids(children, child)
        # A parent can exit while /proc is being read. Recheck for adopted
        # descendants before assuming the child set is empty.
        if not pids and not has_children():
            return
        elapsed = time.monotonic() - start
        for pid in pids:
            with suppress(ChildProcessError, ProcessLookupError):
                # We are the sole waiter. An unreaped child cannot have its PID
                # recycled between this parent check and the signal.
                if pid == child.pid:
                    if child.poll() is not None:
                        continue
                elif os.waitpid(pid, os.WNOHANG)[0]:
                    continue
                if elapsed >= grace:
                    os.kill(pid, signal.SIGKILL)
                elif pid not in notified:
                    os.kill(pid, signal.SIGTERM)
                    notified.add(pid)
        if elapsed > grace + 1.25:
            raise TimeoutError
        time.sleep(0.01)


def disconnect_terminal(signum, frame):
    # Unwind main() just as on EOF if the SSH server terminates this channel.
    raise SystemExit(0)


def process_environment(params, command, ros):
    # Unlike -B, this also covers child interpreters and the project shell.
    env = {"HOME": os.environ["HOME"], "LC_ALL": "C.UTF-8", "TERM": "xterm-256color",
           "PYTHONDONTWRITEBYTECODE": "1",
           "PATH": "/usr/local/bin:/usr/bin:/bin", "SHELL": "/bin/bash", "HISTFILE": "/dev/null",
           **params.get("runtime", {}).get("env", {})}
    if params["mode"] == "shell" and "shellPrompt" in params:
        # Bash expands PS1. Allow only literal label characters, leaving the user,
        # working directory and privilege marker to Bash on every redraw.
        prompt = params["shellPrompt"]
        device = prompt["host"].rsplit("@", 1)[-1]
        name = re.sub(r"[^\w .+@-]", "_", prompt["project"].strip())
        if len(name) > 64:
            name = name[:63] + "…"
        # The physical release stays pinned across deployments. Pass the prefix
        # as data, never as shell syntax, and show paths relative to that root.
        env["JETANVIL_RELEASE_ROOT"] = str(Path(env["HOME"]) / params["directory"] /
                                           "releases" / params["releaseId"] / "files")
        env["PS1"] = (f"[{device} | {name} · {params['environment']}] "
                      + r'\u:${PWD/#"$JETANVIL_RELEASE_ROOT"/.}\n\$ ')
    if ros:
        if "PATH" in ros:
            ros["PATH"] += os.pathsep + env["PATH"]
        env.update(ros)
    if "pythonEnvironment" in params:
        state = python_environment(params, params["pythonEnvironment"])
        if state["status"] != "ready":
            raise PythonEnvironmentError(-32022)
        root = state["directory"]
        env.update(VIRTUAL_ENV=root, PATH=root + "/bin:" + env["PATH"],
                   PYTHONNOUSERSITE="1", PIP_REQUIRE_VIRTUALENV="1")
        if params["mode"] != "shell":
            command[0] = root + "/bin/python"
    return env


class SupervisedProcess:
    def close(self):
        # Give cleanup its bounded grace period even on a second hangup.
        with ExitStack() as signals:
            for sig in (signal.SIGHUP, signal.SIGTERM):
                previous = signal.signal(sig, signal.SIG_IGN)
                signals.callback(signal.signal, sig, previous)
            self.stack.close()


class TerminalProcess(SupervisedProcess):
    """One authenticated channel owns one PTY, one lock and an opaque session token."""

    def __init__(self, params):
        process_params(params)
        self.mode = params["mode"]
        self.session_id = secrets.token_hex(16)
        self.stack = ExitStack()
        with self.stack, ExitStack() as pins:
            command, cwd, inherit, ros = execution_files(pins, params, lifetime=self.stack)
            if params["mode"] != "shell":
                lock_process(self.stack, params)
            self.children = supervise_children()
            master, slave = os.openpty()
            self.master = master
            self.stack.callback(os.close, master)
            pins.callback(os.close, slave)
            fcntl.ioctl(slave, termios.TIOCSWINSZ, terminal_size(params))
            os.set_blocking(master, False)
            env = process_environment(params, command, ros)
            if self.mode == "run":
                # Set after project and ROS variables. The SDK checks this ancestor's peer credentials.
                env["JETANVIL_VIZ_RUNNER_PID"] = str(os.getpid())
            self.child = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave,
                                          cwd=f"/proc/self/fd/{cwd}", env=env, pass_fds=inherit,
                                          start_new_session=True, preexec_fn=controlling_terminal)
            self.stack.callback(stop_children, self.child, self.children)
            self.stack = self.stack.pop_all()

    def poll(self, params):
        if params.keys() - {"sessionId", "input", "cols", "rows"} or ("cols" in params) != ("rows" in params):
            raise ValueError
        data = decoded_chunk(params["input"]) if "input" in params else b""
        if len(data) > MAX_TERMINAL_WRITE:
            raise ValueError
        size = terminal_size(params) if "cols" in params else None
        code = self.child.poll()
        accepted = 0
        if code is not None:
            # An inherited slave left open by a background writer must not
            # keep this session alive indefinitely after the leader exits.
            stop_children(self.child, self.children)
        else:
            try:
                if size:
                    fcntl.ioctl(self.master, termios.TIOCSWINSZ, size)
                if data:
                    accepted = os.write(self.master, data)
            except OSError as exc:
                if exc.errno not in (errno.EIO, errno.EAGAIN):
                    raise
        output = bytearray()
        while len(output) < MAX_TERMINAL_READ:
            try:
                part = os.read(self.master, MAX_TERMINAL_READ - len(output))
            except OSError as exc:
                if exc.errno not in (errno.EIO, errno.EAGAIN):
                    raise
                break
            if not part:
                break
            output.extend(part)
        result = {"sessionId": self.session_id, "status": "running", "accepted": accepted,
                  "output": base64.b64encode(output).decode("ascii")}
        # The leader may already have exited with a full PTY buffer. Drain all
        # queued output before reporting its exit and retiring this connection.
        if code is not None and len(output) < MAX_TERMINAL_READ:
            result.update(status="exited", exitCode=code)
        return result


class DebugAdapterError(Exception):
    messages = {
        -32055: "debugpy is unavailable. Check or install debugpy in Remote processes.",
        -32056: "LLVM debugger unavailable. Install lldb-dap or lldb-vscode on the SSH host.",
        -32057: "The debug adapter could not start or its channel was interrupted.",
        -32062: "The offline debugpy wheel is missing or invalid. Check ~/.jetanvil/wheels.",
        -32063: "Could not download and verify debugpy from PyPI. Check the SSH host network.",
        -32064: "Could not verify or load the private debugpy installation. Check access and free space.",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


MAX_DEBUG_CHUNK = 65536
LLDB_ADAPTERS = tuple(f"/usr/bin/{name}{suffix}"
                      for name in ("lldb-dap", "lldb-vscode")
                      for suffix in ("", *(f"-{major}" for major in range(22, 13, -1))))

# The universal wheel is a tool owned by this SSH user. Never install it into
# a system or project interpreter. Pin the exact bytes for both source choices.
DEBUGPY_WHEEL = "debugpy-1.8.20-py2.py3-none-any.whl"
DEBUGPY_PATH = "/packages/e0/c3/7f67dea8ccf8fdcb9c99033bbe3e90b9e7395415843accb81428c441be2d/" + DEBUGPY_WHEEL
DEBUGPY_BYTES = 5337658
DEBUGPY_SHA256 = "5be9bed9ae3be00665a06acaa48f8329d2b9632f15fd09f6a9a8c8d9907e54d7"


def debugpy_valid(data):
    return data is not None and len(data) == DEBUGPY_BYTES and hashlib.sha256(data).hexdigest() == DEBUGPY_SHA256


def debugpy_download():
    from http import client

    # A single pinned HTTPS request, without redirects, proxies or credentials.
    connection = None
    try:
        connection = client.HTTPSConnection("files.pythonhosted.org", timeout=15)
        connection.request("GET", DEBUGPY_PATH)
        with connection.getresponse() as response:
            if response.status != 200 or response.length != DEBUGPY_BYTES:
                raise DebugAdapterError(-32063)
            data = response.read(DEBUGPY_BYTES + 1)
            if not debugpy_valid(data):
                raise DebugAdapterError(-32063)
            return data
    except (OSError, ValueError, AttributeError, client.HTTPException) as exc:
        raise DebugAdapterError(-32063) from exc
    finally:
        if connection is not None:
            connection.close()


def debugpy_file(folder, *, private):
    """Return None for missing, empty bytes for damaged, or the verified wheel."""
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_NOCTTY
    try:
        fd = os.open(DEBUGPY_WHEEL, flags, dir_fd=folder)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
            raise ValueError
        if info.st_size != DEBUGPY_BYTES or (private and stat.S_IMODE(info.st_mode) != 0o600):
            return b""
        with os.fdopen(fd, "rb", closefd=False) as stream:
            data = stream.read(DEBUGPY_BYTES + 1)
        return data if debugpy_valid(data) else b""
    finally:
        os.close(fd)


def debugpy_offline(base):
    try:
        with ExitStack() as stack:
            folder = os.open("wheels", DIR_FLAGS, dir_fd=base)
            stack.callback(os.close, folder)
            if os.fstat(folder).st_uid != os.geteuid():
                raise ValueError
            data = debugpy_file(folder, private=False)
            if not data:
                raise ValueError
            return data
    except (OSError, ValueError) as exc:
        raise DebugAdapterError(-32062) from exc


def debugpy_private(stack, python, env, *, inspect=False, source=None):
    """Inspect an immutable wheel or stage a verified copy for a single debug session."""
    from zipfile import BadZipFile, ZipFile

    try:
        home, parent = environment_home(stack)
        base = directory(stack, parent, ".jetanvil", source is not None)
        tools = directory(stack, base, "tools", source is not None) if base is not None else None
        data = debugpy_file(tools, private=True) if tools is not None else None
        cached = bool(data)
        if inspect:
            return "ready" if cached else ("missing" if data is None else "damaged")
        if not cached:
            if source is None:
                raise DebugAdapterError(-32055 if data is None else -32064)
            # Let an interrupted install unwind the private extraction directory.
            for sig in (signal.SIGHUP, signal.SIGTERM):
                stack.callback(signal.signal, sig, signal.signal(sig, disconnect_terminal))
            check = environment_guard(True)
            data = debugpy_offline(base) if source == "wheelhouse" else debugpy_download()
            check()

        # The adapter needs real filesystem paths for its launcher and vendored
        # modules. Only expand pinned bytes, never reuse an extracted directory.
        stage = stack.enter_context(tempfile.TemporaryDirectory(prefix=".jetanvil-debugpy-", dir=home))
        with ZipFile(io.BytesIO(data)) as archive:
            archive.extractall(stage)
        command = [python, "-I", "-B", "-c"]
        prefix = "import sys; sys.path.insert(0, sys.argv.pop(1)); "
        subprocess.run([*command, prefix + "import debugpy.adapter.__main__", stage], env=env, cwd="/",
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       check=True, timeout=5)
        if not cached:
            check()
            atomic_write(tools, DEBUGPY_WHEEL, data)
        return [*command, prefix + "import runpy; runpy.run_module('debugpy.adapter', run_name='__main__')", stage]
    except (OSError, ValueError, BadZipFile, RuntimeError, subprocess.SubprocessError) as exc:
        raise DebugAdapterError(-32064) from exc


def debug_command(python, env):
    """Select an installed adapter without consulting project files, shell or PATH."""
    if python:
        command = [python, "-I", "-B"]
        try:
            # Probe with exactly the adapter's interpreter and isolation flags.
            subprocess.run([*command, "-c", "import debugpy.adapter.__main__"], env=env, cwd="/",
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           check=True, timeout=5)
        except (OSError, subprocess.SubprocessError) as exc:
            raise DebugAdapterError(-32055) from exc
        return [*command, "-m", "debugpy.adapter"]
    system_uids = {0, os.stat("/").st_uid}
    for path in LLDB_ADAPTERS:
        try:
            info = os.stat(path)
        except OSError:
            continue
        if (stat.S_ISREG(info.st_mode) and info.st_uid in system_uids
                and not info.st_mode & 0o022 and os.access(path, os.X_OK)):
            return [path]
    raise DebugAdapterError(-32056)


def debug_params(params):
    process_params(params)
    if params["mode"] != "run" or any(
            key.startswith(("DEBUGPY", "PYDEVD", "LLDB")) for key in params["runtime"]["env"]):
        raise ValueError


def debugpy_request(method, params):
    source = None
    if method == DEBUGPY_INSTALL:
        if not isinstance(params, dict) or params.get("source") not in ("wheelhouse", "pypi"):
            raise ValueError
        params = params.copy()
        source = params.pop("source")
    debug_params(params)
    if params["runtime"]["type"] != "python":
        raise ValueError

    # Validate the same release, Python environment and ROS overlay used by
    # DebugProcess. A check never takes the application lock or runs the entry.
    with ExitStack() as stack:
        command, _, _, ros = execution_files(stack, params)
        try:
            env = process_environment(params, command, ros)
        except PythonEnvironmentError as exc:
            if exc.code == -32022:
                return {"status": "environment-missing", "provider": None}
            raise
        try:
            debug_command(command[0], env)
            return {"status": "ready", "provider": "interpreter"}
        except DebugAdapterError as exc:
            if exc.code != -32055:
                raise
        if source is None:
            status = debugpy_private(stack, command[0], env, inspect=True)
            return {"status": status, "provider": "private" if status == "ready" else None}
        debugpy_private(stack, command[0], env, source=source)
        return {"status": "ready", "provider": "private"}


class DebugProcess(SupervisedProcess):
    """A single SSH connection owns the adapter, debuggee descendants and application lock."""

    def __init__(self, params):
        debug_params(params)
        self.session_id = secrets.token_hex(16)
        self.closed_at = None
        self.stack = ExitStack()
        with self.stack, ExitStack() as pins:
            command, cwd, _, ros = execution_files(pins, params, lifetime=self.stack)
            root = release_path(params, cwd, params["runtime"].get("cwd", ""))
            lock_process(self.stack, params)
            env = process_environment(params, command, ros)
            python = command[0] if params["runtime"]["type"] == "python" else None
            self.details = {"root": str(root), "adapter": "debugpy" if python else "lldb"}
            if python:
                self.details["python"] = python
            self.children = supervise_children()
            try:
                adapter = debug_command(python, env)
            except DebugAdapterError as exc:
                if exc.code != -32055:
                    raise
                adapter = debugpy_private(self.stack, python, env)
            try:
                # Keep the adapter outside the project. The extension explicitly sets
                # the verified program and working directory in its DAP launch request.
                self.child = subprocess.Popen(adapter, cwd="/", env=env, start_new_session=True, bufsize=0,
                                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                              stderr=subprocess.DEVNULL)
                self.stack.callback(self.child.stdin.close)
                self.stack.callback(self.child.stdout.close)
                self.stack.callback(stop_children, self.child, self.children)
                os.set_blocking(self.child.stdin.fileno(), False)
                os.set_blocking(self.child.stdout.fileno(), False)
            except (OSError, subprocess.SubprocessError) as exc:
                raise DebugAdapterError(-32057) from exc
            self.stack = self.stack.pop_all()

    def poll(self, params):
        if params.keys() - {"sessionId", "input"}:
            raise ValueError
        data = decoded_chunk(params["input"]) if "input" in params else b""
        if len(data) > MAX_DEBUG_CHUNK:
            raise ValueError
        accepted = 0
        code = self.child.poll()
        output = bytearray()
        try:
            if code is not None:
                stop_children(self.child, self.children)
            elif data:
                # A busy pipe can accept a prefix or nothing. The controller retains
                # the suffix and drains replies even during a large request.
                try:
                    accepted = os.write(self.child.stdin.fileno(), data)
                except BlockingIOError:
                    pass
                except BrokenPipeError:
                    self.closed_at = self.closed_at or time.monotonic()
            with suppress(BlockingIOError):
                while len(output) < MAX_DEBUG_CHUNK:
                    part = os.read(self.child.stdout.fileno(), MAX_DEBUG_CHUNK - len(output))
                    if not part:
                        self.closed_at = self.closed_at or time.monotonic()
                        break
                    output.extend(part)
        except OSError as exc:
            raise DebugAdapterError(-32057) from exc
        # EOF can precede waitpid on a normal exit. Allow the adapter to finish
        # without blocking a poll, but never keep a disconnected process alive.
        if code is None and self.closed_at is not None and time.monotonic() - self.closed_at > 0.5:
            raise DebugAdapterError(-32057)
        result = {"sessionId": self.session_id, "status": "running", "accepted": accepted,
                  "output": base64.b64encode(output).decode("ascii")}
        if code is not None and len(output) < MAX_DEBUG_CHUNK:
            result.update(status="exited", exitCode=code)
        return result


class ServiceError(Exception):
    messages = {
        -32026: "The systemd user manager is unavailable.",
        -32027: "The service is foreign, modified or stale. Refresh the service.",
        -32028: "The service or project is busy or in an incompatible state.",
        -32029: "The systemd operation failed. Refresh the service before retrying.",
        -32030: "The service logs cannot be read.",
        -32031: "Cannot enable lingering for this SSH account. Contact the administrator.",
        -32032: "Service dependency is unavailable, invalid or cyclic. Verify the installed services and refresh.",
        -32033: "Remove dependent services before removing this service or its health checks.",
        -32058: "Workspace verification failed. Check service revisions, dependencies, releases and Python locks.",
        -32059: "Workspace rollback failed. Previous deployments and running services were restored.",
        -32060: "Workspace recovery could not be confirmed. Inspect all services and releases.",
        -32061: "Cannot change the temporary user manager. Recheck the account and active services.",
        -32073: "This project has a background service.",
    }

    def __init__(self, code):
        super().__init__(self.messages[code])
        self.code = code


def service_name(target):
    return "jetanvil-{projectId}-{environment}.service".format(**target)


SERVICE_NAME = re.compile(rf"jetanvil-({PROJECT_ID.pattern})-({PROJECT_ENV.pattern})\.service")
HEARTBEAT_FD = "JETANVIL_HEARTBEAT_FD"


def orchestration_params(params):
    policy = params["orchestration"]
    if not isinstance(policy, dict) or policy.keys() != {"dependsOn", "health"}:
        raise ValueError
    targets = policy["dependsOn"]
    if not isinstance(targets, list) or len(targets) > 16:
        raise ValueError
    seen = {service_name(params)}
    for target in targets:
        if not isinstance(target, dict) or target.keys() != PROJECT_TARGET:
            raise ValueError
        project_target(target)
        project_destination(target)
        unit = service_name(target)
        if unit in seen:
            raise ValueError
        seen.add(unit)
    health = policy["health"]
    if not isinstance(health, dict) or health.get("type") not in ("tcp", "process", "http", "heartbeat"):
        raise ValueError
    limits = {"intervalSeconds": 30, "timeoutSeconds": 120, "retries": 10}
    tokens = {}
    if health["type"] in ("tcp", "http"):
        limits["port"] = 65535
    if health["type"] == "http":
        tokens = {"path": r"(?=.{1,96}\Z)/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*",
                  "jsonField": r"[A-Za-z][A-Za-z0-9_]{0,31}", "expected": r"[A-Za-z0-9_-]{1,32}"}
    if health["type"] == "heartbeat":
        limits["maxAgeSeconds"] = 300
        if HEARTBEAT_FD in params["runtime"]["env"]:
            raise ValueError
    if (health.keys() != {"type", *limits, *tokens}
            or any(type(health[k]) is not int or not 1 <= health[k] <= limit for k, limit in limits.items())
            or any(not isinstance(health[k], str) or not re.fullmatch(pattern, health[k])
                   for k, pattern in tokens.items())):
        raise ValueError


def service_params(method, params):
    keys = {SERVICE_STATUS: set(), SERVICE_INSTALL: {"expected", "releaseId", "runtime", "restart"},
            SERVICE_CONTROL: {"expected", "action"}, SERVICE_LOGS: {"expected"}}
    if method == SERVICE_INSTALL and isinstance(params, dict):
        keys[method].update(params.keys() & {"orchestration", "ros2"})
    if not isinstance(params, dict) or params.keys() != PROJECT_TARGET | keys[method]:
        raise ValueError
    project_target(params)
    project_destination(params)
    if method == SERVICE_INSTALL:
        if params["restart"] not in ("no", "on-failure"):
            raise ValueError
        process_params(service_process(params))
        if "orchestration" in params:
            orchestration_params(params)
    if method == SERVICE_CONTROL and params["action"] not in (
            "start", "stop", "restart", "enable", "disable", "remove", "linger"):
        raise ValueError
    if method != SERVICE_STATUS and not (method == SERVICE_INSTALL and params["expected"] is None):
        if not isinstance(params["expected"], str) or not SHA256.fullmatch(params["expected"]):
            raise ValueError


# The launcher rehashes the retained files and checks its Python environment.
# Give systemctl time for both phases of a restart, plus the manager's reply.
SERVICE_START_SECONDS = 360
SERVICE_STOP_SECONDS = 10
SERVICE_SUPERVISED_SECONDS = 2 * 120 + 10


def user_runtime_directory(parent=Path("/run/user")):
    # An SSH session without pam_systemd can lack XDG_RUNTIME_DIR even when
    # the user's manager is running. Only reconnect to an existing local socket.
    uid = os.geteuid()
    root = parent / str(uid)
    try:
        directory = root.lstat()
        if (directory.st_uid != uid or not stat.S_ISDIR(directory.st_mode)
                or stat.S_IMODE(directory.st_mode) != 0o700 or root.resolve(strict=True) != root):
            return None
        manager = (root / "systemd").lstat()
        if manager.st_uid != uid or not stat.S_ISDIR(manager.st_mode) or manager.st_mode & 0o022:
            return None
        endpoint = (root / "systemd/private").lstat()
        if endpoint.st_uid == uid and stat.S_ISSOCK(endpoint.st_mode):
            return str(root)
    except (OSError, RuntimeError):
        pass
    return None


def service_command(*args, login=False, deadline=None):
    # The user bus is selected by the login session. Never import an executable, a
    # DBus endpoint, a pager or a command line from a project or service request.
    cmd = ["/usr/bin/loginctl" if login else "/usr/bin/systemctl", "--no-ask-password", "--no-pager"]
    if not login:
        cmd.append("--user")
    env = {"LC_ALL": "C.UTF-8", "PATH": "/usr/bin:/bin", "HOME": os.environ["HOME"]}
    for key in ("XDG_RUNTIME_DIR", "XDG_CONFIG_HOME"):
        if key in os.environ:
            env[key] = os.environ[key]
    if not login and not env.get("XDG_RUNTIME_DIR"):
        runtime = user_runtime_directory()
        if runtime:
            env["XDG_RUNTIME_DIR"] = runtime
    failure = -32026 if args[0] == "show" else -32029
    try:
        timeout = 20
        if args[0] in ("start", "restart"):
            timeout += SERVICE_START_SECONDS + SERVICE_SUPERVISED_SECONDS
        if deadline is not None:
            timeout = min(timeout, deadline - time.monotonic())
            if timeout <= 0:
                raise ServiceError(failure)
        result = subprocess.run([*cmd, *args], cwd="/", stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env=env, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ServiceError(failure) from exc
    if result.returncode and not (args[0] == "show" and b"LoadState=not-found" in result.stdout):
        raise ServiceError(failure)
    return result.stdout.decode("utf-8", errors="replace").strip()


# This fallback is for dedicated root-only Jetson images without a login
# manager. Never enable lingering, change PAM, or take over user@0.service.
SESSION_UNIT = "jetanvil-user-session-0.service"
SESSION_DESCRIPTION = "JetAnvil temporary user manager"
SESSION_SECONDS = 25 * 60
SESSION_RUNTIME = Path("/run/user/0")
SESSION_RECEIPT = ".jetanvil-session"


def manager_command(tool, *args, timeout=6):
    env = {"LC_ALL": "C.UTF-8", "PATH": "/usr/bin:/bin", "HOME": "/root", "SYSTEMD_COLORS": "0"}
    try:
        options = [] if tool == "systemd-run" else ["--no-pager"]
        result = subprocess.run(["/usr/bin/" + tool, *options, *args], cwd="/", stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ServiceError(-32061) from exc
    if result.returncode and not (args[0] == "show" and b"LoadState=not-found" in result.stdout):
        raise ServiceError(-32061)
    return result.stdout.decode("utf-8", errors="replace").strip()


def manager_properties(unit):
    names = "LoadState,ActiveState,Description,InvocationID,Transient,MainPID,ActiveEnterTimestampMonotonic"
    text = manager_command("systemctl", "show", "--property=" + names, unit)
    return dict(line.split("=", 1) for line in text.splitlines() if "=" in line)


def session_identity(props):
    invocation = props.get("InvocationID", "")
    pid = int(props.get("MainPID", "0"))
    if (props.get("ActiveState") != "active" or props.get("Transient") != "yes"
            or props.get("Description") != SESSION_DESCRIPTION or not PROJECT_KEY.fullmatch(invocation)
            or pid <= 1 or not os.path.samefile(f"/proc/{pid}/exe", "/usr/lib/systemd/systemd")
            or user_runtime_directory() != str(SESSION_RUNTIME)):
        raise ServiceError(-32061)
    return invocation


def session_guard():
    if (manager_properties("user@0.service").get("ActiveState") != "inactive"
            or os.path.lexists("/var/lib/systemd/linger/root")
            or manager_command("loginctl", "list-sessions", "--no-legend")):
        return "occupied"
    return None


def session_view(state, reason, change=None, token=None, seconds=None):
    return {"state": state, "reason": reason, "change": change, "token": token, "remainingSeconds": seconds}


def inspect_user_manager():
    try:
        service_command("show", "--property=ActiveState", "basic.target")
        available = True
    except ServiceError:
        available = False
    if (os.geteuid() != 0 or os.uname().machine != "aarch64" or not optional("/etc/nv_tegra_release")
            or os.environ.get("HOME") != "/root" or os.environ.get("XDG_RUNTIME_DIR") not in (None, "", "/run/user/0")):
        return session_view("available", "standard") if available else session_view("blocked", "unsupported")
    try:
        props = manager_properties(SESSION_UNIT)
        if props.get("LoadState") == "not-found":
            if available:
                return session_view("available", "standard")
            if (session_guard() or os.path.lexists(SESSION_RUNTIME)
                    or manager_properties("user-runtime-dir@0.service").get("ActiveState") != "inactive"):
                return session_view("blocked", "occupied")
            boot = optional("/proc/sys/kernel/random/boot_id").strip().replace("-", "")
            if not PROJECT_KEY.fullmatch(boot) or not os.access("/usr/bin/systemd-run", os.X_OK):
                return session_view("blocked", "unsupported")
            return session_view("missing", "no-manager", "start", boot)
        # A matching name is not proof of ownership. Check the transient unit,
        # executable, live private manager socket and the receipt for this boot.
        token = session_identity(props)
        folder = os.open(SESSION_RUNTIME, DIR_FLAGS)
        try:
            if workspace_file(folder, SESSION_RECEIPT, 32) != token.encode():
                return session_view("blocked", "foreign")
        finally:
            os.close(folder)
        elapsed = time.monotonic() - int(props["ActiveEnterTimestampMonotonic"]) / 1_000_000
        seconds = max(0, min(SESSION_SECONDS, int(SESSION_SECONDS - elapsed)))
        reason = session_guard()
        if not reason:
            busy = service_command("list-units", "--type=service,scope", "--state=running,activating,deactivating",
                                   "--no-legend", "--plain")
            # The user manager itself always occupies init.scope on systemd 255.
            # Every application service or additional scope still blocks early shutdown.
            if any(line.split()[0] != "init.scope" for line in busy.splitlines() if line.strip()):
                reason = "busy"
        return session_view("temporary", reason or "temporary", None if reason else "stop", token, seconds)
    except (OSError, KeyError, ValueError, ServiceError):
        return session_view("blocked", "unverified")


def start_user_manager():
    # Boot basic.target explicitly. Do not start the account's default target
    # or implicitly enable its application services during a temporary session.
    manager_command("systemd-run", "--unit=" + SESSION_UNIT, "--description=" + SESSION_DESCRIPTION,
                    "--collect", "--property=Requires=user-runtime-dir@0.service",
                    "--property=After=user-runtime-dir@0.service", "--property=Type=notify",
                    "--property=Delegate=yes", "--property=DelegateSubgroup=init.scope", "--property=KillMode=mixed",
                    "--property=RuntimeMaxSec=" + str(SESSION_SECONDS), "--property=TimeoutStartSec=15",
                    "--property=TimeoutStopSec=30", "--setenv=XDG_RUNTIME_DIR=/run/user/0",
                    "--setenv=HOME=/root", "--setenv=USER=root", "/usr/lib/systemd/systemd", "--user",
                    "--unit=basic.target", timeout=25)
    invocation = session_identity(manager_properties(SESSION_UNIT))
    # The private runtime directory belongs to this session. The receipt is
    # removed by user-runtime-dir@0 when the last requirement goes away.
    fd = os.open(SESSION_RUNTIME / SESSION_RECEIPT, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(invocation.encode())


def manager_request(method, params):
    if method == SESSION_STATUS:
        if params != {}:
            raise ValueError
        return inspect_user_manager()
    if (not isinstance(params, dict) or params.keys() != {"action", "expected"}
            or params["action"] not in ("start", "stop") or not isinstance(params["expected"], str)
            or not PROJECT_KEY.fullmatch(params["expected"])):
        raise ValueError
    status = inspect_user_manager()
    if status["change"] != params["action"] or status["token"] != params["expected"]:
        raise ServiceError(-32061)
    try:
        if params["action"] == "start":
            start_user_manager()
        else:
            # Do not stop another session which replaced the one inspected.
            if session_identity(manager_properties(SESSION_UNIT)) != params["expected"]:
                raise ServiceError(-32061)
            manager_command("systemctl", "stop", SESSION_UNIT, timeout=40)
    except (OSError, ValueError, KeyError) as exc:
        raise ServiceError(-32061) from exc
    return inspect_user_manager()


def service_linger():
    try:
        value = service_command("show-user", str(os.geteuid()), "--property=Linger", "--value", login=True)
        return {"yes": True, "no": False}.get(value)
    except ServiceError:
        return None


def service_properties(unit, deadline=None):
    fields = ("LoadState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState,MainPID,"
              "NRestarts,ExecMainStartTimestampMonotonic,StatusText")
    options = {} if deadline is None else {"deadline": deadline}
    text = service_command("show", "--property=" + fields, unit, **options)
    result = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
    if not result.get("LoadState"):
        raise ServiceError(-32026)
    return result


def service_unit(launcher, revision, restart, orchestration=None):
    # The ':' prefix disables variable expansion. Double literal '%' specifiers.
    # Runtime arguments and environment values live only in a private receipt.
    script = json.dumps(str(launcher).replace("%", "%%"), ensure_ascii=False)
    # A supervised child must receive SIGTERM only once. In mixed mode the
    # supervisor forwards TERM and reaps children, while systemd still enforces
    # the final timeout on the entire cgroup. Keep existing direct units identical.
    kill_mode = "mixed" if orchestration else "control-group"
    after = ""
    start_seconds = SERVICE_START_SECONDS
    if orchestration:
        start_seconds += 2 * orchestration["health"]["timeoutSeconds"] + 10
        if orchestration["dependsOn"]:
            # Order jobs already requested by the operator. Never pull in or
            # activate an unapproved unit just because a project mentions it.
            after = "After=" + " ".join(map(service_name, orchestration["dependsOn"])) + "\n"
    return f"""# JetAnvil service v1 {revision}
[Unit]
Description=JetAnvil application
{after}StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=notify
ExecStart=:/usr/bin/python3 -I -B -S -u {script} --jetanvil-service {revision}
UMask=0077
Restart={restart}
RestartSec=2
TimeoutStartSec={start_seconds}
TimeoutStopSec={SERVICE_STOP_SECONDS}
KillMode={kill_mode}

[Install]
WantedBy=default.target
""".encode()


def service_data(stack, home, params, create):
    path, parent = home
    for part in (".jetanvil", "services", params["projectId"], params["environment"]):
        parent = directory(stack, parent, part, create)
        if parent is None:
            return None, None
        path = path / part
    return path, parent


def unit_directory(stack, home, create, wants=False):
    # Config directories can be 0755. The receipt and launcher live elsewhere
    # under the stricter 0700 JetAnvil directory tree.
    path = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")
    if not path.is_absolute() or path.resolve() != path or not str(path).isprintable():
        raise ValueError
    path = path / "systemd/user"
    if wants:
        path /= "default.target.wants"
    fd = os.open("/", DIR_FLAGS)
    stack.callback(os.close, fd)
    root_uid = os.fstat(fd).st_uid
    for i, part in enumerate(path.parts[1:]):
        try:
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
        except FileNotFoundError:
            if not create:
                return path, None
            with suppress(FileExistsError):
                os.mkdir(part, 0o700, dir_fd=fd)
            child = os.open(part, DIR_FLAGS, dir_fd=fd)
        fd = child
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        sticky = i == 0 and part == "tmp" and info.st_uid in (0, root_uid) and info.st_mode & stat.S_ISVTX
        if info.st_uid not in (os.geteuid(), 0, root_uid) or (info.st_mode & 0o022 and not sticky):
            raise ValueError
    if info.st_uid != os.geteuid():
        raise ValueError
    return path, fd


def service_receipt(folder, revision):
    raw = workspace_file(folder, revision + ".json", MAX_RESPONSE)
    if not raw or hashlib.sha256(raw).hexdigest() != revision:
        raise ValueError
    data = decode(raw.decode())
    if (not isinstance(data, dict) or data.keys() - {"configHome"} != {"nonce", "request", "launcher", "lockDigest"}
            or not isinstance(data["nonce"], str) or not PROJECT_KEY.fullmatch(data["nonce"])
            or not isinstance(data["launcher"], str) or not SHA256.fullmatch(data["launcher"])
            or (data["lockDigest"] is not None and (not isinstance(data["lockDigest"], str)
                                                   or not SHA256.fullmatch(data["lockDigest"])))):
        raise ValueError
    service_params(SERVICE_INSTALL, data["request"])
    if "orchestration" in data["request"]:
        config = data.get("configHome")
        if not isinstance(config, str) or not config.isprintable() or not Path(config).is_absolute():
            raise ValueError
    elif "configHome" in data:
        raise ValueError
    source = workspace_file(folder, revision + ".py", MAX_RESPONSE)
    if not source or hashlib.sha256(source).hexdigest() != data["launcher"]:
        raise ValueError
    return data


def verified_service_unit(root, path, folder, raw):
    match = re.match(rb"# JetAnvil service v1 ([a-f0-9]{64})\n", raw)
    if not match or folder is None:
        raise ValueError
    revision = match[1].decode()
    data = service_receipt(folder, revision)
    request = data["request"]
    policy = request.get("orchestration")
    if policy and data["configHome"] != str(root.parents[1]):
        raise ValueError
    if raw != service_unit(path / (revision + ".py"), revision, request["restart"], policy):
        raise ValueError
    return revision, data


def service_process(request):
    params = {k: request[k] for k in PROJECT_TARGET | {"releaseId", "runtime"}}
    if "ros2" in request:
        params["ros2"] = request["ros2"]
    params.update(mode="run", cols=80, rows=24)
    return params


def service_plan(stack, request, *, install=False, preflight=False):
    """Bind only a verified current release at install. Restart uses exactly those retained files."""
    params = service_process(request)
    try:
        _, releases = project_root(stack, params, False)
        saved, _ = project_release(stack, releases, params["releaseId"], params)
    except (ValueError, OSError, RecursionError) as exc:
        raise ProjectDestinationError from exc
    binding = saved.get("binding", {})
    if binding.get("kind") not in ("source", "locked"):
        raise ReleaseUnavailable
    if binding["kind"] == "locked":
        if params["runtime"]["type"] == "python":
            params["pythonEnvironment"] = binding["pythonEnvironment"]
        else:
            require_release_environment(saved)
    command, cwd, inherit, ros = execution_files(stack, params, pinned=not install, service=True)
    if (install or preflight) and params["runtime"]["type"] == "binary":
        report = library_report(command[0], cwd, ros, launch=True)
        if report:
            raise NativeLibraryError(report)
    env = process_environment(params, command, ros)
    return command, cwd, inherit, env, binding.get("lockDigest")


SERVICE_LOG = "output.log"
SERVICE_LOG_LIMIT = 1024 * 1024


def service_output(folder):
    flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_NOCTTY
    fd = os.open(SERVICE_LOG, flags, 0o600, dir_fd=folder)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError
        if info.st_size > SERVICE_LOG_LIMIT:
            # Keep the last generation across a restart; never follow an old link.
            os.replace(SERVICE_LOG, SERVICE_LOG + ".1", src_dir_fd=folder, dst_dir_fd=folder)
            original = fd
            fd = os.open(SERVICE_LOG, flags | os.O_EXCL, 0o600, dir_fd=folder)
            os.close(original)
        os.dup2(fd, 1)
        os.dup2(fd, 2)
    finally:
        os.close(fd)


def notify_service(message):
    address = os.environ["NOTIFY_SOCKET"]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as channel:
        channel.settimeout(1)
        channel.sendto(message.encode("ascii"), "\0" + address[1:] if address.startswith("@") else address)


def notify_service_ready():
    notify_service("READY=1")


def service_health(props, revision, interval):
    """Only trust a fresh notification from the installed supervisor's current invocation."""
    active = props["ActiveState"]
    empty = {"state": "stopped", "checkedAt": None, "failures": 0}
    if active in ("inactive", "deactivating"):
        return empty
    empty["state"] = "starting" if active == "activating" else "unhealthy"
    match = re.fullmatch(r"JetAnvil ([0-9a-f]{64}) ([1-9][0-9]{0,9}) "
                         r"(waiting|starting|healthy|degraded|unhealthy) ([0-9]{1,7}) "
                         r"([0-9]{1,16}) ([0-9]{1,16})", props.get("StatusText", ""))
    if not match or match[1] != revision:
        return empty
    pid, state, failures, checked, tick = match.groups()[1:]
    main = props.get("MainPID")
    if (main not in (None, "", "0", pid) or int(failures) > 1000000
            or not 1 <= int(checked) <= 8640000000000000):
        return empty
    if state in ("healthy", "degraded"):
        # A stopped or hung supervisor must not keep a downstream service ready.
        age = time.monotonic_ns() // 1000000 - int(tick)
        if active != "active" or main != pid or not 0 <= age <= (2 * interval + 2) * 1000:
            return empty
    if state == "starting" and active == "failed":
        return empty
    return {"state": state, "checkedAt": int(checked), "failures": int(failures)}


def dependency_status(target, deadline=None):
    # Close every directory descriptor before following another edge. Reading
    # immutable receipts needs no control mutex, even during a long restart.
    try:
        with ExitStack() as stack:
            service = UserService(stack, target, False, dependency=True)
            status = service.inspect(dependency=True, deadline=deadline)
            if "orchestration" not in status:
                raise ServiceError(-32032)
            return status
    except (ServiceError, OSError, ValueError, RuntimeError, ProjectDestinationError) as exc:
        raise ServiceError(-32032) from exc


def validate_service_graph(request):
    """Check the installed DAG, including aliases that point at a different deployment directory."""
    visiting = set()
    seen = {}
    deadline = time.monotonic() + 20

    def visit(target, policy=None):
        unit = service_name(target)
        if unit in visiting:
            raise ServiceError(-32032)
        if unit in seen:
            if seen[unit] != target:
                raise ServiceError(-32032)
            return
        if len(seen) >= 64:
            raise ServiceError(-32032)
        visiting.add(unit)
        seen[unit] = target
        if policy is None:
            policy = dependency_status(target, deadline)["orchestration"]
        for upstream in policy["dependsOn"]:
            visit(upstream)
        visiting.remove(unit)

    visit(request, request["orchestration"])


class HTTPHealthResponse:
    """A single bounded loopback exchange. No URL parser, proxy, redirects or decompression."""

    LIMIT = 16 * 1024

    def __init__(self, stream, deadline):
        self.stream = stream
        self.deadline = min(time.monotonic() + 1, deadline)
        self.pending = bytearray()
        self.budget = 2 * self.LIMIT  # Include headers and chunk framing in the wire budget.
        self.status = None

    def remaining(self):
        seconds = self.deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError
        self.stream.settimeout(seconds)

    def receive(self):
        self.remaining()
        data = self.stream.recv(min(4096, self.budget + 1))
        self.budget -= len(data)
        if self.budget < 0:
            raise OverflowError
        self.pending.extend(data)
        return bool(data)

    def take(self, count):
        while len(self.pending) < count:
            if not self.receive():
                raise ValueError
        data = self.pending[:count]
        del self.pending[:count]
        return data

    def until(self, marker, limit):
        while True:
            index = self.pending.find(marker)
            if index >= 0:
                if index > limit:
                    raise OverflowError
                return bytes(self.take(index + len(marker))[:index])
            if len(self.pending) > limit + len(marker):
                raise OverflowError
            if not self.receive():
                raise ValueError

    def body(self, headers):
        length, transfer = headers.get(b"content-length"), headers.get(b"transfer-encoding")
        if headers.get(b"content-encoding", b"identity") != b"identity":
            raise ValueError
        if transfer is not None:
            if transfer != b"chunked" or length is not None:
                raise ValueError
            data = bytearray()
            while True:
                size = self.until(b"\r\n", 16)
                if not re.fullmatch(rb"[0-9a-fA-F]+", size):
                    raise ValueError
                count = int(size, 16)
                if count > self.LIMIT - len(data):
                    raise OverflowError
                data.extend(self.take(count))
                if self.take(2) != b"\r\n":
                    raise ValueError
                if not count:
                    return data
        if length is not None:
            if not length.isdigit():
                raise ValueError
            if len(length) > 10 or int(length) > self.LIMIT:
                raise OverflowError
            return self.take(int(length))
        while self.receive():
            if len(self.pending) > self.LIMIT:
                raise OverflowError
        return self.take(len(self.pending))

    def request(self, health):
        port = health["port"]
        request = (f"GET {health['path']} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                   "Accept: application/json\r\nConnection: close\r\n\r\n")
        self.remaining()
        self.stream.connect(("127.0.0.1", port))
        self.remaining()
        self.stream.sendall(request.encode("ascii"))
        first, *lines = self.until(b"\r\n\r\n", 8192).split(b"\r\n")
        status = re.fullmatch(rb"HTTP/1\.[01] ([1-5][0-9]{2})(?: [\x20-\x7e]*)?", first)
        if not status:
            raise ValueError
        self.status = int(status[1])
        if self.status != 200:
            return "http-status"
        headers = {}
        for line in lines:
            match = re.fullmatch(rb"([a-zA-Z0-9!#$%&'*+.^_|~-]+):([\t\x20-\x7e]*)", line)
            if not match:
                raise ValueError
            key = match[1].lower()
            if key in (b"content-length", b"transfer-encoding", b"content-encoding"):
                if key in headers:
                    raise ValueError
                headers[key] = match[2].strip().lower()
        body = self.body(headers)
        if self.pending:
            raise ValueError
        try:
            value = decode(body.decode("utf-8"))
        except (ValueError, RecursionError):
            return "json-invalid"
        field = health["jsonField"]
        if not isinstance(value, dict) or not isinstance(value.get(field), str):
            return "json-field"
        return None if value[field] == health["expected"] else "json-mismatch"


def inspect_headless():
    """Inspect the current login environment. No display client, GPU or desktop is started."""
    states = {optional(str(path)) for path in Path("/sys/class/drm").glob("card*-*/status")}
    display = ("connected" if "connected" in states else
               "disconnected" if states == {"disconnected"} else "unknown")
    session = ("wayland" if os.environ.get("WAYLAND_DISPLAY") else
               "x11" if os.environ.get("DISPLAY") else "unknown")
    virtual = False
    with suppress(OSError), os.scandir("/proc") as entries:
        for n, entry in enumerate(entries):
            if n > 4096:
                break
            if entry.name.isdecimal() and optional(entry.path + "/comm") in {"Xvfb", "Xvnc", "Xtigervnc"}:
                virtual = True
                break
    result = dict(display=display, session=session, virtualDisplay=virtual, userManager=False,
                  ssh=bool(os.environ.get("SSH_CONNECTION")))
    with suppress(OSError, ValueError, subprocess.TimeoutExpired):
        target = query(["/usr/bin/systemctl", "get-default"], 128, 1).strip()
        if re.fullmatch(r"[a-zA-Z0-9_.@-]{1,80}\.target", target):
            result["bootTarget"] = target
    with suppress(ServiceError):
        service_command("show", "--property=ActiveState", "basic.target", deadline=time.monotonic() + 1)
        result["userManager"] = True
    return result


# Imports a module the way a started program does. The module can print too, so the answer is the last line.
IMPORT_CHECK = r"""
import importlib, json, sys
name = sys.argv[1]
try:
    module = importlib.import_module(name)
except ModuleNotFoundError as error:
    own = (error.name or "").split(".")[0] == name.split(".")[0]
    result = {"status": "missing" if own else "failed", "error": str(error)}
except BaseException as error:
    result = {"status": "failed", "error": type(error).__name__ + ": " + str(error)}
else:
    result = {"status": "ready"}
    try:
        from importlib import metadata
        owners = metadata.packages_distributions().get(name.split(".")[0])
        result["version"] = metadata.version(owners[0]) if owners else str(module.__version__)
    except Exception:
        pass
print("\n" + json.dumps(result), flush=True)
"""


def import_check(name):
    """Runs code of an installed package, so only after the user asked for this check."""
    env = {"HOME": os.environ["HOME"], "LC_ALL": "C.UTF-8", "PATH": "/usr/local/bin:/usr/bin:/bin"}
    row = {"name": name, "status": "failed"}
    try:
        with tempfile.TemporaryFile() as output:
            subprocess.run(["/usr/bin/python3", "-B", "-c", IMPORT_CHECK, name], stdin=subprocess.DEVNULL,
                           stdout=output, stderr=subprocess.DEVNULL, cwd="/", env=env, timeout=20)
            output.seek(max(0, output.seek(0, os.SEEK_END) - 4096))
            answer = json.loads(output.read().rpartition(b"\n{")[2].join((b"{", b"")))
        row["status"] = answer["status"]
        for key, limit in (("error", 300), ("version", 64)):
            if key in answer:
                row[key] = " ".join(str(answer[key]).split())[:limit]
    except subprocess.TimeoutExpired:
        row["error"] = "The import did not finish within 20 seconds."
    except (OSError, ValueError, KeyError, TypeError):
        row["error"] = "The import ended the interpreter."
    return row


def ros_modules(prefix):
    """Names of the Python modules in a ROS 2 distribution, for the interpreter that starts the programs."""
    names = set()
    for folder in ("lib", "local/lib"):
        for site in ("site-packages", "dist-packages"):
            with suppress(OSError):
                for entry in os.scandir(prefix / folder / f"python{PY_VERSION.rpartition('.')[0]}" / site):
                    name = entry.name.removesuffix(".py")
                    if re.fullmatch(r"[A-Za-z_]\w{0,63}", name, re.ASCII):
                        names.add(name)
    return sorted(names)[:2000]


def device_runtime(params):
    """What a program finds on this device. Nothing is installed or changed."""
    if (not isinstance(params, dict) or params.keys() != {"imports", "packages"}
            or any(not isinstance(value, list) for value in params.values())
            or len(params["imports"]) > 64 or len(params["packages"]) > 256
            or any(not isinstance(name, str) or not re.fullmatch(r"[A-Za-z_]\w{0,63}(?:\.[A-Za-z_]\w{0,63}){0,7}", name, re.ASCII)
                   for name in params["imports"])
            or any(not isinstance(name, str) or not APT_NAME.fullmatch(name) for name in params["packages"])):
        raise ValueError
    result = {"python": PY_VERSION, "machine": os.uname().machine, "imports": [], "packages": []}
    with suppress(OSError, ValueError, AttributeError):
        result["glibc"] = os.confstr("CS_GNU_LIBC_VERSION").removeprefix("glibc ")
    release = l4t_release(optional("/etc/nv_tegra_release"))
    if release:
        result["l4t"] = release
    with suppress(OSError):
        space = os.statvfs(os.environ["HOME"])
        result["freeBytes"] = max(0, space.f_bavail) * space.f_frsize
    with suppress(OSError):
        folders = sorted(path.parent for path in ROS_ROOT.glob("*/setup.bash"))
        result["ros"] = {path.name: ros_modules(path) for path in folders if re.fullmatch("[a-z]{1,32}", path.name)}
    if params["packages"]:
        try:
            architecture = apt_run(["/usr/bin/dpkg", "--print-architecture"]).strip()
            installed = apt_inventory(architecture)[1]
            candidates = apt_candidates([{"name": name} for name in params["packages"]], architecture)
        except (AptError, OSError, ValueError, subprocess.SubprocessError):
            result["aptUnavailable"] = True
        else:
            for name in dict.fromkeys(params["packages"]):
                found = {"installed": installed.get(name), "candidate": candidates.get(name)}
                result["packages"].append({"name": name, **{key: value for key, value in found.items() if value}})
    # Most of the time goes to starting interpreters, so a few run side by side.
    names, rows = list(dict.fromkeys(params["imports"])), {}

    def work(part):
        for name in part:
            rows[name] = import_check(name)

    workers = [threading.Thread(target=work, args=(names[n::4],), daemon=True) for n in range(min(4, len(names)))]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    result["imports"] = [rows[name] for name in names if name in rows]
    return result


IPV4_LOOPBACK = f"{int.from_bytes(socket.inet_aton('127.0.0.1'), sys.byteorder):08X}"


TCP_TABLES = Path("/proc/net")


def tcp_listeners(port, table):
    # Linux emits listeners before connected sockets in both seq files.
    # https://docs.kernel.org/networking/proc_net_tcp.html
    # A busy host may have megabytes of TIME_WAIT rows after the listeners.
    # Bound the listener section itself and reject incomplete ownership data.
    number = f"{port:04X}"
    width = 8 if table == "tcp" else 32
    with (TCP_TABLES / table).open("rb") as stream:
        header = stream.readline(1024)
        if not header.endswith(b"\n") or header.split()[:2] != [b"sl", b"local_address"]:
            raise ValueError("Invalid TCP table header")
        remaining = 16 * 1024 * 1024
        while line := stream.readline(1024):
            remaining -= len(line)
            row = line.decode("ascii").split()
            if remaining < 0 or not line.endswith(b"\n") or len(row) < 4 or not re.fullmatch("[0-9A-F]{2}", row[3]):
                raise ValueError("Incomplete TCP table")
            if row[3] != "0A":
                return
            address, _, local = row[1].partition(":")
            if (len(row) < 10 or len(address) != width or not re.fullmatch("[0-9A-F]+", address)
                    or not re.fullmatch("[0-9A-F]{4}", local) or not row[9].isdecimal()):
                raise ValueError("Invalid TCP listener")
            if local == number:
                yield address, row[9]


def web_listeners(port):
    # The SSH forward connects to IPv4 loopback only. Incomplete visibility
    # (including an IPv6-only table) can never establish a verified owner.
    return {inode: address == "00000000" for address, inode in tcp_listeners(port, "tcp")
            if address in ("00000000", IPV4_LOOPBACK)}


def web_owner(root, inode):
    # Inspect only this application's file descriptors. Most applications own
    # the socket directly so we can skip the process-tree lookup in that case.
    budget = 16384

    def owns(pid):
        nonlocal budget
        with os.scandir(f"/proc/{pid}/fd") as descriptors:
            for fd in descriptors:
                budget -= 1
                if budget < 0:
                    raise OverflowError
                with suppress(FileNotFoundError):
                    if os.readlink(fd.path) == f"socket:[{inode}]":
                        return True
        return False

    if owns(root):
        return root
    # Tegra kernels may omit /proc/PID/task/PID/children. Walk PPid links
    # instead. The process name in /proc/PID/stat can itself contain ')'.
    children = {}
    with os.scandir("/proc") as entries:
        for n, entry in enumerate(entries):
            if n > 8192:
                raise OverflowError
            if entry.name.isdecimal():
                with suppress(FileNotFoundError, ProcessLookupError, PermissionError):
                    parts = (Path(entry.path) / "stat").read_bytes().rpartition(b")")[2].split(None, 2)
                    if len(parts) == 3 and parts[1].isdigit():
                        children.setdefault(int(parts[1]), []).append(int(entry.name))
    pending, seen = [root], {root}
    while pending:
        for pid in children.get(pending.pop(), ()):
            if pid not in seen:
                seen.add(pid)
                with suppress(FileNotFoundError, ProcessLookupError):
                    if owns(pid):
                        return pid
                pending.append(pid)
    return None


def dashboard_listener(child, port, listener):
    """Pin the only loopback listener to the live application or one of its descendants."""
    if child.poll() is not None:
        raise ValueError
    (address, inode), = tcp_listeners(port, "tcp")
    if address != IPV4_LOOPBACK or not inode.isdecimal() or not int(inode):
        raise ValueError
    # /proc cannot tell whether an IPv6 wildcard accepts IPv4. Fail closed on
    # wildcard or mapped IPv4 listeners. Some kernels have IPv6 disabled entirely.
    with suppress(FileNotFoundError):
        for addr, _ in tcp_listeners(port, "tcp6"):
            if addr == "0" * 32 or addr.startswith(("0" * 16 + "FFFF0000", "0" * 20 + "FFFF")):
                raise ValueError
    if web_owner(child.pid, inode) != listener or child.poll() is not None:
        raise ValueError
    return inode


def process_dashboard(process, params):
    """Ask the live dashboard directly. A refusal must never retire the owning PTY."""
    if (not isinstance(process, TerminalProcess) or process.mode != "run" or not isinstance(params, dict)
            or params.keys() - {"cancel"} != {"sessionId", "port", "listenerPid"}
            or params["sessionId"] != process.session_id):
        return {}
    port, listener = params["port"], params["listenerPid"]
    if (type(port) is not int or not 1 <= port <= 65535
            or type(listener) is not int or not 1 <= listener <= 0x7fffffff):
        return {}
    request = {"pid": os.getpid(), "port": port}
    if "cancel" in params:
        if not isinstance(params["cancel"], str) or not SHA256.fullmatch(params["cancel"]):
            return {}
        request["cancel"] = params["cancel"]

    deadline = time.monotonic() + .5

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError
        return seconds

    try:
        inode = dashboard_listener(process.child, port, listener)
        with ExitStack() as stack:
            # Native dashboards share an application PID. Legacy Python hosts have one PID per page.
            address = b"\0jetanvil-viz-v1-" + str(listener).encode("ascii")
            peer = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET))
            peer.settimeout(remaining())
            try:
                peer.connect(address + b"-" + str(port).encode("ascii"))
            except (ConnectionRefusedError, FileNotFoundError):
                peer = stack.enter_context(socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET))
                peer.settimeout(remaining())
                peer.connect(address)
            pid, uid, _ = struct.unpack("iII", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            if pid != listener or uid != os.geteuid():
                return {}
            peer.settimeout(remaining())
            payload = canonical(request)
            if peer.send(payload) != len(payload):
                return {}
            peer.settimeout(remaining())
            data, _, flags, _ = peer.recvmsg(512)
            if flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC):
                return {}
            if dashboard_listener(process.child, port, listener) != inode:
                return {}
            remaining()
            result = decode(data.decode("utf-8"))
            if ("cancel" not in params and isinstance(result, dict) and result.keys() == {"session", "ticket"}
                    and isinstance(result["session"], str) and PROJECT_KEY.fullmatch(result["session"])
                    and isinstance(result["ticket"], str) and SHA256.fullmatch(result["ticket"])):
                return result
    except (OSError, ValueError, OverflowError, RecursionError, struct.error):
        pass
    return {}


def web_probe(params):
    if not isinstance(params, dict) or params.keys() - {"port", "pid", "path", "readiness", "protocol"}:
        raise ValueError
    port, pid, path = params.get("port"), params.get("pid"), params.get("path", "/")
    readiness, protocol = params.get("readiness", "tcp"), params.get("protocol", "http")
    if (type(port) is not int or not 1 <= port <= 65535
            or ("pid" in params and (type(pid) is not int or not 1 <= pid <= 0x7fffffff))
            or readiness not in ("tcp", "http") or protocol not in ("http", "https")
            or not isinstance(path, str) or not re.fullmatch(r"/[a-zA-Z0-9_./~-]{0,1023}", path)
            or "//" in path or any(part in (".", "..") for part in path.split("/"))):
        raise ValueError

    result = {"status": "unverified", "wildcard": False}
    listeners = {}
    with suppress(OSError, ValueError, OverflowError):
        listeners = web_listeners(port)
        result["wildcard"] = any(listeners.values())
        if pid and listeners:
            # With SO_REUSEPORT there may be several distinct applications.
            owner = web_owner(pid, next(iter(listeners))) if len(listeners) == 1 else None
            if owner is None:
                return dict(result, status="wrong-owner")
            result.update(status="verified", pid=owner)

    deadline = time.monotonic() + 2
    try:
        for verb in ("HEAD", "GET"):
            with ExitStack() as stack:
                stream = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
                stream.settimeout(0.5)
                try:
                    stream.connect(("127.0.0.1", port))
                except OSError:
                    return {"status": "offline", "wildcard": result["wildcard"]}
                # An empty first scan can race a child binding during connect.
                # Retry ownership from scratch before sending any HTTP request.
                if (listeners or pid is not None) and web_listeners(port) != listeners:
                    return {"status": "not-ready", "wildcard": result["wildcard"]}
                if readiness == "tcp":
                    return result
                if protocol == "https":
                    import ssl
                    context = ssl.create_default_context()
                    stream = stack.enter_context(context.wrap_socket(stream, server_hostname="127.0.0.1"))
                request = (f"{verb} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                           "Connection: close\r\n\r\n")
                # Read bounded headers only. Never follow redirects or consume
                # a continuous response body, even on the GET fallback.
                response = HTTPHealthResponse(stream, deadline)
                response.remaining()
                stream.sendall(request.encode("ascii"))
                first = response.until(b"\r\n\r\n", 8192).split(b"\r\n", 1)[0]
                match = re.fullmatch(rb"HTTP/1\.[01] ([1-5][0-9]{2})(?: [\x20-\x7e]*)?", first)
                if not match:
                    break
                status = int(match[1])
                if verb == "HEAD" and status in (405, 501):
                    continue
                result["httpStatus"] = status
                if 200 <= status < 400 or status == 401:
                    return result
                break
    except (OSError, ValueError, OverflowError, ImportError):
        pass
    return dict(result, status="not-ready")


def http_probe(health, deadline):
    response = None
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as stream:
            response = HTTPHealthResponse(stream, deadline)
            reason = response.request(health)
            response.remaining()
    except TimeoutError:
        return "http-timeout", {}
    except OSError:
        return "http-connect", {}
    except OverflowError:
        reason = "http-too-large"
    except ValueError:
        reason = "http-invalid"
    return reason, ({"httpStatus": response.status} if reason and response and response.status else {})


def service_probe(child, health):
    if child.poll() is not None:
        return False
    try:
        # A traced, stopped or zombie process does not provide liveness.
        if Path(f"/proc/{child.pid}/stat").read_bytes().rsplit(b") ", 1)[-1][:1] in (b"T", b"t", b"X", b"Z"):
            return False
        if health["type"] == "tcp":
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.5)
                probe.connect(("127.0.0.1", health["port"]))
        return child.poll() is None
    except OSError:
        return False


class ApplicationHeartbeat:
    """A launch-private datagram channel. Only the direct application can attest progress."""

    # Python 3.10 does not expose Linux SO_TIMESTAMPNS on the target platforms.
    TIMESTAMP = getattr(socket, "SO_TIMESTAMPNS", 35)

    def __init__(self, stack, pins, env):
        reader, writer = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
        self.channel = stack.enter_context(reader)
        pins.enter_context(writer)
        reader.setblocking(False)
        writer.setblocking(False)
        reader.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
        reader.setsockopt(socket.SOL_SOCKET, self.TIMESTAMP, 1)
        self.fd = writer.fileno()
        env[HEARTBEAT_FD] = str(self.fd)
        self.last = None

    def drain(self, pid):
        # Bound each pass so even a continuously writing application cannot
        # prevent dependency checks, signal handling or the next probe.
        for _ in range(64):
            try:
                data, control, flags, _ = self.channel.recvmsg(3, 96, socket.MSG_CMSG_CLOEXEC)
            except BlockingIOError:
                break
            sender = stamp = None
            for level, kind, raw in control:
                if level != socket.SOL_SOCKET:
                    continue
                if kind == socket.SCM_CREDENTIALS:
                    sender, _, _ = struct.unpack("3i", raw)
                elif kind == self.TIMESTAMP:
                    seconds, nanos = struct.unpack("2l", raw)
                    stamp = seconds * 10**9 + nanos
                elif kind == socket.SCM_RIGHTS:
                    # Never retain ancillary descriptors sent by the workload.
                    for fd, in struct.iter_unpack("i", raw):
                        os.close(fd)
                    data = b""
            if (data != b"ok" or sender != pid or stamp is None
                    or flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC)):
                continue
            # Account for queued datagrams before measuring all subsequent age
            # with CLOCK_MONOTONIC. Dequeuing a backlog is not a fresh heartbeat.
            elapsed = time.time_ns() - stamp
            if elapsed >= 0:
                self.last = time.monotonic_ns() - elapsed

    def wait(self, child, delay):
        until = time.monotonic() + delay
        while child.poll() is None:
            remaining = until - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired("service", delay)
            if select.select([self.channel], [], [], min(remaining, 0.2))[0]:
                self.drain(child.pid)
        return child.returncode

    def failure(self, pid, max_age):
        self.drain(pid)
        if self.last is None:
            return "heartbeat-missing"
        if time.monotonic_ns() - self.last > max_age * 10**9:
            return "heartbeat-stale"
        return None


DIAGNOSTIC_SUFFIX = ".diagnostics.json"
DIAGNOSTIC_BASE = {"id", "at", "state", "code", "failures"}
DIAGNOSTIC_CODES = {"ready", "recovered", "dependency", "startup-timeout", "process-exit",
                    "process-unavailable", "launch-failed"}
HTTP_STATUS_CODES = {"http-status", "http-invalid", "http-too-large", "json-invalid", "json-field", "json-mismatch"}
PROBE_CODES = {"http": HTTP_STATUS_CODES | {"http-connect", "http-timeout"}, "tcp": {"tcp-connect"},
               "heartbeat": {"heartbeat-missing", "heartbeat-stale"}, "process": set()}


def service_diagnostics(folder, revision, policy):
    """Treat persisted diagnostics as untrusted. They must never prevent service control."""
    try:
        raw = workspace_file(folder, revision + DIAGNOSTIC_SUFFIX, 8192)
        if raw is None:
            return []
        doc = decode(raw.decode())
        if (not isinstance(doc, dict) or doc.keys() != {"revision", "events"} or doc["revision"] != revision
                or not isinstance(doc["events"], list) or len(doc["events"]) > 16):
            return None
        seen = set()
        codes = DIAGNOSTIC_CODES | PROBE_CODES[policy["health"]["type"]]
        for item in doc["events"]:
            if (not isinstance(item, dict)
                    or item.keys() - {"httpStatus", "exitCode", "dependency"} != DIAGNOSTIC_BASE
                    or not isinstance(item["id"], str) or not re.fullmatch(r"[0-9a-f]{16}", item["id"])
                    or item["id"] in seen or type(item["at"]) is not int
                    or not 1 <= item["at"] <= 8640000000000000
                    or item["state"] not in ("starting", "waiting", "healthy", "degraded", "unhealthy")
                    or not isinstance(item["code"], str) or item["code"] not in codes
                    or type(item["failures"]) is not int or not 0 <= item["failures"] <= 1000000):
                return None
            for key, allowed, low, high in (("httpStatus", HTTP_STATUS_CODES, 100, 599),
                                            ("exitCode", {"process-exit"}, -255, 255),
                                            ("dependency", {"dependency"}, 0, len(policy["dependsOn"]) - 1)):
                if key in item and (item["code"] not in allowed or type(item[key]) is not int
                                    or not low <= item[key] <= high):
                    return None
            seen.add(item["id"])
        return doc["events"]
    except (OSError, ValueError, RecursionError):
        return None


class ServiceMonitor:
    """Run under the user manager, independent of the SSH channel that installed the unit."""

    def __init__(self, revision, policy, folder=None):
        self.revision = revision
        self.health = policy["health"]
        self.targets = policy["dependsOn"]
        self.state = None
        self.heartbeat = None
        self.dependency = None
        self.folder = folder
        self.events = service_diagnostics(folder, revision, policy) if folder is not None else []
        self.recovering = bool(self.events and self.events[-1]["state"] != "healthy")

    def record(self, now, state, failures, code, fields):
        if self.events is None:
            return
        last = self.events[-1] if self.events else None
        # Repeated samples only advance the live failure count. A different
        # HTTP status, exit code or upstream identifies a new cause.
        if (last and last["code"] == code and last["state"] == state
                and {k: v for k, v in last.items() if k not in DIAGNOSTIC_BASE} == fields):
            return
        # Array order, not a wall clock that can change at boot, defines recency.
        event = {"id": secrets.token_hex(8), "at": now, "state": state,
                 "code": code, "failures": failures, **fields}
        self.events = [*self.events[-15:], event]
        if self.folder is not None:
            with suppress(OSError):
                atomic_write(self.folder, self.revision + DIAGNOSTIC_SUFFIX,
                             canonical({"revision": self.revision, "events": self.events}))

    def report(self, state, failures=0, *, ready=False, code=None, **fields):
        now = time.time_ns() // 1000000
        tick = time.monotonic_ns() // 1000000
        if state == "healthy" and self.state != state:
            code = "recovered" if self.recovering else "ready"
            self.recovering = False
        elif state in ("degraded", "unhealthy"):
            self.recovering = True
        elif state == "waiting" and code is None:
            code = "dependency"
            self.recovering |= self.state == "healthy"
            if self.dependency is not None:
                fields["dependency"] = self.dependency
        if code:
            self.record(now, state, failures, code, fields)
        if self.state != state:
            print("[JetAnvil] Service health: " + state, flush=True)
            self.state = state
        # StatusText is in memory. Avoid writing one heartbeat per interval to
        # flash. Publish readiness and the first successful probe atomically.
        status = f"STATUS=JetAnvil {self.revision} {os.getpid()} {state} {failures} {now} {tick}"
        notify_service(("READY=1\n" if ready else "") + status)

    def dependencies_ready(self, running=False, until=None):
        deadline = time.monotonic() + 1
        if until is not None:
            deadline = min(deadline, until)
        acceptable = ("healthy", "degraded") if running else ("healthy",)
        for index, target in enumerate(self.targets):
            self.dependency = index
            try:
                status = dependency_status(target, deadline)
            except ServiceError:
                return False
            if status["state"] != "active" or status["health"]["state"] not in acceptable:
                return False
        self.dependency = None
        return time.monotonic() < deadline

    def wait_for_dependencies(self):
        deadline = time.monotonic() + self.health["timeoutSeconds"]
        while not self.dependencies_ready(until=deadline):
            self.report("waiting")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                self.report("waiting", code="startup-timeout")
                return False
            time.sleep(min(remaining, 0.5))
        self.report("starting")
        return True

    def probe(self, child, deadline):
        if not service_probe(child, self.health):
            return ("tcp-connect" if self.health["type"] == "tcp" else "process-unavailable"), {}
        if self.health["type"] == "http":
            reason, details = http_probe(self.health, deadline)
            # An HTTP exchange can outlive the process that initiated startup.
            if reason is None and not service_probe(child, self.health):
                return "process-unavailable", {}
            return reason, details
        if self.heartbeat:
            return self.heartbeat.failure(child.pid, self.health["maxAgeSeconds"]), {}
        return None, {}

    def watch(self, child):
        ready = False
        failures = 0
        deadline = time.monotonic() + self.health["timeoutSeconds"]
        delay = 0.2
        while True:
            try:
                code = self.heartbeat.wait(child, delay) if self.heartbeat else child.wait(timeout=delay)
            except subprocess.TimeoutExpired:
                pass
            else:
                if ready and code == 0:
                    return 0
                self.report("unhealthy", failures + 1, code="process-exit", exitCode=code)
                return code if code > 0 else 1
            if not ready and time.monotonic() >= deadline:
                self.report("unhealthy", failures, code="startup-timeout")
                return 1
            if not self.dependencies_ready(running=ready, until=None if ready else deadline):
                # Never start/stop an upstream unit. End this invocation and
                # let the selected Restart policy govern any new attempt.
                self.report("waiting")
                return 1
            reason, details = self.probe(child, float("inf") if ready else deadline)
            # A slow connect cannot make a late listener ready.
            if not ready and time.monotonic() >= deadline:
                self.report("unhealthy", failures + 1, code="startup-timeout")
                return 1
            if reason is None:
                self.report("healthy", ready=not ready)
                ready, failures = True, 0
            else:
                failures += 1
                if ready and failures >= self.health["retries"]:
                    self.report("unhealthy", failures, code=reason, **details)
                    return 1
                self.report("degraded" if ready else "starting", failures, code=reason, **details)
            delay = self.health["intervalSeconds"] if ready else min(0.5, max(0, deadline - time.monotonic()))


@contextmanager
def service_launch(monitor):
    try:
        with ExitStack() as pins:
            yield pins
    except Exception:
        if monitor:
            monitor.report("unhealthy", code="launch-failed")
        raise


def service_boot(revision):
    """The unit invokes this exact installed launcher, independent of VS Code and SSH."""
    script = Path(__file__)
    if not SHA256.fullmatch(revision) or script.name != revision + ".py":
        raise ValueError
    os.environ["HOME"] = str(script.parents[4])
    with ExitStack() as stack:
        path, folder = service_data(stack, environment_home(stack), {
            "projectId": script.parents[1].name, "environment": script.parents[0].name}, False)
        if path != script.parent:
            raise ValueError
        receipt = service_receipt(folder, revision)
        request = receipt["request"]
        if request["projectId"] != path.parent.name or request["environment"] != path.name:
            raise ValueError
        process_lock = lock_process(stack, request)
        service_output(folder)
        monitor = None
        if "orchestration" in request:
            os.environ["XDG_CONFIG_HOME"] = receipt["configHome"]
            monitor = ServiceMonitor(revision, request["orchestration"], folder)
            if not monitor.wait_for_dependencies():
                sys.exit(1)
        with service_launch(monitor) as pins:
            command, cwd, inherit, env, digest = service_plan(pins, request)
            if digest != receipt["lockDigest"]:
                raise ValueError
            env.pop("TERM", None)
            os.fchdir(cwd)
            if monitor and not monitor.dependencies_ready():
                monitor.report("waiting")
                sys.exit(1)
            print("[JetAnvil] Starting release " + request["releaseId"][:12], flush=True)
            if monitor is None:
                # A P2.25 service still executes in place with the original PID.
                for fd in (*inherit, process_lock):
                    os.set_inheritable(fd, True)
                notify_service_ready()
                os.execve(command[0], command, env)
            children = supervise_children()
            if monitor.health["type"] == "heartbeat":
                monitor.heartbeat = ApplicationHeartbeat(stack, pins, env)
                inherit = (*inherit, monitor.heartbeat.fd)
            child = subprocess.Popen(command, env=env, pass_fds=(*inherit, process_lock))
        # Release publication locks after the verified child has started. Only
        # the application mutex stays held for the lifetime of the supervisor.
        grace = 0.25
        try:
            signal.signal(signal.SIGTERM, disconnect_terminal)
            result = monitor.watch(child)
        except SystemExit:
            # On an explicit stop, leave the application time to flush its state
            # while retaining a margin for reaping before systemd's deadline.
            grace = SERVICE_STOP_SECONDS - 2
            raise
        finally:
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
            stop_children(child, children, grace=grace)
        sys.exit(result)


def service_tail(folder):
    try:
        chunks = []
        truncated = False
        for name in (SERVICE_LOG + ".1", SERVICE_LOG):
            try:
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, dir_fd=folder)
            except FileNotFoundError:
                continue
            try:
                info = os.fstat(fd)
                if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
                        or stat.S_IMODE(info.st_mode) != 0o600):
                    raise ValueError
                tail = min(info.st_size, 256 * 1024)
                truncated |= tail < info.st_size
                chunks.append(os.pread(fd, tail, info.st_size - tail))
            finally:
                os.close(fd)
        data = b"".join(chunks).decode("utf-8", errors="replace")
        data = re.sub(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))", "", data)
        lines = data.splitlines()
        truncated |= len(lines) > 100
        result = []
        for line in lines[-100:]:
            printable = "".join(c if c.isprintable() else " " for c in line[:1024])
            clipped = printable.encode("utf-16-le")[:2048].decode("utf-16-le", errors="ignore")
            truncated |= len(line) != len(clipped)
            result.append(clipped)
        return result, truncated
    except (OSError, ValueError) as exc:
        raise ServiceError(-32030) from exc


class UserService:
    """Own one exact, revision-checked unit. Never accept arbitrary unit names or systemctl flags."""

    def __init__(self, stack, params, install, *, dependency=False):
        self.stack = stack
        self.target = {key: params[key] for key in PROJECT_TARGET}
        self.unit = service_name(params)
        self.home = environment_home(stack)
        self.path, self.folder = service_data(stack, self.home, params, install)
        if self.folder is not None and not dependency:
            try:
                fcntl.flock(self.folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise ServiceError(-32028) from exc
        self.root, self.units = unit_directory(stack, self.home[0], install)
        self.wants = unit_directory(stack, self.home[0], False, wants=True)[1]

    def inspect(self, *, dependency=False, deadline=None):
        props = service_properties(self.unit, deadline)
        self.raw = workspace_file(self.units, self.unit, 4096) if self.units is not None else None
        link = None
        if self.wants is not None:
            with suppress(FileNotFoundError):
                link = os.readlink(self.unit, dir_fd=self.wants)
        defaults = {**self.target, "unit": self.unit, "available": True, "linger": None if dependency else service_linger(),
                    "revision": None, "releaseId": None, "lockDigest": None, "state": "absent",
                    "enabled": False, "restart": "no", "pid": None, "restarts": 0, "startedAt": None}
        if self.raw is None:
            if (link is not None or props["LoadState"] != "not-found"
                    or props.get("ActiveState") not in (None, "inactive")):
                raise ServiceError(-32027)
            return defaults
        fragment = str(self.root / self.unit)
        if (self.folder is None or props["LoadState"] != "loaded" or props.get("FragmentPath") != fragment
                or props.get("DropInPaths") or props.get("NeedDaemonReload") == "yes"
                or (link is not None and link != fragment)):
            raise ServiceError(-32027)
        revision, self.data = verified_service_unit(self.root, self.path, self.folder, self.raw)
        request = self.data["request"]
        policy = request.get("orchestration")
        if any(request[k] != v for k, v in self.target.items()):
            raise ServiceError(-32027)
        state = props.get("ActiveState")
        if state not in ("inactive", "active", "activating", "deactivating", "failed"):
            raise ServiceError(-32029)
        if "ros2" in request:
            defaults["ros2"] = request["ros2"]
        if policy:
            defaults.update(orchestration=policy,
                            health=service_health(props, revision, policy["health"]["intervalSeconds"]))
            if not dependency:
                events = service_diagnostics(self.folder, revision, policy)
                if events:
                    defaults["diagnostics"] = events
        pid = int(props.get("MainPID") or "0") or None
        since = int(props.get("ExecMainStartTimestampMonotonic") or "0")
        started = int((time.time() - time.monotonic() + since / 1e6) * 1000) if since and pid else None
        return {**defaults, "revision": revision, "releaseId": request["releaseId"],
                "lockDigest": self.data["lockDigest"], "enabled": link is not None,
                "restart": request["restart"], "state": state, "pid": pid,
                "restarts": int(props.get("NRestarts") or "0"), "startedAt": started}

    def publish(self, raw):
        # Immutable launcher and receipt files are published together by replacing
        # the small unit. A reload error must not discard the last working revision.
        before = self.raw
        if workspace_file(self.units, self.unit, 4096) != before:
            raise ServiceError(-32027)
        try:
            if raw is None:
                os.unlink(self.unit, dir_fd=self.units)
                os.fsync(self.units)
            else:
                atomic_write(self.units, self.unit, raw)
            service_command("daemon-reload")
            return self.inspect()
        except BaseException:
            if workspace_file(self.units, self.unit, 4096) == raw:
                if before is None:
                    os.unlink(self.unit, dir_fd=self.units)
                else:
                    atomic_write(self.units, self.unit, before)
                with suppress(ServiceError):
                    service_command("daemon-reload")
            raise

    def require_no_dependents(self, members=()):
        """Protect installed consumers outside the current workspace, even when stopped."""
        deadline = time.monotonic() + 20
        unit = self.unit.encode("ascii")
        # Stream names under the graph lock. Never infer safety from a partial
        # listing or follow a user-supplied link to a different config tree.
        with os.scandir(self.units) as entries:
            for entry in entries:
                if time.monotonic() >= deadline:
                    raise ServiceError(-32032)
                match = SERVICE_NAME.fullmatch(entry.name)
                if (not match or entry.name == self.unit or entry.name in members
                        or not entry.is_file(follow_symlinks=False)):
                    continue
                try:
                    raw = workspace_file(self.units, entry.name, 4096)
                    if not raw or not any(line.startswith(b"After=") and unit in line[6:].split()
                                          for line in raw.splitlines()):
                        continue
                    target = {"projectId": match[1], "environment": match[2]}
                    with ExitStack() as stack:
                        path, folder = service_data(stack, self.home, target, False)
                        _, data = verified_service_unit(self.root, path, folder, raw)
                except (ValueError, ProjectDestinationError):
                    # Names or After= lines alone do not establish ownership.
                    continue
                request = data["request"]
                targets = request.get("orchestration", {}).get("dependsOn", ())
                if service_name(request) == entry.name and self.target in targets:
                    raise ServiceError(-32033)

    def stage(self, install, digest):
        """Retain the previous receipt until the caller confirms publication and health."""
        source = globals()["__jetanvil_source__"].encode()
        extra = {"configHome": str(self.root.parents[1])} if "orchestration" in install else {}
        data = canonical({"nonce": secrets.token_hex(16), "request": install, "lockDigest": digest,
                          "launcher": hashlib.sha256(source).hexdigest(), **extra})
        revision = hashlib.sha256(data).hexdigest()
        raw = service_unit(self.path / (revision + ".py"), revision, install["restart"], install.get("orchestration"))
        try:
            atomic_write(self.folder, revision + ".py", source)
            atomic_write(self.folder, revision + ".json", data)
        except BaseException:
            self.discard(revision)
            raise
        return revision, raw

    def lock_graph(self):
        # Serialize only graph edits. Concurrent A -> B and B -> A updates
        # must not both validate against their respective old revisions.
        base = directory(self.stack, self.home[1], ".jetanvil", False)
        graph = directory(self.stack, base, "services", False) if base is not None else None
        if graph is None:
            raise ServiceError(-32027)
        try:
            fcntl.flock(graph, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ServiceError(-32028) from exc

    def update(self, status, install=None):
        if status["state"] not in ("absent", "inactive", "failed") or (install is None and status["enabled"]):
            raise ServiceError(-32028)
        raw = revision = None
        before = self.raw
        try:
            if install is not None:
                # Keep the release and application slot reserved through publication.
                *_, digest = service_plan(self.stack, install, install=True)
                lock_process(self.stack, install)
                revision, raw = self.stage(install, digest)
            self.lock_graph()
            if install and "orchestration" in install:
                validate_service_graph(install)
            elif "orchestration" in status:
                self.require_no_dependents()
            if status["state"] == "failed":
                service_command("reset-failed", self.unit)
            result = self.publish(raw)
        except BaseException:
            if revision and workspace_file(self.units, self.unit, 4096) == before:
                self.discard(revision)
            raise
        if status["revision"]:
            self.discard(status["revision"])
        return result

    def discard(self, revision):
        for suffix in (".py", ".json"):
            with suppress(FileNotFoundError):
                os.unlink(revision + suffix, dir_fd=self.folder)
        with suppress(OSError):
            os.unlink(revision + DIAGNOSTIC_SUFFIX, dir_fd=self.folder)

    def autostart(self, status, enable):
        """Change only our checked default.target link, rolling back a failed reload."""
        if status["state"] == "deactivating" or enable == status["enabled"]:
            raise ServiceError(-32028)
        fragment = str(self.root / self.unit)
        before = self.raw
        if workspace_file(self.units, self.unit, 4096) != before:
            raise ServiceError(-32027)
        if enable:
            self.wants = unit_directory(self.stack, self.home[0], True, wants=True)[1]
            os.symlink(fragment, self.unit, dir_fd=self.wants)
            created = os.stat(self.unit, dir_fd=self.wants, follow_symlinks=False)
        else:
            if os.readlink(self.unit, dir_fd=self.wants) != fragment:
                raise ServiceError(-32027)
            os.unlink(self.unit, dir_fd=self.wants)
        try:
            os.fsync(self.wants)
            service_command("daemon-reload")
            result = self.inspect()
            if result["enabled"] != enable or result["revision"] != status["revision"]:
                raise ServiceError(-32027)
            return result
        except BaseException as error:
            # An external writer may have supplied a different link or unit.
            # Never remove a replacement or accidentally enable a new revision.
            if enable:
                current = os.stat(self.unit, dir_fd=self.wants, follow_symlinks=False)
                if not os.path.samestat(created, current) or os.readlink(self.unit, dir_fd=self.wants) != fragment:
                    raise ServiceError(-32027) from error
                os.unlink(self.unit, dir_fd=self.wants)
            else:
                if workspace_file(self.units, self.unit, 4096) != before:
                    raise ServiceError(-32027) from error
                os.symlink(fragment, self.unit, dir_fd=self.wants)
            with suppress(OSError):
                os.fsync(self.wants)
            with suppress(ServiceError):
                service_command("daemon-reload")
            if isinstance(error, OSError):
                raise ServiceError(-32029) from error
            raise

    def control(self, status, action, *, prechecked=False):
        state = status["state"]
        if action in ("linger", "enable", "disable") and os.geteuid() == 0 and (SESSION_RUNTIME / SESSION_RECEIPT).exists():
            raise ServiceError(-32061)
        if action == "remove":
            return self.update(status)
        if action == "linger":
            if status["linger"] is not False:
                raise ServiceError(-32028)
            try:
                service_command("enable-linger", str(os.geteuid()), login=True)
            except ServiceError as exc:
                raise ServiceError(-32031) from exc
            if service_linger() is not True:
                raise ServiceError(-32031)
        elif action in ("enable", "disable"):
            return self.autostart(status, action == "enable")
        else:
            allowed = {"start": ("inactive", "failed"), "stop": ("active", "activating", "failed"),
                       "restart": ("active",)}
            if state not in allowed[action] or (action == "start" and process_busy(self.stack, self.target)):
                raise ServiceError(-32028)
            if action in ("start", "restart") and not prechecked:
                with ExitStack() as pins:
                    *_, digest = service_plan(pins, self.data["request"], preflight=True)
                    if digest != self.data["lockDigest"]:
                        raise ServiceError(-32027)
            if state == "failed":
                service_command("reset-failed", self.unit)
            if action != "stop" or state != "failed":
                service_command(action, self.unit)
        return self.inspect()


def service_request(method, params):
    foreground = method == SERVICE_STATUS and isinstance(params, dict) and params.get("foregroundOnly") is True
    if foreground:
        params = {k: v for k, v in params.items() if k != "foregroundOnly"}
    service_params(method, params)
    try:
        with ExitStack() as stack:
            if method == SERVICE_INSTALL:
                # Probe before creating even a private directory on unsupported hosts.
                service_properties(service_name(params))
            service = UserService(stack, params, method == SERVICE_INSTALL)
            if foreground:
                # An unreachable user bus says nothing about a previously installed unit.
                # Inspect the precise unit and enablement link, including broken symlinks.
                for folder in (service.units, service.wants):
                    if folder is not None:
                        with suppress(FileNotFoundError):
                            os.stat(service.unit, dir_fd=folder, follow_symlinks=False)
                            raise ServiceError(-32073)
            status = service.inspect()
            if method == SERVICE_STATUS:
                return status
            if params["expected"] != status["revision"]:
                raise ServiceError(-32027)
            if method == SERVICE_INSTALL:
                return service.update(status, params)
            if method == SERVICE_CONTROL:
                return service.control(status, params["action"])
            lines, truncated = service_tail(service.folder)
            return {**service.target, "revision": status["revision"], "lines": lines, "truncated": truncated}
    except ServiceError as exc:
        if method == SERVICE_STATUS and exc.code == -32026:
            return {**params, "unit": service_name(params),
                    "available": False, "linger": None, "revision": None, "releaseId": None,
                    "lockDigest": None, "state": "unavailable", "enabled": False, "restart": "no",
                    "pid": None, "restarts": 0, "startedAt": None}
        raise
    except (OSError, ValueError, RuntimeError, RecursionError) as exc:
        raise ServiceError(-32027) from exc


def workspace_members(method, params):
    """No unit names, argv, environment, paths to receipts or restart policy from a checkpoint."""
    if (not isinstance(params, dict) or params.keys() != {"members"} or not isinstance(params["members"], list)
            or not 1 <= len(params["members"]) <= 32):
        raise ValueError
    members = params["members"]
    restore = method == WORKSPACE_ROLLBACK or any(isinstance(m, dict) and "definition" in m for m in members)
    digests = {"expected", "expectedCurrent", "releaseId"}
    if restore:
        digests.add("definition")
    keys = PROJECT_TARGET | digests | {"state", "lockDigest"}
    targets = {}
    directories = set()
    for member in members:
        if (not isinstance(member, dict) or member.keys() != keys
                or member["state"] not in ("active", "inactive", "failed")
                or (not restore and (member["state"] != "active" or member["releaseId"] != member["expectedCurrent"]))
                or any(not isinstance(member[k], str) or not SHA256.fullmatch(member[k])
                       for k in digests | ({"lockDigest"} if member["lockDigest"] is not None else set()))):
            raise ValueError
        project_target(member)
        try:
            project_destination(member)
        except ProjectDestinationError as exc:
            raise ValueError from exc
        unit = service_name(member)
        if unit in targets or member["directory"] in directories:
            raise ValueError
        targets[unit] = member
        directories.add(member["directory"])
    return targets


def service_ready(status):
    return status["state"] == "active" and status["health"]["state"] == "healthy"


class WorkspaceService(UserService):
    """A verified service with two independent preimages: the deployed and the installed release."""

    def __init__(self, stack, member):
        super().__init__(stack, member, False)
        self.before = self.inspect()
        if (self.before["revision"] != member["expected"] or self.before["state"] != member["state"]
                or "orchestration" not in self.before):
            raise ServiceError(-32058)
        self.saved_raw = self.next_raw = self.raw
        self.next_revision = member["expected"]
        self.current = member["expectedCurrent"]
        self.project, self.releases = project_root(stack, member, False)
        if current_project(self.project) != self.current:
            raise ServiceError(-32058)
        self.request = self.data["request"]
        definition = {k: v for k, v in self.request.items() if k not in ("expected", "releaseId")}
        digest = hashlib.sha256(canonical(definition)).hexdigest()
        if member.get("definition", digest) != digest:
            raise ServiceError(-32058)
        self.proposed = {**self.request, "expected": member["expected"], "releaseId": member["releaseId"]}
        self.checkpoint = {**self.target, "releaseId": member["releaseId"],
                           "definition": digest, "lockDigest": member["lockDigest"]}
        self.capture = "definition" not in member

    def verify(self, earlier, targets, *, preflight=False):
        policy = self.before["orchestration"]
        if any(earlier.get(service_name(d)) != d for d in policy["dependsOn"]):
            raise ServiceError(-32058)
        self.require_no_dependents(targets)
        provider = self.request.get("ros2", {}).get("provider")
        if provider and service_name(provider) in targets:
            peer = targets[service_name(provider)]
            if any(provider[k] != peer[k] for k in PROJECT_TARGET | {"releaseId"}):
                raise ServiceError(-32058)
        # Check old units too: compensation must be able to launch what it stops.
        with ExitStack() as pins:
            check_old = self.before["state"] == "active" or self.checkpoint["releaseId"] == self.before["releaseId"]
            *_, digest = service_plan(pins, self.request, preflight=preflight and check_old)
            if digest != self.before["lockDigest"]:
                raise ServiceError(-32058)
        target = self.checkpoint["releaseId"]
        if target != self.before["releaseId"]:
            with ExitStack() as pins:
                *_, digest = service_plan(pins, self.proposed, preflight=preflight)
        if digest != self.checkpoint["lockDigest"]:
            raise ServiceError(-32058)
        if self.current not in (target, self.before["releaseId"]):
            project_versions(PROJECT_VERIFY, {**self.target, "expectedCurrent": self.current, "releaseId": self.current})

    def check(self, *, original=False):
        status = self.inspect()
        if (status["revision"] not in (self.before["revision"], self.next_revision)
                or status["enabled"] != self.before["enabled"]):
            raise ServiceError(-32058)
        if original:
            self.recheck_current(self.current)
            if (status["revision"] != self.before["revision"] or status["state"] != self.before["state"]
                    or (status["state"] != "active" and process_busy(self.stack, self.target))
                    or (self.capture and (status["releaseId"] != self.current or not service_ready(status)))):
                raise ServiceError(-32058)
        return status

    def recheck_current(self, expected):
        with ExitStack() as pins:
            recheck_project(pins, self.target, self.project, self.releases, expected)

    def prepare(self):
        if self.before["releaseId"] != self.checkpoint["releaseId"]:
            self.next_revision, self.next_raw = self.stage(self.proposed, self.checkpoint["lockDigest"])

    def stop(self):
        status = self.check()
        if status["state"] != "inactive" and self.control(status, "stop")["state"] != "inactive":
            raise ServiceError(-32029)

    def switch(self, restore):
        status = self.check()
        if status["state"] != "inactive":
            raise ServiceError(-32028)
        target = self.checkpoint["releaseId"]
        raw = self.saved_raw if restore else self.next_raw
        current = current_project(self.project)
        if current != self.current and (not restore or current != target):
            raise ProjectBusy
        self.recheck_current(current)
        release = self.current if restore else target
        if current != release:
            switch_project(self.project, release, current)
            os.fsync(self.project)
        if self.raw != raw:
            self.publish(raw)

    def confirm(self, restore, *, start=False):
        status = self.check()
        self.recheck_current(self.current if restore else self.checkpoint["releaseId"])
        if status["revision"] != (self.before["revision"] if restore else self.next_revision):
            raise ServiceError(-32027)
        if restore and self.before["state"] != "active":
            if status["state"] not in ("inactive", "failed"):
                raise ServiceError(-32029)
            return
        if start and status["state"] in ("inactive", "failed"):
            # Both pins passed service_plan already. Avoid polling SSH stdio for
            # cancellation mid-transaction. The systemd launcher independently
            # re-verifies the selected release and environment before notifying.
            status = self.control(status, "start", prechecked=True)
        if not service_ready(status):
            raise ServiceError(-32029)


def workspace_locks(group, mode):
    # Exclusive locks cover the entire cutover. Launchers need shared locks to
    # rehash their pinned releases, so retain a shared lease through readiness.
    for service in group:
        fcntl.flock(service.project, mode | fcntl.LOCK_NB)


def workspace_switch(group, restore):
    with ExitStack() as processes:
        for service in group:
            lock_process(processes, service.target)
        for service in group:
            service.switch(restore)


def workspace_start(group, restore):
    workspace_locks(group, fcntl.LOCK_SH)
    for service in group:
        service.confirm(restore, start=True)
    # Recheck every upstream after the last consumer reported readiness.
    for service in group:
        service.confirm(restore)


def workspace_rollback(group):
    # Do not abandon a half-applied group on an SSH hangup. The individual
    # systemd actions have deadlines. A lost reply must be reconciled by reading.
    with ExitStack() as signals:
        for sig in (signal.SIGHUP, signal.SIGTERM):
            signals.callback(signal.signal, sig, signal.signal(sig, signal.SIG_IGN))
        changed = False
        try:
            for service in group:
                service.prepare()
            for service in reversed(group):
                service.stop()
            changed = True
            workspace_switch(group, False)
            workspace_start(group, False)
        except Exception as cause:
            try:
                if changed:
                    workspace_locks(group, fcntl.LOCK_EX)
                    for service in reversed(group):
                        service.stop()
                    workspace_switch(group, True)
                workspace_start(group, True)
            except Exception as recovery:
                # Keep both receipts on disk when either may still be in use.
                raise ServiceError(-32060) from recovery
            for service in group:
                if service.next_revision != service.before["revision"]:
                    with suppress(OSError):
                        service.discard(service.next_revision)
            raise ServiceError(-32059) from cause
        for service in group:
            if service.next_revision != service.before["revision"]:
                with suppress(OSError):
                    service.discard(service.before["revision"])


def workspace_request(method, params):
    targets = workspace_members(method, params)
    with ExitStack() as stack:
        try:
            group = [WorkspaceService(stack, m) for m in targets.values()]
            group[0].lock_graph()
            earlier = {}
            for service in group:
                service.verify(earlier, targets, preflight=method == WORKSPACE_ROLLBACK)
                earlier[service.unit] = service.target
            if method == WORKSPACE_ROLLBACK:
                if all(s.current == s.before["releaseId"] == s.checkpoint["releaseId"] for s in group):
                    raise ServiceError(-32058)
                workspace_locks(group, fcntl.LOCK_EX)
            for service in group:
                service.check(original=True)
        except (ServiceError, PythonEnvironmentError, RosRuntimeError, ProjectDestinationError, ProjectBusy,
                ReleaseUnavailable, OSError, ValueError, RuntimeError, RecursionError) as exc:
            raise ServiceError(-32058) from exc
        if method == WORKSPACE_ROLLBACK:
            workspace_rollback(group)
        return {"members": [s.checkpoint for s in group]}


UNINSTALL_ERRORS = (OSError, ValueError, KeyError, TypeError, RuntimeError, ProjectDestinationError,
                    ProjectLinkError, ProjectBusy, ReleaseProtected, ReleaseUnavailable, ServiceError,
                    PythonEnvironmentError, RosRuntimeError)


class UninstallBlocked(Exception):
    pass


class UninstallPartial(Exception):
    pass


def uninstall_params(method, params):
    keys = {"projectId", "targets"}
    if method == PROJECT_UNINSTALL:
        keys.add("digest")
    if (not isinstance(params, dict) or params.keys() != keys
            or not isinstance(params["projectId"], str) or not PROJECT_ID.fullmatch(params["projectId"])
            or not isinstance(params["targets"], list) or len(params["targets"]) > 256
            or ("digest" in params and (not isinstance(params["digest"], str)
                                         or not SHA256.fullmatch(params["digest"])))):
        raise ValueError
    seen = set()
    for target in params["targets"]:
        if not isinstance(target, dict) or target.keys() != {"environment", "directory"}:
            raise ValueError
        selection = {**target, "projectId": params["projectId"]}
        project_target(selection)
        project_destination(selection)
        key = (target["environment"], target["directory"])
        if key in seen:
            raise ValueError
        seen.add(key)


def mount_id(folder):
    # st_dev alone does not distinguish a bind mount of another project's files.
    with open(f"/proc/self/fdinfo/{folder}", "rb") as info:
        for line in info:
            if line.startswith(b"mnt_id:"):
                return int(line.split()[1])
    raise ValueError


def uninstall_stamp(info):
    return (*project_identity(info), info.st_mode, info.st_size, info.st_nlink, info.st_uid)


def uninstall_tree(parent, name, budget, mount=None, depth=0):
    """Snapshot metadata without following links. Kind-specific validators must authorize every entry."""
    budget[0] -= 1
    if budget[0] < 0 or depth > 128:
        raise ValueError
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    mode = info.st_mode
    if info.st_uid != os.geteuid() or (not stat.S_ISLNK(mode) and mode & 0o7022):
        raise ValueError
    children = None
    stamp = uninstall_stamp(info)
    if stat.S_ISDIR(mode):
        if mount is None:
            mount = mount_id(parent)
        folder = os.open(name, DIR_FLAGS, dir_fd=parent)
        try:
            if not os.path.samestat(info, os.fstat(folder)) or mount_id(folder) != mount:
                raise ValueError
            children = {}
            with os.scandir(folder) as entries:
                for entry in entries:
                    children[entry.name] = uninstall_tree(folder, entry.name, budget, mount, depth + 1)
            if uninstall_stamp(info) != uninstall_stamp(os.fstat(folder)):
                raise ProjectBusy
        finally:
            os.close(folder)
    elif not (stat.S_ISREG(mode) or stat.S_ISLNK(mode)) or info.st_nlink != 1:
        raise ValueError
    elif stat.S_ISLNK(mode):
        stamp += (os.readlink(name, dir_fd=parent),)
    else:
        # Same-size edits to mutable logs or shared files can fall within one filesystem timestamp tick.
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, dir_fd=parent)
        with os.fdopen(fd, "rb") as stream:
            if uninstall_stamp(os.fstat(fd)) != stamp or mount_id(fd) != mount:
                raise ProjectBusy
            content = stream_digest(stream, info.st_size)
            if uninstall_stamp(os.fstat(fd)) != stamp:
                raise ProjectBusy
            stamp += (content,)
    return stamp, children


def uninstall_counts(tree, *, shared=False):
    stamp, children = tree
    if children is None:
        if shared and not stat.S_ISREG(stamp[3]):
            raise ValueError
        return 1, stamp[4]
    count = size = 0
    for name, child in children.items():
        if shared and name in (PROJECT_OWNER, ".jetanvil", ".git", ".ssh"):
            raise ValueError
        files, length = uninstall_counts(child, shared=shared)
        count += files
        size += length
    return count, size


def remove_uninstall_tree(parent, name, tree, mount):
    """Only unlink entries that matched the reviewed inventory, even in private staging."""
    stamp, children = tree
    if uninstall_stamp(os.stat(name, dir_fd=parent, follow_symlinks=False)) != stamp[:7]:
        raise ProjectBusy
    if children is None:
        os.unlink(name, dir_fd=parent)
        return
    folder = os.open(name, DIR_FLAGS, dir_fd=parent)
    try:
        if uninstall_stamp(os.fstat(folder)) != stamp or mount_id(folder) != mount:
            raise ProjectBusy
        for child, subtree in children.items():
            remove_uninstall_tree(folder, child, subtree, mount)
        if not os.path.samestat(os.fstat(folder), os.stat(name, dir_fd=parent, follow_symlinks=False)):
            raise ProjectBusy
        os.rmdir(name, dir_fd=parent)
    finally:
        os.close(folder)


def uninstall_venvs(parent, project, environment):
    for fingerprint in os.listdir(parent):
        if not SHA256.fullmatch(fingerprint):
            raise ValueError
        with ExitStack() as stack:
            folder = directory(stack, parent, fingerprint, False)
            if folder is None:
                raise ProjectBusy
            raw = workspace_file(folder, ENV_RECEIPT, 1024 * 1024)
            if not raw:
                raise ValueError
            identity = decode(raw.decode())["identity"]
            if (not isinstance(identity, dict) or type(identity.get("version")) is not int
                    or identity["version"] != 1 or identity["projectId"] != project
                    or identity["environment"] != environment or not isinstance(identity["pythonVersion"], str)
                    or not re.fullmatch(r"3\.[0-9]{1,3}\.[0-9]{1,3}", identity["pythonVersion"])
                    or hashlib.sha256(canonical(identity)).hexdigest() != fingerprint):
                raise ValueError
            # Keep the original identity for its fingerprint and receipt. Patch changes do not
            # change the venv's site-packages path or its versioned interpreter symlink.
            version = identity["pythonVersion"].rsplit(".", 1)[0]
            if version != PY_VERSION.rsplit(".", 1)[0]:
                raise UninstallBlocked(
                    f"Verify the {environment} environment with Python {version} before uninstalling.")
            environment_spec({key: value for key, value in identity.items()
                              if key not in ("version", "projectId", "environment", "pythonVersion")},
                             check_platform=False)
            # The preview describes this tree exactly, so it must not leave a note in it.
            verified_environment(folder, identity, lambda: None, remember=False)


class UninstallPlan:
    """Discover project-owned roots, pin launch and publication locks, then retire an exact preview."""

    def __init__(self, stack, request):
        self.stack = stack
        self.project = request["projectId"]
        self.targets = request["targets"]
        self.items = []
        self.roots = []
        self.absent = []
        self.empty = []
        self.budget = [500_000]
        self.releases = set()
        self.paths = set()
        self.blockers = []
        try:
            self.home, parent = environment_home(stack)
            base = directory(stack, parent, ".jetanvil", False)
            graph = directory(stack, base, "services", False) if base is not None else None
            if base is None:
                self.absent.append((parent, ".jetanvil"))
            elif graph is None:
                self.absent.append((base, "services"))
            self.check_services(graph)
            if base is not None:
                for category in ("processes", "services", "environments", "projects"):
                    self.inventory(base, category)
            direct = {}
            for target in self.targets:
                if not target["directory"].startswith(".jetanvil/"):
                    if target["directory"] in direct:
                        raise UninstallBlocked("The same custom directory is configured for multiple environments.")
                    direct[target["directory"]] = target["environment"]
            configured = set(direct)
            self.link_targets(direct)
            for path, environment in sorted(direct.items()):
                self.direct_staging(path)
                self.deployment({"projectId": self.project, "environment": environment, "directory": path},
                                require_link=path not in configured)
            if sum(item["bytes"] for item in self.items) > 2**53 - 1:
                raise ValueError
        except UninstallBlocked as exc:
            self.blockers.append(str(exc))
        except (BlockingIOError, ProjectBusy):
            self.blockers.append("Project in use. Stop processes, debug sessions, project shells and transfers first.")
        except ProjectLinkError:
            self.blockers.append("A project link changed or cannot be verified. Check ~/JetAnvil before uninstalling.")
        except UNINSTALL_ERRORS:
            self.blockers.append("Unsafe or unrecognized project data. Verify ownership, receipts and file integrity.")
        if self.blockers:
            # Never describe a partial inventory as the set of items that will be removed.
            self.items.clear()
        self.digest = hashlib.sha256(canonical({
            "projectId": self.project, "targets": self.targets, "items": self.items, "blockers": self.blockers,
            "evidence": [(name, tree) for _, name, tree in self.roots],
        })).hexdigest()

    def add(self, environment, kind, path, counts, **details):
        if path in self.paths or len(self.items) >= 2048:
            raise ValueError
        self.paths.add(path)
        self.items.append({"environment": environment, "kind": kind, "path": path,
                           "files": counts[0], "bytes": counts[1], **details})

    def include(self, parent, name, folder=None):
        tree = uninstall_tree(parent, name, self.budget)
        if folder is not None and tree[0] != uninstall_stamp(os.fstat(folder)):
            raise ProjectBusy
        self.roots.append((parent, name, tree))
        return tree

    def check_services(self, graph):
        reason = "Stop, disable and remove installed project services before uninstalling."
        if graph is not None:
            fcntl.flock(graph, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # A stopped service may still hold a ROS provider or depend on the project at boot.
            for project in os.listdir(graph):
                if not PROJECT_ID.fullmatch(project):
                    continue
                with ExitStack() as group:
                    parent = directory(group, graph, project, False)
                    if parent is None:
                        raise ProjectBusy
                    for environment in os.listdir(parent):
                        if not PROJECT_ENV.fullmatch(environment):
                            continue
                        with ExitStack() as env:
                            folder = directory(env, parent, environment, False)
                            if folder is None:
                                raise ProjectBusy
                            revisions = {name.split(".")[0] for name in os.listdir(folder)
                                         if re.fullmatch(r"[a-f0-9]{64}\.(?:py|json)", name)}
                            for revision in revisions:
                                if project == self.project:
                                    raise UninstallBlocked(reason)
                                request = service_receipt(folder, revision)["request"]
                                provider = request.get("ros2", {}).get("provider", {})
                                upstream = request.get("orchestration", {}).get("dependsOn", ())
                                if any(ref.get("projectId") == self.project for ref in (request, provider, *upstream)):
                                    raise UninstallBlocked(
                                        f"Remove the dependent service for {project} / {environment} first.")
        for wants in (False, True):
            _, folder = unit_directory(self.stack, self.home, False, wants)
            if folder is not None:
                for name in os.listdir(folder):
                    match = SERVICE_NAME.fullmatch(name)
                    if match and match[1] == self.project:
                        raise UninstallBlocked(reason)

    def check_staging(self, parent):
        prefix = ".uninstall-" + self.project + "-"
        with os.scandir(parent) as entries:
            if any(entry.name.startswith(prefix) for entry in entries):
                raise UninstallBlocked(
                    f"An earlier uninstall was incomplete. Inspect {prefix}* in the remote parent directories.")

    def direct_staging(self, path):
        # A partial retirement may have moved the entire configured directory, leaving only its parent.
        with ExitStack() as stack:
            parent = os.open("/" if path.startswith("/") else self.home, DIR_FLAGS)
            stack.callback(os.close, parent)
            for part in project_parts(path.removeprefix("/"))[:-1]:
                try:
                    parent = os.open(part, DIR_FLAGS, dir_fd=parent)
                except FileNotFoundError:
                    return
                stack.callback(os.close, parent)
            self.check_staging(parent)

    def recheck_missing(self):
        # Missing graph and UUID directories had no descriptors to lock during discovery.
        # Reject a newly installed first service or environment, including in another session.
        for parent, name in self.absent:
            try:
                os.stat(name, dir_fd=parent, follow_symlinks=False)
            except FileNotFoundError:
                continue
            raise ProjectBusy
        if any(os.listdir(root) for root in self.empty):
            raise ProjectBusy

    def inventory(self, base, category):
        parent = directory(self.stack, base, category, False)
        if parent is None:
            self.absent.append((base, category))
            return
        self.check_staging(parent)
        root = directory(self.stack, parent, self.project, False)
        if root is None:
            self.absent.append((parent, self.project))
            return
        fcntl.flock(root, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if not os.listdir(root):
            self.empty.append(root)
            return
        _, children = self.include(parent, self.project, root)
        for environment, tree in sorted(children.items()):
            target = {"projectId": self.project, "environment": environment}
            project_identity_params(target)
            path = f".jetanvil/{category}/{self.project}/{environment}"
            if category == "projects":
                self.managed(target, path, tree)
                continue
            folder = directory(self.stack, root, environment, False)
            if folder is None:
                raise ProjectBusy
            fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if category == "environments":
                try:
                    uninstall_venvs(folder, self.project, environment)
                except UNINSTALL_ERRORS as exc:
                    raise UninstallBlocked(f"Python environment changed or cannot be verified for {environment}.") from exc
                kind = "python"
            elif category == "processes":
                if tree[1]:
                    raise ValueError
                kind = "process"
            else:
                for name, (stamp, _) in tree[1].items():
                    if (name not in (SERVICE_LOG, SERVICE_LOG + ".1")
                            or not stat.S_ISREG(stamp[3]) or stat.S_IMODE(stamp[3]) != 0o600):
                        raise ValueError
                kind = "logs"
            self.add(environment, kind, path, uninstall_counts(tree))

    def managed(self, target, path, tree):
        selection = {**target, "directory": path}
        project_target(selection)
        project_destination(selection)
        children = tree[1]
        if not children:
            raise ValueError
        if PROJECT_OWNER in children:
            self.deployment(selection, tree)
        else:
            for name, child in sorted(children.items()):
                self.managed(target, path + "/" + name, child)

    def link_targets(self, direct):
        # A verified alias can recover a custom directory that disappeared from local settings.
        # Never traverse arbitrary link targets. Open safe path components and require both receipts.
        folder = project_folder(self.stack, ["JetAnvil"], False, False, recheck=True)
        if folder is None:
            return
        self.check_staging(folder)
        for name in sorted(os.listdir(folder)):
            if not PROJECT_LINK_NAME.fullmatch(name):
                continue
            try:
                target = Path(os.readlink(name, dir_fd=folder))
            except OSError:
                continue
            if not target.is_absolute() or target.name != "current":
                continue
            root = target.parent
            if root.is_relative_to(self.home / ".jetanvil"):
                continue
            path = str(root)
            if root.is_relative_to(self.home):
                path = str(root.relative_to(self.home))
            if path in direct or str(root) in direct:
                continue
            try:
                with ExitStack() as stack:
                    parts = project_destination({"directory": path, "projectId": self.project, "environment": "dev"})
                    owner = project_folder(stack, *parts, False, recheck=True)
                    if owner is None:
                        continue
                    raw = workspace_file(owner, PROJECT_OWNER, 512)
                    if not raw:
                        continue
                    record = decode(raw.decode())
                    if not isinstance(record, dict) or record.get("projectId") != self.project:
                        continue
            except UNINSTALL_ERRORS:
                continue
            environment = record["environment"]
            params = {"projectId": self.project, "environment": environment, "directory": path}
            project_identity_params(params)
            with ExitStack() as stack:
                owner, releases = project_root(stack, params, False, recheck=True)
                if releases is None:
                    raise ProjectBusy
                alias = ProjectLink(params, name)
                alias.inspect(stack, owner)
                if alias.pending:
                    raise ProjectBusy
                current = current_project(owner)
                if current:
                    version = directory(stack, releases, current, False)
                    if version is None:
                        raise ProjectBusy
                    manifest = workspace_file(version, MANIFEST, MAX_RESPONSE)
                    if not manifest:
                        raise ValueError
                    path = decode(manifest.decode())["directory"]
                    if self.home / path != root:
                        raise ValueError
            direct[path] = environment

    def deployment(self, params, tree=None, *, require_link=False):
        # Managed UUID ancestors are already exclusively locked by inventory().
        root, releases = project_root(self.stack, params, False, recheck=tree is not None, exclusive=True)
        if root is None and tree is None and not require_link:
            return
        if releases is None:
            raise ProjectDestinationError
        path = params["directory"]
        environment = params["environment"]
        if tree is None:
            parent = os.open("..", DIR_FLAGS, dir_fd=root)
            self.stack.callback(os.close, parent)
            tree = self.include(parent, Path(path).name, root)
        elif uninstall_stamp(os.fstat(root)) != tree[0]:
            raise ProjectBusy
        children = tree[1]
        if set(children) - {PROJECT_OWNER, PROJECT_COUNTER, PROJECT_LINK, "current", "shared", "releases"}:
            raise ValueError
        current = current_project(root)
        counter = project_counter(root, releases, params)
        ids = sorted(os.listdir(releases))
        if current is not None and current not in ids:
            raise ValueError
        stable, numbers = [], set()
        count = size = 0
        for revision in ids:
            if not SHA256.fullmatch(revision) or revision in self.releases or len(self.releases) >= 8192:
                raise ValueError
            self.releases.add(revision)
            with ExitStack() as stack:
                folder = directory(stack, releases, revision, False)
                if folder is None or set(os.listdir(folder)) - {MANIFEST, RELEASE_STABLE, "files"}:
                    raise ValueError
                saved, source = project_release(stack, releases, revision, params, folder=folder)
                pin = os.dup(source)
                self.stack.callback(os.close, pin)
                fcntl.flock(pin, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if not project_tree(source, saved["files"], launch_identities(source, saved["files"])):
                    raise ValueError
                if release_stable(folder, revision, saved):
                    stable.append(revision)
                if "number" in saved:
                    if saved["number"] > counter or saved["number"] in numbers:
                        raise ValueError
                    numbers.add(saved["number"])
                count += len(saved["files"])
                size += sum(item["size"] for item in saved["files"])
        self.add(environment, "deployment", path, (count, size), releaseIds=ids, stableIds=stable, current=current)
        if "shared" in children:
            if children["shared"][1] is None:
                raise ValueError
            self.add(environment, "shared", path + "/shared", uninstall_counts(children["shared"], shared=True))
        if PROJECT_LINK in children:
            data = workspace_file(root, PROJECT_LINK, 512)
            if not data:
                raise ProjectLinkError
            name = decode(data.decode())["name"]
            if not isinstance(name, str) or not PROJECT_LINK_NAME.fullmatch(name):
                raise ProjectLinkError
            alias = ProjectLink(params, name)
            folder = alias.inspect(self.stack, root)
            if not alias.pending:
                link = self.include(folder, name)
                if alias.receipt(folder, name) != alias.saved:
                    raise ProjectLinkError
                self.add(environment, "link", "JetAnvil/" + name, uninstall_counts(link))
                return
        if require_link:
            raise ProjectLinkError

    def remove(self):
        # No mutation before *all* receipts, locks, digests and snapshots have matched.
        staged = []
        try:
            for parent, name, tree in self.roots:
                if uninstall_stamp(os.stat(name, dir_fd=parent, follow_symlinks=False)) != tree[0][:7]:
                    raise ProjectBusy
            self.recheck_missing()
            for parent, name, tree in sorted(self.roots, key=lambda row: row[2][1] is None):
                private = ".uninstall-" + self.project + "-" + secrets.token_hex(16)
                move_private(parent, name, private)
                staged.append((parent, name, private, tree))
            verified = []
            budget = [500_000]
            for parent, _, private, (stamp, children) in staged:
                tree = uninstall_tree(parent, private, budget)
                # renameat2 changes only the root ctime.
                if tree[0][:2] != stamp[:2] or tree[0][3:] != stamp[3:] or tree[1] != children:
                    raise ProjectBusy
                verified.append((parent, private, tree))
            self.recheck_missing()
        except BaseException:
            failed = False
            for parent, name, private, tree in reversed(staged):
                try:
                    move_private(parent, private, name)
                    # Symlink ctime changed. Its public name is restored, but the receipt is stale.
                    failed |= tree[1] is None
                except OSError:
                    failed = True
            if failed:
                raise UninstallPartial
            raise
        try:
            for parent, private, tree in verified:
                remove_uninstall_tree(parent, private, tree, mount_id(parent))
                os.fsync(parent)
        except BaseException as exc:
            raise UninstallPartial from exc


def uninstall_request(rid, method, params):
    try:
        uninstall_params(method, params)
    except (ValueError, ProjectDestinationError):
        return packet(rid, code=-32602, message="Invalid project uninstall parameters.")
    with ExitStack() as stack:
        plan = UninstallPlan(stack, params)
        result = {"projectId": plan.project, "digest": plan.digest}
        if method == UNINSTALL_PREVIEW:
            return packet(rid, result={**result, "items": plan.items, "blockers": plan.blockers})
        if plan.blockers:
            return packet(rid, code=-32068, message="No safe project uninstall is available. Check the preview.")
        if plan.digest != params["digest"]:
            return packet(rid, code=-32069, message="The uninstall preview changed. Review it again.")
        if not plan.items:
            return packet(rid, code=-32068, message="No remote project data to uninstall.")
        try:
            plan.remove()
        except UninstallPartial:
            return packet(rid, code=-32070, message="Uninstall incomplete. Inspect the remote staging directories.")
        except UNINSTALL_ERRORS:
            return packet(rid, code=-32068, message="Could not safely stage this project for uninstall.")
        return packet(rid, result={**result, "removed": True})


class Session:
    initialized = False
    previous_ticks = None
    process = None
    process_used = False
    transfer = None
    job = None
    frame = None

    def process_request(self, method, params):
        if self.transfer is not None or self.job is not None or self.frame is not None:
            raise ProjectBusy
        if method in (PROCESS_START, DEBUG_START):
            if self.process_used:
                raise ProjectBusy
            self.process = DebugProcess(params) if method == DEBUG_START else TerminalProcess(params)
            self.process_used = True
            for sig in (signal.SIGHUP, signal.SIGTERM):
                signal.signal(sig, disconnect_terminal)
            details = self.process.details if method == DEBUG_START else {"mode": params["mode"]}
            return {"sessionId": self.process.session_id, "pid": self.process.child.pid,
                    "releaseId": params["releaseId"], **details}
        if (self.process is None or not isinstance(params, dict)
                or isinstance(self.process, DebugProcess) != (method in DEBUG_METHODS)
                or params.get("sessionId") != self.process.session_id):
            raise ValueError
        if method in (PROCESS_POLL, DEBUG_POLL):
            result = self.process.poll(params)
            if result["status"] == "exited":
                self.close()
            return result
        if params.keys() != {"sessionId"}:
            raise ValueError
        self.close()
        return {"sessionId": params["sessionId"], "stopped": True}

    def close(self):
        self.frame = None
        if self.process is not None:
            process, self.process = self.process, None
            process.close()
        if self.job is not None:
            self.job.close()
            self.job = None
        if self.transfer is not None:
            self.transfer.close()
            self.transfer = None

    def frame_chunk(self, params):
        if self.transfer is not None or self.job is not None or not isinstance(params, dict):
            raise ValueError
        if params.keys() == {"abort"} and params["abort"] is True:
            self.frame = None
            return {"aborted": True}
        if (params.keys() != {"imageSha256", "offset", "data"} or not isinstance(params["imageSha256"], str)
                or not SHA256.fullmatch(params["imageSha256"]) or type(params["offset"]) is not int
                or not 0 <= params["offset"] < FRAME_SIZE):
            raise ValueError
        if params["offset"] == 0:
            self.frame = Frame(params["imageSha256"])
        if self.frame is None:
            raise ValueError
        return self.frame.append(params["imageSha256"], params["offset"], decoded_chunk(params["data"]))

    def job_request(self, method, params, job_type, frame=None):
        if method in (START, DEPLOY_START):
            if self.transfer is not None or self.job is not None:
                raise ValueError
            self.job = job_type(params, frame) if method == DEPLOY_START else job_type(params)
            return {"jobId": self.job.job_id}
        if not isinstance(self.job, job_type) or self.job.job_id != params["jobId"]:
            raise ValueError
        if method in (CANCEL, DEPLOY_CANCEL):
            result = {"canceled": self.job.close()}
            self.job = None
            return result
        result = self.job.poll()
        if result["status"] != "running":
            self.close()
        return result

    def video(self, method, params):
        if not isinstance(params, dict):
            raise ValueError
        if method == VIDEO_START:
            if (self.transfer is not None or self.job is not None or params.get("operation") not in ("run", "verify")
                    or "imageSha256" in params or not isinstance(params.get("videoSha256"), str)
                    or not SHA256.fullmatch(params["videoSha256"])):
                raise ValueError
            if "capture" in params:
                if params["operation"] != "run":
                    raise ValueError
                require_capture(params["capture"])
            deployment_params(DEPLOY_START, {k: v for k, v in params.items() if k not in ("videoSha256", "capture")})
            self.job = VideoJob(params)
            return {"jobId": self.job.job_id}
        if not isinstance(self.job, VideoJob) or params.get("jobId") != self.job.job_id:
            raise ValueError
        if method in (VIDEO_FRAME, VIDEO_FINISH, VIDEO_NEXT):
            return self.job.receive(method, params)
        if params.keys() != {"jobId"}:
            raise ValueError
        if method == VIDEO_CANCEL:
            result = {"canceled": self.job.close()}
            self.job = None
            return result
        result = self.job.poll()
        if result["status"] not in ("running", "ready", "frame"):
            self.close()
        return result

    def artifacts(self, method, params, data):
        if method in (ART_STATUS, BEGIN):
            if self.transfer is not None:
                raise ValueError
            begin = method == BEGIN
            with ExitStack() as stack:
                _, objects, previous = artifact_workspace(stack, params, create=begin, exclusive=begin)
                needed = [f["role"] for f in params["files"] if object_status(objects, f, previous) != "verified"]
                current = not needed and previous == {"version": 1, **params}
                result = {"files": params["files"], "needed": needed, "current": current}
                if begin and not current:
                    self.transfer = Transfer(params, previous, objects, needed)
                    result["token"] = self.transfer.token
                return result
        if self.transfer is None or self.transfer.token != params["token"]:
            raise ValueError
        if method == CHUNK:
            return self.transfer.chunk(params, data)
        result = self.transfer.commit() if method == COMMIT else {"aborted": True}
        self.close()
        return result

    def project(self, method, params, data):
        if method in (PROJECT_STATUS, PROJECT_BEGIN):
            if self.transfer is not None:
                raise ProjectBusy
            self.transfer = ProjectTransfer(params)
            result = self.transfer.plan(method == PROJECT_BEGIN)
            if "token" not in result:
                self.close()
            return result
        if self.transfer is None and method == PROJECT_ABORT:
            return {"aborted": True}
        if not isinstance(self.transfer, ProjectTransfer) or self.transfer.token != params["token"]:
            raise ProjectBusy
        if method == PROJECT_CHUNK:
            return self.transfer.chunk(params, data)
        result = self.transfer.commit() if method == PROJECT_COMMIT else {"aborted": True}
        self.close()
        return result

    def files(self, method, params, data):
        if method in (FILES_LIST, FILES_BEGIN):
            if self.transfer is not None:
                raise ProjectBusy
            self.transfer = RemoteFiles(params)
            result = self.transfer.begin()
            if method == FILES_LIST:
                self.close()
            return result
        if self.transfer is None and method == FILES_ABORT:
            return {"aborted": True}
        if not isinstance(self.transfer, RemoteFiles) or self.transfer.token != params["token"]:
            raise RemoteFileError(-32036)
        if method == FILES_CHUNK:
            return self.transfer.chunk(params, data)
        result = self.transfer.commit() if method == FILES_COMMIT else {"aborted": True}
        self.close()
        return result

    def error(self, rid, code, message):
        self.close()
        return packet(rid, code=code, message=message)

    def handle(self, raw: bytes) -> bytes:
        try:
            request = decode(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            return self.error(None, code=-32700, message="Invalid UTF-8 JSON.")
        if (not isinstance(request, dict) or request.get("jsonrpc") != "2.0"
                or type(request.get("id")) is not int or abs(request["id"]) > 2**53 - 1
                or not isinstance(request.get("method"), str)
                or request.keys() - {"id", "jsonrpc", "method", "params"}):
            return self.error(None, code=-32600, message="Invalid request.")
        rid, method, params = request["id"], request["method"], request.get("params", {})
        if method != "initialize" and method not in METHODS:
            return self.error(rid, code=-32601, message="Unknown method.")
        if method == "initialize":
            if self.initialized:
                return self.error(rid, code=-32003, message="Runner already initialized.")
            if (not isinstance(params, dict) or params.keys() != {"protocolVersion"}
                    or type(params["protocolVersion"]) is not int):
                return self.error(rid, code=-32602, message="Invalid initialization parameters.")
            if params["protocolVersion"] != 1:
                return self.error(rid, code=-32002, message="Unsupported protocol version.")
            self.initialized = True
            result = {"protocolVersion": 1, "runnerVersion": "0.2.59", "capabilities": METHODS}
            if BUNDLE is not None:
                # Bind separate SSH workers to this boot, root filesystem and login.
                # Older or restricted targets can still use the main connection.
                with suppress(OSError):
                    root = os.stat("/")
                    identity = Path("/proc/sys/kernel/random/boot_id").read_bytes()
                    identity += f":{os.geteuid()}:{root.st_dev}:{root.st_ino}".encode()
                    result["workerTarget"] = hashlib.sha256(identity).hexdigest()
            return packet(rid, result=result)
        if not self.initialized:
            return self.error(rid, code=-32001, message="Initialize the runner first.")
        if method == PROCESS_DASHBOARD:
            return packet(rid, result=process_dashboard(self.process, params))
        if method in PROCESS_METHODS or method in DEBUG_METHODS:
            try:
                return packet(rid, result=self.process_request(method, params))
            except DebugAdapterError as error:
                return self.error(rid, code=error.code, message=str(error))
            except (PythonEnvironmentError, RosRuntimeError) as error:
                return packet(rid, code=error.code, message=str(error))
            except ProjectDestinationError:
                return packet(rid, code=-32016, message="Release missing or changed. Verify the deployment.")
            except ProjectBusy:
                return packet(rid, code=-32017, message="Project or process session busy.")
            except (ValueError, OSError, RecursionError, RuntimeError, subprocess.SubprocessError):
                return packet(rid, code=-32018, message="Invalid runtime, terminal or process session.")
        if self.process_used:
            return packet(rid, code=-32017, message="This connection is dedicated to a process.")
        if method in (DEBUGPY_INSPECT, DEBUGPY_INSTALL):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32017, message="Another operation is active.")
            try:
                return packet(rid, result=debugpy_request(method, params))
            except (DebugAdapterError, PythonEnvironmentError, RosRuntimeError) as error:
                return packet(rid, code=error.code, message=str(error))
            except ProjectDestinationError:
                return packet(rid, code=-32016, message="Release missing or changed. Verify the deployment.")
            except ProjectBusy:
                return packet(rid, code=-32017, message="Project or process session busy.")
            except (ValueError, RecursionError):
                return packet(rid, code=-32602, message="Invalid debugpy request.")
        if method in FILES_METHODS:
            if (self.job is not None or self.frame is not None
                    or (self.transfer is not None and not isinstance(self.transfer, RemoteFiles))):
                return packet(rid, code=-32015, message="Another operation is active.")
            try:
                data = remote_file_params(method, params)
            except (ValueError, RecursionError):
                return self.error(rid, -32602, "Invalid remote file parameters.")
            try:
                return packet(rid, result=self.files(method, params, data))
            except RemoteFileError as error:
                return self.error(rid, error.code, str(error))
            except ProjectDestinationError:
                return self.error(rid, -32013, "A valid deployed project is required.")
            except ProjectBusy:
                return self.error(rid, -32015, "Deployment busy or changed. Refresh and try again.")
            except UnsupportedStaging:
                return self.error(rid, -32006, "Uploads need hard links and /proc/self/fd support.")
            except (OSError, ValueError, RecursionError):
                return self.error(rid, -32034, RemoteFileError.messages[-32034])
        if isinstance(self.transfer, RemoteFiles):
            return self.error(rid, -32015, "Finish the current file transfer first.")
        if method in SERVICE_METHODS or method in WORKSPACE_METHODS or method in (SESSION_STATUS, SESSION_CONTROL):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32028, message="Another operation is active.")
            try:
                if method in (SESSION_STATUS, SESSION_CONTROL):
                    return packet(rid, result=manager_request(method, params))
                handler = workspace_request if method in WORKSPACE_METHODS else service_request
                return packet(rid, result=handler(method, params))
            except NativeLibraryError as error:
                return packet(rid, code=-32074, message="Incompatible native dependencies.", data=error.args[0])
            except (ServiceError, PythonEnvironmentError, RosRuntimeError) as error:
                return packet(rid, code=error.code, message=str(error))
            except (ValueError, RecursionError):
                return packet(rid, code=-32602, message="Invalid service request.")
            except ProjectBusy:
                return packet(rid, code=-32028, message="The project or service is busy.")
            except (ReleaseUnavailable, ProjectDestinationError):
                return packet(rid, code=-32025, message="The service requires a verified deployment.")
        if method in (APT_INSPECT, APT_INSTALL):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32054, message=AptError.messages[-32054])
            try:
                apt_params(method, params)
            except (ValueError, RecursionError):
                return packet(rid, code=-32602, message="Invalid APT request.")
            try:
                return packet(rid, result=apt_request(params))
            except AptError as error:
                return packet(rid, code=error.code, message=str(error))
            except (OSError, ValueError, subprocess.SubprocessError):
                return packet(rid, code=-32050, message=AptError.messages[-32050])
        if method in (ENV_INSPECT, ENV_INSTALL, ENV_RESOLVE, ENV_PREPARE):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32023, message="Another operation is active.")
            try:
                request = params.get("request") if method == ENV_PREPARE and isinstance(params, dict) else params
                if not isinstance(request, dict) or not {"projectId", "environment"} <= request.keys():
                    raise ValueError
                project_identity_params(request)
                spec = {k: v for k, v in request.items() if k not in ("projectId", "environment")}
                if method == ENV_RESOLVE and "lock" in spec:
                    raise ValueError
                environment_spec(spec)
                if method == ENV_PREPARE:
                    return packet(rid, result=prepare_environment(params, spec))
                if method == ENV_RESOLVE:
                    return packet(rid, result=resolve_python_environment(params, spec))
                return packet(rid, result=python_environment(params, spec, method == ENV_INSTALL))
            except ValueError:
                return packet(rid, code=-32602, message="Invalid Python environment parameters.")
            except PythonEnvironmentError as error:
                return packet(rid, code=error.code, message=str(error), data=error.data)
        if method in (WEB_PROBE, DEVICE_HEADLESS, DEVICE_RUNTIME):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32015, message="Another operation is active.")
            try:
                if method == DEVICE_HEADLESS and params != {}:
                    raise ValueError
                if method == DEVICE_RUNTIME:
                    return packet(rid, result=device_runtime(params))
                return packet(rid, result=web_probe(params) if method == WEB_PROBE else inspect_headless())
            except ValueError:
                return packet(rid, code=-32602, message="Invalid read-only device query.")
        if method == DEVICE_SAMPLE:
            if request.get("params") != {}:
                return packet(rid, code=-32602, message="Device sampling takes no parameters.")
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32015, message="Another operation is active.")
            result, self.previous_ticks = device_sample(self.previous_ticks)
            return packet(rid, result=result)
        if method in (UNINSTALL_PREVIEW, PROJECT_UNINSTALL):
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32015, message="Another operation is active.")
            return uninstall_request(rid, method, params)
        if method == PROJECT_LIBRARIES:
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32015, message="Another operation is active.")
            try:
                return packet(rid, result=project_libraries(params))
            except (ValueError, RecursionError):
                return packet(rid, code=-32602, message="Invalid binary check request.")
            except (ProjectBusy, ProjectDestinationError, RosRuntimeError, ReleaseUnavailable, OSError):
                return packet(rid, code=-32025, message="Check the verified binary release.")
        if method == PROJECT_INSPECT or method in RELEASE_METHODS:
            if self.transfer is not None or self.job is not None or self.frame is not None:
                return packet(rid, code=-32015, message="Another operation is active.")
            try:
                if method in RELEASE_METHODS and method != PROJECT_HISTORY:
                    project_selection(params, method)
                else:
                    if not isinstance(params, dict) or params.keys() != PROJECT_TARGET:
                        raise ValueError
                    project_target(params)
            except ValueError:
                return packet(rid, code=-32602, message="Invalid project or release parameters.")
            try:
                if method in RELEASE_METHODS:
                    return packet(rid, result=project_versions(method, params))
                return packet(rid, result=inspect_project(params))
            except PythonEnvironmentError as error:
                return packet(rid, code=error.code, message=str(error))
            except ComparisonUnavailable:
                return packet(rid, code=-32067, message="Choose a changed UTF-8 text file up to 256 KiB per side.")
            except ReleaseProtected:
                return packet(rid, code=-32066, message="Release protected, in use, changed or unsafe to manage.")
            except ReleaseUnavailable:
                return packet(rid, code=-32025, message="Release is missing, modified or cannot be rolled back.")
            except ProjectDestinationError:
                return packet(rid, code=-32013, message="Unsafe destination or conflicting identity.")
            except ProjectBusy:
                return packet(rid, code=-32015, message="Deployment busy or changed. Refresh and try again.")
            except (OSError, ValueError, RecursionError):
                return packet(rid, code=-32019, message="Cannot verify the release or application lock.")
        if isinstance(self.transfer, ProjectTransfer) and method not in PROJECT_METHODS:
            return self.error(rid, -32015, "Finish the current project transfer first.")
        if method in VIDEO_METHODS:
            self.frame = None
            try:
                return packet(rid, result=self.video(method, params))
            except CaptureFailure as error:
                return self.error(rid, -32012, str(error))
            except OverflowError:
                return self.error(rid, -32012, "Video exceeds the limit of 100000 frames.")
            except ToolUnavailable:
                return self.error(rid, -32012, "Video inference requires a native ARM64 Jetson and compatible app.")
            except (ValueError, OSError, RecursionError, RuntimeError):
                return self.error(rid, -32012, "Video request, frame sequence or active deployment rejected.")
        if isinstance(self.job, VideoJob):
            return self.error(rid, -32012, "Finish the current video job first.")
        if method == DEPLOY_FRAME:
            try:
                return packet(rid, result=self.frame_chunk(params))
            except ValueError:
                return self.error(rid, -32011, "Invalid RGB frame, transfer state or digest.")
        # A frame belongs to one contiguous sequence of calls. Any intervening
        # request discards it, including requests for an unrelated workspace.
        frame, self.frame = self.frame, None
        if method in DEPLOY_METHODS:
            try:
                deployment_params(method, params)
            except (ValueError, RecursionError):
                return self.error(rid, -32602, "Invalid deployment parameters.")
            try:
                return packet(rid, result=self.job_request(method, params, DeploymentJob, frame))
            except FrameError:
                return self.error(rid, -32011, "A complete matching RGB frame and sealed memory are required.")
            except ToolUnavailable:
                return self.error(rid, -32010, "A native ARM64 Jetson and compatible ARM64 ELF application are required.")
            except (ValueError, OSError, RecursionError, RuntimeError):
                return self.error(rid, -32009, "Deployment job or workspace rejected.")
        if method in ENGINE_METHODS:
            try:
                engine_params(method, params)
            except (ValueError, RecursionError):
                return self.error(rid, -32602, "Invalid engine parameters.")
            try:
                return packet(rid, result=self.job_request(method, params, EngineJob))
            except ToolUnavailable:
                return self.error(rid, -32008, "Native ARM64 Jetson with TensorRT trtexec required.")
            except (ValueError, OSError, RecursionError, RuntimeError):
                return self.error(rid, -32007, "Engine job or workspace rejected.")
        if self.job is not None:
            return self.error(rid, -32009 if isinstance(self.job, DeploymentJob) else -32007,
                              "Finish the current job first.")
        if method in PROJECT_METHODS:
            try:
                data = project_params(method, params)
            except PythonEnvironmentError as error:
                return self.error(rid, error.code, str(error))
            except (ValueError, RecursionError):
                return self.error(rid, -32602, "Invalid project transfer parameters.")
            try:
                return packet(rid, result=self.project(method, params, data))
            except (PythonEnvironmentError, ServiceError) as error:
                return self.error(rid, error.code, str(error))
            except ProjectDestinationError:
                return self.error(rid, -32013, "Unsafe project destination or conflicting project identity.")
            except ProjectLinkError:
                return self.error(rid, -32065, "Unsafe or occupied project link under ~/JetAnvil. Choose another name.")
            except ReleaseProtected:
                return self.error(rid, -32066, "Deployment counter is damaged, exhausted or has changed.")
            except ProjectBusy:
                return self.error(rid, -32015, "The destination is busy or has changed. Preview again.")
            except (OSError, ValueError, RecursionError):
                return self.error(rid, -32014, "Project storage or integrity check failed.")
        if method in ARTIFACT_METHODS:
            try:
                data = artifact_params(method, params)
            except (ValueError, RecursionError):
                return self.error(rid, -32602, "Invalid artifact parameters.")
            try:
                return packet(rid, result=self.artifacts(method, params, data))
            except UnsupportedStaging:
                return self.error(rid, -32006, "Artifact transfers need hard links and /proc/self/fd support.")
            except (OSError, ValueError, RecursionError):
                return self.error(rid, -32005, "Artifact state, storage or integrity check failed.")
        if method in (STATUS, PREPARE):
            try:
                data = workspace_params(params, method == PREPARE)
            except (ValueError, RecursionError):
                return self.error(rid, code=-32602, message="Invalid workspace parameters or digest.")
            try:
                return packet(rid, result=workspace(params, data))
            except (ValueError, OSError, RecursionError):
                return self.error(rid, code=-32004, message="Remote workspace is unsafe, busy or inaccessible.")
        try:
            sample = None if BUNDLE is not None else ROOT / "orin-sample.json"
            available = BUNDLE is not None or (sample.is_file() and not sample.is_symlink())
            if method == DISCOVER and params == {}:
                result = {"devices": [local_device()]}
                if available:
                    result["devices"].append(SAMPLE)
            elif method == INSPECT and params == {"deviceId": "local"}:
                result = inspect_local()
            elif method == INSPECT and params == {"deviceId": SAMPLE["id"]} and available:
                result = BUNDLE["sample"] if BUNDLE is not None else decode(read_text(sample, MAX_RESPONSE))
                if not isinstance(result, dict) or result.get("deviceId") != SAMPLE["id"]:
                    raise ValueError("Invalid sample identity")
            else:
                return self.error(rid, code=-32602, message="Invalid parameters or unknown device.")
            output = packet(rid, result=result)
            if len(output) <= MAX_RESPONSE:
                return output
            return self.error(rid, code=-32603, message="Device response exceeds size limit.")
        except (OSError, ValueError, RecursionError):
            return self.error(rid, code=-32603, message="Unable to inspect this device.")


def main() -> None:
    session = Session()
    try:
        while line := sys.stdin.buffer.readline(MAX_REQUEST + 1):
            if len(line) > MAX_REQUEST:
                while line and not line.endswith(b"\n"):
                    line = sys.stdin.buffer.readline(MAX_REQUEST + 1)
                response = session.error(None, code=-32600, message="Request exceeds size limit.")
            else:
                response = session.handle(line)
            sys.stdout.buffer.write(response)
            sys.stdout.buffer.flush()
    finally:
        session.close()


if __name__ == "__main__":
    if BUNDLE is None and len(sys.argv) == 3 and sys.argv[1] == "--jetanvil-service":
        try:
            service_boot(sys.argv[2])
        except RosRuntimeError as error:
            sys.exit(str(error))
        except Exception:
            sys.exit("JetAnvil service could not verify or launch this deployment.")
    try:
        main()
    except BrokenPipeError:
        pass
