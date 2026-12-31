"""A local-only, synthetic two-project replay, starting from the public generator."""
from contextlib import contextmanager
import http.client
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time

import pytest

EXAMPLE = Path(__file__).resolve().parents[2] / "examples/visualization"
spec = importlib.util.spec_from_file_location("demo_prepare", EXAMPLE / "prepare.py")
demo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(demo)


def ports():
    with socket.socket() as a, socket.socket() as b, socket.socket(type=socket.SOCK_DGRAM) as udp:
        a.bind(("127.0.0.1", 0))
        b.bind(("127.0.0.1", 0))
        udp.bind(b.getsockname())
        return a.getsockname()[1], b.getsockname()[1]


def test_demo_does_not_replace_or_leave_partial_workspaces(tmp_path):
    folder = tmp_path / "demo"
    demo.prepare(folder)
    before = (folder / "jetanvil.workspace.yaml").read_bytes()
    with pytest.raises(FileExistsError):
        demo.prepare(folder)
    assert (folder / "jetanvil.workspace.yaml").read_bytes() == before
    assert not (folder / "replay/local.py").exists()
    assert set(demo.FILES) == {p.name for p in demo.SDK.iterdir() if p.is_file()}
    for member in ("replay", "receiver"):
        root = folder / member
        args = json.loads((root / "jetanvil.yaml").read_text())["runtime"]["args"]
        assert "--controls" not in args
        bad = subprocess.run([sys.executable, str(root / "main.py"), "--controls", "--show-key"],
                             cwd=root, capture_output=True, timeout=5)
        assert bad.returncode and not bad.stdout
    bad_video = tmp_path / "bad.avi"
    bad_video.write_text("not video")
    link = tmp_path / "link.avi"
    link.symlink_to(bad_video)
    for source in (link, bad_video, tmp_path, "0", "https://invalid/", "/dev/null"):
        with pytest.raises((OSError, ValueError)):
            demo.prepare(tmp_path / "copy", video=source)
        assert not (tmp_path / "copy").exists()


@contextmanager
def process(args, cwd, **options):
    task = subprocess.Popen([sys.executable, "-B", *args], cwd=cwd, start_new_session=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, **options)
    try:
        yield task
    finally:
        if task.poll() is None:
            os.killpg(task.pid, signal.SIGINT)
        try:
            task.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(task.pid, signal.SIGKILL)
            task.wait(3)
            raise


def get(port, path="/api/snapshot"):
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
    try:
        client.request("GET", path)
        res = client.getresponse()
        assert res.status == 200
        return json.loads(res.read())
    finally:
        client.close()


def wait(port, name):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        try:
            snapshot = get(port)
            if any(item["stream"] == name and item["value"] > 0 for item in snapshot["samples"]):
                return snapshot
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(.05)
    pytest.fail("No demo samples")


def test_synthetic_two_project_video(tmp_path):
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    first, second = ports()
    workspace = tmp_path / "generated"
    demo.prepare(workspace, ports=(first, second), controls=True, sample=True)
    demo.prepare(tmp_path / "copy", video=workspace / "replay/replay.avi")
    replay = workspace / "replay"
    receiver = workspace / "receiver"

    def command(root):
        config = json.loads((root / "jetanvil.yaml").read_text())["runtime"]
        return [config["entry"], *config["args"]]

    with process(command(receiver), receiver):
        with process(command(replay), replay):
            data = wait(first, "sequence")
            assert data["parameters"]["items"][0]["name"] == "gain"
            other = wait(second, "received")
            assert data["session"] != other["session"]
            assert "parameters" not in other
            path = "/api/snapshot?session=" + other["session"] + "&history=received"
            assert get(second, path)["history"]["received"]
            client = http.client.HTTPConnection("127.0.0.1", first, timeout=4)
            try:
                client.request("GET", "/stream.mjpg")
                with client.getresponse() as res:
                    assert res.status == 200
                    frames = []
                    for _ in range(2):
                        assert res.readline().strip() == b"--ja-frame"
                        assert b"image/jpeg" in res.readline()
                        size = int(res.readline().split(b":")[1])
                        res.readline()
                        image = cv2.imdecode(np.frombuffer(res.read(size), np.uint8), cv2.IMREAD_COLOR)
                        assert image.shape == (270, 480, 3)
                        frames.append(image)
                        res.readline()
                    assert not np.array_equal(*frames)
            finally:
                client.close()
        assert get(second)["session"] == other["session"]


def test_tty_disclosure_fails_closed(tmp_path):
    first, second = ports()
    for options in (["--show-key"], ["--controls", "--show-key"]):
        task = subprocess.run([sys.executable, str(EXAMPLE / "local.py"), "--port", str(first),
                               "--receiver", str(second), *options], cwd=tmp_path, capture_output=True,
                              start_new_session=True, timeout=6)
        assert task.returncode != 0
        assert b"Temporary display key" not in task.stdout + task.stderr


def test_standalone_gain_confirmation_changes_video_without_logging_key(tmp_path):
    import pty
    import re
    import select

    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    video = tmp_path / "synthetic.avi"
    demo.make_video(video)
    first, second = ports()
    master, slave = pty.openpty()

    foreground = (
        "import fcntl,os,sys,termios; "
        "fcntl.ioctl(int(sys.argv[1]),termios.TIOCSCTTY,0); "
        "os.execv(sys.executable,[sys.executable,'-B',*sys.argv[2:]])"
    )

    def post(action, body):
        conn = http.client.HTTPConnection("127.0.0.1", first, timeout=4)
        try:
            conn.request("POST", "/api/" + action, json.dumps(body),
                         {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{first}"})
            with conn.getresponse() as res:
                return json.loads(res.read())
        finally:
            conn.close()

    try:
        args = [str(EXAMPLE / "local.py"), "--controls", "--show-key", "--video", str(video),
                "--port", str(first), "--receiver", str(second)]
        with process(["-c", foreground, str(slave), *args], tmp_path, pass_fds=(slave,)) as task:
            assert select.select([master], [], [], 5)[0]
            secret = re.search(rb"[0-9a-f]{64}", os.read(master, 512)).group()
            data = wait(first, "sequence")
            assert secret not in json.dumps(data).encode()
            session = data["session"]
            token = post("claim", dict(session=session, key=secret.decode()))["token"]
            response = post("change", dict(session=session, token=token, name="gain",
                                           value=.25, revision=0))
            assert response["status"] == "applied"
            deadline = time.monotonic() + 3
            after = -1
            while time.monotonic() < deadline:
                conn = http.client.HTTPConnection("127.0.0.1", first, timeout=3)
                try:
                    conn.request("GET", f"/frame.jpg?session={session}&after={after}")
                    with conn.getresponse() as res:
                        if res.status == 204:
                            continue
                        assert res.status == 200
                        seq = int(res.getheader("X-Seq"))
                        assert seq > after
                        after = seq
                        frame = cv2.imdecode(np.frombuffer(res.read(), np.uint8), cv2.IMREAD_COLOR)
                        # The unclipped background's blue channel was 64 before the change.
                        if 10 < frame[:30, :30, 0].mean() < 23:
                            break
                finally:
                    conn.close()
            else:
                pytest.fail("The preview did not show the confirmed gain")
        if secret in task.stdout.read() + task.stderr.read():
            pytest.fail("A key reached the application logs.")
    finally:
        os.close(slave)
        os.close(master)


def test_invalid_datagrams_and_dashboard_exit(tmp_path):
    _, second = ports()
    demo.prepare(tmp_path / "demo", ports=(5100 if second != 5100 else 5110, second))
    receiver = tmp_path / "demo/receiver"
    with process(["main.py", "--port", str(second)], receiver) as task:
        with socket.socket(type=socket.SOCK_DGRAM) as sock:
            for _ in range(100):
                try:
                    data = get(second)
                except OSError:
                    time.sleep(.03)
                    continue
                if data["samples"]:
                    break
                time.sleep(.03)
            else:
                pytest.fail("No receiver")
            for msg in (b"bad", b"\xff" * 8, bytes(8), b"\x00" * 7 + b"\x05\x10", (42).to_bytes(8, "big")):
                sock.sendto(msg, ("127.0.0.1", second))
            latest = wait(second, "received")
            assert next(x["value"] for x in latest["samples"] if x["stream"] == "received") == 1
        children = Path(f"/proc/{task.pid}/task/{task.pid}/children").read_text().split()
        assert len(children) == 1
        os.kill(int(children[0]), signal.SIGKILL)
        assert task.wait(timeout=5) != 0
        assert b"exited" in task.stderr.read()


def test_background_tty_refuses_to_show_key():
    script = """
from unittest.mock import patch, mock_open
import local
tty = mock_open()
with patch('builtins.open', tty), patch('os.tcgetpgrp', return_value=-1):
    try:
        local.reveal('test')
    except SystemExit:
        pass
    else:
        raise AssertionError("background disclosure")
tty().write.assert_not_called()
"""
    subprocess.run([sys.executable, "-c", script], check=True, cwd=EXAMPLE, timeout=5)
