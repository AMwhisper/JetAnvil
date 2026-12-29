"""Harmless systemd fixture. Never import the deployed project or operate a device."""
import json
import os
from pathlib import Path
import sys
import time

import ja_fixture
import ja_leaf

member = sys.argv[1]
assert member in ("first", "second") and member == os.environ["JA_MEMBER"]
assert ja_leaf.version == "1.0" and sys.prefix == os.environ["VIRTUAL_ENV"]
assert not sys.stdin.isatty() and Path.cwd().name == "ja-probe"
path = Path.home() / ("service-" + member)
temp = path.with_suffix(".tmp")
temp.write_text(json.dumps(dict(pid=os.getpid(), prefix=sys.prefix, cwd=str(Path.cwd()),
                               version=ja_fixture.version)))
temp.replace(path)
print("ready-" + member, os.getpid(), flush=True)
print("stderr-" + member, file=sys.stderr, flush=True)
while True:
    if path.with_suffix(".crash").exists():
        path.with_suffix(".crash").unlink()
        print("simulated-failure", flush=True)
        sys.exit(23)
    time.sleep(0.1)
