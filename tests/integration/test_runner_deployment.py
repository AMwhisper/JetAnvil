"""Exercise the full SSH deployment lifecycle, including a local compiled test application."""

import json
import os
import re
import shutil
import stat
import subprocess
from hashlib import sha256

import pytest

from test_runner_artifacts import COMMIT, PACKAGE, plan, session, upload
from test_runner_engine import FILES, FINGERPRINT, config, finish, prepare
from test_runner_workspace import BASE, BUNDLE, DEV, PREPARE, RELEASE

START = "deployment.start"
POLL = "deployment.poll"
CANCEL = "deployment.cancel"


def request(call, engine):
    result, _ = finish(call, engine)
    return {"engine": engine, "engineSize": result["size"], "engineSha256": result["sha256"],
            "fingerprint": "b" * 64}


def action(call, params, operation, *, failed=False):
    job = call(START, {**params, "operation": operation})
    assert re.fullmatch("[0-9a-f]{32}", job["jobId"])
    logs = []
    for _ in range(100):
        reply = call(POLL, job)
        assert reply["jobId"] == job["jobId"]
        logs.extend(reply["logs"])
        if reply["status"] != "running":
            break
    assert 1 <= len(logs) <= 512
    for i, entry in enumerate(logs, 1):
        assert entry["sequence"] == i and entry["text"].isprintable()
    if failed:
        assert reply["status"] == "failed" and "result" not in reply and reply["error"]
        return reply["error"]
    assert reply["status"] == "succeeded", reply
    result = reply["result"]
    assert result["operation"] == operation and result["mode"] == params["engine"]["mode"]
    assert result["compatible"] is True and result["engineSha256"] == params["engineSha256"]
    assert result["fingerprint"] == params["fingerprint"]
    app = next(item for item in params["engine"]["files"] if item["role"] == "application")
    assert result["applicationSha256"] == app["sha256"]
    if operation in ("run", "verify"):
        assert result["summary"]["frames"] == 1
        assert re.fullmatch("[0-9a-f]{32}", result["runId"])
        assert re.fullmatch("[0-9a-f]{64}", result["resultSha256"])
    else:
        assert not {"runId", "resultSha256", "summary"}.intersection(result)
    return result


def verification(params, result):
    return {**params, "runId": result["runId"], "resultSha256": result["resultSha256"]}


def activate(call, params):
    assert not action(call, params, "check")["cached"]
    assert not action(call, params, "deploy")["cached"]


@pytest.mark.parametrize("operation", ["build", "reuse", "verify"])
def test_full_simulation_deployment_with_source_and_output_verification(tmp_path, operation):
    with session(tmp_path) as call:
        origin = None
        if operation == "reuse":
            origin = request(call, prepare(call))["engineSha256"]
        params = request(call, prepare(call, operation, origin=origin))
        env = params["engine"]["environment"]
        root = tmp_path / BASE / env / "deploy"
        call(START, {**params, "operation": "deploy"}, -32009)
        activate(call, params)
        assert action(call, params, "check")["cached"]
        assert action(call, params, "deploy")["cached"]
        run = action(call, params, "run")
        assert not run["cached"] and run["summary"]["maxScore"] == 0.875
        expected = verification(params, run)
        assert sha256((root / "latest.json").read_bytes()).hexdigest() == run["resultSha256"]
        verified = action(call, expected, "verify")
        assert verified == {**run, "operation": "verify", "cached": True}
        app = root / "objects" / run["applicationSha256"]
        assert app.read_bytes() == (PACKAGE if operation == "verify" else FILES)["application"]
        assert not (tmp_path / "must-never-be-executed").exists()
        for path in root.rglob("*"):
            assert stat.S_IMODE(path.stat().st_mode) == (0o700 if path.is_dir() else 0o600)
        source = tmp_path / BASE / (DEV if operation == "reuse" else env) / "inputs/objects" / app.name
        assert not app.samefile(source)
        original = source.read_bytes()
        source.write_bytes(b"changed source")
        action(call, expected, "verify", failed=True)
        source.write_bytes(original)
        if operation == "reuse":
            assert not (tmp_path / BASE / RELEASE / "inputs/artifacts.json").exists()
            engine = tmp_path / BASE / DEV / "build" / (origin + ".engine")
            engine.write_bytes(b"corrupt")
            action(call, expected, "verify", failed=True)
        else:
            app.write_bytes(b"tampered")
            action(call, params, "deploy", failed=True)
            action(call, expected, "verify", failed=True)
            action(call, params, "run", failed=True)
            assert "summary" not in json.loads((root / "latest.json").read_bytes())


def test_deployment_rejects_untrusted_fields_cross_job_poll_and_stale_outputs(tmp_path):
    with session(tmp_path) as call:
        params = request(call, prepare(call, "verify"))
        for changes in ({"operation": "exec"}, {"env": {}}, {"path": "/tmp"}, {"args": []},
                        {"engineSize": True}, {"engineSha256": "../../engine"}, {"runId": "a" * 32},
                        {"engine": {**params["engine"], "command": "id"}}, {"operation": "verify"}):
            call(START, {**params, "operation": "check", **changes}, -32602)
        call(START, {**params, "operation": "check", "engineSha256": "0" * 64}, -32009)
        job = call(START, {**params, "operation": "check"})
        call("engine.poll", job, -32007)
        call(POLL, job, -32009)
        activate(call, params)
        first = verification(params, action(call, params, "run"))
        second = verification(params, action(call, params, "run"))
        assert first["runId"] != second["runId"]
        call(START, {**first, "operation": "verify"}, -32009)
        call(START, {**second, "operation": "verify", "resultSha256": "0" * 64}, -32009)
        call(START, {**params, "operation": "run", "fingerprint": "e" * 64}, -32009)
        latest = tmp_path / BASE / RELEASE / "deploy/latest.json"
        changed = json.loads(latest.read_bytes())
        changed["summary"]["frames"] = 2
        latest.write_text(json.dumps(changed, sort_keys=True, separators=(",", ":")))
        call(START, {**second, "operation": "verify"}, -32009)


@pytest.mark.parametrize("disconnect", [True, False])
def test_simulated_cancellation_or_eof_invalidates_the_previous_success(tmp_path, disconnect):
    with session(tmp_path) as call:
        params = request(call, prepare(call, "verify"))
        activate(call, params)
        old = verification(params, action(call, params, "run"))
        job = call(START, {**params, "operation": "run"})
        if not disconnect:
            assert call(CANCEL, job) == {"canceled": True}
    with session(tmp_path) as call:
        call(START, {**old, "operation": "verify"}, -32009)
        assert "summary" not in json.loads((tmp_path / BASE / RELEASE / "deploy/latest.json").read_bytes())


def test_foreign_deployment_objects_and_receipts_are_never_replaced(tmp_path):
    with session(tmp_path) as call:
        params = request(call, prepare(call, "verify"))
        root = tmp_path / BASE / RELEASE / "deploy"
        outside = tmp_path / "foreign"
        outside.write_bytes(b"do not replace")
        (root / "compatibility.json").symlink_to(outside)
        call(START, {**params, "operation": "check"}, -32009)
        (root / "compatibility.json").unlink()
        action(call, params, "check")
        (root / "objects").mkdir(0o700)
        (root / "objects" / params["engineSha256"]).symlink_to(outside)
        action(call, params, "deploy", failed=True)
        assert not (root / "active.json").exists() and outside.read_bytes() == b"do not replace"


def native_bundle():
    # Only the test child substitutes its own CPU architecture for the Jetson probe.
    machine = {"x86_64": 62, "aarch64": 183}.get(os.uname().machine)
    if not machine:
        pytest.skip("Compiled fixture requires a 64-bit Linux host")
    marker = 'if __name__ == "__main__":'
    override = f"ELF_MACHINE = {machine}\nruntime_identity = lambda mode: 'c' * 64\n"
    return {**BUNDLE, "runner": BUNDLE["runner"].replace(marker, override + marker)}


def application(tmp_path):
    compiler = shutil.which("cc")
    if not compiler:
        pytest.skip("Compiled fixture requires a C compiler")
    output = tmp_path / "app"
    source = r'''
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc != 4 || strcmp(argv[2], "--engine") || strncmp(argv[3], "/proc/self/fd/", 14)) return 10;
    if (getenv("HOME") || getchar() != EOF) return 11;
    FILE *engine = fopen(argv[3], "rb");
    char data[32] = {0};
    if (!engine || fread(data, 1, 32, engine) != 13 || strcmp(data, "TensorRT FP16")) return 12;
    fclose(engine);
    FILE *trace = fopen(TRACE, "a");
    fprintf(trace, "%s\n", argv[1]);
    fclose(trace);
    FILE *behavior = fopen(BEHAVIOR, "r");
    int mode = behavior ? getc(behavior) : 's';
    if (behavior) fclose(behavior);
    fprintf(stderr, "diagnostic\n");
    puts("initializing");
    if (mode == 'x') return 17;
    if (mode == 'w') sleep(30);
    if (mode == 'b') puts("{\"version\":1,\"operation\":\"check\",\"compatible\":false,\"inputShape\":[1,3,640,640]}");
    else if (mode == 'm') puts("{\"version\":1,\"operation\":\"run\",\"frames\":1,\"detections\":8401,\"maxScore\":0.99,\"latencyMs\":3}");
    else if (mode == 'n') puts("{\"version\":1,\"operation\":\"run\",\"frames\":1,\"detections\":1,\"maxScore\":1e999,\"latencyMs\":3}");
    else if (mode == 'o') { for(int i = 0; i < 9000; i++) putchar(' '); puts("{}"); }
    else if (!strcmp(argv[1], "--check-engine"))
        puts("{\"version\":1,\"operation\":\"check\",\"compatible\":true,\"inputShape\":[1,3,640,640]}");
    else if (!strcmp(argv[1], "--infer"))
        puts("{\"version\":1,\"operation\":\"run\",\"frames\":1,\"detections\":8400,\"maxScore\":1,\"latencyMs\":0}");
    else return 13;
    if (mode == 't') puts("unexpected trailer");
    puts("  ");
    return 0;
}
'''
    subprocess.run([compiler, "-x", "c", "-DTRACE=" + json.dumps(str(tmp_path / "trace")),
                    "-DBEHAVIOR=" + json.dumps(str(tmp_path / "behavior")), "-o", output, "-"],
                   input=source.encode(), check=True, capture_output=True, timeout=15)
    return output.read_bytes()


def test_native_elf_uses_only_fixed_arguments_and_checks_reports_and_rechecks(tmp_path):
    with session(tmp_path, native_bundle()) as call:
        configuration = config(RELEASE)
        call(PREPARE, configuration)
        files = {**PACKAGE, "application": application(tmp_path)}
        artifacts = plan(configuration, files)
        call(COMMIT, upload(call, artifacts, files, list(files)))
        params = request(call, {**artifacts, "operation": "verify", "mode": "native", "fingerprint": FINGERPRINT})
        activate(call, params)
        assert not action(call, params, "check")["cached"]
        run = action(call, params, "run")
        assert run["summary"] == {"frames": 1, "detections": 8400, "latencyMs": 0, "maxScore": 1}
        action(call, verification(params, run), "verify")
        assert (tmp_path / "trace").read_text().splitlines() == ["--check-engine", "--check-engine", "--infer"]
        behavior = tmp_path / "behavior"
        for bad in ("m", "n", "o", "t", "x"):
            behavior.write_text(bad)
            message = action(call, params, "run", failed=True)
            if bad == "x":
                assert "status 17" in message
            call(START, {**verification(params, run), "operation": "verify"}, -32009)
        behavior.write_text("b")
        action(call, params, "check", failed=True)
        call(START, {**params, "operation": "deploy"}, -32009)
        call(START, {**params, "operation": "run"}, -32009)
        assert json.loads((tmp_path / BASE / RELEASE / "deploy/compatibility.json").read_bytes())["pending"]


def test_native_rejects_uploaded_scripts_and_simulation_never_executes_them(tmp_path):
    with session(tmp_path, native_bundle()) as call:
        params = request(call, prepare(call, "verify", mode="native"))
        call(START, {**params, "operation": "check"}, -32010)
        assert not (tmp_path / "must-never-be-executed").exists()
