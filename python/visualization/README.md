# JetAnvil Visualization for Python

[简体中文](README.zh-CN.md) · [Two-project example](../../examples/visualization/README.md) · [IPC contract](../../contracts/visualization/v1/README.md)

This source preview runs on Linux with CPython 3.10 or newer. Put the `jetanvil_viz` directory beside your entry script, including the HTML, JavaScript and CSS files. Deploy the entire directory. The service needs only the standard library. No package installation, system service or change to the extension is required.

For direct Python launches, place the SDK beside `runtime.entry`. If `main.py` imports the dashboard through `lib/plot.py`, put it beside `main.py`. **Check for Jetson** distinguishes files missing locally from files omitted in **File Selection**.

For a conventional ROS 2 Python package, put the folder beside `setup.py`. Include `jetanvil_viz` in `packages` and add `"jetanvil_viz": ["index.html", "parameters.js", "view.css", "view.js"]` to `package_data`. Preserve existing entries and rebuild with colcon. The check verifies files on disk. It cannot confirm that the build script includes them in the installed package.

```python
import time
import jetanvil_viz as viz

with viz.start(port=5100, title="Autoaim_2026") as dashboard:
    for count in range(600):
        dashboard.value("processed", count, label="Processed", unit="frames")
        time.sleep(0.1)
```

Open the [existing Web application](../../docs/vscode/web-apps.md) on device port 5100 at path `/` through JetAnvil. For a second project, use another device port. The listener accepts IPv4 loopback with a localhost or 127.0.0.1 Host header, including a forwarded port. **Other users of the device or forwarding host can read these values.** Publish no secrets. This preview does not support public exposure or proxy hostnames. Writes are disabled by default.

- Choose a dedicated **device port** from 1024 to 65535. The browser address can show a different forwarded port. The start waits up to a second for a run that has just crashed to leave the port. A remaining conflict names the busy port on stderr. If startup fails, check `active` and `error`. The handshake has a five-second deadline. Invalid port or title arguments raise `ValueError`.
- Give each project a short, public `title` (1–128 UTF-8 bytes). Without one, the SDK tries the verified project link or custom deployment folder during Run. For a local script it looks up to four levels for a project marker, then uses the script folder, or the name of a command in `bin`. The name of a home folder is never shown. If no suitable name is available, the page shows only the device port.
- Call `dashboard.value("Motor temperature", x, unit="°C")` and then `dashboard.value("Motor temperature", y)`. Names accept visible text up to 128 UTF-8 bytes without control characters, including spaces and non-Latin characters. Existing v1 IDs stay unchanged unless reserved for preview. Other names map to stable IDs. A collision rejects the later stream. An explicit `label` overrides the name. Labels and nonempty units must contain visible text without control characters. Omitted labels and units keep their initial values. Changing either requires a new stream.
- Use Python or NumPy real scalars. Integers must be in ±(2⁵³ − 1). Use `int(flag)` for a boolean or `x.item()` for a single real element. Arrays, tensors and complex numbers are rejected. Use `None` for gaps. NaN and infinity also mark gaps.
- Use at most 64 streams including preview. Invalid samples and inactive sessions return `False`. Check stderr for the first rejection per stream. Warnings are bounded. A newer sample can replace a pending one on the same stream. See `dropped` for the count.
- A background thread sends samples to a child in the same process group. The browser requests the latest values once per second. On process replacement, reload the page. Forked workers cannot reuse the parent session.
- Use a context manager or call `close()`. The child exits with the session. No values persist after exit. A stalled child may lose pending samples during bounded shutdown.

## Optional live preview

Use `viz.start(port=5100, preview=True)` and call `dashboard.image(frame)` from the frame loop. The publisher needs NumPy and OpenCV with JPEG support. There is no camera dependency. Preview uses one slot. A numeric sample named `video` gets a separate ID. **Users on either loopback host can see every published image.** Use non-sensitive footage and trusted hosts.

- Submit a uint8 NumPy array, grayscale (H × W) or BGR (H × W × 3), at most 4096 per side and 8,294,400 pixels total. Strided views work. After acceptance the array can be reused. One frame may be encoding and one waiting. Newer pending frames replace older ones. Check `images_dropped` for replacements and JPEG size drops.
- No viewer, invalid input, a busy copy, disabled preview or the average rate limit of 10 fps returns False. True means queued. JPEG encoding runs asynchronously at quality 75. Frames above 4 MiB are skipped. See `image_error` for invalid inputs, oversize images and encoder errors. Restart the session after a permanent failure. A stalled native encoder can retain a daemon thread after close.
- The dashboard reuses its HTTP connections. If a picture transfers faster than the wait for a response, it can request one more in advance. On a slow transfer it waits for the current picture and skips intermediate frames. A paused tab resumes with a recent image. After several seconds without a new image, a notice appears above the values. Values and controls refresh independently.
- The dashboard and existing `/stream.mjpg` clients share three concurrent preview slots. Close another viewer if all slots are busy. Use **Retry preview** after a connection error. After the last request, prefetch can keep encoding active for another 250 ms before demand drops. An in-flight encode may finish.

## Value history

The first two charts open automatically. Use **History** to change the selection, up to four charts. This tab remembers your choices for the same title and device port when session storage is available. Integer counts stay exact. Hover over a value or its range to read the full precision. Each chart shows up to 60 seconds of **receiver time** ending at the last snapshot. An orange mark records a missing value even when a later value arrives in the same 200 ms bucket. The line breaks there and across intervals longer than three seconds. “No update for …” describes the age of the latest sample, including for intentionally slow sources.

Only the last received value per bucket survives. The displayed minimum and maximum refer to these points. Publisher backpressure and aggregation can hide peaks. The service keeps at most 300 buckets per stream in memory and omits expired data. A disconnected page retains the last snapshot until reconnection. A replacement session clears the old display and requires a reload.

## Optional display settings

Keep the default read-only mode on shared or untrusted hosts. To let a viewer change non-critical display settings, pass a dictionary such as `parameters={"grid": viz.Parameter(False), "opacity": viz.Parameter(0.5, 0.0, 1.0)}` to `start`. The initial values must match the application's actual settings. Use at most 16 parameters. Everyone with loopback access can read their last confirmed values.

1. In the application loop call `dashboard.poll(handler)` on the thread that started the session, ideally every 100 ms or faster. It processes at most one change. Your synchronous `handler(name, value)` must apply the value before returning True or leave it unchanged and return False. The SDK cannot interrupt callbacks. Keep the handler short. Do not modify the parameter elsewhere.
2. Start the project with **Run** in desktop VS Code. On a trusted workstation, click the verified HTTP home page under **Sessions** to open it in VS Code. To use your browser instead, choose **Open Web Application** on the session and then **Open in Browser**. Check the forwarded address starts with `http://127.0.0.1:`. If the device Runner and SDK both support invitations, the browser receives control. Automatic opens, **Copy URL**, iframes, named routes, Remote SSH extension hosts, debug sessions and ordinary Web apps receive no invitation.
3. Look for **Control granted**. Drag a slider or type a number, choose **Apply** and check the confirmed value. Moving a slider only edits a draft. Integer spans above 10,000 use 1,000 slider steps. Type an exact value between steps. Extreme ranges have only a number field. Choose **Release control** when finished. Redeeming another invitation revokes the previous token. Refresh checks the token in this tab's session storage before enabling edits. Reconnecting also checks the token. Control lasts until you release it, another page takes over or the application ends. A change already sent can still complete after a takeover.
4. Images and charts stay live while a change is pending. The dashboard admits one edit at a time. After a refresh it matches your edit using tab storage. Only the last result per setting is retained. If no confirmation arrives, check the current value. The SDK never resends an edit automatically.
5. A handler that starts within 30 seconds can finish later. If the page still shows a wait after 30 seconds, check that the application calls `poll`. Only **Expired before processing** confirms the handler was skipped. Rejection and expiry keep your draft on the current page.
6. Each handler must set one independent, non-critical display setting to an absolute value. An exception or invalid return marks just that setting **Value unknown**. Check the application terminal for the cause or inspect `dashboard.parameter_error`. Correct the problem and set that value again. If the control channel fails or a protocol error occurs, inspect the application and restart the session. See the [parameter contract](../../contracts/visualization/v1/README.md).

**Trusted Linux desktop only.** For a local process launched outside JetAnvil, run `python3 -m jetanvil_viz open --port 5100` from the folder containing the SDK. It verifies the local listener and calls `xdg-open`. Other processes under the same Linux account can request access to a standalone dashboard. A managed Run accepts requests only from its launching Runner. Use trusted accounts and a private browser profile.

The integrated browser can reuse an open tab. If VS Code only offers an iframe, JetAnvil opens the invited page in your external browser. The browser can store session data on disk. Duplicating a tab can copy its control token. Use **Release control** before leaving a shared workstation.

An unused invitation expires after 30 seconds. The page removes it from the address bar, but it may remain in browser history or be visible to the desktop opener. Do not share invitation URLs. If tab storage is disabled, reopen from JetAnvil after refreshing. For a manual unlock, obtain `dashboard.write_key` through a trusted debugger and select **Unlock** on the verified page. Keep this key out of logs, URLs, terminal output and deployment files.

The HTTP listener is unencrypted. Use only on trusted loopback hosts and over verified SSH forwarding. Never publish it to the network or use it for safety-critical controls.
