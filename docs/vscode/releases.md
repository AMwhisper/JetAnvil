# P2.24 · 部署版本与联合回滚

> 使用[后台服务](services.md)时，回滚只改变当前部署。确认本地运行配置适配目标版本后，通过 **Stop service → Update service → Start service** 更新服务固定的版本。

一台设备上的两个应用可以分别发布、回滚和重启。在受信任的 Project v2 工程或 Workspace v1 工作区中连接 SSH，打开 **Device Explorer**，选中一个工程环境，在 **Deployment history** 查看它在当前目录中保留的版本。

## 选择要恢复的内容

| 目标 | 入口 | 切换范围 |
| --- | --- | --- |
| 恢复线上文件和当时的 Python 环境 | **Deployment history → Preview rollback → Roll back deployment** | 只切换所选远端部署目录的 `current`。保留本地源码与锁 |
| 恢复本地依赖选择 | **Python environment → Previous locks → Preview rollback → Roll back** | 校验旧环境后更新本地 `jetanvil.lock` 的一个分区。需要单独发布才会改变部署 |
| 让进程加载当前部署 | **Start deployed** 或 **Restart deployed** | 使用远端文件和该版本绑定的环境，按本地已保存的 `runtime` 启动 |
| 发布当前工作副本 | **Preview changes → Deploy Files** | 发布选中的本地文件与当前环境选择，保留旧版本和运行中的进程 |

**Current** 标识 `current` 指向的版本。**Running** 标识本连接启动应用时使用的版本。两者不同很常见。另一个工程、已有 Bash 终端和应用进程都不会被回滚操作停止。应用自行打开带 `current/` 的路径时会读到切换后的文件。请将运行日志、数据库和可变数据放在发布目录之外。

## 在同一主机上试一次

1. 在可写副本中打开 [dashboard 和 metrics 工作区](../../examples/workspace/jetanvil.workspace.yaml)，选择 `development`。按[离线环境指南](environments.md)准备两个工程的 wheel。为 `dashboard` 先准备 `packaging` 23.1，稍后再加入 23.2。为 `metrics` 使用符合其要求的 24.x。
2. 分别执行 **Preview lock → Apply lock**，确认目标机环境 **Ready**，通过 [Preview changes → Deploy Files](projects.md) 发布两个工程。记下两个工程各自的版本 ID。
3. 仅修改 `dashboard` 副本中一个已选中的文件，加入 23.2 的 wheel，执行 **Check for updates → Apply update**。预览并发布。只更换锁时也会出现新的发布计划，上传量为零。设备仍需容纳完整的新文件副本。
4. 在 `dashboard` 的历史中展开旧版本，核对 UTC 时间、文件数量、总字节数、发布 ID、Python 版本和锁摘要。选择 **Preview rollback** 查看已验证文件和精确包版本。要放弃本次操作可选 **Discard preview**。
5. 选择 **Roll back deployment**，核对 SSH 主机、目录、当前和目标版本，再在 VS Code 原生确认框中确认。旧版应显示 **Current**，新版仍在历史中。刷新或断开后重连，确认 `metrics` 的版本没变。此时 `dashboard` 的本地锁仍为 23.2，部署绑定为 23.1。
6. 示例工作区没有应用入口。对于有入口的工程，先用 **Open project** 选为当前编辑工程，按需使用 **Restart deployed** 或 **Start deployed**。也可在 [clock 与 counter 示例](../../examples/processes/jetanvil.workspace.yaml)中修改一个应用的输出后再次发布，体验源码回滚和独立重启。

**启动使用本地已保存的 `runtime.type`、入口、参数、工作目录和环境变量。** 请先确认它们与旧文件兼容。扩展仅接受已发布的 Python 或可执行二进制入口。先结束调试会话，再启动已部署版本。普通 **Start**、**Restart**、**Debug** 和 Bash 仍要求预览本地文件与环境，若要保留已回滚的线上版本，避免把较新的本地副本再次发布。

## 版本记录与校验

每条记录的作用域由 SSH 主机、工程 UUID、环境名和部署目录确定。更换目录后，旧目录的版本留在原处。每次发布将带有时间和随机标识的规范化清单做 SHA-256，得到 64 位十六进制 ID。设备保留 `releases/<id>/files/` 和对应清单。回滚直接复用已有版本，按最初发布时间排序。列表最多显示 50 个有效版本，包含有效的当前版本。超过上限或无法读取的条目计入跳过数量。没有自动删除历史或虚拟环境的操作。

| 历史类型 | 可恢复内容 |
| --- | --- |
| **Python** 加锁摘要 | 文件和该工程环境下的已验证虚拟环境。设备必须仍保有对应目录 |
| **Source only** | 未声明 Python 包，恢复发布文件 |
| **Unlocked Python** | 只读。先应用匹配的锁，再发布一个可恢复的新版本 |
| **Legacy release** | 只读。旧清单缺少环境绑定，重新发布后才产生可恢复的版本 |

- `project.history` 读取清单摘要。列表本身不授予切换或启动权限。损坏的当前清单可能无法列出，仍可核验其他保留版本。
- `project.verify` 校验目标归属、清单摘要、完整文件树、权限、文件 SHA-256 和环境。环境选择包含隔离模式、解释器、平台、约束、直接及传递依赖的 wheel 摘要。锁的解析来源与实际安装来源可以不同，允许用完全匹配的离线 wheel 安装 PyPI 锁。重连后默认选择 **Offline wheels**。普通发布需核对所选来源和实际环境。
- `project.rollback` 在项目锁内再次核验，确保 `current` 仍与预览时一致，然后原子替换一个符号链接。恢复过程不下载或安装包。进入冻结模式后，部署必须满足冻结检查，Python 锁摘要也必须匹配。
- 启动时再次验证当前版本和环境。显式重启先验证再停旧应用，启动失败时不会自动恢复旧进程。请查看终端和 **Project logs**。需要恢复新版时，选择保留的新版重复回滚操作。

## 故障处理与验证边界

若旧文件、清单或环境被修改，先保留现场，检查 **Refresh history** 和 **Output → JetAnvil**。可从可信副本重新部署，或在恢复匹配的锁与 wheel 后准备环境。SSH 中断或回滚被取消后，先刷新核实当前指针再决定下一步。版本恢复不覆盖数据库迁移、APT、ROS 2、设备驱动、外部服务或 `system-site` 可见的系统包。

[安装版扩展验收](../../README.md#验收安装版扩展)中的 `npm run vscode:processes` 支持追加 `-- /path/to/project-a /path/to/project-b`。测试使用临时工程副本、离线测试 wheel、回环 SSH 和独立 VS Code 配置。两个诊断进程并行运行，分别验证锁变化零上传、预览后文件或环境改变时拒绝切换、联合回滚、显式重启后的源码摘要和解释器路径、另一工程 PID 与锁保持不变，以及断开重连后历史仍可读取。原工程的业务入口、外设与 Jetson 系统依赖需要在目标机上另行验证。
