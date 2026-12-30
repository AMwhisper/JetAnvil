"""The guide in the README follows these two projects. Check that they still work together."""
import importlib.util
import json
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread

EXAMPLE = Path(__file__).resolve().parents[2] / "examples/quickstart"


def load(name):
    spec = importlib.util.spec_from_file_location("quickstart_" + name, EXAMPLE / name / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_worker_number_reaches_the_board_page():
    board, worker = load("board"), load("worker")
    server = board.ThreadingHTTPServer(("127.0.0.1", 0), board.Board)
    worker.PORT = server.server_port
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(method, path, body=None):
        connection = HTTPConnection("127.0.0.1", worker.PORT, timeout=5)
        try:
            connection.request(method, path, body)
            reply = connection.getresponse()
            return reply.status, reply.read()
        finally:
            connection.close()

    try:
        status, page = request("GET", "/")
        assert status == 200 and b"Status board" in page
        assert json.loads(request("GET", "/state")[1])["count"] is None
        assert worker.send(7) == "sent to the board"
        state = json.loads(request("GET", "/state")[1])
        assert state["count"] == 7 and 0 <= state["memory"] <= 100 and state["machine"]
        assert request("POST", "/count", "x")[0] == request("POST", "/other", "1")[0] == 400
        assert request("GET", "/../board.py")[0] == 404
        # The page asks twice a second. Over a forward it must reuse its connection. The worker sends one number per connection.
        page = HTTPConnection("127.0.0.1", worker.PORT, timeout=5)
        sockets = []
        for path in ("/", "/state", "/missing", "/state"):
            page.request("GET", path)
            page.getresponse().read()
            sockets.append(page.sock)
        assert sockets[0] and all(used is sockets[0] for used in sockets)
        page.request("POST", "/count", "8")
        assert page.getresponse().read() == b"OK\n" and page.sock is None
        page.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    assert worker.send(8) == "the board is not running"
