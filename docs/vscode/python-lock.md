# P2.23 · Python 依赖锁定、更新与回滚

在一台主机上运行多个 Project v2 工程时，可以先为其中一个工程准备新环境，保留两个工程的旧进程，再选择何时切换。在 **Compare Projects** 选择工程，打开 **Environment** 查看锁状态。锁文件跟随工程，虚拟环境保存在 SSH 主机，回滚记录保存在当前 VS Code 工作区。

想同时恢复远端文件和对应的环境，使用 [Deployment history](releases.md)。该操作不会改写本地锁。

## 先试一次版本切换

打开 [dashboard 和 metrics 工作区](../../examples/workspace/jetanvil.workspace.yaml)，选择 `development`。准备方式见[离线环境指南](environments.md)。用 `dashboard` 演示时，先在目标机 `~/.jetanvil/wheels/` 放入可信的 `packaging` 23.1 wheel，确保没有其他更高的 23.x 版本。可以同时放置供 `metrics` 使用的 24.x wheel。示例需要在可写的工程副本中操作，确认后会修改副本里的 `jetanvil.lock`。

1. **首次锁定**。连接 SSH，选中 `dashboard`，点击 **Preview lock**。扩展按目标主机的解释器与平台临时解析 `packaging>=23,<24`。展开 **Proposed lock**，检查名称、版本、平台、来源和 SHA-256。选择 **Apply lock** 并确认。看到 **Locked** 和 **Ready** 后，展开 **Current lock** 核对 23.1。
2. **查看运行版本**。按[文件发布指南](projects.md)发布文件，再打开 **Projects → Open Project Shell**。用 `python -c "print(__import__('packaging').__version__)"` 查看该终端加载的版本。这个示例没有应用入口，可以用 Bash 验证。
3. **更新**。向同一目录添加可信的 23.2 wheel。选择 **Check for updates**，预期差异为 `23.1 → 23.2`。确认 **Apply update** 后，在原终端检查，仍应得到 23.1。执行 **Preview changes → Deploy Files** 发布新的锁绑定。关闭并重新打开 Bash 后应得到 23.2。如无可用新版本，扩展会提示已是最新选择。也可用 **Discard preview** 放弃本次预览。
4. **回滚**。展开 **Previous locks**，找到 23.1，选择 **Preview rollback → Roll back**。主机会重新读取并验证先前的环境。回到 **Release Review**，预览并发布这次变更，再重新打开 Bash，应再次得到 23.1。保留完整旧环境时，回滚不需要原 wheel 或网络。
5. **核对另一个工程**。切到 `metrics`，它仍使用自己的要求和目录。对于有 Python 入口的应用，按需选择 **Restart…** 让该进程切换版本。若刚切换工程或重连过 SSH，请先执行 **Preview changes** 核对当前发布。

## 哪些内容会改变

| 操作 | SSH 主机 | 工程文件与会话 |
| --- | --- | --- |
| **Preview lock** / **Check for updates** | 在 SSH 账号主目录的临时目录中解析、下载并计算摘要，完成后清理 | 只显示差异，保留当前锁 |
| **Apply lock** / **Apply update** | 先校验所有 wheel，在独立目录安装或复用，并核对实际清单和完整性 | 通过后原子写入本工程的锁。已有应用、调试器和 Bash 继续使用原环境 |
| **Preview rollback** | 不访问软件源 | 对比当前锁与工作区历史中的候选锁 |
| **Roll back** | 只检查保留的旧环境，缺失或损坏时拒绝切换 | 检查通过才恢复选中的 Python 分区，保留其他分区 |
| **Set Up and Run…** | 从 0.2.52 起在检查页提供。来源是 PyPI 时，确认之前只在电脑上读取索引，算出每个包的版本和 SHA-256。确认后设备逐个下载、核对并安装 | 部署成功后写入本工程的锁，随后启动程序，步骤见[操作手册](../guide.md#一次确认装好依赖并启动) |
| **Install dependencies** | 有匹配锁时按照锁安装，无锁的普通工程沿用 P2.22 的安装流程 | 不生成或更换锁 |

**Previous locks 只切换本地 Python 依赖选择。** 工程源码、部署版本、数据库、原生库、APT、ROS 2 和系统 Python 都保持原状。若新版应用写入旧版不能读取的数据，恢复 Python 包不能撤销这部分变化。虚拟环境仍以同一 SSH 账号的权限运行。

## 锁文件和历史

[Lock Schema v1](../../contracts/lock/v1.schema.json) 的 `python` 字段按环境名分区。每个分区包含规范化的直接要求、隔离模式、解析来源、目标 Python 完整版本、Linux 平台，以及直接和传递依赖的精确版本与 wheel SHA-256。分区摘要绑定工程 UUID 和环境名。全文件摘要还覆盖其他环境及原生包表。真实设备路径、PID、SSH 凭据与回滚记录均不写入锁。请将 `jetanvil.lock` 和 `jetanvil.yaml` 一起纳入版本控制。

- **Unlocked** 表示当前环境尚无 Python 分区。推荐在开发环境先创建锁。扩展不会在打开工作区或刷新视图时自行联网或改写锁。
- **Locked** 表示当前声明与锁匹配。**Ready** 表示当前 SSH 主机上的环境通过校验。二者各自独立。工作站生成的 x86_64 锁不能直接用于 Jetson 的 aarch64 Python。为不同解释器或平台使用不同环境名。
- **Stale** 表示声明或隔离策略变化。核对 `jetanvil.yaml`，按需重新解析。**Invalid** 时检查项目 UUID、文件权限、格式和摘要。不要手改摘要来消除提示。
- 设置 `lock.mode: frozen` 后，必须已有匹配的锁，面板禁止更新和回滚。未解决的系统依赖、能力或接口仍可能阻止冻结发布。只锁定 Python 包无法证明这些依赖已满足。
- 每个工程路径、UUID 和环境名组合最多保留五份先前选择。只有与当前声明和隔离策略匹配的记录会出现在 **Previous locks**。修改固定版本后，如需退回不再满足声明的旧版本，先从版本控制恢复匹配的清单与锁。新工作区没有原工作区的历史。
- **Offline wheels** 是默认来源。联网解析需明确选择 **PyPI**。解析和首次安装会分别获取 wheel，大型包需预留下载时间和两代环境并存的空间。来源也是环境目录指纹的一部分。从 0.2.41 开始，扩展[按 SSH 目标、工程和环境记住来源](environments.md#重连时的来源选择)。确认应用锁或回滚后，保存本次已验证环境的来源。读取锁文件本身不会启用网络下载，切换来源也不会解除哈希校验。

## 失败时如何处理

同版本 wheel 的摘要也可能变化。看到 **Wheel hash changed** 时，先核实来源。应用锁时，Runner 使用精确版本和 `--require-hashes` 获取制品，再次核对文件与包元数据，只从这组制品离线安装，并运行 `pip check`。摘要只能确认字节一致，选择可信的包仍然重要。

解析或安装失败、锁文件发生外部变动、候选环境校验失败时，当前锁不会被候选覆盖。若 VS Code 中有尚未保存的工程、工作区或锁文件，先保存并重新预览。锁写入使用同目录的 `jetanvil.lock.writing` 暂存文件。异常退出后如仍存在，先确认没有其他写入任务，再检查该文件。远端旧目录不会自动清理。旧环境不再可用时，可从版本控制恢复匹配的声明与锁，再从可信的原始 wheel 重建。

## Ubuntu 验收

按[安装版扩展验收步骤](../development.md#验收安装版扩展)运行 `npm run vscode:processes`。也可以在命令后附加 `-- /path/to/project-a /path/to/project-b`。验收仅操作临时副本和回环 SSH 主机，使用测试 wheel、诊断进程与独立的 VS Code 配置。第一项工程在 1.0 和 1.1 之间切换，另一项固定为 2.0。检查包括锁定传递依赖、预览后缺包、回滚目标损坏、移除旧 wheel 后离线回滚、另一工程的 PID 和锁文件不变、断开重连后读取当前与历史选择。该测试不启动业务入口，不需要联网下载或 Jetson 真机。
