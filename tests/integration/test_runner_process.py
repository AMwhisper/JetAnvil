"""Real SSH bootstrap and controlling PTYs. All entry points and homes are disposable fixtures."""

import base64
import copy
import os
import re
import signal
import time
from contextlib import ExitStack
from pathlib import Path

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_project import COMMIT, SECOND, plan, upload
from test_runner_workspace import BUNDLE

START = "process.start"
POLL = "process.poll"
STOP = "process.stop"
SCRIPT = b"""import os, sys
import helper
print("ctty", os.isatty(0), os.getsid(0), os.tcgetpgrp(0))
print("args", repr(sys.argv[1:]), helper.x, os.environ.get("FIXTURE"))
print("cwd", os.getcwd(), os.environ["TERM"])
print("ready")
for line in sys.stdin:
    print("received", line.strip(), "cols", os.get_terminal_size().columns)
    if line.strip() == 'finish':
        sys.exit(23)
"""
DATA = {"src/app.py": SCRIPT, "src/helper.py": b"x = 17\n", "settings/value": b"fixed\n",
        "bin/version": b"#!/bin/sh\nprintf 'version %s' \"$1\"\n"}
WORKERS = {"src/app.py": b"""import multiprocessing as mp, subprocess, sys
from pathlib import Path

def worker():
    import helper
    print("worker", helper.x, flush=True)

if __name__ == "__main__":
    for method in sys.argv[1:]:
        child = mp.get_context(method).Process(target=worker)
        child.start()
        child.join()
        assert child.exitcode == 0
    subprocess.run([sys.executable, Path(__file__).with_name("node.py")], check=True)
""", "src/node.py": b"import helper; print('sibling', helper.x)\n", "src/helper.py": b"x = 17\n"}


def launch(home, data=None, *, mode="run", entry="src/app.py", project=None, directory=None):
    data = DATA if data is None else data
    request = plan(data, directory=directory, **({"project": project} if project else {}))
    with session(home) as call:
        release = call(COMMIT, upload(call, request, data, list(range(len(data)))))["previous"]
    del request["files"]
    request.update(mode=mode, releaseId=release, cols=80, rows=24)
    if mode != "shell":
        request.update(runtime={"type": "python", "entry": entry, "args": [], "env": {}})
    return request


def token(start):
    return {"sessionId": start["sessionId"]}


def poll(call, start, data=None, **extra):
    params = {**token(start), **extra}
    if data is not None:
        params["input"] = base64.b64encode(data).decode()
    result = call(POLL, params)
    assert result["sessionId"] == start["sessionId"]
    assert 0 <= result["accepted"] <= len(data or b"")
    text = base64.b64decode(result["output"], validate=True)
    assert len(text) <= 65536
    assert result["status"] in ("running", "exited")
    assert ("exitCode" in result) == (result["status"] == "exited")
    return result, text


def read(call, start, until=None, send=None, **extra):
    data = b""
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        state, output = poll(call, start, send, **extra)
        if send:
            send = send[state["accepted"]:] or None
        data += output
        if state["status"] == "exited" or (until and until in data):
            if until:
                assert until in data
            return state, data
        time.sleep(0.01)
    pytest.fail(f"Timed out reading terminal output: {data[-200:]!r}")


def stop(call, start):
    assert call(STOP, token(start)) == {**token(start), "stopped": True}
    assert not Path("/proc", str(start["pid"])).exists()


def test_run_with_controlling_terminal_args_env_cwd_resize_input_and_status(tmp_path):
    request = launch(tmp_path)
    request["runtime"].update(cwd="settings", args=["$(touch trap)", "hello world", "-q"],
                              env={"FIXTURE": "bar"})
    with session(tmp_path) as call:
        start = call(START, request)
        assert re.fullmatch(r"[0-9a-f]{32}", start["sessionId"])
        assert start == {**token(start), "releaseId": request["releaseId"], "pid": start["pid"], "mode": "run"}
        _, output = read(call, start, b"ready")
        assert f"ctty True {start['pid']} {start['pid']}".encode() in output
        assert b"args ['$(touch trap)', 'hello world', '-q'] 17 bar" in output
        assert b"/files/settings xterm-256color" in output
        assert not list(tmp_path.rglob("trap"))
        assert not list(tmp_path.rglob("__pycache__"))
        state, output = read(call, start, b"received hello cols 121", b"hello\n", cols=121, rows=50)
        assert state["status"] == "running"
        state, output = read(call, start, send=b"finish\n")
        assert b"received finish" in output
        assert state["exitCode"] == 23
        call(START, request, -32017)
        call(STOP, token(start), -32018)


@pytest.mark.parametrize("mode", ["run", "debug", "shell"])
def test_child_interpreters_reopen_the_release_without_leaving_bytecode(tmp_path, mode):
    request = launch(tmp_path, WORKERS, mode=mode)
    # pdb runs the script in its own __main__, which spawn cannot re-import.
    methods = ["fork", "spawn", "forkserver"] if mode == "run" else ["fork"]
    if mode != "shell":
        request["runtime"].update(args=methods, cwd="src")
    for _ in range(2):
        with session(tmp_path) as call:
            start = call(START, request)
            if mode == "debug":
                read(call, start, b"(Pdb)")
                _, output = read(call, start, b"sibling 17", b"continue\n")
                stop(call, start)
            else:
                shell = b"python3 src/app.py fork; exit\n" if mode == "shell" else None
                state, output = read(call, start, send=shell)
                assert state["exitCode"] == 0, output
            assert output.count(b"worker 17") == len(methods) and b"sibling 17" in output
        assert not list(tmp_path.rglob("__pycache__"))


@pytest.mark.parametrize("space", ["\u3000", "\u00a0"])
def test_shell_wrapper_can_start_python_workers_relative_to_argv_zero(tmp_path, space):
    script = b'#!/bin/sh\nexec python3 "$(dirname "$0")/../src/app.py" spawn forkserver\n'
    request = launch(tmp_path, {**WORKERS, "bin/run.sh": script}, entry="bin/run.sh",
                     directory=f"apps/我的{space}机器人")
    request["runtime"]["type"] = "binary"
    with session(tmp_path) as call:
        state, output = read(call, call(START, request))
        assert state["exitCode"] == 0, output
        assert output.count(b"worker 17") == 2 and b"sibling 17" in output
    assert not list(tmp_path.rglob("__pycache__"))


def test_replaced_entry_parent_cannot_supply_a_python_path(tmp_path, monkeypatch):
    request = launch(tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    original = runner.project_tree

    def replace_after_check(*args, **kwargs):
        assert original(*args, **kwargs)
        parent = tmp_path / request["directory"] / "current/src"
        parent.rename(parent.with_name("moved"))
        parent.mkdir()
        (parent / "app.py").write_text("pass")
        return True

    monkeypatch.setattr(runner, "project_tree", replace_after_check)
    with ExitStack() as stack, pytest.raises(runner.ProjectDestinationError):
        runner.execution_files(stack, request)


def test_terminal_binary_and_python_debugger(tmp_path):
    request = launch(tmp_path, entry="bin/version")
    request["runtime"].update(type="binary", args=["3.1"])
    with session(tmp_path) as call:
        call(START, dict(request, mode="debug"), -32018)
        state, output = read(call, call(START, request))
        assert output == b"version 3.1" and state["exitCode"] == 0
    request["mode"] = "debug"
    request["runtime"].update(type="python", entry="src/app.py")
    with session(tmp_path) as call, session(tmp_path) as shell:
        start = call(START, request)
        assert start["mode"] == "debug"
        read(call, start, b"(Pdb)")
        read(call, start, b"(Pdb)", b"next\n")
        _, out = read(call, start, b"(Pdb)", b"p 17+25\n")
        assert b"42" in out
        bash = {k: v for k, v in request.items() if k != "runtime"}
        term = shell(START, dict(bash, mode="shell"))
        assert term["mode"] == "shell"
        state, output = read(shell, term, send=b"pwd; stty size; exit 7\n")
        assert state["exitCode"] == 7
        assert b"/files\r\n" in output and b"24 80\r\n" in output
        stop(call, start)


def test_shell_prompt_shows_device_project_and_live_path_without_reading_profiles(tmp_path):
    (tmp_path / ".bashrc").write_text("touch \"$HOME/profile-ran\"\n")
    request = launch(tmp_path, mode="shell")
    prompt = {"host": "dev@super-test:2222", "project": "Autoaim_2026"}
    label = f"[super-test:2222 | Autoaim_2026 · {request['environment']}] ".encode()
    marker = b"\r\n# " if os.geteuid() == 0 else b"\r\n$ "
    with session(tmp_path) as call:
        start = call(START, dict(request, shellPrompt=prompt))
        _, output = read(call, start, marker)
        assert label in output and b":.\r" in output and request["releaseId"].encode() not in output
        _, output = read(call, start, marker, b"cd src\n")
        assert label in output and b":./src\r" in output
        _, output = read(call, start, marker, b"cd /tmp\n")
        assert label in output and b":/tmp" in output
        assert not (tmp_path / "profile-ran").exists()
        stop(call, start)


def test_shell_prompt_rejects_invalid_labels_and_never_evaluates_project_names(tmp_path):
    request = launch(tmp_path, mode="shell", directory="$(touch path-trap)")
    prompt = {"host": "super-test", "project": "comm-replay"}
    with session(tmp_path) as call:
        for invalid in [None, {}, {**prompt, "PS1": "custom"}, {**prompt, "project": "\x1b[31m"},
                        {**prompt, "host": "$(touch trap)"}, {**prompt, "host": "x\n"}]:
            call(START, dict(request, shellPrompt=invalid), -32018)
        danger = r"测试 $(touch trap) \n \[ `touch trap`"
        start = call(START, dict(request, shellPrompt={**prompt, "project": danger}))
        _, output = read(call, start, b":.\r")
        assert "[super-test | 测试 __touch trap_".encode() in output
        assert b"$(touch path-trap)" not in output
        assert not list(tmp_path.rglob("trap"))
        assert not list(tmp_path.rglob("path-trap"))
        stop(call, start)
    with session(tmp_path) as call:
        app = launch(tmp_path, {"src/app.py": b"import os\nprint('PS1' in os.environ)\n"})
        call(START, dict(app, shellPrompt=prompt), -32018)
        _, output = read(call, call(START, app))
        assert output == b"False\r\n"


def test_preserves_final_large_and_binary_output(tmp_path):
    request = launch(tmp_path, {"src/app.py": b"import sys\nsys.stdout.buffer.write(b'\\xff' * 152000)"})
    with session(tmp_path) as call:
        state, out = read(call, call(START, request))
        assert state["exitCode"] == 0 and out == b"\xff" * 152000


def test_leader_exit_reaps_background_writer_and_drains_output(tmp_path, process_bundle):
    entry = b"""import os, sys, time
child = os.fork()
if child:
    print(f'child {child} ready')
    time.sleep(0.05)
    sys.exit(13)
os.setsid()
while True:
    os.write(1, b'x' * 4096)
"""
    request = launch(tmp_path, {"src/app.py": entry})
    with session(tmp_path, process_bundle) as call:
        state, output = read(call, call(START, request))
        assert state["exitCode"] == 13
        child = int(re.search(rb"child (\d+) ready", output)[1])
        assert not Path(f"/proc/{child}").exists()


def test_shared_uuid_lock_independent_publish_stop_and_restart(tmp_path):
    first = launch(tmp_path)
    second = launch(tmp_path, project=SECOND, directory=str(tmp_path / "second"))
    clone = launch(tmp_path, directory="clone")
    with session(tmp_path) as a, session(tmp_path) as b, session(tmp_path) as restart:
        left = a(START, first)
        right = b(START, second)
        read(a, left, b"ready")
        read(b, right, b"ready")
        restart(START, first, -32017)
        restart(START, dict(clone, mode="debug"), -32017)
        a(STOP, token(right), -32018)
        b(STOP, {**token(right), "pid": left["pid"]}, -32018)
        b(POLL, token(left), -32018)
        a(START, second, -32017)
        a("device.discover", {}, -32017)
        read(a, left, b"received active", b"active\n")
        # A new release may be published beside a running process. It never moves its cwd.
        updated_data = {**DATA, "src/app.py": SCRIPT.replace(b"ready", b"updated")}
        request = plan(updated_data)
        with session(tmp_path) as writer:
            fresh = writer(COMMIT, upload(writer, request, updated_data, [2]))["previous"]
        assert first["releaseId"] in os.readlink(f"/proc/{left['pid']}/cwd")
        stop(a, left)
        restart(START, first, -32016)
        new = restart(START, {**first, "releaseId": fresh})
        assert new["sessionId"] != left["sessionId"]
        read(restart, new, b"updated")
        read(b, right, b"received unchanged", b"unchanged\n")
        stop(restart, new)
        stop(b, right)


def test_input_limits_and_session_ownership(tmp_path):
    request = launch(tmp_path)
    with session(tmp_path) as call:
        start = call(START, request)
        read(call, start, b"ready")
        for invalid in [{"cols": 80}, {"rows": False, "cols": 2}, {"rows": 501, "cols": 80},
                        {"input": ""}, {"input": "&"}, {"input": "AB=="}, {"input": None},
                        {"input": base64.b64encode(bytes(4097)).decode()}, {"pid": os.getpid()}]:
            call(POLL, {**token(start), **invalid}, -32018)
        read(call, start, b"received ok", b"ok\n")
        stop(call, start)


def test_runtime_whitelist_and_binding(tmp_path):
    request = launch(tmp_path)
    with session(tmp_path) as call:
        for extra in [{"mode": "shell"}, {"mode": "eval"}, {"pid": 1}, {"cols": True}, {"cols": 1},
                      {"rows": 501}, {"projectId": "../outside"}, {"environment": "../dev"}, {"runtime": []}]:
            call(START, {**request, **extra}, -32018)
        for extra in [{"entry": "/bin/bash"}, {"entry": "../main.py"}, {"type": "service"}, {"cwd": ".."},
                      {"cwd": "/"}, {"command": "pwd"}, {"args": ["\0"]}, {"args": ["界" * 1400]},
                      {"args": ["x"] * 129}, {"args": [None]}, {"env": {str(i): "1" for i in range(65)}}]:
            call(START, {**request, "runtime": {**request["runtime"], **extra}}, -32018)
        for key in ("PATH", "PYTHONPATH", "BASH_ENV", "HOME", "_invalid", "LD_PRELOAD"):
            bad = copy.deepcopy(request)
            bad["runtime"]["env"] = {key: "value"}
            call(START, bad, -32018)
        for extra in [{"projectId": SECOND}, {"environment": "other"}, {"releaseId": "0" * 64},
                      {"directory": "/tmp"}, {"directory": "absent"}]:
            call(START, {**request, **extra}, -32016)
        for extra in [{"entry": "fake"}, {"type": "binary"}, {"cwd": "missing"}]:
            call(START, {**request, "runtime": {**request["runtime"], **extra}}, -32016)
        assert not (tmp_path / "absent").exists()
        stop(call, call(START, request))


@pytest.mark.parametrize("drift", ["link", "unexpected", "bytes", "mode", "pointer"])
def test_every_launch_revalidates_the_entire_release(tmp_path, drift):
    request = launch(tmp_path)
    root = tmp_path / request["directory"] / "current"
    target = root / "settings/value"
    if drift == "link":
        target.unlink()
        target.symlink_to(root / "src/app.py")
    elif drift == "unexpected":
        (root / "new.py").touch()
    elif drift == "bytes":
        target.write_bytes(b"drift\n")
    elif drift == "mode":
        target.chmod(0o700)
    elif drift == "pointer":
        root.unlink()
        root.symlink_to(tmp_path)
    with session(tmp_path) as call:
        call(START, request, -32016)


@pytest.fixture(params=["native", "missing-children"])
def process_bundle(request):
    if request.param == "native":
        return BUNDLE
    # Simulate kernels without CONFIG_PROC_CHILDREN in the real SSH bootstrap.
    # Leave subreaping, process discovery, wait and signal delivery intact.
    source = BUNDLE["runner"]
    marker = source.index("def process_children_file()")
    body = source.index("\n", marker) + 1
    return {**BUNDLE, "runner": source[:body] + "    return Path('/proc/self/no-children')\n" + source[body:]}


@pytest.mark.parametrize("end", ["stop", "eof", signal.SIGTERM, signal.SIGHUP])
def test_disconnect_reaps_detached_descendants_and_releases_lock(tmp_path, end, process_bundle):
    entry = b"""import ctypes, os, signal, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
runner = os.getppid()
if not os.fork():
    os.setsid()
    # PR_SET_NAME exercises /proc/<pid>/stat parsing with an embedded closing parenthesis.
    assert ctypes.CDLL(None).prctl(15, b'job) with space', 0, 0, 0) == 0
    print('runner', runner, 'child', os.getpid(), 'ready')
time.sleep(60)
"""
    request = launch(tmp_path, {"src/app.py": entry})
    other = launch(tmp_path, project=SECOND)
    with session(tmp_path, process_bundle) as peer:
        unrelated = peer(START, other)
        read(peer, unrelated, b"ready")
        with session(tmp_path, process_bundle) as call:
            start = call(START, request)
            _, output = read(call, start, b"ready")
            runner, child = map(int, re.search(rb"runner (\d+) child (\d+) ready", output).groups())
            assert os.getsid(child) == child
            if end == "stop":
                stop(call, start)
            elif end != "eof":
                # Confirm a live child of this test without depending on procfs children.
                assert os.waitid(os.P_PID, runner, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None
                os.kill(runner, end)
        assert not Path(f"/proc/{start['pid']}").exists()
        assert not Path(f"/proc/{child}").exists()
        with session(tmp_path, process_bundle) as call:
            stop(call, call(START, request))
        read(peer, unrelated, b"received alive", b"alive\n")
        stop(peer, unrelated)


def test_standalone_runner_has_no_process_capability(tmp_path):
    from test_runner import INIT, request, run
    _, result = run(tmp_path, INIT, request(1, START, mode="shell"))
    assert result["error"]["code"] == -32601
