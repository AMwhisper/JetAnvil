# P2.26 · 服务编排与健康检查

两个程序能分别启动，并不代表上游已经能处理下游请求。在 [Workspace v1](../../contracts/workspace/v1.schema.json) 的 Profile 下声明 `services`，可以让下游等上游通过检查后再启动。编排针对同一 SSH 主机、同一用户管理器里的已安装服务。未配置 `services` 时，继续使用[独立后台服务](services.md)。

0.2.34 起，**Workspace orchestration** 还支持手动刷新整组健康状态、[保存健康检查点并联合回滚](workspace-rollback.md)。

## 用两个小程序验证顺序

[示例工作区](../../examples/orchestration/jetanvil.workspace.yaml)包含两个只依赖 Python 标准库的工程。[clock](../../examples/orchestration/clock/clock.py) 在设备本机的 TCP 端口提供 UTC 时间。[reader](../../examples/orchestration/reader/reader.py) 每 10 秒读取一次并写入自己的日志。

1. [安装 VSIX](../../README.md#在-vs-code-里离线试用)，在受信任的 VS Code 窗口打开本仓库，执行 **JetAnvil: Open JetAnvil Workspace** 并选择上述清单。用 **Connect via SSH** 连接 Linux 主机，检查账号能使用 `systemctl --user`。目标机的 `127.0.0.1:18765` 应空闲。如果端口已占用，同步修改两个工程的 `runtime.args` 和工作区中 `clock.health.port`。
2. 右键 **Projects** 工作区行，选择 **Workspace Orchestration** 查看顺序。在 **Projects** 选择 `clock` 作为活动目标。执行 **Preview changes → Deploy Files**。回到对照页，在该工程的 **Service** 选 **On failure**，确认 **Install service**，让它保持 **Stopped**。
3. 对 `reader` 重复发布和安装。上游必须已经安装且与工作区声明一致。首次安装两个服务均不会自动开启自启动。
4. 回到 **Workspace Orchestration**，点 **Start group**，核对主机、Profile、成员环境、版本和顺序。等到两个服务都为 **Healthy**，点 `reader` 并确认 **View service logs**，应看到 `Clock sample` 及时间。**Refresh logs** 重新读取设备端保存的最近输出。
5. 点 **Stop group**。先停 `reader` 再停 `clock`。只想停止一个程序时优先停止下游。停止上游可能中断其他已安装的使用者。卸载时也先移除 `reader`，再移除 `clock`，已启用自启动的成员需先禁用。

在工作站离线运行 `npm run --silent inspect -- --workspace examples/orchestration/jetanvil.workspace.yaml`。输出的 `services` 给出补全默认值后的启动顺序，实际启动需要另行确认。

## Profile 配置

以下片段来自示例。工程在工作区的 `projects` 中注册，Profile 的 `members` 选中对应环境。把依赖写在使用者上。这里 `reader` 的声明位置在前，启动时依然等待 `clock`。

```yaml
profiles:
  development:
    device: edge
    members:
      reader: default
      clock: default
    services:
      reader:
        dependsOn: [clock]
        health:
          type: process
      clock:
        health:
          type: tcp
          port: 18765
          intervalSeconds: 2
          timeoutSeconds: 20
          retries: 3
```

| 字段 | 约束与行为 |
| --- | --- |
| `services` | 可省略。配置时包含 1–32 个已选中的成员别名。无需编排的工程可仅保留在 `members` |
| `dependsOn` | 默认空数组。最多 16 个直接依赖，必须是本组中的其他别名，禁止重复、自依赖和循环。接口绑定不会自动创建启动依赖 |
| `health.type` | 省略整个 `health` 时默认 `process`。可选 `tcp`、`http` 或 `heartbeat`。应用层字段详见[故障诊断指南](diagnostics.md)。不接受 URL、Shell 命令或任意远端地址 |
| `health.port` | `tcp`、`http` 必填，整数 1–65535。始终连接设备自身 `127.0.0.1`。`http` 会向配置的路径发送 GET 请求 |
| `health.intervalSeconds` | 就绪后的探测间隔，整数 1–30 秒，默认 2 秒 |
| `health.timeoutSeconds` | 整数 1–120 秒，默认 20 秒。依赖等待和应用首次就绪各有一段该时长的预算。文件及环境校验时间另计 |
| `health.retries` | 就绪后连续失败多少次才判定异常，整数 1–10，默认 3。一次成功即清零。子进程退出可立即被检测 |

**选择检查方式时，以程序实际对外提供的能力为准。** `process` 检查由监督进程启动的子进程是否仍存活，排除暂停及僵尸状态。它无法判断事件循环卡死或业务数据是否正确。`tcp` 额外检查本机端口能否建立连接，单次连接最多等 0.5 秒。请分配独占端口，其他进程占用同一端口可能造成误判。只提供串口、ROS 2 话题或设备文件的程序可先用进程检查，不能由此判断协议、外设或订阅就绪。

## 设备端如何恢复

服务保持安装时的发布 ID、Python 锁、运行参数、依赖目标和检查策略。编排服务的 **Supervisor PID** 指向启动并监测应用的监督进程。设备核验上游的工程 UUID、环境、部署目录、unit 和安装记录。首次检查通过后才向 systemd 报告就绪。监督进程通过 systemd 的状态通知上报检查时间和失败次数，仅把状态变化写入持久化日志。参见 Ubuntu 的 [systemd.service](https://manpages.ubuntu.com/manpages/jammy/en/man5/systemd.service.5.html) 与 [sd_notify](https://manpages.ubuntu.com/manpages/jammy/en/man3/sd_notify.3.html) 文档。

| 状态 | 对下游的影响 |
| --- | --- |
| **Waiting** | 正等待上游健康。此时不会启动业务子进程 |
| **Starting** | 尚未通过首次探测，不允许新的下游启动 |
| **Healthy** | 检查通过，允许下游启动 |
| **Degraded** | 连续失败尚未达到阈值。已运行的下游暂时保留，新下游等待 |
| **Unhealthy** | 上游失效或状态过期。下游在下次检查发现后退出，根据自身策略处理 |
| **Stopped** | 已停止，手动停止该成员不会触发它自身的崩溃重启 |

- **On failure** 会在异常退出后由 systemd 等待 2 秒再尝试启动，每 60 秒最多启动 5 次。每次重启都重新验证同一份发布及依赖。若连续失败达到限制，先排查原因，再显式启动。**Never** 在失败后需要手动启动。
- 下游退出不会重启上游。上游失效时，选择 **On failure** 的下游重新进入依赖等待，只有上游再次健康才能启动。恢复时间取决于检查间隔、启动耗时和重试限制。长期中断可能耗尽自动恢复次数。
- **Start group** 使用确定的拓扑顺序，在同一阶段按别名排序，串行处理并跳过健康服务。**Stop group** 使用逆序。组操作中断或中途失败时保留已完成的操作，不自动重放命令或撤销上游启动。检查提示和实际状态再继续。
- **断线后，设备端继续执行已安装服务的检查和恢复。** 尚未发送的组操作需要重连后继续。连接期间，扩展约每 5 秒查询已知的受监督服务。关闭用户设置 `jetanvil.health.notifications` 后仅在对照页可见时轮询。短暂的状态变化可以从 **Health timeline** 和服务日志中追溯。
- **停止服务** 时，编排服务采用 `KillMode=mixed`。systemd 通知监督进程，再由它向应用发送终止信号，避免重复通知。应用有约 8 秒时间保存状态和退出，systemd 的整体停止时限为 10 秒。独立服务保留 P2.25 的配置。参见 [systemd.kill](https://manpages.ubuntu.com/manpages/jammy/en/man5/systemd.kill.5.html)。
- **开机自启需逐个配置。** 为每个必要成员启用 **Enable autostart**。有依赖的 unit 使用 `After=` 声明启动顺序，不会借机启动未经授权的成员。无人登录时的开机运行还需检查账号的 lingering 设置。参见 [systemd.unit](https://manpages.ubuntu.com/manpages/jammy/en/man5/systemd.unit.5.html) 及[后台服务启动策略](services.md#启动策略)。

## 更改依赖或版本

1. 先停止受影响的服务。依赖关系变更前按原顺序执行 **Stop group** 最简单。保存工作区和工程配置。若已不匹配且组操作被禁用，请按设备端原有依赖顺序逐个停止下游，再停止上游。
2. 如需换版本，先[发布或回滚](releases.md)。使用长期保存的部署目录，清空临时 **Change directory** 覆盖。先安装或更新上游，再更新下游。使用 **Update service** 确认新策略与当前部署，**Restart service** 复用原有安装。
3. 若要删除上游或取消其健康检查，先移除或更新引用它的下游。即使切换了 Profile，也需要处理其他已安装的引用。确认 **Workspace orchestration** 中不再显示 **Update required** 后再启动。
4. 依赖关系变更不会自动修改自启动、账号 lingering 或机器上的系统软件包。若服务反复失败，请检查 **View service logs**、主机端口、部署完整性、依赖安装记录和用户管理器状态。

## Ubuntu 安装版验收

按[测试准备](../../README.md#验收安装版扩展)安装本地依赖，运行 `npm run vsix` 和 `npm run vscode:orchestration`，也可追加 `-- /path/to/consumer /path/to/provider`。自动化测试在临时工程副本中使用[诊断程序](../../apps/vscode/test/host/orchestration-probe.py)。第二个成员提供回环 TCP 监听，第一个成员依赖它。测试使用临时 VS Code 配置、真实回环 SSH 和两个临时 systemd 用户 unit。

测试在断开 SSH 后令监听端口关闭、进程保持存活，检查上游重启、下游暂停和按顺序恢复。重连后让下游单独崩溃，检查上游 PID、日志、逆序停止和卸载保护。测试不运行原工程入口，不修改 lingering，不重启工作站。Jetson 冷启动、ROS 2、实际设备权限和业务协议需要另行验证。
