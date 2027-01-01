# Live values, images and display settings in C++17

[简体中文](README.zh-CN.md) · [Two-project example](../../examples/visualization/README.md) · [Python SDK](../../python/visualization/README.md)

Publish numbers, gaps and an optional image from a Linux process. The application serves the dashboard in its own process. It needs no Python interpreter, sidecar, display or external page files. JetAnvil's remote deployment tools still use their existing Runner. The page starts read-only. You can opt in to application-confirmed settings.

## Add the SDK

Copy this directory into your project as `jetanvil_viz`. On Ubuntu the build needs CMake 3.16+, a C++17 compiler with GNU vector extensions (tested with GCC 11) and `libjsoncpp-dev`. In the CMake file that defines your application target, link it after creating the target.

```cmake
add_subdirectory(jetanvil_viz)
target_link_libraries(my_app PRIVATE JetAnvil::viz)
```

Match the signature already used for your application target. Omit `PRIVATE` here if earlier `target_link_libraries` calls use the plain form, including calls made by ROS 2's `ament_target_dependencies`.

JsonCpp is private to the implementation. CMake compiles and links a test program with the selected toolchain without running the binary. Use one compatible JsonCpp version throughout the application. With a shared JsonCpp build, the device must also have the matching runtime library. Inspect the executable's actual requirements with `readelf -d`. With the matching extension, [device checks](../../docs/guide.en.md#build-and-deploy-projects) use the actual library names in the deployed binary. A confirmed missing dependency or symbol version blocks the new launch before JetAnvil stops an existing session.

Create one long-lived session and publish from your loop. The [complete receiver](../../examples/visualization/cpp/receiver.cpp) uses the same port for its independent UDP input. This demo deliberately exits when its dashboard stops. A production receiver can keep processing messages.

```cpp
#include <jetanvil_viz/viz.hpp>

jetanvil::viz::Session view({5101, "comm_node"});
// Inside the application's update loop:
view.value("received", count, {}, "Messages received");
if (sensor_ready) view.value("电机温度", temperature, "°C");
else view.value("电机温度", nullptr, "°C");
```

- Open [the page](http://127.0.0.1:5101/) locally. For a remote project, declare this device port in [Web applications](../../docs/guide.en.md#access-a-web-application-on-the-device), then use **Sessions** to open the forwarded address. Use trusted hosts. Other local processes can read these values.
- By default, startup failure and the first rejection per name are reported to standard error on a best-effort basis, up to 65 names. The 64-stream limit is reported only once. For real-time threads or application-managed logging, use `jetanvil::viz::Session view({5101, "comm_node", false})` and check return values and `error()`.
- Choose a different TCP port from 1024 to 65535 per process. A bind failure leaves `active()` false with an English message in `error()`. The application decides whether to continue. An omitted title uses the executable name.
- `value(name, number, unit, label)` returns false for a rejected sample. A name defaults to its own label. Omit trailing metadata to reuse the first accepted values. A null pointer in either metadata position omits that field. Use visible UTF-8 text without controls, up to 128 bytes per title, name or label and 32 per unit. Keep up to 64 fixed names. Avoid generating a name per frame.
- Use integers between −(2⁵³−1) and 2⁵³−1 or floating-point values. Booleans fail to compile. A nonfinite value or `nullptr` marks a gap. Several threads may publish, independently of network I/O. Finish calls before the object is destroyed. `close()` stops the worker and is safe to repeat. After a fork the inherited session is inactive.
- The server embeds the four assets shared with Python. After editing the Python originals, run `npm run generate` at the repository root, then update copied folders and rebuild.

**Check for Jetson** recognizes literal `add_subdirectory(jetanvil_viz)` entries in CMakeLists.txt, including project-relative paths and the `${CMAKE_CURRENT_SOURCE_DIR}/` prefix. JetAnvil builds from the selected files on both the workstation and the device. Include the SDK in **File Selection** and in any selected deployment groups. Without a JetAnvil build, the check only looks for SDK files locally. Check other variables and conditional build logic manually.

## Show an image

Enable a single preview when creating the session. For a project already using OpenCV, link your usual OpenCV libraries and pass a CPU `cv::Mat`. The adapter supports 8-bit gray, BGR and BGRA, including non-contiguous regions.

```cpp
#include <jetanvil_viz/opencv.hpp>

jetanvil::viz::Options options{5100, "Autoaim_2026"};
options.preview = true;
jetanvil::viz::Session dashboard(options);

// Inside the application loop, while the CPU matrix is still valid:
dashboard.image(jetanvil::viz::opencv(frame));
dashboard.value("fps", fps, "Hz");
```

Without OpenCV, include only `<jetanvil_viz/viz.hpp>` and call `dashboard.image({data, bytes, width, height, stride, jetanvil::viz::PixelFormat::BGR8})`. Supply the accessible byte count from `data`, dimensions in pixels and row stride in bytes. Keep the pixels readable and unchanged until the call returns. Use `Gray8`, `BGR8`, `RGB8`, `BGRA8` or `RGBA8`. Alpha is ignored. The SDK uses its own JPEG encoder and needs no image library.

- One preview reserves the `video` stream ID, leaving 63 value names. A numeric value called `video` uses a hashed ID. The preview defaults to off.
- `image()` returns true when it has copied a frame. With no demand, including after the 250 ms follow-up window, it returns false without copying. It also skips busy calls and limits input to an average of 10 fps. Encoding runs in the background with room for one waiting copy. A newer submission can replace that copy.
- Each side must be 1–4096 pixels, with at most 8,294,400 pixels total. JPEG quality is 75. `images_dropped()` counts replaced copies and JPEGs over 4 MiB. Check `image_error()` for invalid input while subscribed or an encoder failure. By default, the first image error observed by the publisher is also reported to standard error. Set `diagnostics = false` to silence it. A successful encode clears the message. Preview failure leaves values available.

## Confirm display settings from the application

Leave `parameters` empty for a read-only dashboard. On a trusted machine you can declare up to 16 independent, non-critical display settings. Names must be unique and match `[a-z][a-z0-9_-]{0,63}`. Start with the actual values used by the application. Numeric bounds are inclusive. Integers must fit the same safe range as samples. Use finite bounds and values for real settings.

```cpp
#include <jetanvil_viz/viz.hpp>

namespace viz = jetanvil::viz;
bool grid = false;
int lineWidth = 2;
double opacity = 0.5;
viz::Options options{5100, "Replay"};
options.parameters = {
    viz::Parameter::toggle("grid", grid),
    viz::Parameter::integer("line-width", lineWidth, 1, 10),
    viz::Parameter::real("opacity", opacity, 0, 1),
};
viz::Session dashboard(options);

// Call this inside the display loop before drawing the next frame.
dashboard.poll([&](std::string_view name, const viz::Setting& value) -> bool {
    if (name == "grid") grid = std::get<bool>(value);
    else if (name == "line-width") lineWidth = static_cast<int>(std::get<std::int64_t>(value));
    else if (name == "opacity") opacity = std::get<double>(value);
    else return false;
    return true;
});
```

On desktop VS Code, use a regular **Run**. In **Sessions** choose **Open in VS Code** or **Open in Browser** on the verified HTTP home page (`/`). The page has 30 seconds to redeem a single-use invitation on `http://127.0.0.1`. Opening a second page this way transfers control only after redemption. Each dashboard has independent control, even in the same process. Give each its own port. Opening the forwarded address directly does not issue an invitation.

For a standalone application on a trusted Linux desktop, the optional [desktop command](../../python/visualization/README.md) from this checkout can also open a local C++ dashboard. From `python/visualization`, run `python3 -m jetanvil_viz open --port 5101` with the actual port. It trusts the local account. The C++ application still runs without Python. Do not run this command against an SSH forward.

1. If the page is still read-only, transfer the result of `write_key()` through a private channel. Keep it out of logs, command lines and URLs. Open the HTTP page on `127.0.0.1`, paste it in **Write key** and choose **Unlock**. Everyone with local access can read confirmed values. A new unlock takes over control. Use **Release control** when done.
2. Edit a field, then choose **Apply**. Call `poll` regularly. It runs at most one handler on the calling thread. Different threads may take turns. Concurrent or recursive polls return `PollResult::Busy`. Use your application's own synchronization when sharing variables between threads. No work returns `Idle`.
3. Set one absolute value before returning true (`Applied`). To refuse the change, leave it unchanged and return false (`Rejected`). After 30 seconds an unstarted change is skipped on the next poll (`Expired`). The SDK never interrupts a running handler. If it throws, only that value becomes unknown (`Failed`). Inspect `parameter_error()` and apply a new value to recover.
4. The [receipt](../../contracts/visualization/v1/README.md#optional-parameter-side-channel) survives a dropped HTTP response or a change of control while the session is alive. A delayed page cannot repeat an old revision. Do not set the same value from a second source. Always finish calls before destroying the session.

## Shared read-only HTTP behavior

The [same test](../../tests/integration/test_visualization_http.py) runs against both SDKs. C++ has no publisher-to-child IPC. No endpoint reads files from request paths.

| Request | Result |
| --- | --- |
| GET or HEAD on `/`, `/view.css`, `/view.js`, `/parameters.js` | Fixed UTF-8 assets. HEAD preserves the length and omits the body. |
| GET `/frame.jpg?session=<id>&after=-1` | When enabled the snapshot includes `preview`. Use the last `X-Seq` in place of `-1` for later requests. Add `&soon=1` for continuous viewing. An idle request returns 204 after one second. Up to three concurrent requests share frames. A fourth gets 503. C++ serves single frames only. |
| GET `/api/snapshot` | A fresh 32-digit lowercase hex session ID per start, title, device port, latest samples in registration order and an empty history object. |
| GET `/api/snapshot?session=<id>&history=a,b` | At most four distinct stream IDs. Invalid syntax returns 400, a stale session 409 and an unknown stream 404. |

Each sample carries `v=1`, `type=sample`, `payload_length=0`, `session`, `stream`, `label`, `unit`, `value`, zero-based `seq`, elapsed microseconds `t_us` and `age_ms`. Except for reserved names, IDs matching `[a-z][a-z0-9_-]{0,63}` keep their spelling. Others use `s-` and the first 24 hex digits of the UTF-8 name's SHA-256. Collisions are rejected. History entries are `[age_ms, value, gap]`, oldest first. Each 200 ms bucket retains its last value and any gap. Points expire at 60 seconds, up to 300 per stream. The most recent sample remains visible.

Only IPv4 loopback is bound. Host must identify localhost or 127.0.0.1, optionally with the forwarded port. Cross-site snapshot reads return 403. Writes return 405 unless settings are enabled. The settings endpoints require same-origin loopback HTTP/1.1 and a JSON object up to 2048 bytes. The server allows 16 clients, 8 KiB of headers in two seconds and 128 KiB per snapshot. Successful HTTP/1.1 GET snapshots can reuse a connection, idle for up to 1.5 seconds. A slow client never holds the samples lock.
