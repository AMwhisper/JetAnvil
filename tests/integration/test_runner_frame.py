"""Real RPC transfers of one ephemeral RGB frame and sealed native input descriptors."""

import base64
import json
import shutil
import subprocess
from hashlib import sha256

import pytest

from test_runner import runner
from test_runner_artifacts import BEGIN, COMMIT, LIMIT, PACKAGE, plan, session, upload
from test_runner_deployment import CANCEL, POLL, START, action, activate, native_bundle, request, verification
from test_runner_engine import FINGERPRINT, config, prepare
from test_runner_workspace import BASE, PREPARE, RELEASE

FRAME = "deployment.frame"
RGB = bytes(range(256)) * 4800
DIGEST = sha256(RGB).hexdigest()
BOX = {"classId": 41, "score": 0.94, "x1": 184, "y1": 125, "x2": 436, "y2": 436}
TIMES = [1.3, 1.4, 1.5, 1.6, 1.7]
REPORT = {"version": 2, "operation": "run", "frames": 1, "detections": 1, "maxScore": 0.94,
          "latencyMs": 1.5, "boxes": [BOX], "timingsMs": TIMES}


def part(offset=0, pixels=RGB, digest=DIGEST):
    return {"imageSha256": digest, "offset": offset,
            "data": base64.b64encode(pixels[offset:offset + LIMIT]).decode()}


def send(call, pixels=RGB):
    digest = sha256(pixels).hexdigest()
    for offset in range(0, len(pixels), LIMIT):
        result = call(FRAME, part(offset, pixels, digest))
        assert result == {"imageSha256": digest, "offset": min(offset + LIMIT, len(pixels))}
    return digest


def test_frame_chunks_are_contiguous_canonical_bounded_and_reset_on_error(tmp_path):
    with session(tmp_path) as call:
        for changes in ({"offset": False}, {"offset": -1}, {"offset": LIMIT}, {"data": "#"},
                        {"imageSha256": "bad"}, {"path": "/tmp"}, {"data": part(pixels=RGB[:LIMIT-1])["data"]},
                        {"data": base64.b64encode(RGB[:LIMIT+1]).decode()},
                        {"data": part()["data"][:-3] + "x=="}):
            call(FRAME, {**part(), **changes}, -32011)
        call(FRAME, part())
        call(FRAME, part(LIMIT, digest="a" * 64), -32011)
        call(FRAME, part(LIMIT), -32011)
        for offset in range(0, 4 * LIMIT, LIMIT):
            call(FRAME, part(offset))
        call(FRAME, part(4 * LIMIT, pixels=RGB[:-1] + b"x"), -32011)
        call(FRAME, part(4 * LIMIT), -32011)
        call(FRAME, part())
        send(call)
        assert call(FRAME, {"abort": True}) == {"aborted": True}
        call(FRAME, {"abort": 1}, -32011)
        call(FRAME, {"abort": True, "imageSha256": DIGEST}, -32011)
        assert not list(tmp_path.iterdir())


def test_frame_is_one_shot_and_binds_simulated_run_and_latest_without_saving_pixels(tmp_path):
    with session(tmp_path) as call:
        params = request(call, prepare(call, "verify"))
        activate(call, params)
        root = tmp_path / BASE / RELEASE / "deploy"
        before = {p for p in tmp_path.rglob("*")}
        image = {**params, "imageSha256": DIGEST}
        run = {**image, "operation": "run"}
        for op in ("check", "deploy"):
            call(START, {**image, "operation": op}, -32602)
        call(START, run, -32011)
        call(FRAME, part())
        call(START, run, -32011)
        send(call)
        call(START, {**run, "imageSha256": "0" * 64}, -32011)
        call(START, run, -32011)
        send(call)
        call(FRAME, {"abort": True})
        call(START, run, -32011)
        send(call)
        call("device.inspect", {"deviceId": "orin-sample"})
        call(START, run, -32011)
        send(call, RGB[::-1])
        send(call)
        job = call(START, run)
        logs = []
        for _ in range(100):
            reply = call(POLL, job)
            logs.extend(e["text"] for e in reply["logs"])
            if reply["status"] != "running":
                break
        assert reply["status"] == "succeeded" and any("No inference" in line for line in logs)
        result = reply["result"]
        summary = result["summary"]
        assert summary == {"frames": 1, "detections": 2, "maxScore": 0.94, "latencyMs": 1.5,
                           "imageSha256": DIGEST, "timingsMs": TIMES,
                           "boxes": [BOX, {"classId": 44, "score": 0.78, "x1": 347, "y1": 176, "x2": 453, "y2": 454}]}
        call(START, run, -32011)
        expected = verification(image, result)
        assert action(call, expected, "verify")["summary"] == summary
        call(START, {**verification(params, result), "operation": "verify"}, -32009)
        call(START, {**expected, "imageSha256": "0" * 64, "operation": "verify"}, -32009)
        latest = root / "latest.json"
        assert sha256(latest.read_bytes()).hexdigest() == result["resultSha256"]
        assert json.loads(latest.read_bytes())["imageSha256"] == DIGEST
        assert {p for p in tmp_path.rglob("*")} - before == {latest}
        assert all(RGB[:256] not in p.read_bytes() for p in tmp_path.rglob("*") if p.is_file())
        legacy = action(call, params, "run")
        assert legacy["summary"] == {"frames": 1, "detections": 2, "maxScore": 0.875, "latencyMs": 1.5}
        call(START, {**expected, "operation": "verify"}, -32009)
        send(call)
    with session(tmp_path) as call:
        call(START, run, -32011)
        send(call)
        job = call(START, run)
        assert call(CANCEL, job) == {"canceled": True}
        pending = json.loads(latest.read_bytes())
        assert pending["imageSha256"] == DIGEST and "summary" not in pending
        call(START, run, -32011)


def test_frame_refuses_concurrent_artifact_or_job(tmp_path):
    with session(tmp_path) as call:
        settings = config(RELEASE)
        call(PREPARE, settings)
        call(BEGIN, plan(settings, PACKAGE))
        call(FRAME, part(), -32011)
        params = request(call, prepare(call, "verify"))
        call(START, {**params, "operation": "check"})
        call(FRAME, part(), -32011)


def test_v2_report_rejects_nonfinite_boxes_wrong_counts_timing_and_spoofed_identity():
    for change in ({"classId": True}, {"classId": -1}, {"classId": 80}, {"score": 0.95}, {"score": -0.01},
                   {"x1": -1}, {"y2": 641}, {"x1": 436}, {"y1": 437}, {"y2": None}, {"score": float("nan")},
                   {"x2": float("inf")}, {"extra": True}):
        with pytest.raises(ValueError):
            runner.application_report("run", {**REPORT, "boxes": [{**BOX, **change}]}, DIGEST)
    for change in ({"version": 1}, {"detections": 2}, {"boxes": [BOX] * 101, "detections": 101},
                   {"imageSha256": DIGEST}, {"timingsMs": TIMES[1:]}, {"timingsMs": [0] * 5},
                   {"timingsMs": [True] * 5}, {"timingsMs": [float("nan")] * 5},
                   {"latencyMs": 1.502}, {"timingsMs": [300001] * 5}):
        with pytest.raises(ValueError):
            runner.application_report("run", {**REPORT, **change}, DIGEST)
    with pytest.raises(ValueError):
        runner.application_report("run", REPORT)
    empty = {**REPORT, "detections": 0, "boxes": [], "maxScore": 0, "latencyMs": 1.501}
    assert runner.application_report("run", empty, DIGEST)["imageSha256"] == DIGEST


def compiled_app(tmp_path):
    compiler = shutil.which("cc")
    if not compiler:
        pytest.skip("Compiled fixture requires a C compiler")
    output = tmp_path / "image-app"
    source = r'''
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if ((argc != 4 && argc != 6) || strcmp(argv[2], "--engine") || strncmp(argv[3], "/proc/self/fd/", 14))
        return 10;
    if (argc == 4 && !strcmp(argv[1], "--check-engine")) {
        puts("{\"version\":1,\"operation\":\"check\",\"compatible\":true,\"inputShape\":[1,3,640,640]}");
        return 0;
    }
    if (argc != 6 || strcmp(argv[1], "--infer") || strcmp(argv[4], "--image")
            || strncmp(argv[5], "/proc/self/fd/", 14)) return 11;
    int fd = atoi(argv[5]+14);
    struct stat info;
    int seals = F_SEAL_SEAL | F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW;
    if (fstat(fd, &info) || info.st_size != 640*640*3 || info.st_nlink || (info.st_mode & 0777) != 0400
            || (fcntl(fd, F_GETFL) & O_ACCMODE) != O_RDONLY || fcntl(fd, F_GET_SEALS) != seals) return 12;
    FILE *image = fopen(argv[5], "rb");
    if (!image) return 13;
    for(int i=0; i<640*640*3; ++i) if (getc(image) != i%256) return 14;
    if (getc(image) != EOF) return 15;
    fclose(image);
    FILE *report = fopen(REPORT, "rb");
    if (!report) return 16;
    int c;
    while ((c = getc(report)) != EOF) putchar(c);
    fclose(report);
    return 0;
}
'''
    subprocess.run([compiler, "-x", "c", "-DREPORT=" + json.dumps(str(tmp_path / "report.json")),
                    "-o", output, "-"], input=source.encode(), check=True, capture_output=True, timeout=15)
    return output.read_bytes()


def test_native_sealed_rgb_fd_large_report_and_rejection_of_untrusted_metadata(tmp_path):
    with session(tmp_path, native_bundle()) as call:
        settings = config(RELEASE)
        call(PREPARE, settings)
        files = {**PACKAGE, "application": compiled_app(tmp_path)}
        artifacts = plan(settings, files)
        call(COMMIT, upload(call, artifacts, files, list(files)))
        params = request(call, {**artifacts, "operation": "verify", "mode": "native", "fingerprint": FINGERPRINT})
        activate(call, params)
        report = tmp_path / "report.json"
        box = {"classId": 79, "score": 0.8534567890123456, "x1": 0.31234567890123456,
               "y1": 0.41234567890123456, "x2": 639.3456789012345, "y2": 639.8765432109865}
        report.write_text(json.dumps({**REPORT, "detections": 100, "boxes": [box] * 100}))
        assert 8192 < report.stat().st_size < 32768
        image = {**params, "imageSha256": send(call)}
        result = action(call, image, "run")
        assert result["summary"]["boxes"] == [box] * 100 and result["summary"]["imageSha256"] == DIGEST
        assert action(call, verification(image, result), "verify")["summary"] == result["summary"]
        for invalid in (json.dumps({**REPORT, "imageSha256": DIGEST}),
                        " " * 32768 + json.dumps(REPORT), json.dumps({**REPORT, "version": 1})):
            report.write_text(invalid)
            send(call)
            action(call, image, "run", failed=True)
            call(START, {**verification(image, result), "operation": "verify"}, -32009)
