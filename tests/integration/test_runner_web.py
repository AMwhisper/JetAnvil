"""Read-only Web diagnostics over the normal SSH Runner protocol."""
import re
import socket

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_process import START, launch, read, stop


def test_headless_and_web_checks_reject_non_loopback_inputs(tmp_path):
    with session(tmp_path) as call:
        for params in ([], None, {}, {"port": 0}, {"port": True}, {"port": 65536},
                       {"port": 443, "host": "example.com"}, {"port": 443, "pid": False},
                       {"port": 443, "readiness": "shell"}, {"port": 443, "protocol": "file"}):
            call("web.probe", params, -32602)
        for path in ("", "../", "/..", "/a/../b", "//example", "/\\", "/%ff", "/x\r\nHost: x", "/" * 1100):
            call("web.probe", {"path": path, "port": 80}, -32602)
        call("device.headless", {"command": "anything"}, -32602)
        result = call("device.headless", {})
        assert result["session"] == "unknown" and result["ssh"] is False
        assert result["display"] in ("unknown", "connected", "disconnected")
        assert isinstance(result["virtualDisplay"], bool) and isinstance(result["userManager"], bool)
        assert result.keys() <= {"display", "session", "ssh", "userManager", "virtualDisplay", "bootTarget"}
    assert not list(tmp_path.iterdir())


def test_web_probe_matches_only_requested_port_and_reports_wildcard(monkeypatch, tmp_path):
    table = ("sl local_address rem_address st flags timer retry uid timeout inode\n"
             "0: 00000000:1F90 remote 0A 0 0 0 0 0 1234\n"
             "1: 00000000:1F91 remote 0A 0 0 0 0 0 9999\n"
             "2: 0102A8C0:1F90 remote 0A 0 0 0 0 0 8888\n"
             "3: 00000000:1F90 remote 01 0 0 0 0 0 7777\n")
    monkeypatch.setattr(runner, "TCP_TABLES", tmp_path)
    (tmp_path / "tcp").write_text(table)
    assert runner.web_listeners(8080) == {"1234": True}


SERVER = b"""
import os, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
if os.fork():
    os.wait()
    raise SystemExit()
class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_HEAD(self):
        if self.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', '/error')
        elif self.path == '/huge':
            self.send_response(200)
            self.send_header('X-Long', 'A' * 17000)
        else:
            self.send_response({'/error': 500, '/ok': 200, '/stream': 405}.get(self.path, 404))
        self.end_headers()
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        time.sleep(8)
with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as app:
    print(app.server_port, os.getpid(), 'ready', flush=True)
    app.serve_forever()
"""


def test_project_process_owns_web_listener_and_only_finite_headers_are_needed(tmp_path):
    request = launch(tmp_path, {"src/app.py": SERVER})
    with session(tmp_path) as application, session(tmp_path) as probe:
        handle = application(START, request)
        _, output = read(application, handle, b"ready")
        port, child = map(int, re.search(rb"(\d+) (\d+) ready", output).groups())
        assert child != handle["pid"]
        params = dict(port=port, pid=handle["pid"])
        verified = dict(status="verified", pid=child, wildcard=False)
        assert probe("web.probe", params) == verified
        assert probe("web.probe", dict(port=port, pid=child)) == verified
        assert probe("web.probe", dict(port=port)) == dict(status="unverified", wildcard=False)
        with socket.socket() as foreign:
            foreign.bind(("127.0.0.1", 0))
            foreign.listen()
            foreign.setblocking(False)
            assert probe("web.probe", dict(params, readiness="http", port=foreign.getsockname()[1])) == {
                "status": "wrong-owner", "wildcard": False}
            with pytest.raises(BlockingIOError):
                foreign.accept()
        for path, status in (("/ok", 200), ("/stream", 200), ("/redirect", 302), ("/error", 500)):
            expected = dict(verified, status="not-ready" if status == 500 else "verified", httpStatus=status)
            assert probe("web.probe", dict(params, readiness="http", path=path)) == expected
        assert probe("web.probe", dict(params, readiness="http", path="/huge"))["status"] == "not-ready"
        stop(application, handle)
        assert probe("web.probe", params) == dict(status="offline", wildcard=False)


def test_new_listener_between_scan_and_connect_needs_a_fresh_owner_check(monkeypatch):
    import os

    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        server.settimeout(1)
        port = server.getsockname()[1]
        original = runner.web_listeners
        first = True

        def startup(number):
            nonlocal first
            if first:
                first = False
                return {}
            return original(number)

        monkeypatch.setattr(runner, "web_listeners", startup)
        params = dict(port=port, pid=os.getpid())
        assert runner.web_probe(dict(params, readiness="http")) == {"status": "not-ready", "wildcard": False}
        with server.accept()[0] as connection:
            assert connection.recv(1) == b""
        assert runner.web_probe(params) == {"status": "verified", "pid": os.getpid(), "wildcard": False}
