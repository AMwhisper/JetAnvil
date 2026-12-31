"""Session-scoped authorization and a bounded, single-writer JSON API."""
import json
import re
import secrets
import threading
import time

if __package__:
    from . import _controls as controls, _wire as wire
else:
    import _controls as controls
    import _wire as wire


def _matches(candidate, secret):
    return (type(candidate) is str and candidate.isascii() and len(candidate) == 64
            and secrets.compare_digest(candidate, secret))


def read_post(sock, host, headers, body, deadline):
    if not re.fullmatch(rb"127\.0\.0\.1(?::[1-9][0-9]{0,4})?", host):
        raise ValueError
    if b":" in host and int(host.partition(b":")[2]) > 65535:
        raise ValueError
    if headers.get(b"origin") != b"http://" + host:
        raise ValueError
    if (headers.get(b"content-type") != b"application/json" or b"transfer-encoding" in headers
            or b"content-encoding" in headers or b"expect" in headers):
        raise ValueError
    length = headers.get(b"content-length", b"")
    if not re.fullmatch(rb"[1-9][0-9]{0,3}", length) or not len(body) <= int(length) <= 2048:
        raise ValueError
    while len(body) < int(length):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError
        sock.settimeout(remaining)
        data = sock.recv(int(length) - len(body))
        if not data:
            raise ValueError
        body += data
    sock.settimeout(1)
    request = json.loads(body.decode("utf-8"), object_pairs_hook=wire._object, parse_constant=wire._constant)
    if not isinstance(request, dict):
        raise ValueError
    return request


class Panel:
    def __init__(self, sock, session):
        sock.settimeout(1)
        data = controls.receive(sock)
        if (data.keys() != {"key", "session", "specs"} or data["session"] != session
                or not isinstance(data["key"], str) or not re.fullmatch("[a-f0-9]{64}", data["key"])
                or not isinstance(data["specs"], dict)):
            raise ValueError
        specs = {k: controls.Parameter(**spec) for k, spec in data["specs"].items()}
        self.broker = controls.Broker(sock, session, specs)
        self._key = data["key"]
        self._holder = None
        self._until = self._next_claim = 0
        self._gate = threading.Lock()
        self.publish()
        controls.send(sock, dict(session=session, ready=True))

    def publish(self):
        b = self.broker
        # Replace a whole immutable snapshot. HTTP readers never wait for a callback.
        self.snapshot = {"unknown": b.frozen, "items": [
            dict(name=k, value=b.values[k], revision=b.revisions[k],
                 kind=type(spec.initial).__name__, minimum=spec.minimum, maximum=spec.maximum)
            for k, spec in b.specs.items()
        ]}

    def handle(self, path, msg):
        if msg.get("session") != self.broker.session:
            return {"status": "wrong_session"}
        if not self._gate.acquire(False):
            return {"status": "busy"}
        try:
            if self.broker.frozen:
                return {"status": "unknown"}
            now = time.monotonic()
            if now >= self._until:
                self._holder = None
            if path == b"/api/claim" and msg.keys() == {"session", "key"}:
                if not _matches(msg["key"], self._key):
                    if now < self._next_claim:
                        return {"status": "slow_down"}
                    self._next_claim = now + .5
                    return {"status": "denied"}
                if self._holder:
                    return {"status": "occupied"}
                self._holder = secrets.token_hex(32)
                self._until = now + 60
                return {"status": "claimed", "token": self._holder}
            if not self._holder or not _matches(msg.get("token"), self._holder):
                return {"status": "denied"}
            if path == b"/api/release" and msg.keys() == {"session", "token"}:
                self._holder = None
                return {"status": "released"}
            if path == b"/api/change" and msg.keys() == {"session", "name", "value", "revision", "token"}:
                try:
                    status = self.broker.change(msg["name"], msg["value"], msg["revision"])
                finally:
                    self.publish()
                if status == "applied":
                    self._until = time.monotonic() + 60
                return {"status": status}
            return {"status": "invalid"}
        finally:
            self._gate.release()
