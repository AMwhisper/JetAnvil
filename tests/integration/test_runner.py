"""Exercise the standalone runner's NDJSON protocol and read-only Linux probes."""

import importlib.util
import json
import shutil
import subprocess
import sys
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace

import pytest

SOURCE = Path(__file__).resolve().parents[2] / "python/runner/runner.py"
spec = importlib.util.spec_from_file_location("jetanvil_runner", SOURCE)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def request(rid, method, **params):
    return json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}).encode()


INIT = request(0, "initialize", protocolVersion=1)
DISCOVER = request(1, "device.discover")
LOCAL = request(2, "device.inspect", deviceId="local")
SAMPLE = request(3, "device.inspect", deviceId="orin-sample")


def run(tmp_path, *frames):
    # The installed VSIX runs without access to the user's Python packages or PATH.
    script = tmp_path / "runner.py"
    shutil.copyfile(SOURCE, script)
    before = {f.name: f.read_bytes() for f in tmp_path.iterdir()}
    child = subprocess.run(
        [sys.executable, "-I", "-B", "-S", script], cwd=tmp_path,
        env={"PATH": "", "PRIVATE_MARKER": "must-not-appear"},
        input=b"\n".join(frames) + b"\n", capture_output=True, timeout=15, check=True,
    )
    assert before == {f.name: f.read_bytes() for f in tmp_path.iterdir()}
    assert not child.stderr and b"must-not-appear" not in child.stdout
    replies = list(map(json.loads, child.stdout.splitlines()))
    assert len(replies) == len(frames)
    assert all(r["jsonrpc"] == "2.0" and ("result" in r) != ("error" in r) for r in replies)
    return replies


def test_runner_handshake_and_real_workstation_inventory(tmp_path):
    (tmp_path / "catalog.json").write_text("[]")
    init, discovery, inspection, unknown = run(tmp_path, INIT, DISCOVER, LOCAL, SAMPLE)
    assert [reply["id"] for reply in (init, discovery, inspection, unknown)] == [0, 1, 2, 3]
    assert init["result"] == {"protocolVersion": 1, "runnerVersion": "0.2.55",
                              "capabilities": ["device.discover", "device.inspect"]}
    (candidate,) = discovery["result"]["devices"]
    data = inspection["result"]
    assert candidate["id"] == data["deviceId"] == "local"
    assert candidate["architecture"] == data["architecture"]
    assert data["mode"] in {"native", "container"}
    assert data["capturedAt"].endswith("Z")
    assert data["freeBytes"] >= 0 and data["memoryMiB"] > 0
    assert data["inventory"] in {"complete", "partial"}
    assert len(data["installed"]) == len({p["packageName"] for p in data["installed"]})
    assert all(p["architecture"] in (data["architecture"], "all") for p in data["installed"])
    assert "source" not in data and "engine" not in data and "target" not in data
    assert unknown["error"]["code"] == -32602
    if Path("/usr/bin/dpkg-query").exists() and Path("/var/lib/dpkg/status").is_file():
        assert any(p["packageName"] == "dpkg" for p in data["installed"])


def test_sample_is_explicit_and_cannot_replace_or_fall_back_to_local(tmp_path):
    sample = tmp_path / "orin-sample.json"
    fixture = {"deviceId": "orin-sample", "architecture": "arm64", "model": "Orin Nano 8GB"}
    sample.write_text(json.dumps(fixture))
    _, discovery, observation = run(tmp_path, INIT, DISCOVER, SAMPLE)
    assert [d["id"] for d in discovery["result"]["devices"]] == ["local", "orin-sample"]
    assert observation["result"] == fixture
    sample.write_text('{"deviceId":"local"}')
    _, rejected, discovery = run(tmp_path, INIT, SAMPLE, DISCOVER)
    assert rejected["error"]["code"] == -32603 and rejected["id"] == 3
    assert discovery["result"]["devices"][0]["id"] == "local"


def test_runner_rejects_unknown_commands_parameters_and_oversized_requests_then_recovers(tmp_path):
    bad = [
        (DISCOVER, -32001), (LOCAL, -32001),
        (request(10, "initialize", protocolVersion=2), -32002),
        (request(11, "initialize", protocolVersion=True), -32602),
        (request(True, "initialize", protocolVersion=1), -32600),
        (b"\xff", -32700), (b"{", -32700), (b"[]", -32600),
        (b'{"id":1,"id":2}', -32700), (b'{"params": NaN}', -32700),
        (b"x" * (2 * runner.MAX_REQUEST + 1), -32600),
    ]
    after = [
        (INIT, -32003), (request(12, "exec", command="id"), -32601),
        (request(13, "device.inspect", deviceId="other"), -32602),
        (request(14, "device.discover", path="/tmp"), -32602),
        (request(15, "device.inspect", deviceId="local", script="arbitrary"), -32602),
        (request(16, "workspace.status"), -32601),
        (request(17, "workspace.prepare"), -32601),
        *[(request(i, "artifact." + name), -32601)
          for i, name in enumerate(("status", "begin", "chunk", "commit", "abort"), 18)],
        *[(request(i, "engine." + name), -32601)
          for i, name in enumerate(("start", "poll", "cancel"), 23)],
        *[(request(i, "deployment." + name), -32601)
          for i, name in enumerate(("start", "poll", "cancel"), 26)],
        (request(29, "deployment.frame"), -32601),
        (request(40, "project.uninstallPreview"), -32601), (request(41, "project.uninstall"), -32601),
        *[(request(i, "video." + name), -32601)
          for i, name in enumerate(("start", "frame", "poll", "finish", "cancel", "next"), 30)],
    ]
    replies = run(tmp_path, *(r for r, _ in bad), INIT, *(r for r, _ in after), DISCOVER)
    for reply, (_, expected) in zip(replies[:len(bad)] + replies[len(bad)+1:-1], bad + after):
        assert reply["error"]["code"] == expected
    assert replies[len(bad)]["result"]["protocolVersion"] == 1
    assert replies[-1]["result"]["devices"][0]["id"] == "local"


@pytest.mark.parametrize("meta", ["6.2.1-b38", "6.2.1+b38"])
def test_inspection_collects_independent_board_package_and_file_evidence(tmp_path, monkeypatch, meta):
    files = {
        "/etc/nv_tegra_release": "# R36 (release), REVISION: 4.4, GCID: 999, BOARD: generic",
        "/etc/os-release": 'PRETTY_NAME="Ubuntu 22.04 LTS"\nID=ubuntu\nVERSION_ID="22.04"',
        "/proc/meminfo": "MemTotal:       7832576 kB\nMemAvailable: 2048 kB",
        "/proc/device-tree/model": "NVIDIA Jetson Orin Nano Engineering Reference Developer Kit",
        "/proc/device-tree/compatible": "nvidia,p3768-0000+p3767-0005\x00nvidia,tegra234\x00",
    }
    listing = (
        f"nvidia-jetpack\t{meta}\tarm64\tinstalled\tok\tno\t\n"
        "nvidia-l4t-core\t36.4.4-20250616085344\tarm64\tinstalled\tok\tno\t\n"
        "libnvinfer10\t10.3.0.30-1+cuda12.5\tarm64\tinstalled\tok\tsame\tapi (= 10), x\n"
        "doc\t1.2\tall\tinstalled\tok\tforeign\t\n"
        "residue\t1.2\tarm64\tconfig-files\tok\tno\t\n"
    )
    paths = ["/usr/lib/libnvinfer.so.10", "/usr/lib/missing", "/usr/lib/unreadable"]
    (tmp_path / "catalog.json").write_text(json.dumps([
        {"packageName": "libnvinfer10", "path": p} for p in paths
    ] + [{"packageName": "uninstalled", "path": "/usr/lib/no-probe"}]))
    hashed = []

    def digest(path):
        hashed.append(path)
        if path == paths[1]:
            raise FileNotFoundError
        if path == paths[2]:
            raise PermissionError
        return "f" * 64

    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "optional", lambda path: files.get(path, ""))
    monkeypatch.setattr(runner, "query", lambda args, *rest: listing if args[1] == "-W" else "arm64\n")
    monkeypatch.setattr(runner, "digest", digest)
    monkeypatch.setattr(runner.os, "statvfs", lambda p: SimpleNamespace(f_bavail=500, f_frsize=4096))
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(runner, "user_runtime_directory", lambda: None)
    monkeypatch.setattr(runner, "process_children_file", lambda: tmp_path / "absent")
    data = runner.inspect_local()
    assert data["jetson"] == {"kernel": runner.os.uname().release, "ubuntu": "22.04",
                              "processTracking": "proc-stat", "userRuntime": "missing"}
    assert data["architecture"] == "arm64" and "Orin Nano" in data["model"]
    assert data["l4t"] == "36.4.4" and data["jetpack"] == "6.2.1"
    assert data["installed"][0]["packageVersion"] == meta
    assert data["os"] == "Ubuntu 22.04 LTS" and data["compatible"][-1] == "nvidia,tegra234"
    assert data["memoryMiB"] == 7649 and data["freeBytes"] == 500 * 4096
    assert data["inventory"] == "complete" and len(data["installed"]) == 4
    assert data["installed"][2] == {
        "packageName": "libnvinfer10", "architecture": "arm64", "multiArch": "same",
        "packageVersion": "10.3.0.30-1+cuda12.5", "debProvides": "api (= 10), x",
        "files": [{"path": paths[0], "present": True, "sha256": "f" * 64},
                  {"path": paths[1], "present": False}],
    }
    assert hashed == paths and paths[2] in data["warnings"][0]
    assert all("packageSha256" not in pkg for pkg in data["installed"])


@pytest.mark.parametrize("invalid", [
    "broken\n", "other\t1\ti386\tinstalled\tok\tno\t\n",
    "other\t1\tarm64\thalf-configured\tok\tno\t\n",
    "other\t1\tarm64\tinstalled\treinstreq\tno\t\n",
    "native\t1\tarm64\tinstalled\tok\tno\t\n",
])
def test_partial_inventory_for_malformed_or_unusable_records(monkeypatch, invalid):
    listing = "native\t1\tarm64\tinstalled\tok\tno\t\n" + invalid
    monkeypatch.setattr(runner, "query", lambda args: listing)
    warnings = []
    state, installed = runner.packages("arm64", warnings)
    assert state == "partial" and warnings and len(installed) == 1


def test_command_failure_leaves_unknowns_unmeasured(tmp_path, monkeypatch):
    def timeout(*_):
        raise TimeoutError

    monkeypatch.setattr(runner, "ROOT", tmp_path)
    monkeypatch.setattr(runner, "optional", lambda path: "")
    monkeypatch.setattr(runner, "query", timeout)
    monkeypatch.setattr(runner.os, "statvfs", timeout)
    response = runner.inspect_local()
    assert response["inventory"] == "partial" and response["installed"] == []
    assert {"os", "l4t", "model", "jetpack", "memoryMiB", "freeBytes"}.isdisjoint(response)
    assert response["warnings"]


@pytest.mark.parametrize("path", ["/etc/passwd", "relative", "/usr/../tmp/a", "//usr/lib/file", "/lib/./x"])
def test_catalog_rejects_unexpected_paths_before_file_access(tmp_path, monkeypatch, path):
    monkeypatch.setattr(runner, "ROOT", tmp_path)
    (tmp_path / "catalog.json").write_text(json.dumps([{"packageName": "pkg", "path": path}]))
    with pytest.raises(ValueError):
        runner.catalog()


def test_digest_bounds_and_open_file_verification(tmp_path, monkeypatch):
    executable = Path("/usr/bin/true")
    assert runner.digest(str(executable)) == sha256(executable.read_bytes()).hexdigest()
    local = tmp_path / "outside"
    local.write_text("outside allowed directories")
    with pytest.raises(ValueError):
        runner.digest(str(local))
    monkeypatch.setattr(runner, "MAX_FILE", 1)
    with pytest.raises(ValueError):
        runner.digest(str(executable))
