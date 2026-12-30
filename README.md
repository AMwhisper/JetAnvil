# JetAnvil

**简体中文** · [English](README.en.md) · [MIT 许可证](LICENSE)

**JetAnvil 是面向 NVIDIA Jetson 的开源远程开发平台。** 在 Ubuntu 工作站上，你可以在 VS Code 中检查设备依赖、构建工程、通过 SSH 增量发布多个工程，并用编辑器断点调试 Python 和 C++，或让 systemd 在后台运行它们。普通 Python 工程和预编译程序无需 AI 模型。

**VS Code 扩展 0.2.44** · [新版侧栏与编辑器入口](#从侧栏操作工程) · [访问 Web 应用](#访问设备上的-web-应用) · [在 Jetson 上构建](#在-jetson-上构建两个工程) · [Git 状态与本机时间](#查看和回滚部署版本) · [卸载远端工程](#卸载远端工程)

**[开发路线](#开发路线)中的 12 个主里程碑已交付 9 个**。P2.33 通过 SSH 访问各工程已有的 Web 页面，可在 VS Code 或浏览器中查看视频和状态。0.2.43 将它与三视图侧栏、多工程对照和发布审查合并为同一套界面。0.2.44 根据真机试用统一了操作名称和图标，并修复根目录为 overlayfs 的设备上无法对照和浏览远端文件的问题。

[离线安装](#在-vs-code-里离线试用) · [从侧栏操作工程](#从侧栏操作工程) · [SSH 登录与工程短路径](#ssh-登录与工程短路径) · [Orin Nano Super 真机推理](#在-orin-nano-super-上运行-yolov8n) · [运行测试](#运行测试) · [文档索引](#阅读顺序)

<details>
<summary>按功能查找操作指南</summary>

[工作区联合回滚](#联合回滚工作区) · [原生远程调试](#在编辑器里并行调试两个工程) · [检查 JetPack 兼容性](#检查-jetpack-兼容性) · [APT](#管理设备上的-apt-依赖) · [ROS 2](#构建并共享-ros-2-接口) · [工程构建](#构建并发布工程) · [文件与端口](#浏览远程文件与转发端口) · [故障诊断](#诊断应用故障与查看告警) · [服务编排](#编排服务与检查健康状态) · [后台服务](#后台服务与开机自启动) · [部署版本回滚](#查看和回滚部署版本) · [Python 锁](#锁定更新和回滚-python-环境) · [Python 环境](#隔离两个工程的-python-依赖) · [设备监控](#实时查看设备负载和功耗) · [多工程管理](#对照多个工程并审查发布) · [普通软件工程](#普通软件工程无需模型)

</details>

## 选择一个示例

| 想体验什么 | 从哪里开始 | 需要什么 |
| --- | --- | --- |
| 编辑一个工程时管理另一个工程 | [从侧栏操作工程](#从侧栏操作工程) | 在 VS Code 中打开一个 Project v2 工作区，查看本地入口无需 SSH |
| 在 Orin Nano Super 上部署 YOLOv8n | [真机配置与验证步骤](#在-orin-nano-super-上运行-yolov8n) | L4T 39.2.2、TensorRT 11.4.1、显式 FP16 模型和 ARM64 应用 |
| 一起回滚相互依赖的两个服务 | [保存并恢复健康版本](#联合回滚工作区) | 同一台支持 systemd 用户服务的 SSH 主机，设备保留历史版本和对应环境 |
| 为两个工程选择共同支持的 JetPack 版本 | [检查 JetPack 兼容性](#检查-jetpack-兼容性) | 在工作站使用 Orin Nano 8GB 样例即可，无需 SSH |
| 检查两个工程的共享包和版本冲突 | [管理设备上的 APT 依赖](#管理设备上的-apt-依赖) | 离线检查无需 SSH，查询真实安装状态需 Debian 或 Ubuntu 设备 |
| 让两个工程使用同一份 ROS 2 消息 | [构建并共享 ROS 2 接口](#构建并共享-ros-2-接口) | 两端安装兼容的 ROS 2 Humble，扩展宿主机安装 colcon、ament、rosidl、CMake 和 Python 打包工具 |
| 生成 Python wheel、C++ 可执行文件和源码归档 | [构建并发布工程](#构建并发布工程) | Linux 扩展宿主机上的 Python、pip、setuptools、wheel、CMake、Make 和 C++ 编译器 |
| 打开设备上的 Web 页面 | [访问设备上的 Web 应用](#访问设备上的-web-应用) | Project v2、已有 Web 服务和允许 TCP 转发的 SSH 连接 |
| 下载已发布文件或转发 TCP 端口 | [浏览远程文件与转发端口](#浏览远程文件与转发端口) | 已部署的 v2 工程，转发需要 SSH 服务端允许 TCP 通道 |
| 检测端口正常但业务异常、进程存活但不再处理数据 | [体验 HTTP 与心跳告警](#诊断应用故障与查看告警) | 支持 systemd 用户服务的 Linux SSH 主机，设备本机端口 18766 空闲 |
| 先等上游就绪再启动下游 | [编排 clock 和 reader](#编排服务与检查健康状态) | 支持 systemd 用户服务的 SSH 主机和一个空闲的本机 TCP 端口 |
| 断开 SSH 后继续运行应用 | [启动心跳服务](#后台服务与开机自启动) | 支持 systemd 用户服务的 SSH 主机，最后登出后继续运行需启用 lingering |
| 在编辑器中同时调试 Python 和 C++ | [调试示例](#在编辑器里并行调试两个工程) | Linux SSH 主机上的 LLDB，构建端的 CMake 和 C++ 编译器 |
| 在同一台主机上同时运行和调试两个程序 | [启动 clock 和 counter](#在-vs-code-终端运行和调试工程) | VS Code 扩展和可登录的 Linux SSH 主机，普通 Ubuntu 即可 |
| 只读检查文件、接口和依赖冲突 | [检查 dashboard 和 metrics](#在本机检查两个工程) | 本地 Node.js 和 Python，无需 SSH |
| 在工作站自动验收部署、重启和断点调试 | [运行回环测试](#验收安装版扩展) | Ubuntu 图形会话，测试自动创建临时 SSH 服务 |
| 体验 YOLOv8 ONNX、TensorRT FP16 和实时监控 | [试用内置推理示例](#在工作站体验实时流) | 工作站可模拟推理，真实推理需兼容的 Jetson 环境 |

## 当前可以做什么

新工程可在 `jetanvil.yaml` v2 中指定要发布的文件、目标目录和启动入口，再用 `jetanvil.workspace.yaml` v1 将多个工程组合到同一工作区。已有 `jetanvil.yaml` v1 工程仍支持原来的任务预览和 TensorRT 推理流程。

| 目标 | 0.2.44 已支持 |
| --- | --- |
| 访问 Web 应用 | 按工程和环境管理页面，验证端口归属，记住本机端口，检查无显示器环境 |
| 导入已有工程 | 静态检查源码和清单，预览 v2 配置，确认后创建新文件。已有 v1 文件保持原样 |
| 检查多工程工作区 | 按 Profile 选择各工程的环境，检查 UUID、接口绑定、目标约束和文件筛选结果 |
| 匹配 JetPack | 对照 19 组 JetPack、渠道和 L4T 组合，核对模块、内存、Ubuntu 及声明的 CUDA、TensorRT、cuDNN 版本 |
| 管理系统包 | 合并当前 Profile 的 APT 需求，检查已装版本、候选和间接依赖。仅在明确允许并确认后自动安装缺失包 |
| 管理 ROS 2 工作区 | 从 `package.xml` 识别多包依赖、查看构建顺序、运行 colcon，给进程、终端和服务指定发行版、Domain ID 和接口发布版本 |
| 构建工程 | 在 Linux 扩展宿主机或 ARM64 SSH 设备上按环境选择 Python、CMake 或自定义命令，跟踪日志，核对产物和 SHA-256，随选定源码一起发布 |
| 发布工程文件 | 给每个工程和环境指定独立目录，按 SHA-256 比较文件，只传输需要更新的内容。校验后切换该目录下的 `current` |
| 在同一台设备上管理多个工程 | 在 **Compare Projects** 对照部署版本与运行版本，查看 PID 和日志，在应用、调试器和 Bash 终端间切换 |
| 实时监控设备 | 无需启动推理或应用即可查看 CPU、GPU、内存、温度、CPU 与 GPU 频率和功耗，以及最近 60 次采样的趋势 |
| 管理远程文件与端口 | 按工程浏览当前版本和共享目录，上传下载时校验 SHA-256，按设备转发本机 TCP 端口 |
| 编排工作区 | 按依赖顺序启动服务，检查整组健康状态，预览并联合恢复各工程的发布版本和锁定的 Python 环境 |
| 排查应用故障 | 验证 HTTP 状态和 JSON 字段，检查主进程心跳。在 **Compare Projects** 确认告警、查看处置建议并追溯断线期间的故障 |
| 编排多工程服务 | 在 Profile 声明依赖和检查方式，按就绪顺序启动、逆序停止，追踪健康状态及设备端自动恢复 |
| 管理后台服务 | 按工程和环境固定发布版本和 Python 锁，设置自启动、崩溃重启，重连后查看状态、读取持久日志或独立启停 |
| 原生远程调试 | 在本地源码打断点，用 VS Code 查看变量、调用栈和单步执行，在 **Compare Projects** 查看各工程暂停状态和调试版本 |
| 管理远程进程 | 按工程和环境打开 Bash、运行 Python 脚本或可执行文件、用 `pdb` 调试 Python，查看 PID 和发布版本，独立停止或重启 |
| 管理部署版本 | 在 **Deployment history** 按本机时间和 Git 状态识别版本，标记稳定版，对比后回滚，删除旧版本或逐项确认卸载远端工程 |
| 锁定与回滚 | 在 `jetanvil.lock` 中记录直接和传递依赖的版本及 wheel SHA-256，预览差异，校验新环境后切换，按工程恢复旧环境 |
| 安装 Python 依赖 | 在 **Compare Projects → Environment** 检查冲突，确认后从离线 wheel 或 PyPI 创建独立虚拟环境，供运行、调试和 Bash 复用 |
| 分析依赖冲突 | 比较选中工程的 Python 数值版本约束，查看隔离建议。CLI 可对 Registry 能完整求解的原生 ARM64 Debian 依赖生成和校验锁文件 |
| 了解设备环境 | 只读探测本机或 SSH 主机，核对 JetPack、L4T、已安装的软件包和运行库文件 |
| 规划依赖 | 在 `jetanvil.yaml` 中声明所需能力，按环境计算最小增量依赖并解释选择原因 |
| 预览任务 | 查看任务依赖、构建指纹和跳过原因。可在本机用示例数据演练 |
| 远程部署示例应用 | 按 SHA-256 同步变更文件，调用 `trtexec` 构建 Engine，在发布环境复用并校验 |
| 观察推理过程 | 使用图片、视频、USB 或 CSI 摄像头及 RTSP 流，查看检测结果、实时日志、FPS 与主机读数 |

以 VS Code 内置的 **Release packages installed** 场景为例，模拟设备已安装 39 个发布依赖。开发环境需要新增 6 个包，发布环境新增 0 个。内置 v1 示例只生成依赖计划。v2 工程可单独声明并确认安装[缺失的 APT 包](#管理设备上的-apt-依赖)。

## 在本机检查两个工程

在 Ubuntu 工作站的仓库根目录使用 Node.js 24 或 26。首次安装开发依赖需要网络或本地缓存，之后可以离线试用。静态提取 Python 和 ROS 2 元数据需要系统 `/usr/bin/python3` 3.10+。无需安装 ROS 2、连接 Jetson 或准备模型。

```sh
npm ci
npm run --silent inspect
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml --profile release
npm run --silent inspect -- --discover examples/workspace/dashboard
```

[示例工作区](examples/workspace/jetanvil.workspace.yaml)包含 [Python 仪表盘](examples/workspace/dashboard/jetanvil.yaml)和 [ROS 2 接口工程](examples/workspace/metrics/jetanvil.yaml)。默认 `development` 组合会选中仪表盘的 2 个文件和接口工程的 3 个文件。切换到 `release` 后，仪表盘改用 `orin-nano-release`，接口工程仍用 `default`。最后一条命令显示导入预览，保留原配置。

在 JSON 中查看 `bindings` 和 `dependencies`。`dashboard.metric` 的 `resolved` 表示已匹配 `metrics.metric`。两个工程对 `packaging` 的版本要求互斥，`Isolated` 表示可分别管理。上述命令只在本机检查，不创建虚拟环境、不安装依赖，也不上传文件。详见[工作区与文件筛选](docs/core/workspace.md)和[依赖锁定与隔离](docs/core/lock.md)。

这两个工程用于演示接口和依赖检查，没有配置应用入口。要用 **Run Project** 和 **Debug with pdb**，请打开 [clock 和 counter 工作区](examples/processes/jetanvil.workspace.yaml)。也可先在本机运行 `npm run --silent inspect -- --workspace examples/processes/jetanvil.workspace.yaml`，确认两个成员各选中一个 `main.py`。

## 普通软件工程无需模型

假设你在开发一个使用 CUDA 运行库的命令行工具。[原有 v1 示例](examples/cuda-tool/jetanvil.yaml)只声明目标平台和所需能力。[v2 示例](examples/cuda-tool-v2/jetanvil.yaml)增加了持久工程 UUID 和适配器。两种格式均受支持。

```yaml
version: 1
project:
  name: cuda-tool
target:
  hardware: jetson-orin-nano-series
  jetpack: "6.2.1"
  l4t: "36.4.4"
capabilities:
  run: [cuda.runtime]
```

安装开发依赖后，先检查 v2 工程，再使用原有 v1 命令查看任务和选择依据。

```sh
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml
npm run plan -- --project examples/cuda-tool/jetanvil.yaml --task prepare
npm run demo -- --project examples/cuda-tool/jetanvil.yaml --why cuda-cudart-12-6
```

`npm run plan` 会列出 `configure` 和 `prepare` 两步。使用自带的 JetPack 6.2.1 快照和空包清单时，计划新增 36 个包。`--why` 可以追溯其中一个包的选择依据。

> `run:cuda.runtime` → `provider:nvidia:cudart` → `cuda-cudart-12-6=12.6.68-1`

仅声明能力的工程可检查配置和预览依赖。若要运行应用，请先准备可在目标机运行的文件，在 v2 工程中配置文件选择规则，再按[多文件部署指南](docs/vscode/projects.md)和[远程终端与进程管理指南](docs/vscode/processes.md)操作。

## 在 VS Code 里离线试用

在 Ubuntu 上使用 VS Code 桌面版 1.150 或更新的 1.x 版本。已有 VSIX 时，使用 **Extensions → … → Install from VSIX…** 选择安装包，或使用下面的校验和安装命令。若从源码构建，先在仓库根目录用 Node.js 24 或 26 运行 `npm ci` 和 `npm run vsix`。构建产物位于 `dist/`，该目录不随 Git 版本发布。

```sh
(cd dist && sha256sum -c jetanvil-0.2.44.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.44.vsix
```

### 从侧栏操作工程

在受信任的 VS Code 窗口中执行 **JetAnvil: Open JetAnvil Workspace**，选择 [clock 和 counter 工作区](examples/processes/jetanvil.workspace.yaml)。在 **Projects** 选中 `clock`，右键选择 **Open Local Entry**，在 `main.py` 中选中几行。点 `counter` 后，状态栏的活动目标变为 `counter`，编辑器仍保留 `clock` 的文件、光标和选区。切换编辑器标签不会改变目标。

- **Projects** 选择构建、发布和启动的目标。点箭头展开多环境工程。标有 **Via Profile** 的环境需切换 Profile，确认前可核对成员变化。右键活动工程或按 **Shift+F10** 打开菜单，可查看 **Release Review**、检查依赖和[设置部署目录](#将两个工程发布到同一台-ssh-主机)。
- **Sessions** 按会话列出应用、调试器和工程 Shell。直接在对应行 **Show**、**Stop** 或 **Close Shell**，不必切换目标。右键正在运行的应用，可用 **Open Web Application** 打开它自己的页面。切换 Profile 后，被排除的活跃会话标为 **Session only**，仍可查看或结束。
- **Device** 管理 SSH、登录终端和端口转发。活动工程声明了 Web 应用时，点 **Web Applications** 即可打开页面。从 **Projects** 标题栏打开 [Compare Projects](#对照多个工程并审查发布) 查看监控、服务和发布历史。在工程菜单点 **View Details** 或选中对照页中的工程行只改变查看对象。选择 **Set Active Target** 才会切换目标。

保存改动后，在活动工程行按需 **Build**，再执行 **Preview Changes**。有差异时核对 **Deploy Files** 或 **Update Project Link**。核验通过后按入口类型选择 **Run Project** 或 **Debug in VS Code**。切换目标或重连后需重新预览。构建和传输日志在 **Output → JetAnvil**。

打开活动工程的 Python 入口文件时，编辑器右上角会出现 **Run Project**，图标是带三角的显示器，程序在设备上运行。旁边的空心 ▷ 来自 Python 扩展或 Code Runner，只在工作站本地运行当前文件。**…** 菜单提供 **Debug in VS Code** 和发布审查。其他工程的文件和二进制工程不显示这些按钮，应用或后台服务运行期间也会隐藏。若还没有连接、构建或预览，点击后会提示下一步，每一步仍单独确认。

想启动设备上已部署的版本，又不上传本地改动，可右键活动工程，选择 **More Run Options → Run Deployed Release**。扩展会先打开 **Releases** 显示版本，再请求确认。

点击状态栏中的目标可切换工程或环境。显示 **Configuration error** 时点击可打开 YAML。任务进度单独显示，点击可请求取消。需要下一步操作按钮时，在设置中启用 `jetanvil.showProjectAction`，默认关闭。

**Open Local Entry** 从当前工程的文件清单查找 Python 的 `runtime.entry`，无需部署。二进制工程可用 VS Code 的文件浏览器打开源码。普通窗口中的源码位于本机，使用 Remote SSH 时位于扩展宿主机。JetAnvil 单独连接部署目标，详见 [SSH 设置](docs/vscode/ssh.md)。

### SSH 登录与工程短路径

1. **Device → Connect via SSH** 连接成功后，点主机名下方的 **Open Remote Terminal**。它从 SSH 账号的主目录打开登录 Shell，保留账号的启动文件、环境和提示符。无需先部署或预览。切换工程时可以继续使用同一终端，输入 `exit` 可结束登录。**Disconnect SSH** 会关闭该终端。
2. 在 **Projects** 选择成员。Project v2 默认用本机工程的文件夹名创建软链接，例如 `~/JetAnvil/Autoaim_2026` 和 `~/JetAnvil/comm_node`。非默认环境会追加环境名，例如 `Autoaim_2026-model-check`。想改名时，在 **Release Settings → Set Project Link Name** 输入一个名称，清空即可恢复默认。设置按工程和环境保存在本地 VS Code 工作区。名称限 1–64 个 ASCII 字母、数字、点、下划线或连字符，首字符须为字母或数字。
3. 选择 **Projects → Preview Changes**。首次发布或文件有变化时，确认 **Deploy Files**。旧工程已是 **Up to date** 但缺少链接、或只改了名字时，确认 **Update Project Link**。这一步保留版本号且不重传文件。预览本身不会写入。遇到名称冲突时请另选名称，JetAnvil 会保留已有文件、目录和其他链接。
4. 在登录终端运行 `ls -l ~/JetAnvil`，用 `cd ~/JetAnvil/comm_node` 进入当前版本。链接指向该环境的 `current`。发布或回滚后，重新执行这条 `cd` 命令即可进入切换后的版本。已经在旧目录中的 Shell 和进程会留在原版本。请在本机编辑源码再部署，直接改动发布文件会影响摘要校验。

**Run Project** 为应用打开独立的工程终端。若需在工程环境中手动执行命令，核验后点 **Projects → Open Project Shell**。Bash 提示符保留设备、工程、环境和账号，在发布根目录显示 `.`，在子目录显示 `./src`。用 `pwd -P` 查看完整路径。两种 Shell 都拥有 SSH 账号的权限，工程环境隔离只影响运行配置和依赖。

### 在 VS Code 终端运行和调试工程

1. 在受信任的 VS Code 窗口打开本仓库根目录，按 **Ctrl+Shift+P**，执行 **JetAnvil: Open JetAnvil Workspace**，选择 [examples/processes/jetanvil.workspace.yaml](examples/processes/jetanvil.workspace.yaml)。如果当前工作区根目录或 VS Code 工作区文件旁已有同名清单，扩展会优先加载它。
2. 在 **Projects** 选择 `clock`。在 **Device → Connect via SSH** 输入 OpenSSH 别名或 `[user@]host[:port]`。先核验主机密钥，使用公钥或 SSH agent 登录。目标 Linux 主机需有 `/usr/bin/python3` 3.10+。
3. 点击 **Projects → Preview Changes**，在 **Output → JetAnvil** 检查差异。首次部署时选择 **Deploy Files**，在 Quick Pick 中核对目标、目录和唯一的 **Upload** 文件 `main.py`，选择 **Deploy Files** 确认。若显示 **Up to date**，直接进入下一步。**部署会写入远端，启动和终端命令使用 SSH 账号的权限。**
4. 在活动工程行选择 **Run Project** 并确认。保持连接，切换到 `counter`，分别完成预览、部署和启动。两个工程都使用 `default` 环境，无需切换 Profile。
5. 在 `counter` 终端按 Enter 增加计数，右键活动工程选择 **Restart…** 并确认，检查计数是否归零。在 **Sessions** 的 `clock` 行点 **Show** 并按 Enter，运行时长应继续增长。两个程序均可输入 `q` 退出。

**试一次断点调试。** 在 **Sessions** 的 `counter` 行点 **Stop**，再点 **Projects → Preview Changes** 核验已部署版本。选择 **More Run Options → Debug with pdb** 后，在 `(Pdb)` 提示符依次输入 `break 7`、`continue` 和 `p count`，应看到 `0`。再次输入 `continue`，等程序提示时按 Enter，下次断点处输入 `p count` 应看到 `1`。用 `quit` 退出调试器。详见[远程终端与进程管理](docs/vscode/processes.md)。

### 在编辑器里并行调试两个工程

打开[双工程工作区](examples/debug/jetanvil.workspace.yaml)，选择 `development`，连接一台可信的 Linux SSH 主机。调试 C++ 需在远端系统安装 `lldb-dap` 或 `lldb-vscode` 和配套的 LLDB Server。VSIX 不含这两个调试器。示例默认使用系统 Python 和本机构建工具链。为 Orin 构建时请使用 ARM64 工具链或匹配架构的构建主机。

核验 Python 工程发布后，JetAnvil 自动检查远端解释器和当前 SSH 账号的调试器缓存。缺少时在活动工程行或 **Compare Projects → Session** 点击 **Install debugpy**，选择 PyPI 或设备上的离线 wheel。安装位置与系统 Python、项目虚拟环境和锁文件分开。同一 SSH 账号下的多个工程可共用。在 **More Run Options → Check Remote debugpy** 重新检测。**Run Project**、Bash 和 **Debug with pdb** 无需安装。详见[安装和离线准备](docs/vscode/debug.md)。

1. 在 [probe.py](examples/debug/sensor/probe.py) 和 [probe.cpp](examples/debug/worker/src/probe.cpp) 的第 3 行各打一个断点。
2. 在 **Projects** 选择 `sensor`，在工程行依次执行 **Preview Changes**、**Deploy Files**。核验后点击 **Debug in VS Code** 并确认。让 Python 暂停在断点。
3. 切换到 `worker`，先执行 **Projects → Build**，再预览、部署并启动调试。两个工程都应显示 **Paused**。从 **Run and Debug → Call Stack** 选择会话，在 **Variables → Locals** 中查看 `value`。按 F10 单步，Python 的值应从 40 变为 42，C++ 从 7 变为 10。
4. 在 **Sessions** 的一个调试会话上点 **Stop**，另一个仍可单步或按 F5 继续。若要重启仍在运行的会话，在对应的活动工程上选择 **Restart…**。断开 SSH 会结束该连接的交互会话。

原生调试会启动已核验发布中的新进程，暂不支持附加到已有 PID 或服务。无需手写 `launch.json` 或配置调试端口。调试表达式可使用 SSH 账号权限执行代码。参见[调试器配置、源码映射和工作站验收](docs/vscode/debug.md)。

### 在 Orin Nano Super 上运行 YOLOv8n

0.2.35 在 Ubuntu 工作站上通过 VS Code 扩展连接了一台 8 GB Orin Nano Super。设备运行 Ubuntu 24.04.5 和 L4T 39.2.2，JetPack 7.2.2 由 BSP 推断。扩展核对了 CUDA 运行库、TensorRT 运行库、ONNX 解析器、Python 绑定和 `trtexec`，无需安装系统包。

1. 打开[真机示例](examples/orin-super/jetanvil.yaml)。按[验收指南](docs/vscode/orin-super-acceptance.md)准备 `models/yolov8.onnx` 和 `bin/yolov8-onnx`。模型与 Engine 均不随仓库或 VSIX 分发。TensorRT 11 要求图中显式声明 FP16，应用仍用 FP32 输入输出。原 [JetPack 6.2.1 示例](examples/yolov8-tensorrt/jetanvil.yaml)保留 TensorRT 10 的 `--fp16`。
2. 连接 SSH，选择 **SSH host → Inspect**。查看 **Jetson diagnostics**。在 `orin-nano-dev` 中准备工作区，预览并同步文件，然后选 **Build FP16 engine**。核对主机和摘要后确认。
3. 依次执行 **Check compatibility → Deploy application → Use sample → Run inference → Verify result**。兼容性检查和推理都会在设备上执行上传的程序。**Use sample** 在此处只选择咖啡照片。切换到 `orin-nano-release`，准备工作区并选择 **Reuse engine**，重复检查、部署和推理。

真机两次独立运行得到相同的杯子（92.3%）和餐桌（73.6%）检测框，复用的 Engine 摘要一致。这是一张图片的功能验证，不能据此判断模型精度或持续帧率。

对于 Project v2，**Device → SSH User Session** 显示当前账号的 systemd 状态。缺少用户会话的专用 root Jetson 满足空闲条件后可手动开启[临时会话](docs/vscode/services.md#jetson-上的用户会话)。**25 分钟到期后服务会停止**，断开 SSH 不会重置计时。长期服务仍需正常登录会话及相应的持久化设置。

### 检查 JetPack 兼容性

在受信任的 VS Code 窗口运行 **JetAnvil: Open JetAnvil Workspace**，选择 [JetPack 双工程示例](examples/jetpack/jetanvil.workspace.yaml)。打开 **Compare Projects → Device → JetPack compatibility**。

1. 保持离线，选 `development`。**Release matrix** 显示两个工程共同匹配 JetPack 6.2.1 GA 和 L4T 36.4.4。点击 **Try Orin sample**，比较默认版本与模拟设备上的 CUDA 12.6、TensorRT 10.3。点击 **Check workspace host** 可对照当前工作站，amd64 与该目标不兼容。
2. 用 **JetAnvil: Switch Profile…** 切到 `portable` 查看六组候选。`legacy` 选择 6.0 GA，`modern` 选择 7.2 系列。`conflict` 中两个工程对 CUDA 的要求互斥，离线也能看到 **Incompatible**。
3. 连接实际目标后点 **Check SSH device**。声明 Jetson 目标的工程会在发布和启动前复查 SSH 主机。版本不兼容或缺少必要证据时，先处理面板中标出的工程和依赖。模拟结果不能授权部署。

[版本目录](docs/registry/compatibility.md)覆盖 17 个 JetPack 版本号，区分 6.0 DP 与 GA，也保留 5.1.5 的两种 L4T。默认组件版本来自 NVIDIA 发布资料。6.2.1 继续使用 DEB 快照。7.2.2 使用[独立文件清单](data/profiles/orin-nano-7.2.2.json)，只复用版本和 SHA-256 均匹配的已装文件。详见[配置、命令行检查与验收](docs/vscode/jetpack.md)。

### 管理设备上的 APT 依赖

在 **JetAnvil: Open JetAnvil Workspace** 中选择 [APT 双工程示例](examples/apt/jetanvil.workspace.yaml)。示例默认只读，可先在工作站体验冲突检测。

1. 选择 `workstation`，打开 **Compare Projects → Device → System packages**。`reader` 要求 `python3 >=3.10`，`reporter` 要求 `python3 >=3.8,<<4`。同一个包只列一次，下面保留各自的版本要求。
2. 切换到 `conflict` Profile。`reporter` 改为要求 `python3 <<3.10`，两个工程无法共用同一个版本。界面会显示 **Blocked**，无需连接设备。
3. 在 Ubuntu amd64 上切回 `workstation`，在 Orin Nano 8GB 上选择 `orin`。连接 SSH，点击 **Check packages**，核对已安装版本、候选版本和 APT 模拟给出的新增清单。

自己的工程可在 `dependencies.deploy`、`run` 或 `verify` 中声明 `kind: apt`。使用 `build.location: target` 时，`dependencies.build` 里的 APT 包也会纳入设备冲突检查和构建前的安装计划。缺失包的所有请求方都要允许 `isolation.system.allowChanges: true`，才可选择 **Install missing**。部署或启动时也能按相应阶段检查并提示安装。**每次系统安装都需单独确认，包安装脚本可能以 root 运行。** 扩展仅接受新增包的计划，保留已安装版本。系统包不会随工程回滚。详见[版本约束、设备权限和隔离测试](docs/vscode/apt.md)。

### 在 Jetson 上构建两个工程

下面是 Orin Nano Super 回放验收的配置要点。两个工程都把 `target.architecture` 设为 `arm64`，把 `target.rosDistribution` 设为 `jazzy`。工作站无需安装 Jazzy。仓库中的 Humble 示例仍使用默认的本机构建。

1. **准备设备**。选择 ROS 2 工程并连接 SSH，在 **Device → ROS 2 → Check ROS 2** 离线检查基础环境。Ubuntu 24.04 ARM64 缺少 Jazzy 时，可用 root 账号选择 **Preview installation**，联网核对包名、版本、下载大小和摘要。在原生环境中，只有显式允许 `isolation.system.allowChanges: true` 且未冻结锁时才能确认 **Install ROS 2…**。扩展校验签名索引和包摘要，测试通过后才发布到 `/opt/ros/jazzy`，保留已有安装和系统 dpkg 记录。共享安装不会随工程卸载。详见[安装范围与前提](docs/vscode/ros2.md#检查和安装设备上的-ros-2)。
2. **先发布提供方**。给 `comm_node` 的环境配置 `build: { system: colcon, location: target, source: src/interface, directory: ros }`，文件组包含接口包。确认设备已具备编译工具。检查所选源码与命令，再执行 **Build → Preview Changes → Deploy Files**。在 **Compare Projects** 核对当前发布版本。
3. **再发布客户端**。给 Autoaim_2026 配置 `build: { system: python, location: target, directory: wheels }` 和 `runtime.ros2: { provider: comm_node, domainId: 42 }`，提供方也使用 Domain ID 42。两个工程分别声明 PyYAML、NumPy 等运行依赖。部署 wheel 不会自动安装它，回放从已发布的 Python 源码入口运行。
4. **验证运行**。先启动接收端，再启动回放端。构建使用 SSH 账号权限和临时目录，产物传回扩展宿主机核验 SHA-256，发布需另行确认。重新连接后，再次发布前需重新构建。验收用 Unix 套接字传递帧序号和摘要，ROS 2 只验证本地消息往返。

### 构建并共享 ROS 2 接口

[ROS 2 示例](examples/ros2/jetanvil.workspace.yaml)包含一个生成消息的多包工作区 `sensors` 和一个使用该消息的 Python 工程 `dashboard`。两者使用独立的发布目录。仅查看包顺序时无需安装 ROS 2，可从仓库根目录运行 `npm run --silent inspect -- --workspace examples/ros2/jetanvil.workspace.yaml`。

1. 在受信任的 VS Code 窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择示例的 `lab` Profile 和 [sensors](examples/ros2/workspace/jetanvil.yaml)。点击 **Release Review**，展开 **ROS 2 workspace → Package build order**，确认 `telemetry_interfaces` 先于 `telemetry_reader`，检查每个包的外部依赖。
2. 两端准备好 ROS 2 Humble 和依赖。核对构建脚本，点击 **Projects → Build**。colcon 在 Linux 扩展宿主机合并安装各包。在 **Release Review** 中查看 **Build artifacts**，通过 **Device → Connect via SSH** 连接设备后，用 **Projects → Preview Changes → Deploy Files** 发布源码和 `ros/`。**Run Project** 会运行示例入口 `telemetry_reader/check_reading`，解码一次消息后退出。
3. 切到 [dashboard](examples/ros2/client/jetanvil.yaml)，构建 wheel 并发布到同一主机。刷新 **Compare Projects**，在 **Release Review** 的 **ROS 2 client** 核对 `sensors` 的版本，点击 **Run Project** 查看接口路径和读数。打开 **Projects → Open Project Shell**，运行 `ros2 pkg prefix telemetry_interfaces`，路径应包含相同的版本 ID。示例无需启动常驻节点。

客户端用 `runtime.ros2.provider: sensors` 显式选择提供方。两个工程的 `runtime.ros2.domainId` 都设为 `42`。切换提供方版本后，已有进程仍使用原来的路径。Ubuntu amd64 的构建产物只用于匹配的目标机。可以直接在 Orin Nano 上构建。详见[ROS 2 工作区与运行环境](docs/vscode/ros2.md)。

### 构建并发布工程

1. 在受信任的窗口运行 **JetAnvil: Open JetAnvil Workspace**，选择[双工程构建示例](examples/builds/jetanvil.workspace.yaml)。在 `development` 下选中 [reporter](examples/builds/reporter/jetanvil.yaml)，核对 **Release Review → Changes → Project build** 中的命令、脚本和选定文件，点击 **Projects → Build** 并确认。此时无需 SSH。**构建脚本拥有扩展宿主机上当前账号的权限。**
2. 在 **Output → JetAnvil** 查看进度。成功后展开 **Release Review** 的 **Build artifacts** 中的文件核对 SHA-256。Python 生成 `wheels/*.whl`。选择 [native](examples/builds/native/jetanvil.yaml) 再构建一次，CMake 将生成 `artifacts/bin/status`。切到 `archive` Profile 再构建 `native`，自定义脚本会生成 `artifacts/sources.zip`。
3. 在 **Device → Connect via SSH** 连接设备。对每个工程和环境，分别选择 **Projects → Preview Changes → Deploy Files**，核对清单并确认。源码与产物使用同一发布版本。改动选定输入后要重新构建。未声明 `build` 的工程继续直接预览和部署。

默认的 `build.location: local` 使用运行扩展的 Linux 主机。在普通 Ubuntu 窗口里是工作站，在 Remote SSH 窗口里是远程扩展宿主机。`target` 使用 JetAnvil 当前连接的 ARM64 设备。扩展会拦截已识别的 amd64 与 arm64 ELF 产物和 SSH 主机架构冲突。wheel 内容、运行库和 ABI 兼容性仍需单独验证。详见[构建配置与排错](docs/vscode/builds.md)。

### 访问设备上的 Web 应用

已有 Web 服务的工程可以直接接入。[clock 示例](examples/diagnostics/clock/jetanvil.yaml)按后台服务配置，需要支持 systemd 用户服务的 SSH 主机。打开该工程并连接 SSH，在 **Projects** 中执行 **Preview Changes → Deploy Files**，再到 **Compare Projects → Service** 依次选择 **Install service** 和 **Start service**。自己的工程若在终端中运行，保持 `restart: never`，核验后直接点 **Run Project**。

1. 在 **Compare Projects** 选择工程，打开 **Session → Web applications**。示例已声明设备端口 `18766`。自己的服务可用 **Add Web Application…** 确认源码建议或手动填写端口、协议和路径。**Save Locally** 保留在当前工作区，**Save to Project** 写入 `jetanvil.yaml`。
2. 点 **Check service**，再选 **Open in VS Code**、**Open in Browser** 或 **Copy URL**。确认 SSH 转发，选择 **Main page** 查看 `/time`，或选 **health** 查看 `/health`。两个页面共用一个端口。
3. **Change port…** 可指定本机端口。**Stop forwarding** 只关闭访问通道。切换到另一工程时，已运行工程的页面仍可使用。需要随启动转发时，在应用声明中设置 `forward: onRun`，并在启动确认框核对端口。

打开页面的入口各有明确的作用对象。**Device → Web Applications** 和 **Projects** 右键菜单针对活动工程，**Sessions** 右键菜单针对该行应用所属的工程，对照页中的操作针对 **Inspecting** 标出的工程和环境。切换 Profile 时，若某个成员被移出或更换环境，它的转发会关闭，确认前会列出受影响的页面，程序继续运行。

无显示器时，可从 **Device → Headless Environment** 或 **Compare Projects → Device → Headless environment** 进入检查，也可运行 **JetAnvil: Check Headless Environment**。只读检查会显示 SSH 会话与显示器状态。服务仍需自行提供 HTTP 或 HTTPS 页面。见 [Web 应用配置与真机验收](docs/vscode/web-apps.md)。

### 浏览远程文件与转发端口

在受信任的 Project v2 工作区连接 SSH。右键点击 **Projects** 中的活动工程，选择 **Inspect Project → Open Remote Files** 可查看该环境的文件。从 **Device → Forwarded Ports** 查看当前 SSH 连接的端口转发。两处都位于 **Compare Projects**。

1. 部署工程后，点 **Inspect Project → Open Remote Files**，再点 **Refresh** 列出 **Current release** 的文件。也可在 **Compare Projects** 选择工程行后打开 **Files**。点击目录进入，用 **Up** 返回。选择 **Download**，指定新的本地文件名，核对路径后确认。当前发布目录只读。
2. 选择 **Shared files → Upload file**。第一次成功上传时，设备会在部署目录的 `current/` 旁创建 `shared/`。这里适合放输入数据和运行结果。更新发布版本或回滚时会保留这些文件。应用需要自行读写这个目录。
3. 若设备上的 Web 服务已监听 `127.0.0.1:8080`，展开 **Port forwarding**，将 **Local port** 填为 `18080`，**Device port** 填为 `8080`。点击 **Start forwarding** 并确认，然后在扩展宿主上打开 `http://127.0.0.1:18080/`。点 **Stop** 或断开 SSH 即可关闭转发。

上传和下载都校验 SHA-256，单个文件最大 8 GiB，已有同名文件不会被覆盖。端口仅使用 IPv4 回环地址，重连后需要手动开启。使用 VS Code Remote SSH 时，本地端口位于扩展宿主机。详见[远程文件与端口转发](docs/vscode/remote-files.md)。

### 诊断应用故障与查看告警

[双工程样例](examples/diagnostics/jetanvil.workspace.yaml)模拟同一台 Orin Nano 8GB 上协作的两个服务。`clock` 提供本机 HTTP 接口，`reader` 读取并解析时间。两者只用 Python 标准库，可先在 Ubuntu 上体验。

1. 打开样例工作区并连接 SSH。按[服务编排步骤](#编排服务与检查健康状态)依次部署和安装 `clock`、`reader`，都选 **On failure**。在 **Projects → Workspace Orchestration** 中确认 **Start group**，等待两个成员都变成 **Healthy**。
2. `clock` 使用 `health: { type: http, port: 18766 }`。设备请求 `127.0.0.1:18766/health`，要求 HTTP 200 且 JSON 顶层 `status` 为字符串 `"ok"`。在远程账号的主目录新建空目录 `.jetanvil-demo-busy-health`，样例仍返回 200，但状态变成 `"busy"`。
3. 在 **Service alerts** 选择 `clock`，查看原因和处理建议。**Acknowledge alert** 仅在本次连接中标记这条告警已读。尽快移除刚才创建的空目录，展开 **Health timeline** 核对恢复记录。从首次失败到自动重启约有 14 秒。
4. `reader` 使用 `health: { type: heartbeat, maxAgeSeconds: 5 }`。[应用主进程](examples/diagnostics/reader/reader.py)每次成功解析时间才向 `JETANVIL_HEARTBEAT_FD` 写入两个字节 `ok`。这样可以发现进程仍在运行、业务却停止推进的情况。测试结束后执行 **Stop group**。

连接期间，扩展默认约每 5 秒查询已发现的受监督服务。离开对照页也能收到故障和恢复通知。将用户设置 `jetanvil.health.notifications` 关闭后，仅在对照页可见时自动轮询，告警留在面板中。断开 SSH 后没有即时通知。设备上的服务继续运行时，仍会检查并按策略恢复。重连可查看本次安装最近 16 条状态或原因变化，记录不包含 HTTP 正文。旧服务需停止并执行 **Update service**，才能采用新版启动器。详见[应用健康检查与故障演练](docs/vscode/diagnostics.md)。

### 编排服务与检查健康状态

在同一台主机上，先让 `clock` 监听本机端口，再启动从它读取时间的 `reader`。这两个[示例程序](examples/orchestration)只依赖 Python 标准库。

1. 在已打开本仓库的受信任窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择 [examples/orchestration/jetanvil.workspace.yaml](examples/orchestration/jetanvil.workspace.yaml)，连接有 systemd 用户会话的 SSH 账号。确认目标机的 `127.0.0.1:18765` 可专供示例使用。
2. 依次打开 `clock`、`reader`，对每个工程执行 **Projects → Preview Changes → Deploy Files**。在 **Compare Projects → Service** 选择 **On failure → Install service**。两者都安装后即可启动整组。
3. 在 **Workspace orchestration** 检查依赖顺序并确认 **Start group**。当两个服务都为 **Healthy**，选中 `reader` 并点 **View service logs** 查看时间样本。**Stop group** 会先停 `reader`，再停 `clock`。卸载也按此顺序。
4. 在自己的工作区通过 `profiles.<profile>.services` 声明健康检查及 `dependsOn`。未声明的工程仍可独立管理。设备端按配置检查进程、本机 TCP 端口、HTTP 接口或主进程心跳。达到连续失败阈值后按安装时的策略恢复。TCP 检查只确认指定端口可连接，不能验证应用协议或端口归属。

健康检查随已安装的服务运行。断开 SSH 后继续运行的条件见[后台服务](#后台服务与开机自启动)。修改检查或依赖后，停止服务并确认 **Update service** 才会更新设备上的策略。详见[服务编排与故障处理](docs/vscode/orchestration.md)。

### 联合回滚工作区

沿用上面的 `clock` 和 `reader`。如果新版本分别都能启动，但两个工程之间的协议不再兼容，可以一起切回上一次确认能协作的版本。

1. 在 **Projects → Workspace Orchestration** 选择 **Check health**。先确认两个服务都为 **Healthy**、各自运行的版本与部署版本一致，再用业务请求验证协作结果。点击 **Save checkpoint** 并确认。
2. 保留设备上的旧版本和对应 Python 环境。停止整组，分别发布新版本并执行 **Update service**，再点 **Start group**。验收新版本前请保留原检查点。
3. 需要恢复时，点 **Preview rollback**，逐项对照 **Deployed**、**Service**、**Checkpoint** 和 **Python lock**。确认允许短暂停机后点 **Roll back workspace**。设备先停下游，再切换整组版本，最后按依赖顺序启动并检查全部成员，包括此前已停止的服务。

每个 VS Code 工作区按 SSH 目标、Profile 和服务组保留一个检查点。回滚失败时 Runner 尝试恢复操作前的版本和运行集合。断线后先重连并核对结果。操作不改本地源码或 `jetanvil.lock`，也不恢复数据库、共享目录或 APT 包。详见[回滚条件与故障处理](docs/vscode/workspace-rollback.md)。需要通过跳板机登录时，参阅[单跳 SSH 配置](docs/vscode/ssh.md#通过跳板机连接)。

### 后台服务与开机自启动

想关掉 VS Code 后继续运行程序，可以先试试[心跳示例](examples/services/jetanvil.yaml)。它只使用 Python 标准库，每 30 秒记录一次 UTC 时间和 PID。

1. 在已打开本仓库的受信任窗口执行 **JetAnvil: Select Project Configuration**，选择 `examples/services/jetanvil.yaml`。连接能运行 `systemctl --user` 的 SSH 主机。选择 **Projects → Preview Changes → Deploy Files**，确认发布 `heartbeat.py`。
2. 在 **Compare Projects → Service** 选择 **On failure → Install service**，核对主机、工程和发布版本后确认。单独点 **Start service**，记下 PID。**View service logs** 可查看最近 100 行。服务与同一工程环境的交互式应用共用一个运行位置。
3. **Enable autostart** 让该服务随用户管理器启动。若显示 **Start at login**，最后一次登出后服务可能停止。需要无人登录就启动时，另行确认 **Enable lingering**，确认界面为 **Start at boot · Enabled**。这项账号设置会影响该用户的全部服务，可能需要管理员授权。
4. 断开再连接同一个 SSH 账号，选中相同工程和环境，查看 PID、重启次数和日志。部署或回滚后，**Restart service** 仍启动固定版本。切换到当前部署请用 **Stop service → Update service → Start service**。

试用完毕，选择 **Stop service**，按需 **Disable autostart**，再 **Remove service**。卸载会保留日志、发布版本和账号的 lingering 设置。详见[后台服务指南](docs/vscode/services.md)。

### 隔离两个工程的 Python 依赖

在受信任的 VS Code 窗口中打开 [dashboard 和 metrics 工作区](examples/workspace/jetanvil.workspace.yaml)，选择 `development`。SSH 主机需要 `/usr/bin/python3`、`venv` 和系统 pip。

1. 连接 SSH，打开 **Projects → Compare Projects** 并选中 `dashboard`。打开 **Environment → Dependency checks**。它要求 `packaging>=23,<24`，而 `metrics` 要求 `packaging>=24`。**Isolated** 表示可以分开安装。同一环境内的互斥版本会显示 **Conflict** 并阻止安装。
2. 默认从 SSH 账号的 `~/.jetanvil/wheels/` 读取可信的兼容 wheel，包括传递依赖。也可以选 **PyPI** 允许目标机联网。选择 **Install dependencies**，核对主机、成员、来源和版本后确认。对另一个成员重复操作。VS Code 在本工作区按 SSH 目标、配置文件路径、跳板、工程 ID 和环境分别记住来源。新组合默认离线，重连会重新检查环境。仅打开锁文件不会启用 PyPI。
3. 两边都显示 **Ready** 后，展开 **Environment details** 对照解释器路径与实际版本。发布文件后，依次在 **Projects** 中选择并核验两个工程，分别在 **Projects → Open Project Shell** 中运行 `python -c "print(__import__('packaging').__version__)"`。

有 Python 入口的工程也可以在 **Run Project**、**More Run Options → Debug with pdb** 或 **Restart…** 时确认自动准备依赖。Python 依赖保存在工程虚拟环境内。APT 依赖单独检查和确认。参见[环境配置、离线准备与故障排查](docs/vscode/environments.md)。

### 锁定、更新和回滚 Python 环境

在 **Compare Projects** 选择工程，打开 **Environment**。第一次可以直接从 **Preview lock** 开始。已有的未锁定环境仍可使用。

1. **Preview lock → Apply lock** 在 SSH 主机上解析依赖，先核对 **Proposed lock** 中的 Python 版本、平台和 wheel 摘要。确认后插件会准备独立环境，通过检查后再把锁写入工程的 `jetanvil.lock`。建议随工程提交这个文件。
2. **Check for updates → Apply update** 重新解析当前允许的版本。页面会列出新增、移除、升级、降级以及版本相同但摘要改变的包。安装失败时仍使用原锁。
3. **Previous locks → Preview rollback → Roll back** 校验并复用原目录。只要旧环境完整，移走旧 wheel 后仍可回滚。当前工作区为每个工程环境保留最近五份历史选择，只显示符合当前声明的记录。

切换锁后，先在 **Projects** 选中对应工程，再执行 **Projects → Preview Changes**，如有差异则确认 **Deploy Files**，再启动应用或重新打开 Bash。已有进程继续使用原解释器。详见[依赖锁与回滚指南](docs/vscode/python-lock.md)。

### 查看和回滚部署版本

在 **Projects** 选中要发布的工程，右键选择 **Release Settings → Set Release Details**。例如，给 Autoaim_2026 填写名称 `video-replay`，备注“已用同一段视频验证两个节点”。也可从命令面板执行 **JetAnvil: Set Release Details**，或在 **Deploy Files** 确认列表中补填。名称和备注均可留空，随下一次新部署写入设备。修改待发布信息后需重新核对预览。

每个设备上的工程、环境和部署目录单独计数。Autoaim_2026 和 comm_node 都可以从 `#001` 开始。回滚、只更新链接或只改备注都不生成新版本，单独删除的版本编号不会复用。旧记录沿用原 ID。能读取 Git 时，扩展自动记录本地 HEAD，并在工程目录内有未提交改动时显示 **Uncommitted changes**。展开版本可查看备注、完整提交号和 Release ID。

**预览看本机，历史看发布时。** 执行 **Preview Changes** 后，**Release Review** 和 **Output → JetAnvil** 显示本次读取的 Git 状态。部署历史按 VS Code 界面所在电脑的本地时间显示，悬停可查看当时的 UTC 偏移和原始时间。

| 预览或历史中的 Git 信息 | 含义 |
| --- | --- |
| `Git · a1b2c3d4e5f6` | 已有提交，工程目录内无待提交改动。短哈希为示例 |
| `Git · a1b2c3d4e5f6 · Uncommitted changes` | 工程目录有已暂存、未暂存或未跟踪的改动 |
| `Git · No commits yet` | 已初始化仓库，尚无首次提交 |
| `Git · Not tracked` / `Git · Not tracked at deployment` | 预览时未发现仓库，或该部署没有记录 Git 关联。旧记录也可能缺少这项信息 |

读取失败时显示 **Status unavailable**。单独执行 Git 提交不会改写已发布的版本。若文件和环境没变，预览可以显示新提交，设备上的 `#001` 仍保留原记录。

1. 如果 Project v2 工程声明了 Python 依赖，先应用锁并确认目标机环境就绪。通过 **Projects → Preview Changes → Deploy Files** 发布。修改源码或锁后再发布一次。只改锁时会复用全部文件，上传量为零。
2. 在 **Compare Projects** 选中工程和环境，进入 **Releases**。对照 **Current**（当前部署）和 **Running**（正在运行），展开版本查看完整 ID 和锁摘要。列表最多显示这个部署目录的 50 个版本。
3. 在旧版本上选择 **Preview rollback**，核对回滚将新增、删除、修改的文件、可执行权限变化及目标依赖。点 **Compare** 打开 VS Code 只读差异视图，左侧是设备当前版本，右侧是回滚目标。支持两侧各不超过 256 KiB 的 UTF-8 文本。模型等二进制文件可查看变更列表。选择 **Roll back deployment** 并确认主机与目录后，设备会再次校验目标文件、虚拟环境和当前版本 ID，再切换 `current`。
4. 已有进程继续运行原版本。需要切换交互式进程时，先用 **Set Active Target** 激活对应工程，再到 **Compare Projects → Releases** 选择 **Restart deployed** 或 **Start deployed**。没有应用在运行时，也可用 **More Run Options → Run Deployed Release**。启动使用**本地已保存**的 Python 或二进制入口、参数和工作目录，请确认它们与旧版文件兼容。

**清理旧版本。** 用 **Mark stable** 保护验收过的版本。**Delete release…** 每次只删除一个旧部署，默认选中 **Cancel**。确认后无法撤销。当前版本、稳定版、JetAnvil 会话或服务占用的版本，以及当前 VS Code 工作区检查点引用的版本均受保护。请自行确认其他工作区和完整 SSH 终端里手动启动的程序已不再使用它。删除会保留本地文件、共享目录和 Python 环境。

未声明 Python 依赖的工程可单独恢复源码。未锁定 Python 依赖的新版部署也能标记和清理，但不能回滚。缺少环境绑定的旧记录仅供查看。回滚不改动本地源码、`jetanvil.lock`、其他工程、数据库或系统包。冻结模式要求匹配本地锁。详见[部署历史与联合回滚指南](docs/vscode/releases.md)。

### 卸载远端工程

1. 备份要保留的共享数据和日志。停止所有环境的应用、调试和工程 Shell，停用并移除相关后台服务。另行检查完整 SSH 终端和其他工作站启动的程序。
2. 在 **Projects** 激活工程，连接目标 SSH 账号。右键该工程，选择 **Review Remote Project Uninstall…**，再点 **Uninstall remote project…**。检查主机、工程 UUID、各环境的部署目录、全部版本、工程软链接、共享数据、专属 Python 环境和服务日志。设备会核验归属。仍在使用或归属不明时会阻止操作。
3. 逐项勾选，单独确认稳定版本和将失效的本工作区回滚引用，再选择 **Permanently uninstall**。默认选中 **Cancel**。取消或漏选不会删除任何内容。**确认后无法撤销**，包括当前版本及部署计数器。本机源码、配置和锁文件、其他工程、系统包及共用缓存均保留。

JetAnvil 按工程 UUID 扫描所有托管环境。自定义目录依靠当前配置、该工作区对同一 SSH 目标的记录或可验证的工程软链接定位。若旧路径已失去这些线索，请先恢复原目录配置并重新预览。详见[卸载范围与故障处理](docs/vscode/releases.md#卸载远端工程)。

### 实时查看设备负载和功耗

打开受信任的 Project v2 工程或工作区，先用 **Device → Connect via SSH** 连接主机，再打开 **Monitoring / Hardware**。页面可见时，**Device monitoring** 会自动采样。无需部署应用、加载模型或启动推理。即使同时运行多个工程，面板显示的也是同一台主机的读数。在对照页切换查看对象或固定日志不会中断采样。

![监控图表显示 Ubuntu 工作站的 CPU、GPU、内存、温度、两项频率和显卡功耗趋势](docs/vscode/images/device-monitoring.png)

上图用 Ubuntu 回环 SSH 验收时的实测数据渲染。**Power** 下的 `NVIDIA GPU 0` 表示第一张独立显卡的功耗。Orin Nano 上检测到 `VDD_IN` 时显示模块输入功耗。不可读的指标显示 **Unavailable**。

- 默认每秒更新，可在 **Interval** 选择 1、2 或 5 秒。CPU 使用率从第二次采样开始显示。将鼠标停在趋势图上可查看样本数、最小值和最大值。
- **Pause** 冻结读数，**Resume** 重新采样。隐藏对照页会停止采集，返回时自动恢复先前正在运行的监控。暂停和隐藏都不影响应用终端。详见[设备监控指南](docs/vscode/monitoring.md)。

### 对照多个工程并审查发布

保持 `clock` 和 `counter` 运行，在 **Projects** 标题栏点 **Compare Projects**，或执行 **JetAnvil: Compare Projects**。**JetAnvil Workspace** 的两个视图共用侧栏和状态栏中的 **Target**。核对 SSH 主机、工作区和 Profile。**Logical target** 来自配置。

1. 按工程名、别名或环境筛选。选中 `clock` 只会改变 **Inspecting**。查看 **State** 和 **Health**，对照会话使用的版本 **Running** 和设备当前部署 **Deployed**。发布或回滚后，已有进程仍使用启动时的版本。用 **JetAnvil: Refresh Project Status** 复查远端。
2. 在 **Logs** 点 **Pin logs** 后选择 `counter`。**Pinned to** 仍指向 `clock`，**Session** 中的 **Show terminal** 和 **Stop** 则操作 `counter` 的对应会话。**Follow output** 仅适用于普通应用，确认后才显示后续输出，可能含终端回显。**Releases**、**Environment**、**Files** 和 **Service** 分别查看所选行的发布历史、环境、文件与服务。
3. 要发布 `counter`，先确认它标有 **Target**。若未激活，选择 **Set Active Target**。从活动工程菜单打开 **Release Review**，也可执行 **JetAnvil: Open Release Review**。在 **Changes** 核对构建位置、部署目录、Git 和文件差异，从 **Dependencies** 和 **Releases** 可进入该目标的环境和历史详情。查看详情不会批准写入，部署、依赖安装和回滚各自确认。

在 **Device** 中选择 **Disconnect SSH** 或改用其他工作区清单时，如果会结束交互会话、登录终端或端口转发，扩展会列出受影响的对象，默认选择 **Cancel**。重连后重新核对发布版本和 systemd 服务。启动交互式应用前需执行 **Projects → Preview Changes**。详见[多工程对照与发布审查指南](docs/vscode/explorer.md)。

### 导入或预览自己的工程

执行 **JetAnvil: Import Existing Projects**，选择一个或多个工程根目录。逐一审阅候选配置，点击 **Create File** 才会创建新文件。已有 v1 配置只预览迁移结果。

要查看多环境配置，执行 **JetAnvil: Open JetAnvil Workspace**，选择 [dashboard 和 metrics 工作区](examples/workspace/jetanvil.workspace.yaml)，或打开 [Multi-root 示例](examples/workspace/metrics-lab.code-workspace)。用 **Projects** 或 **JetAnvil: Switch Workspace Project** 切换成员，在 **Release Review** 检查 **File preview** 和 **Interface bindings**。从工作区行选择 **Switch Profile…** 或运行 **JetAnvil: Switch Profile…**。核对环境变化并切换到 `release` 后，`dashboard` 将提示冻结模式缺少锁文件。示例工程仍有未求解的依赖，不能生成完整锁文件。

### 将两个工程发布到同一台 SSH 主机

下方示例指定 Orin Nano 8GB、JetPack 6.2.1 和 L4T 36.4.4，发布时需要匹配的 SSH 主机和已核验的主机密钥。普通 Ubuntu 工作站请用[通用双工程示例](examples/processes/jetanvil.workspace.yaml)。**确认部署会实际写入所选主机。** 配置本地构建的工程请先执行 **Projects → Build**。声明了部署阶段 APT 依赖的工程会先检查系统包。文件发布不会自动启动程序。

1. 在 [dashboard 和 metrics 工作区](examples/workspace/jetanvil.workspace.yaml) 选择 `development` Profile 和 `dashboard`，点击 **Device → Connect via SSH**。核对 SSH 账号、主机和发布路径。
2. 默认 `managed` 模式使用 `~/.jetanvil/projects/<工程 UUID>/<环境>`，可用 `deployment.directory` 指定其下的相对子目录。选择 **Release Settings → Set Project Deployment Directory** 或 **JetAnvil: Set Project Deployment Directory** 可在当前会话中为这个工程和环境临时指定专属目录。清空输入即可恢复 YAML 设置。
3. 点击 **Projects → Preview Changes** 或执行 **JetAnvil: Preview Changes**。在 **Output → JetAnvil** 查看差异。有变化时，点击 **Deploy Files** 或执行 **JetAnvil: Deploy Files**。Quick Pick 列出将上传的路径（**Upload**）、本次发布不再包含的路径（**Omit**）和复用数量。**Omit** 会保留旧版本中的文件。核对目标和清单后，只有选择 **Deploy Files** 才会发布。校验通过后在目标目录的 `current` 下访问文件。
4. 保持连接，切换到 `metrics`，使用另一个专属目录，单独预览并确认。再次预览 `dashboard`，文件未变时应显示 **Up to date**。更新其中一个工程不会切换另一个工程的版本。

要将自定义目录写入 v2 配置，可在单环境根节点或指定的环境下添加以下字段。`direct` 模式要求填写专属目录，可用相对于 SSH 用户主目录的路径或绝对路径。不同工程或环境请使用不同目录。

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

该示例将文件发布到 `~/apps/dashboard-dev/current`。详见[多文件部署指南](docs/vscode/projects.md)。要体验原有的 v1 部署流程，执行 **JetAnvil: Open YOLOv8 Example** 查看任务计划。下方的独立演示窗口可用于完整模拟部署与实时预览。

### 为自己的工程配置启动入口

下面的片段适用于发布根目录包含 `main.py` 的 v2 工程。将它放在单环境配置的根节点、多环境的 `defaults` 或具体环境中。完整示例见 [counter/jetanvil.yaml](examples/processes/counter/jetanvil.yaml)。

```yaml
runtime:
  type: python
  entry: main.py
```

- **Run Project** 使用发布后的相对路径启动应用。预编译程序使用 `type: binary`，文件需具备执行权限。Python 入口可按声明准备虚拟环境。请提前安装原生库和 ROS 2 外部依赖。ROS 2 节点可使用 `type: ros2` 和 `package/executable` 入口。
- **Projects → Open Project Shell** 在已核验的发布目录打开独立 Bash，无需配置 `runtime.entry`。每个工程和环境可同时拥有一个 Shell 和一个运行或调试中的应用。
- **Restart…** 保持原运行或调试模式，使用当前已核验的版本。发布新文件不会重启旧进程。切换成员或重连后，先用 **Projects → Preview Changes** 核验版本，再启动或重启。
- **Sessions** 和 **JetAnvil: Manage Remote Sessions** 均可跨工程查看 PID 和发布版本。在对应行选择 **Show**、**Stop** 或 **Close Shell**。切换成员会保留会话，关闭终端会结束对应会话。**Disconnect SSH** 会结束该连接管理的交互会话，后台服务由 systemd 管理。

### 在工作站体验实时流

准备好上述 VSIX 和同名 SHA-256 文件，确保已安装系统 Python 3.10+、`python3-paramiko`、OpenSSH 客户端和 `ffmpeg`。在仓库根目录运行 `npm run vscode:live`，或选择 **Tasks: Run Task → JetAnvil: Local live stream**。独立的 VS Code 窗口会通过临时回环 SSH 连接准备内置示例，无需开发板或摄像头。

1. 点击 **Start stream**。FFmpeg 会生成动态彩条和色块，用来检查画面是否持续更新。检测框和推理耗时为模拟值，端到端 FPS、跳帧、重连次数和主机指标来自本次运行。
2. 看到画面后点击 **Stop & save → Verify result** 验证本次运行。**Cancel & discard** 可直接取消。关闭演示窗口会清理临时工作区。
3. 使用 `npm run vscode:live -- --release` 体验发布环境的 Engine 复用，或用 `npm run vscode:live -- --check` 自动验证两个环境。接入实际设备请看[实时流指南](docs/vscode/live.md)。

### 用咖啡短片体验视频监控

运行 `npm run vscode:video`，或选择 **Tasks: Run Task → JetAnvil: Local video demo**。看到咖啡短片预览后，点击 **Run video → Verify result**。下图中的杯子和勺子检测框是模拟结果，监控曲线显示 Ubuntu 主机的实测数据。实时流和视频演示都支持 `--release` 和 `--check`。详见[本机视频演示](docs/vscode/video.md#本机演示)。

![咖啡短片中的杯子和勺子模拟检测框、端到端 FPS 和 Ubuntu 主机监控曲线](docs/vscode/images/video-monitor.png)

<details>
<summary>在 VS Code 中手动连接、同步、构建和部署</summary>

### 远程设备与工作区

1. 打开受信任的工作区，执行 **JetAnvil: Open YOLOv8 Example**。从 **Target → Connect via SSH** 输入已核验的 OpenSSH 主机别名。连接使用公钥或 SSH agent。
2. 在 **Device** 页选择 **SSH host → Inspect** 查看真实系统，或选择 **Orin Nano 8GB sample → Inspect** 通过 SSH 重放样本。样本显示 **Simulated over SSH**。两个环境共享本次观测，分别求解依赖。
3. 在 **Environment match** 切换环境，查看 **Inspect dependencies**。核对主机和环境后，按需点击 **Prepare workspace**。此操作会向远端写入当前环境的生效配置，即使选择了模拟样本。准备工作区时只写配置和清单。
4. 在 **Artifact sync** 中核对文件，点击 **Preview changes**。确认变更后点击 **Sync artifacts**。开发环境同步 ONNX 和应用。再次预览会重新计算摘要，未变化的文件跳过传输。
5. 在 **orin-nano-dev → Remote engine** 点击 **Simulate build**。真实 Jetson 上请打开自己的项目，确认依赖齐全，再点 **Build FP16 engine**。观察日志并展开 **Engine details**，再次构建可验证 **Cache hit**。
6. 在 **Remote deployment** 依次选择 **Check compatibility → Deploy application**。选择 **Camera or RTSP** 配置目标主机上的设备，或用 **Sample stream** 生成测试图。点击 **Start stream**，查看连续画面和监控曲线，拖动 **Minimum confidence** 筛选检测框。点击 **Stop & save → Verify result**。
7. 保持连接，切换到 **orin-nano-release**，准备该环境的工作区后点击 **Reuse engine**。无需上传本地 Engine。若使用自己的预编译 Engine，可另行同步应用与 Engine，再点击 **Verify digest**。在发布环境重复第 6 步。详见[远程构建与复用指南](docs/vscode/engine.md)和[部署与推理指南](docs/vscode/deployment.md)。

内置示例搭配模拟设备使用标为 **Demo files** 的占位文件。自己的项目可用 **Choose file** 指定实际产物。即使选择了模拟设备，点击同步仍会将所列文件写到已连接的 SSH 主机。传输不会安装软件或执行推理。详见[文件同步与验收指南](docs/vscode/artifacts.md)。

视频文件可用 **Sample video** 预览咖啡短片，或用 **Choose video** 选择文件，然后点击 **Run video**。文件解码需要 Linux 扩展宿主上的 `ffmpeg` 和 `ffprobe`。样例共 17 帧，模拟检测框随画面移动，推理耗时为示例值。主机监控使用实际读数，无法采集的指标显示 **Unavailable**。详见[视频推理与实时监控指南](docs/vscode/video.md)。

图片输入需要扩展宿主的系统 Python 和 `python3-pil`。点击 **Use sample** 预览咖啡照片，或用 **Choose image** 选取 JPEG、PNG，再点击 **Run inference → Verify result** 查看五次推理的延迟统计。原生模式在用户确认后执行上传的 Linux ARM64 应用，应用将以 SSH 账号的权限加载 Engine。请只使用可信的应用和 Engine。[C++ 示例](examples/yolov8-tensorrt/native/main.cpp)支持视频、图片和无输入时的全黑测试帧。详见[图片推理与可视化指南](docs/vscode/images.md)。

![JetAnvil 英文界面中的咖啡照片、示例检测框和模拟计时结果](docs/vscode/images/image-results.png)

[SSH 使用与验收指南](docs/vscode/ssh.md)提供主机配置、文件范围、故障排查和 Ubuntu 回环测试步骤。

### 本机设备发现和匹配

1. 选择 **JetAnvil: Open YOLOv8 Example**，打开 **Device**，点击 **Discover devices**。
2. 选择 **Local host → Inspect** 读取工作区宿主。普通 x86_64 工作站会因架构不符而阻断两个 ARM64 环境。受限模式只显示模拟样本。
3. 选择 **Orin Nano 8GB sample → Inspect**。展开 **Capability evidence** 核对文件摘要。切换环境后点 **Inspect dependencies**，查看新增或复用软件包的原因。

界面为英文。设备探测需要 Linux 上的 `/usr/bin/python3` 3.10+，无需网络、Jetson SDK 或管理员权限。内置样本通过同一套 Runner 协议重放。详见 [P2.9 设备探测、能力证据和验收指南](docs/vscode/discovery.md)。

![JetAnvil Device Inspector](docs/vscode/images/device-inspector.png)

### 本地演练

选择 **Change input → Release packages installed**，从任务下拉框选择 **Run + Verify**，检查计划后点击 **Run rehearsal**。打开 **Execution** 查看进度和实时日志。演练使用模拟产物，无需 Python 或 Jetson 真机。探测或导入清单本身不会触发安装、编译或推理。详见 [P2.8 演练和执行边界](docs/vscode/execution.md)。

</details>

## 开发路线

P2.25–P2.33 已交付，P2.34–P2.36 待开发。9/12 按主里程碑计数，增补版本不重复计算。P2.33 聚焦已有 Web 服务，内置远程桌面已移出路线。为普通 Python 和 C++ 工程提供图像与交互接口留待后续阶段。

**为什么扩展已到 0.2.44，路线在 P2.33？** 版本号按交付顺序递增。[0.2.26](docs/vscode/orchestration.md) 和 [0.2.27](docs/vscode/diagnostics.md) 先交付了服务编排和应用健康检查。0.2.34 完成工作区编排，0.2.35–0.2.41 是在此基础上的增补。

### 已验证的范围

| 环境与版本 | 已验证 | 仍需验证 |
| --- | --- | --- |
| [Orin Nano Super，0.2.44](docs/vscode/remote-files.md#0244-真机验证) | 根目录为 overlayfs 的同一台设备。在安装版窗口中验证了 **Compare**、发布文件的浏览与下载、`shared/` 上传与回读、回滚差异和设备登录终端，传输前后 SHA-256 一致。临时工程已卸载，设备原有部署未变 | 本轮没有启动工程程序，视频、调试和断线清理沿用 0.2.43 的结果 |
| [Orin Nano Super，0.2.43](docs/vscode/web-apps.md#hardware-validation) | 新版界面与 Web 访问合并后的复测。同一台设备同时部署、运行四个独立的回放工程，首次部署、单文件更新、回滚、Run Deployed Release、断线清理和卸载均通过。两个 Python 工程同时停在断点，单步和停止互不影响。视频在 VS Code 中持续更新，85 帧摘要一致。设备原有的 10 个部署和系统包清单未变 | 完整应用、相机、串口、控制链路、设备上的 C++ 调试和远程断电重启 |
| [Orin Nano Super，0.2.42](docs/vscode/web-apps.md) | Autoaim_2026 和 comm_node 回放副本各自通过 SSH 转发，两个入口均返回 HTTP 200。解码了三张不同的 640×426 视频帧，首轮 85 帧摘要一致。VS Code 与 Chrome 均打开回执页，停止后两个端口均可重新绑定 | 完整应用、相机、串口、控制链路和远程断电重启 |
| [Orin Nano Super，0.2.41](#在-jetson-上构建两个工程) | Ubuntu 24.04 ARM64，安装 Jazzy，在设备构建 comm_node 的接口和 Autoaim_2026 回放子集的 wheel。独立虚拟环境分别使用 `packaging` 24.2 和 25.0，两个进程均通过本地消息序列化和 85 帧回放回执检查 | 完整业务依赖、ROS 2 节点通信、相机、串口与控制链路 |
| [Ubuntu 工作站，0.2.40](#验收安装版扩展) | 安装 VSIX，通过回环 SSH 部署 Autoaim_2026 和 comm_node 的副本，核对 Git 状态与卸载范围。诊断程序验证了双进程、断点与回滚 | 两个原工程的业务入口在同一台 Jetson 上联合运行和调试，相机与串口联调 |
| [Orin Nano Super，0.2.34 基线与兼容性测试包](docs/vscode/orin-super-acceptance.md#0234-基线验收范围) | 增量部署、监控、SSH 终端、`clock` 与 `reader` 两个服务的健康检查和源码联合回滚 | 真机上的 Python 虚拟环境联合换版、开机自启和断电恢复 |
| [Orin Nano Super，0.2.35](#在-orin-nano-super-上运行-yolov8n) | 在 TensorRT 11 上构建和复用 YOLOv8n Engine，两个环境均通过单图推理。另验证了临时 systemd 用户会话 | 持续视频负载、相机输入和其他推理后端 |

### 部署前需要确认

- Project v2 的 [Python、CMake、自定义构建](docs/vscode/builds.md)和 [colcon](docs/vscode/ros2.md) 支持在扩展宿主机或 ARM64 SSH 设备上执行。构建脚本具有对应账号的权限。TensorRT 示例在设备上构建 Engine。
- **[兼容性目录](docs/registry/compatibility.md)** 提供 19 组平台匹配信息。安装前仍需检查设备上的软件源、候选包及版本冲突。[APT 安装](docs/vscode/apt.md)仅在确认后补齐缺包。
- **[原生调试](docs/vscode/debug.md)** 支持通过 `launch` 启动 Python 和 C++ 程序，暂不支持按 PID 附加。
- **[工作区回滚](docs/vscode/workspace-rollback.md)** 需要保留对应的发布和依赖环境，不恢复系统包、共享文件或数据库。

### 里程碑与扩展版本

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
| P2.34 | Container Deployment | Docker、Compose 和容器隔离。当前支持原生部署与 Python 虚拟环境 | 待开发 |
| P2.35 | Universal AI Runtime | 将现有 YOLOv8 ONNX 与 TensorRT 流程扩展到更多模型类型及推理后端 | 待开发 |
| P2.36 | Stability & Release Preparation | 稳定性、资源清理、安装向导与发布准备 | 待开发 |

## 架构

[VS Code 扩展](apps/vscode)与命令行示例共用 [TypeScript Core](packages/core/src/index.ts) 的配置、工作区和依赖分析逻辑。

- [Python Registry](python/registry) 整理软件包、版本和文件证据，生成可离线核验的[快照](data/snapshots/registry-v2-jetpack-6.2.1.json)。
- [Discovery](packages/discovery/src/index.ts) 在工作区宿主机静态收集工程证据，生成配置草案和文件清单。
- [Core](packages/core/src/index.ts) 展开环境配置，将所需能力（Capability）匹配到具体实现（Provider），求解依赖并预览任务。
- [Controller](packages/controller/src/index.ts) 管理文件传输和任务调度，为每个[交互终端](packages/controller/src/process.ts)和[原生调试会话](packages/controller/src/debug.ts)建立独立 SSH 连接。
- [Runner](python/runner/runner.py) 在目标端按需启动，探测设备、校验发布文件、启动伪终端或调试适配器并回收会话子进程。确认安装服务时，它会为 systemd 用户管理器保存独立启动器和固定版本信息。

## 试跑 YOLOv8 ONNX 示例

在仓库根目录使用 Node 24 或 26。安装开发依赖后，示例可以完全离线运行。

```sh
npm ci
npm run plan -- --all
npm run plan -- --task build
npm run plan -- --all --scenario repeat --task run --task verify
npm run demo
npm run demo -- --env orin-nano-release --show-config
npm run demo -- --env orin-nano-dev --why libnvinfer-bin
npm run demo -- --project examples/yolov8-tensorrt/single/jetanvil.yaml
npm run demo -- --why libnvinfer-lean10
npm run demo -- --plugins --why libnvinfer-plugin10
node examples/yolov8-tensorrt/resolve.ts --json
```

假设 Orin Nano 8GB 原生运行预编译 C++ 推理程序，开发环境通过 `trtexec` 从 ONNX 构建，偏好 FP16。发布环境复用兼容 Engine。默认从空包清单出发，开发需要 45 个包，发布需要 39 个包。在发布依赖已装齐的清单上，开发只新增 6 个包，再次发布新增 0 个。数字包含基础系统和 BSP 依赖，真机结果取决于现有清单与模型。详见 [Core API、自定义清单与求解边界](docs/core/resolver.md)。

### 预览任务

`npm run plan` 默认预览开发环境的 `deploy`。用 `--task` 单独选择 configure、prepare、build、deploy、run 或 verify，可以重复指定。单独构建只需 41 个包。部署会补齐运行依赖，验证和运行各自依赖部署。发布环境没有构建节点，缺少兼容 Engine 时停止。

使用 `--scenario after-release` 模拟设备已有发布依赖，`repeat` 模拟此前已成功部署且文件仍然匹配，`model-changed` 模拟更换 ONNX 后的重建和发布阻塞。默认示例使用模拟摘要，全程只读。支持用 `--device` 和显式文件输入自己的观测。详见[任务图、指纹与预览示例](docs/core/lifecycle.md)。

### 配置项目

可以从[单环境简写](examples/yolov8-tensorrt/single/jetanvil.yaml)开始。需要区分开发与发布时，使用[多环境配置](examples/yolov8-tensorrt/jetanvil.yaml)，把共用的目标、模型和推理参数放在 `defaults`。环境通过 `extends` 继承另一个环境，标量按字段覆盖，数组整体替换。Core 在合并后推导能力，`engine: existing` 要求已有兼容引擎。

`--project` 指定文件，`--env` 选择环境，`--all` 分别求解全部环境，`--show-config` 只查看展开结果和字段来源。省略项目文件且不指定环境时，示例仍演示 P2.4 的四种清单组合。[配置参考](docs/core/project.md)给出优先级、诊断和验证方式。模型路径仅用于描述项目，示例不附带模型文件。

### 与 P2.3 对照

以下 Python 3.10+ 命令独立追溯证据并在 Ubuntu 上运行隔离的 APT 模拟。无需 Jetson、联网或安装目标包。

```sh
python3 examples/yolov8-tensorrt/trace.py
python3 examples/yolov8-tensorrt/trace.py --simulate
python3 examples/yolov8-tensorrt/trace.py --simulate --plugins
```

P2.3 的 579 个 DEB 候选和 8 组能力映射均保留在原快照中。详见[证据链与静态检查复现](docs/registry/enrichment-6.2.1.md)。

## 重建和核对快照

以下命令在仓库根目录执行。生成、增强版语义校验和全量测试需要与系统 Python 匹配的 `python3-apt`。假设 Ubuntu 已安装 `python3-venv` 和 `python3-pip`。首次安装开发依赖需要联网或本地包缓存。

```sh
/usr/bin/python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install './python/registry[test]'
baseline=data/baseline/registry-0.1
.venv/bin/jetanvil-registry migrate "$baseline/registry.json" \
  --expect "$baseline/expected.json" --check data/snapshots/registry-v2.json
.venv/bin/jetanvil-registry validate data/snapshots/registry-v2.json \
  --source "source:jetanvil:registry-0.1=$baseline/registry.json"
.venv/bin/jetanvil-registry enrich data/snapshots/registry-v2.json \
  --profile data/enrichment/jetpack-6.2.1 \
  --check data/snapshots/registry-v2-jetpack-6.2.1.json
```

安装完成后，最后三条命令只读。`migrate --check` 比对 P2.1 冻结指标和 P2.2 输出字节，预期包含 112 行、114 条证据、181 条关系和一条已知的 Wheel 部分解析警告。`validate` 检查图与证据。`enrich --check` 离线重放 P2.3 采集记录和能力目录，核对 1,890 个依赖组和增强快照的全部字节。要写出迁移快照，使用以下命令。

```sh
.venv/bin/jetanvil-registry migrate data/baseline/registry-0.1/registry.json \
  --expect data/baseline/registry-0.1/expected.json \
  --out data/snapshots/registry-v2.json
```

`--out` 只在验证成功后写入新文件或原子替换具有相同父快照的 v2 文件。结果相同时保留原文件。增强命令禁止覆盖父快照。对不同的 0.1 输入，另选输出路径并省略仅针对冻结基线的 `--expect`。详细边界见[生成与验收记录](docs/registry/migration-0.1.md)。

只检查结构或校验 P2.2 时可以创建普通隔离环境，安装 `./python/registry`。已安装系统 pip 但缺少 venv 的 pip 引导文件时，第一条命令可加 `--without-pip`，保留 `--system-site-packages`。修改 Python 源码或契约后，重新安装即可更新命令行程序。pytest 直接测试工作区源码。

- `validate` 默认检查结构、ID、图中引用、证据和快照身份。`--source` 可重复绑定不同来源的本地原件，核对原件 SHA-256 和 JSON Pointer 原值。对 0.1 还核对对应上游 URL 和摘要。非 JSON 材料只校验字节摘要。
- `--structure-only` 可单独检查结构，不能与 `--source` 同用。输出区分检查层级和绑定的原件数。成功退出码 0，校验不通过为 1，校验命令的读取、JSON 解析或用法错误为 2。同坐标异内容会报告警告并保留两者。
- 校验器不会下载材料、执行厂商命令、重跑采集器或改写快照。图通过校验并不保证原始声明真实或依赖可解。迁移时使用系统 Debian 解析器构建依赖分组，集成测试再逐项反向核对。

## 运行测试

TypeScript 工作区支持 Node 24 和 26，默认版本见 .nvmrc。Python 全量测试还使用系统的 `dpkg-deb`、`readelf` 和 `apt-get`。用 npm 锁文件安装依赖，运行共享样本、类型检查和基准回归。

```sh
npm ci
npm run typecheck
npm test
python3 tools/debian_facts.py data/snapshots/registry-v2-jetpack-6.2.1.json \
  --check examples/yolov8-tensorrt/debian-facts.json
.venv/bin/python -m pytest -q
(cd data/baseline/registry-0.1 && sha256sum -c SHA256SUMS)
```

图片测试需要 `python3-pil`，视频测试需要包含 `ffprobe` 的 `ffmpeg` 包。原生进程测试与 YOLOv8 后处理测试还需 `cc` 和支持 C++17 的 `g++`。

没有 python3-apt 时可以单独运行 `.venv/bin/python -m pytest -q python/registry/tests tests/integration/test_mapping.py`。此时个别 Debian 单元测试会跳过。全量集成测试要求 Debian 解析器，缺少它会明确失败。运行 pytest 时请确认 PATH 中使用受支持的 Node，缺少 Node 24+ 时会跳过跨语言对照。

[Registry v2](contracts/registry/v2.schema.json) 定义快照结构。项目配置支持 [Project v1](contracts/project/v1.schema.json) 和 [Project v2](contracts/project/v2.schema.json)。[Workspace v1](contracts/workspace/v1.schema.json)、[Local Settings v1](contracts/local/v1.schema.json) 和 [Lock v1](contracts/lock/v1.schema.json) 各自维护版本。修改契约后运行 `npm run generate`，再运行以上测试。`npm test` 会检查生成类型是否过期。[TypeScript 验证器](packages/contracts/src/index.ts)接受已解码对象，返回带类型的数据或带路径的错误。Registry 发布前还需 Python 的图语义检查。

### 验收安装版扩展

在 Ubuntu 图形会话中准备桌面版 VS Code、OpenSSH 客户端和系统 Python 的 `python3-paramiko`。从仓库根目录执行 `npm run vsix`，再按需要选一项测试。进程和服务验收还需系统 Python 的 `venv` 模块和 `python3-pip`。每项测试都会在独立的临时 VS Code 配置中安装 VSIX，无需开启系统 sshd 或连接 Jetson。

0.2.44 在 Ubuntu 上重新跑完了下表的全部套件。另在装有 Python 扩展和 Code Runner 的隔离窗口中用鼠标点击，核对了菜单名称、运行图标和设备终端。Runner 测试在用户命名空间中挂载 overlayfs，复现目录与文件设备号不同的情况，不需要管理员权限。

0.2.43 在 Ubuntu 上跑完了下表的全部套件，包括 Python 与 C++ 双调试器和新增的 `npm run vscode:web`。另用 Autoaim_2026 和 comm_node 的视频回放副本，在回环 SSH 和租赁的 Orin Nano Super 上执行同一套流程。副本使用新的工程 UUID，测试结束后已从设备卸载。未运行原工程的完整业务，也未启动相机、串口或控制链路。

每个套件会打开一个 VS Code 窗口。并行运行时建议不超过三个，Linux 常见的 128 个 inotify 实例上限会让更多窗口收不到文件变更事件。调试套件需要 LLDB，可用 `JETANVIL_TEST_LLDB` 指定未安装到系统的版本，见[调试指南](docs/vscode/debug.md)。

0.2.40 在 Ubuntu 临时 VS Code 配置中安装 VSIX，通过回环 SSH 部署 Autoaim_2026 和 comm_node 的副本。测试覆盖四种 Git 状态、仅提交时保留原记录、部分勾选取消卸载、确认后移除 comm_node 的远端自定义目录与软链接，并校验其本机文件和 Autoaim_2026 部署仍在。诊断程序还验证了双进程、断点、稳定标记和回滚。另用临时 Runner 目录验证跨环境清理、共享数据变化、服务占用和异常中断。未运行原工程业务入口，也未连接租赁设备。

0.2.39 在 Ubuntu 的临时 VS Code 配置中通过回环 SSH 测试。Autoaim_2026 和 comm_node 的副本分别保留了三个和一个编号版本。通过诊断程序验证了 Git 关联、只读差异编辑器、稳定标记跨重连保留、锁定环境与源码联合回滚，以及取消和确认删除。未运行原工程的业务入口，也未连接 Jetson。

0.2.38 的 Ubuntu 回环 SSH 验收覆盖了部署前的登录终端请求与输入、工程 Bash、链接修复、增量发布和回滚。测试服务器对登录请求返回固定回执。离线回放副本的两个短路径均指向核验过的版本，Python 断点单步后两端完成了 85 帧校验。

0.2.37 还在 Ubuntu 上通过回环 SSH 验收了独立的视频回放工作区。在本机源码中暂停并单步调试 Python 发送端时，接收端保持运行。继续执行后，两端核对了全部 85 帧的 SHA-256 回执。此次使用文件输入，未接入相机、串口或推理模型。该回放工作区不随仓库示例发布。

运行 `npm run vscode:smoke` 可在无需 SSH 的情况下检查 v1 与 v2 侧栏，以及切换 Profile、工程和环境时源码标签、选区与光标是否保留。下列回环测试使用本机临时 SSH 服务。

| 命令 | 验收内容 |
| --- | --- |
| `npm run vscode:workspace-rollback` | 用两个临时 systemd 用户服务验证检查点、重连、版本变更拦截、启动失败后的恢复和源码与 Python 环境联合回滚 |
| `npm run vscode:debug` | 构建 C++ 探针，验证断点跳转到本机 Python 源码、双工程同时命中断点、单步、局部变量、独立重启与停止、调试器回收 |
| `npm run vscode:registry` | 核对 Ubuntu 架构、模拟 6.0 GA 和 6.2.1，验证冲突、证据缺失、预览后换版和双工程部署 |
| `npm run vscode:apt` | 在[临时 APT 根目录](docs/vscode/apt.md#工作站验收)检查共享约束、只读保护、过期计划、间接包安装和部署前自动准备。需普通用户和 `dpkg-dev` |
| `npm run vscode:apt-check` | 只读核对工作站已安装的 Python 3、ROS 2 Humble 的 rclpy 和 geometry_msgs，验证两个工程独立发布 |
| `npm run vscode:ros2` | [ROS 2 Humble 验收](docs/vscode/ros2.md#工作站验收)，验证多包排序、colcon、两个工程的部署、并发消息编解码、终端路径与接口变更保护 |
| `npm run vscode:builds` | 在 Ubuntu 构建 wheel、原生 ELF 和自定义 ZIP，验证分工程部署、摘要、切换环境、重复预览与过期构建拦截 |
| `npm run vscode:remote-files` | 验证侧栏文件与端口入口、两个工程的远程浏览、分块传输、同名保护、OpenSSH 回环转发、端口占用、通道拒绝与断线清理 |
| `npm run vscode:web` | 两个工程各自提供页面，验证编辑器入口启动、监听进程归属、单独关闭与恢复转发、切换 Profile、Run Deployed Release 和断线清理 |
| `npm run vscode:diagnostics` | 用两个临时 systemd 用户服务验证 HTTP 200 业务异常、告警确认、后台轮询、断线时心跳超时、独立重启和重连后的诊断时间线 |
| `npm run vscode:orchestration` | 使用两个临时 systemd 用户服务验证 TCP 就绪、进程存活、依赖顺序、断开 SSH 后的故障恢复、日志和逆序停止。需要可用的用户管理器及本机空闲端口 |
| `npm run vscode:services` | 在真实 systemd 用户管理器中创建、启用并清理两个临时诊断服务。验证自启动链接、崩溃恢复、日志隔离、固定版本、重连及卸载。需要可用的用户管理器，不修改 lingering、不重启工作站 |
| `npm run vscode:processes` | 检查连接、部署、打开终端和启停时的源码与选区保留，以及部署历史、联合回滚、变更拦截、显式重启、离线安装互斥版本、锁定直接与传递依赖、更新与回滚、失败保护、环境变更检测、双工程并行、主机监控与暂停恢复、空闲采样、运行与部署版本对照、日志固定与隔离、远端文件变更检测、独立终端与重启、Python 断点与单步、断连清理和重连 |
| `npm run vscode:projects` | 托管目录与自定义目录、发布详情输入、独立编号、增量发布、摘要校验和重连 |
| `npm run vscode:ssh-smoke` | SSH 主机密钥检查、设备探测、v1 模拟构建和推理、工作区回归 |

除 `vscode:ssh-smoke` 外，表中的命令可在末尾添加 `-- /path/to/project-a /path/to/project-b`，改用两个可信工程的临时副本。**`vscode:ros2` 会执行第一个工程的 Python 打包代码和第二个工作区的 colcon 构建脚本**，随后只启动临时诊断入口。**`vscode:builds` 会执行第一个工程的 Python 打包代码和第二个工程的 CMake 规则**，请先检查[工具链和目录要求](docs/vscode/builds.md#工作站验收)。应用诊断和编排测试运行[两个诊断进程](apps/vscode/test/host/orchestration-probe.py)。单服务测试使用[服务探针](apps/vscode/test/host/service-probe.py)。进程测试运行[诊断脚本](apps/vscode/test/host/probe.py)，只对原工程的 Python 文件做编译检查。调试测试用[固定的 Python 与 C++ 探针](examples/debug)验证本地源码映射。要验证真实入口及外设，请在目标环境另行运行应用。

## 阅读顺序

[VS Code 扩展使用指南（英文）](apps/vscode/README.md)覆盖安装版的主要操作。各阶段文档记录了当时的实现，安装时以本页的版本号为准。

| 入口 | 内容 |
| --- | --- |
| [工作区与模块边界](docs/decisions/0001-boundaries.md) | Registry、Core、Controller、Runner 的分工和后续 MVP |
| [快照与身份](docs/decisions/0002-snapshot.md) · [证据与求解](docs/decisions/0003-evidence.md) | 已采纳的设计决策 |
| [数据字典](docs/registry/v2.md) | 字段、语义 ID、关系、选择器及摘要算法 |
| [0.1 映射基准](docs/registry/migration-0.1.md) | 三张来源表的映射、已知缺口和验收案例 |
| [P2.3 验收说明](docs/registry/enrichment-6.2.1.md) · [增强程序](python/registry/src/jetanvil_registry/enrichment) | APT 索引、实查文件、Provider 目录和两种环境的模拟 |
| [P2.4 求解说明](docs/core/resolver.md) · [Core](packages/core) · [原始基准](examples/yolov8-tensorrt/project.ts) | 能力查询、设备清单、最小增量、选择原因与独立对照 |
| [P2.5 配置说明](docs/core/project.md) · [示例配置](examples/yolov8-tensorrt/jetanvil.yaml) | 单环境、多环境、继承覆盖与能力推导 |
| [P2.6 生命周期](docs/core/lifecycle.md) · [预览入口](examples/yolov8-tensorrt/lifecycle.ts) | 任务依赖、分阶段求解、构建与部署指纹、跳过和阻塞原因 |
| [P2.7 可视化工作区](docs/vscode/workspace.md) · [扩展工程](apps/vscode) | 离线安装、环境切换、任务计划、依赖分析、配置定位、宿主验收 |
| [P2.8 本地演练](docs/vscode/execution.md) · [Controller](packages/controller) | 英文界面、进程调度、日志、取消、任务跳过和失败处理 |
| [P2.9 设备发现](docs/vscode/discovery.md) · [Runner](python/runner/runner.py) | 本机只读探测、设备匹配、Provider 文件校验、两套环境的依赖求解 |
| [P2.10 SSH 与远程工作区](docs/vscode/ssh.md) · [SSH 连接](packages/controller/src/ssh.ts) | 连接管理、远程探测、双环境配置同步和 SSH 回环验收 |
| [P2.11 产物同步](docs/vscode/artifacts.md) · [FileTransport](packages/controller/src/transport.ts) | 文件选择、增量计划、分块上传、SHA-256 校验和远程清单提交 |
| [P2.12 远程构建](docs/vscode/engine.md) · [Engine 任务](packages/controller/src/engine.ts) | SSH 实时日志、取消、TensorRT FP16 构建、产物校验与跨环境复用 |
| [P2.13 部署与推理](docs/vscode/deployment.md) · [Deployment 任务](packages/controller/src/deployment.ts) | 兼容性检查、应用与 Engine 成对部署、单帧推理、结果校验 |
| [P2.14 图片推理与可视化](docs/vscode/images.md) · [原生程序](examples/yolov8-tensorrt/native/main.cpp) | 图片预览与传输、交互检测框、类别与置信度、延迟和估算 FPS |
| [P2.15 视频推理与实时监控](docs/vscode/video.md) · [视频样例](examples/yolov8-tensorrt/videos/coffee-pan.mp4) | 连续帧、实时检测画面、端到端 FPS、主机 GPU、内存和温度 |
| [P2.16 摄像头与 RTSP 实时流](docs/vscode/live.md) | 目标主机采集、最新帧预览、限帧、重连和运行记录校验 |
| [P2.17 工程与工作区](docs/core/workspace.md) · [离线检查入口](examples/workspace/inspect.ts) | 导入预览、v1 兼容、文件筛选、Profile、设备槽位与共享接口 |
| [P2.17 锁文件与隔离](docs/core/lock.md) | 依赖冲突、环境指纹、锁文件生成与校验、更新和回滚预览 |
| [P2.18 多文件工程部署](docs/vscode/projects.md) | SSH 增量同步、自定义目录和按工程与环境独立发布 |
| [P2.19 远程终端与进程管理](docs/vscode/processes.md) | 工程终端、启动与停止、手动重启、Python 调试与多工程回环验收 |
| [P2.20 多工程对照与发布审查](docs/vscode/explorer.md) | 同一主机上的多工程视图、发布完整性、运行版本、项目日志与终端切换 |
| [P2.23 Python 依赖锁定与环境回滚](docs/vscode/python-lock.md) | 版本与摘要、冻结策略、差异预览、独立更新、离线回滚及故障处理 |
| [0.2.35 真机验收](docs/vscode/orin-super-acceptance.md) · [模型准备工具](examples/yolov8-tensorrt/native/prepare_yolov8n.py) | 设备证据、显式 FP16、双环境构建与推理、临时用户会话 |
| [0.2.34 工作区编排](docs/vscode/workspace-rollback.md) · [双服务示例](examples/orchestration/jetanvil.workspace.yaml) | 健康检查点、版本对照、联合回滚与失败恢复 |
| [0.2.33 原生远程调试](docs/vscode/debug.md) · [双工程示例](examples/debug/jetanvil.workspace.yaml) | SSH 调试通道、源码映射、并发会话和故障排查 |
| [0.2.32 JetPack 兼容性](docs/vscode/jetpack.md) · [数据来源](docs/registry/compatibility.md) | 设备匹配、跨工程版本约束与离线复现 |
| [0.2.31 原生依赖管理](docs/vscode/apt.md) | APT 版本合并、模拟、新增包安装、冲突保护和验收 |
| [0.2.30 ROS 2 工作区](docs/vscode/ros2.md) | 工作区识别、包排序、colcon 合并安装、共享接口、运行环境与验收 |
| [0.2.29 通用构建系统](docs/vscode/builds.md) | Python wheel、CMake 安装、自定义产物选择、架构核对和部署 |
| [0.2.28 远程文件与端口转发](docs/vscode/remote-files.md) | 文件目录、上传下载、SSH 本机转发和故障排查 |
| [0.2.27 应用健康检查与故障诊断](docs/vscode/diagnostics.md) | HTTP 与心跳检查、告警确认、故障模拟、离线恢复和旧服务升级 |
| [0.2.26 服务编排与健康检查](docs/vscode/orchestration.md) | 依赖声明、就绪判断、组操作、断线恢复和故障排查 |
| [P2.25 后台服务与持久运行](docs/vscode/services.md) | 用户服务、开机自启动、崩溃恢复、断线重连和持久化日志 |
| [P2.24 部署版本与联合回滚](docs/vscode/releases.md) | 版本标识、历史记录、源码与依赖联合回滚、重启和故障处理 |
| [P2.22 依赖管理与环境隔离](docs/vscode/environments.md) | 版本冲突、离线 wheel、按工程创建 Python 虚拟环境、启动前检查与故障排查 |
| [P2.21 设备实时监控](docs/vscode/monitoring.md) | 独立 SSH 采集、传感器来源、实时趋势、暂停与恢复、Ubuntu 和 Jetson 验收 |
| [共享样本](fixtures/registry/README.md) | 原始数据摘录、虚构验证记录、反例 |
| [Python 迁移程序](python/registry/src/jetanvil_registry/migration) · [TypeScript contracts](packages/contracts) | 从原始字节生成和校验，跨语言复算快照身份 |

## 保留的原型

[基线目录](data/baseline/registry-0.1) 保存 ZIP 中原始的 registry.json、registry.py 和 README.md。根目录的 registry.json、registry.py 也保留原字节。旧采集器默认会覆盖当前目录的 registry.json，请勿在基线目录运行它。需要重新采集时请按[原说明](data/baseline/registry-0.1/README.md)通过 `--out` 另存新文件。

原型和 P2.2 的 APT 数据只覆盖 r36.4 common 的部分包。P2.3 收录 4 份经签名元数据核验的索引子集。候选覆盖和离线模拟都不能证明真机可以安装和运行。

## 许可证

JetAnvil 的原创代码和文档采用 [MIT 许可证](LICENSE)。Copyright © 2026 AMwhisper and JetAnvil contributors.

第三方软件、厂商资料和示例素材保留各自的许可条款。示例照片由 Rachel Michetti 拍摄，经 [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee) 以 CC0 提供。示例短片由该照片制作。VSIX 内的 `dist/THIRD_PARTY_NOTICES.txt` 收录了打包依赖和素材的许可说明。
