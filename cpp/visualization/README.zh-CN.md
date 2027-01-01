# C++17 实时数值、图像与显示参数

[English](README.md) · [双工程示例](../../examples/visualization/README.zh-CN.md) · [Python SDK](../../python/visualization/README.zh-CN.md)

在 Linux 应用里直接发布数值、曲线缺口和可选的预览图像。看板运行在应用进程内，无需 Python、子进程、显示器或额外的页面文件。JetAnvil 的远端部署工具仍沿用原有 Runner。页面默认只读，可按需启用由应用确认的调参功能。

## 接入 SDK

把本目录复制到工程里，命名为 `jetanvil_viz`。Ubuntu 构建环境需要 CMake 3.16 及以上、支持 C++17 和 GNU 向量扩展的编译器（已测 GCC 11）和 `libjsoncpp-dev`。在应用的 CMake 文件中创建目标后，添加下面两行。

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

**Check for Jetson** 识别 CMakeLists.txt 中直接写出的 `add_subdirectory(jetanvil_viz)`，也支持工程内相对路径和 `${CMAKE_CURRENT_SOURCE_DIR}/` 前缀。JetAnvil 在本机和设备上都只用选中的文件构建，记得在 **File Selection** 和指定的部署分组中包含 SDK。未配置 JetAnvil 构建时，只检查本机文件是否存在。其他变量或分支条件需要手动核对。

## 显示图像

创建会话时开启一路预览。已经使用 OpenCV 的工程按原方式链接 OpenCV，传入 CPU 内存中的 `cv::Mat` 即可。适配头支持 8 位灰度、BGR 和 BGRA，也支持行间不连续的图像区域。

```cpp
#include <jetanvil_viz/opencv.hpp>

jetanvil::viz::Options options{5100, "Autoaim_2026"};
options.preview = true;
jetanvil::viz::Session dashboard(options);

// Inside the application loop, while the CPU matrix is still valid:
dashboard.image(jetanvil::viz::opencv(frame));
dashboard.value("fps", fps, "Hz");
```

不用 OpenCV 时，只包含 `<jetanvil_viz/viz.hpp>`，调用 `dashboard.image({data, bytes, width, height, stride, jetanvil::viz::PixelFormat::BGR8})`。`bytes` 是从 `data` 起可读的字节数，宽高按像素计，行跨度按字节计。调用返回前保持数据可读且不变。格式可选 `Gray8`、`BGR8`、`RGB8`、`BGRA8` 或 `RGBA8`，忽略透明通道。SDK 内置 JPEG 编码器，无须另装图像库。

- 预览默认关闭。开启时保留 `video` 这一流 ID，还可使用 63 个数值名称。名为 `video` 的数值会使用散列 ID。
- `image()` 返回 true 表示已复制一帧。没有读者且 250 毫秒的续订时间已过时，直接返回 false，不复制。并发忙碌或达到平均每秒 10 帧的限制时也会跳过。后台编码时最多再保留一份待处理副本，新帧可替换这份副本。
- 每边 1 到 4096 像素，总计不超过 8,294,400 像素。JPEG 质量固定为 75。`images_dropped()` 统计被替换的副本和超过 4 MiB 的 JPEG。订阅期间输入无效或编码出错时查看 `image_error()`，默认还会在调用时向标准错误报告一次图像问题，可用 `diagnostics = false` 关闭。编码成功会清空提示。预览失败时仍可查看数值。

## 由应用确认显示参数

`parameters` 留空时看板只读。在可信主机上可声明最多 16 个互相独立、非关键的显示选项，名称必须唯一且符合 `[a-z][a-z0-9_-]{0,63}`。初值应与应用实际使用的值一致。数字上下界均可取，整数范围与数值采样相同，实数初值和范围必须有限。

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

在本地桌面 VS Code 用普通 **Run** 启动。从 **Sessions** 对已核验的 HTTP 主页（`/`）选择 **Open in VS Code** 或 **Open in Browser**。页面有 30 秒在 `http://127.0.0.1` 兑换一次性邀请。这样打开第二页时，兑换成功后才会接管控制权。同一进程内的看板各用一个端口，彼此独立。直接访问转发地址不会签发邀请。

应用在可信的 Linux 桌面独立运行时，也可从这份源码的 `python/visualization` 目录运行可选的[桌面命令](../../python/visualization/README.zh-CN.md) `python3 -m jetanvil_viz open --port 5101`，端口换成实际端口。它信任本机同一账户，仅适用于本机看板，不能用于 SSH 转发端口。C++ 应用仍可独立运行，无需 Python。

1. 若页面仍为只读，通过私密渠道传递 `write_key()` 的结果，不要写入日志、命令行或网址。在 `127.0.0.1` 打开 HTTP 页面，将密钥填入 **Write key** 并选择 **Unlock**。能在本机访问页面的进程都可以读到已确认值。再次解锁会接管控制权，用完请点 **Release control**。
2. 编辑后点 **Apply**。应用定期调用 `poll`，一次最多在当前线程执行一个回调。允许不同线程轮流调用，并发或重入时返回 `PollResult::Busy`。跨线程共享的应用变量要自行同步。没有请求时返回 `Idle`。
3. 先设置一个绝对值再返回 true（`Applied`）。拒绝时保持原值并返回 false（`Rejected`）。30 秒内未开始的请求在下次轮询时跳过（`Expired`）。已经进入回调就不会被中断。若回调抛出异常，仅该项标成未知（`Failed`）。可用 `parameter_error()` 查原因，重新设置成功后恢复。
4. 会话仍在时，丢失 HTTP 回复或换页接管都不会取消已受理的修改。[确认结果](../../contracts/visualization/v1/README.md#optional-parameter-side-channel)可从快照查看，旧修订号不能重复生效。不要再从其他地方修改同一参数，销毁会话前结束所有调用。

## 共用只读 HTTP 行为

[同一份测试](../../tests/integration/test_visualization_http.py)分别验证两种 SDK。C++ 不使用 Python 的父子进程通信协议。服务不会根据请求路径读取磁盘文件。

| 请求 | 结果 |
| --- | --- |
| GET 或 HEAD 访问 `/`、`/view.css`、`/view.js`、`/parameters.js` | 固定 UTF-8 资源。HEAD 保留实际长度，省略正文。 |
| GET `/frame.jpg?session=<id>&after=-1` | 开启预览后，快照带有 `preview`。后续用上次的 `X-Seq` 代替 `-1`，连续观看时加 `&soon=1`。一秒内没有新图返回 204。最多三个并发请求共享帧，第四个返回 503。C++ 只提供单帧拉取。 |
| GET `/api/snapshot` | 每次启动生成新的 32 位小写十六进制会话 ID，返回标题、设备端口、按注册顺序排列的最新采样和空历史对象。 |
| GET `/api/snapshot?session=<id>&history=a,b` | 最多四个不同的流 ID。格式错误返回 400，会话已替换返回 409，未知流返回 404。 |

采样包含 `v=1`、`type=sample`、`payload_length=0`、`session`、`stream`、`label`、`unit`、`value`、从零开始的 `seq`、启动后微秒数 `t_us` 和采样距今毫秒数 `age_ms`。除保留名称外，符合 `[a-z][a-z0-9_-]{0,63}` 的名称直接用作 ID，其余用 `s-` 拼接 UTF-8 名称的 SHA-256 前 24 位十六进制字符。冲突时拒绝采样。历史按时间从早到晚排列，每项为 `[age_ms, value, gap]`。每 200 毫秒保留最后一个值和期间是否出现缺口。每条曲线最多 300 点，满 60 秒的点过期，最新采样继续显示。

只监听 IPv4 回环。Host 必须为 localhost 或 127.0.0.1，可带转发端口。跨站读取快照返回 403，未启用参数时写入返回 405。参数端点要求同源回环 HTTP/1.1 请求和不超过 2048 字节的 JSON 对象。最多同时接收 16 个连接，请求头上限 8 KiB，限时两秒，快照上限 128 KiB。HTTP/1.1 的 GET 快照成功后可复用连接，空闲 1.5 秒后释放。慢客户端不会持有采样锁。
