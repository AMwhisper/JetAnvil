"""Two harmless processes in an isolated home. Never load user applications."""
import os
from pathlib import Path
import signal
import socket
import sys
import time

import ja_fixture
import ja_leaf


member, port = sys.argv[1:]
assert member == os.environ["JA_MEMBER"] and member in ("first", "second")
assert ja_leaf.version == "1.0" and ja_fixture.version == ("1.0" if member == "first" else "2.0")
assert Path.cwd().name == "ja-probe" and os.environ["VIRTUAL_ENV"] == sys.prefix
home = Path.home()


def record(event):
    line = f"{member} {event} {os.getpid()}"
    with (home / "service-events").open("a") as events:
        print(line, file=events, flush=True)
    print(line, flush=True)


def stop(*_):
    record("stop")
    # Model flushing pending writes. A second TERM would re-enter this handler.
    time.sleep(0.08)
    sys.exit(0)


signal.signal(signal.SIGTERM, stop)
record("start")
if os.getenv("JA_DIAGNOSTICS") == "1":
    if member == "first":
        fd = int(os.environ.pop("JETANVIL_HEARTBEAT_FD"))
        os.set_inheritable(fd, False)
        while True:
            if not (home / "stall").exists():
                os.write(fd, b"ok")
            time.sleep(0.3)

    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Health(BaseHTTPRequestHandler):
        def do_GET(self):
            assert self.path == "/health"
            status = b"fault" if (home / "fault").exists() else b"ok"
            body = b'{"status":"' + status + b'","secret":"private-response-marker"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with HTTPServer(("127.0.0.1", int(port)), Health) as server:
        record("ready")
        server.serve_forever()
    sys.exit()

if member == "first":
    while not (home / "exit-once").exists():
        time.sleep(0.05)
    (home / "exit-once").unlink()
    record("crash")
    sys.exit(23)

# A live PID with a closed socket is deliberately unhealthy. The next
# invocation waits until the test permits recovery, independently of SSH.
time.sleep(1)
while (home / "offline").exists():
    time.sleep(0.05)
with socket.socket() as server:
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", int(port)))
    server.listen()
    server.settimeout(0.1)
    record("ready")
    while not (home / "offline").exists():
        try:
            client, _ = server.accept()
        except TimeoutError:
            continue
        client.close()
record("offline")
while True:
    time.sleep(0.1)
