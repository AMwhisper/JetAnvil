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

## 使用 VS Code

打开生成的父目录，连接可信 SSH 设备。先为 receiver 再为 replay 选择 **Deploy and Run**，检查两次转发确认。在 **Sessions** 下分别点击两个工程的网页，或从会话菜单选 **Open Web Application** 再选 **Open in Browser**，查看接收端最新帧号、回放画面和 **History**。停止 replay 后，receiver 应继续可访问。断开 SSH 可关闭转发。

在 replay 启用 `--controls` 后，用 **Run** 启动。在 **Sessions** 下点击它的主页。看到 **Control granted** 后调整显示增益，点 **Apply**，核对应用确认的值。接收页保持只读。刷新回放页会重新核对权限。从 JetAnvil 再次打开时，新页面可以接管。用完点 **Release control**。共享前请阅读 [SDK 指南](../../python/visualization/README.zh-CN.md#可选显示参数)。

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
