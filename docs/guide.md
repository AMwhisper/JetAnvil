# 操作手册

[English](guide.en.md) · [返回 README](../README.zh-CN.md) · [进度报告](progress.md) · [开发与测试](development.md)

每一节讲一件事，按需要查找。第一次使用，请先跟着 README 的[图解操作](../README.zh-CN.md#图解操作)走一遍。界面文字保留英文，与 VS Code 中显示的一致。

- **从这里开始** · [选择一个示例](#选择一个示例) · [当前可以做什么](#当前可以做什么) · [在 VS Code 里离线试用](#在-vs-code-里离线试用)
- **日常操作** · [从侧栏操作工程](#从侧栏操作工程) · [SSH 登录与工程短路径](#ssh-登录与工程短路径) · [在 VS Code 终端运行和调试工程](#在-vs-code-终端运行和调试工程) · [在编辑器里并行调试两个工程](#在编辑器里并行调试两个工程) · [访问设备上的 Web 应用](#访问设备上的-web-应用) · [浏览远程文件与转发端口](#浏览远程文件与转发端口) · [实时查看设备负载和功耗](#实时查看设备负载和功耗) · [对照多个工程并审查发布](#对照多个工程并审查发布)
- **部署版本** · [查看和回滚部署版本](#查看和回滚部署版本) · [卸载远端工程](#卸载远端工程)
- **接入自己的工程** · [导入或预览自己的工程](#导入或预览自己的工程) · [检查工程能否在 Jetson 上运行](#检查工程能否在-jetson-上运行) · [为自己的工程配置启动入口](#为自己的工程配置启动入口) · [将两个工程发布到同一台 SSH 主机](#将两个工程发布到同一台-ssh-主机)
- **构建与依赖** · [构建并发布工程](#构建并发布工程) · [在 Jetson 上构建两个工程](#在-jetson-上构建两个工程) · [构建并共享 ROS 2 接口](#构建并共享-ros-2-接口) · [检查 JetPack 兼容性](#检查-jetpack-兼容性) · [管理设备上的 APT 依赖](#管理设备上的-apt-依赖) · [隔离两个工程的 Python 依赖](#隔离两个工程的-python-依赖) · [锁定、更新和回滚 Python 环境](#锁定更新和回滚-python-环境)
- **后台服务** · [后台服务与开机自启动](#后台服务与开机自启动) · [编排服务与检查健康状态](#编排服务与检查健康状态) · [诊断应用故障与查看告警](#诊断应用故障与查看告警) · [联合回滚工作区](#联合回滚工作区)
- **AI 推理示例** · [在 Orin Nano Super 上运行 YOLOv8n](#在-orin-nano-super-上运行-yolov8n) · [在工作站体验实时流](#在工作站体验实时流) · [用咖啡短片体验视频监控](#用咖啡短片体验视频监控) · [远程设备与工作区](#远程设备与工作区) · [本机设备发现和匹配](#本机设备发现和匹配) · [本地演练](#本地演练)

## 从这里开始

### 选择一个示例

| 想体验什么 | 从哪里开始 | 需要什么 |
| --- | --- | --- |
| 看着图走完部署、运行、网页、调试和回滚 | [图解操作](../README.zh-CN.md#图解操作) | 一台能用 SSH 登录的 Linux 主机，Jetson 或普通 Ubuntu 均可 |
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
| 只读检查文件、接口和依赖冲突 | [检查 dashboard 和 metrics](development.md#在本机检查两个工程) | 本地 Node.js 和 Python，无需 SSH |
| 在工作站自动验收部署、重启和断点调试 | [运行回环测试](development.md#验收安装版扩展) | Ubuntu 图形会话，测试自动创建临时 SSH 服务 |
| 体验 YOLOv8 ONNX、TensorRT FP16 和实时监控 | [试用内置推理示例](#在工作站体验实时流) | 工作站可模拟推理，真实推理需兼容的 Jetson 环境 |

### 当前可以做什么

新工程可在 `jetanvil.yaml` v2 中指定要发布的文件、目标目录和启动入口，再用 `jetanvil.workspace.yaml` v1 将多个工程组合到同一工作区。已有 `jetanvil.yaml` v1 工程仍支持原来的任务预览和 TensorRT 推理流程。

| 目标 | 0.2.60 已支持 |
| --- | --- |
| 访问 Web 应用 | 按工程和环境管理页面，验证端口归属，记住本机端口，检查无显示器环境 |
| C++ 看板 | 用 [C++ SDK](../cpp/visualization/README.zh-CN.md) 在应用内提供图像预览和数值曲线，支持原始像素和 OpenCV 图像 |
| 看板 | 通过已有 SSH 连接查看实时画面和曲线，用 [Python](../python/visualization/README.zh-CN.md) 或 [C++](../cpp/visualization/README.zh-CN.md) 让应用确认显示参数的修改 |
| 导入已有工程 | 静态检查源码和清单，预览 v2 配置，确认后创建新文件。已有 v1 文件保持原样 |
| 检查能否在 Jetson 上运行 | 首次部署前只读对照依赖清单、代码里的导入和编译好的文件，指出漏写的包、要手动安装的 SDK 和版本差别，生成 `requirements.txt` 草稿 |
| 一次确认装好并启动 | 按检查结果算出每个包的准确版本，确认一次后在设备上下载、安装、试导入，再部署并启动。中途断开可以接着处理 |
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

### 在 VS Code 里离线试用

在 Ubuntu 上使用 VS Code 桌面版 1.150 或更新的 1.x 版本。要体验当前源码版本，请先[从源码打包](development.md#从源码打包)，再进入 `dist` 目录。已公开的版本可从 [Releases](https://github.com/AMwhisper/JetAnvil/releases) 下载安装包和同名的 `.sha256` 文件。核对后运行下面的安装命令，也可以用 **Extensions → … → Install from VSIX…** 选择安装包。

```sh
sha256sum -c jetanvil-0.2.60.vsix.sha256
code --install-extension jetanvil-0.2.60.vsix
```

## 日常操作

### 从侧栏操作工程

在受信任的 VS Code 窗口中执行 **JetAnvil: Open JetAnvil Workspace**，选择 [clock 和 counter 工作区](../examples/processes/jetanvil.workspace.yaml)。在 **Projects** 选中 `clock`，右键选择 **Open Local Entry**，在 `main.py` 中选中几行。点 `counter` 后，状态栏的活动目标变为 `counter`，编辑器仍保留 `clock` 的文件、光标和选区。切换编辑器标签不会改变目标。

- **Projects** 选择构建、发布和启动的目标。点箭头展开多环境工程。标有 **Via Profile** 的环境需切换 Profile，确认前可核对成员变化。右键活动工程或按 **Shift+F10** 打开菜单，可查看 **Release Review**、检查依赖和[设置部署目录](#将两个工程发布到同一台-ssh-主机)。
- **Sessions** 按会话列出应用、调试器和工程 Shell。应用声明的网页列在它下面，点一下就打开。直接在对应行 **Show**、**Stop** 或 **Close Shell**，不必切换目标。切换 Profile 后，被排除的活跃会话标为 **Session only**，仍可查看或结束。
- **Device** 管理 SSH、登录终端和端口转发。断线后点主机行即可重连。活动工程声明了 Web 应用时，点 **Web Applications** 即可打开页面。从 **Projects** 标题栏打开 [Compare Projects](#对照多个工程并审查发布) 查看监控、服务和发布历史。在工程菜单点 **View Details** 或选中对照页中的工程行只改变查看对象。选择 **Set Active Target** 才会切换目标。

每个工程行依次写着状态、部署版本和下一步。行尾的数字是等待部署的文件数。出现 `!` 时，新版本已部署但还没有运行，选择 **Restart…** 即可换到新版本。

**保存、切换工程和连接后，JetAnvil 会自动比较文件。** 比较只读取，不上传，也不影响正在运行的程序。几次连续保存合并成一次。所选文件超过 200 MB 时不自动比较，运行或点 **Preview Changes** 时才读取。不需要时可在设置中关闭 `jetanvil.checkFilesAutomatically`。声明了构建的工程先执行 **Build**，成功后再自动比较。构建和传输日志在 **Output → JetAnvil**。

**有改动时，确认一次就能更新并启动。** 选择 **Deploy and Run** 或 **Deploy and Restart**，确认框列出要上传的文件和启动参数。确认后依次上传、核对、停掉旧程序、启动新程序。核对完成前旧程序照常运行，点状态栏的进度可以取消。只想部署时，在确认框选 **Deploy without Restarting**，或使用右键菜单的 **Deploy Files**。以下操作仍单独确认：第一次部署到某台设备、安装 Python 或系统包、在设备上构建、删除设备上的内容。

打开活动工程的 Python 入口文件时，编辑器右上角会出现运行图标，程序在设备上运行。它随状态变化：没有程序在运行时是带三角的显示器，运行中则是重启。旁边的小箭头打开更多方式，包括换参数运行和断点调试。空心 ▷ 来自 Python 扩展或 Code Runner，只在工作站本地运行当前文件。其他工程的文件和二进制工程不显示这些图标，后台服务运行期间也会隐藏。若还没有连接或构建，点击后会提示下一步。

启动前，工程里还没保存的文件会先自动保存，与 VS Code 启动调试时一样，并遵守设置 `debug.saveBeforeStart`。文件若在 VS Code 之外被改动，启动时也会重新比较。

通过软链接打开工作区或成员工程时，**Open Local Entry** 和断点会优先使用已打开的源码标签页。链接和真实路径下的两个标签页若都改了同一个文件，先合并并保存改动，再运行。如果链接改了指向，请把未保存的改动另存到其他位置，关闭受影响的标签页，再从命令面板执行 **Developer: Reload Window**。启动前，先核对工程目录。外部工程仍需授权，部署所选文件仍遵守 `files.followSymlinks`。

想启动设备上已部署的版本，又不上传本地改动，可右键活动工程，选择 **More Run Options → Run Deployed Release**。扩展会先打开 **Releases** 显示版本，再请求确认。

点击状态栏中的目标可切换工程或环境。显示 **Configuration error** 时点击可打开 YAML。任务进度单独显示，点击可请求取消。目标旁边的按钮是活动工程的下一步，与工程行和 **Release Review** 顶部的提示一致。不需要时可在设置中关闭 `jetanvil.showProjectAction`。常用操作还有[快捷键](../README.zh-CN.md#快捷键)。

**Open Local Entry** 从当前工程的文件清单查找 Python 的 `runtime.entry`，无需部署。二进制工程可用 VS Code 的文件浏览器打开源码。普通窗口中的源码位于本机，使用 Remote SSH 时位于扩展宿主机。JetAnvil 单独连接部署目标，详见 [SSH 设置](vscode/ssh.md)。

### SSH 登录与工程短路径

1. **Device → Connect via SSH** 连接成功后，点主机名下方的 **Remote Terminal**。它从 SSH 账号的主目录打开登录 Shell，保留账号的启动文件、环境和提示符。无需先部署或预览。切换工程时可以继续使用同一终端，输入 `exit` 可结束登录。**Disconnect SSH** 会关闭该终端。
2. 在 **Projects** 选择成员。Project v2 默认用本机工程的文件夹名创建软链接，例如 `~/JetAnvil/Autoaim_2026` 和 `~/JetAnvil/comm_node`。非默认环境会追加环境名，例如 `Autoaim_2026-model-check`。想改名时，在 **Release Settings → Set Project Link Name** 输入一个名称，清空即可恢复默认。设置按工程和环境保存在本地 VS Code 工作区。名称限 1–64 个 ASCII 字母、数字、点、下划线或连字符，首字符须为字母或数字。
3. 选择 **Projects → Preview Changes**。首次发布或文件有变化时，确认 **Deploy Files**。旧工程已是 **Up to date** 但缺少链接、或只改了名字时，确认 **Update Project Link**。这一步保留版本号且不重传文件。预览本身不会写入。遇到名称冲突时请另选名称，JetAnvil 会保留已有文件、目录和其他链接。
4. 在登录终端运行 `ls -l ~/JetAnvil`，用 `cd ~/JetAnvil/comm_node` 进入当前版本。链接指向该环境的 `current`。发布或回滚后，重新执行这条 `cd` 命令即可进入切换后的版本。已经在旧目录中的 Shell 和进程会留在原版本。请在本机编辑源码再部署，直接改动发布文件会影响摘要校验。

同一台设备的终端、网页和调试共用一次 SSH 登录，所以打开得更快。文件上传使用另一条连接，不会拖慢终端。上传若比平时慢很多，断开后重新连接一次，通常就能恢复。

**Run Project** 为应用打开独立的工程终端。若需在工程环境中手动执行命令，核验后点 **Projects → Open Project Shell**。Bash 提示符保留设备、工程、环境和账号，在发布根目录显示 `.`，在子目录显示 `./src`。用 `pwd -P` 查看完整路径。两种 Shell 都拥有 SSH 账号的权限，工程环境隔离只影响运行配置和依赖。

### 在 VS Code 终端运行和调试工程

1. 在受信任的 VS Code 窗口打开本仓库根目录，按 **Ctrl+Shift+P**，执行 **JetAnvil: Open JetAnvil Workspace**，选择 [examples/processes/jetanvil.workspace.yaml](../examples/processes/jetanvil.workspace.yaml)。如果当前工作区根目录或 VS Code 工作区文件旁已有同名清单，扩展会优先加载它。
2. 在 **Projects** 选择 `clock`。在 **Device → Connect via SSH** 输入 OpenSSH 别名或 `[user@]host[:port]`。先核验主机密钥，使用公钥或 SSH agent 登录。目标 Linux 主机需有 `/usr/bin/python3` 3.10+。
3. 连接后会自动比较文件。在活动工程行选择 **Deploy and Run**。首次部署先核对目标、目录和唯一的 **Upload** 文件 `main.py`，选择 **Deploy Files** 确认，再确认启动。若文件已是最新，会直接显示 **Run Project**。**部署会写入远端，启动和终端命令使用 SSH 账号的权限。**
4. 保持连接，切换到 `counter`，同样部署并启动。两个工程都使用 `default` 环境，无需切换 Profile。
5. 在 `counter` 终端按 Enter 增加计数，右键活动工程选择 **Restart…** 并确认，检查计数是否归零。在 **Sessions** 的 `clock` 行点 **Show** 并按 Enter，运行时长应继续增长。两个程序均可输入 `q` 退出。

**启动参数。** 点编辑器运行图标旁的小箭头，或右键活动工程，选择 **Run with Arguments…**。也可以在启动确认框中选 **Arguments** 那一行修改。输入框里先是当前参数，下面列出工程默认、`jetanvil.yaml` 中的预设和最近用过的五组参数。含空格的内容加引号。参数不经过 Shell，`*`、`$` 和 `|` 会原样传给程序，输入时会提示。重启沿用正在使用的参数，停止后重新启动则使用工程默认。点星号把当前参数存成预设，只在 YAML 中增加一行。自己输入的参数只保存在本机。像密码或令牌的参数会给出提醒，也不会被记住，因为设备上的其他用户能看到启动参数。

**启动失败。** 程序在启动后 5 秒内出错退出时，会显示退出码和最后一行输出。能对应到源码时可点 **Show Line** 打开那一行。如果刚换了新版本，点 **Go Back to #001 and Run** 会用同样的参数启动上一个能用的版本，本地文件保持不变。

**程序写出的文件。** 程序可以在自己的目录里写日志、录像、标定文件和数据库，写过之后同一个版本照样能再启动和回滚。新增的 `.py`、`.pyc`、`.so`、可执行文件、链接和没有后缀的文件算改动，需要重新部署。这些文件留在写出它们的版本里，部署新版本时不会带过去，可以用 **Remote Terminal** 在 `~/JetAnvil/` 下的工程文件夹里找到。手动运行 Python 时，请用 **Open Project Shell**，或在 **Remote Terminal** 里加上 `-B`，否则留下的 `__pycache__` 也算改动。

**试一次断点调试。** 选中 `counter`，选择 **More Run Options → Debug with pdb** 并确认，正在运行的程序会先结束。然后在 `(Pdb)` 提示符依次输入 `break 7`、`continue` 和 `p count`，应看到 `0`。再次输入 `continue`，等程序提示时按 Enter，下次断点处输入 `p count` 应看到 `1`。用 `quit` 退出调试器。详见[远程终端与进程管理](vscode/processes.md)。

### 在编辑器里并行调试两个工程

打开[双工程工作区](../examples/debug/jetanvil.workspace.yaml)，选择 `development`，连接一台可信的 Linux SSH 主机。调试 C++ 需在远端系统安装 `lldb-dap` 或 `lldb-vscode` 和配套的 LLDB Server。VSIX 不含这两个调试器，可以[由 JetAnvil 安装](vscode/debug.md#安装-lldb)。示例默认使用系统 Python 和本机构建工具链。为 Orin 构建时，可以[直接在设备上编译](vscode/builds.md#在-arm64-设备上构建)，也可以使用 ARM64 工具链或匹配架构的构建主机。

核验 Python 工程发布后，JetAnvil 自动检查远端解释器和当前 SSH 账号的调试器缓存。缺少时在活动工程行或 **Compare Projects → Session** 点击 **Install debugpy**，选择 PyPI 或设备上的离线 wheel。安装位置与系统 Python、项目虚拟环境和锁文件分开。同一 SSH 账号下的多个工程可共用。在 **More Run Options → Check Remote debugpy** 重新检测。**Run Project**、Bash 和 **Debug with pdb** 无需安装。详见[安装和离线准备](vscode/debug.md)。

1. 在 [probe.py](../examples/debug/sensor/probe.py) 和 [probe.cpp](../examples/debug/worker/src/probe.cpp) 的第 3 行各打一个断点。
2. 在 **Projects** 选择 `sensor`，选择 **Debug in VS Code**。首次会先确认部署，再确认启动。让 Python 暂停在断点。
3. 切换到 `worker`，先执行 **Projects → Build**，再选择 **Debug in VS Code**。两个工程都应显示 **Paused**。从 **Run and Debug → Call Stack** 选择会话，在 **Variables → Locals** 中查看 `value`。按 F10 单步，Python 的值应从 40 变为 42，C++ 从 7 变为 10。
4. 在 **Sessions** 的一个调试会话上点 **Stop**，另一个仍可单步或按 F5 继续。若要重启仍在运行的会话，在对应的活动工程上选择 **Restart…**。断开 SSH 会结束该连接的交互会话。

原生调试会启动已核验发布中的新进程，暂不支持附加到已有 PID 或服务。无需手写 `launch.json` 或配置调试端口。调试表达式可使用 SSH 账号权限执行代码。参见[调试器配置、源码映射和工作站验收](vscode/debug.md)。

### 访问设备上的 Web 应用

已有 Web 服务的工程可以直接接入。[clock 示例](../examples/diagnostics/clock/jetanvil.yaml)按后台服务配置，需要支持 systemd 用户服务的 SSH 主机。打开该工程并连接 SSH，在 **Projects** 中选择 **Deploy Files**，再到 **Compare Projects → Service** 依次选择 **Install service** 和 **Start service**。自己的工程若在终端中运行，保持 `restart: never`，直接点 **Deploy and Run**。

1. 在 **Compare Projects** 选择工程，打开 **Session → Web applications**。示例已声明设备端口 `18766`。自己的服务可用 **Add Web Application…** 确认源码建议或手动填写端口、协议和路径。**Save Locally** 保留在当前工作区，**Save to Project** 写入 `jetanvil.yaml`。
2. 点 **Check service**，再选 **Open in VS Code**、**Open in Browser** 或 **Copy URL**。确认 SSH 转发，选择 **Main page** 查看 `/time`，或选 **health** 查看 `/health`。两个页面共用一个端口。
3. 程序停在断点时无法响应，网页行会显示 **Waits at the breakpoint**，继续运行后恢复。**Change port…** 可指定本机端口。**Stop forwarding** 只关闭访问通道。切换到另一工程时，已运行工程的页面仍可使用。需要随启动转发时，在应用声明中设置 `forward: onRun`，并在启动确认框核对端口。

程序启动较慢时，自动检查可能先结束。若程序仍在运行但提示 `No service is listening on the device port.`，请查看终端输出。等服务开始监听后，在 **Session → Web applications** 中选择 **Check service**，再打开页面，无需重启程序。

### 离线添加看板

1. 保存文件，在受信任的 Linux 工作区选中要修改的 Project v2 工程。从命令面板运行 **JetAnvil: Add Visualization SDK…**，选择 **Python** 或 **C++**，无需连接 SSH。
2. C++ 工程会列出 CMakeLists.txt 中直接调用 `add_executable`、`ament_auto_add_executable` 或注册 ROS 2 组件的目录。选择建议位置，或填写工程内已有的父目录。用 `.` 表示工程根目录。扩展会在这个目录下添加 `jetanvil_viz`。确认前核对 **Create** 和 **Keep** 列表，两种 SDK 可共用一个文件夹。复制需要 Linux 的 `/proc` 和支持硬链接的文件系统。
3. 首次添加会打开只读示例。以后可再运行命令，点 **Show Example** 查看。ROS 2 Python 包可在检查页点 **Open setup.py**，合并示例注释里的两项配置。将调用加入自己的代码，再检查 **File Selection** 和部署分组。命令不会改动 YAML、CMake 和 ROS 2 打包配置，也不会安装依赖或部署。
4. **Check for Jetson** 发现本机缺少源码时，也会提供 **Add Visualization SDK…**。如果文件已存在但未选中，打开 **File Selection** 并检查忽略规则。修改后点 **Check Again**。

重复执行会保留相同的文件。发现清单中有文件内容不一致时，扩展会指出冲突并停止复制。换版本前先备份或改名，注意同目录里可能还有另一种 SDK。中途出错时先核对提示中列出的新文件，再重试。

C++17 工程可[启用图像预览](../cpp/visualization/README.zh-CN.md#显示图像)，在 **Add Web Application…** 手动填写与会话一致的设备端口，路径用 `/`。每个工程使用独立端口。启动后从 **Sessions** 打开页面，图像和曲线共用一个转发。看板在 C++ 进程内运行。开启[显示参数](../cpp/visualization/README.zh-CN.md#由应用确认显示参数)后，在本地桌面 VS Code 用普通 **Run** 启动，从 **Sessions** 选择 **Open in VS Code** 或 **Open in Browser**。已核验的 HTTP 主页会收到 30 秒有效的一次性邀请，各端口独立授权。也可在可信工作站手动解锁，修改由应用在下一次轮询时确认。

对于没有自建 Web 服务的 Python 工程，将[可视化 SDK](../python/visualization/README.zh-CN.md) 完整复制到入口脚本旁。ROS 2 Python 包请[在 setup.py 中加入 SDK 与网页资源](../python/visualization/README.zh-CN.md)。**Check for Jetson** 会列出部署时漏选的 SDK 文件。顶层明确导入 SDK 且用 `viz.start(port=5100)` 等常量端口调用时，**Add Web Application…** 可建议设备端口，也能识别函数和 with 块中的调用。端口动态计算时请手动填写，路径保留 `/`。调整显示参数请选 **Open in VS Code** 或 **Open in Browser**，核对转发地址以 `http://127.0.0.1:` 开头。在本地桌面使用普通 Run，只有手动打开已核验的 HTTP 主页才会带上一次性票据。新页兑换后旧页失去修改权限。用完请点 **Release control**。票据可能留在浏览器历史中，未用时 30 秒过期。扩展不接触写入密钥。

在[双工程示例](../examples/visualization/README.zh-CN.md)中，两个标签页分别显示 **Autoaim_2026** 和 **comm_node** 及各自的设备端口。在 `viz.start` 中指定 `title` 可自定义标题。前两条曲线会自动展开，点 **History** 最多可同时查看四条。悬停在数值上可看完整精度。

打开页面的入口各有明确的作用对象。**Device → Web Applications** 和 **Projects** 右键菜单针对活动工程，**Sessions** 中的网页行和右键菜单针对该行应用所属的工程，对照页中的操作针对 **Inspecting** 标出的工程和环境。切换 Profile 时，若某个成员被移出或更换环境，它的转发会关闭，确认前会列出受影响的页面，程序继续运行。

无显示器时，可从 **Device → Headless Environment** 进入检查，也可运行 **JetAnvil: Check Headless Environment**。只读检查会显示 SSH 会话与显示器状态。服务仍需自行提供 HTTP 或 HTTPS 页面。见 [Web 应用配置与真机验收](vscode/web-apps.md)。

### 浏览远程文件与转发端口

在受信任的 Project v2 工作区连接 SSH。右键点击 **Projects** 中的活动工程，选择 **Inspect Project → Open Remote Files** 可查看该环境的文件。从 **Device → Forwarded Ports** 查看当前 SSH 连接的端口转发。两处都位于 **Compare Projects**。

1. 部署工程后，点 **Inspect Project → Open Remote Files**，会自动列出 **Current release** 的文件。也可在 **Compare Projects** 选择工程行后打开 **Files**。点 **Refresh** 会重新读取设备。点击目录进入，用 **Up** 返回。选择 **Download**，指定新的本地文件名，核对路径后确认。当前发布目录只读。
2. 选择 **Shared files → Upload file**。第一次成功上传时，设备会在部署目录的 `current/` 旁创建 `shared/`。这里适合放输入数据和运行结果。更新发布版本或回滚时会保留这些文件。应用需要自行读写这个目录。
3. 若设备上的 Web 服务已监听 `127.0.0.1:8080`，展开 **Port forwarding**，将 **Local port** 填为 `18080`，**Device port** 填为 `8080`。点击 **Start forwarding** 并确认，然后在扩展宿主上打开 `http://127.0.0.1:18080/`。点 **Stop** 或断开 SSH 即可关闭转发。

上传和下载都校验 SHA-256，单个文件最大 8 GiB，已有同名文件不会被覆盖。端口仅使用 IPv4 回环地址，重连后需要手动开启。使用 VS Code Remote SSH 时，本地端口位于扩展宿主机。详见[远程文件与端口转发](vscode/remote-files.md)。

### 实时查看设备负载和功耗

打开受信任的 Project v2 工程或工作区，先用 **Device → Connect via SSH** 连接主机，再打开 **Monitoring / Hardware**。页面可见时，**Device monitoring** 会自动采样。无需部署应用、加载模型或启动推理。即使同时运行多个工程，面板显示的也是同一台主机的读数。在对照页切换查看对象或固定日志不会中断采样。

![监控图表显示 Ubuntu 工作站的 CPU、GPU、内存、温度、两项频率和显卡功耗趋势](vscode/images/device-monitoring.png)

上图用 Ubuntu 回环 SSH 验收时的实测数据渲染。**Power** 下的 `NVIDIA GPU 0` 表示第一张独立显卡的功耗。Orin Nano 上检测到 `VDD_IN` 时显示模块输入功耗。不可读的指标显示 **Unavailable**。

- 默认每秒更新，可在 **Interval** 选择 1、2 或 5 秒。CPU 使用率从第二次采样开始显示。将鼠标停在趋势图上可查看样本数、最小值和最大值。
- **Pause** 冻结读数，**Resume** 重新采样。隐藏对照页会停止采集，返回时自动恢复先前正在运行的监控。暂停和隐藏都不影响应用终端。详见[设备监控指南](vscode/monitoring.md)。

### 对照多个工程并审查发布

保持 `clock` 和 `counter` 运行，在 **Projects** 标题栏点 **Compare Projects**，或执行 **JetAnvil: Compare Projects**。**JetAnvil Workspace** 的两个视图共用侧栏和状态栏中的 **Target**。核对 SSH 主机、工作区和 Profile。**Logical target** 来自配置。

1. 选中 `clock` 只会改变 **Inspecting**。工程超过五个时，可按工程名、别名或环境筛选。查看 **State** 和 **Health**，对照会话使用的版本 **Running** 和设备当前部署 **Deployed**。发布或回滚后，已有进程仍使用启动时的版本。点编辑器右上角的 **Refresh Project Status** 复查远端。
2. 在 **Logs** 点 **Pin logs** 后选择 `counter`。**Pinned to** 仍指向 `clock`，**Session** 中的 **Show terminal** 和 **Stop** 则操作 `counter` 的对应会话。**Follow output** 仅适用于普通应用，确认后才显示后续输出，可能含终端回显。**Releases**、**Environment**、**Files** 和 **Service** 分别查看所选行的发布历史、环境、文件与服务。
3. 要发布 `counter`，先确认它标有 **Target**。若未激活，选择 **Set Active Target**。从活动工程菜单打开 **Release Review**，也可执行 **JetAnvil: Open Release Review**。在 **Changes** 核对构建位置、部署目录、Git 和文件差异，从 **Dependencies** 和 **Releases** 可进入该目标的环境和历史详情。查看详情不会批准写入，部署、依赖安装和回滚各自确认。

   <img src="images/review.png" width="830" alt="Release Review 页面，标出了下一步按钮、Compare 和部署文件夹">

   图中 1 是下一步，旁边用一句话说明现状。2 对比设备上的版本和本地文件。3 是工程在设备上的文件夹。

在 **Device** 中选择 **Disconnect SSH** 或改用其他工作区清单时，如果会结束交互会话、登录终端或端口转发，扩展会列出受影响的对象，默认选择 **Cancel**。重连后会自动比较活动工程的文件。systemd 服务的状态请在 **Compare Projects** 核对。详见[多工程对照与发布审查指南](vscode/explorer.md)。

## 部署版本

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
2. 在 **Compare Projects** 选中工程和环境，进入 **Releases**。没有列出版本时，点 **View history** 重新读取。对照 **Current**（当前部署）和 **Running**（正在运行），展开版本查看完整 ID 和锁摘要。列表最多显示这个部署目录的 50 个版本。
3. 在旧版本上选择 **Preview rollback**，核对回滚将新增、删除、修改的文件、可执行权限变化及目标依赖。点 **Compare** 打开 VS Code 只读差异视图，左侧是设备当前版本，右侧是回滚目标。支持两侧各不超过 256 KiB 的 UTF-8 文本。模型等二进制文件可查看变更列表。选择 **Roll back deployment** 并确认主机与目录后，设备会再次校验目标文件、虚拟环境和当前版本 ID，再切换 `current`。
4. 已有进程继续运行原版本。需要切换交互式进程时，先用 **Set Active Target** 激活对应工程，再到 **Compare Projects → Releases** 选择 **Restart deployed** 或 **Start deployed**。没有应用在运行时，也可用 **More Run Options → Run Deployed Release**。启动使用**本地已保存**的 Python 或二进制入口、参数和工作目录，请确认它们与旧版文件兼容。

**清理旧版本。** 用 **Mark stable** 保护验收过的版本。**Delete release…** 每次只删除一个旧部署，默认选中 **Cancel**。确认后无法撤销。当前版本、稳定版、JetAnvil 会话或服务占用的版本，以及当前 VS Code 工作区检查点引用的版本均受保护。请自行确认其他工作区和完整 SSH 终端里手动启动的程序已不再使用它。版本里有[程序写出的文件](vscode/processes.md#程序写出的文件)时会拒绝删除，以免丢失数据，请先在 **Remote Terminal** 里移走它们。删除会保留本地文件、共享目录和 Python 环境。

未声明 Python 依赖的工程可单独恢复源码。未锁定 Python 依赖的新版部署也能标记和清理，但不能回滚。缺少环境绑定的旧记录仅供查看。回滚不改动本地源码、`jetanvil.lock`、其他工程、数据库或系统包。冻结模式要求匹配本地锁。详见[部署历史与联合回滚指南](vscode/releases.md)。

### 卸载远端工程

1. 备份要保留的共享数据和日志。程序写在版本目录里的文件也要移走，否则会阻止卸载。停止所有环境的应用、调试和工程 Shell，停用并移除相关后台服务。另行检查完整 SSH 终端和其他工作站启动的程序。
2. 在 **Projects** 激活工程，连接目标 SSH 账号。右键该工程，选择 **Review Remote Project Uninstall…**，再点 **Uninstall remote project…**。检查主机、工程 UUID、各环境的部署目录、全部版本、工程软链接、共享数据、专属 Python 环境和服务日志。设备会核验归属。仍在使用或归属不明时会阻止操作。
3. 逐项勾选，单独确认稳定版本和将失效的本工作区回滚引用，再选择 **Permanently uninstall**。默认选中 **Cancel**。取消或漏选不会删除任何内容。**确认后无法撤销**，包括当前版本及部署计数器。本机源码、配置和锁文件、其他工程、系统包及共用缓存均保留。

JetAnvil 按工程 UUID 扫描所有托管环境。自定义目录依靠当前配置、该工作区对同一 SSH 目标的记录或可验证的工程软链接定位。若旧路径已失去这些线索，请先恢复原目录配置并重新预览。详见[卸载范围与故障处理](vscode/releases.md#卸载远端工程)。

## 接入自己的工程

### 导入或预览自己的工程

执行 **JetAnvil: Import Existing Projects**。窗口里只有一个文件夹时它已经勾选，也可以另选一个或多个工程根目录。Python 工程会先问由哪个文件启动，列出的是带有 `if __name__ == "__main__"` 的文件，以后可以在 `jetanvil.yaml` 里修改。接着逐一审阅候选配置，选择 **Create File** 才会创建新文件。**Show Findings** 会打开分析依据和警告。已有 v1 配置只预览迁移结果。

要查看多环境配置，执行 **JetAnvil: Open JetAnvil Workspace**，选择 [dashboard 和 metrics 工作区](../examples/workspace/jetanvil.workspace.yaml)，或打开 [Multi-root 示例](../examples/workspace/metrics-lab.code-workspace)。用 **Projects** 或 **JetAnvil: Switch Workspace Project** 切换成员，在 **Release Review** 检查 **File preview** 和 **Interface bindings**。从工作区行选择 **Switch Profile…** 或运行 **JetAnvil: Switch Profile…**。核对环境变化并切换到 `release` 后，`dashboard` 将提示冻结模式缺少锁文件。示例工程仍有未求解的依赖，不能生成完整锁文件。

### 检查工程能否在 Jetson 上运行

在电脑上能跑的工程，到了 Jetson 上常缺三样东西：清单里漏写的包、没有 ARM64 版本的包、只能在 x86 上用的库。**JetAnvil: Check for Jetson** 在部署之前把它们找出来。它只读取工程、你选的 Python 环境、设备和 PyPI 上的包信息，不安装、不上传。发给 PyPI 的只有包名和版本。

1. 选择 **Connect via SSH** 连接设备。工程用到第三方包或编译好的文件，又没有在这台设备上部署过时，状态栏的下一步就是 **Check for Jetson**。卸载远端工程后也会重新推荐。其他时候从 **Projects** 的右键菜单或命令面板打开。
2. 第一次会问平时用哪个 Python 运行这个工程，可以选 conda 环境、虚拟环境或系统 Python，列表写明各自缺什么。没有合适的就选 **Use the List Only**，没写版本的包会用最新版。选择只记在这台电脑上，点页面上的环境名可以更换。
3. **Needs you** 列出要你处理的事，写明原因和所在的行，点位置打开源码。顶部的按钮总是第一件要做的事。用不到的可以跳过，随时能 **Undo**。

| 发现 | 怎么处理 |
| --- | --- |
| 代码用到、清单没写的包 | 点 **Create requirements.txt…**，草稿在右侧打开，版本取自你选的环境。点 **Save File** 才写入，随后自动重新检查。已有 `requirements.txt` 时只在末尾补行 |
| 所选环境里也没有的模块 | 电脑上别的环境有这个模块时，页面会写出名字，换成那个环境。都没有时，自己把包名写进清单。JetAnvil 不猜包名 |
| PyPI 上没有的包，例如相机厂商的 `gxipy` | 按页面上的三步下载、安装，再点 **Check Again**。设备上真的能 `import` 才算装好，这一步会执行该模块的导入代码 |
| x86 的 `.so`、`.a` 和 SSE、AVX 指令 | 向厂商要 ARM64 版本，或修改这段代码。JetAnvil 不改源码 |
| TensorRT engine | 它只适合制作它的那种显卡，要在设备上重新生成 |
| 设备的 ROS 2 与电脑上的发行版不同 | 不用处理。保存结果时，设备上的发行版会写进 `target.rosDistribution`，程序也会启用 ROS 2 环境。ROS 2 要用的 PyYAML 和 NumPy 也会加进工程的环境。设备没有 ROS 2 时先保存，再到 **Device → ROS 2** 安装 |
| 设备的 ROS 2 缺少代码用到的模块，例如精简安装里没有 `sensor_msgs` | 在设备上补装对应的包。页面会给出 apt 包名的写法 |
| 不属于 ROS 2 的消息包，例如自己写的 `interface` | 它要在设备上构建。页面会写出源码所在的文件夹，做法见 [ROS 2 工作区](vscode/ros2.md) |

4. **JetAnvil can install these** 对照两边的版本，默认与电脑上相同。不同的写明原因，例如 PyTorch 2.7.1 的 ARM64 包不支持显卡，会改用支持设备 CUDA 的版本。没有清单的工程直接用设备自带的包，检查会在设备上试着导入代码用到的模块。全部可用时不需要处理，页面会单独列出它们的版本。想换成电脑上的版本，再点那里的 **Create requirements.txt…**。
5. 都处理完后点 **Save to Project…**，在差异视图里核对，再点 **Save to Project**。设备要用的版本和 SDK 的安装步骤会写进 `jetanvil.yaml`，`requirements.txt` 仍是电脑上的版本。
6. 顶部的按钮变成 **Set Up and Run…**，接下来看[一次确认，装好依赖并启动](#一次确认装好依赖并启动)。想分步做，就点 **Open Python Environment** 和 **Install dependencies** 安装，来源默认是 PyPI，步骤见[隔离两个工程的 Python 依赖](#隔离两个工程的-python-依赖)。

决定装什么的是清单，`import` 只用来找漏写的包。Python 清单取第一个存在的：`requirements.txt`（包括 `-r` 和 `-c` 引用的文件）、`pyproject.toml` 的 `[project]`、`setup.py` 和 `setup.cfg`。C++ 读取 `CMakeLists.txt` 和 `*.cmake`，再从电脑上已装的文件查出系统包名。工程里的 `.zip`、`.whl` 和 `.egg` 提供的模块算工程自带，不列为依赖。

要手动安装的 SDK 记在 `jetanvil.yaml` 里，别人打开工程也能看到同样的步骤。`note` 可以自己补充：

```yaml
dependencies:
  run:
    - kind: sdk
      name: gxipy
      import: gxipy
      page: https://en.daheng-imaging.com/list-58-1.html
      note: Linux SDK for ARM64, with the Python package
```

目前还有这些限制：

- 带显卡支持的 PyTorch 需要 JetPack 7。JetPack 6 要用 NVIDIA 单独发布的包，检查会注明只能用 CPU 运行。
- 只发布了源码的 Python 包不能在设备上编译，会改选有现成包的版本。
- 手动安装的 SDK 在系统 Python 里，默认的隔离环境看不到它。需要用到时，把 `isolation.python.mode` 设为 `system-site`。ROS 2 的 Python 节点默认就能看到。
- C++ 工程缺少的系统包要自己写进 `dependencies.build`，再到 **Device → System Packages** 安装。
- ROS 2 只核对发行版和 Python 模块，不检查 C++ 用到的包。
- `environment.yml`、`poetry.lock`、`uv.lock` 和 `conanfile` 暂不读取。

### 一次确认，装好依赖并启动

检查结果存进 `jetanvil.yaml` 后，检查页顶部的按钮是 **Set Up and Run…**。JetAnvil 先算清要装什么，请你确认一次，再依次下载、安装、上传和启动。确认之前不改设备。

1. 点 **Set Up and Run…**。电脑读取 PyPI 上的包信息，为设备选出每个包的准确版本，这一步不下载包。工程选用设备上 `~/.jetanvil/wheels` 里的包时，只核对那些文件，不联网。
2. 核对确认框。最上面写明装几个包、下载多少、要不要停掉正在运行的程序。往下是启动命令、部署位置、要上传的文件、可用空间和每个包的版本。空间可能不够时会提醒。还缺手动安装的 SDK 时，会先列出它们。
3. 要换启动参数，选 **Arguments**。可以修改，也可以选预设。改完回到同一个确认框，只用于这一次启动。
4. 选 **Set Up and Run**。列出了 SDK 时，按钮是 **Run Anyway**，确认这次用不到它们再选。设备逐个下载并核对 SHA-256，装进这个工程自己的虚拟环境，再试着导入代码直接用到的包。随后上传文件并部署，把版本记进 `jetanvil.lock`，最后启动程序。旧程序一直运行到新文件核对完。
5. 进度显示在页面顶部，点 **Cancel** 可以取消。核对过的包会留在设备上，再来一次不用重新下载，全部装好后清理。

程序启动后，页面顶部换成平常的下一步，例如 **Restart**。改了依赖清单并重新检查后，这个按钮会再出现。已经装好的环境只核对，不重装。

下载、安装或上传时断了线，JetAnvil 会说明安装中断，设备上的部署和锁文件都不变。重新连接，点 **Check Again**，再点 **Set Up and Run…** 就能接着来，下载好的包会写明 Reused。

如果 VS Code 也意外退出了，或者断开时已经开始提交部署，电脑上会留下一条记录，检查页显示 **A previous setup needs review**。点 **Review Pending Setup**，按显示的选项处理。这些选项都不会启动程序：

| 选项 | 什么时候出现 | 会做什么 |
| --- | --- | --- |
| **Clear Pending Setup** | 还没有开始提交部署 | 清掉电脑上的这条记录。锁文件没有变，可以重新开始 |
| **Verify and Finish** | 已经开始提交，不知道结果。要连着原来的设备，部署目录也没有改 | 设备上的版本和 Python 环境都与那次部署一致时，补写 `jetanvil.lock`。对不上就写明原因，什么都不改 |
| **Discard Record…** | 已经开始提交。核对不上，或不再用那台设备时选它 | 再确认一次，只删除电脑上的记录。之后在 **Deployment history** 里核对版本和锁文件 |

检查里还有没处理的事时，先处理完。只剩要手动安装的 SDK 时例外，按钮放在旁边，用视频代替相机的工程可以先跑。每次重新连接设备后，都要先点 **Check Again**，按钮才会回来。

下面的工程要分步安装和部署，JetAnvil 会写明原因：

- 在设备上构建，或作为后台服务运行。
- 用 colcon 构建自己的 ROS 2 包，或在 `runtime.ros2.provider` 里引用别的工程。
- `isolation.python.mode` 不是 `isolated`，或没有要安装的 Python 包。
- 缺少 APT 包，或设备缺少需要的 ROS 2 模块。装好以后就能用这个按钮。

### 为自己的工程配置启动入口

下面的片段适用于发布根目录包含 `main.py` 的 v2 工程。将它放在单环境配置的根节点、多环境的 `defaults` 或具体环境中。完整示例见 [counter/jetanvil.yaml](../examples/processes/counter/jetanvil.yaml)。

```yaml
runtime:
  type: python
  entry: main.py
  args: ["--source", "day.mp4"]
  presets:
    night: ["--source", "night.mp4", "--conf", "0.35"]
```

- `args` 是默认参数，`presets` 是可在 **Run with Arguments…** 中选择的几组参数，两者都可省略。每个列表元素是一个参数，含空格也不用另加引号。多环境配置会按名称合并 `defaults` 和各环境的预设。
- **Run Project** 使用发布后的相对路径启动应用。预编译程序使用 `type: binary`，文件需具备执行权限。Python 入口可按声明准备虚拟环境。请提前安装原生库和 ROS 2 外部依赖。ROS 2 节点可使用 `type: ros2` 和 `package/executable` 入口，Python 节点也会用上[工程自己的包](vscode/ros2.md#python-节点要用的包)。
- **Projects → Open Project Shell** 在已核验的发布目录打开独立 Bash，无需配置 `runtime.entry`。每个工程和环境可同时拥有一个 Shell 和一个运行或调试中的应用。
- **Restart…** 保持原运行或调试模式和正在使用的参数。有改动时会先部署，确认框写明要上传的文件。单独部署新文件不会重启旧进程。
- **Sessions** 和 **JetAnvil: Manage Remote Sessions** 均可跨工程查看 PID 和发布版本。在对应行选择 **Show**、**Stop** 或 **Close Shell**。切换成员会保留会话，关闭终端会结束对应会话。**Disconnect SSH** 会结束该连接管理的交互会话，后台服务由 systemd 管理。

### 将两个工程发布到同一台 SSH 主机

下方示例指定 Orin Nano 8GB、JetPack 6.2.1 和 L4T 36.4.4，发布时需要匹配的 SSH 主机和已核验的主机密钥。普通 Ubuntu 工作站请用[通用双工程示例](../examples/processes/jetanvil.workspace.yaml)。**确认部署会实际写入所选主机。** 配置本地构建的工程请先执行 **Projects → Build**。声明了部署阶段 APT 依赖的工程会先检查系统包。文件发布不会自动启动程序。

1. 在 [dashboard 和 metrics 工作区](../examples/workspace/jetanvil.workspace.yaml) 选择 `development` Profile 和 `dashboard`，点击 **Device → Connect via SSH**。核对 SSH 账号、主机和发布路径。
2. 默认 `managed` 模式使用 `~/.jetanvil/projects/<工程 UUID>/<环境>`，可用 `deployment.directory` 指定其下的相对子目录。选择 **Release Settings → Set Project Deployment Directory** 或 **JetAnvil: Set Project Deployment Directory** 可在当前会话中为这个工程和环境临时指定专属目录。清空输入即可恢复 YAML 设置。
3. 点击 **Projects → Preview Changes** 或执行 **JetAnvil: Preview Changes**。在 **Output → JetAnvil** 查看差异。有变化时，点击 **Deploy Files** 或执行 **JetAnvil: Deploy Files**。Quick Pick 列出将上传的路径（**Upload**）、本次发布不再包含的路径（**Omit**）和复用数量。**Omit** 会保留旧版本中的文件。核对目标和清单后，只有选择 **Deploy Files** 才会发布。校验通过后在目标目录的 `current` 下访问文件。
4. 保持连接，切换到 `metrics`，使用另一个专属目录，单独预览并确认。再次预览 `dashboard`，文件未变时应显示 **Up to date**。更新其中一个工程不会切换另一个工程的版本。

要将自定义目录写入 v2 配置，可在单环境根节点或指定的环境下添加以下字段。`direct` 模式要求填写专属目录，可用相对于 SSH 用户主目录的路径或绝对路径。不同工程或环境请使用不同目录。

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

该示例将文件发布到 `~/apps/dashboard-dev/current`。详见[多文件部署指南](vscode/projects.md)。要体验原有的 v1 部署流程，执行 **JetAnvil: Open YOLOv8 Example** 查看任务计划。独立演示窗口可以完整模拟部署与实时预览，见[在工作站体验实时流](#在工作站体验实时流)。

## 构建与依赖

### 构建并发布工程

1. 在受信任的窗口运行 **JetAnvil: Open JetAnvil Workspace**，选择[双工程构建示例](../examples/builds/jetanvil.workspace.yaml)。在 `development` 下选中 [reporter](../examples/builds/reporter/jetanvil.yaml)，核对 **Release Review → Changes → Project build** 中的命令、脚本和选定文件，点击 **Projects → Build** 并确认。此时无需 SSH。**构建脚本拥有扩展宿主机上当前账号的权限。**
2. 在 **Output → JetAnvil** 查看进度。成功后展开 **Release Review** 的 **Build artifacts** 中的文件核对 SHA-256。Python 生成 `wheels/*.whl`。选择 [native](../examples/builds/native/jetanvil.yaml) 再构建一次，CMake 将生成 `artifacts/bin/status`。切到 `archive` Profile 再构建 `native`，自定义脚本会生成 `artifacts/sources.zip`。
3. 在 **Device → Connect via SSH** 连接设备。对每个工程和环境，分别选择 **Projects → Preview Changes → Deploy Files**，核对清单并确认。源码与产物使用同一发布版本。改动选定输入后要重新构建。未声明 `build` 的工程继续直接预览和部署。

默认的 `build.location: local` 使用运行扩展的 Linux 主机。在普通 Ubuntu 窗口里是工作站，在 Remote SSH 窗口里是远程扩展宿主机。`target` 使用 JetAnvil 当前连接的 ARM64 设备。扩展会拦截已识别的 amd64 与 arm64 ELF 产物和 SSH 主机架构冲突。对预编译的二进制入口也会检查处理器架构。详见[构建配置与排错](vscode/builds.md)。

**二进制入口的设备查库（开发预览）**

- **构建前**，以 [C++ 看板](../cpp/visualization/README.zh-CN.md)为例，在构建端准备 `libjsoncpp-dev`。CMake 会试编译和链接。设备运行时需要与可执行文件匹配的共享库，具体版本取决于工具链。
- **Deploy Files** 完成后，扩展静态读取已核验的 ELF 入口，按直接依赖、系统缓存、程序搜索路径和 ROS 2 环境检查。只部署文件不会运行入口。若找不到库，查看 **Release Review** 和 **Output → JetAnvil**。文件仍会保留，旧进程继续使用原版本。
- **Run、Restart、原生调试** 以及服务安装、启动、重启和联合回滚获准后，JetAnvil 使用设备的系统加载器检查间接依赖和符号版本。请只批准可信工程。若确认缺少依赖，先补齐匹配的库再重试。只在设备 APT 能查到相应 JsonCpp 候选包时提示包名，检查不会安装软件。核对包名后，可在 `dependencies.run` 中添加 `kind: apt` 的条目，再到 **Device → System Packages** 预览并确认安装。缺少符号版本时，优先用 `build.location: target` 在设备上重新构建。
- 检查针对使用标准 glibc 加载器的 Linux x86-64 和 ARM64 动态程序。脚本、静态程序、自定义加载器或无法确定的情况不会因这项检查被拦截。程序自行加载的插件、wheel 或完整 ABI 兼容性仍需运行验证。

### 在 Jetson 上构建两个工程

下面是 Orin Nano Super 回放验收的配置要点。两个工程都把 `target.architecture` 设为 `arm64`，把 `target.rosDistribution` 设为 `jazzy`。工作站无需安装 Jazzy。仓库中的 Humble 示例仍使用默认的本机构建。

1. **准备设备**。选择 ROS 2 工程并连接 SSH，在 **Device → ROS 2 → Check ROS 2** 离线检查基础环境。Ubuntu 24.04 ARM64 缺少 Jazzy 时，可用 root 账号选择 **Preview installation**，联网核对包名、版本、下载大小和摘要。在原生环境中，只有显式允许 `isolation.system.allowChanges: true` 且未冻结锁时才能确认 **Install ROS 2…**。扩展校验签名索引和包摘要，测试通过后才发布到 `/opt/ros/jazzy`，保留已有安装和系统 dpkg 记录。共享安装不会随工程卸载。详见[安装范围与前提](vscode/ros2.md#检查和安装设备上的-ros-2)。
2. **先发布提供方**。给 `comm_node` 的环境配置 `build: { system: colcon, location: target, source: src/interface, directory: ros }`，文件组包含接口包。确认设备已具备编译工具。检查所选源码与命令，再执行 **Build → Preview Changes → Deploy Files**。在 **Compare Projects** 核对当前发布版本。
3. **再发布客户端**。给 Autoaim_2026 配置 `build: { system: python, location: target, directory: wheels }` 和 `runtime.ros2: { provider: comm_node, domainId: 42 }`，提供方也使用 Domain ID 42。两个工程分别声明 PyYAML、NumPy 等运行依赖。部署 wheel 不会自动安装它，回放从已发布的 Python 源码入口运行。
4. **验证运行**。先启动接收端，再启动回放端。构建使用 SSH 账号权限和临时目录，产物传回扩展宿主机核验 SHA-256，发布需另行确认。重新连接后，再次发布前需重新构建。验收用 Unix 套接字传递帧序号和摘要，ROS 2 只验证本地消息往返。

### 构建并共享 ROS 2 接口

[ROS 2 示例](../examples/ros2/jetanvil.workspace.yaml)包含一个生成消息的多包工作区 `sensors` 和一个使用该消息的 Python 工程 `dashboard`。两者使用独立的发布目录。仅查看包顺序时无需安装 ROS 2，可从仓库根目录运行 `npm run --silent inspect -- --workspace examples/ros2/jetanvil.workspace.yaml`。

1. 在受信任的 VS Code 窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择示例的 `lab` Profile 和 [sensors](../examples/ros2/workspace/jetanvil.yaml)。点击 **Release Review**，展开 **ROS 2 workspace → Package build order**，确认 `telemetry_interfaces` 先于 `telemetry_reader`，检查每个包的外部依赖。
2. 两端准备好 ROS 2 Humble 和依赖。核对构建脚本，点击 **Projects → Build**。colcon 在 Linux 扩展宿主机合并安装各包。在 **Release Review** 中查看 **Build artifacts**，通过 **Device → Connect via SSH** 连接设备后，用 **Projects → Preview Changes → Deploy Files** 发布源码和 `ros/`。**Run Project** 会运行示例入口 `telemetry_reader/check_reading`，解码一次消息后退出。
3. 切到 [dashboard](../examples/ros2/client/jetanvil.yaml)，构建 wheel 并发布到同一主机。刷新 **Compare Projects**，在 **Release Review** 的 **ROS 2 client** 核对 `sensors` 的版本，点击 **Run Project** 查看接口路径和读数。打开 **Projects → Open Project Shell**，运行 `ros2 pkg prefix telemetry_interfaces`，路径应包含相同的版本 ID。示例无需启动常驻节点。

客户端用 `runtime.ros2.provider: sensors` 显式选择提供方。两个工程的 `runtime.ros2.domainId` 都设为 `42`。切换提供方版本后，已有进程仍使用原来的路径。Ubuntu amd64 的构建产物只用于匹配的目标机。可以直接在 Orin Nano 上构建。详见[ROS 2 工作区与运行环境](vscode/ros2.md)。

### 检查 JetPack 兼容性

在受信任的 VS Code 窗口运行 **JetAnvil: Open JetAnvil Workspace**，选择 [JetPack 双工程示例](../examples/jetpack/jetanvil.workspace.yaml)。点侧栏的 **Device → JetPack Compatibility**，未连接设备时也可以打开。

1. 保持离线，选 `development`。**Release matrix** 显示两个工程共同匹配 JetPack 6.2.1 GA 和 L4T 36.4.4。点击 **Try Orin sample**，比较默认版本与模拟设备上的 CUDA 12.6、TensorRT 10.3。点击 **Check workspace host** 可对照当前工作站，amd64 与该目标不兼容。
2. 用 **JetAnvil: Switch Profile…** 切到 `portable` 查看六组候选。`legacy` 选择 6.0 GA，`modern` 选择 7.2 系列。`conflict` 中两个工程对 CUDA 的要求互斥，离线也能看到 **Incompatible**。
3. 连接实际目标后点 **Check SSH device**。声明 Jetson 目标的工程会在发布和启动前复查 SSH 主机。版本不兼容或缺少必要证据时，先处理面板中标出的工程和依赖。模拟结果不能授权部署。

[版本目录](registry/compatibility.md)覆盖 17 个 JetPack 版本号，区分 6.0 DP 与 GA，也保留 5.1.5 的两种 L4T。默认组件版本来自 NVIDIA 发布资料。6.2.1 继续使用 DEB 快照。7.2.2 使用[独立文件清单](../data/profiles/orin-nano-7.2.2.json)，只复用版本和 SHA-256 均匹配的已装文件。详见[配置、命令行检查与验收](vscode/jetpack.md)。

### 管理设备上的 APT 依赖

在 **JetAnvil: Open JetAnvil Workspace** 中选择 [APT 双工程示例](../examples/apt/jetanvil.workspace.yaml)。示例默认只读，可先在工作站体验冲突检测。

1. 选择 `workstation`，点侧栏的 **Device → System Packages**。`reader` 要求 `python3 >=3.10`，`reporter` 要求 `python3 >=3.8,<<4`。同一个包只列一次，下面保留各自的版本要求。
2. 切换到 `conflict` Profile。`reporter` 改为要求 `python3 <<3.10`，两个工程无法共用同一个版本。界面会显示 **Blocked**，无需连接设备。
3. 在 Ubuntu amd64 上切回 `workstation`，在 Orin Nano 8GB 上选择 `orin`。连接 SSH，点击 **Check packages**，核对已安装版本、候选版本和 APT 模拟给出的新增清单。

自己的工程可在 `dependencies.deploy`、`run` 或 `verify` 中声明 `kind: apt`。使用 `build.location: target` 时，`dependencies.build` 里的 APT 包也会纳入设备冲突检查和构建前的安装计划。缺失包的所有请求方都要允许 `isolation.system.allowChanges: true`，才可选择 **Install missing**。部署或启动时也能按相应阶段检查并提示安装。**每次系统安装都需单独确认，包安装脚本可能以 root 运行。** 扩展仅接受新增包的计划，保留已安装版本。系统包不会随工程回滚。详见[版本约束、设备权限和隔离测试](vscode/apt.md)。

### 隔离两个工程的 Python 依赖

在受信任的 VS Code 窗口中打开 [dashboard 和 metrics 工作区](../examples/workspace/jetanvil.workspace.yaml)，选择 `development`。SSH 主机需要 `/usr/bin/python3`、`venv` 和系统 pip。

1. 连接 SSH，打开 **Projects → Compare Projects** 并选中 `dashboard`。打开 **Environment → Dependency checks**。它要求 `packaging>=23,<24`，而 `metrics` 要求 `packaging>=24`。**Isolated** 表示可以分开安装。同一环境内的互斥版本会显示 **Conflict** 并阻止安装。
2. 默认从 SSH 账号的 `~/.jetanvil/wheels/` 读取可信的兼容 wheel，包括传递依赖。也可以选 **PyPI** 允许目标机联网。选择 **Install dependencies**，核对主机、成员、来源和版本后确认。对另一个成员重复操作。VS Code 在本工作区按 SSH 目标、配置文件路径、跳板、工程 ID 和环境分别记住来源。新组合默认离线，重连会重新检查环境。仅打开锁文件不会启用 PyPI。
3. 两边都显示 **Ready** 后，展开 **Environment details** 对照解释器路径与实际版本。发布文件后，依次在 **Projects** 中选择并核验两个工程，分别在 **Projects → Open Project Shell** 中运行 `python -c "print(__import__('packaging').__version__)"`。

有 Python 入口的工程在启动或重启时会先检查依赖。缺少时会单独请你确认安装，再确认启动。Python 依赖保存在工程虚拟环境内。APT 依赖单独检查和确认。参见[环境配置、离线准备与故障排查](vscode/environments.md)。

### 锁定、更新和回滚 Python 环境

在 **Compare Projects** 选择工程，打开 **Environment**。第一次可以直接从 **Preview lock** 开始。已有的未锁定环境仍可使用。

1. **Preview lock → Apply lock** 在 SSH 主机上解析依赖，先核对 **Proposed lock** 中的 Python 版本、平台和 wheel 摘要。确认后插件会准备独立环境，通过检查后再把锁写入工程的 `jetanvil.lock`。建议随工程提交这个文件。
2. **Check for updates → Apply update** 重新解析当前允许的版本。页面会列出新增、移除、升级、降级以及版本相同但摘要改变的包。安装失败时仍使用原锁。
3. **Previous locks → Preview rollback → Roll back** 校验并复用原目录。只要旧环境完整，移走旧 wheel 后仍可回滚。当前工作区为每个工程环境保留最近五份历史选择，只显示符合当前声明的记录。

切换锁后，先在 **Projects** 选中对应工程，再执行 **Projects → Preview Changes**，如有差异则确认 **Deploy Files**，再启动应用或重新打开 Bash。已有进程继续使用原解释器。详见[依赖锁与回滚指南](vscode/python-lock.md)。

## 后台服务

### 后台服务与开机自启动

想关掉 VS Code 后继续运行程序，可以先试试[心跳示例](../examples/services/jetanvil.yaml)。它只使用 Python 标准库，每 30 秒记录一次 UTC 时间和 PID。

1. 在已打开本仓库的受信任窗口执行 **JetAnvil: Select Project Configuration**，选择 `examples/services/jetanvil.yaml`。连接能运行 `systemctl --user` 的 SSH 主机。选择 **Projects → Preview Changes → Deploy Files**，确认发布 `heartbeat.py`。
2. 在 **Compare Projects → Service** 选择 **On failure → Install service**，核对主机、工程和发布版本后确认。单独点 **Start service**，记下 PID。**View service logs** 可查看最近 100 行。服务与同一工程环境的交互式应用共用一个运行位置。
3. **Enable autostart** 让该服务随用户管理器启动。若显示 **Start at login**，最后一次登出后服务可能停止。需要无人登录就启动时，另行确认 **Enable lingering**，确认界面为 **Start at boot · Enabled**。这项账号设置会影响该用户的全部服务，可能需要管理员授权。
4. 断开再连接同一个 SSH 账号，选中相同工程和环境，查看 PID、重启次数和日志。部署或回滚后，**Restart service** 仍启动固定版本。切换到当前部署请用 **Stop service → Update service → Start service**。

试用完毕，选择 **Stop service**，按需 **Disable autostart**，再 **Remove service**。卸载会保留日志、发布版本和账号的 lingering 设置。详见[后台服务指南](vscode/services.md)。

### 编排服务与检查健康状态

在同一台主机上，先让 `clock` 监听本机端口，再启动从它读取时间的 `reader`。这两个[示例程序](../examples/orchestration)只依赖 Python 标准库。

1. 在已打开本仓库的受信任窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择 [examples/orchestration/jetanvil.workspace.yaml](../examples/orchestration/jetanvil.workspace.yaml)，连接有 systemd 用户会话的 SSH 账号。确认目标机的 `127.0.0.1:18765` 可专供示例使用。
2. 依次打开 `clock`、`reader`，对每个工程执行 **Projects → Preview Changes → Deploy Files**。在 **Compare Projects → Service** 选择 **On failure → Install service**。两者都安装后即可启动整组。
3. 在 **Workspace orchestration** 检查依赖顺序并确认 **Start group**。当两个服务都为 **Healthy**，选中 `reader` 并点 **View service logs** 查看时间样本。**Stop group** 会先停 `reader`，再停 `clock`。卸载也按此顺序。
4. 在自己的工作区通过 `profiles.<profile>.services` 声明健康检查及 `dependsOn`。未声明的工程仍可独立管理。设备端按配置检查进程、本机 TCP 端口、HTTP 接口或主进程心跳。达到连续失败阈值后按安装时的策略恢复。TCP 检查只确认指定端口可连接，不能验证应用协议或端口归属。

健康检查随已安装的服务运行。断开 SSH 后继续运行的条件见[后台服务](#后台服务与开机自启动)。修改检查或依赖后，停止服务并确认 **Update service** 才会更新设备上的策略。详见[服务编排与故障处理](vscode/orchestration.md)。

### 诊断应用故障与查看告警

[双工程样例](../examples/diagnostics/jetanvil.workspace.yaml)模拟同一台 Orin Nano 8GB 上协作的两个服务。`clock` 提供本机 HTTP 接口，`reader` 读取并解析时间。两者只用 Python 标准库，可先在 Ubuntu 上体验。

1. 打开样例工作区并连接 SSH。按[服务编排步骤](#编排服务与检查健康状态)依次部署和安装 `clock`、`reader`，都选 **On failure**。在 **Projects → Workspace Orchestration** 中确认 **Start group**，等待两个成员都变成 **Healthy**。
2. `clock` 使用 `health: { type: http, port: 18766 }`。设备请求 `127.0.0.1:18766/health`，要求 HTTP 200 且 JSON 顶层 `status` 为字符串 `"ok"`。在远程账号的主目录新建空目录 `.jetanvil-demo-busy-health`，样例仍返回 200，但状态变成 `"busy"`。
3. 在 **Service alerts** 选择 `clock`，查看原因和处理建议。**Acknowledge alert** 仅在本次连接中标记这条告警已读。尽快移除刚才创建的空目录，展开 **Health timeline** 核对恢复记录。从首次失败到自动重启约有 14 秒。
4. `reader` 使用 `health: { type: heartbeat, maxAgeSeconds: 5 }`。[应用主进程](../examples/diagnostics/reader/reader.py)每次成功解析时间才向 `JETANVIL_HEARTBEAT_FD` 写入两个字节 `ok`。这样可以发现进程仍在运行、业务却停止推进的情况。测试结束后执行 **Stop group**。

连接期间，扩展默认约每 5 秒查询已发现的受监督服务。离开对照页也能收到故障和恢复通知。将用户设置 `jetanvil.health.notifications` 关闭后，仅在对照页可见时自动轮询，告警留在面板中。断开 SSH 后没有即时通知。设备上的服务继续运行时，仍会检查并按策略恢复。重连可查看本次安装最近 16 条状态或原因变化，记录不包含 HTTP 正文。旧服务需停止并执行 **Update service**，才能采用新版启动器。详见[应用健康检查与故障演练](vscode/diagnostics.md)。

### 联合回滚工作区

沿用上面的 `clock` 和 `reader`。如果新版本分别都能启动，但两个工程之间的协议不再兼容，可以一起切回上一次确认能协作的版本。

1. 在 **Projects → Workspace Orchestration** 选择 **Check health**。先确认两个服务都为 **Healthy**、各自运行的版本与部署版本一致，再用业务请求验证协作结果。点击 **Save checkpoint** 并确认。
2. 保留设备上的旧版本和对应 Python 环境。停止整组，分别发布新版本并执行 **Update service**，再点 **Start group**。验收新版本前请保留原检查点。
3. 需要恢复时，点 **Preview rollback**，逐项对照 **Deployed**、**Service**、**Checkpoint** 和 **Python lock**。确认允许短暂停机后点 **Roll back workspace**。设备先停下游，再切换整组版本，最后按依赖顺序启动并检查全部成员，包括此前已停止的服务。

每个 VS Code 工作区按 SSH 目标、Profile 和服务组保留一个检查点。回滚失败时 Runner 尝试恢复操作前的版本和运行集合。断线后先重连并核对结果。操作不改本地源码或 `jetanvil.lock`，也不恢复数据库、共享目录或 APT 包。详见[回滚条件与故障处理](vscode/workspace-rollback.md)。需要通过跳板机登录时，参阅[单跳 SSH 配置](vscode/ssh.md#通过跳板机连接)。

## AI 推理示例

这一组使用 Project v1 的推理流程。后三节是手动连接、同步、构建和部署的步骤。

### 在 Orin Nano Super 上运行 YOLOv8n

0.2.35 在 Ubuntu 工作站上通过 VS Code 扩展连接了一台 8 GB Orin Nano Super。设备运行 Ubuntu 24.04.5 和 L4T 39.2.2，JetPack 7.2.2 由 BSP 推断。扩展核对了 CUDA 运行库、TensorRT 运行库、ONNX 解析器、Python 绑定和 `trtexec`，无需安装系统包。

1. 打开[真机示例](../examples/orin-super/jetanvil.yaml)。按[验收指南](vscode/orin-super-acceptance.md)准备 `models/yolov8.onnx` 和 `bin/yolov8-onnx`。模型与 Engine 均不随仓库或 VSIX 分发。TensorRT 11 要求图中显式声明 FP16，应用仍用 FP32 输入输出。原 [JetPack 6.2.1 示例](../examples/yolov8-tensorrt/jetanvil.yaml)保留 TensorRT 10 的 `--fp16`。
2. 连接 SSH，选择 **SSH host → Inspect**。查看 **Jetson diagnostics**。在 `orin-nano-dev` 中准备工作区，预览并同步文件，然后选 **Build FP16 engine**。核对主机和摘要后确认。
3. 依次执行 **Check compatibility → Deploy application → Use sample → Run inference → Verify result**。兼容性检查和推理都会在设备上执行上传的程序。**Use sample** 在此处只选择咖啡照片。切换到 `orin-nano-release`，准备工作区并选择 **Reuse engine**，重复检查、部署和推理。

真机两次独立运行得到相同的杯子（92.3%）和餐桌（73.6%）检测框，复用的 Engine 摘要一致。这是一张图片的功能验证，不能据此判断模型精度或持续帧率。

对于 Project v2，**Device → SSH User Session** 显示当前账号的 systemd 状态。缺少用户会话的专用 root Jetson 满足空闲条件后可手动开启[临时会话](vscode/services.md#jetson-上的用户会话)。**25 分钟到期后服务会停止**，断开 SSH 不会重置计时。长期服务仍需正常登录会话及相应的持久化设置。

### 在工作站体验实时流

准备好上述 VSIX 和同名 SHA-256 文件，确保已安装系统 Python 3.10+、`python3-paramiko`、OpenSSH 客户端和 `ffmpeg`。在仓库根目录运行 `npm run vscode:live`，或选择 **Tasks: Run Task → JetAnvil: Local live stream**。独立的 VS Code 窗口会通过临时回环 SSH 连接准备内置示例，无需开发板或摄像头。

1. 点击 **Start stream**。FFmpeg 会生成动态彩条和色块，用来检查画面是否持续更新。检测框和推理耗时为模拟值，端到端 FPS、跳帧、重连次数和主机指标来自本次运行。
2. 看到画面后点击 **Stop & save → Verify result** 验证本次运行。**Cancel & discard** 可直接取消。关闭演示窗口会清理临时工作区。
3. 使用 `npm run vscode:live -- --release` 体验发布环境的 Engine 复用，或用 `npm run vscode:live -- --check` 自动验证两个环境。接入实际设备请看[实时流指南](vscode/live.md)。

### 用咖啡短片体验视频监控

运行 `npm run vscode:video`，或选择 **Tasks: Run Task → JetAnvil: Local video demo**。看到咖啡短片预览后，点击 **Run video → Verify result**。下图中的杯子和勺子检测框是模拟结果，监控曲线显示 Ubuntu 主机的实测数据。实时流和视频演示都支持 `--release` 和 `--check`。详见[本机视频演示](vscode/video.md#本机演示)。

![咖啡短片中的杯子和勺子模拟检测框、端到端 FPS 和 Ubuntu 主机监控曲线](vscode/images/video-monitor.png)

### 远程设备与工作区

1. 打开受信任的工作区，执行 **JetAnvil: Open YOLOv8 Example**。从 **Target → Connect via SSH** 输入已核验的 OpenSSH 主机别名。连接使用公钥或 SSH agent。
2. 在 **Device** 页选择 **SSH host → Inspect** 查看真实系统，或选择 **Orin Nano 8GB sample → Inspect** 通过 SSH 重放样本。样本显示 **Simulated over SSH**。两个环境共享本次观测，分别求解依赖。
3. 在 **Environment match** 切换环境，查看 **Inspect dependencies**。核对主机和环境后，按需点击 **Prepare workspace**。此操作会向远端写入当前环境的生效配置，即使选择了模拟样本。准备工作区时只写配置和清单。
4. 在 **Artifact sync** 中核对文件，点击 **Preview changes**。确认变更后点击 **Sync artifacts**。开发环境同步 ONNX 和应用。再次预览会重新计算摘要，未变化的文件跳过传输。
5. 在 **orin-nano-dev → Remote engine** 点击 **Simulate build**。真实 Jetson 上请打开自己的项目，确认依赖齐全，再点 **Build FP16 engine**。观察日志并展开 **Engine details**，再次构建可验证 **Cache hit**。
6. 在 **Remote deployment** 依次选择 **Check compatibility → Deploy application**。选择 **Camera or RTSP** 配置目标主机上的设备，或用 **Sample stream** 生成测试图。点击 **Start stream**，查看连续画面和监控曲线，拖动 **Minimum confidence** 筛选检测框。点击 **Stop & save → Verify result**。
7. 保持连接，切换到 **orin-nano-release**，准备该环境的工作区后点击 **Reuse engine**。无需上传本地 Engine。若使用自己的预编译 Engine，可另行同步应用与 Engine，再点击 **Verify digest**。在发布环境重复第 6 步。详见[远程构建与复用指南](vscode/engine.md)和[部署与推理指南](vscode/deployment.md)。

内置示例搭配模拟设备使用标为 **Demo files** 的占位文件。自己的项目可用 **Choose file** 指定实际产物。即使选择了模拟设备，点击同步仍会将所列文件写到已连接的 SSH 主机。传输不会安装软件或执行推理。详见[文件同步与验收指南](vscode/artifacts.md)。

视频文件可用 **Sample video** 预览咖啡短片，或用 **Choose video** 选择文件，然后点击 **Run video**。文件解码需要 Linux 扩展宿主上的 `ffmpeg` 和 `ffprobe`。样例共 17 帧，模拟检测框随画面移动，推理耗时为示例值。主机监控使用实际读数，无法采集的指标显示 **Unavailable**。详见[视频推理与实时监控指南](vscode/video.md)。

图片输入需要扩展宿主的系统 Python 和 `python3-pil`。点击 **Use sample** 预览咖啡照片，或用 **Choose image** 选取 JPEG、PNG，再点击 **Run inference → Verify result** 查看五次推理的延迟统计。原生模式在用户确认后执行上传的 Linux ARM64 应用，应用将以 SSH 账号的权限加载 Engine。请只使用可信的应用和 Engine。[C++ 示例](../examples/yolov8-tensorrt/native/main.cpp)支持视频、图片和无输入时的全黑测试帧。详见[图片推理与可视化指南](vscode/images.md)。

![JetAnvil 英文界面中的咖啡照片、示例检测框和模拟计时结果](vscode/images/image-results.png)

[SSH 使用与验收指南](vscode/ssh.md)提供主机配置、文件范围、故障排查和 Ubuntu 回环测试步骤。

### 本机设备发现和匹配

1. 选择 **JetAnvil: Open YOLOv8 Example**，打开 **Device**，点击 **Discover devices**。
2. 选择 **Local host → Inspect** 读取工作区宿主。普通 x86_64 工作站会因架构不符而阻断两个 ARM64 环境。受限模式只显示模拟样本。
3. 选择 **Orin Nano 8GB sample → Inspect**。展开 **Capability evidence** 核对文件摘要。切换环境后点 **Inspect dependencies**，查看新增或复用软件包的原因。

界面为英文。设备探测需要 Linux 上的 `/usr/bin/python3` 3.10+，无需网络、Jetson SDK 或管理员权限。内置样本通过同一套 Runner 协议重放。详见 [P2.9 设备探测、能力证据和验收指南](vscode/discovery.md)。

![JetAnvil Device Inspector](vscode/images/device-inspector.png)

### 本地演练

选择 **Change input → Release packages installed**，从任务下拉框选择 **Run + Verify**，检查计划后点击 **Run rehearsal**。打开 **Execution** 查看进度和实时日志。演练使用模拟产物，无需 Python 或 Jetson 真机。探测或导入清单本身不会触发安装、编译或推理。详见 [P2.8 演练和执行边界](vscode/execution.md)。
