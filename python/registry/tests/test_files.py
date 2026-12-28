"""Exercise the static inspector on a synthetic, locally built ARM64 DEB."""

import hashlib
import subprocess
from struct import pack

import pytest

from jetanvil_registry.enrichment.files import inspect_deb


def _example_elf(machine=183):
    # A tiny ELF64 fixture with PT_LOAD, PT_DYNAMIC and no executable code.
    strings = b"\0libexample.so.3\0libfixture.so.1\0--fp16\0--onnx\0--saveEngineExtra\0"
    offset = 64 + 56 * 2
    tags = [(5, offset + 16 * 5), (10, len(strings)), (14, 1),
            (1, strings.index(b"libfixture")), (0, 0)]
    dynamic = b"".join(pack("<QQ", tag, value) for tag, value in tags)
    size = offset + len(dynamic) + len(strings)
    header = pack("<16sHHIQQQIHHHHHH", b"\x7fELF\x02\x01\x01", 3, machine, 1,
                  0, 64, 0, 0, 64, 56, 2, 0, 0, 0)
    load = pack("<IIQQQQQQ", 1, 4, 0, 0, 0, size, size, 4096)
    segment = pack("<IIQQQQQQ", 2, 4, offset, offset, offset, len(dynamic), len(dynamic), 8)
    return header + load + segment + dynamic + strings


@pytest.fixture(scope="module")
def package(tmp_path_factory):
    directory = tmp_path_factory.mktemp("deb")
    root = directory / "example"
    (root / "DEBIAN").mkdir(parents=True)
    (root / "DEBIAN/control").write_text(
        "Package: example\nVersion: 2:1.0+b1\nArchitecture: arm64\n"
        "Maintainer: Example <test@example.org>\nDescription: Test only\n"
    )
    lib = root / "lib"
    lib.mkdir()
    (lib / "libexample.so.3.0").write_bytes(_example_elf())
    (lib / "libexample.so.3").symlink_to("libexample.so.3.0")
    (lib / "libexample.so").symlink_to("/lib/libexample.so.3")
    (lib / "loop").symlink_to("loop")
    (lib / "external").symlink_to("/bin/sh")
    (lib / "other").write_bytes(_example_elf(machine=62))
    (lib / "text").write_text("plain text")
    (root / "trtexec").write_bytes(_example_elf())
    (root / "trtexec").chmod(0o755)
    path = directory / "example.deb"
    subprocess.run(["dpkg-deb", "--build", root, path], check=True, capture_output=True)
    return path, {
        "Package": "example", "Architecture": "arm64", "Version": "2:1.0+b1",
        "Filename": "pool/example.deb", "Size": str(path.stat().st_size),
        "SHA256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def test_package_local_links_and_static_options(package):
    library, executable = inspect_deb(*package, ["/lib/libexample.so", "/trtexec"])
    assert library == {
        "path": "/lib/libexample.so", "member": "/lib/libexample.so.3.0",
        "sha256": hashlib.sha256(_example_elf()).hexdigest(),
        "sizeBytes": len(_example_elf()), "executable": False,
        "machine": "AArch64", "needed": ["libfixture.so.1"], "soname": "libexample.so.3",
    }
    assert executable["executable"]
    assert executable["embeddedOptions"] == ["--onnx", "--fp16"]


@pytest.mark.parametrize("key,bad,error", [
    ("Size", "1", "size"), ("SHA256", "0" * 64, "SHA256"),
    ("Architecture", "amd64", "arm64"), ("Version", "1.0+b1", "Version"),
    ("Package", "unrelated", "Package"),
])
def test_archive_binding(package, key, bad, error):
    path, fields = package
    with pytest.raises(ValueError, match=error):
        inspect_deb(path, {**fields, key: bad}, ["/trtexec"])


@pytest.mark.parametrize("target,error", [
    ("lib/example", "absolute"), ("/lib/../trtexec", "absolute"),
    ("/lib/loop", "cycle"), ("/lib/missing", "missing"),
    ("/lib/external", "missing"), ("/lib", "regular"),
    ("/lib/other", "AArch64"), ("/lib/text", "ELF file"),
])
def test_reject_unusable_member(package, target, error):
    with pytest.raises(ValueError, match=error):
        inspect_deb(*package, [target])


@pytest.mark.parametrize("targets", [[], ["/trtexec", "/trtexec"]])
def test_empty_and_duplicate_requests(package, targets):
    with pytest.raises(ValueError, match="unique"):
        inspect_deb(*package, targets)
