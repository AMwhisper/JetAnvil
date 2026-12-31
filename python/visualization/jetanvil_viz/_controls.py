"""Internal Linux parameter channel. No HTTP, file persistence or retries."""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
import re
import select
import socket
import sys
import threading
import time
import traceback

if __package__:
    from . import _wire as wire
else:
    import _wire as wire


LIMIT = 8192
TTL_US = 30_000_000
COMPLETED = ("applied", "rejected", "expired", "failed")
REQUEST = {"v", "session", "seq", "name", "value", "revision", "deadline"}
REPLY = {"v", "session", "seq", "name", "revision", "status"}


def _now():
    return time.monotonic_ns() // 1000


def _check(valid):
    if not valid:
        raise ValueError("Invalid parameter message")


def _number(n):
    return ((type(n) is int and abs(n) <= wire.MAX_INT)
            or (type(n) is float and math.isfinite(n)))


@dataclass(frozen=True)
class Parameter:
    initial: float | int | bool
    minimum: float | int | None = None
    maximum: float | int | None = None

    def __post_init__(self):
        if type(self.initial) is bool:
            _check(self.minimum is self.maximum is None)
        else:
            _check(all(_number(n) for n in (self.initial, self.minimum, self.maximum)))
            if type(self.initial) is int:
                _check(type(self.minimum) is int and type(self.maximum) is int)
            self.coerce(self.initial)

    def coerce(self, value):
        kind = type(self.initial)
        if kind is bool:
            _check(type(value) is bool)
        else:
            _check(_number(value) and (kind is float or type(value) is int))
            _check(self.minimum <= value <= self.maximum)
        return kind(value)


def validate_specs(specs):
    _check(type(specs) is dict and 1 <= len(specs) <= 16)
    for name, spec in specs.items():
        _check(type(name) is str and re.fullmatch("[a-z][a-z0-9_-]{0,63}", name))
        _check(type(spec) is Parameter)


def pack(data):
    packet = json.dumps(data, allow_nan=False, separators=(",", ":")).encode()
    _check(len(packet) <= LIMIT)
    return packet


def receive(sock):
    # No ancillary buffer. Linux disposes of undisclosed SCM_RIGHTS descriptors.
    data, extra, flags, _ = sock.recvmsg(LIMIT, 0, socket.MSG_CMSG_CLOEXEC)
    _check(data and not extra and not flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC))
    obj = json.loads(data.decode("utf-8"), object_pairs_hook=wire._object, parse_constant=wire._constant)
    _check(type(obj) is dict)
    return obj


def send(sock, message):
    packet = pack(message)
    _check(sock.send(packet, socket.MSG_NOSIGNAL) == len(packet))


class Endpoint:
    def __init__(self, sock, session, specs):
        validate_specs(specs)
        _check(type(session) is str and re.fullmatch("[a-f0-9]{32}", session))
        _check(sock.family == socket.AF_UNIX and sock.type == socket.SOCK_SEQPACKET)
        self.sock = sock
        self.session = session
        self.specs = specs.copy()
        self.revisions = dict.fromkeys(specs, 0)
        self.values = {name: spec.initial for name, spec in specs.items()}
        self.seq = 0
        self.lock = threading.Lock()
        self.frozen = False

    def freeze(self):
        self.frozen = True
        self.sock.close()
        return "unknown"

    def check(self, data, keys, seq):
        _check(data.keys() == keys and data["session"] == self.session)
        for field in ("v", "seq", "revision"):
            _check(wire._unsigned(data[field]))
        _check(data["v"] == 1 and data["seq"] == seq)
        _check(type(data["name"]) is str and data["name"] in self.specs)


class Application(Endpoint):
    """The handler runs synchronously on the creator thread and owns all mutation."""

    def __init__(self, sock, session, specs):
        super().__init__(sock, session, specs)
        sock.setblocking(False)
        self.owner = threading.current_thread()
        self.failed = set()

    @property
    def handler_error(self):
        if self.failed:
            return "The application handler failed for " + ", ".join(sorted(self.failed)) + "."

    def poll(self, handler):
        if threading.current_thread() is not self.owner or not self.lock.acquire(False):
            raise RuntimeError("Poll on the creator thread without re-entry.")
        try:
            if self.frozen:
                return "unknown"
            try:
                data = receive(self.sock)
            except BlockingIOError:
                return None
            self.check(data, REQUEST, self.seq + 1)
            self.seq += 1
            deadline = data["deadline"]
            _check(wire._unsigned(deadline) and deadline <= _now() + TTL_US)
            name = data["name"]
            value = self.specs[name].coerce(data["value"])
            peer = select.poll()
            peer.register(self.sock, select.POLLRDHUP)
            if peer.poll(0):
                return self.freeze()
            if self.revisions[name] != data["revision"]:
                status = "stale"
            elif _now() >= deadline:
                status = "expired"
            else:
                # The deadline limits admission, never the duration of a callback.
                try:
                    result = handler(name, value)
                    if type(result) is not bool:
                        raise TypeError("Parameter handlers must return True or False")
                except Exception as exc:
                    status = "failed"
                    self.failed.add(name)
                    # Only the application terminal gets details, never the dashboard.
                    try:
                        print(f"JetAnvil: the parameter handler failed for {name}.", file=sys.stderr)
                        traceback.print_exception(type(exc), exc, exc.__traceback__)
                    except Exception:
                        pass
                else:
                    status = "applied" if result else "rejected"
                    if result:
                        self.failed.discard(name)
                        self.values[name] = value
            # Consume the revision even on refusal. A delayed POST must not become
            # admissible again just because the confirmed value stayed the same.
            if status in COMPLETED:
                self.revisions[name] += 1
            send(self.sock, dict(v=1, session=self.session, seq=self.seq, name=name,
                                 revision=self.revisions[name], status=status))
            return status
        except (OSError, ValueError, RecursionError, OverflowError):
            return self.freeze()
        except BaseException:
            # Interrupts may arrive after mutation but before a peer sees the reply.
            self.freeze()
            raise
        finally:
            self.lock.release()


class Broker(Endpoint):
    """One outstanding write at most. The caller must not retry an uncertain result."""

    def invalid(self, name, value, revision):
        if type(name) is not str or name not in self.specs or not wire._unsigned(revision):
            return "invalid"
        if self.revisions[name] != revision:
            return "stale"
        try:
            self.specs[name].coerce(value)
        except ValueError:
            return "invalid"
        return None

    def change(self, name, value, revision):
        if not self.lock.acquire(False):
            return "busy"
        try:
            if self.frozen:
                return "unknown"
            invalid = self.invalid(name, value, revision)
            if invalid:
                return invalid
            value = self.specs[name].coerce(value)
            self.seq += 1
            deadline = _now() + TTL_US
            self.sock.settimeout(.1)
            send(self.sock, dict(v=1, session=self.session, seq=self.seq, name=name,
                                 value=value, revision=revision, deadline=deadline))
            # Only the application knows whether it entered the handler. A
            # shutdown wakes this single reader even if the owner never polls.
            self.sock.settimeout(None)
            reply = receive(self.sock)
            self.check(reply, REPLY, self.seq)
            status = reply["status"]
            _check(reply["name"] == name and status in COMPLETED)
            _check(reply["revision"] == revision + 1)
            self.revisions[name] += 1
            if status == "applied":
                self.values[name] = value
            elif status == "failed":
                self.values[name] = None
            return status
        except (OSError, ValueError, RecursionError, OverflowError):
            return self.freeze()
        except BaseException:
            # Interrupts may arrive after mutation but before a peer sees the reply.
            self.freeze()
            raise
        finally:
            self.lock.release()
