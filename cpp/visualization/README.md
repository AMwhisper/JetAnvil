# Live values in C++17

[简体中文](README.zh-CN.md) · [Two-project example](../../examples/visualization/README.md) · [Python SDK](../../python/visualization/README.md)

Publish numbers and gaps from a Linux process. This preview serves the read-only dashboard in the application itself. It needs no Python interpreter, sidecar, display or external page files. JetAnvil's remote deployment tools still use their existing Runner. Image and parameter APIs are currently available in Python only.

## Add the SDK

Copy this directory into your project as `jetanvil_viz`. On Ubuntu the build needs CMake 3.16+, a C++17 compiler and `libjsoncpp-dev`. In the CMake file that defines your application target, link it after creating the target.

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

## Shared read-only HTTP behavior

The [same test](../../tests/integration/test_visualization_http.py) runs against both SDKs. C++ has no publisher-to-child IPC. No endpoint reads files from request paths.

| Request | Result |
| --- | --- |
| GET or HEAD on `/`, `/view.css`, `/view.js`, `/parameters.js` | Fixed UTF-8 assets. HEAD preserves the length and omits the body. |
| GET `/api/snapshot` | A fresh 32-digit lowercase hex session ID per start, title, device port, latest samples in registration order and an empty history object. |
| GET `/api/snapshot?session=<id>&history=a,b` | At most four distinct stream IDs. Invalid syntax returns 400, a stale session 409 and an unknown stream 404. |

Each sample carries `v=1`, `type=sample`, `payload_length=0`, `session`, `stream`, `label`, `unit`, `value`, zero-based `seq`, elapsed microseconds `t_us` and `age_ms`. IDs matching `[a-z][a-z0-9_-]{0,63}` keep their spelling. Others use `s-` and the first 24 hex digits of the UTF-8 name's SHA-256. Collisions are rejected. History entries are `[age_ms, value, gap]`, oldest first. Each 200 ms bucket retains its last value and any gap. Points expire at 60 seconds, up to 300 per stream. The most recent sample remains visible.

Only IPv4 loopback is bound. Host must identify localhost or 127.0.0.1, optionally with the forwarded port. Cross-site snapshot reads return 403 and writes return 405. The server allows 16 clients, 8 KiB of headers in two seconds and 128 KiB per snapshot. Successful HTTP/1.1 GET snapshots can reuse a connection, idle for up to 1.5 seconds. A slow client never holds the samples lock.
