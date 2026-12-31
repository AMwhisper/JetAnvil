"""Exercise single-frame HTTP requests, legacy MJPEG and the demand-driven encoder together."""
from contextlib import contextmanager
import http.client
import json
import socket
import threading
import time
from types import SimpleNamespace

import pytest

from test_visualization_session import _child, _wire, get, latest, part, port, viz, wait, watch


def url(session, after=-1):
    return f"/frame.jpg?session={session.session_id}&after={after}"


@contextmanager
def pending(session, after=-1, headers=None):
    """Leave the response unread so other clients can subscribe before a frame arrives."""
    client = http.client.HTTPConnection("127.0.0.1", session.port, timeout=3)
    try:
        client.request("GET", url(session, after), headers=headers or {})
        yield client
    finally:
        client.close()


def receive(client, status=200):
    with client.getresponse() as response:
        assert response.status == status
        assert response.getheader("Cache-Control") == "no-store"
        if status != 200:
            assert response.getheader("X-Seq") is None and not response.read()
            return
        assert response.getheader("Content-Type") == "image/jpeg"
        assert response.getheader("Cross-Origin-Resource-Policy") == "same-origin"
        assert response.getheader("X-Content-Type-Options") == "nosniff"
        body = response.read()
        assert response.getheader("Content-Length") == str(len(body))
        return int(response.getheader("X-Seq")), body


@pytest.fixture
def dashboard():
    # Keep the actual HTTP server, with deterministic frame delivery and observable subscriptions.
    frames = _child.Frames()
    with _child.LocalHTTP(0, "a" * 32, _child.Samples(), frames) as server:
        thread = threading.Thread(target=server.serve_forever, args=(.02,), daemon=True)
        thread.start()
        try:
            yield SimpleNamespace(server=server, frames=frames, session_id=server.session,
                                  port=server.server_address[1])
        finally:
            frames.finish()
            server.shutdown()
            thread.join(2)


def publish(session, seq):
    jpeg = b"\xff\xd8" + str(seq).encode() + b"\xff\xd9"
    with session.frames.condition:
        session.frames.latest = seq, jpeg
        session.frames.condition.notify_all()
    return seq, jpeg


def receive_after_publish(session, client, seq):
    expected = publish(session, seq)
    assert receive(client) == expected
    return expected[1]


def read_reply(sock, status=200, *, keep=False, method="GET"):
    # Parse one response directly so an automatic reconnect cannot mask a closed channel.
    with http.client.HTTPResponse(sock, method=method) as response:
        response.begin()
        assert response.status == status
        assert response.getheader("Connection") == ("keep-alive" if keep else "close")
        body = response.read()
    if not keep:
        assert sock.recv(1) == b""
    return body


@contextmanager
def persistent(session):
    with socket.create_connection(("127.0.0.1", session.port), timeout=3) as sock:
        sock.sendall(b"GET /api/snapshot HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        assert json.loads(read_reply(sock, keep=True))["session"] == session.session_id
        yield sock


def test_snapshot_frame_no_content_and_history_share_one_socket_until_idle(dashboard):
    s = dashboard
    s.server.slots = threading.BoundedSemaphore(1)
    s.server.samples.publish({"stream": "count", "value": 3})
    with persistent(s) as sock:
        def request(path):
            sock.sendall(f"GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())

        request(url(s) + "&soon=1")
        wait(lambda: s.frames.count == 1)
        started = time.monotonic()
        frame = publish(s, 3)
        assert read_reply(sock, keep=True) == frame[1]
        assert not s.frames.count and s.frames.wanted()
        wait(lambda: not s.frames.wanted(), timeout=1)
        assert .15 <= time.monotonic() - started < .8
        request(url(s, 3) + "&soon=1")
        assert not read_reply(sock, 204, keep=True)
        assert not s.frames.wanted()
        request(f"/api/snapshot?session={s.session_id}&history=count")
        assert json.loads(read_reply(sock, keep=True))["history"]["count"][0][1] == 3
        idle = time.monotonic()
        assert sock.recv(1) == b""
        assert 1 <= time.monotonic() - idle < 3
    wait(lambda: s.server.slots.acquire(False))
    s.server.slots.release()


def test_soon_allows_a_real_second_jpeg_before_the_next_get_then_stops():
    np = pytest.importorskip("numpy")
    pytest.importorskip("cv2")
    with viz.start(port=port(), preview=True) as s, persistent(s) as sock:
        frame = np.zeros((16, 24), np.uint8)
        sock.sendall(f"GET {url(s)}&soon=1 HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())
        wait(lambda: s.image(frame))
        first = read_reply(sock, keep=True)
        frame.fill(255)
        # No pending pull or MJPEG reader exists while the publisher accepts this frame.
        wait(lambda: s.image(frame), timeout=.5)
        sock.sendall(f"GET {url(s, 0)} HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())
        second = read_reply(sock, keep=True)
        assert first.startswith(b"\xff\xd8") and second.startswith(b"\xff\xd8") and first != second
        wait(lambda: not s._encoder.enabled)
        assert not s.image(frame)


@pytest.mark.parametrize("frame", [False, True])
def test_recheck_host_site_and_session_after_a_good_snapshot(dashboard, frame):
    s = dashboard
    path = url(s) if frame else f"/api/snapshot?session={s.session_id}&history=count"
    stale = path.replace(s.session_id, "b" * 32)
    for target, headers, status in (
            (path, "Host: untrusted.invalid", 403),
            (path, "Host: localhost\r\nSec-Fetch-Site: cross-site", 403),
            (stale, "Host: localhost", 409)):
        with persistent(s) as sock:
            sock.sendall(f"GET {target} HTTP/1.1\r\n{headers}\r\n\r\n".encode())
            read_reply(sock, status)
            assert not s.frames.wanted()


@pytest.mark.parametrize(("extra", "status"), [
    ("Connection: close", 200), ("Connection: keep-alive, ClOsE", 200), ("Connection: CLOSE, keep-alive", 200),
    ("Host: 127.0.0.1", 403), ("Connection: close\r\ncOnNeCtIoN: keep-alive", 400),
    ("Content-Length: 0\r\ncontent-length: 0", 400), ("Content-Length: 1", 400), ("Content-Length: +0", 400),
    ("Content-Length: not-a-number", 400), ("Transfer-Encoding: chunked", 400), ("Expect: 100-continue", 400),
    ("Bad header", 400), ("X-Test: x\x00", 400),
])
def test_ambiguous_get_or_explicit_close_cannot_be_reused(dashboard, extra, status):
    with persistent(dashboard) as sock:
        sock.sendall(f"GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\n{extra}\r\n\r\n".encode())
        read_reply(sock, status)


def test_partial_or_body_bearing_get_cannot_start_another_request(dashboard):
    with persistent(dashboard) as sock:
        sock.sendall(b"GET /api/snapshot HTTP/1.1\r\nHost: local")
        sock.shutdown(socket.SHUT_WR)
        assert sock.recv(1) == b""
    with persistent(dashboard) as sock:
        sock.sendall(b"GET /api/snapshot HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}")
        read_reply(sock, 400)


def test_only_polling_get_routes_keep_http_11_alive(dashboard):
    for request in ("HEAD /api/snapshot HTTP/1.1", "GET /api/snapshot HTTP/1.0", "GET /view.js HTTP/1.1"):
        with persistent(dashboard) as sock:
            sock.sendall(f"{request}\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n".encode())
            read_reply(sock, method=request.split()[0])
    for hint in ("0", "true", "1&soon=1"):
        with persistent(dashboard) as sock:
            sock.sendall(f"GET {url(dashboard)}&soon={hint} HTTP/1.1\r\nHost: localhost\r\n\r\n".encode())
            read_reply(sock, 404)


def test_post_always_closes_a_reused_snapshot_connection():
    with viz.start(port=port(), parameters={"grid": viz.Parameter(True)}) as s:
        body = json.dumps({"session": s.session_id, "key": s.write_key}).encode()
        for origin, status in (("untrusted.invalid", 403), ("127.0.0.1", 200)):
            with persistent(s) as sock:
                head = (f"POST /api/claim HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://{origin}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n")
                sock.sendall(head.encode() + body)
                reply = read_reply(sock, status)
                if status == 200:
                    assert json.loads(reply)["status"] == "claimed"


def test_frame_endpoint_requires_an_enabled_current_session_and_exact_query():
    with viz.start(port=port()) as old:
        assert get(old, url(old))[0] == 404
    with viz.start(port=old.port, preview=True) as session:
        assert get(session, url(old))[0] == 409
        assert get(session, url(session), "HEAD")[0] == 405
        assert get(session, url(session), host="untrusted.invalid")[0] == 403
        for site in ("same-site", "cross-site"):
            with pending(session, headers={"Sec-Fetch-Site": site}) as client:
                receive(client, 403)
        for path in ("/frame.jpg", "/frame.jpeg", "/frame.jpg?after=-1",
                     f"/frame.jpg?session={session.session_id}", url(session) + "&after=0",
                     url(session).replace(session.session_id, "g" * 32),
                     url(session) + "&session=" + session.session_id):
            assert get(session, path)[0] == 404
        for bad in ("", "-2", "-0", "+1", "00", "%31", "1.0", "1e3", _wire.MAX_INT + 1, "9" * 512):
            assert get(session, url(session, bad))[0] == 404
        assert not session._encoder.enabled and session.active


def test_pulls_and_mjpeg_share_three_slots_and_one_frame(dashboard):
    s = dashboard
    with watch(s) as stream, pending(s) as first, pending(s) as second:
        wait(lambda: s.frames.count == 3)
        with pending(s) as extra, watch(s, 503):
            receive(extra, 503)
        assert json.loads(get(s)[1])["preview"] == "ready"
        frame = publish(s, 0)
        assert receive(first) == receive(second) == frame
        assert part(stream) == frame[1]
        wait(lambda: s.frames.count == 1)
        with pending(s, 0) as again:
            wait(lambda: s.frames.count == 2)
            assert receive_after_publish(s, again, 2) == part(stream)
    wait(lambda: not s.frames.count)


def test_idle_pull_never_repeats_the_last_frame_or_returns_an_older_one(dashboard):
    s = dashboard
    with watch(s) as stream:
        assert publish(s, 4)[1] == part(stream)
        start = time.monotonic()
        with pending(s, 4) as client:
            receive(client, 204)
        assert .6 <= time.monotonic() - start < 3
        with pending(s, 10) as client:
            wait(lambda: s.frames.count == 2)
            assert publish(s, 9)[1] == part(stream)
            assert publish(s, 10)[1] == part(stream)
            assert receive_after_publish(s, client, 11) == part(stream)


@pytest.mark.parametrize("disconnect", [False, True])
def test_blocked_send_keeps_its_slot_but_not_encoder_demand_or_a_frame_queue(dashboard, monkeypatch, disconnect):
    s = dashboard
    blocked, release = threading.Event(), threading.Event()
    accept = s.server.get_request

    class SlowSocket:
        """Stall the first JPEG write without depending on the OS send buffer size."""
        def __init__(self, sock):
            self.sock = sock

        def __getattr__(self, key):
            return getattr(self.sock, key)

        def sendall(self, data):
            if b"\xff\xd8" in data and not blocked.is_set():
                blocked.set()
                release.wait(5)
                if disconnect:
                    self.sock.sendall(data[:1])
                    raise ConnectionResetError
            self.sock.sendall(data)

    def intercept():
        sock, address = accept()
        return SlowSocket(sock), address

    monkeypatch.setattr(s.server, "get_request", intercept)
    with pending(s) as slow:
        try:
            wait(lambda: s.frames.count == 1)
            first = publish(s, 0)
            assert blocked.wait(2) and s.frames.count == 0
            with watch(s) as stream:
                for n in range(1, 5):
                    with pending(s, n - 1) as fast:
                        wait(lambda: s.frames.count == 2)
                        with pending(s) as extra:
                            receive(extra, 503)
                        newest = receive_after_publish(s, fast, n)
                        assert newest == part(stream)
                    s.server.samples.publish({"stream": "count", "value": n})
                    assert latest(s)["count"]["value"] == n
                release.set()
                if disconnect:
                    with pytest.raises(http.client.IncompleteRead):
                        receive(slow)
                    # Even a failed body write gives the third viewer slot back.
                    with watch(s), watch(s):
                        assert s.frames.count == 3
                    wait(lambda: s.frames.count == 1)
                else:
                    assert receive(slow) == first
                # A slow page resuming from sequence zero skips all intermediate frames.
                with pending(s, 0) as resumed:
                    assert receive(resumed) == (4, newest)
        finally:
            release.set()


def test_disconnect_and_end_retire_pull_demand_without_stopping_samples():
    with viz.start(port=port(), preview=True) as session:
        with pending(session):
            wait(lambda: session._encoder.enabled)
        wait(lambda: not session._encoder.enabled)
        with pending(session) as reconnect:
            wait(lambda: session._encoder.enabled)
            session._encoder.lane.abort()
            receive(reconnect, 410)
        with pending(session) as ended:
            receive(ended, 410)
        assert session.value("alive", 7)
        wait(lambda: latest(session).get("alive", {}).get("value") == 7)
        assert json.loads(get(session)[1])["preview"] == "ended"
    assert not session.error


def test_real_jpeg_is_encoded_once_for_both_routes_and_pulls_can_restart_encoding(monkeypatch):
    from jetanvil_viz import _preview

    np = pytest.importorskip("numpy")
    cv2 = pytest.importorskip("cv2")
    encode = _preview._jpeg
    encoded = []

    def count(frame):
        encoded.append(encode(frame))
        return encoded[-1]

    monkeypatch.setattr(_preview, "_jpeg", count)
    with viz.start(port=port(), preview=True) as session:
        frame = np.full((12, 18, 3), 73, np.uint8)
        with watch(session) as stream, pending(session) as a, pending(session) as b:
            wait(lambda: session.image(frame))
            data = part(stream)
            assert receive(a) == receive(b) == (0, data)
            assert encoded == [data]
            decoded = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
            assert decoded.shape == frame.shape and abs(decoded.mean() - 73) < 2
        wait(lambda: not session._encoder.enabled)
        assert not session.image(frame)
        frame.fill(150)
        with pending(session, 0) as single:
            wait(lambda: session.image(frame))
            seq, updated = receive(single)
            assert seq == 1 and updated != data and encoded == [data, updated]
        wait(lambda: not session._encoder.enabled)
    assert not session.error
