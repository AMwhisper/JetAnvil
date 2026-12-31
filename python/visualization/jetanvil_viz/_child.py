"""Session loopback service. Spawned by the publisher using an isolated interpreter."""
from __future__ import annotations

from collections import deque
import errno
import json
from pathlib import Path
import re
import select
import signal
import socket
import socketserver
import sys
import threading
import time

if __name__ == "__main__":
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import _access
    import _tickets
    import _wire as wire
else:
    from . import _access, _tickets, _wire as wire


class Samples:
    """Keep a minute of receiver time, independent of the publisher's clock."""

    def __init__(self, clock=time.monotonic_ns):
        self._latest = {}
        self._history = {}
        self._clock = clock
        self._lock = threading.Lock()

    def publish(self, h):
        stream = h["stream"]
        with self._lock:
            now = self._clock() // 1_000_000
            self._latest[stream] = h, now
            if stream not in self._history:
                self._history[stream] = deque(maxlen=300)
            points = self._history[stream]
            missing = h["value"] is None
            if points and points[-1][0] // 200 == now // 200:
                missing |= points.pop()[2]
            points.append((now, h["value"], missing))

    def snapshot(self, streams=()):
        with self._lock:
            now = self._clock() // 1_000_000
            samples = [dict(h, age_ms=now - at) for h, at in self._latest.values()]
            for stream in streams:
                points = self._history[stream]
                while points and now - points[0][0] >= 60_000:
                    points.popleft()
            histories = {
                key: [(now - at, value, gap) for at, value, gap in self._history[key]]
                for key in streams
            }
            return samples, histories


class Frames:
    """Publish one immutable JPEG to all subscribers, with no per-client queues."""

    def __init__(self):
        self.condition = threading.Condition()
        # A blocked send still uses a slot but no longer demands more encodes.
        self.slots = threading.BoundedSemaphore(3)
        self.count = 0
        self.until = 0
        self.latest = None
        self.ended = False

    def wanted(self):
        """A page that said it comes right back keeps the encoder going for a moment."""
        with self.condition:
            if self.count or time.monotonic() < self.until:
                return True
            self.latest = None
            return False

    def finish(self):
        with self.condition:
            self.ended = True
            self.latest = None
            self.condition.notify_all()

    def read(self, lane):
        sock = lane.sockets[wire.PREVIEW]
        try:
            poller = select.poll()
            poller.register(sock, select.POLLIN)
            while not self.ended:
                if not poller.poll(200):
                    continue
                h, data = lane.receive(wire.PREVIEW)
                with self.condition:
                    if (self.count or time.monotonic() < self.until) and not self.ended:
                        self.latest = h["seq"], data
                        self.condition.notify_all()
        except (OSError, EOFError, wire.ProtocolError, ValueError):
            pass
        finally:
            lane.abort()
            self.finish()

    def take(self, after, soon=False):
        """Wait for one newer frame. Only an immutable reference leaves the lock."""
        with self.condition:
            self.count += 1
            try:
                ready = self.condition.wait_for(
                    lambda: self.ended or (self.latest is not None and self.latest[0] > after), 1)
                if self.ended:
                    return None
                if ready and soon:
                    self.until = time.monotonic() + .25
                return self.latest if ready else ()
            finally:
                self.count -= 1
                if not self.count and time.monotonic() >= self.until:
                    self.latest = None

    def stream(self, client):
        with self.condition:
            if self.ended:
                return False
            self.count += 1
        try:
            client.sendall(
                b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=ja-frame\r\n"
                b"Cache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n"
                b"Cross-Origin-Resource-Policy: same-origin\r\n\r\n")
            last = -1
            while not select.select([client], [], [], 0)[0]:
                with self.condition:
                    if self.ended:
                        break
                    if not self.latest or self.latest[0] == last:
                        self.condition.wait(.2)
                        continue
                    last, jpeg = self.latest
                head = f"--ja-frame\r\nContent-Type: image/jpeg\r\nContent-Length: {len(jpeg)}\r\n\r\n"
                client.sendall(head.encode("ascii"))
                client.sendall(jpeg)
                client.sendall(b"\r\n")
                del jpeg
            return True
        finally:
            with self.condition:
                self.count -= 1
                if not self.count and time.monotonic() >= self.until:
                    self.latest = None


class LocalHTTP(socketserver.ThreadingMixIn, socketserver.TCPServer):
    # TCPServer avoids a hostname lookup on bind. No wildcard or IPv6 bindings.
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 8

    def __init__(self, port, session, samples, frames=None):
        self.panel = None
        self.title = ""
        self.frames = frames
        self.slots = threading.BoundedSemaphore(16)
        self.session = session
        self.samples = samples
        self.assets = {}
        for name, kind in (("index.html", "text/html"), ("view.js", "text/javascript"),
                           ("view.css", "text/css"), ("parameters.js", "text/javascript")):
            key = "/" if name == "index.html" else "/" + name
            self.assets[key] = kind, Path(__file__).with_name(name).read_bytes()
        super().__init__(("127.0.0.1", port), Request)

    def process_request(self, request, addr):
        if not self.slots.acquire(False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, addr)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, addr):
        try:
            super().process_request_thread(request, addr)
        finally:
            self.slots.release()


class Request(socketserver.BaseRequestHandler):
    """Accept one bounded request at a time. Never map URL paths to files."""

    def handle(self):
        # Through SSH every new connection costs a process and a channel, so a page keeps its own.
        while True:
            self.head = self.keep = False
            self.once()
            if not self.keep:
                return
            try:
                # A page asks at least once a second. An unused connection makes room for others.
                if not select.select([self.request], [], [], 1.5)[0]:
                    return
            except (OSError, ValueError):
                return

    def once(self):
        try:
            deadline = time.monotonic() + 2
            data = bytearray()
            while b"\r\n\r\n" not in data:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or len(data) >= 8192:
                    return
                self.request.settimeout(remaining)
                part = self.request.recv(8192 - len(data))
                if not part:
                    return
                data.extend(part)
            self.request.settimeout(1)
            header, body = bytes(data).split(b"\r\n\r\n", 1)
            lines = header.split(b"\r\n")
            tokens = lines[0].split(b" ")
            if len(tokens) != 3 or tokens[2] not in (b"HTTP/1.0", b"HTTP/1.1"):
                return self.reply("400 Bad Request")
            method, path, _ = tokens
            self.head = method == b"HEAD"
            reuse = method == b"GET" and tokens[2] == b"HTTP/1.1"
            write = method == b"POST" and self.server.panel is not None
            if not write and method not in (b"GET", b"HEAD"):
                return self.reply("405 Method Not Allowed")
            headers = {}
            hosts = []
            cross_site = False
            for line in lines[1:]:
                name, sep, value = line.partition(b":")
                if not sep or not re.fullmatch(rb"[a-zA-Z0-9_-]+", name):
                    return self.reply("400 Bad Request")
                if (re.search(rb"[\x00-\x08\x0a-\x1f\x7f]", value) or
                        (name.lower() in headers and (write or name.lower() in (b"connection", b"content-length")))):
                    return self.reply("400 Bad Request")
                headers[name.lower()] = value.strip()
                if name.lower() == b"sec-fetch-site" and value.strip() not in (b"same-origin", b"none"):
                    cross_site = True
                if name.lower() == b"host":
                    hosts.append(value.strip().lower())
            if len(hosts) != 1 or not re.fullmatch(
                    rb"(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?", hosts[0]):
                return self.reply("403 Forbidden")
            # Never parse a read body or pipelined bytes as another request.
            if not write and (body or b"transfer-encoding" in headers or b"expect" in headers
                              or headers.get(b"content-length", b"0") != b"0"):
                return self.reply("400 Bad Request")
            # Only successful frame and snapshot reads can reuse a connection.
            self.keep = (reuse and headers.get(b"connection", b"keep-alive").lower() == b"keep-alive"
                         and (path.startswith(b"/frame.jpg?") or path.partition(b"?")[0] == b"/api/snapshot"))
            if write:
                if (cross_site or tokens[2] != b"HTTP/1.1" or
                        path not in (b"/api/claim", b"/api/change", b"/api/release",
                                     b"/api/redeem", b"/api/verify")):
                    return self.reply("403 Forbidden")
                try:
                    msg = _access.read_post(self.request, hosts[0], headers, body, deadline)
                except (ValueError, RecursionError, OverflowError):
                    return self.reply("403 Forbidden")
                result = self.server.panel.handle(path, msg)
                return self.reply("200 OK", "application/json", json.dumps(result).encode())
            frames = self.server.frames
            if frames and (path.startswith(b"/frame.jpg?") or path in (
                    b"/stream.mjpg", f"/stream.mjpg?session={self.server.session}".encode())):
                if cross_site:
                    return self.reply("403 Forbidden")
                if self.head:
                    return self.reply("405 Method Not Allowed")
                return self.preview(frames, path)
            if path == b"/api/snapshot" or path.startswith(b"/api/snapshot?"):
                if cross_site:
                    return self.reply("403 Forbidden")
                streams = []
                if b"?" in path:
                    query = re.fullmatch(rb"session=([a-f0-9]{32})&history=([a-z0-9_,-]{1,259})",
                                         path.partition(b"?")[2])
                    if not query:
                        return self.reply("400 Bad Request")
                    if query[1].decode() != self.server.session:
                        return self.reply("409 Conflict")
                    streams = query[2].decode().split(",")
                    if len(streams) > 4 or len(set(streams)) != len(streams) or not all(
                            re.fullmatch("[a-z][a-z0-9_-]{0,63}", key) for key in streams):
                        return self.reply("400 Bad Request")
                try:
                    samples, histories = self.server.samples.snapshot(streams)
                except KeyError:
                    return self.reply("404 Not Found")
                payload = dict(session=self.server.session, samples=samples, history=histories,
                               title=self.server.title, port=self.server.server_address[1])
                if self.server.panel:
                    payload["parameters"] = self.server.panel.snapshot
                if frames:
                    payload["preview"] = "ended" if frames.ended else "ready"
                body = json.dumps(payload, allow_nan=False, ensure_ascii=False).encode()
                if len(body) > 131072:
                    return self.reply("503 Service Unavailable")
                return self.reply("200 OK", "application/json", body)
            asset = self.server.assets.get(path.decode("ascii"))
            if not asset:
                return self.reply("404 Not Found")
            self.reply("200 OK", *asset)
        except (OSError, UnicodeError):
            self.keep = False

    def preview(self, frames, path):
        after = None
        if path.startswith(b"/frame.jpg?"):
            match = re.fullmatch(rb"/frame\.jpg\?session=([a-f0-9]{32})&after=(-1|0|[1-9][0-9]{0,15})(&soon=1)?", path)
            if not match or int(match[2]) > wire.MAX_INT:
                return self.reply("404 Not Found")
            if match[1] != self.server.session.encode("ascii"):
                return self.reply("409 Conflict")
            after = int(match[2])
        if not frames.slots.acquire(False):
            return self.reply("503 Service Unavailable")
        try:
            if after is None:
                if not frames.stream(self.request):
                    return self.reply("503 Service Unavailable")
                return
            result = frames.take(after, match[3] is not None)
            if result is None:
                return self.reply("410 Gone")
            if not result:
                return self.request.sendall(
                    b"HTTP/1.1 204 No Content\r\nConnection: " + (b"keep-alive" if self.keep else b"close") +
                    b"\r\nCache-Control: no-store\r\n\r\n")
            seq, jpeg = result
            # A single large JPEG can take several seconds over a remote channel.
            self.request.settimeout(12)
            self.request.sendall((
                "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\n"
                f"Content-Length: {len(jpeg)}\r\nX-Seq: {seq}\r\n"
                f"Connection: {'keep-alive' if self.keep else 'close'}\r\n"
                "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
                "Cross-Origin-Resource-Policy: same-origin\r\n\r\n").encode("ascii"))
            self.request.sendall(jpeg)
        finally:
            frames.slots.release()

    def reply(self, status, kind="text/plain", body=b""):
        self.keep = self.keep and status.startswith("2")
        if status.startswith("4"):
            # Discard only already-buffered input. Never trust a rejected request's length.
            try:
                self.request.setblocking(False)
                self.request.recv(2048)
            except OSError:
                pass
            finally:
                self.request.settimeout(1)
        framing = "; frame-ancestors 'none'" if self.server.panel else ""
        head = (
            f"HTTP/1.1 {status}\r\nContent-Type: {kind}; charset=utf-8\r\n"
            f"Content-Length: {len(body)}\r\nConnection: {'keep-alive' if self.keep else 'close'}\r\n"
            "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
            f"Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'{framing}\r\n"
            "Referrer-Policy: no-referrer\r\n\r\n"
        )
        self.request.sendall(head.encode("ascii"))
        if not getattr(self, "head", False):
            self.request.sendall(body)


def collect(link, parent, samples, frames=None):
    """Prefer control when both descriptors are readable, including at exit."""
    poller = select.poll()
    requested = False
    poller.register(link.sockets[wire.CONTROL], select.POLLIN)
    if not frames:
        poller.register(link.sockets[wire.PREVIEW], select.POLLIN)
    while link.active:
        if not wire.parent_alive(parent):
            return False
        if frames and not frames.ended and requested != frames.wanted():
            requested = not requested
            try:
                link.send_demand(requested)
            except OSError:
                frames.finish()
                link.sockets[wire.PREVIEW].close()
        draining = link.drain_deadline is not None
        if draining:
            channel = wire.CONTROL
        else:
            readable = dict(poller.poll(50 if frames else 100))
            if not readable:
                continue
            channel = wire.CONTROL if link.sockets[wire.CONTROL].fileno() in readable else wire.PREVIEW
        try:
            h, _ = link.receive(channel)
        except wire.PreviewEnded:
            continue
        if h["type"] == "close":
            return h["reason"] == "done"
        samples.publish(h)
    return False


def main(parent, port, control, preview, enabled=0, access=-1, title=""):
    link = wire.Link(socket.socket(fileno=control), socket.socket(fileno=preview),
                     previews=("video",) if enabled else ())
    extra = socket.socket(fileno=access) if access >= 0 else None
    try:
        if extra:
            extra.set_inheritable(False)
        for sock in link.sockets.values():
            sock.set_inheritable(False)
            sock.settimeout(1)
        samples = Samples()
        frames = Frames() if enabled else None
        # The previous dashboard can still be winding down on an immediate restart.
        deadline = time.monotonic() + 1
        while True:
            try:
                server = LocalHTTP(port, None, samples, frames)
                break
            except OSError as exc:
                # Report the result of the actual bind, without a racy preflight probe.
                if exc.errno != errno.EADDRINUSE:
                    return 1
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not wire.parent_alive(parent):
                    return errno.EADDRINUSE
                time.sleep(min(.05, remaining))
        with server as http:
            http.title = title
            if not wire.parent_alive(parent):
                return 1
            link.handshake()
            http.session = link.session
            if extra:
                http.panel = _access.Panel(extra, link.session)
            if frames:
                lane = link.preview_lane()
                try:
                    threading.Thread(target=frames.read, args=(lane,), daemon=True).start()
                except RuntimeError:
                    lane.abort()
                    frames.finish()
            thread = threading.Thread(target=http.serve_forever, args=(.05,), daemon=True)
            thread.start()
            try:
                with _tickets.listen(port, http.panel):
                    return 0 if collect(link, parent, samples, frames) else 1
            finally:
                if http.panel:
                    http.panel.close()
                if frames:
                    frames.finish()
                http.shutdown()
                thread.join(.2)
    except (OSError, EOFError, ValueError, TypeError, RecursionError):
        return 1
    finally:
        if extra:
            extra.close()
        link.abort()


if __name__ == "__main__":
    sys.exit(main(*map(int, sys.argv[1:7]), title=json.loads(sys.argv[7]) if len(sys.argv) > 7 else ""))
