# 多工程对照与发布审查

在 Project v2 中，**JetAnvil Workspace** 的两个视图共用 **Projects**、**Sessions**、**Device** 和状态栏的实时状态。单独打开一个工程时也可使用。先核对工作区、Profile 和实际连接的 SSH 主机。**Logical target** 显示配置中的逻辑设备名称。

| 命令面板 | 命令 ID | 用途 |
| --- | --- | --- |
| **JetAnvil: Compare Projects** | `jetanvil.deviceExplorer` | 对照多工程的状态、运行版本、部署版本和健康信息 |
| **JetAnvil: Refresh Project Status** | `jetanvil.refreshDeviceExplorer` | 重新检查远端发布、环境与服务 |
| **JetAnvil: Open Release Review** | `jetanvil.plan` | 审查活动目标的发布。v1 工程对应的命令是 **Open Task Plan** |

| 界面标记 | 操作对象 |
| --- | --- |
| **Target** | 构建、预览、部署、运行和调试的活动工程与环境 |
| **Inspecting** | 对照表中正在检查的工程与环境 |
| **Logs** | 默认跟随检查对象，固定后以 **Pinned to** 为准 |
| **Session** | 本次 SSH 连接拥有的具体应用、调试器或 Shell 会话 |

扩展根据工程 UUID、环境、部署目录、完整发布 ID 和会话身份核对操作对象。别名、短版本号和 PID 只供识别。

## Compare Projects

1. 在受信任的 VS Code 窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择 [clock 与 counter 工作区](../../examples/processes/jetanvil.workspace.yaml)。按[远程终端指南](processes.md)将两个程序部署到同一台 Linux SSH 主机并启动。
2. 在 **Projects** 标题栏选 **Compare Projects**。工程超过五个时，可按工程名、别名或环境筛选。点选 `clock`，或在工程菜单点 **View Details**。检查对象 **Inspecting** 改变，**Target** 保持不变。先看 **State** 和 **Health**，再对照 **Running** 和 **Deployed**，在 **Session** 核对启动版本、PID 和会话 ID。应用与 Shell 可各自运行在不同版本。
3. 在 **Logs** 选择 **Pin logs** 后切到 `counter`。**Pinned to** 仍指向 `clock`。在 **Session** 点 **Show terminal**，按 Enter 增加计数。点应用的 **Stop** 只停止 `counter` 的这次应用会话。原有 `clock` 进程、Shell 和其他服务保持原状。
4. 选中工程行后按需打开 **Releases**、**Environment**、**Files** 或 **Service**，查看该工程环境的历史、依赖、文件或后台服务。设备监控、系统包、端口和 SSH 用户会话从 **Device** 按需打开，作用范围为当前主机或账号。未连接设备时，仍可从这里打开 **JetPack Compatibility** 和已声明依赖的 **System Packages**，对照各工程的版本要求。
5. 若要把所选成员用于下一次部署或启动，选 **Set Active Target**，再核对 **Projects** 和状态栏。若只需复查远端，又想保留源码编辑器，可在 **Device** 标题栏选 **Refresh Device**。

## 编辑器入口与已部署版本

打开活动工程的 Python 入口文件时，编辑器右上角显示运行图标。它始终在同一个位置，随状态变为 **Run Project**、**Deploy and Run**、**Restart…** 或 **Deploy and Restart**。运行图标是带三角的显示器，与 Python 扩展和 Code Runner 在本地运行的 ▷ 区分。旁边的小箭头提供 **Run with Arguments…**、**Debug in VS Code** 和 **Debug with Arguments…**，发布审查在 **…** 菜单里。扩展按文件路径核对，只认当前活动工程和环境的 `runtime.entry`。切换目标后旧按钮立即失效，不会启动另一个工程。C++ 与 ROS 2 工程没有可靠的入口源码映射，请从 **Projects** 启动。

若缺少连接或构建，按钮只提示与 **Projects** 相同的下一步，由你决定是否继续。

从 0.2.48 起，保存源码、切换工程、连接设备和本地构建成功后，JetAnvil 会自动比较活动工程的文件。比较只读取，进行时工程行显示 **Checking files**，其他操作照常可用。所选文件超过 200 MB 时，等到运行或预览时再比较。可用设置 `jetanvil.checkFilesAutomatically` 关闭。启动前若上次比较已超过 10 秒，会先重新比较，因此 VS Code 之外的改动也不会漏掉。

从 0.2.45 起，下一步同时出现在四处：工程行、状态栏、**Release Review** 顶部和 Ctrl+Alt+W 再按 N。它们读取同一个状态，不会互相矛盾。不需要状态栏按钮时，可关闭设置 `jetanvil.showProjectAction`。工程行末尾的数字是等待部署的文件数。`!` 表示新版本已部署，但运行的还是旧版本。

**More Run Options → Run Deployed Release** 启动设备上已校验的当前版本，使用本地已保存的 `runtime`，不上传本地改动。它先打开 **Releases** 显示版本，再请求确认。本地构建未完成或尚未预览时同样可用。有应用、服务或其他会话占用该环境时不显示。

## Release Review

从活动工程菜单打开 **Release Review**。即使在对照页检查了别的成员，审查仍针对 **Target**。核对 SSH 主机、工程、环境和部署目录。顶部一行写明当前状态和下一步，操作进行中时显示进度和 **Cancel**。文件夹默认显示短路径 `~/JetAnvil/<名称>`，完整路径、UUID 和发布 ID 在 **Technical details** 里。**Open YAML**、**Refresh Project Status** 和 **Disconnect SSH** 位于编辑器右上角。

- **Changes** 显示构建位置与文件选择。比较完成后，核对 Git 状态、上传、复用和移出清单。**To upload** 不超过八个文件时默认展开，用 **Compare** 打开 VS Code 只读差异。左侧为当前部署，右侧为本次预览的本地内容。两侧须为同路径的 UTF-8 文本，单文件最多 256 KiB。新增、隐藏、二进制或超限文件可核对清单和 SHA-256。仅更换锁时，即使零上传也可能生成新版本。单独更新工程链接则用 **Update Project Link**。
- **Dependencies** 汇总隔离策略、接口绑定和工作区依赖。普通工程没有声明 Registry 能力时，这里用一行说明代替页面顶部的 **Needs review**。进入活动目标的环境详情，核实 Python 包来源、锁和已安装版本。涉及整台设备的系统包需另行检查和确认。
- **Releases** 对照设备当前发布与会话启动版本。进入活动目标的历史详情可查看完整 ID、稳定标记、回滚预览和差异。回滚只切换远端发布，保留本地文件、锁与已有进程。核验后如需运行新版本，请另行重启应用或重新打开 Shell。

查看详情或差异不会批准远端写入。部署、依赖安装和回滚都在 VS Code 中确认。关闭了自动比较时，切换目标、保存活动工程源码或重新连接 SSH 后，请执行 **Preview Changes**。关闭面板不会停止应用或后台服务。

## 文件与端口

从 0.2.28 起，选中已部署工程并打开 **Files**，可在 **Current release** 查看和下载发布文件，或在 **Shared files** 与应用交换数据。设备级 **Port forwarding** 可把设备的本机服务转发到扩展宿主。切换工程行会更换文件视图，正在使用的转发保持连接。参见[远程文件与端口转发](remote-files.md)。

## 管理服务与版本

从 0.2.26 起，选用配置了 `services` 的工作区 Profile 后，**Workspace orchestration** 显示启动顺序和健康状态。点成员可查看实际安装的检查策略与日志。**Start group** 等待上游通过检查，**Stop group** 逆序停止。从 0.2.34 起，**Check health** 重新读取所有服务状态，**Save checkpoint** 保存一组健康版本，**Preview rollback** 对照当前部署、服务版本和检查点。参见[服务编排与健康检查](orchestration.md)与[工作区联合回滚](workspace-rollback.md)。

从 0.2.27 起，**Service alerts** 汇总当前设备各成员的异常，点击告警可定位到对应工程。**Acknowledge alert** 标记当前告警已读。展开 **Health timeline** 可查看最近 16 条状态或原因变化。参见[应用健康检查与故障诊断](diagnostics.md)。

从 0.2.25 起，选中工程行可在 **Service** 查看固定的发布版本、PID、重启次数与持久日志。已安装的服务可直接跨行启停。要安装或更新，请先将该工程设为活动工程。详见[后台服务与持久运行](services.md)。

从 0.2.24 起，**Deployment history** 展示所选工程、环境和目录中保留的版本。**Preview rollback** 校验旧版本，**Roll back deployment** 切换远端发布，**Restart deployed** 可单独重启正在运行的应用。详见[部署版本与联合回滚](releases.md)。

从 0.2.23 起，**Python environment** 下的 `jetanvil.lock` 支持[锁定、更新和回滚](python-lock.md)。当运行中应用或 Shell 使用的锁与新选择不同时，面板会提示重启或重新打开终端。切换锁不会终止已有进程。

从 0.2.22 起，选择工程行后可在 **Environment** 查看依赖冲突、安装独立环境并核对包版本。打开或刷新时只做检查。**Install dependencies** 只影响所选成员，切换行不会更换正在运行的解释器。详见[环境管理指南](environments.md)。

## 查看主机实时读数

从 0.2.21 起，连接后即可从 **Device → Monitoring / Hardware** 查看 **Device monitoring**。所有工程共用一组主机读数。选择另一行或固定项目日志不会重置图表。采样不依赖推理和部署状态，按 **Pause** 只暂停监控。详见[设备监控指南](monitoring.md)。

## 如何判断当前状态

| 界面 | 含义和处理 |
| --- | --- |
| **Deployed** | 远端工程目录的 `current` 所指版本。展开会话详情可查看启动时的发布 ID。两者可能不同 |
| **Verified** | 当前发布与远端清单相符。**Manifest** 给出清单中的文件数和字节数。**Last checked** 使用 VS Code 客户端的本地时间 |
| **Changed** | 文件内容、执行权限或目录树与清单不符。检查在发布目录中生成的文件，将运行时日志和缓存移到目录之外，再预览变更 |
| **Not deployed** / **Check failed** | 前者表示没有活动发布。后者表示未能核实，查看该行错误并检查目录归属、权限或锁状态。其他成员仍可单独显示检查结果 |
| **Idle** / **In use elsewhere** | 检查时无应用锁，或有另一个会话持有应用锁。请在原连接中管理其他会话。状态只反映该 SSH 账号、Linux PID 命名空间内的 JetAnvil 应用锁 |
| **Session only** | 当前 Profile 或环境未选中该成员。可以管理本连接已有的会话。需切回原来的选择才能发布或启动 |

**连接后打开对照页或手动刷新会读取远端发布目录。** Runner 的可选 `project.inspect` 操作只接收工程 UUID、环境和部署目录。它核对清单、SHA-256、文件树和应用锁，使用已有的部署目录规则，包含本次会话的目录覆盖。检查不会上传文件、创建目录或授予启动权限。大文件校验可能耗时。取消时会等当前工程的响应返回，保留上次结果和终端连接。检查发现已批准的版本发生变化时，需要重新预览。

## 日志和终端

- **Logs** 默认显示本连接的发布与会话事件。每个工程和环境最多保留 50 条事件，按最近更新最多保留 128 组。**Pin logs** 固定来源，**Unpin logs** 恢复跟随当前选择。
- **Follow output** 只适用于正在普通模式运行的应用。核对主机、工程和 PID 后确认。一次只能订阅一个应用，只显示确认后的新输出，最多保留 100 行，每行最多 512 个 UTF-16 代码单元。应用输出可能含终端回显和敏感信息。隐藏面板、离开 **Logs**、切换日志来源、停止跟随或结束应用会清除该输出缓存。原生终端的滚动历史独立保留。
- **Show terminal** 打开应用或 pdb 的已有终端。原生调试会话使用 **Show Run and Debug**，在 **Call Stack** 下选择工程。**Show shell** 和 **Close shell** 管理独立 Bash。Shell 内容和调试器交互不会进入工程日志。扩展公开的状态快照和 **Output → JetAnvil** 不包含跟随的应用正文。
- **Disconnect SSH** 结束这条连接管理的交互会话并清空事件和输出。重连后重新读取已部署版本和用户服务状态。systemd 负责服务的生命周期。扩展不会自动恢复运行或接管其他 SSH 连接的进程。

## Ubuntu 回环验收

准备 [VSIX 和回环依赖](../development.md#验收安装版扩展)，在仓库根目录运行 `npm run vscode:processes`。也可在命令后附加 `-- /path/to/project-a /path/to/project-b`。测试在隔离配置中安装 VSIX，使用本机临时 SSH 服务和工程副本。每个副本增加一个[诊断入口](../../apps/vscode/test/host/probe.py)，仅对原工程的 Python 文件做编译检查。

验收覆盖两份发布的逐文件校验、独立终端、跨工程日志固定、过期指令拒绝、断点和单步、单文件更新后版本差异、锁变更零上传、联合回滚与显式重启、远端目录变更、断开与重连。实际工程入口、硬件外设和 Jetson 运行时需要在目标环境另行验证。
