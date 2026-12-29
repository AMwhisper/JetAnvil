"""Serve a short UTC timestamp on the local IPv4 loopback interface."""

from datetime import datetime, timezone
import socket
import sys


def main(port):
    with socket.create_server(("127.0.0.1", port)) as server:
        print(f"Clock ready on 127.0.0.1:{port}", flush=True)
        while True:
            client, _ = server.accept()
            with client:
                try:
                    client.sendall(datetime.now(timezone.utc).isoformat().encode("ascii") + b"\n")
                except ConnectionError:
                    # A TCP readiness check can close without reading the time.
                    pass


if __name__ == "__main__":
    main(int(sys.argv[1]))
