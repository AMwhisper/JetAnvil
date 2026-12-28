"""Run the installed VSIX against an isolated, key-only loopback SSH server.

The server accepts one fixed command and one byte-for-byte expected program,
never a shell, a generic command, a forwarding request or arbitrary scripts.
Only the test harness needs python3-paramiko. No system sshd changes.
"""
import base64
import hashlib
import json
import logging
import os
import socket
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

import paramiko

HERE = Path(__file__).resolve().parent
BUNDLE = HERE.parents[1] / "dist/runner"
BOOT = (BUNDLE / "bootstrap.py").read_text()
COMMAND = ("/usr/bin/python3 -I -B -S -u -c '" + BOOT + "'").encode()
EXPECTED = {
    "runner": (BUNDLE / "runner.py").read_text(),
    "sample": json.loads((BUNDLE / "orin-sample.json").read_text()),
    "catalog": json.loads((BUNDLE / "catalog.json").read_text()),
}


class RestrictedServer(paramiko.ServerInterface):
    def __init__(self, client_key):
        self.key = client_key
        self.started = threading.Event()

    def get_allowed_auths(self, username):
        return "publickey"

    def check_auth_publickey(self, username, key):
        if username == "jetanvil" and key == self.key:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def check_channel_request(self, kind, chanid):
        if kind == "session" and chanid == 0:
            return paramiko.OPEN_SUCCEEDED
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_exec_request(self, channel, command):
        if command != COMMAND:
            return False
        self.started.set()
        return True


def serve(connection, host_key, client_key, remote):
    def video_event(*fields):
        # The driver checks independent byte counts and hashes. Keep RGB data,
        # file paths, inference coordinates and SSH session tokens out of this log.
        with (remote.parent / "video-wire").open("a") as record:
            print(*fields, file=record)

    with paramiko.Transport(connection) as transport:
        transport.add_server_key(host_key)
        server = RestrictedServer(client_key)
        try:
            transport.start_server(server=server)
        except (EOFError, OSError, paramiko.SSHException):
            return  # a client rejecting the host key never opens a channel
        chan = transport.accept(12)
        if not chan or not server.started.wait(5):
            return
        with chan, chan.makefile("rb") as stream:
            data = stream.readline(512 * 1024 + 1)
            if not data or json.loads(data) != EXPECTED:
                chan.send_exit_status(1)
                return
            with subprocess.Popen(
                ["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOT],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=remote,
                env={"HOME": str(remote), "LC_ALL": "C.UTF-8"},
            ) as process:
                try:
                    process.stdin.write(data)
                    frame = hashlib.sha256()
                    transcript = hashlib.sha256()
                    while raw := stream.readline(512 * 1024 + 1):
                        if len(raw) > 512 * 1024:
                            break
                        request = json.loads(raw)
                        method, params = request["method"], request["params"]
                        if method == "video.start":
                            transcript = hashlib.sha256()
                            video_event("start", params["operation"], params["videoSha256"])
                        if method == "video.frame":
                            block = base64.b64decode(params["data"], validate=True)
                            if params["offset"] == 0:
                                frame = hashlib.sha256()
                            frame.update(block)
                            video_event("chunk", params["index"], params["offset"], len(block),
                                        params["imageSha256"], frame.hexdigest())
                        if method in ("video.finish", "video.cancel"):
                            video_event(method.split(".")[1])
                        if request["method"] == "deployment.frame" and "data" in request["params"]:
                            params = request["params"]
                            block = base64.b64decode(params["data"], validate=True)
                            if params["offset"] == 0:
                                frame = hashlib.sha256()
                            frame.update(block)
                            with (remote.parent / "frames").open("a") as record:
                                record.write(f"{params['offset']} {len(block)} {frame.hexdigest()}\n")
                        if request["method"] == "artifact.chunk":
                            # Independent wire count. Do not record file contents or session tokens.
                            params = request["params"]
                            size = len(base64.b64decode(params["data"], validate=True))
                            with (remote.parent / "chunks").open("a") as record:
                                record.write(f"{params['role']} {params['offset']} {size}\n")
                        process.stdin.write(raw)
                        process.stdin.flush()
                        result = process.stdout.readline(8 * 1024 * 1024 + 1)
                        if not result:
                            break
                        if method == "video.poll":
                            event = json.loads(result).get("result", {})
                            if event.get("status") == "frame":
                                observation = event["frame"]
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


def main():
    # The negative host-key check intentionally resets its connection.
    logging.getLogger("paramiko.transport").setLevel(logging.CRITICAL)
    with tempfile.TemporaryDirectory(prefix="jetanvil-loopback-") as folder, socket.socket() as listener:
        root = Path(folder)
        remote = root / "remote-home"
        remote.mkdir(mode=0o700)
        (root / "chunks").touch()
        (root / "frames").touch()
        (root / "video-wire").touch()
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
        with subprocess.Popen(["node", str(HERE / "ssh-check.mjs")], env=env) as tests:
            while tests.poll() is None:
                try:
                    conn, _ = listener.accept()
                except socket.timeout:
                    continue
                threading.Thread(target=serve, args=(conn, host, client, remote), daemon=True).start()
            return tests.returncode


if __name__ == "__main__":
    sys.exit(main())
