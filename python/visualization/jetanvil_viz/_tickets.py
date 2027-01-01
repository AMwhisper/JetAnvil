"""Short-lived invitations on Linux. The HTTP endpoint cannot mint tickets."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import socket
import struct
import threading

if __package__:
    from . import _wire as wire
else:
    import _wire as wire


def address(pid, port=None):
    # A C++ program can serve several dashboards, so its addresses end with the port.
    return b"\0jetanvil-viz-v1-" + b"-".join(str(n).encode("ascii") for n in (pid, port) if n is not None)


def peer(connection):
    pid, uid, _ = struct.unpack("iII", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if pid <= 0 or uid != os.geteuid():
        raise PermissionError
    return pid


def receive(connection):
    body, _, flags, _ = connection.recvmsg(512)
    if flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC):
        raise ValueError
    value = json.loads(body.decode("utf-8"), object_pairs_hook=wire._object, parse_constant=wire._constant)
    if type(value) is not dict:
        raise ValueError
    return value


def _caller(connection):
    pid = peer(connection)
    runner = os.environ.get("JETANVIL_VIZ_RUNNER_PID")
    if runner is None:
        # Standalone desktop runs trust the current Linux account.
        return pid
    if str(pid) != runner:
        raise PermissionError
    # Do not accept a reused PID if the launching process has exited.
    current = os.getppid()
    for _ in range(128):
        if current == pid:
            return pid
        if current <= 1:
            break
        record = Path(f"/proc/{current}/stat").read_bytes().rpartition(b")")[2].split()
        if len(record) < 2:
            break
        current = int(record[1])
    raise PermissionError


def _answer(connection, panel, port):
    connection.settimeout(.2)
    caller = _caller(connection)
    data = receive(connection)
    if (data.keys() - {"cancel"} != {"pid", "port"} or type(data["pid"]) is not int
            or data["pid"] != caller or type(data["port"]) is not int or data["port"] != port):
        return
    if "cancel" in data and (type(data["cancel"]) is not str or not re.fullmatch("[a-f0-9]{64}", data["cancel"])):
        return
    result = panel.invitation(data.get("cancel"))
    connection.send(json.dumps(result).encode("ascii"))


@contextmanager
def listen(port, panel):
    """A bounded, single reader. Losing it must not take down the display."""
    if panel is None:
        yield
        return

    def serve():
        while not stopped.is_set():
            try:
                connection, _ = listener.accept()
                with connection:
                    _answer(connection, panel, port)
            except (OSError, ValueError, RecursionError):
                continue

    stopped = threading.Event()
    listener = None
    try:
        try:
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
            listener.bind(address(os.getpid()))
            listener.listen(4)
            listener.settimeout(.2)
            threading.Thread(target=serve, name="viz-invitations", daemon=True).start()
        except (OSError, RuntimeError):
            # Manual unlock remains available on hosts that prohibit local IPC.
            pass
        yield
    finally:
        stopped.set()
        if listener is not None:
            listener.close()
