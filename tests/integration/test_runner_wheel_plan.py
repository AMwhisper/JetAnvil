"""Exercise wheel plans across real SSH Runner lifetimes, using only local fixture archives."""

import fcntl
import os
import subprocess
import time
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile

import pytest

from fixture_wheel import wheel
from test_runner import INIT, request
from test_runner_artifacts import session
from test_runner_environment import INSPECT, INSTALL, REQUEST
from test_runner_project import SECOND
from test_runner_workspace import BOOTSTRAP, BUNDLE, packed

PREPARE = "environment.prepare"


def archive(path):
    name, version = path.name.split("-")[:2]
    return {"name": name.replace("_", "-"), "version": version, "filename": path.name,
            "sha256": sha256(path.read_bytes()).hexdigest(), "size": path.stat().st_size, "url": ""}


def expanded(path):
    with ZipFile(path) as bundle:
        return sum(item.file_size for item in bundle.infolist())


def pair(home):
    return [wheel(home, requires="helper-pkg>=1"), wheel(home, "helper_pkg")]


def plan(call, paths):
    wheels = [archive(p) for p in paths]
    packages = [{k: w[k] for k in ("name", "version", "sha256")} for w in wheels]
    lock = {"pythonVersion": call(INSPECT, REQUEST)["pythonVersion"],
            "platform": "linux-" + os.uname().machine, "packages": packages}
    return {"request": {**REQUEST, "lock": lock}, "wheels": wheels}


def test_preview_resolves_transitive_wheels_without_installing_or_changing_pins(tmp_path):
    files = pair(tmp_path)
    with session(tmp_path) as call:
        first = plan(call, files)
        newer = wheel(tmp_path, "helper_pkg", version="2.0")
        # Even a different build of the same version is not the pinned archive.
        build = files[1].with_name("helper_pkg-1.0-1-py3-none-any.whl")
        build.write_bytes(files[1].read_bytes())
        with ZipFile(build, "a") as bundle:
            bundle.comment = b"second build"
        before = {p: p.read_bytes() if p.is_file() else None for p in tmp_path.rglob("*")}
        for target, paths in [(REQUEST, [files[0], newer]), (first["request"], files)]:
            result = call(PREPARE, {"action": "preview", "request": target})
            assert result["wheels"] == [archive(p) for p in paths]
            assert result["freeBytes"] > 0
            assert result["expandedBytes"] == sum(map(expanded, paths))
        impossible = {**REQUEST, "requirements": ["demo-pkg", "helper-pkg<1"]}
        call(PREPARE, {"action": "preview", "request": impossible}, -32021)
        assert {p: p.read_bytes() if p.is_file() else None for p in tmp_path.rglob("*")} == before


def test_resume_and_install_after_losing_the_channel_and_the_source(tmp_path):
    paths = pair(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, paths)
        fetch = {"action": "fetch", **approved}
        install = {"action": "install", **approved, "imports": ["demo_pkg", "helper_pkg"]}
        reuse_only = {**install, "wheels": []}
        call(PREPARE, reuse_only, -32022)
        assert not (tmp_path / ".jetanvil/wheel-cache").exists()
        first = call(PREPARE, {**fetch, "index": 0})
        assert first["index"] == 0 and first["reused"] is False
        assert first["bytes"] == paths[0].stat().st_size and first["expandedBytes"] == expanded(paths[0])
        assert first["freeBytes"] > 0
        # Installation must not silently pick up the second file from the wheelhouse.
        call(PREPARE, install, -32021)
        assert call(INSPECT, approved["request"])["status"] == "missing"
    paths[0].unlink()
    with session(tmp_path) as call:
        resumed = call(PREPARE, {**fetch, "index": 0})
        assert resumed == {**first, "freeBytes": resumed["freeBytes"], "reused": True}
        other = {**approved["request"], "projectId": SECOND}
        call(PREPARE, {**fetch, "request": other, "index": 0}, -32021)
        second = call(PREPARE, {**fetch, "index": 1})
        assert second["index"] == 1 and second["reused"] is False
    paths[1].unlink()
    with session(tmp_path) as call:
        ready = call(PREPARE, install)
        assert ready["status"] == "ready" and ready["reused"] is False
        assert ready["packages"] == [{"name": "demo-pkg", "version": "1.0"},
                                     {"name": "helper-pkg", "version": "1.0"}]
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/*.whl"))
        assert call(PREPARE, reuse_only) == {**ready, "reused": True}
        # Bytecode must already be covered by the receipt before any ordinary run.
        bytecode, = Path(ready["directory"]).glob("lib/*/site-packages/demo_pkg/__pycache__/__init__.*.pyc")
        # PEP 552 flags for hash-based invalidation with source verification enabled.
        assert int.from_bytes(bytecode.read_bytes()[4:8], "little") == 3
        bytecode.write_bytes(b"x" * bytecode.stat().st_size)
        call(PREPARE, reuse_only, -32022)
        assert call(INSPECT, approved["request"])["status"] == "changed"


def test_import_failure_keeps_the_verified_environment_and_rechecks_on_reuse(tmp_path):
    path = wheel(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, [path])
        call(PREPARE, {"action": "fetch", **approved, "index": 0})
        missing = {"action": "install", **approved, "imports": ["demo_pkg", "absent_jetanvil_fixture"]}
        call(PREPARE, missing, -32072)
        ready = call(INSPECT, approved["request"])
        assert ready["status"] == "ready"
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/*.whl"))
        path.unlink()
        call(PREPARE, {**missing, "wheels": []}, -32072)
        assert call(INSPECT, approved["request"]) == ready
        retry = {**missing, "imports": ["demo_pkg"], "wheels": []}
        assert call(PREPARE, retry) == {**ready, "reused": True}


def test_cache_tampering_requires_the_approved_bytes_again(tmp_path):
    paths = pair(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, paths)
        fetch = {"action": "fetch", **approved, "index": 0}
        for i in range(2):
            call(PREPARE, {**fetch, "index": i})
        cached, = (tmp_path / ".jetanvil/wheel-cache").glob("*/" + paths[0].name)
        original = paths[0].read_bytes()
        tampered = original[:-1] + bytes([original[-1] ^ 1])
        cached.write_bytes(tampered)
        paths[0].write_bytes(tampered)
        call(PREPARE, {"action": "install", **approved, "imports": []}, -32021)
        call(PREPARE, fetch, -32021)
        assert call(INSPECT, approved["request"])["status"] == "missing"
        paths[0].write_bytes(original)
        assert call(PREPARE, fetch)["reused"] is False
        assert cached.read_bytes() == original


def test_archive_metadata_must_match_even_when_the_digest_matches(tmp_path):
    direct, helper = pair(tmp_path)
    # The wheelhouse contains a mislabeled file. Its filename and digest agree with the plan.
    direct.write_bytes(helper.read_bytes())
    with session(tmp_path) as call:
        approved = plan(call, [direct])
        call(PREPARE, {"action": "fetch", **approved, "index": 0}, -32021)
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/*.whl"))


def test_plan_requires_the_same_source_lock_and_target(tmp_path):
    files = pair(tmp_path)
    # A malformed download request must fail before any network access.
    offline = {**BUNDLE, "runner": """
import sys
def require_offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise AssertionError(event)
sys.addaudithook(require_offline)
""" + BUNDLE["runner"]}
    with session(tmp_path, offline) as call:
        approved = plan(call, files)
        target = approved["request"]
        lock = target["lock"]
        direct, helper = approved["wheels"]
        fetch = {"action": "fetch", "index": 0, **approved}
        online = {**target, "source": "pypi"}
        for bad in [
            {"request": REQUEST}, {"index": True}, {"index": 2}, {"index": -1},
            {"request": online}, {"wheels": [helper, direct]},
            {"request": {**target, "mode": "system-site"}},
            {"wheels": [{**direct, "filename": "../" + direct["filename"]}, helper]},
            {"wheels": [{**direct, "url": "https://files.pythonhosted.org/packages/x/" + direct["filename"]}, helper]},
            {"wheels": [direct, {**helper, "sha256": "0" * 64}]},
        ]:
            call(PREPARE, {**fetch, **bad}, -32602)
        call(PREPARE, {"action": "install", **approved, "imports": [f"m{i}" for i in range(65)]}, -32602)
        for module in ["../demo_pkg", "demo_pkg()", "demo_pkg\n", 1]:
            call(PREPARE, {"action": "install", **approved, "imports": [module]}, -32602)
        wrong = {**target, "lock": {**lock, "platform": "linux-other"}}
        call(PREPARE, {**fetch, "request": wrong}, -32024)
        assert not (tmp_path / ".jetanvil/wheel-cache").exists()


def test_install_verifies_dependency_closure_even_when_the_hashes_match(tmp_path):
    direct, helper = pair(tmp_path)
    extra = wheel(tmp_path, "unrelated")
    with session(tmp_path) as call:
        for files in [[direct], [direct, helper, extra]]:
            approved = plan(call, files)
            for i in range(len(files)):
                call(PREPARE, {"action": "fetch", **approved, "index": i})
            call(PREPARE, {"action": "install", **approved, "imports": []}, -32021)
            assert call(INSPECT, approved["request"])["status"] == "missing"


def test_recheck_disk_space_on_the_device_before_fetch_and_install(tmp_path):
    files = pair(tmp_path)
    full = {**BUNDLE, "runner": "import shutil\nfrom types import SimpleNamespace\n"
            "shutil.disk_usage = lambda path: SimpleNamespace(free=0)\n" + BUNDLE["runner"]}
    with session(tmp_path, full) as call:
        approved = plan(call, files)
        call(PREPARE, {"action": "fetch", **approved, "index": 0}, -32071)
    with session(tmp_path) as call:
        for i in range(len(files)):
            assert call(PREPARE, {"action": "fetch", **approved, "index": i})["reused"] is False
    with session(tmp_path, full) as call:
        call(PREPARE, {"action": "install", **approved, "imports": []}, -32071)
        assert call(INSPECT, approved["request"])["status"] == "missing"


def test_fetch_reports_installation_space_when_the_cache_is_on_a_different_disk(tmp_path):
    path = wheel(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, [path])
        fetch = {"action": "fetch", **approved, "index": 0}
        call(PREPARE, fetch)
    # A cache hit requires no space on the nearly full cache disk.
    (tmp_path / ".jetanvil/environments").mkdir(mode=0o700)
    split = {**BUNDLE, "runner": """
import os, shutil
from types import SimpleNamespace
def disk(path):
    target = os.readlink(f"/proc/self/fd/{path}") if isinstance(path, int) else str(path)
    return SimpleNamespace(free=800000000 if "/.jetanvil/environments" in target else 12)
shutil.disk_usage = disk
""" + BUNDLE["runner"]}
    with session(tmp_path, split) as call:
        result = call(PREPARE, fetch)
        assert result["reused"] is True and result["freeBytes"] == 800000000
        assert call(PREPARE, {"action": "install", **approved, "imports": ["demo_pkg"]})["status"] == "ready"


def test_disconnected_install_keeps_completed_downloads_only(tmp_path):
    files = pair(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, files)
        root = Path(call(INSPECT, approved["request"])["directory"])
        for i in range(len(files)):
            call(PREPARE, {"action": "fetch", **approved, "index": i})
    with subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP],
                          cwd=tmp_path, env={"HOME": str(tmp_path), "PATH": ""}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        try:
            child.stdin.write(packed(BUNDLE) + b"\n" + INIT + b"\n")
            child.stdin.write(request(1, PREPARE, action="install", **approved, imports=[]) + b"\n")
            child.stdin.flush()
            deadline = time.monotonic() + 5
            while not (root / "pyvenv.cfg").is_file():
                assert time.monotonic() < deadline and child.poll() is None
                time.sleep(0.005)
            child.stdin.close()
            assert child.wait(timeout=3) == 0 and not child.stderr.read()
            assert not root.exists()
        finally:
            if child.poll() is None:
                child.kill()
    with session(tmp_path) as call:
        for i in range(len(files)):
            assert call(PREPARE, {"action": "fetch", **approved, "index": i})["reused"] is True


def test_only_expired_idle_and_owned_plans_are_evicted(tmp_path):
    files = pair(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, files)
        first = {"action": "fetch", **approved, "index": 0}
        second = {**first, "request": {**approved["request"], "projectId": SECOND}}
        call(PREPARE, first)
        cache = tmp_path / ".jetanvil/wheel-cache"
        old, = cache.iterdir()
        unrelated = cache / ("a" * 64)
        unrelated.mkdir(mode=0o700)
        note = unrelated / "note.txt"
        note.write_text("unrelated")
        expired = time.time() - 8 * 86400
        for path in [old, unrelated]:
            os.utime(path, (expired, expired))
        fd = os.open(old, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            assert call(PREPARE, second)["reused"] is False
            assert (old / files[0].name).read_bytes() == files[0].read_bytes()
        finally:
            os.close(fd)
        assert call(PREPARE, {**second, "index": 1})["reused"] is False
        assert not old.exists()
        assert note.read_text() == "unrelated"


def test_pypi_only_fetches_the_selected_archive_and_retries_incomplete_files(tmp_path):
    path = wheel(tmp_path)
    path.rename(tmp_path / path.name)
    local = tmp_path / path.name
    # Stand in for the HTTPS peer. DNS and the network are never contacted.
    peer = """
import io, os
from http import client
from pathlib import Path

class Peer:
    def __init__(self, host, timeout):
        assert host == "files.pythonhosted.org" and timeout > 0

    def request(self, method, path):
        name = os.path.basename(path)
        assert method == "GET" and path == "/packages/aa/bb/" + name
        self.root = Path(os.environ["HOME"])
        self.data = (self.root / name).read_bytes()

    def getresponse(self):
        marker = self.root / "response"
        mode = marker.read_text()
        marker.unlink()
        stream = io.BytesIO(self.data[:-1] if mode == "incomplete" else self.data)
        stream.length = None
        stream.status = 302 if mode == "redirect" else 200
        return stream

    def close(self):
        pass

client.HTTPSConnection = Peer
"""
    with session(tmp_path, {**BUNDLE, "runner": peer + BUNDLE["runner"]}) as call:
        approved = plan(call, [local])
        target = {**approved["request"], "source": "pypi"}
        entry, = approved["wheels"]
        del entry["size"]
        url = "https://files.pythonhosted.org/packages/aa/bb/" + local.name
        fetch = {"action": "fetch", "request": target, "index": 0}
        for bad in [url.replace("https:", "http:"), url.replace(".org/", ".org.invalid/"),
                    url.replace("/bb/", "/../"), url + "?different", url.replace("1.0", "2.0")]:
            call(PREPARE, {**fetch, "wheels": [{**entry, "url": bad}]}, -32602)
        fetch["wheels"] = [{**entry, "url": url}]
        marker = tmp_path / "response"
        cache = tmp_path / ".jetanvil/wheel-cache"
        for mode in ["incomplete", "redirect"]:
            marker.write_text(mode)
            call(PREPARE, fetch, -32021)
            assert not marker.exists()
            assert not list(cache.glob("*/*.whl")) and not list(cache.glob("*/.part-*"))
        marker.write_text("complete")
        result = call(PREPARE, fetch)
        assert result["bytes"] == local.stat().st_size and result["reused"] is False
        assert call(PREPARE, fetch)["reused"] is True
        cached, = cache.glob("*/" + local.name)
        cached.unlink()
        cached.symlink_to(local)
        call(PREPARE, fetch, -32021)
        assert cached.is_symlink() and sha256(local.read_bytes()).hexdigest() == entry["sha256"]


def replace_member(path, member, data):
    with ZipFile(path) as bundle:
        files = {name: bundle.read(name) for name in bundle.namelist()}
    assert member in files
    files[member] = data
    with ZipFile(path, "w") as bundle:
        for name, content in files.items():
            bundle.writestr(name, content)


@pytest.mark.parametrize("legacy", [False, True])
def test_incompatible_declared_wheel_tag_rejected_before_import(tmp_path, legacy):
    path = wheel(tmp_path)
    # Its filename passes pip's compatibility check. The wheel itself declares a Python 2 tag.
    replace_member(path, "demo_pkg-1.0.dist-info/WHEEL",
                   b"Wheel-Version: 1.0\nRoot-Is-Purelib: true\nTag: py2-none-any\n")
    with session(tmp_path) as call:
        approved = plan(call, [path])
        target = approved["request"]
        if legacy:
            old = call(INSTALL, target)
            assert old["status"] == "ready"
            path.unlink()
            approved["wheels"] = []
        else:
            call(PREPARE, {"action": "fetch", **approved, "index": 0})
        call(PREPARE, {"action": "install", **approved, "imports": ["demo_pkg"]}, -32021)
        if legacy:
            assert call(INSPECT, target) == old
        else:
            assert call(INSPECT, target)["status"] == "missing"


def test_module_exiting_before_import_finishes_is_not_a_success(tmp_path):
    path = wheel(tmp_path)
    replace_member(path, "demo_pkg/__init__.py", b"raise SystemExit(0)\n")
    with session(tmp_path) as call:
        approved = plan(call, [path])
        call(PREPARE, {"action": "fetch", **approved, "index": 0})
        install = {"action": "install", **approved, "imports": ["demo_pkg"]}
        call(PREPARE, install, -32072)
        ready = call(INSPECT, approved["request"])
        assert ready["status"] == "ready"
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/*.whl"))
        call(PREPARE, {**install, "wheels": []}, -32072)
        assert call(INSPECT, approved["request"]) == ready
