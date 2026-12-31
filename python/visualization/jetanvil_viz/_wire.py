"""Internal v1 IPC reference. Use the blocking codec only on transport workers."""
from __future__ import annotations

import json
import math
import os
import re
import socket
import struct
import threading
import time
from contextlib import suppress

CONTROL, PREVIEW = "control", "preview"
CHANNELS = (CONTROL, PREVIEW)
MAX_HEADER = 16 * 1024
MAX_FRAME = 4 * 1024 * 1024
MAX_INT = 2**53 - 1
MAX_STREAMS = 64
STREAM_ID = re.compile(r"[a-z][a-z0-9_-]{0,63}")
BASE = {"v", "session", "type", "payload_length"}
FIELDS = {
    "hello": {"role"},
    "ready": {"role"},
    "demand": {"stream", "enabled"},
    "frame": {"stream", "label", "seq", "t_us"},
    "sample": {"stream", "label", "seq", "t_us", "value", "unit"},
    "close": {"reason"},
}


class ProtocolError(ValueError):
    """The message is a stable error identifier, never peer-controlled text."""


class PreviewEnded(EOFError):
    """Retire preview and immediately drain control until close, EOF or deadline."""


def _require(ok, code):
    if not ok:
        raise ProtocolError(code)


def _object(pairs):
    obj = dict(pairs)
    _require(len(obj) == len(pairs), "duplicate")
    return obj


def _constant(_):
    raise ProtocolError("number")


def _text(value, minimum, maximum):
    _require(isinstance(value, str) and not re.search(r"[\x00-\x1f\x7f\ud800-\udfff]", value)
             and minimum <= len(value.encode("utf-8")) <= maximum, "text")


def _unsigned(n):
    return type(n) is int and 0 <= n <= MAX_INT


def validate(h):
    _require(isinstance(h, dict), "shape")
    _require(_unsigned(h.get("v")) and h["v"] == 1, "version")
    kind = h.get("type")
    _require(isinstance(kind, str) and kind in FIELDS, "type")
    _require(h.keys() == BASE | FIELDS[kind], "fields")
    _require(isinstance(h["session"], str) and re.fullmatch("[0-9a-f]{32}", h["session"]), "session")
    size = h["payload_length"]
    _require(_unsigned(size) and (2 <= size <= MAX_FRAME if kind == "frame" else size == 0), "payload_length")
    if "stream" in h:
        _require(isinstance(h["stream"], str) and STREAM_ID.fullmatch(h["stream"]), "stream")
    if kind in ("frame", "sample"):
        _require(_unsigned(h["seq"]) and _unsigned(h["t_us"]), "counter")
        _text(h["label"], 1, 128)
    if kind == "sample":
        _text(h["unit"], 0, 32)
        n = h["value"]
        _require(n is None or (type(n) is int and abs(n) <= MAX_INT)
                 or (type(n) is float and math.isfinite(n)), "number")
    elif kind == "demand":
        _require(type(h["enabled"]) is bool, "boolean")
    elif kind == "close":
        _require(h["reason"] in ("done", "stopped", "error"), "reason")
    elif kind in ("hello", "ready"):
        _require(h["role"] in CHANNELS, "role")


def _payload(h, payload):
    _require(isinstance(payload, bytes) and len(payload) == h["payload_length"], "payload_length")
    _require(not payload or payload.startswith(b"\xff\xd8"), "jpeg")


def encode(h, payload=b""):
    validate(h)
    _payload(h, payload)
    header = json.dumps(h, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    _require(0 < len(header) <= MAX_HEADER, "header_length")
    return struct.pack(">I", len(header)) + header + payload


def _read(sock, size, deadline, *, boundary=False):
    buf = bytearray(size)
    view = memoryview(buf)
    while view:
        if deadline is not None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("handshake")
            sock.settimeout(remaining)
        n = sock.recv_into(view)
        if not n:
            if boundary and len(view) == size:
                raise EOFError
            raise ProtocolError("truncated")
        view = view[n:]
    return bytes(buf)


def decode(sock, *, deadline=None, check=None):
    """Read one record. A clean EOF differs from truncation. Restore the caller's timeout."""
    timeout = sock.gettimeout()
    try:
        size, = struct.unpack(">I", _read(sock, 4, deadline, boundary=True))
        _require(1 <= size <= MAX_HEADER, "header_length")
        header = _read(sock, size, deadline)
        try:
            h = json.loads(header.decode("utf-8"), object_pairs_hook=_object, parse_constant=_constant)
        except ProtocolError:
            raise
        except (ValueError, RecursionError, OverflowError) as error:
            raise ProtocolError("json") from error
        validate(h)
        if check is not None:
            check(h)
        payload = _read(sock, h["payload_length"], deadline)
        _payload(h, payload)
        return h, payload
    finally:
        if deadline is not None:
            sock.settimeout(timeout)


class Link:
    """One endpoint, driven serially by a transport worker. Both sockets share fate."""

    def __init__(self, control, preview, session=None, *, previews=("video",)):
        self.sockets = {CONTROL: control, PREVIEW: preview}
        self.publisher = session is not None
        self.session = session
        self.active = False
        self.closed = False
        _require(len(previews) <= MAX_STREAMS, "stream_limit")
        self.streams = {}
        self.demand = {}
        for name in previews:
            _require(isinstance(name, str) and re.fullmatch("[a-z][a-z0-9_-]{0,63}", name), "stream")
            _require(name not in self.streams, "metadata")
            self.streams[name] = None
            self.demand[name] = False
        self.drain_deadline = None

    def preview_lane(self):
        """Opt in after handshake. Only this state machine accesses the preview stream."""
        _require(self.active and list(self.demand) == ["video"], "state")
        lane = Link(None, self.sockets[PREVIEW], self.session if self.publisher else None)
        lane.sockets.pop(CONTROL)
        lane.session = self.session
        lane.active = True
        return lane

    def send_demand(self, enabled):
        # A failed reverse write must not discard queued samples or a final close.
        h = dict(v=1, type="demand", session=self.session, payload_length=0,
                 stream="video", enabled=enabled)
        self._check(h, CONTROL, True)
        self.sockets[CONTROL].sendall(encode(h))

    def read_demand(self):
        def check(h):
            _require(h["type"] == "demand", "direction")
            self._check(h, CONTROL, False)
        return decode(self.sockets[CONTROL], deadline=time.monotonic() + .15, check=check)[0]["enabled"]

    def after_fork(self):
        """Drop copies only. Shutdown here would also tear down the original connection."""
        self._retire(False)

    def abort(self):
        self._retire(True)

    def _retire(self, shutdown):
        self.closed = True
        self.active = False
        for sock in self.sockets.values():
            if shutdown:
                with suppress(OSError):
                    sock.shutdown(socket.SHUT_RDWR)
            with suppress(OSError):
                sock.close()

    def handshake(self, timeout=5.0):
        deadline = time.monotonic() + timeout
        try:
            _require(not self.active and not self.closed, "state")
            for expected, sending in (("hello", self.publisher), ("ready", not self.publisher)):
                for channel, sock in self.sockets.items():
                    if sending:
                        data = encode(dict(v=1, type=expected, session=self.session,
                                           role=channel, payload_length=0))
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise TimeoutError("handshake")
                        original = sock.gettimeout()
                        sock.settimeout(remaining)
                        try:
                            sock.sendall(data)
                        finally:
                            sock.settimeout(original)
                    else:
                        def check(h):
                            _require(h["type"] == expected and h["role"] == channel, "handshake")
                            _require(self.session is None or self.session == h["session"], "session")
                        h, _ = decode(sock, deadline=deadline, check=check)
                        self.session = h["session"]
            self.active = True
        except (OSError, EOFError, ProtocolError):
            self.abort()
            raise

    def _check(self, h, channel, sending):
        _require(h["session"] == self.session, "session")
        kind = h["type"]
        _require(channel == (PREVIEW if kind == "frame" else CONTROL), "channel")
        if kind == "close":
            return
        offered = ("sample", "frame") if sending == self.publisher else ("demand",)
        _require(kind in offered, "direction")
        name = h["stream"]
        _require((name in self.demand) == (kind in ("frame", "demand")), "metadata")
        if name not in self.streams:
            _require(len(self.streams) < MAX_STREAMS, "stream_limit")
            self.streams[name] = None
        last = self.streams[name]
        if kind == "demand":
            self.demand[name] = h["enabled"]
            return
        meta = kind, h["label"], h.get("unit")
        if last is not None:
            _require(last[0] == meta, "metadata")
            _require(last[1] < h["seq"] and last[2] <= h["t_us"], "order")
        self.streams[name] = meta, h["seq"], h["t_us"]

    def send(self, channel, h, payload=b""):
        try:
            _require(self.active and channel in CHANNELS, "state")
            _require(self.drain_deadline is None, "draining")
            record = encode(h, payload)
            self._check(h, channel, True)
            self.sockets[channel].sendall(record)
            if h["type"] == "close":
                self.abort()
        except (ProtocolError, OSError):
            self.abort()
            raise

    def receive(self, channel):
        try:
            _require(self.active and channel in CHANNELS, "state")
            _require(self.drain_deadline is None or channel == CONTROL, "draining")
            result = decode(self.sockets[channel], deadline=self.drain_deadline,
                            check=lambda h: self._check(h, channel, False))
            if result[0]["type"] == "close":
                self.abort()
            return result
        except EOFError as error:
            if channel == PREVIEW:
                # Peer shutdown can be observed here before a queued control record.
                self.drain_deadline = time.monotonic() + 1.0
                self.sockets[PREVIEW].close()
                raise PreviewEnded from error
            self.abort()
            raise
        except (ProtocolError, OSError):
            self.abort()
            raise


class Latest:
    """Single-slot mailbox per stream. A writer owns its record exclusively after take()."""

    def __init__(self):
        self._lock = threading.Lock()
        self._pending = None
        self.dropped = 0

    def publish(self, record):
        with self._lock:
            self.dropped += self._pending is not None
            self._pending = record

    def take(self):
        with self._lock:
            record, self._pending = self._pending, None
            return record


def parent_alive(original_pid):
    """A child checks this on bounded poll ticks, even when no socket is readable.

    Supply the publisher PID recorded before spawning. A leaked socket in an
    unrelated worker cannot keep a reparented visualization service alive.
    """
    return original_pid > 0 and os.getppid() == original_pid
