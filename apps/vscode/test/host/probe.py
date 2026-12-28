"""Compile deployed Python sources without importing them or starting the original applications."""
import json
import os
from pathlib import Path
import sys


def mark(phase):
    path = Path.home() / f"probe-{member}.json"
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(dict(pid=os.getpid(), checked=checked, errors=errors, phase=phase)))
    temp.replace(path)
    print(member, phase, flush=True)


def main():
    mark("ready")
    for line in sys.stdin:
        if line.strip() == "ping":
            mark("pong")
        elif line.strip() == "exit":
            return


if __name__ == "__main__":
    member = sys.argv[1]
    assert member in ("first", "second") and member == os.environ["JA_MEMBER"]
    assert sys.stdin.isatty() and sys.stdout.isatty() and Path.cwd().name == "ja-probe"
    checked = errors = 0
    for source in Path.cwd().parent.rglob("*.py"):
        if source.parent == Path.cwd():
            continue
        checked += 1
        try:
            compile(source.read_bytes(), "<source>", "exec")
        except (SyntaxError, ValueError):
            errors += 1
    main()
