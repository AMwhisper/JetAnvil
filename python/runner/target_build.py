"""Single-use SSH build worker. Only the controller speaks on stdin and stdout."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import subprocess
import sys
import sysconfig
import tempfile
import time
from contextlib import suppress

CHUNK = 256 * 1024
MAX_FILES = 2000
MAX_BYTES = 8 * 1024**3


class BuildError(Exception):
    """An actionable error without SSH credentials, raw process metadata or tracebacks."""


def emit(**fields):
    print(json.dumps(fields, separators=(",", ":")), flush=True)


def receive():
    line = sys.stdin.buffer.readline(512 * 1024 + 1)
    if not line:
        raise EOFError
    if not line.endswith(b"\n") or len(line) > 512 * 1024:
        raise ValueError
    message = json.loads(line)
    if not isinstance(message, dict):
        raise ValueError
    return message


def file_path(name):
    if (not isinstance(name, str) or len(name) > 1024 or name != name.strip()
            or re.search(r"[:\\\x00-\x1f\x7f]", name)):
        raise BuildError("Invalid target build file path.")
    parts = name.split("/")
    if len(parts) > 64 or any(len(p.encode()) > 255 or p.lower() in
                              ("", ".", "..", ".git", ".ssh", ".jetanvil") for p in parts):
        raise BuildError("Invalid target build file path.")
    return name


def receive_sources(source):
    total = 0
    for index in range(MAX_FILES + 1):
        item = receive()
        if item.keys() == {"plan"} and index:
            return item["plan"]
        if (index == MAX_FILES or item.keys() != {"file", "size", "executable"}
                or type(item["size"]) is not int or not isinstance(item["executable"], bool)
                or not 0 <= item["size"] <= MAX_BYTES - total):
            raise ValueError
        target = source / file_path(item["file"])
        target.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256()
        remaining = item["size"]
        total += remaining
        with target.open("xb") as out:
            while remaining:
                data = base64.b64decode(receive()["data"], validate=True)
                if not 0 < len(data) <= min(remaining, CHUNK):
                    raise ValueError
                out.write(data)
                digest.update(data)
                remaining -= len(data)
            if receive() != {"sha256": digest.hexdigest()}:
                raise BuildError("Target build input SHA-256 mismatch.")
            if item["executable"]:
                os.fchmod(out.fileno(), 0o700)


def ros_environment(name, work, env):
    if not re.fullmatch("[a-z][a-z0-9_]{0,31}", name):
        raise ValueError
    prefix = Path("/opt/ros") / name
    tools = prefix / ".jetanvil-tools/usr"
    py = f"python{sys.version_info.major}.{sys.version_info.minor}"
    arch = sysconfig.get_config_var("MULTIARCH")
    owners = {0, os.stat("/").st_uid}

    def trusted(path):
        if not path.is_dir() or path.resolve() != path:
            return False
        while path != Path("/opt"):
            info = path.stat()
            if info.st_uid not in owners or info.st_mode & 0o022:
                raise BuildError("ROS 2 build directories must be trusted system directories.")
            path = path.parent
        return True

    def existing(*paths):
        return os.pathsep.join(str(path) for path in paths if trusted(path))

    if not trusted(prefix / "share/ament_index/resource_index/packages"):
        raise BuildError("The selected ROS 2 distribution is unavailable under /opt/ros.")
    python = [prefix / base / py / site for base in ("lib", "local/lib")
              for site in ("site-packages", "dist-packages")]
    env.update(
        ROS_DISTRO=name, ROS_VERSION="2", ROS_PYTHON_VERSION="3",
        AMENT_PREFIX_PATH=str(prefix), COLCON_PREFIX_PATH=str(prefix),
        CMAKE_PREFIX_PATH=existing(prefix, tools),
        PATH=os.pathsep.join(filter(None, (existing(prefix / "bin", tools / "bin"), "/usr/bin:/bin"))),
        PYTHONPATH=existing(*python, tools / "lib/python3/dist-packages"),
        LD_LIBRARY_PATH=existing(prefix / "lib", prefix / "lib" / arch,
                                 prefix / "opt/rviz_ogre_vendor/lib", tools / "lib" / arch),
        PYTHONNOUSERSITE="1", HOME=str(work / "home"), TMPDIR=str(work / "tmp"),
    )
    for flag in ("CFLAGS", "CXXFLAGS"):
        env[flag] = (env.get(flag, "") + f" -ffile-prefix-map={work}=.").strip()
    env.setdefault("MAKEFLAGS", "-j2")
    env.setdefault("CMAKE_BUILD_PARALLEL_LEVEL", "2")


def run_command(argv, cwd, env, deadline, log):
    try:
        child = subprocess.Popen(argv, cwd=cwd, env=env, start_new_session=True,
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError as exc:
        raise BuildError("Cannot start the target build tool. Check its installation and permissions.") from exc
    try:
        # A retained child pipe must never prevent cancellation after the leader exits.
        channel = child.stdout.fileno()
        pending = b""
        while True:
            if time.monotonic() >= deadline:
                raise BuildError("Target build timed out.")
            ready, _, _ = select.select([0, channel] if channel is not None else [0], [], [], 0.1)
            if 0 in ready:
                raise EOFError
            if channel in ready:
                block = os.read(channel, 32 * 1024)
                if not block:
                    channel = None
                else:
                    lines = (pending + block.replace(b"\r", b"\n")).split(b"\n")
                    pending = lines.pop()[:4096]
                    for line in lines:
                        if line:
                            log(line[:4096].decode("utf-8", "replace"))
                    continue
            if child.poll() is not None:
                if pending:
                    log(pending.decode("utf-8", "replace"))
                if child.returncode:
                    raise BuildError(f"Target build command failed (exit code {child.returncode}).")
                return
    finally:
        child.stdout.close()
        # Compiler drivers can spawn workers. Always reap the group, including on SSH EOF.
        with suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGTERM)
        with suppress(subprocess.TimeoutExpired):
            child.wait(timeout=0.4)
        with suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGKILL)
        child.wait()


def execute(plan, work):
    system = plan["system"]
    timeout = plan["timeoutSeconds"]
    commands = plan["commands"]
    if (plan["location"] != "target" or system not in ("python", "cmake", "custom", "colcon")
            or type(timeout) is not int or not 1 <= timeout <= 3600 or not 1 <= len(commands) <= 3):
        raise ValueError
    deadline = time.monotonic() + timeout
    cwd = work / "source"
    if system != "colcon" and plan["source"] != ".":
        cwd /= file_path(plan["source"])
    if not cwd.is_dir():
        raise BuildError("Build source directory is missing from the selected files.")
    env = dict(HOME=str(work / "home"), TMPDIR=str(work / "tmp"), LC_ALL="C.UTF-8",
               PIP_NO_INPUT="1", PIP_DISABLE_PIP_VERSION_CHECK="1")
    env.update(plan["env"])
    env.update(PYTHONDONTWRITEBYTECODE="1", JETANVIL_BUILD_DIR=str(work / "build"),
               JETANVIL_OUTPUT_DIR=str(work / "output"))
    env["PATH"] = os.pathsep.join(p for p in env.get("PATH", "/usr/local/bin:/usr/bin:/bin").split(":")
                                  if os.path.isabs(p))
    if not env["PATH"]:
        raise BuildError("Build PATH needs at least one absolute directory.")
    if system == "colcon":
        ros_environment(plan["rosDistribution"], work, env)
    directories = {f"@{name.upper()}@": str(work / name) for name in ("build", "output", "log")}
    count = size = 0

    def log(text):
        nonlocal count, size
        count += 1
        size += len(text.encode()) + 1
        if count <= 1000 and size <= 256 * 1024:
            emit(log=text)
        elif count <= 1001:
            emit(log="[Build log truncated. The build is still running.]")
            count = 1002

    for i, command in enumerate(commands, 1):
        argv = command["argv"]
        if not isinstance(argv, list) or not argv or any(not isinstance(x, str) for x in argv):
            raise ValueError
        if system != "custom":
            argv = [directories.get(x, x) for x in argv]
        log(f"Running ARM64 build command {i} of {len(commands)}.")
        run_command(argv, cwd, env, deadline, log)


def artifacts(output, declared):
    def failed(exc):
        raise exc

    count = total = folders = 0
    if output.is_symlink() or not output.is_dir():
        raise BuildError("Target build output must be a regular directory.")
    for folder, dirs, names, fd in os.fwalk(output, onerror=failed, follow_symlinks=False):
        folders += 1
        if folders > MAX_FILES * 64 or len(Path(folder).relative_to(output).parts) >= 64:
            raise BuildError("Target build produced too many nested directories.")
        for name in dirs:
            if not stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise BuildError("Target build outputs cannot contain symbolic links.")
        for name in names:
            relative = file_path(str((Path(folder) / name).relative_to(output)))
            count += 1
            if count > MAX_FILES:
                raise BuildError("Target build produced more than 2000 files.")
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise BuildError("Target build outputs must be regular files without links.")
            if declared and relative not in declared:
                continue
            total += info.st_size
            if total > MAX_BYTES:
                raise BuildError("Target build outputs exceed 8 GiB.")
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY
            with os.fdopen(os.open(name, flags, dir_fd=fd), "rb") as src:
                start = os.fstat(src.fileno())
                if not os.path.samestat(info, start) or start.st_ctime_ns != info.st_ctime_ns:
                    raise BuildError("Target build file changed during transfer.")
                emit(file=relative, size=start.st_size, executable=bool(start.st_mode & 0o111))
                digest = hashlib.sha256()
                while block := src.read(CHUNK):
                    digest.update(block)
                    emit(data=base64.b64encode(block).decode("ascii"))
                if os.fstat(src.fileno()).st_ctime_ns != start.st_ctime_ns:
                    raise BuildError("Target build file changed during transfer.")
                emit(sha256=digest.hexdigest())


def main():
    if sys.platform != "linux" or os.uname().machine not in ("aarch64", "arm64"):
        raise BuildError("Target builds require a Linux ARM64 device.")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="jetanvil-build-", dir="/tmp") as directory:
        work = Path(directory)
        for name in ("source", "output", "home", "build", "tmp"):
            (work / name).mkdir()
        emit(ready=directory)
        plan = receive_sources(work / "source")
        execute(plan, work)
        artifacts(work / "output", set(plan["outputs"]))
    emit(done=True)


if __name__ == "__main__":
    signal.signal(signal.SIGHUP, lambda *_: sys.exit(1))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        main()
    except (BrokenPipeError, EOFError):
        sys.exit(1)
    except BuildError as exc:
        emit(error=str(exc))
        sys.exit(1)
    except (OSError, KeyError, TypeError, ValueError, RecursionError):
        emit(error="Invalid target build request or inaccessible build files.")
        sys.exit(1)
