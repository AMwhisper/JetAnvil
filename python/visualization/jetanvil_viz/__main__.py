"""Open a local Linux dashboard without displaying a persistent write key."""
import argparse
import json
import os
from pathlib import Path
import re
import socket
import subprocess

from . import _tickets


def _rows(name):
    remaining = 2**24
    with open("/proc/net/" + name, "rb") as source:
        header = source.readline(1024)
        if not header.endswith(b"\n") or (name != "unix" and header.split()[:2] != [b"sl", b"local_address"]):
            raise ValueError
        while line := source.readline(1024):
            remaining -= len(line)
            row = line.split()
            if remaining < 0 or not line.endswith(b"\n"):
                raise ValueError
            if name != "unix":
                if len(row) < 4 or not re.fullmatch(rb"[0-9A-F]{2}", row[3]):
                    raise ValueError
                # Linux lists every TCP listener first. Stop before the potentially large TIME_WAIT tail.
                if row[3] != b"0A":
                    return
                if len(row) < 10 or not row[9].isdigit():
                    raise ValueError
            yield row


def _listener(port):
    # Count conflicting binds, including dual-stack listeners, before identifying the owner.
    number = f":{port:04X}".encode()
    loopback = socket.inet_aton("127.0.0.1")[::-1].hex().upper().encode()
    inode = None
    for row in _rows("tcp"):
        if row[1] == b"00000000" + number:
            raise ValueError
        if row[1] == loopback + number:
            if inode is not None:
                raise ValueError
            inode = row[9]
    if not inode:
        raise ValueError
    if Path("/proc/net/tcp6").exists():
        for row in _rows("tcp6"):
            if row[1].endswith(number) and row[1][:-5] in (
                    b"0" * 32, b"0" * 16 + b"FFFF0000" + loopback, b"0" * 16 + b"FFFF000000000000"):
                raise ValueError
    for row in _rows("unix"):
        if len(row) != 8:
            continue
        match = re.fullmatch(rb"@jetanvil-viz-v1-([1-9][0-9]{0,9})(-%d)?" % port, row[-1])
        if not match:
            continue
        pid = int(match[1])
        try:
            with os.scandir(f"/proc/{pid}/fd") as fds:
                for fd in fds:
                    try:
                        if os.readlink(fd.path).encode() == b"socket:[" + inode + b"]":
                            return pid, inode, _tickets.address(pid, match[2] and port)
                    except FileNotFoundError:
                        continue
        except (FileNotFoundError, PermissionError):
            continue
    raise ValueError


def _request(owner, port, cancel=None):
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as connection:
        connection.settimeout(.5)
        connection.connect(owner[2])
        if _tickets.peer(connection) != owner[0]:
            raise ValueError
        data = {"pid": os.getpid(), "port": port}
        if cancel is not None:
            data["cancel"] = cancel
        connection.send(json.dumps(data).encode("ascii"))
        result = _tickets.receive(connection)
    if cancel is not None:
        return
    if (result.keys() != {"session", "ticket"}
            or not re.fullmatch("[a-f0-9]{32}", result["session"])
            or not re.fullmatch("[a-f0-9]{64}", result["ticket"])):
        raise ValueError
    return result


def open_dashboard(port):
    owner = _listener(port)
    result = _request(owner, port)
    opened = False
    try:
        if _listener(port) != owner:
            return False
        url = f"http://127.0.0.1:{port}/#ja-v1-{result['session']}-{result['ticket']}"
        opened = subprocess.run(["xdg-open", url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, timeout=10).returncode == 0
        return opened
    finally:
        if not opened:
            _request(owner, port, result["ticket"])


def main():
    parser = argparse.ArgumentParser(description="Open a local display settings dashboard on Linux.")
    parser.add_argument("action", choices=["open"])
    parser.add_argument("--port", type=int, default=5100)
    args = parser.parse_args()
    try:
        if 1024 <= args.port <= 65535 and open_dashboard(args.port):
            return
    except (OSError, ValueError, TypeError, IndexError, RecursionError, subprocess.SubprocessError):
        pass
    parser.exit(1, "Cannot open this dashboard. Check the port, display settings and desktop browser.\n")


if __name__ == "__main__":
    main()
