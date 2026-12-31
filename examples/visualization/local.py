"""Optional standalone interactive demo. This launcher is not deployed."""
import argparse
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python/visualization"))
from replay import run


def reveal(key):
    with open("/dev/tty", "w", encoding="ascii") as tty:
        if not tty.isatty() or os.tcgetpgrp(tty.fileno()) != os.getpgrp():
            raise SystemExit("A trusted foreground terminal is required.")
        tty.write("Temporary display key: " + key + "\n")
        tty.flush()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5100)
    parser.add_argument("--receiver", type=int, default=5101)
    parser.add_argument("--controls", action="store_true")
    parser.add_argument("--show-key", action="store_true")
    parser.add_argument("--video", type=Path)
    options = parser.parse_args()
    if options.show_key and not options.controls:
        parser.error("--show-key requires --controls")
    run(options.port, options.receiver, options.video, options.controls, reveal if options.show_key else None)
