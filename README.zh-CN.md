# JetAnvil

[English](README.md) · **简体中文** · [MIT 许可证](LICENSE) · [![Tests](https://github.com/AMwhisper/JetAnvil/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AMwhisper/JetAnvil/actions/workflows/test.yml)

**在 VS Code 里开发 NVIDIA Jetson 上的程序。** 源码留在工作站上编辑，JetAnvil 通过 SSH 把改动部署到设备，再帮你运行、调试、打开网页和回滚。一台 Jetson 可以同时放多个互不影响的工程。普通 Python、C++ 和 ROS 2 工程都能用，不需要 AI 模型。

![左侧是工程和会话，中间是正在编辑的源码和程序输出，右侧是设备上的程序提供的网页](docs/images/page.png)

分支预览 **0.2.56** · 主线 **0.2.53** · [功能](#功能) · [安装](#安装) · [图解操作](#图解操作) · [接入自己的工程](#接入自己的工程) · [操作手册](docs/guide.md) · [进度报告](docs/progress.md)

## 功能

| 功能 | 能做什么 | 详细步骤 |
| --- | --- | --- |
| 适配检查与安装 | 首次部署前，对照工程在电脑和设备上的差别：哪些包能装相同的版本，清单漏写了什么，哪些要手动安装。检查只读取，不改设备。处理完后确认一次，就装好 Python 依赖、部署并启动 | [检查](docs/guide.md#检查工程能否在-jetson-上运行) · [装好并启动](docs/guide.md#一次确认装好依赖并启动) |
| 增量部署 | 保存后自动和设备比较，只上传改过的部分。改完代码，确认一次就部署并重启 | [部署](docs/guide.md#将两个工程发布到同一台-ssh-主机) |
| 版本与回滚 | 每次部署都有编号、名称和 Git 记录。对比差异后，可以回到保留的旧版本 | [部署版本](docs/guide.md#查看和回滚部署版本) |
| 运行与终端 | 几个程序同时运行，各用各的终端。启动时可以换一组参数，启动失败会说明原因。另有完整的设备登录终端 | [运行](docs/guide.md#在-vs-code-终端运行和调试工程) · [终端](docs/guide.md#ssh-登录与工程短路径) |
| 断点调试 | 在本地源码打断点，单步调试设备上的 Python 和 C++ | [调试](docs/guide.md#在编辑器里并行调试两个工程) |
| 打开网页 | 程序提供的网页直接在 VS Code 或浏览器里打开，端口自动转发 | [Web 应用](docs/guide.md#访问设备上的-web-应用) |
| 可视化 | 实时画面、曲线与应用确认的显示参数。0.2.56 预览版可离线添加两种 SDK | [Python SDK](python/visualization/README.zh-CN.md) · [C++ SDK](cpp/visualization/README.zh-CN.md) |
| 多工程对照 | 一页看清每个工程部署了哪个版本、正在运行哪个版本 | [对照](docs/guide.md#对照多个工程并审查发布) |
| 设备监控与文件 | 查看 CPU、GPU、内存、温度和功耗，浏览、上传和下载文件 | [监控](docs/guide.md#实时查看设备负载和功耗) · [文件](docs/guide.md#浏览远程文件与转发端口) |
| 构建 | 用 Python wheel、CMake、colcon 或自定义命令，在工作站或 Jetson 上构建 | [构建](docs/guide.md#构建并发布工程) · [在 Jetson 上构建](docs/guide.md#在-jetson-上构建两个工程) · [ROS 2](docs/guide.md#构建并共享-ros-2-接口) |
| 依赖管理 | 检查 JetPack、APT 和 Python 的版本冲突。每个工程有自己的虚拟环境，可以锁定和回滚 | [JetPack](docs/guide.md#检查-jetpack-兼容性) · [APT](docs/guide.md#管理设备上的-apt-依赖) · [Python](docs/guide.md#隔离两个工程的-python-依赖) |
| 后台服务 | 断开 SSH 后继续运行，崩溃后自动重启。几个服务可以按顺序启动、一起回滚 | [服务](docs/guide.md#后台服务与开机自启动) · [编排](docs/guide.md#编排服务与检查健康状态) · [一起回滚](docs/guide.md#联合回滚工作区) |
| AI 推理 | 从 ONNX 构建 TensorRT Engine，用图片、视频、摄像头或 RTSP 查看 YOLOv8 检测结果 | [YOLOv8n](docs/guide.md#在-orin-nano-super-上运行-yolov8n) · [实时流](docs/guide.md#在工作站体验实时流) |

更细的清单见[操作手册](docs/guide.md#当前可以做什么)。

## 安装

| 位置 | 需要什么 |
| --- | --- |
| 工作站 | Ubuntu，桌面版 VS Code 1.150 或更新的 1.x 版本，OpenSSH 客户端 |
| 设备 | Jetson 或其他 Linux 主机，`/usr/bin/python3` 3.10 以上，能用公钥或 SSH agent 登录 |

体验当前源码版本，请先[从源码打包](docs/development.md#从源码打包)，再到 `dist` 目录安装。

```sh
code --install-extension jetanvil-0.2.56.vsix
```

也可以在 VS Code 选择 **Extensions → … → Install from VSIX…**。设备上不用预先安装 JetAnvil。已公开的版本可在 [Releases](https://github.com/AMwhisper/JetAnvil/releases) 查看。

## 图解操作

下面跟着自带的 [quickstart 示例](examples/quickstart/jetanvil.workspace.yaml)走一遍。它有两个小程序，`board` 提供一张网页，`worker` 每秒加一，并把数字发给 `board`。没有 Jetson 时，任何一台能用 SSH 登录的 Linux 主机都可以。截图中的 `my-device` 是一台 Ubuntu 主机。

**不确定下一步做什么，就看状态栏左侧。** 那里始终写着当前工程和它的下一步，点一下就能执行。每次写入设备或启动程序前都会先请你确认。

### 1. 打开工作区，连接设备

<img src="docs/images/connect.png" width="308" alt="未连接时的 JetAnvil 侧栏，标出了工程行和 Connect via SSH">

用 VS Code 打开 `examples/quickstart` 文件夹，再点活动栏中的 JetAnvil 图标。

1. **Projects** 列出两个工程。带靶心图标的是当前目标，点另一行可以切换。
2. 点 **Connect via SSH**，输入 `~/.ssh/config` 中的主机别名，或 `user@host`。连接新设备前，请先在终端用 `ssh` 登录一次，核对并保存主机密钥。

### 2. 部署并运行

连接后，JetAnvil 会自动比较文件。这一步只读，不写入设备。选中 `board`，点状态栏的 **Deploy and Run**。

<img src="docs/images/deploy.png" width="560" alt="部署确认框，标题写着工程和设备，下面列出要上传的文件">

第一次部署会问两次。先核对要写入的文件夹 `~/JetAnvil/board` 和文件清单，再确认启动。然后切换到 `worker`，同样操作一遍。

程序使用你的 SSH 账号权限运行，请只部署信任的代码。

### 3. 打开程序的网页

<img src="docs/images/running.png" width="308" alt="两个工程运行时的侧栏，标出了工程行、网页行和 Remote Terminal">

1. 工程行写着状态和版本。
2. 程序的网页列在 **Sessions** 里，点一下就在 VS Code 中打开。首次打开时确认端口转发即可。
3. **Remote Terminal** 打开设备的登录终端，和直接用 `ssh` 登录一样。

### 4. 改代码，确认一次就更新

把 `worker.py` 中的 `count += 1` 改成 `count += 10` 并保存。工程行末尾出现 **1**，表示有一个文件等待部署。点编辑器右上角的运行图标，或状态栏的 **Deploy and Restart**。

<img src="docs/images/restart.png" width="560" alt="重启确认框，标出了部署并重启、启动参数和对比文件三行">

1. 按回车，JetAnvil 会依次上传、核对、停掉旧程序、启动新程序。核对完成前旧程序照常运行，点状态栏的进度可以取消。
2. 启动参数，选中这一行就能修改。
3. **Compare** 对比设备上的版本和本地文件。

网页地址不变，数字变成每次加 10。如果新程序一启动就退出，JetAnvil 会给出原因，并可一键退回上一个能用的版本。

想先看完整清单，可以在工程行的右键菜单打开 [**Release Review**](docs/guide.md#对照多个工程并审查发布)。

### 5. 换一组参数启动

`worker` 用 `--every` 决定隔几秒发一个数字。点运行图标旁的小箭头，选 **Run with Arguments…**。

<img src="docs/images/arguments.png" width="560" alt="启动参数输入框，标出了输入的参数和名为 fast 的预设">

1. 直接改输入框里的文字。含空格的内容加引号，写法和终端一样。点右侧的星号可以存成预设。
2. 或者选一组预设。`fast` 写在 `worker/jetanvil.yaml` 里，可以随 Git 共享。

选 `fast`，网页上的数字会变快。之后重启会沿用这组参数，停掉再启动则回到工程默认。

### 6. 断点调试

在 `count += 10` 这一行打上断点，按 **Ctrl+Alt+W**，然后按 **D**。正在运行的 `worker` 会先结束，再由调试器启动。设备上没有 debugpy 时，先点工程行上的 **Install debugpy**。

![程序停在断点，左侧显示变量和调用栈，右侧网页上的数字停住](docs/images/debug.png)

程序停在断点时，网页上的数字也停住。按 F5 继续，按 F10 单步。`board` 一直在运行，不受影响。

### 7. 对照几个工程

点 **Projects** 标题栏的表格图标，打开 **Compare Projects**。

<img src="docs/images/compare.png" width="830" alt="Compare Projects 页面，worker 正在运行 #001，已部署 #002">

1. **Running** 是正在运行的版本。
2. **Deployed** 是设备上已部署的版本。图中的 `worker` 只部署了新版本，重启后才会用上。
3. 下方标签页显示所选工程的会话、版本、环境、文件、日志和服务。

在这里查看别的工程不会改变当前目标。

### 8. 回到旧版本

打开 **Releases**，在旧版本上点 **Preview rollback** 查看差异，确认无误后点 **Roll back deployment**，再点 **Restart deployed** 重启程序。没有列出版本时，先点 **View history**。

<img src="docs/images/rollback.png" width="830" alt="回滚预览，列出会改变的文件">

### 9. 查看和传输文件

**Files** 列出设备上当前版本的文件，可以下载。需要长期保存的数据请放进 **Shared files**，更新和回滚都不会动它。

<img src="docs/images/files.png" width="830" alt="Files 标签页，列出 board 当前版本的文件">

### 快捷键

先按 **Ctrl+Alt+W**，松开后再按：

| 按键 | 作用 |
| --- | --- |
| **N** | 执行下一步 |
| **R** | 运行或重启工程 |
| **A** | 换参数运行 |
| **D** | 断点调试 |
| **W** | 打开程序的网页 |
| **T** | 打开设备终端 |
| **C** | 对照工程 |

## 接入自己的工程

打开工程文件夹，执行 **JetAnvil: Import Existing Projects**。JetAnvil 会分析源码，问清由哪个文件启动，再给出配置草案，选择 **Create File** 才会写入文件。也可以在工程根目录自己写 `jetanvil.yaml`：

```yaml
version: 2
project:
  id: "3f0c6a52-6c1e-4f0e-9d57-0a4f6a1d2b30"  # Use a new UUID for each project.
  name: my-app
files:
  groups:
    source:
      include: ["src/**"]
      required: true
runtime:
  type: python  # Or binary, ros2.
  entry: src/main.py
  args: ["--source", "day.mp4"]  # Optional default arguments.
  presets:  # Optional choices for Run with Arguments.
    night: ["--source", "night.mp4"]
web:  # Only when the program serves a page.
  apps:
    main:
      name: My page
      port: 8080
```

要一起管理几个工程，在上一级文件夹加一个 `jetanvil.workspace.yaml`，写法见 [quickstart 示例](examples/quickstart/jetanvil.workspace.yaml)。其他字段见[启动入口](docs/guide.md#为自己的工程配置启动入口)、[工程与工作区](docs/core/workspace.md)和 [Web 应用](docs/vscode/web-apps.md)。

文件写好后连接设备，再运行 **JetAnvil: Check for Jetson**，先看清缺什么，步骤见[适配检查](docs/guide.md#检查工程能否在-jetson-上运行)。保存结果后点 **Set Up and Run…**，确认一次就能[装好依赖并启动](docs/guide.md#一次确认装好依赖并启动)。

## 更多文档

- [操作手册](docs/guide.md)：每项功能的完整步骤，包括构建、依赖、后台服务和卸载
- [进度报告](docs/progress.md)：里程碑、各版本内容、已验证的范围和限制
- [开发与测试](docs/development.md)：源码结构、命令行工具、测试方法和设计文档
- [扩展说明（英文）](apps/vscode/README.md)：随安装包提供的说明

## 许可证

JetAnvil 的原创代码和文档采用 [MIT 许可证](LICENSE)。Copyright © 2026 AMwhisper and JetAnvil contributors.

第三方软件、厂商资料和示例素材保留各自的许可条款。示例照片由 Rachel Michetti 拍摄，经 [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee) 以 CC0 提供。示例短片由该照片制作。VSIX 内的 `dist/THIRD_PARTY_NOTICES.txt` 收录了打包依赖和素材的许可说明。
