"""Report progress only after a successful business request to the local clock."""

from contextlib import closing
from datetime import datetime
from http.client import HTTPConnection, HTTPException
import json
import os
import sys
import time


def read_time(port):
    with closing(HTTPConnection("127.0.0.1", port, timeout=1)) as client:
        client.request("GET", "/time")
        with client.getresponse() as response:
            if response.status != 200:
                raise ValueError("Clock unavailable")
            data = response.read(257)
            if len(data) > 256:
                raise ValueError("Unexpected clock response")
            return datetime.fromisoformat(json.loads(data)["utc"])


def main(port):
    if "JETANVIL_HEARTBEAT_FD" not in os.environ:
        sys.exit("Install reader with the heartbeat health check and start it through JetAnvil.")
    fd = int(os.environ.pop("JETANVIL_HEARTBEAT_FD"))
    os.set_inheritable(fd, False)
    waiting = False
    next_log = 0
    while True:
        try:
            sample = read_time(port)
        except (OSError, HTTPException, ValueError, TypeError, KeyError):
            if not waiting:
                print("Clock sample unavailable. Withholding heartbeat.", flush=True)
            waiting = True
        else:
            try:
                os.write(fd, b"ok")
            except BlockingIOError:
                # A full nonblocking channel can wait for the next successful sample.
                pass
            if waiting or time.monotonic() >= next_log:
                print("Clock sample", sample.isoformat(), flush=True)
                next_log = time.monotonic() + 60
            waiting = False
        time.sleep(1)


if __name__ == "__main__":
    main(int(sys.argv[1]))
