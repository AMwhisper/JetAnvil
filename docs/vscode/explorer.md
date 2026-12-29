# P2.20 · Device Explorer 与多工程管理

在一个 VS Code 窗口里，可以同时检查同一台 SSH 主机上的多个工程。**Device Explorer** 按工程 UUID 和环境区分发布与会话。它列出当前工作区选定的成员，并保留本连接在其他环境或 Profile 中创建的会话。单独打开 Project v2 时也可以使用。工程别名和 PID 用于显示。

## 用两个工程体验

1. 在受信任的 VS Code 桌面窗口打开本仓库，执行 **JetAnvil: Open JetAnvil Workspace**，选择 [clock 与 counter 工作区](../../examples/processes/jetanvil.workspace.yaml)。按[远程终端指南](processes.md)将两个程序部署到同一台 Linux SSH 主机并启动。
2. 从 **Projects** 标题栏的 **Open Device Explorer** 或命令 **JetAnvil: Open Device Explorer** 打开设备页。顶部显示实际连接的主机、探测到的架构、运行中的应用数和 Shell 数。**Logical target** 来自 Workspace 配置。在 Ubuntu 上用回环 SSH 测试时，主机架构可能显示 `amd64`，配置目标仍可指向 Orin。
3. 选择 `clock`，展开 **Project and release IDs** 核对完整标识符。点 **Pin logs** 后切到 `counter`。**Pinned to** 仍指向 `clock`。点击 **Show terminal** 会切到 `counter` 的应用终端。按 Enter 增加计数，点击 **Stop** 只会停止 `counter` 的应用。检查 `clock` 的 PID 和运行时长。
4. 点击 **Open project** 将所选成员设为部署和启动目标。先用 **Preview changes** 检查本地文件和当前发布，再选择 **Start**、**Debug with pdb** 或 [Debug in VS Code](debug.md)。**Back to project** 返回带 **Target** 标记的工程。只在设备页选择另一行会保留活动目标。
5. 在 **Device** 标题栏选 **Refresh Device** 可保留当前源码编辑器并重新核验远端。如需查看完整结果，可执行 **JetAnvil: Refresh Device Explorer**。发布新版本后，如果应用或 Shell 仍在旧版本目录中运行，对应会话下方会出现提示。需要新版本时，在工程页核对版本后手动 **Restart**，或关闭并重新打开 Shell。

## 文件与端口

从 0.2.28 起，选中已部署工程并展开 **Remote files**，可在 **Current release** 查看和下载发布文件，或在 **Shared files** 与应用交换数据。设备级 **Port forwarding** 可把设备的本机服务转发到扩展宿主。切换工程行会更换文件视图，正在使用的转发保持连接。参见[远程文件与端口转发](remote-files.md)。

## 管理服务与版本

从 0.2.26 起，选用配置了 `services` 的工作区 Profile 后，**Workspace orchestration** 显示启动顺序和健康状态。点成员可查看实际安装的检查策略与日志。**Start group** 等待上游通过检查，**Stop group** 逆序停止。从 0.2.34 起，**Check health** 重新读取所有服务状态，**Save checkpoint** 保存一组健康版本，**Preview rollback** 对照当前部署、服务版本和检查点。参见[服务编排与健康检查](orchestration.md)与[工作区联合回滚](workspace-rollback.md)。

从 0.2.27 起，**Service alerts** 汇总当前设备各成员的异常，点击告警可定位到对应工程。**Acknowledge alert** 标记当前告警已读。展开 **Health timeline** 可查看最近 16 条状态或原因变化。参见[应用健康检查与故障诊断](diagnostics.md)。

从 0.2.25 起，选中工程行可在 **Background service** 查看固定的发布版本、PID、重启次数与持久日志。已安装的服务可直接跨行启停。要安装或更新，请先将该工程设为活动工程。详见[后台服务与持久运行](services.md)。

从 0.2.24 起，**Deployment history** 展示所选工程、环境和目录中保留的版本。**Preview rollback** 校验旧版本，**Roll back deployment** 切换远端发布，**Restart deployed** 可单独重启正在运行的应用。详见[部署版本与联合回滚](releases.md)。

从 0.2.23 起，**Python environment** 下的 `jetanvil.lock` 支持[锁定、更新和回滚](python-lock.md)。当运行中应用或 Shell 使用的锁与新选择不同时，面板会提示重启或重新打开终端。切换锁不会终止已有进程。

从 0.2.22 起，选择工程行后可在 **Python environment** 查看依赖冲突、安装独立环境并核对包版本。打开或刷新时只做检查。**Install dependencies** 只影响所选成员，切换行不会更换正在运行的解释器。详见[环境管理指南](environments.md)。

## 查看主机实时读数

从 0.2.21 起，连接后即可在工程列表上方查看 **Device monitoring**。所有工程共用一组主机读数。选择另一行或固定项目日志不会重置图表。采样不依赖推理和部署状态，按 **Pause** 只暂停监控。详见[设备监控指南](monitoring.md)。

## 如何判断当前状态

| 界面 | 含义和处理 |
| --- | --- |
| **Deployed release** | 远端工程目录的 `current` 所指版本。展开会话详情可查看启动时的发布 ID。两者可能不同 |
| **Verified** | 当前发布与远端清单相符。**Manifest** 给出清单中的文件数和字节数。**Last checked** 使用 UTC |
| **Changed** | 文件内容、执行权限或目录树与清单不符。检查在发布目录中生成的文件，将运行时日志和缓存移到目录之外，再预览变更 |
| **Not deployed** / **Check failed** | 前者表示没有活动发布。后者表示未能核实，查看该行错误并检查目录归属、权限或锁状态。其他成员仍可单独显示检查结果 |
| **Idle** / **In use elsewhere** | 检查时无应用锁，或有另一个会话持有应用锁。请在原连接中管理其他会话。状态只反映该 SSH 账号、Linux PID 命名空间内的 JetAnvil 应用锁 |
| **Session only** | 当前 Profile 或环境未选中该成员。可以管理本连接已有的会话。需切回原来的选择才能发布或启动 |

**打开已连接的设备页和手动刷新都会读取远端发布目录。** Runner 的可选 `project.inspect` 操作只接收工程 UUID、环境和部署目录。它核对清单、SHA-256、文件树和应用锁，使用已有的部署目录规则，包含本次会话的目录覆盖。检查不会上传文件、创建目录或授予启动权限。大文件校验可能耗时。取消时会等当前工程的响应返回，保留上次结果和终端连接。检查发现已批准的版本发生变化时，需要重新预览。

## 日志和终端

- **Project logs** 默认显示本连接的发布与会话事件。每个工程和环境最多保留 50 条事件，按最近更新最多保留 128 组。**Pin logs** 固定来源，**Unpin logs** 恢复跟随当前选择。
- **Follow output** 只适用于正在普通模式运行的应用。核对主机、工程和 PID 后确认。一次只能订阅一个应用，只显示确认后的新输出，最多保留 100 行，每行最多 512 个 UTF-16 代码单元。应用输出可能含终端回显和敏感信息。隐藏面板、离开设备页、切换日志来源、停止跟随或结束应用会清除该输出缓存。原生终端的滚动历史独立保留。
- **Show terminal** 打开应用或 pdb 的已有终端。原生调试会话使用 **Show Run and Debug**，在 **Call Stack** 下选择工程。**Show shell** 和 **Close shell** 管理独立 Bash。Shell 内容和调试器交互不会进入工程日志。扩展公开的状态快照和 **Output → JetAnvil** 不包含跟随的应用正文。
- **Disconnect** 结束这条连接管理的交互会话并清空事件和输出。重连后重新读取已部署版本和用户服务状态。systemd 负责服务的生命周期。扩展不会自动恢复运行或接管其他 SSH 连接的进程。

## Ubuntu 回环验收

准备 [VSIX 和回环依赖](../../README.md#验收安装版扩展)，在仓库根目录运行 `npm run vscode:processes`。也可在命令后附加 `-- /path/to/project-a /path/to/project-b`。测试在隔离配置中安装 VSIX，使用本机临时 SSH 服务和工程副本。每个副本增加一个[诊断入口](../../apps/vscode/test/host/probe.py)，仅对原工程的 Python 文件做编译检查。

验收覆盖两份发布的逐文件校验、独立终端、跨工程日志固定、过期指令拒绝、断点和单步、单文件更新后版本差异、锁变更零上传、联合回滚与显式重启、远端目录变更、断开与重连。实际工程入口、硬件外设和 Jetson 运行时需要在目标环境另行验证。
