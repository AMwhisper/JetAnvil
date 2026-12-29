"""Standalone SSH helper for a private, signed Jazzy underlay on Ubuntu Noble."""

import ctypes
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote


ROOT = Path("/opt/ros")
SYSTEM_UIDS = {0, Path("/").stat().st_uid}
MARKER = ".jetanvil-ros.json"
TOOLS = ".jetanvil-tools"
FINGERPRINT = "C1CF6E31E6BADE8868B172B4F42ED6FBAB17C654"
KEY_HASH = "4a91c49af0d6f0016108b93698782b596c27ccd836937e18e0e36c3347dc602f"
ROS = "https://repo.ros2.org/ubuntu/main"
UBUNTU = "https://ports.ubuntu.com/ubuntu-ports"
PACKAGES = (
    "ros-jazzy-rclpy", "ros-jazzy-geometry-msgs", "ros-jazzy-rosidl-default-generators",
    "ros-jazzy-ament-cmake", "ros-jazzy-ros-workspace", "ros-jazzy-rmw-fastrtps-cpp",
    "python3-colcon-core", "python3-colcon-cmake", "python3-colcon-ros",
    "python3-colcon-recursive-crawl", "python3-colcon-package-selection",
)
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C", "PYTHONDONTWRITEBYTECODE": "1"}
SHA = re.compile("[a-f0-9]{64}")
ARCH = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine(), platform.machine())
LIMIT = 512 * 1024 * 1024


class Blocked(Exception):
    """Safe, fixed user-facing messages. Never forward child output or repository details."""


def emit(**record):
    print(json.dumps(record, separators=(",", ":")), flush=True)


def require(ok, reason):
    if not ok:
        raise Blocked(reason)


def guard():
    watcher = select.poll()
    watcher.register(0, select.POLLIN | select.POLLHUP | select.POLLERR)
    watcher.register(1, select.POLLHUP | select.POLLERR)
    if watcher.poll(0):
        raise SystemExit(1)


def run(argv, reason, env=ENV, timeout=120):
    guard()
    with tempfile.TemporaryFile() as output:
        deadline = time.monotonic() + timeout
        with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL,
                              cwd=env.get("HOME", "/"), env=env, start_new_session=True) as child:
            try:
                while child.poll() is None:
                    guard()
                    require(time.monotonic() < deadline, "ROS 2 package operation timed out.")
                    try:
                        child.wait(timeout=0.2)
                    except subprocess.TimeoutExpired:
                        pass
            finally:
                if child.poll() is None:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
        require(child.returncode == 0 and output.tell() <= 2**20, reason)
        output.seek(0)
        return output.read().decode("utf-8", errors="replace")


def sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            digest.update(block)
    return digest.hexdigest()


def trusted(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid in SYSTEM_UIDS and not info.st_mode & 0o022,
            "ROS 2 needs real root-owned directories without group or public write access.")


def validate_prefix(prefix):
    trusted(prefix)
    index = prefix / "share/ament_index/resource_index/packages"
    for directory in (index.parents[2], index.parents[1], index.parent, index):
        trusted(directory)
    for name in ("rclpy", "geometry_msgs", "ament_cmake", "rosidl_default_generators"):
        marker = index / name
        require(marker.is_file() and not marker.is_symlink(),
                "Incomplete ROS 2 installation. Check " + name + " on the device.")
    # Look for actual type support without executing code from an existing installation.
    python = f"python{sys.version_info.major}.{sys.version_info.minor}"
    roots = [prefix / parent / "lib" / python / directory
             for parent in ("", "local") for directory in ("site-packages", "dist-packages")]
    for pattern in ("rclpy/_rclpy*.so", "geometry_msgs/*rosidl_typesupport_c*.so"):
        require(any(file.is_file() and file.stat().st_size > 0 for root in roots for file in root.glob(pattern)),
                "Incomplete ROS 2 Python type support for " + python + ". Check the distribution.")
    tools = prefix / TOOLS / "usr/bin/colcon"
    require(any(path.is_file() and path.stat().st_size > 0 and os.access(path, os.X_OK)
                for path in (tools, Path("/usr/bin/colcon"))),
            "Install colcon on the device before building ROS 2 workspaces.")


def inspect_prefix(prefix):
    trusted(ROOT.parent)
    if os.path.lexists(ROOT):
        trusted(ROOT)
    if not os.path.lexists(prefix):
        return {"status": "missing", "managed": False}
    validate_prefix(prefix)
    receipt = prefix / MARKER
    if not os.path.lexists(receipt):
        return {"status": "ready", "managed": False}
    invalid = "Invalid JetAnvil ROS 2 installation receipt. Inspect the device."
    info = receipt.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_size <= 128 * 1024
            and info.st_uid in SYSTEM_UIDS and not info.st_mode & 0o022, invalid)
    data = json.loads(receipt.read_bytes())
    require(isinstance(data, dict) and data.keys() == {"archives", "digest"}
            and isinstance(data["archives"], list) and 0 < len(data["archives"]) <= 512, invalid)
    plan = summarize(data["archives"])
    require(data["digest"] == plan["digest"], invalid)
    return {**plan, "managed": True, "status": "ready"}


def repositories(work):
    # APT reads APT_CONFIG before its normal configuration. Keep host hooks, sources,
    # package lists and caches completely out of this download-only transaction.
    for folder in ("empty", "lists/partial", "archives/partial"):
        (work / folder).mkdir(parents=True)
    key = work / "ros.gpg"
    reason = "Could not verify the ROS 2 signing key or repository signature."
    run(["curl", "-qfsS", "--max-time", "30", "--proto", "=https", "--max-filesize", "16384",
         "-o", str(key), "https://raw.githubusercontent.com/ros/rosdistro/master/ros.key"], reason)
    require(sha(key) == KEY_HASH, reason)
    sources = work / "test.list"
    sources.write_text(f"deb [arch=arm64 signed-by={key}] {ROS} noble main\n" + "".join(
        f"deb [arch=arm64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] {UBUNTU} {suite} main universe\n"
        for suite in ("noble", "noble-updates", "noble-security")))
    config = work / "apt.conf"
    config.write_text(f"""Dir::Etc::parts "{work}/empty";
Dir::Etc::main "-";
Dir::Etc::sourcelist "{sources}";
Dir::Etc::sourceparts "-";
Dir::Etc::preferencesparts "{work}/empty";
Dir::Etc::preferences "-";
Dir::State::lists "{work}/lists/";
Dir::State::extended_states "{work}/extended_states";
Dir::Cache "{work}/";
Dir::Cache::archives "{work}/archives/";
Acquire::Languages "none";
Acquire::Retries "2";
Acquire::https::Timeout "25";
APT::Install-Recommends "false";
""")
    # The unprivileged _apt worker needs traversal to the key and its cache.
    work.chmod(0o711)
    env = {**ENV, "APT_CONFIG": str(config)}
    run(["apt-get", "-o", "APT::Update::Error-Mode=any", "update"],
        "Could not refresh private ROS 2 and Ubuntu package indexes. Check network and signatures.", env, 210)
    release = work / "lists/repo.ros2.org_ubuntu_main_dists_noble_InRelease"
    signature = run(["gpgv", "--keyring", str(key), "--status-fd", "1", str(release)], reason)
    require("[GNUPG:] VALIDSIG " + FINGERPRINT + " " in signature, reason)
    return env


def summarize(archives):
    invalid = "Invalid or oversized ROS 2 package plan."
    require(0 < len(archives) <= 512, invalid)
    packages, size = {}, 0
    for filename, count, checksum in archives:
        parts = re.fullmatch(r"([a-z0-9][a-z0-9+.-]{0,127})_([0-9][a-zA-Z0-9.:+~-]{0,127})_(arm64|all)\.deb",
                             unquote(filename))
        require(parts and parts[1] not in packages and SHA.fullmatch(checksum)
                and type(count) is int and 0 < count <= LIMIT, invalid)
        packages[parts[1]] = parts[2]
        size += count
    require(size <= LIMIT, invalid)
    digest = hashlib.sha256(json.dumps(archives, separators=(",", ":")).encode()).hexdigest()
    return {"digest": digest, "bytes": size,
            "packages": [f"{name}={packages[name]}" for name in sorted(packages)]}


def archives_for(text):
    # --print-uris reports the exact candidate filenames, download sizes and
    # strong hashes from the authenticated indexes, including transitive packages.
    reason = "ROS 2 requires a clean package plan with additions only."
    summary = re.search(r"^0 upgraded, ([0-9]+) newly installed, 0 to remove and [0-9]+ not upgraded\.$",
                        text, re.MULTILINE)
    require(summary and "DOWNGRADED" not in text and "held packages" not in text, reason)
    result = []
    for line in text.splitlines():
        if line.startswith("'"):
            row = re.fullmatch(r"'([^']+)' (\S+) ([0-9]+) SHA256:([a-f0-9]{64})", line)
            require(row and row[1].startswith((ROS + "/", UBUNTU + "/")), reason)
            result.append([row[2], int(row[3]), row[4]])
    require(len(result) == int(summary[1]), reason)
    return sorted(result)


def unpack(work, archives):
    dest = work / "stage"
    dest.mkdir(mode=0o700)
    files = {unquote(f.name): f for f in (work / "archives").glob("*.deb")}
    reason = "The downloaded ROS 2 packages differ from the confirmed plan."
    require(len(files) == len(archives), reason)
    for name, size, checksum in archives:
        path = files.get(unquote(name))
        require(path and not path.is_symlink() and path.is_file()
                and path.stat().st_size == size and sha(path) == checksum, reason)
        run(["dpkg-deb", "--extract", str(path), str(dest)], "Could not extract a ROS 2 package.")
    # The runtime loads a small set of libraries without importing the build
    # tools' Python packages into each project's isolated venv.
    prefix = dest / "opt/ros/jazzy"
    tools = prefix / TOOLS
    tools.mkdir()
    (dest / "usr").rename(tools / "usr")
    libraries = prefix / "lib/aarch64-linux-gnu"
    libraries.mkdir(exist_ok=True)
    for lib in ("fmt", "spdlog", "tinyxml2", "lttng-ust", "lttng-ust-common", "lttng-ust-tracepoint", "urcu*"):
        for candidate in (tools / "usr/lib/aarch64-linux-gnu").glob("lib" + lib + ".so.*"):
            shutil.copy2(candidate, libraries / candidate.name, follow_symlinks=False)
    validate_prefix(prefix)
    return prefix


def verify_staged(work, prefix):
    # Public setup scripts point to the final prefix. Exercise the actual staged
    # libraries instead, without user packages, DDS discovery or a ROS node.
    tools = prefix / TOOLS / "usr"
    home = work / "home"
    home.mkdir(mode=0o700)
    python = f"python{sys.version_info.major}.{sys.version_info.minor}"
    env = {
        **ENV, "HOME": str(home), "TMPDIR": str(home), "PYTHONNOUSERSITE": "1",
        "PATH": f"{prefix}/bin:{tools}/bin:/usr/bin:/bin",
        "ROS_DISTRO": prefix.name, "ROS_VERSION": "2", "ROS_PYTHON_VERSION": "3",
        "AMENT_PREFIX_PATH": str(prefix), "COLCON_PREFIX_PATH": str(prefix),
        "LD_LIBRARY_PATH": f"{prefix}/lib:{prefix}/lib/aarch64-linux-gnu",
        "PYTHONPATH": (f"{prefix}/lib/{python}/site-packages:{prefix}/local/lib/{python}/dist-packages:"
                       f"{tools}/lib/python3/dist-packages"),
    }
    run(["colcon", "--log-base", "/dev/null", "build", "--help"],
        "The staged colcon build tools failed verification.", env, 30)
    probe = """from rclpy.serialization import serialize_message, deserialize_message
from geometry_msgs.msg import Point
point = Point(x=1.0, y=-2.0, z=0.0)
assert deserialize_message(serialize_message(point), Point) == point
"""
    # Test the shared bindings even when a dependency is supplied only by the
    # signed archives. Never expose the full colcon environment to applications.
    support = home / "probe"
    support.mkdir()
    for module in ("yaml", "numpy"):
        source = tools / "lib/python3/dist-packages" / module
        if source.is_dir():
            (support / module).symlink_to(source, target_is_directory=True)
    env["PYTHONPATH"] = env["PYTHONPATH"].rsplit(":", 1)[0] + os.pathsep + str(support)
    run(["/usr/bin/python3", "-B", "-s", "-c", probe],
        "ROS 2 message libraries failed verification. Check Python, PyYAML and NumPy.", env, 30)


def publish(staged, prefix):
    guard()
    ROOT.mkdir(exist_ok=True, mode=0o755)
    trusted(ROOT)
    # A concurrent installer or administrator can claim even an empty directory.
    # RENAME_NOREPLACE is the publication boundary. Never replace an existing tree.
    rename = ctypes.CDLL(None).renameat2
    require(rename(-100, os.fsencode(staged), -100, os.fsencode(prefix), 1) == 0,
            "Could not publish ROS 2. Check for an existing installation and try Check again.")


def manage(request):
    require(isinstance(request, dict), "Invalid ROS 2 request.")
    action = request.get("action")
    distro = request.get("distribution")
    keys = {"action", "distribution"} | ({"digest"} if action == "install" else set())
    require(action in ("check", "plan", "install") and request.keys() == keys
            and isinstance(distro, str) and re.fullmatch("[a-z][a-z0-9_]{0,31}", distro)
            and (action != "install" or isinstance(request["digest"], str) and SHA.fullmatch(request["digest"])), "Invalid ROS 2 request.")
    prefix = ROOT / distro
    current = inspect_prefix(prefix)
    if action == "check" or current["status"] == "ready":
        if action == "install":
            require(request["digest"] == current.get("digest"),
                    "A different ROS 2 installation is already present. Check the device again.")
        return current
    require(distro == "jazzy" and ARCH == "arm64" and platform.freedesktop_os_release().get("ID") == "ubuntu"
            and platform.freedesktop_os_release().get("VERSION_CODENAME") == "noble",
            "Managed ROS 2 installation requires Jazzy on Ubuntu 24.04 ARM64.")
    require(os.geteuid() == 0, "Managed ROS 2 installation requires a root SSH session.")
    with tempfile.TemporaryDirectory(prefix=".jetanvil-ros-", dir=ROOT.parent) as name:
        work = Path(name)
        emit(log="Checking signed indexes in a private APT cache.")
        env = repositories(work)
        options = ["apt-get", "--download-only", "--no-remove", "--no-upgrade", "--assume-yes",
                   "-o", "Acquire::ForceHash=SHA256"]
        command = ["install", *PACKAGES]
        raw = run([*options, "--print-uris", *command], "Could not resolve ROS 2 packages.", env)
        archives = archives_for(raw)
        plan = summarize(archives)
        if action == "plan":
            return {**plan, "status": "planned", "managed": False}
        require(plan["digest"] == request["digest"], "The ROS 2 plan changed. Preview packages again.")
        emit(log="Downloading and verifying ROS 2 packages.")
        run([*options, *command], "Could not download the approved ROS 2 packages.", env, 300)
        emit(log="Staging the ARM64 underlay and colcon tools.")
        staged = unpack(work, archives)
        emit(log="Testing colcon and local ROS 2 message serialization.")
        verify_staged(work, staged)
        receipt = staged / MARKER
        with receipt.open("x") as output:
            json.dump({"archives": archives, "digest": plan["digest"]}, output)
        publish(staged, prefix)
        return inspect_prefix(prefix)


def main():
    os.umask(0o022)
    signal.signal(signal.SIGHUP, lambda *_: sys.exit(1))
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    distro = "jazzy"
    try:
        line = sys.stdin.buffer.readline(1025)
        require(len(line) <= 1024 and line.endswith(b"\n"), "Invalid ROS 2 request.")
        request = json.loads(line)
        if isinstance(request, dict) and isinstance(request.get("distribution"), str) and re.fullmatch(
                "[a-z][a-z0-9_]{0,31}", request["distribution"]):
            distro = request["distribution"]
        result = manage(request)
    except Blocked as exc:
        result = {"status": "blocked", "managed": False, "error": str(exc)}
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        result = {"status": "blocked", "managed": False,
                  "error": "Could not verify ROS 2. Check system tools, permissions and free disk space."}
    emit(distribution=distro, architecture=ARCH, **result)


if __name__ == "__main__":
    main()
