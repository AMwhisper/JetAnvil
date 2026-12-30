"""Serve one identifiable page and an endless stream on the loopback interface."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import sys
import time


class Page(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path == "/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            try:
                while True:
                    self.wfile.write(member.encode() + b" frame\n")
                    self.wfile.flush()
                    time.sleep(0.05)
            except OSError:
                return
        body = (json.dumps({"member": member, "pid": os.getpid()}) if self.path == "/status"
                else f"<!doctype html><title>{member} page</title><h1>{member}</h1>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json" if self.path == "/status" else "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    member = sys.argv[1]
    with ThreadingHTTPServer(("127.0.0.1", int(sys.argv[2])), Page) as server:
        print(member, "page ready", flush=True)
        server.serve_forever()
