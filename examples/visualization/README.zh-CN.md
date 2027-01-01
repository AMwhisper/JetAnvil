# 双工程本地可视化

[English](README.md) · [SDK](../../python/visualization/README.zh-CN.md)

本例模拟 Autoaim_2026 和 comm_node 的角色，不含私有应用、模型、相机驱动、ROS 节点或串口控制。回放端通过 IPv4 回环发送帧号，接收端统计有效的八字节消息。UDP 可能丢帧，没有身份认证，只传计数，不传命令。

## 生成工作区

在 Linux 仓库根目录使用 Python 3.10 或更高版本，指定**尚不存在的目录**。

```sh
python3 examples/visualization/prepare.py /tmp/jetanvil-demo --sample --controls
```

- 生成器创建工作区和两个独立的 Project v2 目录，使用全新 ID。每个目录都有完整的 SDK 源码，部署时无需从包索引获取 SDK。
- 省略 `--sample` 可仅用标准库运行，页面显示 **Counter only**。加上此选项会生成六秒的合成视频。也可改为 `--video path/to/file.avi` 复制可信的本地普通文件。仅支持 MJPEG AVI，最大 64 MiB、1920 × 1080、3,600 帧。约每秒 10 帧循环回放。生成和回放都需要 NumPy 和带 FFmpeg 的 OpenCV。视频支持缺失时回放会报错退出。
- 省略 `--controls` 保持只读。用 `--ports 5100 5101` 设置两个设备端口。接收端同一端口需要 TCP 和 UDP。请在同一主机上运行两个工程。

## 用 C++ 运行两个工程

```sh
python3 examples/visualization/prepare.py /tmp/ja-cpp --cpp --controls
```

工作站上的 Python 只用于生成工程。两个应用均使用 [C++17 看板](../../cpp/visualization/README.zh-CN.md)。发送端每秒生成约 10 帧 480×270 动画，标为 **Synthetic frame**。增益只改变画面亮度。接收端只接收帧号。两端都无需 Python 看板、OpenCV 或相机。要播放已有视频，请改用下面的混合示例。

两个 C++ 工程默认在 ARM64 设备编译，都声明了 Ubuntu 构建依赖 `cmake`、`g++` 和 `libjsoncpp-dev`。构建前请在 Jetson 上检查这三个包。只装 JsonCpp 运行库会缺少头文件。在 x86-64 工作站上通过回环 SSH 试用时，加 `--local-build`。不要把工作站的 x86-64 程序直接部署到 Jetson。

仅在工作站试用时，可以直接编译。

```sh
cmake -S /tmp/ja-cpp/receiver/src -B /tmp/ja-cpp/build-receiver
cmake --build /tmp/ja-cpp/build-receiver
cmake -S /tmp/ja-cpp/replay/src -B /tmp/ja-cpp/build-replay
cmake --build /tmp/ja-cpp/build-replay
```

先运行 `/tmp/ja-cpp/build-receiver/receiver`，再从另一终端运行 `/tmp/ja-cpp/build-replay/replay --controls`。默认端口的[接收端](http://127.0.0.1:5101/)和[发送端](http://127.0.0.1:5100/)直接打开时只读。要调参，在可信的 Linux 桌面从仓库的 `python/visualization` 目录运行 `python3 -m jetanvil_viz open --port 5100`。该命令仅用于本机。远程运行请从 **Sessions** 打开。用 Ctrl+C 结束两个程序。

## 使用 C++ 接收端

加上 `--cpp-receiver`，将接收端换成[只读 C++ 看板](../../cpp/visualization/README.zh-CN.md)。回放端仍使用 Python。工作站需要 CMake、支持 C++17 的编译器和 `libjsoncpp-dev`。

```sh
python3 examples/visualization/prepare.py /tmp/ja-mixed --sample --cpp-receiver
cmake -S /tmp/ja-mixed/receiver/src -B /tmp/ja-mixed/build
cmake --build /tmp/ja-mixed/build
/tmp/ja-mixed/build/receiver
```

在另一终端运行 `python3 /tmp/ja-mixed/replay/main.py --video`，打开[接收端](http://127.0.0.1:5101/)和[回放页](http://127.0.0.1:5100/)。检查收包计数与帧号。停止回放后，接收端仍可访问。混合示例中的 C++ 接收端也默认在 ARM64 设备构建。上面的 CMake 命令仅供工作站直接试用。

## 使用 VS Code

打开生成的父目录，连接可信 SSH 设备。先运行 receiver，再运行 replay。需要在设备上编译的工程，依次选择 **Build**、**Preview Changes**、**Deploy Files** 和 **Run**，见[构建指南](../../docs/guide.md#构建并发布工程)。其他工程可选择 **Deploy and Run**。核对转发提示。在 **Sessions** 下分别点击两个工程的网页，或从会话菜单选 **Open Web Application** 再选 **Open in Browser**，查看接收端最新帧号、回放画面和 **History**。停止 replay 后，receiver 应继续可访问。断开 SSH 可关闭转发。

在 replay 启用 `--controls` 后，用 **Run** 启动。在 **Sessions** 下点击它的主页。看到 **Control granted** 后调整显示增益，点 **Apply**，核对应用确认的值。接收页保持只读。刷新回放页会重新核对权限。从 JetAnvil 再次打开时，新页面可以接管。用完点 **Release control**。共享前请阅读 [SDK 指南](../../python/visualization/README.zh-CN.md#可选显示参数)。

打断点前，将对应工程的 `build.profile` 设为 `Debug`，重新构建和部署。调试会话不会自动转发网页或授予控制权。请先让程序继续运行，再从 **Sessions** 打开页面。调参建议用普通 **Run**，也可手动解锁。在无录制且私密的调试会话中，可在发送端循环的断点处查看 `dashboard.write_key().data()`，继续运行后用 **Write key → Unlock** 解锁。请妥善保管密钥，避免写入日志、网址或截图。

C++ 网页和应用在同一进程，调试器暂停整个进程时网页也会暂停。此时页面可能显示 **Disconnected**，继续运行后会重连。暂停期间点过的 **Apply** 可能在恢复后生效，请先核对回执。

## 不连接设备试用

在同一台可信工作站上打开两个独立终端，先启动生成的接收端，再运行本地回放。

```sh
python3 /tmp/jetanvil-demo/receiver/main.py
```

```sh
python3 examples/visualization/local.py --video /tmp/jetanvil-demo/replay/replay.avi --controls
```

在可信 Linux 桌面另开第三个终端，运行以下命令即可打开有调参权限的页面，无需在终端打印密钥。

```sh
cd /tmp/jetanvil-demo/replay
python3 -m jetanvil_viz open --port 5100
```

另开[接收页](http://127.0.0.1:5101/)。[普通回放链接](http://127.0.0.1:5100/)不授予调参权限。分别按 Ctrl+C 停止两个程序。旧选项 `--show-key` 已移除。桌面启动器可见有效期 30 秒的票据，浏览器历史也可能留存。请使用私有浏览器配置，不要分享此网址。
