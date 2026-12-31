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

## Use VS Code

Open the generated parent directory. Connect to a trusted SSH target, then **Deploy and Run** the receiver followed by replay. Review both forwarding prompts. Under **Sessions**, open each page with **Open in Browser**. Inspect the receiver's latest frame number, the replay image and **History**. Stopping replay should leave the receiver accessible. Disconnect to close the forwards.

To edit display gain, launch the replay with **Debug in VS Code** and set a breakpoint in the loop just before `dashboard.poll(apply)`. Inspect `dashboard.write_key` in the Variables view on a private workstation. Resume before applying changes. Open the verified numeric 127.0.0.1 forward, unlock, move the slider and press **Apply**. Use **Release control** when done. A long breakpoint during a pending change can freeze writes. See the [SDK guide](../../python/visualization/README.md#optional-display-settings).

## Try it without a device

Start the generated receiver and then the standalone replay from separate terminals on the same trusted workstation.

```sh
python3 /tmp/jetanvil-demo/receiver/main.py
```

```sh
python3 examples/visualization/local.py --video /tmp/jetanvil-demo/replay/replay.avi --controls --show-key
```

Open [replay](http://127.0.0.1:5100/) and [receiver](http://127.0.0.1:5101/). Stop both with Ctrl+C. The optional local launcher shows the temporary key once on the foreground controlling terminal. It is excluded from the deployed projects. Do not use this option on shared accounts, in recorded terminals, with tmux logging or during screen sharing. Terminal scrollback may retain the key. Close the session after use.
