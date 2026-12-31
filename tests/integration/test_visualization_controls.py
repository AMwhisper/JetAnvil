"""Parameter transport tests. All endpoints live in this process."""
from array import array
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import select
import socket
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python/visualization"))
from jetanvil_viz import _controls as c
sys.path.pop(0)

SESSION = "a" * 32
SPECS = dict(scale=c.Parameter(1.0, .5, 2), draw=c.Parameter(False),
             size=c.Parameter(10, 0, 15))


@pytest.fixture
def pair():
    left, right = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    with left, right:
        yield c.Application(left, SESSION, SPECS), c.Broker(right, SESSION, SPECS)


def change(app, broker, handler, name="size", value=12, revision=0):
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(broker.change, name, value, revision)
        assert select.select([app.sock], [], [], 1)[0]
        assert broker.change(name, value, revision) == "busy"
        local = app.poll(handler)
        return local, pending.result(timeout=3)


def request(**fields):
    data = dict(v=1, session=SESSION, seq=1, name="size", value=14,
                revision=0, deadline=c._now() + 1_000_000)
    data.update(fields)
    return data


def test_apply_reject_and_revisions(pair):
    app, broker = pair
    assert app.poll(None) is None
    calls = []

    def accept(name, value):
        calls.append((name, value))
        with pytest.raises(RuntimeError):
            app.poll(None)
        return True

    assert change(*pair, accept) == ("applied", "applied")
    assert broker.change("size", 9, 0) == "stale"
    assert change(*pair, lambda *_: False, revision=1) == ("rejected", "rejected")
    assert change(*pair, accept, "scale", 2) == ("applied", "applied")
    assert change(*pair, accept, "draw", True) == ("applied", "applied")
    assert calls == [("size", 12), ("scale", 2.0), ("draw", True)]
    assert broker.revisions == app.revisions == dict(scale=1, size=2, draw=1)
    assert app.values == broker.values == dict(size=12, scale=2.0, draw=True)


@pytest.mark.parametrize("args", [(True, 0, 1), (2, 1.2, 4), (0, 2, 1),
                                   (1,), (float("nan"), 0, 1), (1, 0, 2**53)])
def test_invalid_specs(args):
    with pytest.raises(ValueError):
        c.Parameter(*args)


@pytest.mark.parametrize("name,value,revision", [
    ("scale", float("inf"), 0), ("size", True, 0), ("draw", 1, 0),
    ("unknown", 1, 0), ("size", 20, 0), ("size", 1, False), ([], 1, 0),
])
def test_reject_invalid_before_send(pair, name, value, revision):
    app, broker = pair
    assert broker.change(name, value, revision) == "invalid"
    assert app.poll(None) is None


@pytest.mark.parametrize("fields", [
    dict(session="b" * 32), dict(seq=2), dict(seq=True), dict(v=2),
    dict(extra="ignored"), dict(deadline=2**53-1), dict(value=1.5), dict(name=[]),
])
def test_bad_message_freezes_without_callback(pair, fields):
    app, broker = pair
    c.send(broker.sock, request(**fields))
    assert app.poll(lambda *_: pytest.fail("unexpected call")) == "unknown"
    assert app.frozen


def test_expired_stale_and_replay(pair):
    app, broker = pair
    for data, expected in ((request(deadline=1), "expired"), (request(seq=2, revision=0), "stale")):
        c.send(broker.sock, data)
        assert app.poll(None) == expected
        assert c.receive(broker.sock)["status"] == expected
    c.send(broker.sock, request(seq=2))
    assert app.poll(None) == "unknown" and app.frozen


@pytest.mark.parametrize("case", ["truncated", "duplicate", "fd", "eof"])
def test_corrupt_record(pair, case):
    app, broker = pair
    payload = c.pack(request())
    if case == "truncated":
        broker.sock.send(payload.ljust(c.LIMIT + 1))
    elif case == "duplicate":
        broker.sock.send(b'{"v":1,' + payload[1:])
    elif case == "fd":
        broker.sock.sendmsg([payload], [(socket.SOL_SOCKET, socket.SCM_RIGHTS,
                                        array("i", [broker.sock.fileno()]))])
    else:
        broker.sock.close()
    assert app.poll(lambda *_: pytest.fail("unexpected call")) == "unknown"
    assert app.frozen


@pytest.mark.parametrize("case", ["exception", "not_bool", "late", "disconnect"])
def test_handler_results_are_isolated_and_never_replayed(pair, case, monkeypatch):
    app, broker = pair
    calls = []

    def handler(*_):
        calls.append(1)
        if case == "exception":
            raise RuntimeError("application error")
        if case == "not_bool":
            return 1
        if case == "late":
            monkeypatch.setattr(c, "_now", lambda: 2**53 - 1)
        else:
            app.sock.shutdown(socket.SHUT_WR)
        return True

    result = change(*pair, handler)
    assert calls == [1]
    if case == "disconnect":
        assert result == ("unknown", "unknown")
        assert app.frozen and broker.frozen
        assert broker.change("draw", True, 0) == app.poll(handler) == "unknown"
    elif case == "late":
        assert result == ("applied", "applied")
        assert broker.values["size"] == 12
    else:
        assert result == ("failed", "failed")
        assert broker.values["size"] is None and app.handler_error
        assert change(*pair, lambda *_: True, "draw", True) == ("applied", "applied")
        assert change(*pair, lambda *_: False, revision=1) == ("rejected", "rejected")
        assert broker.values["size"] is None and app.handler_error
        assert change(*pair, lambda *_: True, revision=2) == ("applied", "applied")
        assert broker.values["size"] == 12 and app.handler_error is None


def test_thread_ownership_and_unpolled_timeout(pair, monkeypatch):
    app, broker = pair
    with ThreadPoolExecutor(1) as pool:
        with pytest.raises(RuntimeError):
            pool.submit(app.poll, None).result()
    now = 0
    monkeypatch.setattr(c, "_now", lambda: now)
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(broker.change, "size", 11, 0)
        assert select.select([app.sock], [], [], 1)[0]
        now = 90_000_000
        assert app.poll(lambda *_: pytest.fail("expired callback")) == "expired"
        assert pending.result(timeout=2) == "expired"
    assert broker.change("size", 11, 0) == "stale"
    assert change(*pair, lambda *_: True, revision=1) == ("applied", "applied")


def test_queued_message_from_disconnected_peer(pair):
    app, broker = pair
    c.send(broker.sock, request())
    broker.sock.close()
    assert app.poll(lambda *_: pytest.fail("disconnected peer")) == "unknown"
    assert app.frozen


def test_broker_interrupt_freezes_before_next_change(pair, monkeypatch):
    app, broker = pair
    receive = c.receive

    def interrupt(sock):
        assert receive(app.sock)["seq"] == 1
        raise KeyboardInterrupt

    monkeypatch.setattr(c, "receive", interrupt)
    with pytest.raises(KeyboardInterrupt):
        broker.change("size", 11, 0)
    assert broker.change("draw", True, 0) == "unknown"
    assert app.sock.recv(8192) == b""


@pytest.mark.parametrize("exc", [KeyboardInterrupt, BlockingIOError])
def test_lost_ack_freezes_application(pair, monkeypatch, exc):
    app, broker = pair
    c.send(broker.sock, request())

    def fail(*_):
        raise exc

    monkeypatch.setattr(c, "send", fail)
    if exc is KeyboardInterrupt:
        with pytest.raises(KeyboardInterrupt):
            app.poll(lambda *_: True)
    else:
        assert app.poll(lambda *_: True) == "unknown"
    assert app.frozen and app.values["size"] == 14
    assert app.poll(None) == "unknown"


@pytest.mark.parametrize("override", [
    dict(session="b" * 32), dict(seq=2), dict(name="draw"), dict(revision=0),
    dict(status="unchecked"), dict(revision=True), None,
])
def test_bad_reply(pair, override):
    app, broker = pair
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(broker.change, "size", 11, 0)
        assert select.select([app.sock], [], [], 1)[0]
        assert c.receive(app.sock)["seq"] == 1
        reply = dict(v=1, session=SESSION, seq=1, name="size", revision=1, status="applied")
        if override is None:
            app.sock.send(b'{"v":1,' + c.pack(reply)[1:])
        else:
            reply.update(override)
            c.send(app.sock, reply)
        assert pending.result(timeout=3) == "unknown"
        assert broker.frozen and broker.values["size"] == 10


def test_duplicate_receipt_cannot_commit_a_second_change(pair):
    app, broker = pair
    assert change(*pair, lambda *_: True) == ("applied", "applied")
    c.send(app.sock, dict(v=1, session=SESSION, seq=1, name="size", revision=1, status="applied"))
    assert broker.change("size", 13, 1) == "unknown"
    assert broker.values["size"] == 12
    assert app.poll(lambda *_: pytest.fail("disconnected peer")) == "unknown"


def test_close_interrupts_the_single_pending_reader():
    from jetanvil_viz import _access

    left, right = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    with left, right:
        identity = dict(session=SESSION, key="f" * 64)
        c.send(left, dict(identity, specs={"grid": dict(initial=True)}))
        panel = _access.Panel(right, SESSION)
        assert c.receive(left)["ready"]
        token = panel.handle(b"/api/claim", identity)["token"]
        edit = dict(session=SESSION, operation="e" * 32, name="grid", revision=0, value=False, token=token)
        with ThreadPoolExecutor(1) as pool:
            pending = pool.submit(panel.handle, b"/api/change", edit)
            left.settimeout(2)
            assert c.receive(left)["name"] == "grid"
            worker = panel._worker
            panel.close()
            assert not worker.is_alive() and panel.snapshot["unknown"]
            assert pending.result()["status"] == "unknown"
