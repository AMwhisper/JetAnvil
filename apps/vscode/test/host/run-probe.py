"""Record every start and stop. Never open a device, a network port or a file of the project."""
import json
import os
from pathlib import Path
import signal
import sys
import time

COLOR = "orange"
release = Path(__file__).resolve().parents[1]
log = Path.home() / f"run-{os.environ['JA_MEMBER']}.log"


def record(event, **values):
    with log.open("a", encoding="utf-8") as file:
        print(json.dumps(dict(event=event, pid=os.getpid(), release=release.parent.name, **values)), file=file)


def stop(*_):
    # The release that is current now shows whether the new files were ready before this program ended.
    record("stop", current=Path(os.readlink(release.parents[2] / "current")).parent.name)
    sys.exit(0)


for name in ("SIGHUP", "SIGINT", "SIGTERM"):
    signal.signal(getattr(signal, name), stop)
record("start", args=sys.argv[1:], color=COLOR)
print("Started with", COLOR, flush=True)
while True:
    time.sleep(0.2)
