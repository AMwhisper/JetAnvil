# 进度报告

[English](progress.en.md) · [返回 README](../README.md) · [操作手册](guide.md) · [开发与测试](development.md)

更新于 2026-12-30。当前版本 **0.2.46**，路线上的 12 个主里程碑已交付 **9 个**。

| 状态 | 内容 |
| --- | --- |
| 已交付 | P2.25–P2.33，从后台服务到 Web 应用访问 |
| 接下来 | 连续运行、自动测试与安装包、Python 可视化 SDK |
| 待开发 | P2.34 容器部署、P2.35 通用 AI 运行时、P2.36 稳定性与发布准备 |
| 尚未验证 | 完整业务应用、相机、串口、控制链路和远程断电重启 |

## 后续路线

现在可以用 VS Code 在一台 Jetson 上部署、运行和断点调试 Python 与 C++ 工程，打开程序的网页，并随时回滚。后面的工作按对日常使用的帮助排序，顺序会随试用反馈调整。

| 顺序 | 做什么 | 完成后 |
| --- | --- | --- |
| 1 | **连续运行** | 只改动现有文件时，确认一次就部署并启动。保存、切换工程和连接后自动做只读检查，可以关闭。同一台设备的网页、终端和调试共用一次 SSH 登录，减少等待 |
| 2 | **自动测试与安装包** | 每次提交自动运行测试。GitHub Releases 提供可直接安装的 VSIX，不必自己编译 |
| 3 | **Python 可视化 SDK** | 几行代码就能在网页上显示图像和数值，并用滑块调整参数。先支持一路图像，用视频回放验证 |
| 4 | **C++ 可视化接口** | 沿用同一套接口，直接发布 OpenCV 图像 |
| 5 | **P2.34 容器部署** | 用 Docker 和 Compose 隔离互相冲突的系统依赖，支持 Jetson GPU |
| 6 | **P2.35 通用 AI 运行时** | 在 YOLOv8 和 TensorRT 之外支持更多模型格式与推理后端。依赖数据先补 JetPack 7.2.2 |
| 7 | **P2.36 稳定性与发布准备** | 长时间运行、旧版本自动清理和安装向导 |

前三项完成后开放试用（Alpha）。

## 最近几版

**0.2.46 · 快捷键前缀**

- 快捷键改为先按 Ctrl+Alt+W，各系统相同。原来的 Ctrl+Alt+J 与 Code Runner、LaTeX Workshop 相同。
- quickstart 的网页会复用连接。经跳板机访问时，每次刷新由约 2.4 秒降到 0.13 秒。

**0.2.45 · 界面整理**

- 侧栏、状态栏和 **Release Review** 顶部始终给出同一个下一步。
- 程序的网页直接列在 **Sessions** 里。**Device** 里的 **Remote Terminal** 会显示是否已打开。
- 部署、启动和重启的确认框先写工程、设备和版本，再列文件与路径。
- 两个工作区页面去掉了重复按钮和固定说明。浅色主题下的状态文字更清楚。
- **Files** 打开后自动列出文件。程序停在断点时，页面会说明网页为什么没有响应。
- 再次打开同一个网页时复用标签页，不再越开越多。
- 高对比浅色主题下，版本号和文件夹不再是黑底黑字。
- 新增入门引导和一组快捷键。
- README 改为图解操作，步骤移到[操作手册](guide.md)，并附上可以照着做的 [quickstart 示例](../examples/quickstart/jetanvil.workspace.yaml)。

**0.2.44 · 试用修正**

- 设备终端单独成行，每个命令只有一个名称和图标。
- 运行图标换成带三角的显示器，不再和本地运行的 ▷ 混淆。
- 普通工程不再显示黄色的 Needs review。
- 修复根目录为 overlayfs 的设备上无法对照和浏览远端文件的问题。

## 里程碑与扩展版本

| 路线编号 | 阶段 | 内容 | 进度 |
| --- | --- | --- | --- |
| P2.25 | Background Services & Persistent Runtime | 后台服务、开机自启、异常重启 | 0.2.25 |
| P2.26 | Remote Files & Port Forwarding | 浏览发布文件、上传下载、TCP 端口转发 | 0.2.28 |
| P2.27 | Universal Build System | Python、CMake、自定义构建适配器 | 0.2.29 |
| P2.28 | ROS 2 Workspace Support | ROS 2 工作区、构建与环境管理 | 0.2.30 |
| P2.29 | Native Dependency Management | APT、系统依赖管理与冲突保护 | 0.2.31 |
| P2.30 | Registry Expansion | 多版本设备匹配与共享依赖检查 | 0.2.32 |
| P2.31 | Native Remote Debugging | VS Code 原生 Python、C++ 调试 | 0.2.33 |
| P2.32 | Workspace Orchestration | 多工程协同启动、健康检查和跨工程联合回滚 | 0.2.34 |
| P2.32.1 | Jetson Hardware Compatibility | TensorRT 11、用户会话管理和 Orin Nano Super 真机验收 | 0.2.35 |
| P2.32 增补 | Terminal and debugger setup | 动态 Bash 提示符与 SSH 账号级 debugpy 安装 | 0.2.36 |
| P2.32.2 | Code-First Workspace & UI Refactoring | 保留源码编辑位置，精简工程侧栏，用状态栏操作和 Quick Pick 确认部署 | 0.2.37 |
| P2.32.2 增补 | SSH Login & Project Links | 设备登录终端、工程相对路径提示符与随版本切换的自定义软链接 | 0.2.38 |
| P2.32.2 增补 | Deployment History | 独立部署编号、版本名称和备注、Git 关联、稳定标记、回滚差异与受保护删除 | 0.2.39 |
| P2.32.2 增补 | Remote Project Uninstall | Git 状态预览与历史、本机时间、跨环境卸载预览与逐项确认 | 0.2.40 |
| P2.32.3 | Jetson 双工程真机验收 | 记住 Python 包来源，管理 Jazzy 安装，在设备上构建并验证双工程回放 | 0.2.41 |
| P2.33 | Web Application Access | 已有 Web 服务接入、固定端口、按工程转发、浏览器与 VS Code 访问、无显示器诊断 | 0.2.42 |
| P2.33 增补 | Unified Workspace UI | 三视图侧栏、多工程对照、发布审查和编辑器入口，与 Web 应用访问合并 | 0.2.43 |
| P2.33 增补 | Field Trial Fixes | 设备终端单独成行，统一操作名称与图标，精简审查提示，支持根目录为 overlayfs 的设备 | 0.2.44 |
| P2.33 增补 | Interface Cleanup | 各处统一给出下一步，会话下直接打开网页，确认框写清改动，精简工作区页面，新增快捷键与入门引导 | 0.2.45–0.2.46 |
| P2.34 | Container Deployment | Docker、Compose 和容器隔离。当前支持原生部署与 Python 虚拟环境 | 待开发 |
| P2.35 | Universal AI Runtime | 将现有 YOLOv8 ONNX 与 TensorRT 流程扩展到更多模型类型及推理后端 | 待开发 |
| P2.36 | Stability & Release Preparation | 稳定性、资源清理、安装向导与发布准备 | 待开发 |

9/12 按主里程碑计数，增补版本不重复计算。版本号按交付顺序递增，所以比路线编号走得快。[0.2.26](vscode/orchestration.md) 和 [0.2.27](vscode/diagnostics.md) 先交付了服务编排和应用健康检查，0.2.34 完成工作区编排，0.2.35–0.2.41 是在此基础上的增补。

P2.33 聚焦已有 Web 服务，内置远程桌面已移出路线。为普通 Python 和 C++ 工程提供图像与交互接口的计划见[后续路线](#后续路线)。

## 已验证的范围

| 环境与版本 | 已验证 | 仍需验证 |
| --- | --- | --- |
| [Orin Nano Super，0.2.46](../README.md#图解操作) | 同一台设备，经跳板机连接。[quickstart 示例](../examples/quickstart/jetanvil.workspace.yaml)改用新的工程 ID 和端口，按 README 的步骤从连接一直走到回滚，包括断点、对照和文件浏览。Autoaim_2026 和 comm_node 的视频回放副本通过了部署、运行、增量更新、重启、回滚和卸载，两端校验 170 帧一致，两个 Python 工程同时停在断点。C++ 程序在设备上编译，由 **System Packages** 安装 LLDB 18 后，与 Python 程序同时停在断点，单步、变量、调用栈、条件断点和退出码均正确。强制结束窗口的全部 SSH 进程后，窗口 0.2 秒内显示断线，设备随即结束程序并释放端口，重连后部署仍然完好。上传中途断开不留半截文件，可以重新部署。测试后移除了临时工程和 LLDB，设备的文件、链接和系统包清单与之前一致 | 完整应用、相机、串口、控制链路和远程断电重启 |
| [Orin Nano Super，0.2.45](vscode/explorer.md) | 同一台设备上重复 0.2.44 的流程。预览、部署、差异对比、文件浏览与传输、回滚差异、设备登录终端和卸载均通过，原有部署和系统包清单未变。记住已核验版本的文件清单后，经跳板机逐层打开四级目录由 18–20 秒降到约 3 秒 | 本轮没有启动工程程序。视频、断点调试和断线清理沿用 0.2.43 的结果 |
| [Orin Nano Super，0.2.44](vscode/remote-files.md#0244-真机验证) | 根目录为 overlayfs 的同一台设备。在安装版窗口中验证了 **Compare**、发布文件的浏览与下载、`shared/` 上传与回读、回滚差异和设备登录终端，传输前后 SHA-256 一致。临时工程已卸载，设备原有部署未变 | 本轮没有启动工程程序，视频、调试和断线清理沿用 0.2.43 的结果 |
| [Orin Nano Super，0.2.43](vscode/web-apps.md#hardware-validation) | 新版界面与 Web 访问合并后的复测。同一台设备同时部署、运行四个独立的回放工程，首次部署、单文件更新、回滚、Run Deployed Release、断线清理和卸载均通过。两个 Python 工程同时停在断点，单步和停止互不影响。视频在 VS Code 中持续更新，85 帧摘要一致。设备原有的 10 个部署和系统包清单未变 | 完整应用、相机、串口、控制链路、设备上的 C++ 调试和远程断电重启 |
| [Orin Nano Super，0.2.42](vscode/web-apps.md) | Autoaim_2026 和 comm_node 回放副本各自通过 SSH 转发，两个入口均返回 HTTP 200。解码了三张不同的 640×426 视频帧，首轮 85 帧摘要一致。VS Code 与 Chrome 均打开回执页，停止后两个端口均可重新绑定 | 完整应用、相机、串口、控制链路和远程断电重启 |
| [Orin Nano Super，0.2.41](guide.md#在-jetson-上构建两个工程) | Ubuntu 24.04 ARM64，安装 Jazzy，在设备构建 comm_node 的接口和 Autoaim_2026 回放子集的 wheel。独立虚拟环境分别使用 `packaging` 24.2 和 25.0，两个进程均通过本地消息序列化和 85 帧回放回执检查。随后两个 Jazzy 回放节点在设备上互传图像与回执，三轮共 255 帧校验一致 | 完整业务依赖、相机、串口与控制链路 |
| [Ubuntu 工作站，0.2.40](development.md#验收安装版扩展) | 安装 VSIX，通过回环 SSH 部署 Autoaim_2026 和 comm_node 的副本，核对 Git 状态与卸载范围。诊断程序验证了双进程、断点与回滚 | 两个原工程的业务入口在同一台 Jetson 上联合运行和调试，相机与串口联调 |
| [Orin Nano Super，0.2.34 基线与兼容性测试包](vscode/orin-super-acceptance.md#0234-基线验收范围) | 增量部署、监控、SSH 终端、`clock` 与 `reader` 两个服务的健康检查和源码联合回滚 | 真机上的 Python 虚拟环境联合换版、开机自启和断电恢复 |
| [Orin Nano Super，0.2.35](guide.md#在-orin-nano-super-上运行-yolov8n) | 在 TensorRT 11 上构建和复用 YOLOv8n Engine，两个环境均通过单图推理。另验证了临时 systemd 用户会话 | 持续视频负载、相机输入和其他推理后端 |

## 各版本验收记录

窗口套件的运行方法见[验收安装版扩展](development.md#验收安装版扩展)。

| 版本 | 验收内容 | 未覆盖 |
| --- | --- | --- |
| 0.2.46 | 只改了快捷键，程序文件与 0.2.45 逐字节相同。在同时装有 Code Runner 和 LaTeX Workshop 的隔离窗口中，经回环 SSH 实际按下 README 列出的六个快捷键，Ctrl+Alt+J 仍由那两个扩展响应。全部窗口套件再次通过 | 没有在 Windows 和 macOS 上按键。真机结果见上一张表 |
| 0.2.45 | 全部窗口套件。公开的 [quickstart 示例](../examples/quickstart/jetanvil.workspace.yaml)在隔离窗口中按 README 的步骤完整执行，包括部署、运行、打开网页、更新、断点、对照、回滚和文件浏览，截图取自同一流程。另检查了入门引导、断点期间的网页提示和两种高对比主题。Autoaim_2026 和 comm_node 的视频回放副本在回环 SSH 上通过了双工程和双调试器流程 | 真机上没有启动工程程序。quickstart 示例还没有在 Jetson 上运行 |
| 0.2.44 | 全部窗口套件。另在装有 Python 扩展和 Code Runner 的隔离窗口中用鼠标点击，核对菜单名称、运行图标和设备终端。Runner 测试在用户命名空间中挂载 overlayfs，复现目录与文件设备号不同的情况，不需要管理员权限 | 真机上没有启动工程程序 |
| 0.2.43 | 全部窗口套件，包括 Python 与 C++ 双调试器和新增的 `npm run vscode:web`。Autoaim_2026 和 comm_node 的视频回放副本在回环 SSH 和租赁的 Orin Nano Super 上执行同一套流程。副本使用新的工程 UUID，测试后已从设备卸载 | 原工程的完整业务、相机、串口和控制链路 |
| 0.2.40 | 通过回环 SSH 部署 Autoaim_2026 和 comm_node 的副本。覆盖四种 Git 状态、仅提交时保留原记录、部分勾选取消卸载，确认后移除 comm_node 的远端自定义目录与软链接，并校验其本机文件和 Autoaim_2026 部署仍在。诊断程序验证了双进程、断点、稳定标记和回滚。临时 Runner 目录验证了跨环境清理、共享数据变化、服务占用和异常中断 | 原工程的业务入口和租赁设备 |
| 0.2.39 | 通过回环 SSH 为两个副本分别保留三个和一个编号版本。诊断程序验证了 Git 关联、只读差异编辑器、稳定标记跨重连保留、锁定环境与源码联合回滚，以及取消和确认删除 | 原工程的业务入口和 Jetson |
| 0.2.38 | 通过回环 SSH 覆盖部署前的登录终端请求与输入、工程 Bash、链接修复、增量发布和回滚。离线回放副本的两个短路径均指向核验过的版本，Python 断点单步后两端完成 85 帧校验 | 测试服务器对登录请求只返回固定回执 |
| 0.2.37 | 通过回环 SSH 运行独立的视频回放工作区。在本机源码中暂停并单步调试 Python 发送端时，接收端保持运行。继续执行后，两端核对了全部 85 帧的 SHA-256 回执。该工作区不随仓库示例发布 | 相机、串口和推理模型 |

## 部署前需要确认

- Project v2 的 [Python、CMake、自定义构建](vscode/builds.md)和 [colcon](vscode/ros2.md) 支持在扩展宿主机或 ARM64 SSH 设备上执行。构建脚本具有对应账号的权限。TensorRT 示例在设备上构建 Engine。
- **[兼容性目录](registry/compatibility.md)** 提供 19 组平台匹配信息。安装前仍需检查设备上的软件源、候选包及版本冲突。[APT 安装](vscode/apt.md)仅在确认后补齐缺包。
- **[原生调试](vscode/debug.md)** 支持通过 `launch` 启动 Python 和 C++ 程序，暂不支持按 PID 附加。
- **已知问题**：确认框打开期间，如果另一个会话的状态变化，例如程序停在断点或退出，点确认后不会执行，也没有提示。重新操作一次即可，后续版本会修复。
- **[工作区回滚](vscode/workspace-rollback.md)** 需要保留对应的发布和依赖环境，不恢复系统包、共享文件或数据库。
