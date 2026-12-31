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
        self._ticket = None
        self._deadline = self._next_claim = self._grant = 0
        self._changing = False
        self._gate = threading.Lock()
        self.publish()
        controls.send(sock, dict(session=session, ready=True))

    def publish(self):
        b = self.broker
        # Replace a whole immutable snapshot. HTTP readers never wait for a callback.
        self.snapshot = {"unknown": b.frozen, "grant": self._grant, "items": [
            dict(name=k, value=b.values[k], revision=b.revisions[k],
                 kind=type(spec.initial).__name__, minimum=spec.minimum, maximum=spec.maximum)
            for k, spec in b.specs.items()
        ]}

    def invitation(self, cancel=None):
        """Only the local peer-checked socket may issue or cancel invitations."""
        with self._gate:
            if cancel is not None:
                if self._ticket and _matches(cancel, self._ticket):
                    self._ticket = None
                return {}
            if self.broker.frozen:
                return {}
            # One pending ticket. The current viewer keeps control until redemption.
            self._ticket = secrets.token_hex(32)
            self._deadline = time.monotonic() + 30
            return {"session": self.broker.session, "ticket": self._ticket}

    def _authorize(self, holder):
        # Never re-read partially updated broker values during another page's callback.
        self._holder = holder
        self._grant += 1
        self.snapshot = {**self.snapshot, "grant": self._grant}

    def _claim(self):
        self._ticket = None
        self._authorize(secrets.token_hex(32))
        return {"status": "claimed", "token": self._holder, "grant": self._grant}

    def handle(self, path, msg):
        if msg.get("session") != self.broker.session:
            return {"status": "wrong_session"}
        with self._gate:
            if self.broker.frozen:
                return {"status": "unknown"}
            now = time.monotonic()
            if path == b"/api/claim" and msg.keys() == {"session", "key"}:
                if not _matches(msg["key"], self._key):
                    if now < self._next_claim:
                        return {"status": "slow_down"}
                    self._next_claim = now + .5
                    return {"status": "denied"}
                return self._claim()
            if path == b"/api/redeem" and msg.keys() == {"session", "ticket"}:
                if not self._ticket or now >= self._deadline or not _matches(msg["ticket"], self._ticket):
                    return {"status": "denied"}
                return self._claim()
            if not self._holder or not _matches(msg.get("token"), self._holder):
                return {"status": "denied"}
            if path == b"/api/verify" and msg.keys() == {"session", "token"}:
                return {"status": "verified", "grant": self._grant}
            if path == b"/api/release" and msg.keys() == {"session", "token"}:
                self._authorize(None)
                return {"status": "released"}
            if path != b"/api/change" or msg.keys() != {"session", "name", "value", "revision", "token"}:
                return {"status": "invalid"}
            if self._changing:
                return {"status": "busy"}
            self._changing = True

        # A takeover cannot undo an edit that was already accepted. Keep admission
        # serialized but let the next page redeem its ticket during the callback.
        try:
            return {"status": self.broker.change(msg["name"], msg["value"], msg["revision"])}
        finally:
            with self._gate:
                self._changing = False
                self.publish()
