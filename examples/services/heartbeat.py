"""A small foreground process for trying systemd supervision without hardware."""

import os
import time
from datetime import datetime, timezone


if __name__ == "__main__":
    while True:
        print(datetime.now(timezone.utc).isoformat(), "heartbeat", os.getpid(), flush=True)
        time.sleep(30)
