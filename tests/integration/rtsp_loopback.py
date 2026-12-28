"""Optional real RTSP acceptance test. Run explicitly on a host with GStreamer RTSP Server."""

import base64
import threading
from contextlib import contextmanager
from hashlib import sha256

import gi
import pytest

from test_runner_artifacts import session
from test_runner_deployment import verification
from test_runner_video import RECORD, START, begin, complete, poll, setup

gi.require_version("Gst", "1.0")
gi.require_version("GstRtspServer", "1.0")
from gi.repository import GLib, Gst, GstRtspServer


@contextmanager
def local_camera():
    Gst.init(None)
    server = GstRtspServer.RTSPServer.new()
    server.set_address("127.0.0.1")
    server.set_service("0")
    factory = GstRtspServer.RTSPMediaFactory.new()
    factory.set_launch("( videotestsrc is-live=true pattern=ball ! "
                       "video/x-raw,format=I420,width=640,height=360,framerate=15/1 ! "
                       "jpegenc ! rtpjpegpay name=pay0 pt=26 )")
    server.get_mount_points().add_factory("/test-camera", factory)
    clients = []
    server.connect("client-connected", lambda _, client: clients.append(client))
    loop = GLib.MainLoop.new(None, False)
    source = server.attach(None)
    assert source and server.get_bound_port() > 0
    worker = threading.Thread(target=loop.run, daemon=True)
    worker.start()
    try:
        yield f"rtsp://127.0.0.1:{server.get_bound_port()}/test-camera", clients
    finally:
        GLib.source_remove(source)
        for client in clients:
            client.close()
        loop.quit()
        worker.join(timeout=3)
        assert not worker.is_alive()


def test_rtsp_camera_recovers_after_disconnect(tmp_path):
    with local_camera() as (url, clients), session(tmp_path) as call:
        request = setup(call)
        job = begin(call, {**request, "capture": {"kind": "rtsp", "url": url, "fps": 6}})
        border = bytes([114]) * (640 * 140 * 3)
        digests = set()
        for index in range(1, 17):
            assert call("video.next", job) == {"requested": True}
            reply = poll(call, job, "frame")
            frame = reply["frame"]
            assert frame["index"] == index
            assert url not in str(reply["logs"])
            live = frame["live"]
            pixels = base64.b64decode(live["rgb"], validate=True)
            assert len(pixels) == 640 * 360 * 3
            assert sha256(border + pixels + border).hexdigest() == frame["imageSha256"]
            digests.add(frame["imageSha256"])
            if index == 2:
                assert live["reconnects"] == 0 and len(clients) == 1
                clients[0].close()
            if live["reconnects"] and len(clients) >= 2 and index >= 6:
                break
        else:
            pytest.fail("RTSP consumer did not reconnect")
        assert len(digests) >= 3
        receipt = complete(call, job)
        assert receipt["frames"] == index
        assert b"test-camera" not in (tmp_path / RECORD).read_bytes()
        verify = {**verification(request, receipt), "operation": "verify"}
        assert poll(call, call(START, verify), "succeeded")["result"]["resultSha256"] == receipt["resultSha256"]
