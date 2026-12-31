"""Compile deployed Python sources without importing them or starting the original applications."""
import hashlib
import json
import os
from pathlib import Path
import sys

import ja_fixture
import ja_leaf


def mark(phase):
    path = Path.home() / f"probe-{member}.json"
    temp = path.with_suffix(".tmp")
    assert sys.prefix == os.environ["VIRTUAL_ENV"] and sys.prefix != sys.base_prefix
    assert ja_leaf.version == "1.0"
    temp.write_text(json.dumps(dict(pid=os.getpid(), args=sys.argv[1:], checked=checked, errors=errors, phase=phase,
                                    prefix=sys.prefix, version=ja_fixture.version,
                                    source=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())))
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
    if "JA_SETUP_PORT" in os.environ:
        import time
        import jetanvil_viz as viz

        with viz.start(port=int(os.environ["JA_SETUP_PORT"]), title="Setup probe",
                       parameters={"display": viz.Parameter(True)}) as dashboard:
            assert dashboard.active, dashboard.error
            mark("ready")
            while dashboard.active:
                dashboard.poll(lambda name, value: name == "display")
                dashboard.value("pid", os.getpid())
                time.sleep(.1)
    else:
        main()
