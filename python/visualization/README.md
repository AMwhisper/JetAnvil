# JetAnvil Visualization for Python

[简体中文](README.zh-CN.md) · [IPC contract](../../contracts/visualization/v1/README.md)

This source preview runs on Linux with CPython 3.10 or newer. Put the `jetanvil_viz` directory beside your entry script, including the HTML, JavaScript and CSS files. Deploy the entire directory. The service needs only the standard library. No package installation, system service or change to the extension is required.

```python
import time
import jetanvil_viz as viz

with viz.start(port=5100) as dashboard:
    if not dashboard.active:
        print(dashboard.error)
    for count in range(600):
        dashboard.value("processed", count, label="Processed", unit="frames")
        time.sleep(0.1)
```

Open the [existing Web application](../../docs/vscode/web-apps.md) on device port 5100 at path `/` through JetAnvil. For a second project, use another device port. The listener accepts IPv4 loopback with a localhost or 127.0.0.1 Host header, including a forwarded port. **Other users of the device or forwarding host can read these values.** Publish no secrets. This preview does not support public exposure, proxy hostnames or writes.

- Start explicitly with a dedicated port from 1024 to 65535. Starting a local child is synchronous with a five-second handshake deadline. If unavailable, the session disables itself. Check `active` and `error`. Invalid port arguments raise ValueError.
- Use a stable lowercase stream ID such as `frame_time`, with a fixed label and unit. Up to 64 streams are available. Values are finite floats, safe integers or None. Non-finite floats become missing values. Invalid or changed metadata, an invalid value or an inactive session returns False. An accepted sample may be replaced by a newer pending sample. Inspect `dropped` for this count.
- A background thread sends samples to a child in the same process group. The browser requests the latest values once per second. On process replacement, reload the page. Forked workers cannot reuse the parent session.
- Use a context manager or call `close()`. The child exits with the session. No values persist after exit. A stalled child may lose pending samples during bounded shutdown.
- Convert NumPy scalars with float() or .item() before calling value().

## Optional live preview

Use `viz.start(port=5100, preview=True)` and call `dashboard.image(frame)` from the frame loop. The publisher needs NumPy and OpenCV with JPEG support. There is no camera dependency. Reserve the stream name `video` and one stream slot. **Users on either loopback host can see every published image.** Use non-sensitive footage and trusted hosts.

- Submit a uint8 NumPy array, grayscale (H × W) or BGR (H × W × 3), at most 4096 per side and 8,294,400 pixels total. Strided views work. After acceptance the array can be reused. One frame may be encoding and one waiting. Newer pending frames replace older ones. Check `images_dropped` for replacements and JPEG size drops.
- No viewer, invalid input, a busy copy, disabled preview or the 10 fps cap returns False. True means queued. JPEG encoding runs asynchronously at quality 75. Frames above 4 MiB are skipped. See `image_error` for invalid inputs, oversize images and encoder errors. Restart the session after a permanent failure. A stalled native encoder can retain a daemon thread after close.
- Up to three viewers share the MJPEG stream. A slow viewer skips frames or disconnects. Click **Retry preview** to try again. The last viewer leaving turns off demand after a short delay. An in-flight encode may finish. Metrics continue if preview fails.

## Value history

Choose **History** beside up to four values. Each chart shows up to 60 seconds of **receiver time** ending at the last snapshot. An orange mark records a missing value even when a later value arrives in the same 200 ms bucket. The line breaks there and across intervals longer than three seconds. “No update for …” describes the age of the latest sample, including for intentionally slow sources.

Only the last received value per bucket survives. The displayed minimum and maximum refer to these points. Publisher backpressure and aggregation can hide peaks. The service keeps at most 300 buckets per stream in memory and omits expired data. A disconnected page retains the last snapshot until reconnection. A replacement session clears the old display and requires a reload.
