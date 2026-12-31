"""One publisher, one private service process and a bounded outbox."""
from __future__ import annotations

import atexit
from collections import OrderedDict
from contextlib import ExitStack, suppress
from dataclasses import asdict
import math
import os
from pathlib import Path
import secrets
import select
import socket
import subprocess
import sys
import threading
import time
import weakref

from . import _controls, _wire as wire
from ._preview import Encoder

_instances = weakref.WeakSet()


def _detach_children():
    # Locks and worker threads belong to the original process. Never wait on them here.
    for instance in list(_instances):
        instance._detach()


@atexit.register
def _close_sessions():
    for instance in list(_instances):
        instance.close()


os.register_at_fork(after_in_child=_detach_children)


def _stop_child(proc):
    for action, timeout in ((None, .6), (proc.terminate, .25), (proc.kill, .4)):
        if action:
            with suppress(ProcessLookupError):
                action()
        try:
            return proc.wait(timeout)
        except subprocess.TimeoutExpired:
            pass
    return None


def start(*, port: int, preview: bool = False, parameters=None) -> Session:
    """Start a local dashboard, read-only by default. Check session.error if active is false."""
    return Session(port, preview=preview, parameters=parameters)


class Session:
    """Sample and image transport runs on workers. Each stream retains one pending sample."""

    def __init__(self, port: int, *, preview: bool = False, parameters=None):
        if type(port) is not int or not 1024 <= port <= 65535:
            raise ValueError("Choose a device port from 1024 to 65535.")
        if type(preview) is not bool:
            raise ValueError("Set preview to True or False.")
        if parameters is not None:
            _controls.validate_specs(parameters)
        self._specs = parameters.copy() if parameters else None
        self._application = self._key = None
        self._preview = preview
        self._encoder = None
        self.port = port
        self.session_id = secrets.token_hex(16)
        self.error = None
        self.dropped = 0
        self._owner = os.getpid()
        self._created = time.monotonic_ns()
        self._stopping = False
        self._condition = threading.Condition()
        self._streams = {}
        self._pending = OrderedDict()
        self._worker = self._proc = self._link = None
        _instances.add(self)
        try:
            self._open()
        except (OSError, EOFError, wire.ProtocolError, RuntimeError) as exc:
            self._stopping = True
            self.error = f"Visualization unavailable on port {port}. Check the port and interpreter ({type(exc).__name__})."
            self._cleanup()
            return
        except BaseException:
            self._stopping = True
            self._cleanup()
            raise

    def _open(self):
        if not sys.executable:
            raise RuntimeError("Python executable unavailable")
        parent, control = socket.socketpair()
        try:
            preview_parent, preview = socket.socketpair()
        except OSError:
            control.close()
            parent.close()
            raise
        self._link = wire.Link(parent, preview_parent, self.session_id, previews=("video",) if self._preview else ())
        with control, preview, ExitStack() as stack:
            fds = control.fileno(), preview.fileno()
            access = -1
            if self._specs:
                local, child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
                stack.enter_context(child)
                self._application = _controls.Application(local, self.session_id, self._specs)
                access = child.fileno()
                fds += (access,)
            script = Path(__file__).resolve().with_name("_child.py")
            self._proc = subprocess.Popen(
                [sys.executable, "-I", "-B", "-S", str(script), str(self._owner),
                 str(self.port), *map(str, fds[:2]), str(int(self._preview)), str(access)],
                pass_fds=fds, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        self._link.handshake()
        if self._application:
            key = secrets.token_hex(32)
            local.settimeout(1)
            try:
                _controls.send(local, dict(key=key, session=self.session_id,
                                           specs={k: asdict(v) for k, v in self._specs.items()}))
                if _controls.receive(local) != dict(session=self.session_id, ready=True):
                    raise ValueError
            except (OSError, ValueError, RecursionError):
                self._application.freeze()
                raise RuntimeError("Parameter initialization failed.") from None
            local.setblocking(False)
            self._key = key
        parent.settimeout(.3)
        if self._preview:
            self._encoder = Encoder(self._link, self._created)
            try:
                self._encoder.start()
            except RuntimeError:
                self._encoder.stop("Preview worker unavailable. Restart the session.")
        worker = threading.Thread(target=self._run, name="jetanvil-viz", daemon=True)
        worker.start()
        self._worker = worker

    @property
    def active(self) -> bool:
        return self._owner == os.getpid() and not self._stopping and self._worker is not None

    @property
    def write_key(self):
        """Sensitive. Share only via a trusted channel, never in logs or URLs."""
        if self.active and self._application and not self._application.frozen:
            return self._key
        return None

    @property
    def parameter_error(self):
        if self._application:
            if self._application.frozen:
                return "Parameter channel unavailable. Check the application."
            return self._application.handler_error
        return None

    def poll(self, handler):
        """Offer one pending change to the application. Only True confirms success."""
        if self.active and self._application:
            return self._application.poll(handler)
        return None

    @property
    def image_error(self):
        return self._encoder.error if self._encoder else None

    @property
    def images_dropped(self):
        return self._encoder.dropped if self._encoder else 0

    def image(self, frame) -> bool:
        """True if queued, not a delivery receipt. Never encode on the calling thread."""
        return self.active and self._encoder is not None and self._encoder.offer(frame)

    def value(self, stream: str, value: float | int | None, *, label=None, unit="") -> bool:
        """Offer a sample. False means disabled, invalid, metadata changed or stream limit reached."""
        if not self.active or type(stream) is not str or len(stream) > 64:
            return False
        if label is None:
            label = stream
        if type(label) is not str or type(unit) is not str or len(label) > 128 or len(unit) > 32:
            return False
        if type(value) is float and not math.isfinite(value):
            value = None
        with self._condition:
            if self._stopping:
                return False
            if self._preview and stream == "video":
                return False
            if stream not in self._streams and len(self._streams) >= wire.MAX_STREAMS - self._preview:
                return False
            old_label, old_unit, seq = self._streams.get(stream, (label, unit, 0))
            if (label, unit) != (old_label, old_unit):
                return False
            h = dict(v=1, type="sample", session=self.session_id, payload_length=0,
                     stream=stream, label=label, unit=unit, seq=seq, value=value,
                     t_us=(time.monotonic_ns() - self._created) // 1000)
            try:
                wire.validate(h)
            except wire.ProtocolError:
                return False
            self._streams[stream] = label, unit, seq + 1
            self.dropped += stream in self._pending
            self._pending[stream] = h
            self._condition.notify()
        return True

    def _run(self):
        try:
            if self._encoder:
                poller = select.poll()
                poller.register(self._link.sockets[wire.CONTROL], select.POLLIN)
            while True:
                if self._encoder and not self._encoder.closed and poller.poll(0):
                    try:
                        self._encoder.demand(self._link.read_demand())
                    except (OSError, EOFError, wire.ProtocolError):
                        self._encoder.stop("Lost preview demand. Restart the session.")
                with self._condition:
                    if not self._pending and not self._stopping:
                        self._condition.wait(.05 if self._encoder else .1)
                    if not self._pending and self._stopping:
                        break
                    item = self._pending.popitem(last=False)[1] if self._pending else None
                if self._proc.poll() is not None:
                    self.error = "Visualization process exited."
                    return
                if item:
                    self._link.send(wire.CONTROL, item)
            if self._encoder:
                self._encoder.stop()
            self._link.send(wire.CONTROL, dict(v=1, session=self.session_id, type="close",
                                              reason="done", payload_length=0))
        except (OSError, wire.ProtocolError):
            self.error = "Visualization connection lost."
        finally:
            self._stopping = True
            self._cleanup()

    def _detach(self):
        if self._owner == os.getpid():
            return
        self._stopping = True
        self._key = None
        if self._application:
            self._application.sock.close()
        if self._link:
            self._link.after_fork()

    def _cleanup(self):
        self._key = None
        if self._application:
            self._application.sock.close()
        if self._encoder:
            self._encoder.stop()
            if self._encoder.worker:
                self._encoder.worker.join(.1)
        if self._link:
            self._link.abort()
        if self._proc and _stop_child(self._proc) != 0 and not self.error:
            self.error = "Visualization stopped without a clean exit."
        _instances.discard(self)

    def close(self):
        """Stop accepting samples, finish the outbox, then reap the service."""
        if os.getpid() != self._owner or self._worker is None:
            return
        with self._condition:
            self._stopping = True
            self._condition.notify()
        self._worker.join(1.7)
        if self._worker.is_alive():
            # A stuck writer can outlive the normal write and reap deadlines.
            with suppress(ProcessLookupError):
                self._proc.kill()
            self._worker.join(.5)
        if self._worker.is_alive():
            self.error = "Visualization shutdown timed out."

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
