"""Exercise retry boundaries and cleanup over the real Runner pipes with an offline HTTPS peer."""

import subprocess
import time
from zipfile import ZipFile

import pytest

from fixture_wheel import wheel
from test_runner import INIT, request
from test_runner_artifacts import session
from test_runner_wheel_plan import PREPARE, plan
from test_runner_workspace import BOOTSTRAP, BUNDLE, packed


PEER = """
import errno, io, os, ssl
from http import client
from pathlib import Path

class Peer:
    def __init__(self, host, timeout):
        assert host == "files.pythonhosted.org"

    def request(self, method, path):
        home = Path(os.environ["HOME"])
        self.data = (home / ".jetanvil/wheels" / os.path.basename(path)).read_bytes()
        attempts = home / "attempts"
        choices = (home / "replies").read_text().split()
        index = attempts.stat().st_size if attempts.exists() else 0
        self.mode = choices[min(index, len(choices) - 1)]
        with attempts.open("ab") as f:
            f.write(b"x")
        if self.mode == "certificate":
            raise ssl.SSLCertVerificationError("test certificate")
        if self.mode == "timeout":
            raise TimeoutError
        if self.mode == "space":
            raise OSError(errno.ENOSPC, "full")

    def getresponse(self):
        stream = io.BytesIO(self.data[:-1] + b"!" if self.mode == "digest" else self.data)
        stream.status = int(self.mode) if self.mode.isdigit() else 200
        # A fixed-size http.client read can return a normal EOF on a broken TLS connection.
        if self.mode in ("early-eof", "no-length"):
            stream.truncate(len(self.data) // 2)
        stream.length = None if self.mode == "no-length" else len(self.data)
        if self.mode == "reset":
            def read(limit):
                if stream.tell():
                    raise ConnectionResetError
                return io.BytesIO.read(stream, 10)
            stream.read = read
        return stream

    def close(self):
        pass

client.HTTPSConnection = Peer
"""
FAKE_PEER = {**BUNDLE, "runner": PEER + BUNDLE["runner"]}


def remote_fetch(call, *paths):
    approved = plan(call, paths)
    approved["request"]["source"] = "pypi"
    for item in approved["wheels"]:
        item["url"] = "https://files.pythonhosted.org/packages/aa/bb/" + item["filename"]
    return {"action": "fetch", "index": 0, **approved}


def limited_cache(free):
    # The cache is on a separate, constrained volume. The environment has ample space.
    disk = """
import shutil
from types import SimpleNamespace
def disk_usage(path):
    target = os.readlink(f"/proc/self/fd/{path}") if isinstance(path, int) else str(path)
    return SimpleNamespace(free=cache_free if "/.jetanvil/wheel-cache/" in target else 10**10)
shutil.disk_usage = disk_usage
"""
    return {**BUNDLE, "runner": PEER + f"cache_free = {free}\n" + disk + BUNDLE["runner"]}


def test_download_budget_checks_all_known_sizes_before_contacting_the_peer(tmp_path):
    first = wheel(tmp_path, requires="helper-pkg")
    second = wheel(tmp_path, "helper_pkg")
    (tmp_path / "replies").write_text("200")
    free = first.stat().st_size + second.stat().st_size - 1
    with session(tmp_path, limited_cache(free)) as call:
        fetch = remote_fetch(call, first, second)
        call(PREPARE, fetch, -32071)
        assert not (tmp_path / "attempts").exists()
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/*.whl"))


def test_resume_excludes_complete_files_but_still_checks_their_hash(tmp_path):
    first = wheel(tmp_path, requires="helper-pkg")
    second = wheel(tmp_path, "helper_pkg")
    with ZipFile(first, "a") as archive:
        archive.comment = b"x" * 4096
    (tmp_path / "replies").write_text("200")
    with session(tmp_path, FAKE_PEER) as call:
        fetch = remote_fetch(call, first, second)
        assert not call(PREPARE, fetch)["reused"]
    with session(tmp_path, limited_cache(second.stat().st_size)) as call:
        assert call(PREPARE, fetch)["reused"]
        assert not call(PREPARE, {**fetch, "index": 1})["reused"]
        cached, = (tmp_path / ".jetanvil/wheel-cache").glob("*/" + first.name)
        cached.write_bytes(first.read_bytes()[:-1] + b"!")
        call(PREPARE, fetch, -32071)
        assert (tmp_path / "attempts").stat().st_size == 2


def test_unknown_download_size_is_checked_when_the_server_reports_it(tmp_path):
    first = wheel(tmp_path, requires="helper-pkg")
    second = wheel(tmp_path, "helper_pkg")
    with ZipFile(second, "a") as archive:
        archive.comment = b"x" * 4096
    (tmp_path / "replies").write_text("200")
    with session(tmp_path, limited_cache(first.stat().st_size)) as call:
        fetch = remote_fetch(call, first, second)
        del fetch["wheels"][1]["size"]
        assert not call(PREPARE, fetch)["reused"]
        call(PREPARE, {**fetch, "index": 1}, -32071)
        assert (tmp_path / "attempts").stat().st_size == 2
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/" + second.name))


@pytest.mark.parametrize(("replies", "attempts", "failure"), [
    ("reset 503 200", 3, None),
    ("early-eof 200", 2, None),
    ("no-length 200", 2, None),
    ("early-eof", 3, -32021),
    ("timeout timeout timeout 200", 3, -32021),
    ("certificate", 1, -32021),
    ("302", 1, -32021),
    ("404", 1, -32021),
    ("digest", 1, -32021),
    ("space", 1, -32071),
])
def test_fetch_retries_only_transient_errors(tmp_path, replies, attempts, failure):
    path = wheel(tmp_path)
    (tmp_path / "replies").write_text(replies)
    with session(tmp_path, FAKE_PEER) as call:
        result = call(PREPARE, remote_fetch(call, path), failure)
        assert (tmp_path / "attempts").stat().st_size == attempts
        cache = tmp_path / ".jetanvil/wheel-cache"
        assert not list(cache.glob("*/.part-*"))
        if failure:
            assert not list(cache.glob("*/*.whl"))
        else:
            assert result["bytes"] == path.stat().st_size
            saved, = cache.glob("*/*.whl")
            assert saved.read_bytes() == path.read_bytes()


def test_retry_backoff_heeds_channel_closure(tmp_path):
    with session(tmp_path) as call:
        fetch = remote_fetch(call, wheel(tmp_path))
    (tmp_path / "replies").write_text("reset")
    with subprocess.Popen(["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", BOOTSTRAP],
                          cwd=tmp_path, env={"HOME": str(tmp_path), "PATH": ""}, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE) as child:
        child.stdin.write(packed(FAKE_PEER) + b"\n" + INIT + b"\n" + request(1, PREPARE, **fetch) + b"\n")
        child.stdin.flush()
        deadline = time.monotonic() + 5
        while not (tmp_path / "attempts").exists():
            assert time.monotonic() < deadline and child.poll() is None
            time.sleep(0.005)
        child.stdin.close()
        assert child.wait(timeout=3) == 0 and not child.stderr.read()
        assert (tmp_path / "attempts").stat().st_size == 1
        assert not list((tmp_path / ".jetanvil/wheel-cache").glob("*/.part-*"))


def test_unknown_content_blocks_cleanup_until_a_safe_reuse(tmp_path):
    path = wheel(tmp_path)
    with session(tmp_path) as call:
        approved = plan(call, [path])
        call(PREPARE, {"action": "fetch", "index": 0, **approved})
        cache, = (tmp_path / ".jetanvil/wheel-cache").iterdir()
        extra = cache / "unrelated"
        extra.write_text("keep")
        assert not call(PREPARE, {"action": "install", **approved})["reused"]
        assert extra.read_text() == "keep"
        assert (cache / path.name).read_bytes() == path.read_bytes()
        extra.unlink()
        assert call(PREPARE, {"action": "install", **approved})["reused"]
        assert not cache.exists() and path.is_file()
