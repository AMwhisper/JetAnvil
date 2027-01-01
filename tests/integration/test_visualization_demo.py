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
def process(args, cwd, *, native=False, **options):
    task = subprocess.Popen(args if native else [sys.executable, "-B", *args], cwd=cwd, start_new_session=True,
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


def build_native(root):
    assert not list(root.rglob("*.py"))
    build = root.parent / ("build-" + root.name)
    subprocess.run(["cmake", "-S", root / "src", "-B", build, "-DCMAKE_BUILD_TYPE=Release"], check=True)
    subprocess.run(["cmake", "--build", build, "-j2"], check=True)
    subprocess.run(["cmake", "--install", build, "--prefix", root / "artifacts"], check=True)


def command(root):
    config = json.loads((root / "jetanvil.yaml").read_text())["runtime"]
    return [config["entry"], *config["args"]]


def test_native_generator_arguments_and_build_hosts(tmp_path):
    def run(*args):
        return subprocess.run([sys.executable, "-IB", EXAMPLE / "prepare.py", tmp_path / "demo", *args],
                              cwd=tmp_path, capture_output=True, timeout=5)

    for args in (["--cpp", "--sample"], ["--cpp", "--video", "a.avi"],
                 ["--cpp", "--cpp-receiver"], ["--local-build"]):
        assert run(*args).returncode == 2
        assert not (tmp_path / "demo").exists()
    assert run("--cpp").returncode == 0
    demo.prepare(tmp_path / "mixed", cpp_pattern=True, local_build=True)
    for member in ["receiver", "replay"]:
        root = tmp_path / "demo" / member
        assert json.loads((root / "jetanvil.yaml").read_text())["build"]["location"] == "target"
        assert "--controls" not in command(root)
        assert set((root / "src").glob("*.cpp")) == {root / "src" / (member + ".cpp")}
    local = tmp_path / "mixed/replay/jetanvil.yaml"
    assert json.loads(local.read_text())["build"]["location"] == "local"
    assert (tmp_path / "mixed/receiver/main.py").is_file()


@pytest.mark.parametrize("cpp", [False, True])
def test_synthetic_two_project_video(tmp_path, cpp):
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    first, second = ports()
    workspace = tmp_path / "generated"
    demo.prepare(workspace, ports=(first, second), controls=True, sample=True, cpp_receiver=cpp)
    demo.prepare(tmp_path / "copy", video=workspace / "replay/replay.avi")
    replay = workspace / "replay"
    receiver = workspace / "receiver"

    if cpp:
        build_native(receiver)
    with process(command(receiver), receiver, native=cpp) as task:
        if cpp:
            wait_for_receiver(second)
            assert not Path(f"/proc/{task.pid}/task/{task.pid}/children").read_text().strip()
            check_datagrams(second)
        with process(command(replay), replay):
            data = wait(first, "sequence")
            assert data["parameters"]["items"][0]["name"] == "gain"
            other = wait(second, "received")
            assert data["session"] != other["session"]
            assert "parameters" not in other
            if cpp:
                until = time.monotonic() + 4
                while True:
                    rows = {s["stream"]: s["value"] for s in get(second)["samples"]}
                    if rows["received"] > 1 and 0 < rows["last"] != 42:
                        break
                    assert time.monotonic() < until
                    time.sleep(.05)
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


def test_show_key_is_no_longer_an_option(tmp_path):
    first, second = ports()
    for options in (["--show-key"], ["--controls", "--show-key"]):
        task = subprocess.run([sys.executable, str(EXAMPLE / "local.py"), "--port", str(first),
                               "--receiver", str(second), *options], cwd=tmp_path, capture_output=True,
                              start_new_session=True, timeout=6)
        assert task.returncode != 0
        assert b"Temporary display key" not in task.stdout + task.stderr


@contextmanager
def controlled_replay(tmp_path, first, second, cpp):
    if not cpp:
        video = tmp_path / "synthetic.avi"
        demo.make_video(video)
        args = [str(EXAMPLE / "local.py"), "--controls", "--video", str(video),
                "--port", str(first), "--receiver", str(second)]
        with process(args, tmp_path) as task:
            yield task
        return

    workspace = tmp_path / "pair"
    subprocess.run([sys.executable, "-IB", EXAMPLE / "prepare.py", workspace, "--cpp", "--controls",
                    "--local-build", "--ports", str(first), str(second)], check=True)
    sender, receiver = workspace / "replay", workspace / "receiver"
    for root in sender, receiver:
        build_native(root)
    options = dict(native=True, env={"PATH": "/nonexistent"})
    with process(command(receiver), receiver, **options) as server:
        wait_for_receiver(second)
        with process(command(sender), sender, **options) as task:
            before = wait(second, "received")
            assert "parameters" not in before
            for app in server, task:
                assert not Path(f"/proc/{app.pid}/task/{app.pid}/children").read_text().strip()
            yield task
            latest = {item["stream"]: item["value"] for item in get(second)["samples"]}
            assert 0 < latest["received"] <= latest["last"]
        assert get(second)["session"] == before["session"]


@pytest.mark.parametrize("cpp", [False, True])
def test_standalone_gain_confirmation_changes_video_without_logging_key(tmp_path, cpp):
    sys.path.insert(0, str(demo.SDK.parent))
    try:
        from jetanvil_viz import __main__ as desktop
    finally:
        sys.path.pop(0)

    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    first, second = ports()

    def post(action, body):
        conn = http.client.HTTPConnection("127.0.0.1", first, timeout=4)
        try:
            conn.request("POST", "/api/" + action, json.dumps(body),
                         {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{first}"})
            with conn.getresponse() as res:
                return json.loads(res.read())
        finally:
            conn.close()

    with controlled_replay(tmp_path, first, second, cpp) as task:
        session = wait(first, "sequence")["session"]
        invitation = desktop._request(desktop._listener(first), first)
        assert invitation["session"] == session
        token = post("redeem", invitation)["token"]
        response = post("change", dict(session=session, token=token, name="gain",
                                       value=.25, revision=0, operation="a" * 32))
        assert response["status"] == "applied"
        deadline = time.monotonic() + 3
        after = -1
        while time.monotonic() < deadline:
            if cpp:
                earliest = next(s["value"] for s in get(first)["samples"] if s["stream"] == "sequence")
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
                        if cpp:
                            assert frame.shape == (270, 480, 3)
                            rows = {item["stream"]: item["value"] for item in get(first)["samples"]}
                            assert rows["gain"] == .25
                            # HTTP and the encoder run independently. Allow a newer sample in the snapshot.
                            centers = np.where(frame[132, :, 1] > 34)[0]
                            assert centers.size > 36
                            assert any(abs(centers.mean() - (36 + 7 * ((n - 1) % 60))) < 3
                                       for n in range(max(1, earliest - 1), rows["sequence"] + 2))
                        break
            finally:
                conn.close()
        else:
            pytest.fail("The preview did not show the confirmed gain")
        stale = post("change", dict(session=session, token=token, name="gain", value=1.0,
                                    revision=0, operation="b" * 32))
        assert stale["status"] == "stale"
    output = task.stdout.read() + task.stderr.read()
    if invitation["ticket"].encode() in output or token.encode() in output:
        pytest.fail("An invitation or token reached the application logs.")


def test_invalid_datagrams_and_dashboard_exit(tmp_path):
    _, second = ports()
    demo.prepare(tmp_path / "demo", ports=(5100 if second != 5100 else 5110, second))
    receiver = tmp_path / "demo/receiver"
    with process(["main.py", "--port", str(second)], receiver) as task:
        wait_for_receiver(second)
        check_datagrams(second)
        children = Path(f"/proc/{task.pid}/task/{task.pid}/children").read_text().split()
        assert len(children) == 1
        os.kill(int(children[0]), signal.SIGKILL)
        assert task.wait(timeout=5) != 0
        assert b"exited" in task.stderr.read()


def wait_for_receiver(port):
    for _ in range(100):
        try:
            if get(port)["samples"]:
                return
        except OSError:
            pass
        time.sleep(.03)
    pytest.fail("No receiver")


def check_datagrams(port):
    with socket.socket(type=socket.SOCK_DGRAM) as sock:
        for msg in (b"bad", b"\xff" * 8, bytes(8), b"\x00" * 7 + b"\x05\x10", (42).to_bytes(8, "big")):
            sock.sendto(msg, ("127.0.0.1", port))
        latest = wait(port, "received")
        assert next(x["value"] for x in latest["samples"] if x["stream"] == "received") == 1
