"""One optional, demand-driven preview. Encoding never runs on the sample writer."""
import threading
import time

from . import _wire as wire


def _jpeg(frame):
    try:
        import cv2
    except ImportError:
        raise RuntimeError("JPEG support requires OpenCV.") from None
    ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 75])
    if not ok:
        raise ValueError("encoding failed")
    return data.tobytes() if data.nbytes <= wire.MAX_FRAME else None


def _next_frame(planned, now):
    # Count from the scheduled time, even if the camera missed it by a few milliseconds.
    # As in C++, catch up by at most half a period and reset after a pause.
    if not planned or now - planned >= 100_000_000:
        return now + 100_000_000
    return max(planned + 100_000_000, now + 50_000_000)


class Encoder:
    def __init__(self, link, created):
        self.lane = link.preview_lane()
        self.created = created
        self.condition = threading.Condition()
        self.pending = None
        self.enabled = self.closed = self.copying = False
        self.seq = self.next_ns = self.dropped = 0
        self.error = self.worker = None

    def start(self):
        self.lane.sockets[wire.PREVIEW].settimeout(.5)
        thread = threading.Thread(target=self.run, daemon=True, name="jetanvil-jpeg")
        thread.start()
        self.worker = thread

    def demand(self, enabled):
        with self.condition:
            self.enabled = enabled and not self.closed
            if not self.enabled:
                self.pending = None

    def stop(self, error=None):
        with self.condition:
            if not self.closed:
                self.closed = True
                self.enabled = False
                self.pending = None
                self.error = error or self.error
                self.condition.notify_all()
        self.lane.abort()

    def offer(self, frame):
        with self.condition:
            now = time.monotonic_ns()
            if not self.enabled or self.copying or now < self.next_ns:
                return False
            self.copying = True
        try:
            import numpy as np
            if not isinstance(frame, np.ndarray) or frame.dtype != np.uint8 or not (
                    frame.ndim == 2 or (frame.ndim == 3 and frame.shape[2] == 3)):
                raise ValueError
            rows, cols = frame.shape[:2]
            if not (0 < rows <= 4096 and 0 < cols <= 4096 and rows * cols <= 3840 * 2160):
                raise ValueError
            copy = np.array(frame, copy=True, order="C")
            with self.condition:
                if not self.enabled:
                    return False
                self.next_ns = _next_frame(self.next_ns, now)
                self.dropped += self.pending is not None
                self.pending = self.seq, (now - self.created) // 1000, copy
                self.seq += 1
                self.condition.notify()
                return True
        except ImportError:
            with self.condition:
                if not self.closed:
                    self.error = "Install NumPy to publish images."
            return False
        except (ValueError, TypeError, MemoryError):
            with self.condition:
                if not self.closed:
                    self.error = "Expected a uint8 NumPy grayscale or BGR image within the size limit."
            return False
        finally:
            with self.condition:
                self.copying = False

    def run(self):
        while True:
            with self.condition:
                self.condition.wait_for(lambda: self.closed or self.pending is not None)
                if self.closed:
                    return
                (seq, timestamp, frame), self.pending = self.pending, None
            try:
                payload = _jpeg(frame)
            except Exception:
                self.stop("JPEG encoding failed. Check OpenCV and restart the session.")
                return
            finally:
                del frame
            with self.condition:
                if not self.enabled:
                    continue
                if not payload:
                    self.dropped += 1
                    self.error = "JPEG exceeds 4 MiB. Reduce image size."
                    continue
                self.error = None
            try:
                self.lane.send(wire.PREVIEW, dict(
                    v=1, type="frame", session=self.lane.session, payload_length=len(payload),
                    seq=seq, t_us=timestamp, stream="video", label="Video"), payload)
            except (OSError, wire.ProtocolError):
                self.stop("Preview link lost. Restart the session.")
                return
