"""One publisher, one private service process and a bounded outbox."""
from __future__ import annotations

import atexit
from collections import OrderedDict
from contextlib import ExitStack, suppress
from dataclasses import asdict
import errno
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import select
import socket
import stat
import subprocess
import sys
import threading
import time
import unicodedata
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


def _linked_name(root, home):
    # Run may be pinned to an older release. Verify the alias, not where current points today.
    try:
        fd = os.open(root / ".jetanvil-link.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                return ""
            data = os.read(fd, 513)
        finally:
            os.close(fd)
        if len(data) <= 512:
            record = json.loads(data)
            name = record["name"]
            if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", name):
                alias = home / "JetAnvil" / name
                info = alias.lstat()
                if (stat.S_ISLNK(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1
                        and record["identity"] == [info.st_dev, info.st_ino, info.st_ctime_ns]
                        and os.readlink(alias) == str(root / "current")):
                    return name
    except (KeyError, ValueError, OSError, TypeError):
        pass
    return ""


def _project_title(entry, home):
    # Resolve /proc/self/fd/... here, before launching the isolated child.
    entry = entry.resolve(strict=True)
    # The home folder is named after its owner, also when it is reached through a link such as /home -> /mnt/nvme/home.
    actual = home.resolve()
    excluded = {home, *home.parents, actual, *actual.parents}
    release = re.fullmatch(r"(/.+)/releases/[0-9a-f]{64}/files/.+", str(entry))
    if release:
        root = Path(release[1])
        if root in excluded:
            return ""
        name = _linked_name(root, home)
        if name or any(root.is_relative_to(folder / ".jetanvil") for folder in (home, actual)):
            return name
        return root.name
    for folder in entry.parents[:4]:
        if folder in excluded:
            break
        if any((folder / marker).exists() for marker in ("jetanvil.yaml", "pyproject.toml", "requirements.txt", ".git")):
            return folder.name
    if entry.parent in excluded:
        return ""
    # An installed command says more than the folder around it.
    return entry.name if entry.parent.name == "bin" else entry.parent.name


def _name_ok(name):
    # Allow non-breaking and full-width spaces and joined emoji, but not
    # control characters, directional overrides, or entirely invisible names.
    if type(name) is not str or len(name) > 128:
        return False
    if name.isascii():
        return name.isprintable() and bool(name.strip())
    return (all(c.isprintable() or c in "\u200c\u200d" or unicodedata.category(c) == "Zs" for c in name)
            and any(unicodedata.category(c)[0] in "LNPS" for c in name) and len(name.encode("utf-8")) <= 128)


def _title(title):
    if title is not None:
        if not _name_ok(title):
            raise ValueError("Choose a visible title up to 128 UTF-8 bytes, without control characters.")
        return title
    try:
        name = _project_title(Path(sys.modules["__main__"].__file__), Path.home())
        if _name_ok(name):
            return name
    except (AttributeError, KeyError, OSError, RuntimeError, TypeError, ValueError):
        pass
    return ""


def _warn(text):
    # Diagnostics must not bring down a headless application with no stderr.
    with suppress(Exception):
        stream = sys.stderr
        if stream is not None:
            try:
                print(f"JetAnvil: {text}", file=stream)
            except UnicodeEncodeError:
                print(f"JetAnvil: {ascii(text)}", file=stream)


def _number(value):
    if value is None:
        return None
    if type(value) not in (int, float):
        # A NumPy scalar implies NumPy was loaded by the application. Never
        # coerce arrays or tensors, even when they contain only one element.
        np = sys.modules.get("numpy")
        if np is not None and isinstance(value, getattr(np, "generic", ())):
            if value.dtype.kind in "iu":
                value = int(value)
            elif value.dtype.kind == "f":
                value = float(value)
            elif value.dtype.kind == "b":
                value = bool(value)
        if type(value) is bool:
            raise ValueError("Use int(flag) for a boolean.")
        if type(value) not in (int, float):
            raise ValueError("Expected a real number. Use float(x), or x.item() for one element of an array.")
    if type(value) is int and abs(value) > wire.MAX_INT:
        raise ValueError("Integer exceeds the safe range. Use float(x) only if rounding is acceptable.")
    return value if math.isfinite(value) else None


def start(*, port: int, preview: bool = False, parameters=None, title: str | None = None) -> Session:
    """Start a local dashboard, read-only by default. Check session.error if active is false."""
    return Session(port, preview=preview, parameters=parameters, title=title)


class Session:
    """Sample and image transport runs on workers. Each stream retains one pending sample."""

    def __init__(self, port: int, *, preview: bool = False, parameters=None, title: str | None = None):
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
        self.title = _title(title)
        self._streams = {}
        self._warned = set()
        self._full = False
        self._pending = OrderedDict()
        self._worker = self._proc = self._link = None
        # The child cannot explain a missing page through an unopened transport.
        folder = Path(__file__).parent
        missing = []
        for name in ("index.html", "parameters.js", "view.css", "view.js"):
            try:
                if (folder / name).is_file():
                    continue
            except OSError:
                pass
            missing.append(name)
        if missing:
            self._stopping = True
            self.error = "Missing dashboard files in jetanvil_viz: " + ", ".join(missing)
            _warn(self.error)
            return
        _instances.add(self)
        try:
            self._open()
        except (OSError, EOFError, wire.ProtocolError, RuntimeError) as exc:
            self._stopping = True
            self.error = f"Visualization unavailable on port {port}. Check the port and interpreter ({type(exc).__name__})."
            self._cleanup()
            if self._proc and self._proc.returncode == errno.EADDRINUSE:
                self.error = f"Device port {port} is already in use. Stop the other listener or choose another port."
            _warn(self.error)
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
                 str(self.port), *map(str, fds[:2]), str(int(self._preview)), str(access), json.dumps(self.title)],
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
        if not self.active or self._encoder is None:
            return False
        queued = self._encoder.offer(frame)
        if not queued and self._encoder.error:
            self._warn_once(None, self._encoder.error)
        return queued

    def _warn_once(self, name, reason):
        with self._condition:
            if name in self._warned or len(self._warned) >= wire.MAX_STREAMS + 1:
                return
            self._warned.add(name)
        source = "image" if name is None else f"value({name!r})" if name else "value"
        _warn(f"{source}: {reason}")

    def value(self, stream: str, value: float | int | None, *, label=None, unit=None) -> bool:
        """Publish a real scalar or a gap. Omitted metadata keeps the first accepted values."""
        if not self.active:
            return False
        if not _name_ok(stream):
            shown = repr(stream[:40]) if type(stream) is str else type(stream).__name__
            self._warn_once("", f"{shown} cannot be a name. Use visible text up to 128 UTF-8 bytes, no control characters.")
            return False
        key = stream
        if not wire.STREAM_ID.fullmatch(stream) or (self._preview and stream == "video"):
            key = "s-" + hashlib.sha256(stream.encode("utf-8")).hexdigest()[:24]
        try:
            number = _number(value)
            with self._condition:
                if self._stopping:
                    return False
                if key not in self._streams and len(self._streams) >= wire.MAX_STREAMS - self._preview:
                    if self._full:
                        return False
                    self._full = True
                else:
                    self._queue(key, stream, number, label, unit)
                    return True
        except ValueError as exc:
            self._warn_once(stream, str(exc))
            return False
        _warn("Stream limit reached. Reuse a fixed set of names (64 streams including video).")
        return False

    def _queue(self, key, name, number, label, unit):
        original, first_label, first_unit, seq = self._streams.get(key, (name, name, "", 0))
        if original != name:
            raise ValueError("Stream ID collision. Choose a different name.")
        label = first_label if label is None else label
        unit = first_unit if unit is None else unit
        if type(label) is not str or type(unit) is not str or len(label) > 128 or len(unit) > 32:
            raise ValueError("Use a text label up to 128 UTF-8 bytes and unit up to 32.")
        if not seq and (not _name_ok(label) or (unit and not _name_ok(unit))):
            raise ValueError("Use visible text without control characters for the label and unit.")
        if seq and (label, unit) != (first_label, first_unit):
            raise ValueError("Keep the original label and unit or use a new stream name.")
        h = dict(v=1, type="sample", session=self.session_id, payload_length=0,
                 stream=key, label=label, unit=unit, seq=seq, value=number,
                 t_us=(time.monotonic_ns() - self._created) // 1000)
        try:
            wire.validate(h)
        except wire.ProtocolError as exc:
            raise ValueError("Check label (1-128 UTF-8 bytes) and unit (0-32) for invalid text.") from exc
        self._streams[key] = name, label, unit, seq + 1
        self.dropped += key in self._pending
        self._pending[key] = h
        self._condition.notify()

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
