"""Read-only file checks versus approved starts of real, disposable Linux binaries."""
import os
import shutil
import struct
import subprocess

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_process import START, STOP, launch, read, token


@pytest.fixture
def programs(tmp_path):
    if os.uname().machine not in runner.SYSTEM_LOADERS or not shutil.which("gcc"):
        pytest.skip("Requires a native Linux ELF compiler")
    root = tmp_path / "build"
    root.mkdir()
    (root / "lib").mkdir()
    constructor = ('#include <stdio.h>\n__attribute__((constructor)) static void record(void) {'
                   f'FILE *f = fopen("{root}/ran","w"); if (f) fclose(f);}}\n')

    def build(name, body, *flags):
        subprocess.run(["gcc", "-x", "c", "-", "-x", "none", "-o", name, *flags],
                       input=constructor + body, text=True, check=True, cwd=root)

    def library(name, *flags):
        soname = f"libja_{name}.so.1"
        build("lib/" + soname, "int value(void){return 1;}", "-shared", "-fPIC", "-Wl,-soname," + soname, *flags)
        return "lib/" + soname

    def app(name, lib, *flags):
        build(name, "int value(void); int main(void){return value();}", lib, *flags)

    leaf = library("leaf")
    app("missing", leaf)
    app("near", leaf, "-Wl,-rpath,$ORIGIN/lib")
    app("relative", leaf, "-Wl,-rpath,lib")
    app("audit", leaf, "-Wl,--audit=" + str(root / leaf))
    app("depaudit", leaf, "-Wl,-P," + str(root / leaf))
    app("other", leaf, "-Wl,--dynamic-linker=/opt/other/ld.so")
    build("lib/libja_mid.so.1", "int value(void); int mid(void){return value();}", "-shared", "-fPIC",
          "-Wl,-soname,libja_mid.so.1", leaf)
    build("indirect", "int mid(void); int main(void){return mid();}", "lib/libja_mid.so.1",
          "-Wl,-rpath,$ORIGIN/lib", "-Wl,--allow-shlib-undefined")
    for version in ("NEW_2", "OLD_1"):
        (root / "v.map").write_text(version + " { global: value; };")
        dep = library("version", "-Wl,--version-script=v.map")
        if version == "NEW_2":
            app("old", dep, "-Wl,-rpath,$ORIGIN/lib")
    return root


def test_lookup_matches_cwd_origin_and_ros_without_starting(programs, monkeypatch):
    root = programs
    monkeypatch.setenv("LD_LIBRARY_PATH", str(root / "lib"))
    monkeypatch.setenv("LD_PRELOAD", str(root / "lib/libja_leaf.so.1"))
    cwd = os.open(root, runner.DIR_FLAGS)
    try:
        def check(name, launch=True, search=None):
            return runner.library_report(root / name, cwd, search or {}, launch=launch)

        missing = {"missing": ["libja_leaf.so.1"], "versions": [], "packages": []}
        for launch_check in (False, True):
            assert check("missing", launch_check) == missing
            assert check("near", launch_check) is None
            assert check("relative", launch_check) is None
            assert check("missing", launch_check, {"LD_LIBRARY_PATH": "lib"}) is None
        assert check("indirect", False) is None
        assert check("indirect") == missing
        assert check("old", False) is None
        assert check("old") == {"missing": [], "versions": ["NEW_2"], "packages": []}
        monkeypatch.setattr(runner, "query", lambda *_a, **_k: pytest.fail("must not invoke a tool"))
        raw = (root / "missing").read_bytes()
        (root / "cut").write_bytes(raw[:700])
        (root / "foreign").write_bytes(raw[:18] + b"\x03\x00" + raw[20:])
        (root / "script").write_text("#!/bin/sh\nexit 1\n")
        (root / "link").symlink_to(root / "missing")
        for name in ("other", "cut", "foreign", "script", "link", "audit", "depaudit"):
            assert check(name) is None
        assert not (root / "ran").exists()
    finally:
        os.close(cwd)


def test_release_rpc_while_an_old_process_holds_the_lock(programs, tmp_path):
    previous = launch(tmp_path)
    with session(tmp_path) as running, session(tmp_path) as inspect:
        handle = running(START, previous)
        read(running, handle, b"ready")
        try:
            request = launch(tmp_path, {"bin/program": (programs / "missing").read_bytes()}, entry="bin/program")
            request["runtime"]["type"] = "binary"
            method = "project.libraries"
            for check in ("files", "launch"):
                assert inspect(method, {"request": request, "check": check})["missing"] == ["libja_leaf.so.1"]
            inspect(method, {"request": previous, "check": "files"}, -32602)
            inspect(method, {"request": request, "check": "start"}, -32602)
            inspect(method, {"request": dict(request, releaseId=previous["releaseId"]), "check": "launch"}, -32025)
            assert not (programs / "ran").exists()
            read(running, handle, b"received still", b"still\n")
        finally:
            running(STOP, token(handle))


def test_jsoncpp_suggestions_require_local_apt_evidence(programs, monkeypatch):
    monkeypatch.setattr(runner, "launch_libraries", lambda *_: (["libjsoncpp.so.99", "libbad\nvalue", "--flag"], []))
    cwd = os.open(programs, runner.DIR_FLAGS)
    try:
        for candidate in (None, "99.0"):
            monkeypatch.setattr(runner, "apt_candidates", lambda *_: {"libjsoncpp99": candidate})
            report = runner.library_report(programs / "near", cwd, {}, launch=True)
            assert report == {"missing": ["libjsoncpp.so.99"], "versions": [],
                              "packages": ["libjsoncpp99"] if candidate else []}
    finally:
        os.close(cwd)


def test_large_string_table_reads_only_the_needed_name(tmp_path, monkeypatch):
    path = tmp_path / "headers"
    loader = b"/lib64/ld-linux-x86-64.so.2\0"
    table = 8 * 1024 * 1024
    soname = b"libja.so.1\0"
    with path.open("wb") as f:
        f.write(b"\x7fELF\x02\x01\x01".ljust(16, b"\0") + struct.pack("<HH", 3, 62))
        f.seek(32)
        f.write(struct.pack("<Q", 64))
        f.seek(54)
        f.write(struct.pack("<HH", 56, 3))
        f.seek(64)
        for kind, offset, size in ((1, 0, table + 1024), (2, 256, 64), (3, 512, len(loader))):
            f.write(struct.pack("<IIQQQQQQ", kind, 0, offset, offset, 0, size, size, 1))
        f.seek(256)
        for tag, value in ((1, table - len(soname)), (5, 1024), (10, table), (0, 0)):
            f.write(struct.pack("<qQ", tag, value))
        f.seek(512)
        f.write(loader)
        f.seek(1024 + table - len(soname))
        f.write(soname)
    pread = os.pread
    sizes = []

    def record(fd, length, offset):
        sizes.append(length)
        return pread(fd, length, offset)

    monkeypatch.setattr(os, "pread", record)
    with path.open("rb") as f:
        assert runner.binary_headers(f.fileno(), 62, loader[:-1].decode()) == (["libja.so.1"], None)
    assert sum(sizes) < 1024
