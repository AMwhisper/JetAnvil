"""One-frame video flow control, a persistent compiled app, and host sensor parsing."""

import json
import os
import shutil
import subprocess
import time
from hashlib import sha256

import pytest

from test_runner import runner
from test_runner_artifacts import COMMIT, LIMIT, PACKAGE, plan, session, upload
from test_runner_deployment import activate, native_bundle, request, verification
from test_runner_engine import FINGERPRINT, config, prepare
from test_runner_frame import RGB, part
from test_runner_workspace import BASE, BUNDLE, PREPARE, RELEASE

START = "video.start"
FRAME = "video.frame"
POLL = "video.poll"
FINISH = "video.finish"
CANCEL = "video.cancel"
VIDEO = sha256(b"source movie").hexdigest()
RECORD = BASE / RELEASE / "deploy/video.json"


def setup(call, engine=None):
    deployment = request(call, engine or prepare(call, "verify"))
    activate(call, deployment)
    return {**deployment, "operation": "run", "videoSha256": VIDEO}


def poll(call, job, expected):
    for _ in range(100):
        reply = call(POLL, job)
        assert reply["jobId"] == job["jobId"] and len(reply["logs"]) <= 64
        assert ("result" in reply) == (reply["status"] == "succeeded")
        assert ("frame" in reply) == (reply["status"] == "frame")
        assert all(entry["text"].isprintable() and len(entry["text"]) <= 4096 for entry in reply["logs"])
        if reply["status"] != "running":
            break
    assert reply["status"] == expected, reply
    return reply


def begin(call, params):
    job = call(START, params)
    poll(call, job, "ready")
    return job


def send(call, job, index, pixels=RGB):
    digest = sha256(pixels).hexdigest()
    for offset in range(0, len(pixels), LIMIT):
        progress = call(FRAME, {**job, "index": index, **part(offset, pixels, digest)})
        assert progress == {**job, "index": index, "imageSha256": digest, "offset": min(offset + LIMIT, len(pixels))}


def complete(call, job):
    assert call(FINISH, job) == {"finishing": True}
    return poll(call, job, "succeeded")["result"]


def test_simulated_video_persists_only_a_digest_bound_summary_and_rechecks_deployment(tmp_path):
    with session(tmp_path) as call:
        params = setup(call)
        before = set(tmp_path.rglob("*"))
        job = begin(call, params)
        transcript = sha256()
        for i, data in enumerate((RGB, RGB[::-1]), 1):
            send(call, job, i, data)
            frame = poll(call, job, "frame")["frame"]
            assert frame["index"] == i and frame["imageSha256"] == sha256(data).hexdigest()
            assert frame["latencyMs"] == 1.5
            assert frame["boxes"] == [
                dict(classId=41, score=0.94, x1=206-4*i, y1=106, x2=484-4*i, y2=446),
                dict(classId=44, score=0.78, x1=386-4*i, y1=164, x2=502-4*i, y2=468)]
            sensor = frame["telemetry"]
            assert 0 <= sensor["memoryUsedMiB"] <= sensor["memoryTotalMiB"]
            assert sensor["gpuPercent"] is None or 0 <= sensor["gpuPercent"] <= 100
            assert (sensor["temperatureC"] is None) == (sensor["sensor"] is None)
            transcript.update(runner.canonical(frame) + b"\n")
        result = complete(call, job)
        assert result["frames"] == 2 and result["detections"] == 4 and result["meanLatencyMs"] == 1.5
        assert result["videoSha256"] == params["videoSha256"] and result["mode"] == "simulation"
        assert set(tmp_path.rglob("*")) - before == {tmp_path / RECORD}
        record = (tmp_path / RECORD).read_bytes()
        assert sha256(record).hexdigest() == result["resultSha256"]
        assert json.loads(record)["transcriptSha256"] == transcript.hexdigest()
        assert b"boxes" not in record and b"telemetry" not in record
        verify = {**verification(params, result), "operation": "verify"}
        assert poll(call, call(START, verify), "succeeded")["result"] == {**result, "operation": "verify"}
        for mismatch in ("videoSha256", "resultSha256", "fingerprint"):
            call(START, {**verify, mismatch: "c" * 64}, -32012)
        engine = (tmp_path / RECORD).parent / "objects" / result["engineSha256"]
        engine.write_bytes(b"modified")
        poll(call, call(START, verify), "failed")


def test_strict_sequence_one_in_flight_and_cancellation(tmp_path):
    with session(tmp_path) as call:
        params = setup(call)
        for bad in ({"operation": "deploy"}, {"operation": "verify"}, {"videoSha256": False},
                    {"imageSha256": "c" * 64}, {"command": "unexpected"}, {"path": "/tmp"}):
            call(START, {**params, **bad}, -32012)
        call(FINISH, begin(call, params), -32012)
        for bad in ({"index": 0}, {"index": True}, {"index": 2}, {"data": "???"}, {"offset": LIMIT}):
            job = begin(call, params)
            call(FRAME, {**job, "index": 1, **part(), **bad}, -32012)
            call(POLL, job, -32012)
        job = begin(call, params)
        call(FRAME, {**job, "index": 1, **part()})
        call(FINISH, job, -32012)
        job = begin(call, params)
        send(call, job, 1)
        call(FRAME, {**job, "index": 2, **part()}, -32012)
        job = begin(call, params)
        for i in range(4):
            call(FRAME, {**job, "index": 1, **part(i * LIMIT)})
        call(FRAME, {**job, "index": 1, **part(4 * LIMIT, RGB[:-1] + b"z")}, -32012)
        job = begin(call, params)
        send(call, job, 1)
        poll(call, job, "frame")
        old = complete(call, job)
        job = begin(call, params)
        assert call(CANCEL, job) == {"canceled": True}
        call(START, {**verification(params, old), "operation": "verify"}, -32012)
        assert "summary" not in json.loads((tmp_path / RECORD).read_bytes())


def test_telemetry_uses_jetson_per_mille_and_named_thermal_zone_or_null(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "THERMAL", tmp_path)
    values = {}
    monkeypatch.setattr(runner, "optional", lambda path: values.get(path, ""))
    missing = dict(gpuPercent=None, memoryTotalMiB=None, memoryUsedMiB=None, temperatureC=None, sensor=None)
    assert runner.telemetry() == missing
    for index, name in enumerate(("CPU-therm", "GPU-therm")):
        zone = tmp_path / f"thermal_zone{index}"
        zone.mkdir()
        values[str(zone / "type")] = name
        values[str(zone / "temp")] = str(51250 + index * 1250)
    values[runner.GPU_LOAD[0]] = "873"
    values["/proc/meminfo"] = "MemTotal:    8388608 kB\nMemAvailable: 2621440 kB\n"
    assert runner.telemetry() == dict(gpuPercent=87.3, memoryUsedMiB=5632, memoryTotalMiB=8192,
                                      temperatureC=52.5, sensor="GPU-therm")
    values[runner.GPU_LOAD[0]] = "1001"
    values["/proc/meminfo"] = "MemTotal:    1024 kB\nMemAvailable: 9999 kB\n"
    values[str(tmp_path / "thermal_zone1/temp")] = "-256000"
    assert runner.telemetry() == {**missing, "temperatureC": 51.25, "sensor": "CPU-therm"}


def video_application(home):
    compiler = shutil.which("cc")
    if not compiler:
        pytest.skip("Compiled fixture requires a C compiler")
    source = r'''
#include <stdio.h>
#include <string.h>
#include <unistd.h>
static unsigned char data[640*640*3];
int main(int argc, char **argv) {
    if (argc != 4 || strcmp(argv[2], "--engine") || strncmp(argv[3], "/proc/self/fd/", 14)) return 10;
    if (!strcmp(argv[1], "--check-engine")) {
        puts("{\"version\":1,\"operation\":\"check\",\"compatible\":true,\"inputShape\":[1,3,640,640]}");
        return 0;
    }
    if (strcmp(argv[1], "--video")) return 11;
    FILE *engine = fopen(argv[3], "rb");
    char bytes[32] = {0};
    if (!engine || fread(bytes, 1, 32, engine) != 13 || strcmp(bytes, "TensorRT FP16")) return 12;
    fclose(engine);
    FILE *trace = fopen(TRACE, "a");
    fprintf(trace, "%d\n", getpid());
    fclose(trace);
    FILE *mode_file = fopen(MODE, "r");
    int mode = mode_file ? getc(mode_file) : 's';
    if (mode_file) fclose(mode_file);
    if (mode == 'w') sleep(30);
    for(unsigned i=1; ;++i) {
        size_t n = fread(data, 1, sizeof(data), stdin);
        if (!n && feof(stdin)) break;
        if (n != sizeof(data)) return 13;
        for(int j=0; j<sizeof(data); ++j) {
            int expected = j%256;
            if (mode == 'a') {
                int row = j/(640*3);
                expected = (row < 140 || row >= 500) ? 114 : ((j - 140*640*3)%256);
            }
            if (data[j] != expected) return 14;
        }
        fprintf(stderr, "received frame %d\n",i);
        if (mode == 'l') for (int j=0; j<40000; j++) putchar('X');
        printf("{\"version\":3,\"operation\":\"video\",\"index\":%u,\"latencyMs\":%u,\"boxes\":[]}\n",
               mode == 'i' ? i+1 : i, mode == 'z' ? 0 : i);
        fflush(stdout);
    }
    return mode == 'e' ? 42 : 0;
}
'''
    binary = home / "video-app"
    subprocess.run([compiler, "-x", "c", "-DTRACE=" + json.dumps(str(home / "pids")),
                    "-DMODE=" + json.dumps(str(home / "mode")), "-o", binary, "-"],
                   input=source.encode(), check=True, capture_output=True, timeout=15)
    return binary.read_bytes()


def setup_native(call, tmp_path):
    settings = config(RELEASE)
    call(PREPARE, settings)
    files = {**PACKAGE, "application": video_application(tmp_path)}
    artifacts = plan(settings, files)
    call(COMMIT, upload(call, artifacts, files, list(files)))
    return setup(call, {**artifacts, "operation": "verify", "mode": "native", "fingerprint": FINGERPRINT})


def test_native_stream_one_process_validated_reports_and_clean_stop(tmp_path):
    with session(tmp_path, native_bundle()) as call:
        params = setup_native(call, tmp_path)
        job = begin(call, params)
        for i in (1, 2, 3):
            send(call, job, i)
            frame = poll(call, job, "frame")["frame"]
            assert frame["latencyMs"] == i and frame["boxes"] == []
        result = complete(call, job)
        assert result["frames"] == 3 and result["meanLatencyMs"] == 2 and result["detections"] == 0
        pids = tmp_path / "pids"
        assert len(pids.read_text().splitlines()) == 1
        with pytest.raises(ProcessLookupError):
            os.kill(int(pids.read_text()), 0)
        for failure in ("i", "z", "l", "e"):
            (tmp_path / "mode").write_text(failure)
            job = begin(call, params)
            send(call, job, 1)
            if failure == "e":
                poll(call, job, "frame")
                call(FINISH, job)
            poll(call, job, "failed")
            assert "summary" not in json.loads((tmp_path / RECORD).read_bytes())


@pytest.mark.parametrize("disconnect", [True, False])
def test_stalled_native_pipe_is_cancelable_and_reaped_on_disconnect(tmp_path, disconnect):
    with session(tmp_path, native_bundle()) as call:
        params = setup_native(call, tmp_path)
        (tmp_path / "mode").write_text("w")
        job = begin(call, params)
        send(call, job, 1)
        pid = int((tmp_path / "pids").read_text())
        if not disconnect:
            assert call(CANCEL, job) == {"canceled": True}
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)
    assert "summary" not in json.loads((tmp_path / RECORD).read_bytes())


def test_no_frames_after_limit_or_idle_timeout(tmp_path):
    source = BUNDLE["runner"].replace("MAX_VIDEO_FRAMES = 100000", "MAX_VIDEO_FRAMES = 1")
    source = source.replace("self.last_activity > 60", "self.last_activity > 0.5")
    with session(tmp_path, {**BUNDLE, "runner": source}) as call:
        params = setup(call)
        job = begin(call, params)
        send(call, job, 1)
        poll(call, job, "frame")
        call(FRAME, {**job, "index": 2, **part()}, -32012)
        job = begin(call, params)
        time.sleep(0.65)
        assert "timed out" in poll(call, job, "failed")["error"]
        assert "summary" not in json.loads((tmp_path / RECORD).read_bytes())
