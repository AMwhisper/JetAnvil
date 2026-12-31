# P2.25 · 后台服务与持久运行

从 **Projects** 标题栏打开 **Compare Projects**，选中一个工作区成员，打开 **Service**。适合无需终端输入、以前台进程方式持续运行的 Python 程序或预编译可执行文件。需要输入、断点或单步时，用[交互终端和调试器](processes.md)。

## Jetson 上的用户会话

0.2.35 起，**Device → SSH User Session** 先检查当前账号的用户管理器。在缺少登录环境变量时，Runner 仅在核实运行目录和 systemd 私有 socket 的归属与权限后尝试重连。普通账号请使用正常的 systemd 登录会话。

专用 Jetson 上的 root 账号若没有现有管理器、运行目录、登录会话或 lingering，可手动确认 **Start temporary session**。管理器只引导 `basic.target`。断开 SSH 后倒计时继续，**25 分钟到期时会停止整个临时会话及其服务**。临时会话内禁用自启动设置和 lingering。操作不修改 PAM 或 SSH 配置。

重连后点 **Refresh session**，停止应用并移除测试服务，再点 **End temporary session**。除管理器本身的 `init.scope` 外，其他运行中的服务和 scope 会阻止提前结束。调用标识或回执不匹配时，JetAnvil 拒绝接管。部署需要长期运行的服务前，请先配置正常的用户管理器。参见[真机验收记录](orin-super-acceptance.md)。

## 先试一个心跳服务

1. [安装扩展](../guide.md#在-vs-code-里离线试用)。在受信任的 VS Code 窗口中打开本仓库，执行 **JetAnvil: Select Project Configuration**，选择 [examples/services/jetanvil.yaml](../../examples/services/jetanvil.yaml)。连接已核验主机密钥的 Linux SSH 账号。目标端需有 `/usr/bin/python3` 3.10+，当前账号能访问 systemd 用户管理器。
2. 在 **Project deployment** 点 **Preview changes**。核对主机、工程目录与 [heartbeat.py](../../examples/services/heartbeat.py)，确认 **Deploy Files**。显示 **Up to date** 时可直接继续。示例只用标准库，声明 Orin Nano 和 JetPack 6.2.1 作为规划目标，普通 Ubuntu 也能运行。
3. 进入 **Compare Projects**，选中该工程。在 **Service** 选择 **On failure**，点 **Install service**。在 VS Code 确认框核对账号、服务名、发布版本和入口。首次安装后状态为 **Stopped**，自启动默认关闭。
4. 点 **Start service**。记录 **PID**，展开 **Pinned release** 查看完整版本。用 **View service logs** 看第一条心跳，30 秒后用 **Refresh logs** 看新输出。**Running** 表示 systemd 观察到进程已启动。业务是否就绪仍需看应用输出或做功能检查。
5. 若另有登录会话保持用户管理器运行，或已启用 lingering，可以 **Disconnect → Reconnect** 后对照 PID。仍保持原 PID 说明进程没有重启。若有变动，请检查 **Restarts**、启动时间和服务日志。
6. 体验结束后点 **Stop service**。如果开启了自启动，先选 **Disable autostart**。最后点 **Remove service**。移除会删除该成员的 unit、启动器和对应启动配置，保留发布版本、Python 环境、日志和账号的 lingering 设置。

## 两个工程共用一台设备

以同一台 Orin Nano 8GB 上的两个工作区成员为例。先为两个工程分别设置持久 UUID、运行入口和独立部署目录。使用默认托管目录即可按工程和环境分开存放。自定义目录要写入 [Project v2](../../contracts/project/v2.schema.json) 的 `deployment`，清空 **Change directory** 临时覆盖，再预览和发布。安装服务前先准备好入口需要的设备权限、系统库和 ROS 2 依赖。

| 操作 | 工程 A | 工程 B |
| --- | --- | --- |
| 首次部署 | 选择 **Set Active Target**，核验并部署，在对照页安装和启动 | 切换活动工程，独立核验、部署、安装和启动 |
| 管理运行 | 选中 A 行，查看 PID、重启次数和日志 | B 继续运行，可直接切到 B 行进行启停和查看日志 |
| 调试 A | **Stop service**，切回 **Release Review**，按交互配置核验文件后调试 | B 的服务和发布版本保持原状 |
| 恢复 A 的旧版本 | 核对并回滚部署，检查入口后更新服务，再启动 | 无需重启或重新安装 B |

每个 SSH 账号下，unit 名为 `jetanvil-<工程 UUID>-<环境>.service`。别名和目录变化不会创建第二个运行位置。服务与该工程环境的交互式运行或调试互斥，Bash 可单独使用。切换活动工程、关闭终端或断开 SSH 都不会向 systemd 发送停止命令。各服务默认独立启停。从 0.2.26 起，可以在工作区 Profile 中显式[编排启动顺序和健康检查](orchestration.md)。

**重连时使用原主机、账号、工作区成员、环境和部署目录。** 对照页会重新读取服务状态。保持对照页可见且没有其他操作时，每隔约 5 秒读取已安装服务的状态。**Refresh service** 可立即复查。若其他客户端刚更新服务，旧操作会被拒绝，刷新后重新核对目标。SSH 中断时，操作可能已抵达主机，先查看结果再决定是否重试。

## 启动策略

| 选择 | 行为 |
| --- | --- |
| **On failure** | 异常退出后等待 2 秒重启。60 秒内最多允许 5 次启动，正常退出和手动停止不会触发恢复 |
| **Never** | 退出后保持停止或失败，适合需要人工检查的程序 |
| **Enable autostart** | 只为该服务在用户管理器的 `default.target.wants` 中添加链接。启动当前进程仍需点 **Start service** |
| **Disable autostart** | 取消下次随用户管理器启动，不停止当前进程 |
| **Enable lingering** | 单独确认后请求为当前 SSH 账号启用 lingering，影响该账号的所有用户服务。拒绝授权时请联系管理员 |

**Start at login** 表示用户管理器通常随登录启动，最后一次登出后可能被关闭。若只靠 SSH 登录，断开最后一个连接前要考虑这一点。需要无人登录时开机运行，请确认自启动已启用且界面显示 **Start at boot · Enabled**。lingering 状态未知时，不能确认开机自启。扩展不代输密码、不擅自提权，也不会在移除单个服务时关闭账号级设置。参见 Ubuntu 的 [loginctl](https://manpages.ubuntu.com/manpages/jammy/en/man1/loginctl.1.html) 和 [systemd.service](https://manpages.ubuntu.com/manpages/jammy/en/man5/systemd.service.5.html) 说明。

服务没有交互式终端，支持配置 `runtime.terminal: false`。首次安装时 `runtime.restart: never` 预选 **Never**，其余配置预选 **On failure**。最终使用面板确认的策略。当前只提供这两种策略，配置中的 `always` 不会使正常退出的程序自动重启。更新时默认保留已安装策略。交互运行或调试需启用终端，并省略 `restart` 或设为 `never`。

## 发布、更新与回滚

- 安装或更新只接受已核验的当前发布。未声明 Python 依赖的发布可直接使用。声明了 Python 依赖的工程请先[应用锁](python-lock.md)再部署。服务使用已保存的 `runtime.entry`、参数、环境变量和工作目录。Python 入口使用发布绑定的虚拟环境，二进制入口需要执行权限。
- 启动器按固定的发布 ID 查找文件，在每次启动时校验文件及绑定的环境。部署新版、切换本地锁或[回滚部署](releases.md)不会改变正在运行的服务。**Restart service** 和崩溃重启仍使用原版本。请保留固定版本及其环境。从 0.2.51 起，程序可以在自己的目录里[写日志和数据](processes.md#程序写出的文件)。更早安装的服务沿用旧启动器，写过文件后无法重启，请按下一条更新一次。
- 要改用当前部署或更改重启策略，先核对当前保存的入口与该版本兼容，再用 **Stop service → Update service → Start service**。更新保留已启用的自启动。需要迁移部署目录时，先停止、禁用并移除原服务。若已更改配置，恢复安装时的目录并刷新后再管理。

## 日志与排查

systemd 用户 unit 默认位于 `~/.config/systemd/user/`，遵循目标账号的 `XDG_CONFIG_HOME`。启动器、启动配置及日志在 `~/.jetanvil/services/<工程 UUID>/<环境>/`。启动配置包含运行参数和环境变量，按当前用户私有文件保存，未加密。只运行可信代码，避免在配置和日志中写入密钥。

标准输出和错误写入 `output.log`。启动时若原文件已超过 1 MiB，会将它重命名为 `output.log.1`，覆盖上一代日志，再新建当前日志。**单次长时间运行期间日志可超过 1 MiB**，请控制输出量并监测磁盘用量。界面只在确认后读取最多 100 行，每行至多 1024 个 UTF-16 代码单元。日志可能包含前一个服务版本的输出。**Clear view** 只清空视图。切换成员、离开或隐藏对照页也会清除显示内容。

| 现象 | 检查方法 |
| --- | --- |
| **Unavailable** | 在同一 SSH 登录会话运行 `systemctl --user show default.target -p ActiveState`。如果无法连接用户总线，检查登录会话和 `XDG_RUNTIME_DIR`。普通交互终端仍可独立使用 |
| 只有登录后才启动 | 核对自启动开关，并用 `loginctl show-user "$(id -u)" -p Linger` 查看该账号的策略 |
| **Failed** 或循环启动 | 查看 **View service logs**。可复制 **Pinned release** 下的 unit 名，在目标机用 `systemctl --user status <unit>` 和 `journalctl --user -u <unit>` 检查启动器错误。检查文件、虚拟环境、运行权限及外设是否就绪，修复后再启动 |
| 服务被修改或无法确认归属 | 核对主机、工程 UUID、环境和原目录。扩展会拒绝接管手工编辑、附加了 drop-in 或身份不符的 unit |
| 已经有别的进程运行 | 先在原连接停止该工程的交互式应用，或在对照页停止后台服务。刷新后再启动 |

## Ubuntu 安装版验收

按[安装版测试准备](../development.md#验收安装版扩展)准备桌面版 VS Code、回环 SSH 和 Python 依赖。在有 systemd 用户会话的普通用户下运行 `npm run vsix`，再运行 `npm run vscode:services`。可追加 `-- /path/to/project-a /path/to/project-b` 指定两个可信的本地工程。

测试在临时副本中放入[诊断入口](../../apps/vscode/test/host/service-probe.py)，使用两个版本的离线测试包，通过安装版扩展操作真实的用户管理器。自动检查两个随机 unit 的自启动链接、并行进程、断线重连、异常退出重启、独立日志、部署变更后固定版本、显式升级、禁用和清理。unit 放在用户运行时目录，结束时清理。测试不启动原工程业务入口，不改变账号的 lingering，不重启主机。真实的冷启动、外设、板端性能和业务联调需要在目标设备上另行验证。
