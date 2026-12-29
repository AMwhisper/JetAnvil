"""Serve UTC time and a separate readiness check on the device loopback interface."""

from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys


# Keep fault controls outside the verified release. The demo never writes to the home directory.
BUSY = Path.home() / ".jetanvil-demo-busy-health"
PAUSED = Path.home() / ".jetanvil-demo-pause-time"


class Clock(BaseHTTPRequestHandler):
    timeout = 1

    def log_message(self, format, *args):
        # Avoid persisting request paths or logging every health probe.
        pass

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"status": "busy" if BUSY.is_dir() else "ok"})
        elif self.path == "/time":
            if PAUSED.is_dir():
                self.reply(503, {"error": "paused"})
            else:
                self.reply(200, {"utc": datetime.now(timezone.utc).isoformat()})
        else:
            self.reply(404, {"error": "not found"})

    def reply(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    with HTTPServer(("127.0.0.1", int(sys.argv[1])), Clock) as server:
        print(f"Clock ready on 127.0.0.1:{server.server_port}", flush=True)
        server.serve_forever()
