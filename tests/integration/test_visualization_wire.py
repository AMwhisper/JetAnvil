"""Public synthetic conformance tests. No display, SSH or optional dependencies."""
import json
import os
from pathlib import Path
import socket
import subprocess
import struct
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "python/visualization"))
from jetanvil_viz import _wire as w
sys.path.pop(0)

SESSION = "0123456789abcdef" * 2
VECTORS = json.loads((ROOT / "contracts/visualization/v1/vectors.json").read_text())


def msg(kind, **fields):
    return dict(v=1, session=SESSION, type=kind, payload_length=0) | fields


SAMPLE = msg("sample", stream="interval", seq=3, t_us=6, label="帧间隔", unit="ms", value=2.5)
FRAME = msg("frame", stream="video", seq=1, t_us=4, label="画面", payload_length=2)


def raw(data):
    return struct.pack(">I", len(data)) + data


def read(data):
    tx, rx = socket.socketpair()
    with tx, rx:
        rx.settimeout(1)
        tx.sendall(data)
        tx.shutdown(socket.SHUT_WR)
        return w.decode(rx)


@pytest.mark.parametrize("vector", VECTORS, ids=lambda row: row["name"])
def test_vector(vector):
    data = bytes.fromhex(vector["hex"])
    if "error" in vector:
        with pytest.raises(w.ProtocolError, match="^" + vector["error"] + "$"):
            read(data)
    else:
        header, body = read(data)
        assert header == vector["header"]
        assert body.hex() == vector["body_hex"]
        assert read(w.encode(header, body)) == (header, body)


@pytest.mark.parametrize("key,bad", [
    ("v", True), ("v", 1.0), ("seq", False), ("seq", 1.0), ("seq", -1),
    ("t_us", 2**53), ("value", 2**53), ("value", True), ("value", float("nan")),
    ("value", float("inf")), ("value", [0]), ("label", "图" * 43), ("label", "\ud800"),
    ("unit", "x" * 33), ("unit", "\x7f"), ("stream", "a/b"), ("stream", {}),
    ("session", "ABC"), ("unexpected", 1), ("payload_length", 1), ("type", []),
])
def test_invalid_fields(key, bad):
    h = SAMPLE | {key: bad}
    with pytest.raises(w.ProtocolError):
        read(raw(json.dumps(h).encode()))
    with pytest.raises(w.ProtocolError):
        w.encode(h)


@pytest.mark.parametrize("changes", [{"type": "future"}, {"extra": True}])
def test_encode_checks_version_before_message_shape(changes):
    with pytest.raises(w.ProtocolError, match="^version$"):
        w.encode(SAMPLE | {"v": 2} | changes)


@pytest.mark.parametrize("data", [b"\xef\xbb\xbf{}", b"\xff", b"[]", b"{}", b"[" * 10000,
                                   b'{"v":1,"v":2}', b'{"n":NaN}', b'{"n":Infinity}'])
def test_malformed_header(data):
    with pytest.raises(w.ProtocolError):
        read(raw(data))


def test_exact_header_and_counter_limits():
    h = SAMPLE | {"seq": w.MAX_INT, "t_us": w.MAX_INT, "value": -w.MAX_INT, "label": "é" * 64}
    assert read(raw(json.dumps(h).encode().ljust(w.MAX_HEADER))) == (h, b"")
    for size in (0, w.MAX_HEADER + 1):
        with pytest.raises(w.ProtocolError, match="header_length"):
            read(struct.pack(">I", size))


def test_maximum_frame_and_preflight():
    tx, rx = socket.socketpair()
    with tx, rx, ThreadPoolExecutor(1) as pool:
        tx.settimeout(3)
        rx.settimeout(3)
        body = b"\xff\xd8" + bytes(w.MAX_FRAME - 2)
        h = FRAME | {"payload_length": len(body)}
        writing = pool.submit(tx.sendall, w.encode(h, body))
        assert w.decode(rx) == (h, body)
        writing.result()
        # The writer is still open with no body. Waiting for a body would time out.
        tx.sendall(raw(json.dumps(h | {"payload_length": w.MAX_FRAME + 1}).encode()))
        with pytest.raises(w.ProtocolError, match="payload_length"):
            w.decode(rx)


def test_short_reads_and_coalesced_records():
    class SingleByte(socket.socket):
        def recv_into(self, buf):
            return super().recv_into(buf, 1)

    tx, rx = socket.socketpair()
    with tx, SingleByte(fileno=rx.detach()) as sock:
        tx.sendall(w.encode(SAMPLE) + w.encode(FRAME, b"\xff\xd8"))
        tx.shutdown(socket.SHUT_WR)
        assert w.decode(sock) == (SAMPLE, b"")
        assert w.decode(sock) == (FRAME, b"\xff\xd8")
        with pytest.raises(EOFError):
            w.decode(sock)
    packet = w.encode(FRAME, b"\xff\xd8")
    for n in (1, 3, 4, 20, len(packet) - 1):
        with pytest.raises(w.ProtocolError, match="truncated"):
            read(packet[:n])


@contextmanager
def links(*, active=True):
    a, b = socket.socketpair()
    c, d = socket.socketpair()
    with a, b, c, d:
        for sock in (a, b, c, d):
            sock.settimeout(1)
        pub, child = w.Link(a, c, SESSION), w.Link(b, d)
        if active:
            with ThreadPoolExecutor(1) as pool:
                ready = pool.submit(child.handshake, 1)
                pub.handshake(1)
                ready.result()
        yield pub, child


def test_session():
    with links() as (pub, child):
        assert child.session == pub.session and not pub.demand.get("video", False)
        child.send(w.CONTROL, msg("demand", stream="video", enabled=True))
        pub.receive(w.CONTROL)
        assert pub.demand["video"]
        pub.send(w.CONTROL, SAMPLE)
        pub.send(w.PREVIEW, FRAME, b"\xff\xd8")
        assert child.receive(w.PREVIEW)[0] == FRAME
        assert child.receive(w.CONTROL)[0] == SAMPLE
        pub.send(w.CONTROL, SAMPLE | {"seq": 99, "value": None})
        assert child.receive(w.CONTROL)[0]["value"] is None
        child.send(w.CONTROL, msg("close", reason="done"))
        assert pub.receive(w.CONTROL)[0]["reason"] == "done"
        assert child.closed and pub.closed


@pytest.mark.parametrize("second", [
    msg("hello", role="control"), msg("hello", role="preview", session="f"*32),
    msg("ready", role="preview"), SAMPLE,
])
def test_crossed_handshake(second):
    with links(active=False) as (pub, child):
        pub.sockets[w.CONTROL].sendall(w.encode(msg("hello", role="control")))
        pub.sockets[w.PREVIEW].sendall(w.encode(second))
        with pytest.raises(w.ProtocolError):
            child.handshake(.3)
        assert all(sock.fileno() == -1 for sock in child.sockets.values())


def test_timeout_and_early_send():
    with links(active=False) as (pub, child):
        pub.sockets[w.CONTROL].sendall(b"\x00")
        with pytest.raises(TimeoutError):
            child.handshake(.02)
        assert child.closed
        with pytest.raises(w.ProtocolError, match="state"):
            pub.send(w.CONTROL, SAMPLE)
        assert pub.closed


@pytest.mark.parametrize("bad", [
    SAMPLE, SAMPLE | {"seq": 2}, SAMPLE | {"seq": 4, "t_us": 3}, SAMPLE | {"label": "other"},
    SAMPLE | {"session": "0" * 32}, msg("demand", stream="foo", enabled=True),
    msg("ready", role="control"),
])
def test_receive_aborts_both_channels(bad):
    with links() as (pub, child):
        pub.send(w.CONTROL, SAMPLE)
        child.receive(w.CONTROL)
        pub.sockets[w.CONTROL].sendall(w.encode(bad))
        with pytest.raises(w.ProtocolError):
            child.receive(w.CONTROL)
        assert all(sock.fileno() == -1 for sock in child.sockets.values())


def test_bad_channel_precedes_body_read():
    with links() as (pub, child):
        pub.sockets[w.CONTROL].sendall(raw(json.dumps(FRAME).encode()))
        with pytest.raises(w.ProtocolError, match="channel"):
            child.receive(w.CONTROL)
        assert child.closed


def test_bounded_streams():
    with links() as (pub, child):
        for i in range(w.MAX_STREAMS - 1):  # One stream is reserved for preview.
            pub.send(w.CONTROL, SAMPLE | {"stream": f"s{i}"})
            child.receive(w.CONTROL)
        with pytest.raises(w.ProtocolError, match="stream_limit"):
            pub.send(w.CONTROL, SAMPLE)


def test_stalled_preview_only_drops_whole_unsent_records():
    with links() as (pub, child), ThreadPoolExecutor(1) as pool:
        pub.sockets[w.PREVIEW].setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 4096)
        data = b"\xff\xd8" + bytes(256 * 1024)
        image = FRAME | {"payload_length": len(data)}
        slot = w.Latest()
        slot.publish((image, data))
        writing = pool.submit(pub.send, w.PREVIEW, *slot.take())
        # Observe an in-flight partial write before offering more frames.
        assert child.sockets[w.PREVIEW].recv(1, socket.MSG_PEEK)
        for n in range(2, 1002):
            slot.publish((image | {"seq": n}, data))
        assert slot.dropped == 999 and not writing.done()
        assert child.receive(w.PREVIEW) == (image, data)
        writing.result()
        assert slot.take()[0]["seq"] == 1001 and slot.take() is None


def test_parent_exit_wins_over_worker_holding_descriptors():
    # We play the worker retaining tx. A separate publisher forks the service
    # and exits after its child has observed the original parent.
    scenario = """
import os, socket, sys, time
sys.path.insert(0, sys.argv[1])
from jetanvil_viz import _wire
tx, rx = (socket.socket(fileno=int(fd)) for fd in sys.argv[2:])
parent = os.getpid()
if os.fork():
    rx.close()
    tx.settimeout(3)
    assert tx.recv(1) == b"!"
    os._exit(0)
tx.close()
assert _wire.parent_alive(parent)
rx.sendall(b"!")
deadline = time.monotonic() + 3
while _wire.parent_alive(parent) and time.monotonic() < deadline:
    time.sleep(.01)
assert not _wire.parent_alive(parent)
rx.setblocking(False)
try:
    rx.recv(1)
except BlockingIOError:
    rx.close()
    print("service exited before EOF", flush=True)
"""
    tx, rx = socket.socketpair()
    with tx, rx:
        fds = tx.fileno(), rx.fileno()
        result = subprocess.run([sys.executable, "-I", "-c", scenario, str(ROOT / "python/visualization"),
                                 *map(str, fds)], pass_fds=fds, capture_output=True, timeout=6,
                                text=True, check=True)
        assert result.stdout.strip() == "service exited before EOF"


def test_last_sample_and_reason_survive_preview_eof():
    with links() as (pub, child):
        pub.send(w.CONTROL, SAMPLE)
        pub.send(w.CONTROL, msg("close", reason="done"))
        with pytest.raises(w.PreviewEnded):
            child.receive(w.PREVIEW)
        assert not child.closed
        assert child.receive(w.CONTROL)[0] == SAMPLE
        assert child.receive(w.CONTROL)[0]["reason"] == "done"
        assert child.closed


def test_preview_eof_drain_has_an_absolute_deadline(monkeypatch):
    with links() as (pub, child):
        pub.sockets[w.PREVIEW].close()
        with pytest.raises(w.PreviewEnded):
            child.receive(w.PREVIEW)
        with monkeypatch.context() as mp:
            mp.setattr(w.time, "monotonic", lambda: child.drain_deadline + 1)
            with pytest.raises(TimeoutError):
                child.receive(w.CONTROL)
        assert child.closed


def test_preview_truncation_is_not_boundary_eof():
    with links() as (pub, child):
        pub.sockets[w.PREVIEW].sendall(w.encode(FRAME, b"\xff\xd8")[:-1])
        pub.abort()
        with pytest.raises(w.ProtocolError, match="truncated"):
            child.receive(w.PREVIEW)
        assert child.closed


def test_forked_worker_drops_copies_without_shutdown():
    with links() as (pub, child):
        copies = w.Link(*(s.dup() for s in pub.sockets.values()), SESSION)
        copies.after_fork()
        pub.send(w.CONTROL, SAMPLE)
        assert child.receive(w.CONTROL)[0] == SAMPLE
        with pub.sockets[w.CONTROL].dup():
            pub.abort()
            with pytest.raises(EOFError):
                child.receive(w.CONTROL)
            assert child.closed


def test_publisher_rejects_mixed_ready():
    with links(active=False) as (pub, child):
        for k in w.CHANNELS:
            h = msg("ready", role=k)
            if k == w.PREVIEW:
                h["session"] = "1" * 32
            child.sockets[k].sendall(w.encode(h))
        with pytest.raises(w.ProtocolError, match="session"):
            pub.handshake(1)
        assert pub.closed


def test_preview_ids_are_reserved_before_the_first_frame():
    with links() as (pub, child):
        assert child.demand == pub.demand == {"video": False}
        with pytest.raises(w.ProtocolError, match="metadata"):
            pub.send(w.CONTROL, SAMPLE | {"stream": "video"})
    with links() as (_, child):
        with pytest.raises(w.ProtocolError, match="metadata"):
            child.send(w.CONTROL, msg("demand", stream="unknown", enabled=True))
