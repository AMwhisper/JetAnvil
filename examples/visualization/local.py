"""Optional standalone interactive demo. This launcher is not deployed."""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python/visualization"))
from replay import run


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5100)
    parser.add_argument("--receiver", type=int, default=5101)
    parser.add_argument("--controls", action="store_true")
    parser.add_argument("--video", type=Path)
    options = parser.parse_args()
    run(options.port, options.receiver, options.video, options.controls)
