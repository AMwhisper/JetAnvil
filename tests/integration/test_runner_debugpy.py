"""Debug adapter probes and private installation with an inert, pinned offline wheel."""

import hashlib
import io
import json
import subprocess
import time
from http import client
from zipfile import ZipFile

import pytest

from test_runner import INIT, request, run, runner
from test_runner_artifacts import session
from test_runner_debug import START, binary, exchange
from test_runner_environment import SPEC
from test_runner_process import launch, read, stop
from test_runner_ros2 import retained
from test_runner_workspace import BOOTSTRAP, BUNDLE

INSPECT, INSTALL = "debugpy.inspect", "debugpy.install"
READY = {"status": "ready", "provider": "private"}


def fixture(home, script=None):
    """Substitute only the expected bytes and the machine-dependent interpreter probe."""
    store = home / ".jetanvil" / "wheels"
    store.mkdir(mode=0o700)
    wheel = store / runner.DEBUGPY_WHEEL
    with ZipFile(wheel, "w") as archive:
        archive.writestr("debugpy/__init__.py", "")
        archive.writestr("debugpy/adapter/__init__.py", "")
        archive.writestr("debugpy/adapter/__main__.py", script or """
if __name__ == '__main__':
    import json, os, sys
    print(json.dumps([sys.executable, sys.flags.isolated, sys.dont_write_bytecode, os.getcwd()]))
""")
    data = wheel.read_bytes()
    marker = "def debug_command(python, env):\n"
    code = BUNDLE["runner"].replace(marker, marker + "    raise DebugAdapterError(-32055)\n")
    code = code.replace(runner.DEBUGPY_SHA256, hashlib.sha256(data).hexdigest())
    code = code.replace(f"DEBUGPY_BYTES = {runner.DEBUGPY_BYTES}", f"DEBUGPY_BYTES = {len(data)}")
    return wheel, {**BUNDLE, "runner": code}


def test_private_debugpy_uses_pinned_bytes_rechecks_and_cleans_up(tmp_path):
    app = launch(tmp_path, {"src/app.py": b"raise AssertionError('must not execute')\n"})
    wheel, bundle = fixture(tmp_path)
    cache = tmp_path / ".jetanvil" / "tools" / wheel.name
    install = {**app, "source": "wheelhouse"}
    with session(tmp_path, bundle) as call:
        before = list(tmp_path.rglob("*"))
        assert call(INSPECT, app) == {"status": "missing", "provider": None}
        assert list(tmp_path.rglob("*")) == before
        assert call(INSTALL, install) == READY
        data = wheel.read_bytes()
        assert cache.read_bytes() == data and cache.stat().st_mode & 0o777 == 0o600
        original = cache.stat().st_ino
        wheel.unlink()
        assert call(INSPECT, app) == call(INSTALL, install) == READY
        assert cache.stat().st_ino == original
        assert not list(tmp_path.glob(".jetanvil-debugpy-*"))
        start = call(START, app)
        state, output = exchange(call, start)
        assert state["exitCode"] == 0
        assert json.loads(output) == ["/usr/bin/python3", 1, True, "/"]
    assert not list(tmp_path.glob(".jetanvil-debugpy-*"))

    for broken in (data[:-1], data + b"x", b"X" + data[1:]):
        cache.write_bytes(broken)
        with session(tmp_path, bundle) as call:
            assert call(INSPECT, app) == {"status": "damaged", "provider": None}
            call(START, app, -32064)
    wheel.write_bytes(data)
    with session(tmp_path, bundle) as call:
        assert call(INSTALL, install) == READY
        assert cache.read_bytes() == data
        assert call(INSPECT, app) == READY


def test_private_debugpy_rejects_untrusted_inputs_and_changed_releases(tmp_path):
    app = launch(tmp_path)
    other = binary(tmp_path)
    wheel, bundle = fixture(tmp_path)
    install = {**app, "source": "wheelhouse"}
    with session(tmp_path, bundle) as call:
        for bad in [None, {}, other, {**app, "mode": "debug"}, {**app, "mode": "shell"},
                    {**app, "runtime": {**app["runtime"], "env": {"DEBUGPY_LOG_DIR": "/tmp"}}},
                    {**app, "adapter": "custom"}, {**app, "source": "pypi"}]:
            call(INSPECT, bad, -32602)
        for bad in [app, {**install, "source": "https://example.org"}, {**install, "url": "other"},
                    {**install, "sha256": "a" * 64}, {**install, "source": None}]:
            call(INSTALL, bad, -32602)
        for method, params in [(INSPECT, app), (INSTALL, install)]:
            assert call(method, {**params, "pythonEnvironment": SPEC}) == {
                "status": "environment-missing", "provider": None}
            call(method, {**params, "releaseId": "0" * 64}, -32016)
        (retained(tmp_path, app) / "src/app.py").write_bytes(b"changed")
        call(INSTALL, install, -32016)
        assert not (tmp_path / ".jetanvil" / "tools").exists()
        assert wheel.exists()


def test_probe_and_install_preserve_a_running_application(tmp_path):
    app = launch(tmp_path)
    _, bundle = fixture(tmp_path)
    with session(tmp_path) as active, session(tmp_path, bundle) as check:
        process = active("process.start", app)
        read(active, process, b"ready")
        active(INSPECT, app, -32017)
        assert check(INSPECT, app)["status"] == "missing"
        assert check(INSTALL, {**app, "source": "wheelhouse"}) == READY
        read(active, process, b"received still-running", send=b"still-running\n")
        stop(active, process)


def test_disconnected_install_does_not_publish_private_debugpy(tmp_path):
    app = launch(tmp_path)
    wheel, bundle = fixture(tmp_path, "import time; time.sleep(0.5)\n")
    with subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP], cwd=tmp_path,
                          env={"HOME": str(tmp_path), "PATH": ""}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            child.stdin.write(json.dumps(bundle).encode() + b"\n" + INIT + b"\n")
            child.stdin.write(request(1, INSTALL, **app, source="wheelhouse") + b"\n")
            child.stdin.flush()
            deadline = time.monotonic() + 4
            while not list(tmp_path.glob(".jetanvil-debugpy-*")):
                assert time.monotonic() < deadline
                time.sleep(0.01)
            child.stdin.close()
            assert child.wait(timeout=3) == 0 and not child.stderr.read()
            assert not list(tmp_path.glob(".jetanvil-debugpy-*"))
            assert not (tmp_path / ".jetanvil" / "tools" / wheel.name).exists()
        finally:
            if child.poll() is None:
                child.kill()


def test_offline_install_verifies_archive_before_extraction_and_import_before_commit(tmp_path):
    app = launch(tmp_path)
    wheel, bundle = fixture(tmp_path, "raise ImportError('unavailable')\n")
    install = {**app, "source": "wheelhouse"}
    cache = tmp_path / ".jetanvil" / "tools" / wheel.name
    with session(tmp_path, bundle) as call:
        call(INSTALL, install, -32064)
        assert not cache.exists() and not list(tmp_path.glob(".jetanvil-debugpy-*"))
        other = wheel.rename(tmp_path / "other")
        call(INSTALL, install, -32062)
        wheel.symlink_to(other)
        call(INSTALL, install, -32062)
        wheel.unlink()
        wheel.write_bytes(b"x" * other.stat().st_size)
        call(INSTALL, install, -32062)
        cache.symlink_to(other)
        call(INSTALL, install, -32064)
        assert cache.is_symlink() and not list(tmp_path.glob(".jetanvil-debugpy-*"))


def test_download_enforces_pin_and_does_not_follow_redirects(monkeypatch):
    body = b"fixture"
    monkeypatch.setattr(runner, "DEBUGPY_SHA256", hashlib.sha256(body).hexdigest())
    monkeypatch.setattr(runner, "DEBUGPY_BYTES", len(body))
    calls = []

    class Connection:
        def __init__(self, host, timeout):
            assert host == "files.pythonhosted.org" and 0 < timeout <= 15

        def request(self, method, path):
            calls.append((method, path))

        def getresponse(self):
            return response

        def close(self):
            self.closed = True

    monkeypatch.setattr(client, "HTTPSConnection", Connection)
    for code, length, raw in [(302, 7, body), (200, 10**9, body), (200, 7, b"invalid"),
                              (200, 7, b"short"), (200, 7, body)]:
        response = io.BytesIO(raw)
        response.status, response.length = code, length
        if (code, length, raw) == (200, 7, body):
            assert runner.debugpy_download() == body
        else:
            with pytest.raises(runner.DebugAdapterError) as error:
                runner.debugpy_download()
            assert error.value.code == -32063
    assert calls == [("GET", runner.DEBUGPY_PATH)] * 5


def test_read_only_standalone_runner_never_exposes_installation(tmp_path):
    _, probe, install = run(tmp_path, INIT, request(1, INSPECT), request(2, INSTALL))
    assert probe["error"]["code"] == install["error"]["code"] == -32601
