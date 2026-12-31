"""Synthetic Autoaim_2026 role. No camera, inference or device actuation."""
import argparse
import os
from pathlib import Path
import socket
import stat
import struct
import threading
import time

import jetanvil_viz as viz


def decode(path, dashboard, settings, stopped, errors):
    try:
        import cv2
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as src:
            info = os.fstat(src.fileno())
            if not stat.S_ISREG(info.st_mode) or not 12 < info.st_size <= 64 * 1024 * 1024:
                raise ValueError
            header = src.read(12)
            if header[:4] != b"RIFF" or header[8:] != b"AVI ":
                raise ValueError
            capture = cv2.VideoCapture(f"/proc/self/fd/{src.fileno()}", cv2.CAP_FFMPEG)
            try:
                count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
                if (not capture.isOpened() or not 1 <= count <= 3600
                        or not 1 <= capture.get(cv2.CAP_PROP_FRAME_WIDTH) <= 1920
                        or not 1 <= capture.get(cv2.CAP_PROP_FRAME_HEIGHT) <= 1080
                        or int(capture.get(cv2.CAP_PROP_FOURCC)) != cv2.VideoWriter_fourcc(*"MJPG")):
                    raise ValueError
                while not stopped.is_set():
                    for _ in range(count):
                        if stopped.wait(.1):
                            return
                        ok, frame = capture.read()
                        if not ok or frame.shape[0] > 1080 or frame.shape[1] > 1920:
                            raise ValueError
                        dashboard.image(cv2.convertScaleAbs(frame, alpha=settings["gain"]))
                        settings["sequence"] += 1
                    if not capture.set(cv2.CAP_PROP_POS_FRAMES, 0):
                        raise ValueError
            finally:
                capture.release()
    except Exception as error:
        errors.append("Video replay requires OpenCV with FFmpeg and a supported local MJPEG AVI."
                      f" Check the input and decoder ({type(error).__name__}).")
        stopped.set()


def run(port, receiver, video=None, controls=False, reveal=None):
    settings = {"gain": 1.0, "sequence": 0}

    def apply(name, value):
        if name != "gain":
            return False
        settings[name] = value
        return True

    declarations = {"gain": viz.Parameter(1.0, .25, 2.0)} if controls else None
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp, viz.start(
            port=port, preview=video is not None, parameters=declarations) as dashboard:
        if not dashboard.active:
            raise SystemExit(dashboard.error)
        if controls and reveal:
            reveal(dashboard.write_key)
        errors = []
        stopped = threading.Event()
        worker = None
        if video is not None:
            worker = threading.Thread(target=decode, args=(video, dashboard, settings, stopped, errors))
            worker.start()
        label = "Video replay" if video is not None else "Counter only"
        sent = 0
        next_tick = time.monotonic()
        try:
            while dashboard.active and not stopped.wait(.02):
                dashboard.poll(apply)
                now = time.monotonic()
                if not worker and now >= next_tick:
                    settings["sequence"] += 1
                    next_tick = now + .1
                current = settings["sequence"]
                if sent != current:
                    udp.sendto(struct.pack("!Q", current), ("127.0.0.1", receiver))
                    sent = current
                    dashboard.value("sequence", sent, label=label)
                    dashboard.value("gain", settings["gain"], label="Display gain", unit="×")
        finally:
            stopped.set()
            if worker:
                worker.join()
        if errors:
            raise SystemExit(errors[0])
        if not dashboard.active:
            raise SystemExit(dashboard.error or "Dashboard stopped.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=5100)
    parser.add_argument("--receiver", type=int, default=5101)
    parser.add_argument("--video", action="store_true")
    parser.add_argument("--controls", action="store_true")
    options = parser.parse_args()
    run(options.port, options.receiver, Path(__file__).with_name("replay.avi") if options.video else None,
        options.controls)
