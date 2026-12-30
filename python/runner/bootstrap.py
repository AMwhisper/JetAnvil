"""Fixed OpenSSH entry point. Only the extension supplies this first line."""

import base64
import json
import sys
import zlib


def bootstrap():
    limit = 512 * 1024
    line = sys.stdin.buffer.readline(limit + 1)
    if len(line) > limit or not line.endswith(b"\n"):
        raise ValueError
    # Every terminal and debugger sends this again, so it travels compressed.
    stream = zlib.decompressobj()
    data = stream.decompress(base64.b64decode(line[:-1], validate=True), limit + 1)
    if len(data) > limit or not stream.eof:
        raise ValueError
    bundle = json.loads(data.decode("utf-8"))
    if not isinstance(bundle, dict) or bundle.keys() != {"runner", "catalog", "sample"}:
        raise ValueError
    source = bundle.pop("runner")
    if not isinstance(source, str) or not isinstance(bundle["catalog"], list):
        raise ValueError
    if not isinstance(bundle["sample"], dict) or bundle["sample"].get("deviceId") != "orin-sample":
        raise ValueError
    # The authenticated client streams its installed Python entry point once.
    # No project file or RPC parameter participates in loading the program.
    program = compile(source, "<jetanvil-runner>", "exec")
    exec(program, {"__name__": "__main__", "__jetanvil_bundle__": bundle, "__jetanvil_source__": source})


try:
    bootstrap()
except (ValueError, RecursionError, SyntaxError, zlib.error):
    sys.exit("Invalid JetAnvil Runner bundle.")
