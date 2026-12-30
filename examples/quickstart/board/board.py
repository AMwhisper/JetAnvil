"""Serve a page with the latest number from the worker project."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from platform import machine

PORT = 18080
PAGE = Path(__file__).with_name("page.html")
latest = {"count": None}


def state():
    memory = dict(line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())
    total, available = (int(memory[key].split()[0]) for key in ("MemTotal", "MemAvailable"))
    return {
        **latest,
        "machine": machine(),
        "memory": round(100 * (1 - available / total)),
    }


class Board(BaseHTTPRequestHandler):
    # Keep connections open. Over a port forward, every new connection needs another SSH login.
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        pass  # The page asks for new values twice a second.

    def do_GET(self):
        if self.path == "/":
            self.reply(200, "text/html; charset=utf-8", PAGE.read_bytes())
        elif self.path == "/state":
            self.reply(200, "application/json", json.dumps(state()).encode())
        else:
            self.reply(404, "text/plain", b"Not found\n")

    def do_POST(self):
        # The worker project sends its number here. The port is only open on the device itself.
        self.close_connection = True  # One number per connection.
        body = self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 20))
        if self.path == "/count" and body.isdigit():
            latest["count"] = int(body)
            self.reply(200, "text/plain", b"OK\n")
        else:
            self.reply(400, "text/plain", b"Expected a number for /count\n")

    def reply(self, status, kind, body):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", PORT), Board) as server:
        print(f"Status board on port {PORT}. Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print()
