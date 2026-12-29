"""Native debugger transport over real bundled Runner pipes, with offline adapter fixtures."""

import base64
import json
import re
import time
from pathlib import Path
from zipfile import ZipFile

import pytest

from fixture_wheel import wheel
from test_runner import INIT, request, run, runner
from test_runner_artifacts import session
from test_runner_environment import INSPECT, INSTALL, REQUEST, SPEC
from test_runner_process import launch, token
from test_runner_project import SECOND
from test_runner_ros2 import ROS, bundle, retained
from test_runner_workspace import BUNDLE

START, POLL, STOP = "debug.start", "debug.poll", "debug.stop"
ECHO = """import os, sys
os.write(2, b'never send diagnostic bytes on the DAP channel')
while data := os.read(0, 4096):
    os.write(1, data)
"""


def adapter(script=ECHO):
    """Replace only adapter discovery inside this test's one-shot SSH bootstrap."""
    marker = "def debug_command(python, env):\n"
    override = f"    return [python or '/usr/bin/python3', '-I', '-B', '-c', {script!r}]\n"
    return {**BUNDLE, "runner": BUNDLE["runner"].replace(marker, marker + override)}


def exchange(call, start, data=b"", *, until=None):
    output = bytearray()
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        params = token(start)
        if data:
            params["input"] = base64.b64encode(data[:65536]).decode()
        state = call(POLL, params)
        assert state["sessionId"] == start["sessionId"]
        assert 0 <= state["accepted"] <= min(65536, len(data))
        data = data[state["accepted"]:]
        part = base64.b64decode(state["output"], validate=True)
        assert len(part) <= 65536
        output.extend(part)
        if state["status"] == "exited" or until and until in output:
            assert not data
            return state, bytes(output)
        assert state["status"] == "running" and "exitCode" not in state
        time.sleep(0.005)
    pytest.fail("Timed out waiting for the fixture adapter.")


def binary(home):
    app = launch(home, project=SECOND, entry="bin/version", directory=str(home / "comm node"))
    app["runtime"].update(type="binary")
    return app


def test_two_debuggers_have_distinct_roots_tokens_locks_and_binary_streams(tmp_path):
    first = launch(tmp_path)
    first["runtime"].update(cwd="settings")
    second = binary(tmp_path)
    with session(tmp_path, adapter()) as a, session(tmp_path, adapter()) as b, session(tmp_path) as other:
        left = a(START, first)
        right = b(START, second)
        for start, app, kind in [(left, first, "debugpy"), (right, second, "lldb")]:
            assert re.fullmatch("[0-9a-f]{32}", start["sessionId"])
            assert start == {**token(start), "pid": start["pid"], "releaseId": app["releaseId"],
                             "root": str(retained(tmp_path, app)), "adapter": kind,
                             **({"python": "/usr/bin/python3"} if kind == "debugpy" else {})}
            other("process.start", app, -32017)
            other(START, app, -32017)
        a(START, second, -32017)
        a("device.discover", {}, -32017)
        a(STOP, token(right), -32018)
        a("process.poll", token(left), -32018)
        a("process.stop", token(left), -32018)
        for extra in [{"input": None}, {"input": ""}, {"input": "AB=="}, {"pid": right["pid"]},
                      {"input": base64.b64encode(bytes(65537)).decode()}, {"cols": 100, "rows": 20}]:
            a(POLL, {**token(left), **extra}, -32018)
        wire = b"Content-Length: 12\r\n\r\n" + bytes(range(256)) * 1025 + b"end-of-request"
        assert exchange(a, left, wire, until=b"end-of-request")[1] == wire
        assert a(STOP, token(left)) == {**token(left), "stopped": True}
        assert not Path(f"/proc/{left['pid']}").exists()
        assert exchange(b, right, b"alive", until=b"alive")[1] == b"alive"
        b(STOP, token(right))
        a(START, first, -32017)


def test_venv_adapter_uses_isolated_interpreter_and_ros_environment(tmp_path, bundle):
    app = launch(tmp_path)
    app.update(ros2=ROS, pythonEnvironment=SPEC)
    app["runtime"].update(env={"FIXTURE": "ok"})
    wheel(tmp_path)
    with ZipFile(wheel(tmp_path, "debugpy"), "a") as fixture:
        fixture.writestr("debugpy/adapter/__init__.py", "")
        fixture.writestr("debugpy/adapter/__main__.py", """
if __name__ == "__main__":
    import json, os, sys
    print(json.dumps([sys.executable, sys.flags.isolated, sys.dont_write_bytecode, os.getcwd(),
                      os.environ["FIXTURE"], os.environ["VIRTUAL_ENV"], os.environ["ROS_DISTRO"]]))
""")
    with session(tmp_path, bundle) as call:
        assert call("debugpy.inspect", app) == {"status": "environment-missing", "provider": None}
        call(START, app, -32022)
        call(INSTALL, REQUEST)
        assert call("debugpy.inspect", app) == {"status": "missing", "provider": None}
        call(START, app, -32055)  # Never fall back to a different interpreter.
        app["pythonEnvironment"] = {**SPEC, "requirements": ["debugpy==1.0"]}
        spec = {**REQUEST, **app["pythonEnvironment"]}
        root = call(INSTALL, spec)["directory"]
        ready = {"status": "ready", "provider": "interpreter"}
        assert call("debugpy.inspect", app) == ready
        assert call("debugpy.install", {**app, "source": "wheelhouse"}) == ready
        assert not (tmp_path / ".jetanvil" / "tools").exists()
        start = call(START, app)
        assert start["python"] == root + "/bin/python"
        state, output = exchange(call, start)
        assert state["exitCode"] == 0
        assert json.loads(output) == [start["python"], 1, True, "/", "ok", root, "humble"]
    with session(tmp_path) as check:
        assert check(INSPECT, spec)["status"] == "ready"


def test_rejects_foreign_commands_drift_and_unavailable_tools(tmp_path, monkeypatch):
    app = binary(tmp_path)
    runtime = app["runtime"]
    with session(tmp_path, adapter()) as call:
        for extra in [{"mode": "debug"}, {"adapter": "/bin/sh"}, {"python": "/bin/sh"}, {"pid": 1}]:
            call(START, {**app, **extra}, -32018)
        for name in ("DEBUGPY_LOG_DIR", "PYDEVD_DEBUG", "LLDB_DEBUGSERVER_PATH", "LD_PRELOAD"):
            call(START, {**app, "runtime": {**runtime, "env": {name: "/bin/sh"}}}, -32018)
        call(START, {**app, "releaseId": "0" * 64}, -32016)
        call(START, {**app, "runtime": {**runtime, "entry": "src/app.py"}}, -32016)
    # Exercise actual executable checks with a controlled list independent of installed LLVM packages.
    monkeypatch.setattr(runner, "LLDB_ADAPTERS", (str(tmp_path), "/bin/true"))
    assert runner.debug_command(None, {}) == ["/bin/true"]
    marker = "def debug_command(python, env):\n"
    for code, override in [(-32056, "global LLDB_ADAPTERS\n    LLDB_ADAPTERS = ('/dev/null',)"),
                           (-32057, "return ['/missing/adapter']")]:
        source = BUNDLE["runner"].replace(marker, marker + "    " + override + "\n")
        with session(tmp_path, {**BUNDLE, "runner": source}) as call:
            call(START, app, code)
    (retained(tmp_path, app) / "src/app.py").write_text("changed")
    with session(tmp_path, adapter()) as call:
        call(START, app, -32016)


@pytest.mark.parametrize("end", ["stop", "eof", "exit"])
def test_debugger_disconnect_reaps_detached_debuggee_and_drains_output(tmp_path, end):
    script = """import subprocess, sys, time
child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'], start_new_session=True)
print('child', child.pid, flush=True)
""" + ("sys.stdout.buffer.write(b'x' * 160000)\nsys.exit(23)" if end == "exit" else "time.sleep(60)")
    app = launch(tmp_path)
    with session(tmp_path, adapter(script)) as call:
        start = call(START, app)
        state, output = exchange(call, start, until=None if end == "exit" else b"\n")
        first, remainder = output.split(b"\n", 1)
        child = int(first.split()[1])
        if end == "exit":
            assert state["exitCode"] == 23 and remainder == b"x" * 160000
        elif end == "stop":
            call(STOP, token(start))
    for pid in (child, start["pid"]):
        assert not Path(f"/proc/{pid}").exists()
    with session(tmp_path, adapter()) as call:
        call(STOP, token(call(START, app)))


def test_closed_pipe_with_live_adapter_ends_session(tmp_path):
    script = """import os, pathlib, time
os.close(1)
pathlib.Path(os.environ['HOME'], 'closed').touch()
time.sleep(60)
"""
    app = launch(tmp_path)
    with session(tmp_path, adapter(script)) as call:
        start = call(START, app)
        deadline = time.monotonic() + 4
        while not (tmp_path / "closed").exists():
            assert time.monotonic() < deadline
            time.sleep(0.01)
        assert call(POLL, token(start))["status"] == "running"
        time.sleep(0.6)
        call(POLL, token(start), -32057)
        assert not Path(f"/proc/{start['pid']}").exists()


def test_standalone_runner_has_no_debugger(tmp_path):
    _, reply = run(tmp_path, INIT, request(1, START))
    assert reply["error"]["code"] == -32601
