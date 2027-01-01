"""Exercise the same read-only HTTP boundary from outside either SDK."""
from contextlib import contextmanager
import hashlib
import http.client
import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "python/visualization/jetanvil_viz"
sys.path.insert(0, str(ASSETS.parent))
import jetanvil_viz as viz
sys.path.pop(0)

SNAP = "/api/snapshot"
TITLE = "通信 · comm_node"
LIMIT = 2**53 - 1


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def native(tmp_path_factory):
    # Copy just the public folder. No Python sources or checkout-relative paths at build/run time.
    dest = tmp_path_factory.mktemp("native")
    shutil.copytree(ROOT / "cpp/visualization", dest / "sdk")
    shutil.copytree(Path(__file__).with_name("viz_cpp"), dest / "tests")
    subprocess.run(["cmake", "-S", dest / "tests", "-B", dest / "build"], check=True)
    subprocess.run(["cmake", "--build", dest / "build", "-j2"], check=True)
    return dest / "build" / "publisher"


@contextmanager
def publisher(kind, port, request):
    if kind == "python":
        with viz.start(port=port, title=TITLE) as session:
            assert session.active
            yield session.value
        return
    exe = request.getfixturevalue("native")
    with subprocess.Popen([exe, str(port)], cwd=exe.parent, env={"PATH": "/nonexistent"},
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8") as proc:
        def send(name, value, *, label=None, unit=None):
            line = "\t".join([name, str(value), label or "", unit or ""])
            proc.stdin.write(line + "\n")
            proc.stdin.flush()
            answer = proc.stdout.readline().strip()
            assert answer in ("yes", "no")
            return answer == "yes"

        try:
            assert proc.stdout.readline().strip() == "started"
            yield send
        finally:
            proc.stdin.close()
            try:
                assert proc.wait(timeout=3) == 0
            except subprocess.TimeoutExpired:
                proc.kill()
                raise


def read(port, path=SNAP, status=200, *, method="GET", headers=None):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        client.request(method, path, headers=headers or {})
        res = client.getresponse()
        assert res.status == status, path
        assert res.getheader("Cache-Control") == "no-store"
        assert res.getheader("X-Content-Type-Options") == "nosniff"
        assert res.getheader("Referrer-Policy") == "no-referrer"
        assert res.getheader("Content-Security-Policy") == "default-src 'self'; object-src 'none'; base-uri 'none'"
        body = res.read()
        if method != "HEAD":
            assert len(body) == int(res.getheader("Content-Length"))
        if status != 200:
            assert res.getheader("Connection") == "close"
        return body, res
    finally:
        client.close()


def snapshot(port, path=SNAP, *, seq=None):
    until = time.monotonic() + 3
    while True:
        body, res = read(port, path)
        assert res.getheader("Content-Type") == "application/json; charset=utf-8"
        data = json.loads(body)
        if seq is None or (data["samples"] and data["samples"][-1]["seq"] == seq):
            return data
        assert time.monotonic() < until, data
        time.sleep(.01)


def check_http(port):
    for name, mime in (("index.html", "text/html"), ("view.css", "text/css"),
                       ("view.js", "text/javascript"), ("parameters.js", "text/javascript")):
        url = "/" if name == "index.html" else "/" + name
        body, res = read(port, url)
        assert res.getheader("Content-Type") == mime + "; charset=utf-8"
        assert body == (ASSETS / name).read_bytes()
        head, res = read(port, url, method="HEAD", headers={"Host": "LOCALHOST:15001"})
        assert not head and int(res.getheader("Content-Length")) == len(body)
    read(port, "/../index.html", 404)
    read(port, "/frame.jpg?session=x", 404)
    read(port, "/api/change", 405, method="POST")
    read(port, status=403, headers={"Host": "127.0.0.1.example"})
    read(port, status=403, headers={"Sec-Fetch-Site": "cross-site"})
    for key, val in (("Expect", "100-continue"), ("Content-Length", "1"), ("Transfer-Encoding", "chunked")):
        read(port, status=400, headers={key: val})
    with socket.create_connection(("127.0.0.1", port), 2) as sock:
        sock.sendall(b"POST /api/change HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}")
        assert sock.makefile("rb").readline().split()[1] == b"405"
    for lines, status in [(b"Host: localhost", 403), (b"Bad name: x", 400),
                          (b"Content-Length: 0\r\nContent-Length: 0", 400)]:
        with socket.create_connection(("127.0.0.1", port), 2) as sock:
            sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\n" + lines + b"\r\n\r\n")
            assert sock.makefile("rb").readline().split()[1] == str(status).encode()
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        client.connect()
        connection = client.sock
        for _ in range(3):
            client.request("GET", SNAP, headers={"Host": "127.0.0.1:15000"})
            res = client.getresponse()
            assert res.read() and client.sock is connection
            assert res.getheader("Connection") == "keep-alive"
    finally:
        client.close()


@pytest.mark.parametrize("kind", ["python", "cpp"])
def test_http_contract(kind, request):
    port = free_port()
    with publisher(kind, port, request) as value:
        check_http(port)
        empty = snapshot(port)
        session = empty["session"]
        assert re.fullmatch("[0-9a-f]{32}", session)
        assert empty == dict(port=port, session=session, samples=[], history={}, title=TITLE)
        prefix = f"{SNAP}?session={session}&history="
        for query in ("", "a,a", "a,b,c,d,e", "a,", "ABC", "2", "x"*65):
            read(port, prefix + query, 400)
        read(port, prefix + "missing", 404)
        for name in (" ", "a\x01", "中"*43, "bad\u202e"):
            assert not value(name, 0)
        for text in ("   ", "a\u202e", "a\u200b", "\x85"):
            assert not value("x", 1, label=text)
            assert not value("x", 1, unit=text)
        assert not value("x", LIMIT + 1)
        assert not value("x", -LIMIT - 1)
        assert not value("x", 1, unit="℃"*11)
        name = "电机 温度"
        key = "s-" + hashlib.sha256(name.encode()).hexdigest()[:24]
        assert value(name, -LIMIT, unit="℃")
        assert not value(name, 1, unit="°F")
        assert not value(key, 2)
        first = snapshot(port, seq=0)["samples"][0]
        assert first.pop("age_ms") >= 0 and first.pop("t_us") >= 0
        assert first == dict(v=1, session=session, stream=key, type="sample", label=name, unit="℃",
                             value=-LIMIT, payload_length=0, seq=0)
        for seq, n in enumerate([None, float("inf"), float("nan"), 5e-324, 1e16, LIMIT], 1):
            assert value(name, n)
            row = snapshot(port, seq=seq)["samples"][0]
            assert row["value"] == (None if seq <= 3 else n)
            assert row["unit"] == "℃"
        # A gap survives even when later points replace the value in the same time bucket.
        points = snapshot(port, prefix + key)["history"][key]
        assert points[-1][1] == LIMIT and any(p[2] for p in points)
        time.sleep(.22)
        assert value(name, 2)
        points = snapshot(port, prefix + key, seq=7)["history"][key]
        assert len(points) >= 2 and points[-1][1:] == [2, False]
        assert all(a[0] > b[0] for a, b in zip(points, points[1:]))
        for i in range(63):
            assert value(f"s{i}", i, label=f"Counter {i}")
        assert not value("extra", 0)
        until = time.monotonic() + 3
        while len(snapshot(port)["samples"]) != 64:
            assert time.monotonic() < until
            time.sleep(.01)
        data = snapshot(port, prefix + "s3,s2,s1,s0")
        assert set(data["history"]) == {"s0", "s1", "s2", "s3"}
        assert [x["stream"] for x in data["samples"]] == [key] + [f"s{i}" for i in range(63)]
    with publisher(kind, port, request):
        assert snapshot(port)["session"] != session
        read(port, prefix + key, 409)


def test_native_lifetime(native, request):
    port = free_port()
    task = subprocess.run([native.with_name("lifetime"), str(port)], check=True, timeout=20,
                          stderr=subprocess.PIPE, text=True)
    assert f"port {port}." in task.stderr and "already in use" in task.stderr
    assert task.stderr.count("ignored changed.") == 1
    with publisher("cpp", port, request) as value:
        with socket.create_connection(("127.0.0.1", port), 3) as slow:
            slow.sendall(b"GET / HTTP/1.1\r\n")
            for i in range(50):
                assert value("fps", i)
            assert snapshot(port, seq=49)["samples"][0]["value"] == 49
            assert not slow.recv(1)
        names = ["名" + "a" * (n - 3) for n in (55, 56, 63, 64, 65, 119, 120, 128)]
        for name in names:
            assert value(name, 1)
        assert [row["stream"] for row in snapshot(port)["samples"][1:]] == [
            "s-" + hashlib.sha256(name.encode()).hexdigest()[:24] for name in names
        ]


def test_native_requires_linkable_jsoncpp(tmp_path):
    sdk = ROOT / "cpp/visualization"
    for kind in ("missing", "no_library"):
        dest = tmp_path / kind
        args = ["-DCMAKE_DISABLE_FIND_PACKAGE_jsoncpp=ON"]
        if kind == "no_library":
            stub = tmp_path / "stub"
            stub.mkdir()
            (stub / "jsoncppConfig.cmake").write_text("add_library(JsonCpp::JsonCpp INTERFACE IMPORTED)\n")
            args = [f"-Djsoncpp_DIR={stub}"]
        result = subprocess.run(["cmake", "-S", sdk, "-B", dest, *args],
                                text=True, capture_output=True, timeout=40)
        assert result.returncode != 0 and "libjsoncpp-dev" in result.stderr.lower()


@pytest.fixture
def camera(native, request):
    from types import SimpleNamespace

    port = free_port()
    args = [native.with_name("preview"), str(port)]
    if getattr(request, "param", False):
        args.append("diagnostics")
    with subprocess.Popen(args, env={"PATH": "/nonexistent"}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as proc:
        def send(command):
            proc.stdin.write(command + "\n")
            proc.stdin.flush()
            result = proc.stdout.readline().strip()
            assert result, proc.poll()
            return result

        try:
            assert proc.stdout.readline().strip() == "started"
            data = snapshot(port)
            assert data["preview"] == "ready" and len(data["samples"]) == 63
            assert data["samples"][0]["stream"] == "s-" + hashlib.sha256(b"video").hexdigest()[:24]
            yield SimpleNamespace(port=port, session_id=data["session"], send=send)
        finally:
            proc.stdin.close()
            try:
                assert proc.wait(timeout=3) == 0
                errors = proc.stderr.read()
                if len(args) == 3:
                    assert errors.count("ignored an image") == 1 and "stride" in errors
                else:
                    assert not errors
            except subprocess.TimeoutExpired:
                proc.kill()
                raise


@pytest.mark.parametrize("kind", ["python", "cpp"])
def test_preview_protocol(kind, request):
    from contextlib import nullcontext
    from test_visualization_pull import pending, receive, url
    from test_visualization_session import wait

    np = pytest.importorskip("numpy")
    cv = pytest.importorskip("cv2")
    with (viz.start(port=free_port(), preview=True) if kind == "python"
          else nullcontext(request.getfixturevalue("camera"))) as s:
        def send():
            if kind == "cpp":
                return s.send("bgr") == "yes"
            return s.image(np.full((13, 17, 3), (8, 50, 241), np.uint8))

        assert not send()
        for bad in ("-2", "-0", "00", "+1", "", LIMIT + 1, "0&soon=0", "0&soon=1&soon=1"):
            read(s.port, url(s, bad), 404)
        read(s.port, url(s).replace(s.session_id, "f" * 32), 409)
        read(s.port, url(s), 403, headers={"Sec-Fetch-Site": "cross-site"})
        read(s.port, url(s), 405, method="HEAD")
        read(s.port, "/frame.jpg", 404, method="HEAD")
        with pending(s) as a, pending(s) as b, pending(s) as c:
            with pending(s) as denied:
                receive(denied, 503)
            assert snapshot(s.port)["preview"] == "ready"
            wait(send)
            first = receive(a)
            assert receive(b) == receive(c) == first
            frame = cv.imdecode(np.frombuffer(first[1], np.uint8), cv.IMREAD_COLOR)
            assert frame.shape == (13, 17, 3) and abs(frame.astype(int) - (8, 50, 241)).max() <= 4
            # No "soon" request was made. A fresh subscriber must not see the last frame.
            old = a.sock
            a.request("GET", url(s))
            receive(a, 204)
            assert a.sock is old


@pytest.mark.parametrize("camera", [False, True], indirect=True)
def test_native_images_and_late_reader(camera):
    from test_visualization_pull import pending, receive
    from test_visualization_session import wait

    np = pytest.importorskip("numpy")
    cv = pytest.importorskip("cv2")
    s = camera
    with pending(s) as client:
        wait(lambda: s.send("short") == "no" and "stride" in s.send("status"))
        for bad in ("huge", "zero", "invalid", "wide", "area", "null"):
            assert s.send(bad) == "no"
        assert s.send("rgb") == "yes"
        first, _ = receive(client)
        assert first == 0 and s.send("status") == "0"
    for seq, fmt in enumerate(["gray", "bgr", "bgra", "rgb", "rgba"], 1):
        with pending(s, seq - 1) as client:
            wait(lambda: s.send(fmt) == "yes")
            number, data = receive(client)
            frame = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR)
            expected = 123 if fmt == "gray" else (8, 50, 241)
            assert frame.shape == (13, 17, 3) and number == seq
            assert abs(frame.astype(int) - expected).max() <= 4
    with pending(s, LIMIT) as client:
        wait(lambda: s.send("rgb") == "yes")
        assert s.send("gray") == "no"
    time.sleep(.15)
    assert s.send("gray") == "no"
    with pending(s) as client:
        receive(client, 204)


def test_native_soon_and_expiry(camera):
    from test_visualization_pull import pending, receive
    from test_visualization_session import wait

    s = camera
    with pending(s, "-1&soon=1") as client:
        wait(lambda: s.send("bgr") == "yes")
        assert receive(client)[0] == 0
    wait(lambda: s.send("gray") == "yes", timeout=.5)
    with pending(s, "0&soon=1") as client:
        assert receive(client)[0] == 1
    time.sleep(.3)
    assert s.send("gray") == "no"
    with pending(s) as client:
        receive(client, 204)


def test_native_oversize_and_slow_reader(camera):
    from test_visualization_pull import pending, receive
    from test_visualization_session import wait

    s = camera
    assert s.send("noise") == "prepared"
    with pending(s) as client:
        wait(lambda: s.send("send") == "yes", timeout=.5)
        wait(lambda: "4 MiB" in s.send("status"))
        assert s.send("status").startswith("1 ")
        receive(client, 204)
    assert s.send("large") == "prepared"
    with pending(s) as client:
        wait(lambda: s.send("send") == "yes", timeout=.5)
        wait(lambda: s.send("status") == "1")
        # Leave the JPEG unread past the normal snapshot timeout.
        time.sleep(1.1)
        assert s.send("tick") == "1"
        assert snapshot(s.port)["samples"][0]["value"] == 1
        seq, body = receive(client)
        assert seq == 1 and 2 * 1024**2 < len(body) <= 4 * 1024**2
        assert body.startswith(b"\xff\xd8") and body.endswith(b"\xff\xd9")
