"""Run the actual sample source. All physical and network inputs are test doubles."""

import base64
import json
import os
import time
from hashlib import sha256
from pathlib import Path

import pytest

from test_runner import runner
from test_runner_artifacts import session
from test_runner_deployment import native_bundle, verification
from test_runner_video import (BUNDLE, CANCEL, FRAME, POLL, RECORD, START, begin, complete, poll,
                               setup, setup_native)

NEXT = "video.next"
SAMPLE = {"kind": "sample", "fps": 12}
URL = "rtsp://camera.example.invalid:8554/private-feed"
RTSP = {"kind": "rtsp", "fps": 8, "url": URL}
BORDER = b"\x72" * (640 * 140 * 3)


def next_frame(call, job, index):
    assert call(NEXT, job) == {"requested": True}
    frame = poll(call, job, "frame")["frame"]
    assert frame["index"] == index
    live = frame["live"]
    assert live.keys() == {"rgb", "dropped", "reconnects", "ageMs"}
    assert all(type(live[k]) is int and live[k] >= 0 for k in ("dropped", "reconnects", "ageMs"))
    raw = base64.b64decode(live["rgb"], validate=True)
    assert len(raw) == 640 * 360 * 3
    assert sha256(BORDER + raw + BORDER).hexdigest() == frame["imageSha256"]
    return frame


@pytest.mark.skipif(not os.access("/usr/bin/ffmpeg", os.X_OK), reason="Sample requires system FFmpeg")
def test_real_ffmpeg_live_frames_latest_slot_and_video_receipt(tmp_path):
    with session(tmp_path) as call:
        params = setup(call)
        before = set(tmp_path.rglob("*"))
        job = begin(call, {**params, "capture": SAMPLE})
        first = next_frame(call, job, 1)
        time.sleep(0.48)
        second = next_frame(call, job, 2)
        assert first["imageSha256"] != second["imageSha256"]
        assert second["live"]["dropped"] > first["live"]["dropped"]
        assert second["live"]["reconnects"] == 0
        result = complete(call, job)
        assert result["frames"] == 2 and result["detections"] == 4 and result["mode"] == "simulation"
        assert set(tmp_path.rglob("*")) - before == {tmp_path / RECORD}
        raw = (tmp_path / RECORD).read_bytes()
        assert b"capture" not in raw and b"rgb" not in raw and b"sample" not in raw
        transcript = sha256()
        for frame in (first, second):
            del frame["live"]["rgb"]
            transcript.update(runner.canonical(frame) + b"\n")
        assert json.loads(raw)["transcriptSha256"] == transcript.hexdigest()
        verify = {**verification(params, result), "operation": "verify"}
        call(START, {**verify, "capture": SAMPLE}, -32012)
        assert poll(call, call(START, verify), "succeeded")["result"] == {**result, "operation": "verify"}


def fake_capture(home, behavior="ok", native=False):
    """Inject a fixed child in the *test bundle* before the RPC loop, never open a camera or URL."""
    script = """
import os, sys, time
from pathlib import Path
fd = int(sys.argv[1])
trace = Path(sys.argv[2])
with trace.open("a") as stream:
    print(os.getpid(), file=stream)
count = len(trace.read_text().splitlines())
print("private-feed must not enter RGB", flush=True)
print("private-feed must not appear in logs", file=sys.stderr)
mode = sys.argv[3]
if mode == "stall":
    time.sleep(60)
if mode == "eof":
    sys.exit(1)
data = bytes(range(256)) * 2700
while True:
    os.write(fd, data)
    if mode == "recover" and count == 1:
        time.sleep(0.35)
        os.write(fd, b"partial")
        sys.exit(0)
    time.sleep(0.012)
"""
    base = native_bundle() if native else BUNDLE
    marker = 'if __name__ == "__main__":'
    command = ["/usr/bin/python3", "-I", "-B", "-S", "-u", "-c", script]
    override = (f"FFMPEG = GSTREAMER = {str(Path('/usr/bin/python3').resolve())!r}\n"
                "LIVE_STALL = 0.4\nLIVE_RETRIES = (0.04, 0.06, 0.08)\n"
                f"capture_command = lambda source, fd: {command!r} + [str(fd), {str(home / 'capture-pids')!r}, {behavior!r}]\n")
    return {**base, "runner": base["runner"].replace(marker, override + marker)}


def reaped(home, expected):
    pids = (home / "capture-pids").read_text().splitlines()
    assert len(pids) == expected
    for pid in pids:
        with pytest.raises(ProcessLookupError):
            os.kill(int(pid), 0)


def test_reconnect_discards_partial_frame_counts_loss_and_redacts_settings(tmp_path):
    with session(tmp_path, fake_capture(tmp_path, "recover")) as call:
        job = begin(call, {**setup(call), "capture": RTSP})
        assert next_frame(call, job, 1)["live"]["reconnects"] == 0
        messages = []
        for _ in range(50):
            messages.extend(event["text"] for event in call(POLL, job)["logs"])
            if "Live capture resumed." in messages:
                break
        assert any(text.startswith("Live capture reconnecting (1/3)") for text in messages)
        assert "Live capture resumed." in messages and "private-feed" not in str(messages)
        time.sleep(0.12)  # Let the producer replace its slot while the client is busy.
        frame = next_frame(call, job, 2)
        assert frame["live"]["reconnects"] == 1 and frame["live"]["dropped"] > 0
        assert base64.b64decode(frame["live"]["rgb"]) == bytes(range(256)) * 2700
        assert complete(call, job)["frames"] == 2
        assert "private-feed" not in (tmp_path / RECORD).read_text()
    reaped(tmp_path, 2)


@pytest.mark.parametrize("behavior", ["stall", "eof"])
def test_bounded_retries_fail_without_leaking_camera_address_or_fake_success(tmp_path, behavior):
    with session(tmp_path, fake_capture(tmp_path, behavior)) as call:
        job = call(START, {**setup(call), "capture": RTSP})
        messages = []
        for _ in range(80):
            reply = call(POLL, job)
            assert "private-feed" not in json.dumps(reply)
            messages.extend(event["text"] for event in reply["logs"])
            if reply["status"] != "running":
                break
        assert sum(text.startswith("Live capture reconnecting") for text in messages) == 3
        assert reply["status"] == "failed" and "RTSP" in reply["error"]
        record = (tmp_path / RECORD).read_text()
        assert "summary" not in record and "private-feed" not in record
    reaped(tmp_path, 4)


@pytest.mark.parametrize("disconnect", [True, False])
def test_live_camera_cancel_or_disconnect_stops_the_reader(tmp_path, disconnect):
    with session(tmp_path, fake_capture(tmp_path)) as call:
        params = setup(call)
        job = begin(call, {**params, "capture": {"kind": "usb", "device": 0, "fps": 4}})
        next_frame(call, job, 1)
        started = time.monotonic()
        next_frame(call, job, 2)
        assert time.monotonic() - started > 0.12
        if not disconnect:
            assert call(CANCEL, job) == {"canceled": True}
    reaped(tmp_path, 1)
    assert "summary" not in json.loads((tmp_path / RECORD).read_bytes())


def test_live_native_job_receives_letterboxed_pixels_and_graceful_eof(tmp_path):
    with session(tmp_path, fake_capture(tmp_path, native=True)) as call:
        params = setup_native(call, tmp_path)
        (tmp_path / "mode").write_text("a")
        job = begin(call, {**params, "capture": {"kind": "csi", "device": 1, "fps": 20}})
        assert next_frame(call, job, 1)["latencyMs"] == 1
        assert next_frame(call, job, 2)["latencyMs"] == 2
        assert complete(call, job)["mode"] == "native"
    reaped(tmp_path, 1)
    assert len((tmp_path / "pids").read_text().splitlines()) == 1


def test_invalid_capture_and_cross_protocol_calls_rejected(tmp_path):
    with session(tmp_path, fake_capture(tmp_path)) as call:
        params = setup(call)
        for invalid in (None, {}, {"kind": "usb", "device": 0}, {**SAMPLE, "fps": True}, {**SAMPLE, "fps": 31},
                        {**SAMPLE, "device": 0}, {**SAMPLE, "kind": "usb", "device": True},
                        {**SAMPLE, "kind": "csi", "device": 64}, {**SAMPLE, "kind": "usb", "device": -1},
                        {**SAMPLE, "kind": "file"}, {**RTSP, "device": 0}, {**RTSP, "command": "id"},
                        {**RTSP, "url": "rtsp://user:password@host/secret"}):
            call(START, {**params, "capture": invalid}, -32012)
        assert not (tmp_path / "capture-pids").exists()
        call(NEXT, begin(call, params), -32012)
        live = {**params, "capture": SAMPLE}
        call(FRAME, begin(call, live), -32012)
        call(NEXT, {**begin(call, live), "index": 1}, -32012)
        job = begin(call, live)
        call(NEXT, job)
        call(NEXT, job, -32012)


def test_strict_urls_and_fixed_camera_commands_without_opening_sources(tmp_path, monkeypatch):
    for value in (URL, "rtsp://192.168.2.100", "rtsp://camera:65535/a/b._~-"):
        assert runner.valid_rtsp(value)
    for value in ("rtsp://example:0001", "rtsp://host:0", "rtsp://host:65536", "rtsp://127.1", "rtsp://a.",
                  "rtsp://foo..bar", "rtsp://-host", "rtsp://host-", "rtsp://256.0.0.1", "rtsp://01.0.0.1",
                  "rtsp://cam/live?token=secret", "rtsp://x/#leak", "rtsp://x/%2f", "rtsp://[::1]", "file:///dev/video0",
                  "rtsp://user:password@cam", "rtsp://cam/one\ntwo", "rtsp://café/", URL + "x" * 1024):
        assert not runner.valid_rtsp(value)
    usb = runner.capture_command({"kind": "usb", "device": 0}, 8)
    assert usb[0] == "/usr/bin/ffmpeg" and "/dev/video0" in usb and "pipe:8" in usb
    csi = runner.capture_command({"kind": "csi", "device": 1}, 7)
    assert csi[0] == "/usr/bin/gst-launch-1.0" and "sensor-id=1" in csi and "fd=7" in csi
    rtsp = runner.capture_command(RTSP, 9)
    assert rtsp[rtsp.index("-rtsp_transport") + 1] == "tcp" and rtsp[rtsp.index("-i") + 1] == URL
    monkeypatch.setattr(runner, "FFMPEG", str(tmp_path / "missing"))
    with pytest.raises(runner.CaptureFailure):
        runner.require_capture(SAMPLE)
