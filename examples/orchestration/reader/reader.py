"""Record a sample from the local clock service every ten seconds."""

from datetime import datetime
import socket
import sys
import time


def main(port):
    while True:
        with socket.create_connection(("127.0.0.1", port), timeout=2) as client:
            with client.makefile("r", encoding="ascii") as stream:
                sample = datetime.fromisoformat(stream.readline(64).strip())
        print("Clock sample", sample.isoformat(), flush=True)
        time.sleep(10)


if __name__ == "__main__":
    main(int(sys.argv[1]))
