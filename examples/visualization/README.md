# Two local dashboards

[简体中文](README.zh-CN.md) · [SDK](../../python/visualization/README.md)

This synthetic example uses the roles of Autoaim_2026 and comm_node. It contains no private application, model, camera driver, ROS graph or serial control. A replay process sends a frame number to a receiver on IPv4 loopback. The receiver counts valid eight-byte messages. UDP can drop frames. It is unauthenticated and carries no commands.

## Create a workspace

From the repository root on Linux, with Python 3.10 or later, use a **new directory**.

```sh
python3 examples/visualization/prepare.py /tmp/jetanvil-demo --sample --controls
```

- The generator writes a workspace and two independent Project v2 directories with new IDs. It copies the source SDK into each. Each generated project can be deployed without a Python package index.
- Omit `--sample` for a standard-library-only run marked **Counter only**. With `--sample`, the generator creates six seconds of moving shapes. For an existing trusted file use `--video path/to/file.avi` instead. Only local regular MJPEG AVI files up to 64 MiB, 1920 × 1080 and 3,600 frames are supported. Playback repeats at about 10 fps. Both sample generation and playback need NumPy and OpenCV with FFmpeg. Missing video support stops replay with an error.
- Omit `--controls` for read-only viewing. Change device ports with `--ports 5100 5101`. The receiver needs its port for both TCP and UDP. Keep both projects on one host.

## Use a C++ receiver

Add `--cpp-receiver` for a [read-only C++ dashboard](../../cpp/visualization/README.md). Replay still uses Python. Install CMake, a C++17 compiler and `libjsoncpp-dev` on the workstation.

```sh
python3 examples/visualization/prepare.py /tmp/ja-mixed --sample --cpp-receiver
cmake -S /tmp/ja-mixed/receiver/src -B /tmp/ja-mixed/build
cmake --build /tmp/ja-mixed/build
/tmp/ja-mixed/build/receiver
```

Run `python3 /tmp/ja-mixed/replay/main.py --video` in a second terminal. Check the count and frame number on the [receiver](http://127.0.0.1:5101/) alongside [replay](http://127.0.0.1:5100/). Stop replay and check that the receiver stays accessible. The sample defaults to a local build. To build on an ARM64 Jetson, set `location: target` under the receiver's `build` and [prepare the compiler and JsonCpp on the device](../../docs/guide.en.md). An x86-64 workstation binary cannot run directly on Jetson.

## Use VS Code

Open the generated parent directory. Connect to a trusted SSH target, then **Deploy and Run** the receiver followed by replay. Review both forwarding prompts. Under **Sessions**, click each page to open it in VS Code, or choose **Open Web Application** on the session and then **Open in Browser**. Inspect the receiver's latest frame number, the replay image and **History**. Stopping replay should leave the receiver accessible. Disconnect to close the forwards.

Use **Run** for replay with `--controls`. Click its home page under **Sessions**. When **Control granted** appears, adjust the display gain, choose **Apply** and check the confirmed value. The receiver stays read only. Refreshing the replay page rechecks control. Reopening it from JetAnvil lets the new page take control. Choose **Release control** when done. Read the [SDK guide](../../python/visualization/README.md#optional-display-settings) before sharing access.

## Try it without a device

Start the generated receiver and then the standalone replay from separate terminals on the same trusted workstation.

```sh
python3 /tmp/jetanvil-demo/receiver/main.py
```

```sh
python3 examples/visualization/local.py --video /tmp/jetanvil-demo/replay/replay.avi --controls
```

From a third terminal on a trusted Linux desktop, open the writable page without printing a key.

```sh
cd /tmp/jetanvil-demo/replay
python3 -m jetanvil_viz open --port 5100
```

Open the [receiver](http://127.0.0.1:5101/) separately. The [plain replay link](http://127.0.0.1:5100/) grants no access to settings. Stop both processes with Ctrl+C. The old `--show-key` switch has been removed. The desktop opener can see a 30-second invitation and the browser can retain it in history. Use a private profile and never share this URL.
