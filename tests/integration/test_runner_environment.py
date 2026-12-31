"""Run the real SSH bundle against private homes and local, inert fixture wheels."""

import fcntl
import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

import pytest

from fixture_wheel import wheel
from test_runner import runner
from test_runner_artifacts import session
from test_runner_process import START, launch, read, stop
from test_runner_project import FIRST, SECOND
from test_runner_workspace import BOOTSTRAP, BUNDLE, DEV, INIT, packed

INSPECT = "environment.inspect"
INSTALL = "environment.install"
RESOLVE = "environment.resolve"
SPEC = {"mode": "isolated", "source": "wheelhouse", "requirements": ["demo-pkg>=1.0,<2"]}
REQUEST = {"projectId": FIRST, "environment": DEV, **SPEC}


def test_offline_install_reuse_and_inventory(tmp_path):
    with session(tmp_path) as call:
        missing = call(INSPECT, REQUEST)
        assert missing["status"] == "missing" and not missing["packages"] and not missing["reused"]
        assert not (tmp_path / ".jetanvil").exists()
        identity = {**REQUEST, "version": 1, "pythonVersion": missing["pythonVersion"]}
        fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        root = tmp_path / ".jetanvil" / "environments" / FIRST / DEV / fingerprint
        assert missing["fingerprint"] == fingerprint and missing["directory"] == str(root)
        wheel(tmp_path, requires="helper-pkg==1.0")
        wheel(tmp_path, "helper_pkg")
        ready = call(INSTALL, REQUEST)
        assert ready == {**missing, "status": "ready", "packages": [
            {"name": "demo-pkg", "version": "1.0"}, {"name": "helper-pkg", "version": "1.0"}]}
        assert call(INSPECT, REQUEST) == ready
        assert call(INSTALL, {**REQUEST, "requirements": SPEC["requirements"] * 2}) == {**ready, "reused": True}


def test_multi_project_isolation_failure_and_launch(tmp_path):
    script = b"""import os, sys, demo_pkg
print("APP", demo_pkg.version, sys.prefix == os.environ["VIRTUAL_ENV"], sys.executable)
input()
"""
    first = launch(tmp_path, {"src/app.py": script})
    second = launch(tmp_path, {"src/app.py": script}, project=SECOND)
    first["pythonEnvironment"] = SPEC
    other = {**SPEC, "requirements": ["demo-pkg==2.0"], "mode": "system-site"}
    second["pythonEnvironment"] = other
    wheel(tmp_path)
    wheel(tmp_path, version="2.0")
    with session(tmp_path) as call:
        call(START, first, -32022)
        ready = call(INSTALL, REQUEST)
        ready2 = call(INSTALL, {**REQUEST, **other, "projectId": SECOND})
        assert ready["directory"] != ready2["directory"]
        assert "include-system-site-packages = false" in (Path(ready["directory"]) / "pyvenv.cfg").read_text()
        assert "include-system-site-packages = true" in (Path(ready2["directory"]) / "pyvenv.cfg").read_text()
        impossible = {**REQUEST, "requirements": ["demo-pkg==1.0", "demo-pkg==2.0"]}
        call(INSTALL, impossible, -32021)
        assert call(INSPECT, impossible)["status"] == "missing"
        assert call(INSPECT, REQUEST) == ready
    with session(tmp_path) as a, session(tmp_path) as b:
        start_a = a(START, first)
        start_b = b(START, second)
        for call, start, state, version in [(a, start_a, ready, "1.0"), (b, start_b, ready2, "2.0")]:
            result, _ = read(call, start, f"APP {version} True {state['directory']}/bin/python".encode())
            assert result["status"] == "running"
        for call, start in [(a, start_a), (b, start_b)]:
            result, _ = read(call, start, send=b"\n")
            assert result["exitCode"] == 0
    with session(tmp_path) as call:
        start = call(START, {**first, "mode": "debug"})
        read(call, start, b"(Pdb)")
        result, output = read(call, start, b"(Pdb)", b"p __import__('sys').prefix\n")
        assert ready["directory"].encode() in output
        stop(call, start)
    with session(tmp_path) as call:
        shell = {**second, "mode": "shell"}
        del shell["runtime"]
        start = call(START, shell)
        commands = b"command -v python\npython -c 'import demo_pkg; print(demo_pkg.version)'\nexit\n"
        result, output = read(call, start, send=commands)
        assert f"{ready2['directory']}/bin/python".encode() in output and b"2.0\r\n" in output
    with session(tmp_path) as call:
        assert call(INSPECT, REQUEST) == ready
        main = next(Path(ready["directory"]).glob("lib/*/site-packages/demo_pkg/__init__.py"))
        main.write_text("version = '9.9'\n")
        changed = call(INSPECT, REQUEST)
        assert changed == {**ready, "status": "changed", "packages": []}
        call(START, first, -32022)
        call(INSTALL, REQUEST, -32022)
        assert main.read_text() == "version = '9.9'\n"


def test_an_unchanged_environment_is_read_only_once(tmp_path, monkeypatch):
    wheel(tmp_path)
    with session(tmp_path) as call:
        root = Path(call(INSTALL, REQUEST)["directory"])
        time.sleep(.15)
        ready = call(INSPECT, REQUEST)
    stamp = root / runner.ENV_STAMP
    assert ready["status"] == "ready" and stamp.stat().st_mode & 0o777 == 0o600
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(runner, "environment_guard", lambda install: lambda: None)
    project = {"projectId": FIRST, "environment": DEV}
    read = runner.environment_receipt
    calls = []

    def receipt(*args):
        calls.append(1)
        return read(*args)

    monkeypatch.setattr(runner, "environment_receipt", receipt)
    status = lambda: runner.python_environment(project, SPEC)["status"]
    assert runner.python_environment(project, SPEC) == ready and not calls
    main = next(root.glob("lib/*/site-packages/demo_pkg/__init__.py"))
    data, info = main.read_bytes(), main.stat()

    # The same size and the old time of modification do not hide a change.
    main.write_bytes(data.replace(b"1.0", b"6.6"))
    os.utime(main, ns=(info.st_atime_ns, info.st_mtime_ns))
    assert main.stat().st_size == info.st_size and main.stat().st_mtime_ns == info.st_mtime_ns
    assert status() == "changed" and len(calls) == 1
    # The content is right again, but only reading it can tell.
    main.write_bytes(data)
    time.sleep(.15)
    assert status() == "ready" and len(calls) == 2
    assert status() == "ready" and len(calls) == 2

    # Byte code that Python would prefer to the source counts as a change, too.
    cache = main.parent / "__pycache__"
    cache.mkdir(mode=0o700)
    (cache / "x.pyc").write_bytes(b"x")
    assert status() == "changed" and len(calls) == 3
    (cache / "x.pyc").unlink()
    cache.rmdir()
    time.sleep(.15)
    assert status() == "ready" and len(calls) == 4

    # A stamp is only a note. Without a valid one, everything is read.
    for broken in (b"", b"{}", b"x" * 5000):
        stamp.write_bytes(broken)
        assert status() == "ready"
    assert len(calls) == 7
    stamp.unlink()
    stamp.symlink_to(root / runner.ENV_RECEIPT)
    assert status() == "ready" and len(calls) == 8 and not stamp.is_symlink()

    # The receipt itself is part of the stamp.
    receipt = root / runner.ENV_RECEIPT
    receipt.write_bytes(receipt.read_bytes().replace(b'"version":"1.0"', b'"version":"1.1"'))
    assert status() == "changed"


def test_a_file_that_changed_just_now_is_read_again(tmp_path, monkeypatch):
    wheel(tmp_path)
    with session(tmp_path) as call:
        root = Path(call(INSTALL, REQUEST)["directory"])
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(runner, "environment_guard", lambda install: lambda: None)
    (root / runner.ENV_STAMP).unlink(missing_ok=True)
    project = {"projectId": FIRST, "environment": DEV}
    os.chmod(root / "pyvenv.cfg", 0o600)
    assert runner.python_environment(project, SPEC)["status"] == "ready"
    assert not (root / runner.ENV_STAMP).exists()
    time.sleep(.15)
    assert runner.python_environment(project, SPEC)["status"] == "ready"
    assert (root / runner.ENV_STAMP).exists()


def test_closed_spec_and_source(tmp_path):
    request = launch(tmp_path)
    with session(tmp_path) as call:
        for malformed in [
            {"projectId": "unknown"}, {"environment": "../test"}, {"directory": "arbitrary"},
            {"mode": "unrestricted"}, {"source": "https://mirror.example.org"},
            {"requirements": []}, {"requirements": ["x"] * 129}, {"requirements": [1]},
            *({"requirements": [r]} for r in ("--pre", "Name", "test_x", "x==*", "x!=1", "x[extra]",
                                              "test @ file:///tmp/a", "./wheel", "x==3\n", "x" * 257)),
        ]:
            call(INSTALL, {**REQUEST, **malformed}, -32602)
        call(START, {**request, "pythonEnvironment": {"directory": "/tmp"}}, -32018)
        call(START, {**request, "pythonEnvironment": SPEC, "runtime": {**request["runtime"], "type": "binary"}}, -32018)
        call(START, {**request, "runtime": {**request["runtime"], "env": {"VIRTUAL_ENV": "/tmp"}}}, -32018)
        root = call(INSPECT, REQUEST)["directory"]
        for override in ({"projectId": SECOND}, {"environment": "dev"}, {"mode": "system-site"},
                         {"source": "pypi"}, {"requirements": ["demo-pkg==2.0"]}):
            assert call(INSPECT, {**REQUEST, **override})["directory"] != root
        call(INSTALL, REQUEST, -32021)
        assert call(INSPECT, REQUEST)["status"] == "missing"


def test_links_and_busy_directory(tmp_path):
    path = wheel(tmp_path)
    with session(tmp_path) as call:
        root = Path(call(INSPECT, REQUEST)["directory"])
        alias = tmp_path / "outside"
        alias.mkdir(mode=0o700)
        # Create the private hierarchy using a failed installation.
        actual = path.rename(alias / path.name)
        path.symlink_to(actual)
        call(INSTALL, REQUEST, -32021)
        assert not root.exists()
        parent = os.open(root.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(parent, fcntl.LOCK_EX)
            call(INSPECT, REQUEST, -32023)
            call(INSTALL, REQUEST, -32023)
        finally:
            os.close(parent)
        root.symlink_to(alias)
        call(INSPECT, REQUEST, -32022)
        call(INSTALL, REQUEST, -32022)
        assert list(alias.iterdir()) == [actual]


def test_offline_transitive_direct_reference_is_rejected(tmp_path):
    local = wheel(tmp_path, name="other")
    outside = local.rename(tmp_path / local.name)
    wheel(tmp_path, requires=f"other @ {outside.as_uri()}")
    with session(tmp_path) as call:
        call(INSTALL, REQUEST, -32021)
        assert call(INSPECT, REQUEST)["status"] == "missing"


@pytest.mark.parametrize("operation", [INSTALL, RESOLVE])
def test_shutdown_removes_only_incomplete_work(tmp_path, operation):
    wheel(tmp_path)
    with session(tmp_path) as call:
        root = Path(call(INSPECT, REQUEST)["directory"])
    pattern = str(root.relative_to(tmp_path)) if operation == INSTALL else ".jetanvil-resolve-*"
    with subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP], cwd=tmp_path,
                          env={"HOME": str(tmp_path), "PATH": ""}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            child.stdin.write(packed(BUNDLE) + b"\n")
            for rid, (method, params) in enumerate((INIT, (operation, REQUEST))):
                rpc = {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}
                child.stdin.write(json.dumps(rpc).encode() + b"\n")
            child.stdin.flush()
            deadline = time.monotonic() + 4
            while not list(tmp_path.glob(pattern + "/pyvenv.cfg")) and time.monotonic() < deadline:
                time.sleep(0.005)
            assert list(tmp_path.glob(pattern + "/pyvenv.cfg"))
            child.stdin.close()
            assert child.wait(timeout=2) == 0 and not child.stderr.read()
            assert not list(tmp_path.glob(pattern))
        finally:
            if child.poll() is None:
                child.kill()


def test_pypi_download_policy_without_network(tmp_path):
    """Exercise the transport hook on the installed pip, replacing the network send with a sentinel."""
    from test_runner import runner

    (tmp_path / "bin").mkdir()
    python = tmp_path / "bin" / "python"
    python.symlink_to("/usr/bin/python3")
    probe = """
from types import SimpleNamespace
from pip._internal.cli import main
from pip._internal.network.session import PipSession

PipSession.send = lambda *args, **kwargs: True
def test_destinations(args):
    for url in ("https://pypi.org/simple/pkg/", "https://files.pythonhosted.org/packages/pkg.whl"):
        assert PipSession.send(None, SimpleNamespace(url=url), verify=True)
    for url, verify in [
        ("http://pypi.org/simple/pkg/", True),
        ("https://pypi.org/simple/pkg/", False),
        ("https://pypi.org.redirect.invalid/simple/pkg/", True),
        ("https://pypi.org@redirect.invalid/simple/pkg/", True),
        ("https://files.pythonhosted.org/other/pkg.whl", True),
        ("file:///tmp/pkg.whl", True),
    ]:
        try:
            PipSession.send(None, SimpleNamespace(url=url), verify=verify)
        except ValueError:
            continue
        raise AssertionError(url)
    return 0
main.main = test_destinations
"""
    subprocess.run([str(python), "-I", "-B", "-c", probe + runner.PIP_BOOTSTRAP, str(tmp_path), "pypi"],
                   cwd=tmp_path, env={"HOME": str(tmp_path), "PATH": ""}, timeout=5, check=True)
