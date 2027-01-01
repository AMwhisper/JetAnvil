# C++17 实时数值看板

[English](README.md) · [双工程示例](../../examples/visualization/README.zh-CN.md) · [Python SDK](../../python/visualization/README.zh-CN.md)

在 Linux 应用里直接发布数值和曲线缺口。这个预览版的只读看板运行在应用进程内，无需 Python、子进程、显示器或额外的页面文件。JetAnvil 的远端部署工具仍沿用原有 Runner。图像和调参接口目前仅在 Python SDK 中提供。

## 接入 SDK

把本目录复制到工程里，命名为 `jetanvil_viz`。Ubuntu 构建环境需要 CMake 3.16 及以上、支持 C++17 的编译器和 `libjsoncpp-dev`。在应用的 CMake 文件中创建目标后，添加下面两行。

```cmake
add_subdirectory(jetanvil_viz)
target_link_libraries(my_app PRIVATE JetAnvil::viz)
```

请和应用目标已有的链接写法保持一致。若该目标的 `target_link_libraries` 原本没写关键字，或 ROS 2 的 `ament_target_dependencies` 使用了这种形式，这里也要省略 `PRIVATE`。

JsonCpp 仅供内部使用。配置阶段会用选定工具链实际编译和链接，不执行产物。整个进程请使用同一兼容版本的 JsonCpp。动态链接时，设备上还需要匹配的运行库。用 `readelf -d` 查看最终程序的实际依赖。配套扩展会按部署文件实际需要的库名做[设备检查](../../docs/guide.md#构建并发布工程)。若确认缺少运行库或符号版本，JetAnvil 会在停止旧会话前拦下新启动。

在循环外创建会话，循环内发布数据。[完整接收端](../../examples/visualization/cpp/receiver.cpp)还使用同号的 UDP 端口接收帧号。为了方便验收，示例在看板停止时退出。实际工程可继续收包。

```cpp
#include <jetanvil_viz/viz.hpp>

jetanvil::viz::Session view({5101, "comm_node"});
// Inside the application's update loop:
view.value("received", count, {}, "Messages received");
if (sensor_ready) view.value("电机温度", temperature, "°C");
else view.value("电机温度", nullptr, "°C");
```

- 在本机打开[看板](http://127.0.0.1:5101/)。部署到设备时，在 [Web 应用](../../docs/guide.md#访问设备上的-web-应用)里声明相同的设备端口，从 **Sessions** 打开转发地址。请使用可信主机，同机其他进程也能读取这些数据。
- 默认向标准错误提示启动失败和每个名称的首次拒绝，最多记录 65 个名称。达到 64 个流的上限时只提示一次。实时线程或自行管理日志的应用可用 `jetanvil::viz::Session view({5101, "comm_node", false})`，改看返回值和 `error()`。
- 每个进程分配一个独立的 TCP 端口，范围为 1024 到 65535。端口占用时 `active()` 为假，`error()` 返回英文原因，应用可自行决定是否继续。省略标题时使用可执行文件名。
- `value(名称, 数值, 单位, 标签)` 拒绝采样时返回 false。标签默认用名称，后续省略单位和标签时沿用最初的值。单位或标签传入空指针表示省略。标题、名称、标签各不超过 128 个 UTF-8 字节，单位不超过 32 字节，使用可见文字并避开控制字符。最多 64 个固定名称，避免按帧生成新名称。
- 可传入范围为 −(2⁵³−1) 到 2⁵³−1 的整数或浮点数。布尔值无法编译。非有限值或 `nullptr` 表示缺口。可从多个线程发布，采样不等待网络。在销毁对象前结束所有调用。`close()` 会停止工作线程，可以重复调用。派生进程继承的会话不可用。
- C++ 内嵌了与 Python 共用的四个页面文件。改动 Python 目录中的原件后，在仓库根目录执行 `npm run generate`，更新已复制的目录并重新构建。

## 共用只读 HTTP 行为

[同一份测试](../../tests/integration/test_visualization_http.py)分别验证两种 SDK。C++ 不使用 Python 的父子进程通信协议。服务不会根据请求路径读取磁盘文件。

| 请求 | 结果 |
| --- | --- |
| GET 或 HEAD 访问 `/`、`/view.css`、`/view.js`、`/parameters.js` | 固定 UTF-8 资源。HEAD 保留实际长度，省略正文。 |
| GET `/api/snapshot` | 每次启动生成新的 32 位小写十六进制会话 ID，返回标题、设备端口、按注册顺序排列的最新采样和空历史对象。 |
| GET `/api/snapshot?session=<id>&history=a,b` | 最多四个不同的流 ID。格式错误返回 400，会话已替换返回 409，未知流返回 404。 |

采样包含 `v=1`、`type=sample`、`payload_length=0`、`session`、`stream`、`label`、`unit`、`value`、从零开始的 `seq`、启动后微秒数 `t_us` 和采样距今毫秒数 `age_ms`。符合 `[a-z][a-z0-9_-]{0,63}` 的名称直接用作 ID，其余用 `s-` 拼接 UTF-8 名称的 SHA-256 前 24 位十六进制字符。冲突时拒绝采样。历史按时间从早到晚排列，每项为 `[age_ms, value, gap]`。每 200 毫秒保留最后一个值和期间是否出现缺口。每条曲线最多 300 点，满 60 秒的点过期，最新采样继续显示。

只监听 IPv4 回环。Host 必须为 localhost 或 127.0.0.1，可带转发端口。跨站读取快照返回 403，写入返回 405。最多同时接收 16 个连接，请求头上限 8 KiB，限时两秒，快照上限 128 KiB。HTTP/1.1 的 GET 快照成功后可复用连接，空闲 1.5 秒后释放。慢客户端不会持有采样锁。
