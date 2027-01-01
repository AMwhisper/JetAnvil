"""Run the installed VSIX against an isolated, key-only loopback SSH server.

The server executes one fixed command and one byte-for-byte expected program.
A login held open with "cat" may carry more channels, each under the same rules.
The process test answers PTY + shell requests with a fixed sentinel only,
never launching a host shell. The remote files test also permits one
direct-tcpip destination owned by its temporary echo server. The Web test
permits two, one for each project's fixed page. Setup permits only the probe's dashboard.
Only the test harness needs python3-paramiko. No system sshd changes.
"""
import argparse
import base64
import hashlib
import io
import json
import logging
import os
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
import zlib
from contextlib import suppress
from pathlib import Path

try:
    import paramiko
except ImportError:
    sys.exit("The loopback server needs Paramiko. Install python3-paramiko on Ubuntu and use /usr/bin/python3.")

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]


def packed(program):
    """The compressed first line of every connection."""
    return base64.b64encode(zlib.compress(json.dumps(program).encode())) + b"\n"


def bundle(read):
    bootstrap = read("bootstrap.py")
    expected = {"runner": read("runner.py"), "sample": json.loads(read("orin-sample.json")),
                "catalog": json.loads(read("catalog.json"))}
    command = ("/usr/bin/python3 -I -B -S -u -c '" + bootstrap + "'").encode()
    return bootstrap, command, expected


def video_bundle():
    """Use the very same archive as the installed extension, without unpacking it."""
    package = json.loads((APP / "package.json").read_text(encoding="utf-8"))
    archive = ROOT / "dist" / f"jetanvil-{package['version']}.vsix"
    checksum = archive.with_suffix(".vsix.sha256")
    hint = ("Place the matching VSIX and .vsix.sha256 in the repository's dist directory "
            "or rebuild them with 'npm run vsix'.")
    if not archive.is_file() or not checksum.is_file():
        sys.exit(f"Missing {archive.name} or {checksum.name}. {hint}")
    data = archive.read_bytes()
    if checksum.read_text(encoding="utf-8").split() != [hashlib.sha256(data).hexdigest(), archive.name]:
        sys.exit(f"SHA-256 verification failed for {archive.name}. {hint}")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as vsix:
            manifest = json.loads(vsix.read("extension/package.json"))
            if any(manifest[field] != package[field] for field in ("publisher", "name", "version", "engines")):
                sys.exit(f"{archive.name} does not match the extension ID, version or VS Code engines. {hint}")
            return bundle(lambda name: vsix.read("extension/dist/runner/" + name).decode("utf-8"))
    except (KeyError, TypeError, ValueError, zipfile.BadZipFile):
        sys.exit(f"Invalid or incomplete JetAnvil package {archive.name}. {hint}")


class Echo(socketserver.StreamRequestHandler):
    def handle(self):
        with suppress(OSError):
            self.request.settimeout(12)
            while block := self.request.recv(65536):
                self.request.sendall(block)


def relay(chan, address, page_loaded=None):
    """Copy one page connection, including a stream that ends only when the client leaves."""
    with chan, suppress(OSError, EOFError), socket.create_connection(address, timeout=10) as peer:
        peer.settimeout(None)

        def upload():
            pending = page_loaded
            previous = b""
            with suppress(OSError, EOFError):
                while data := chan.recv(65536):
                    peer.sendall(data)
                    # A headless browser can suspend snapshot polling. Its script load proves the page opened.
                    if pending:
                        prefix = b"GET /view.js "
                        if prefix in previous + data:
                            pending.touch()
                            pending = None
                        previous = (previous + data)[-len(prefix):]
            with suppress(OSError):
                peer.shutdown(socket.SHUT_RDWR)

        threading.Thread(target=upload, daemon=True).start()
        while data := peer.recv(65536):
            chan.sendall(data)


class Channel:
    """What one channel of a login may do. Each asks for exactly one thing."""

    def __init__(self):
        self.started = threading.Event()
        self.pty = False
        self.kind = None
        self.page = None


class RestrictedServer(paramiko.ServerInterface):
    def __init__(self, client_key, command, echo, allow_login, pages=()):
        self.allow_login = allow_login
        self.echo = echo
        self.pages = pages
        self.key = client_key
        self.command = command
        self.shared = False
        self.channels = {}

    def get_allowed_auths(self, username):
        return "publickey"

    def check_auth_publickey(self, username, key):
        if username == "jetanvil" and key == self.key:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def open(self, chanid):
        # Only a login that holds itself open carries a second channel.
        if chanid and not self.shared:
            return None
        return self.channels.setdefault(chanid, Channel())

    def check_channel_request(self, kind, chanid):
        if kind == "session" and self.open(chanid):
            return paramiko.OPEN_SUCCEEDED
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_direct_tcpip_request(self, chanid, origin, destination):
        kind = "echo" if self.echo and destination == self.echo else "page" if destination in self.pages else None
        state = kind and self.open(chanid)
        if not state:
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        state.kind = kind
        if kind == "page":
            state.page = self.pages[self.pages.index(destination)]
        state.started.set()
        return paramiko.OPEN_SUCCEEDED

    def check_channel_exec_request(self, channel, command):
        state = self.channels[channel.get_id()]
        if state.pty or state.started.is_set():
            return False
        if command == b"cat" and channel.get_id() == 0:
            self.shared = True
            state.kind = "hold"
        elif command == self.command:
            state.kind = "runner"
        else:
            return False
        state.started.set()
        return True

    def check_channel_pty_request(self, channel, term, width, height, pixelwidth, pixelheight, modes):
        state = self.channels[channel.get_id()]
        state.pty = self.allow_login and not state.started.is_set()
        return state.pty

    def check_channel_shell_request(self, channel):
        state = self.channels[channel.get_id()]
        if not state.pty or state.started.is_set():
            return False
        state.kind = "login"
        state.started.set()
        return True


def check_login(chan, marker):
    # Confirm that VS Code can send input over the OpenSSH PTY. Never execute or log it.
    with chan, marker.open("a", encoding="ascii") as record, suppress(OSError, EOFError):
        print("open", file=record, flush=True)
        try:
            data = b""
            while len(data) < 1024 and (chunk := chan.recv(1024)):
                data += chunk
                if b"JetAnvil-login-check" in data:
                    print("input", file=record, flush=True)
                    chan.sendall(b"Login PTY ready\r\n")
                    while chan.recv(1024):
                        pass
                    return
        finally:
            print("closed", file=record, flush=True)


def registry_observation(root, result):
    """Keep the VSIX Runner intact. Only this test relay can substitute inspection results."""
    scenario = (root / "registry-scenario").read_text(encoding="ascii")
    if scenario == "ubuntu":
        return result
    # Fixed inventories, never read device facts or commands from a project.
    assert scenario in ("6.0", "6.2.1", "missing-cuda")
    response = json.loads(result)
    observed = response["result"]
    assert observed["deviceId"] == "local"
    legacy = scenario == "6.0"
    installed = {"nvidia-l4t-core": "36.3.0-1" if legacy else "36.4.4-20250616085344"}
    if not legacy:
        installed["nvidia-jetpack"] = "6.2.1+b38"
    if legacy:
        installed["cuda-cudart-12-2"] = "12.2.140-1"
    elif scenario != "missing-cuda":
        installed["cuda-cudart-12-6"] = "12.6.68-1"
    response["result"] = {
        "deviceId": "local", "capturedAt": observed["capturedAt"],
        "architecture": "arm64", "mode": "native", "os": "Ubuntu 22.04 LTS",
        "model": "Simulated Jetson Orin Nano 8GB",
        "compatible": ["nvidia,p3768-0000+p3767-0005", "nvidia,tegra234"],
        "memoryMiB": 7620, "l4t": "36.3" if legacy else "36.4.4",
        "inventory": "complete", "warnings": ["Simulated JetPack inspection in the SSH test relay."],
        "installed": [{"packageName": name, "packageVersion": version, "architecture": "arm64"}
                      for name, version in installed.items()],
    }
    if not legacy:
        response["result"]["jetpack"] = installed["nvidia-jetpack"]
    return (json.dumps(response) + "\n").encode()


def jetson_answer(root, method, result):
    """Show the adaptation check a Jetson. The Runner has answered the same request on this computer before."""
    scenario = (root / "jetson-scenario").read_text(encoding="ascii")
    if scenario == "local" or (scenario == "service" and method != "service.status"):
        # Setup must target the real loopback interpreter that will install the wheels.
        return result
    if method == "service.status" and scenario != "service":
        return result
    response = json.loads(result)
    value = response["result"]
    if method == "service.status":
        # Simulate a service appearing between the review and approval. Never touch systemd.
        value.update(available=True, state="inactive", revision="a" * 64, releaseId="b" * 64, enabled=True)
        (root / "jetson-service").touch()
    elif method == "device.discover":
        for device in value["devices"]:
            if device["id"] == "local":
                device["architecture"] = "arm64"
    else:
        ready = scenario == "ready"
        value.update(python="3.12.3", machine="aarch64", glibc="2.39", l4t="39.2.2", ros={"jazzy": ["rclpy"]})
        for row in value["imports"]:
            name = row["name"]
            row.clear()
            row.update({"name": name, "status": "ready", "version": "2.0"} if ready else
                       {"name": name, "status": "missing", "error": f"No module named '{name}'"})
    return (json.dumps(response) + "\n").encode()


def serve(connection, host_key, client_key, remote, resources, trace, services, echo, registry, private_apt,
          allow_login=False, pages=()):
    options = remote, resources, trace, services, echo, registry, private_apt
    with paramiko.Transport(connection) as transport:
        transport.add_server_key(host_key)
        server = RestrictedServer(client_key, resources[1], echo, allow_login, pages)
        try:
            transport.start_server(server=server)
        except (EOFError, OSError, paramiko.SSHException):
            return  # a client rejecting the host key never opens a channel
        chan = transport.accept(12)
        state = chan and server.channels[chan.get_id()]
        if not chan or not state.started.wait(5):
            return
        with (remote.parent / "logins").open("a", encoding="ascii") as record:
            print("shared" if state.kind == "hold" else "single", file=record)
        if state.kind != "hold":
            return handle(chan, state, *options)
        # One login for several channels. It ends with its input, after the channels inside have ended.
        workers = []
        while transport.is_active() and not (chan.eof_received and not any(w.is_alive() for w in workers)):
            if extra := transport.accept(0.1):
                worker = threading.Thread(target=attend, args=(extra, server.channels[extra.get_id()], *options),
                                          daemon=True)
                workers.append(worker)
                worker.start()
        with suppress(OSError, EOFError):
            chan.send_exit_status(0)
            chan.close()
            transport.join(1)


def attend(chan, state, *options):
    if state.started.wait(5):
        with suppress(OSError, EOFError):
            handle(chan, state, *options)
    chan.close()


def handle(chan, state, remote, resources, trace, services, echo, registry, private_apt):
    bootstrap, _, expected, *isolated = resources

    def video_event(*fields):
        # The driver checks independent byte counts and hashes. Keep RGB data,
        # file paths, inference coordinates and SSH session tokens out of this log.
        with (remote.parent / "video-wire").open("a") as record:
            print(*fields, file=record)

    if state.kind == "page":
        return relay(chan, state.page, remote.parent / "dashboard-loaded" if registry == "jetson" else None)
    if state.kind == "echo":
        # No destination from the client is passed on to the TCP stack.
        with chan, socket.create_connection(echo, timeout=10) as peer, suppress(OSError, EOFError):
            chan.settimeout(12)
            while chunk := chan.recv(65536):
                peer.sendall(chunk)
                remaining = len(chunk)
                while remaining:
                    block = peer.recv(remaining)
                    if not block:
                        return
                    chan.sendall(block)
                    remaining -= len(block)
        return
    if state.kind == "login":
        return check_login(chan, remote.parent / "login-wire")
    with chan, chan.makefile("rb") as stream:
        # Canceling a background status probe can close SSH mid-handshake.
        # Only complete frames are eligible for the exact bundle comparison.
        data = stream.readline(512 * 1024 + 1)
        if not data.endswith(b"\n"):
            return
        if len(data) > 512 * 1024 or json.loads(zlib.decompress(base64.b64decode(data))) != expected:
            chan.send_exit_status(1)
            return
        child_env = {"HOME": str(remote), "LC_ALL": "C.UTF-8"}
        if services:
            runtime = os.environ["XDG_RUNTIME_DIR"]
            child_env.update(XDG_CONFIG_HOME=runtime, XDG_RUNTIME_DIR=runtime)
        with subprocess.Popen(
            ["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", bootstrap],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=remote,
            env=child_env,
        ) as process:
            try:
                process.stdin.write(packed(isolated[0]) if isolated else data)
                frame = hashlib.sha256()
                transcript = hashlib.sha256()
                while raw := stream.readline(512 * 1024 + 1):
                    if len(raw) > 512 * 1024:
                        break
                    # Interactive playback neither records nor decodes frame payloads here.
                    method = None
                    if trace:
                        request = json.loads(raw)
                        method, params = request["method"], request["params"]
                    if method == "video.start":
                        transcript = hashlib.sha256()
                        video_event("start", params["operation"], params["videoSha256"])
                        if "capture" in params:
                            sample = params["capture"] == {"kind": "sample", "fps": 10}
                            video_event("capture", "sample" if sample else "unexpected")
                        if b'"url"' in raw or b"rtsp://" in raw.lower():
                            video_event("unexpected endpoint")
                    if method == "video.frame":
                        block = base64.b64decode(params["data"], validate=True)
                        if params["offset"] == 0:
                            frame = hashlib.sha256()
                        frame.update(block)
                        video_event("chunk", params["index"], params["offset"], len(block),
                                    params["imageSha256"], frame.hexdigest())
                    if method in ("video.next", "video.finish", "video.cancel"):
                        video_event(method.split(".")[1])
                    if method == "deployment.frame" and "data" in params:
                        block = base64.b64decode(params["data"], validate=True)
                        if params["offset"] == 0:
                            frame = hashlib.sha256()
                        frame.update(block)
                        with (remote.parent / "frames").open("a") as record:
                            record.write(f"{params['offset']} {len(block)} {frame.hexdigest()}\n")
                    if method == "device.sample":
                        # Count requests and distinguish Runner lifetimes without storing readings.
                        with (remote.parent / "monitor-wire").open("a") as record:
                            record.write(f"{process.pid}\n")
                    if method == "files.list":
                        with (remote.parent / "files-wire").open("a") as record:
                            record.write(f"{params['root']}\n")
                    if registry == "jetson" and method == "process.dashboard" and "cancel" not in params:
                        # Count requests, not just redemptions. Never log invitations or their responses.
                        with (remote.parent / "dashboard-wire").open("a") as record:
                            record.write("request\n")
                    if registry == "jetson" and method == "environment.prepare":
                        # Record operation names and counts only, never the lock or launch parameters.
                        with (remote.parent / "setup-wire").open("a") as record:
                            record.write(f"{params['action']} {len(params.get('wheels', []))}\n")
                        # The test cuts the connection while the second package is on its way. It never arrives.
                        if params.get("index") and (remote.parent / "setup-hold").exists():
                            deadline = time.monotonic() + 30
                            while not chan.closed and time.monotonic() < deadline:
                                time.sleep(.05)
                            return
                    if method == "project.chunk":
                        size = len(base64.b64decode(params["data"], validate=True))
                        with (remote.parent / "project-wire").open("a") as record:
                            record.write(f"{size}\n")
                    if method == "artifact.chunk":
                        # Independent wire count. Do not record file contents or session tokens.
                        size = len(base64.b64decode(params["data"], validate=True))
                        with (remote.parent / "chunks").open("a") as record:
                            record.write(f"{params['role']} {params['offset']} {size}\n")
                    if not private_apt and method == "apt.install":
                        raise AssertionError("Loopback installations require a private APT root.")
                    process.stdin.write(raw)
                    process.stdin.flush()
                    result = process.stdout.readline(8 * 1024 * 1024 + 1)
                    if not result:
                        break
                    if registry == "jetson" and method == "environment.prepare" and params["action"] == "fetch":
                        with (remote.parent / "setup-reused").open("a") as record:
                            record.write(json.dumps(json.loads(result)["result"]["reused"]) + "\n")
                    if registry == "jetson" and method in ("device.discover", "device.runtime", "service.status"):
                        result = jetson_answer(remote.parent, method, result)
                    if registry is True and method == "device.inspect" and params == {"deviceId": "local"}:
                        result = registry_observation(remote.parent, result)
                    if method == "video.poll":
                        event = json.loads(result).get("result", {})
                        if event.get("status") == "frame":
                            observation = event["frame"]
                            if "live" in observation:
                                # Only the wire preview is omitted from the transcript.
                                # Independently recover the padded inference digest.
                                live = observation["live"]
                                pixels = base64.b64decode(live.pop("rgb"), validate=True)
                                pad = bytes([114]) * (640 * 140 * 3)
                                actual = hashlib.sha256(pad + pixels + pad).hexdigest()
                                video_event("live", len(pixels), actual, live["dropped"],
                                            live["reconnects"], live["ageMs"])
                                del pixels
                            transcript.update(json.dumps(observation, sort_keys=True,
                                                         separators=(",", ":")).encode() + b"\n")
                            video_event("frame", observation["index"], observation["imageSha256"],
                                        transcript.hexdigest())
                    chan.sendall(result)
                process.stdin.close()
                chan.send_exit_status(process.wait(timeout=4))
            except (OSError, EOFError, subprocess.TimeoutExpired):
                process.kill()


def key(root, name):
    path = root / name
    subprocess.run(["/usr/bin/ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "fixture", "-f", str(path)],
                   check=True)
    return paramiko.Ed25519Key.from_private_key_file(str(path))


def run_driver(listener, host, client, remote, resources, env, video, echo=None, pages=()):
    command = ["node", str(HERE / ("smoke.mjs" if video or "JETANVIL_PROJECT_TEST" in env else "ssh-check.mjs"))]
    if video:
        command.extend(sys.argv[1:])
        env["TMPDIR"] = str(remote.parent)
    workers = []
    driver = subprocess.Popen(command, env=env, start_new_session=video)
    try:
        while driver.poll() is None:
            try:
                conn, _ = listener.accept()
            except socket.timeout:
                continue
            worker = threading.Thread(target=serve, args=(conn, host, client, remote, resources, not video,
                                                                 "JETANVIL_SERVICE_TEST" in env, echo,
                                                                 "jetson" if "JETANVIL_JETSON_TEST" in env
                                                                 else "JETANVIL_REGISTRY_TEST" in env,
                                                                 env.get("JETANVIL_APT_TEST") == "private",
                                                                 "JETANVIL_PROCESS_TEST" in env and
                                                                 "JETANVIL_SERVICE_TEST" not in env, pages),
                                      daemon=True)
            workers = [(sock, thread) for sock, thread in workers if thread.is_alive()]
            workers.append((conn, worker))
            worker.start()
        return driver.returncode
    finally:
        listener.close()
        if driver.poll() is None:
            # The demo's process group belongs to this launcher. Never signal the
            # user's other Code windows, SSH agents or system sshd.
            with suppress(ProcessLookupError):
                if video:
                    os.killpg(driver.pid, signal.SIGTERM)
                else:
                    driver.terminate()
        for conn, _ in workers:
            with suppress(OSError):
                conn.shutdown(socket.SHUT_RDWR)
            conn.close()
        try:
            driver.wait(timeout=4)
        except subprocess.TimeoutExpired:
            with suppress(ProcessLookupError):
                if video:
                    os.killpg(driver.pid, signal.SIGKILL)
                else:
                    driver.kill()
            driver.wait()
        for _, worker in workers:
            worker.join(timeout=5)


def run_services(listener, host, client, remote, resources, env, orchestration):
    """Use two random units in the real user manager's volatile search path only."""
    import uuid
    runtime = Path("/run/user") / str(os.getuid())
    if os.getuid() == 0 or str(runtime) != os.environ.get("XDG_RUNTIME_DIR"):
        sys.exit("Run this test as an unprivileged desktop user with a systemd login session.")
    manager = ["/usr/bin/systemctl", "--user", "--no-ask-password"]
    root = runtime / "systemd/user"
    wants = root / "default.target.wants"
    created = [path for path in (wants,root) if not path.exists()]
    ids = [str(uuid.uuid4()) for _ in range(2)]
    units = [f"jetanvil-{uid}-orin-nano-dev.service" for uid in ids]
    for unit in units:
        status = subprocess.run([*manager, "show", "--property=LoadState", unit], capture_output=True, timeout=10)
        if status.stdout.strip() != b"LoadState=not-found" or os.path.lexists(root / unit) or os.path.lexists(wants / unit):
            sys.exit("No free temporary systemd unit or user manager unavailable.")
    env["JETANVIL_SERVICE_TEST"] = json.dumps(ids)
    if orchestration:
        # Ask the kernel for an ephemeral loopback port. The fixture must bind
        # it itself before publishing evidence, so a collision fails the test.
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            env["JETANVIL_GROUP_PORT"] = str(reservation.getsockname()[1])
    try:
        return run_driver(listener, host, client, remote, resources, env, False)
    finally:
        # Also clean up on a failed assertion or a VS Code timeout. Never touch a
        # persistent unit, or any name not owned by this particular fixture.
        removed = False
        for unit in units:
            path, link = root / unit, wants / unit
            if not path.exists():
                continue
            if (path.is_symlink() or not path.is_file() or
                    str(remote / ".jetanvil/services") not in path.read_text()):
                raise RuntimeError("Unexpected test unit contents")
            subprocess.run([*manager, "stop", unit], check=True, timeout=20)
            if link.is_symlink() and os.readlink(link) == str(path):
                link.unlink()
            path.unlink()
            removed = True
        if removed:
            subprocess.run([*manager, "daemon-reload"], check=True, timeout=20)
        for path in created:
            with suppress(OSError):
                path.rmdir()
        for unit in units:
            if os.path.lexists(root / unit) or os.path.lexists(wants / unit):
                raise RuntimeError("Temporary service cleanup failed")
        print("Temporary service units and autostart links removed.")


def interrupted(_signum, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description="Run JetAnvil in an isolated local SSH fixture.",
                                     allow_abbrev=False)
    parser.add_argument("--video", action="store_true", help="launch the offline video demo from the VSIX")
    parser.add_argument("--live", action="store_true", help="use a real-time test pattern instead of a file")
    parser.add_argument("--release", action="store_true", help="use the release environment with --video")
    parser.add_argument("--check", action="store_true", help="automatically check the video demo and exit")
    parser.add_argument("--projects", nargs="*", metavar="ROOT",
                        help="test two project copies from the VSIX on the loopback host")
    parser.add_argument("--processes", action="store_true", help="exercise interactive PTYs with --projects")
    parser.add_argument("--apt", action="store_true", help="exercise an offline, unprivileged APT database")
    parser.add_argument("--apt-check", action="store_true", help="check installed Ubuntu ROS packages read-only")
    parser.add_argument("--registry", action="store_true", help="compare Ubuntu and simulated JetPack inspections")
    parser.add_argument("--debug", action="store_true", help="debug isolated Python and C++ probes in VS Code")
    parser.add_argument("--ros2", action="store_true", help="build a trusted Python client and ROS 2 workspace")
    parser.add_argument("--builds", action="store_true", help="run trusted Python and CMake builds in project copies")
    parser.add_argument("--remote-files", action="store_true", help="test file transfers and loopback forwarding")
    parser.add_argument("--web", action="store_true", help="open a Web page from each of two running projects")
    parser.add_argument("--run", action="store_true", help="edit, deploy and restart with one review each time")
    parser.add_argument("--jetson", action="store_true", help="check a project for a simulated Jetson")
    parser.add_argument("--diagnostics", action="store_true", help="exercise application health and alerts")
    parser.add_argument("--workspace-rollback", action="store_true", help="restore two orchestrated releases together")
    parser.add_argument("--orchestration", action="store_true", help="exercise service health and dependency recovery")
    parser.add_argument("--services", action="store_true", help="test two temporary systemd user units with --projects")
    args = parser.parse_args()
    if args.web and (args.projects is None or args.debug or args.registry or args.apt or args.apt_check or
                     args.ros2 or args.builds or args.processes or args.services or args.remote_files):
        parser.error("--web requires --projects and cannot use other project tests")
    if args.run and (args.projects is None or args.debug or args.registry or args.apt or args.apt_check or
                     args.ros2 or args.builds or args.processes or args.services or args.remote_files or args.web):
        parser.error("--run requires --projects and cannot use other project tests")
    if args.jetson and (args.projects is None or args.debug or args.registry or args.apt or args.apt_check or args.ros2 or
                        args.builds or args.processes or args.services or args.remote_files or args.web or args.run):
        parser.error("--jetson requires --projects and cannot use other project tests")
    if args.debug and (args.projects is None or args.registry or args.apt or args.apt_check or args.ros2 or
                       args.builds or args.processes or args.services or args.remote_files):
        parser.error("--debug requires --projects and cannot use other project tests")
    if args.registry and (args.projects is None or args.apt or args.apt_check or args.ros2 or
                          args.builds or args.processes or args.services or args.remote_files):
        parser.error("--registry requires --projects and cannot use other project tests")
    if (args.apt or args.apt_check) and (args.projects is None or (args.apt and args.apt_check) or
                                       args.ros2 or args.builds or args.processes or args.services or args.remote_files):
        parser.error("Use one APT mode with --projects and no other project tests")
    if args.ros2 and (args.projects is None or args.builds or args.processes or args.services or args.remote_files):
        parser.error("--ros2 requires --projects and cannot use other project tests")
    if args.builds and (args.projects is None or args.processes or args.services or args.remote_files):
        parser.error("--builds requires --projects and cannot use other project tests")
    if args.remote_files and (args.projects is None or args.processes or args.services):
        parser.error("--remote-files requires --projects and cannot use process or service tests")
    if args.diagnostics and not args.orchestration:
        parser.error("--diagnostics requires --orchestration")
    if args.workspace_rollback and (not args.orchestration or args.diagnostics):
        parser.error("--workspace-rollback requires --orchestration and cannot use --diagnostics")
    if args.orchestration and not args.services:
        parser.error("--orchestration requires --services")
    if args.services and (args.projects is None or args.processes):
        parser.error("--services requires --projects and cannot be used with --processes")
    if args.processes and args.projects is None:
        parser.error("--processes requires --projects")
    if args.projects is not None and (args.video or len(args.projects) not in (0, 2)):
        parser.error("--projects takes zero or two project roots and cannot be used with --video")
    if not args.video and (args.release or args.check or args.live):
        parser.error("--release, --live and --check require --video")
    if args.video:
        resources = video_bundle()
        if not all(os.access(tool, os.X_OK) for tool in ("/usr/bin/ffmpeg", "/usr/bin/ffprobe")):
            sys.exit("The video demo needs ffmpeg and ffprobe in /usr/bin. Install Ubuntu's ffmpeg package.")
        if not shutil.which("node"):
            sys.exit("The video demo needs Node.js on PATH. Install Node.js 24 or 26.")
        signal.signal(signal.SIGTERM, interrupted)
    else:
        resources = video_bundle() if args.projects is not None else bundle(lambda name: (APP / "dist/runner" / name).read_text(encoding="utf-8"))
    # The negative host-key check intentionally resets its connection.
    logging.getLogger("paramiko.transport").setLevel(logging.CRITICAL)
    with tempfile.TemporaryDirectory(prefix="jetanvil-loopback-") as folder, socket.socket() as listener:
        root = Path(folder)
        remote = root / "remote-home"
        remote.mkdir(mode=0o700)
        if not args.video:
            for name in ("chunks", "frames", "video-wire", "project-wire", "monitor-wire", "files-wire", "logins"):
                (root / name).touch()
        host, client = key(root, "host"), key(root, "client")
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        listener.settimeout(0.2)
        port = listener.getsockname()[1]
        (root / "known_hosts").write_text(f"[127.0.0.1]:{port} {host.get_name()} {host.get_base64()}\n")
        config = root / "config"
        config.write_text(f"""Host ja-untrusted
    UserKnownHostsFile /dev/null
Host ja-loopback ja-untrusted
    HostName 127.0.0.1
    User jetanvil
    Port {port}
    IdentityFile "{root / 'client'}"
    IdentitiesOnly yes
    IdentityAgent none
    UserKnownHostsFile "{root / 'known_hosts'}"
    GlobalKnownHostsFile /dev/null
""")
        env = {**os.environ, "JETANVIL_SSH_TEST_CONFIG": str(config), "JETANVIL_LOOPBACK_HOME": str(remote)}
        env.pop("JETANVIL_PROJECT_TEST", None)
        env.pop("JETANVIL_PROCESS_TEST", None)
        env.pop("JETANVIL_SERVICE_TEST", None)
        env.pop("JETANVIL_GROUP_PORT", None)
        env.pop("JETANVIL_DIAGNOSTIC_TEST", None)
        env.pop("JETANVIL_WORKSPACE_ROLLBACK_TEST", None)
        env.pop("JETANVIL_FILE_ECHO", None)
        env.pop("JETANVIL_BUILD_TEST", None)
        env.pop("JETANVIL_APT_TEST", None)
        env.pop("JETANVIL_REGISTRY_TEST", None)
        env.pop("JETANVIL_DEBUG_TEST", None)
        env.pop("JETANVIL_WEB_TEST", None)
        env.pop("JETANVIL_RUN_TEST", None)
        env.pop("JETANVIL_JETSON_TEST", None)
        if args.run:
            env["JETANVIL_RUN_TEST"] = "1"
        if args.jetson:
            (root / "jetson-scenario").write_text("missing", encoding="ascii")
            env["JETANVIL_JETSON_TEST"] = "1"
        if args.debug:
            sys.path.insert(0, str(HERE))
            import debug_fixture
            wheel = env.pop("JETANVIL_TEST_DEBUGPY_WHEEL", None)
            if wheel:
                wheel = Path(wheel)
                if (wheel.name != "debugpy-1.8.20-py2.py3-none-any.whl"
                        or hashlib.sha256(wheel.read_bytes()).hexdigest() !=
                        "5be9bed9ae3be00665a06acaa48f8329d2b9632f15fd09f6a9a8c8d9907e54d7"):
                    raise ValueError("Use the official universal debugpy 1.8.20 wheel.")
                wheels = remote / ".jetanvil" / "wheels"
                wheels.mkdir(parents=True, mode=0o700)
                wheels.parent.chmod(0o700)
                shutil.copyfile(wheel, wheels / wheel.name)
            resources = debug_fixture.debug_resources(resources, env)
            env["JETANVIL_DEBUG_TEST"] = "1"
        if args.registry:
            (root / "registry-scenario").write_text("ubuntu", encoding="ascii")
            env["JETANVIL_REGISTRY_TEST"] = "1"
        if args.apt:
            sys.path.insert(0, str(HERE))
            import apt_fixture
            resources = (*resources, apt_fixture.isolated_bundle(resources[2], apt_fixture.create(root)))
            env["JETANVIL_APT_TEST"] = "private"
        elif args.apt_check:
            env["JETANVIL_APT_TEST"] = "host"
        if args.builds or args.ros2:
            env["JETANVIL_BUILD_TEST"] = "ros2" if args.ros2 else "1"
        if args.diagnostics:
            env["JETANVIL_DIAGNOSTIC_TEST"] = "1"
        if args.workspace_rollback:
            env["JETANVIL_WORKSPACE_ROLLBACK_TEST"] = "1"
        if args.processes or args.services or args.jetson or args.ros2:
            sys.path.insert(0, str(ROOT / "tests/integration"))
            from fixture_wheel import wheel

            wheel(remote, "ja_leaf")
            wheel(remote, "ja_fixture", "1.0", "ja-leaf==1.0")
        if args.processes or args.services:
            wheel(remote, "ja_fixture", "2.0", "ja-leaf==1.0")
            wheel(remote, "ja_fixture", "1.1", "ja-leaf==1.0").rename(remote / "next.whl")
            env["JETANVIL_PROCESS_TEST"] = "1"
        if args.projects is not None:
            env["JETANVIL_PROJECT_TEST"] = json.dumps([str(Path(p).resolve(strict=True)) for p in args.projects])
        if args.remote_files:
            with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Echo) as echo:
                env["JETANVIL_FILE_ECHO"] = str(echo.server_address[1])
                thread = threading.Thread(target=echo.serve_forever, daemon=True)
                thread.start()
                try:
                    return run_driver(listener, host, client, remote, resources, env, False, echo.server_address)
                finally:
                    echo.shutdown()
                    thread.join()
        if args.web:
            # Reserve both ports together so they differ. Each page must bind its own port,
            # so a collision after this point fails the test.
            with socket.socket() as first, socket.socket() as second:
                for reservation in (first, second):
                    reservation.bind(("127.0.0.1", 0))
                pages = [reservation.getsockname() for reservation in (first, second)]
            env["JETANVIL_WEB_TEST"] = json.dumps([port for _, port in pages])
            return run_driver(listener, host, client, remote, resources, env, False, pages=pages)
        if args.jetson:
            with socket.socket() as reservation:
                reservation.bind(("127.0.0.1", 0))
                page = reservation.getsockname()
            (root / "dashboard-wire").touch()
            env["JETANVIL_SETUP_PORT"] = str(page[1])
            return run_driver(listener, host, client, remote, resources, env, False, pages=[page])
        if args.services:
            signal.signal(signal.SIGTERM, interrupted)
            return run_services(listener, host, client, remote, resources, env, args.orchestration)
        return run_driver(listener, host, client, remote, resources, env, args.video)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
