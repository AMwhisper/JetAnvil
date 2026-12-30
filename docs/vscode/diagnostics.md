# P2.27 · 应用健康检查与故障诊断

端口可以连接，应用仍可能返回错误结果。进程还在运行，也可能早已停止处理请求。JetAnvil 在[服务编排](orchestration.md)中提供两种应用层检查。已有 HTTP 接口时，检查一个能反映就绪状态的 JSON 字段。能够修改应用时，可以让主进程在完成一次有效工作后发送心跳。

## 在 Ubuntu 上试用双工程样例

[示例工作区](../../examples/diagnostics/jetanvil.workspace.yaml)中的两个程序只用 Python 标准库，可以在普通 Ubuntu 主机上运行。设备端需要 Linux、可访问的 systemd 用户管理器和 `/usr/bin/python3` 3.10 或更新版本。准备好[离线安装的 VSIX](../../README.md#在-vs-code-里离线试用)和[可用的 SSH 连接](ssh.md)。

| 工程 | 业务行为 | 健康检查 |
| --- | --- | --- |
| [clock](../../examples/diagnostics/clock/clock.py) | 在设备的 `127.0.0.1:18766/time` 返回 UTC 时间 | `GET /health` 需要 HTTP 200 且 JSON 顶层 `status` 等于字符串 `"ok"` |
| [reader](../../examples/diagnostics/reader/reader.py) | 等待 `clock` 就绪，每次读取并解析时间后间隔约 1 秒再试 | 仅在读取成功时发送心跳。最近一次有效心跳允许距今 5 秒 |

1. 在受信任的 VS Code 窗口打开本仓库，执行 **JetAnvil: Open JetAnvil Workspace**，选择 `examples/diagnostics/jetanvil.workspace.yaml`。通过 **Connect via SSH** 连接目标。端口 18766 应由样例独占。若要更换，同步修改两个工程的 `runtime.args` 和工作区的 `clock.health.port`。
2. 在 **Projects** 选择 `clock` 作为活动目标。确认 **Preview changes** 只选中 `clock.py`，核对设备和目录，执行 **Deploy Files**。打开 **Compare Projects**，在该工程的 **Service** 选择 **On failure** 并确认 **Install service**，暂时保持停止。
3. 对 `reader` 重复发布和安装，核对入口为 `reader.py`，检查类型为 **Heartbeat**。在 **Projects** 中右键工作区行，选择 **Workspace Orchestration → Start group**，等待两个成员都为 **Healthy**。在 `reader` 中用 **View service logs** 确认出现 `Clock sample`。示例只在首次成功、恢复和约每分钟记录一次时间。
4. 记录两个服务各自的 **Supervisor PID** 和 **Restarts**。完成以下实验后，先清理自己创建的故障标记，再用 **Stop group** 停止。若要卸载，先移除 `reader`，再移除 `clock`。本实验不需要启用自启动或修改账号的 lingering。

只想查看配置时，安装好仓库依赖后，在工作站仓库根目录运行 `npm run --silent inspect -- --workspace examples/diagnostics/jetanvil.workspace.yaml`。检查 `ok` 为 `true`，`services` 顺序为 `clock`、`reader`。这一步无需联网或连接设备，也不会安装或启动服务。

## 两次可逆的故障演练

在**设备上与服务相同账号的终端**中操作，例如 **Device → Open Remote Terminal**。每次只做一个实验。下列空目录是示例主动检查的开关，位于账号主目录，重启服务不会清除。若创建时提示目录已存在，请先检查来源，只删除自己创建的空目录。

### HTTP 200 仍然告警

1. 等两个服务健康后，执行 `mkdir -- "$HOME/.jetanvil-demo-busy-health"`。`clock` 的 `/health` 仍返回 200，但内容变成 `{"status":"busy"}`。`/time` 继续工作。
2. 在 **Service alerts** 点 `clock`，查看 **Application reported an unexpected status** 和 HTTP 200。可以点 **Acknowledge alert** 标记已读。此时已运行的 `reader` 仍可采样。也可用 **Refresh service** 立即查询。
3. 尽快执行 `rmdir -- "$HOME/.jetanvil-demo-busy-health"`。示例每 2 秒探测一次，连续 8 次失败才判定上游异常。从第一次失败到第八次约有 14 秒。若在阈值前恢复，**Health timeline** 中应有降级和恢复记录，两个服务的 PID 均应保持不变。若已触发重启，清除标记后等待上游重新就绪，再检查下游。

### 上游健康，消费者没有进展

1. 执行 `mkdir -- "$HOME/.jetanvil-demo-pause-time"`。此时 `/health` 仍正常，业务接口 `/time` 返回 503。`reader` 继续尝试请求，失败时不发送心跳。
2. 超过 5 秒未收到有效心跳后，下一次检查会发现心跳过期。连续 3 次检查失败后，监督进程结束本次运行。选择 **On failure** 时，观察 `reader` 的 **Restarts** 增加，随即执行 `rmdir -- "$HOME/.jetanvil-demo-pause-time"`。
3. 等 `reader` 重新健康。核对 `clock` 的 PID 没有变化，在 `reader` 的 **Health timeline** 中查看 **Heartbeat expired** 和 **Service recovered**。若标记一直存在，新进程从未成功采样，可能继续出现 **No heartbeat received** 和 **Startup timed out**。清除标记后，若已停止重试，手动选择 **Start service**。

## 接入自己的应用

在 [Workspace v1](../../contracts/workspace/v1.schema.json) 的 `profiles.<profile>.services.<alias>.health` 中选择检查。一个成员一次使用一种检查。通用字段和启动依赖见[编排配置](orchestration.md#profile-配置)。

| 配置 | 约束 |
| --- | --- |
| `type: http` | 必填整数 `port`，范围 1–65535。固定向设备自身 IPv4 回环地址发起 HTTP GET |
| `path` | 默认 `/health`，最多 96 个字符。每段只能包含英文字母、数字、下划线和短横线，用单个斜杠分隔。不能传完整 URL、查询参数或片段 |
| `jsonField` | 默认 `status`。顶层字段名以英文字母开头，仅含英文字母、数字、下划线，最长 32 个字符 |
| `expected` | 默认 `"ok"`。1–32 个英文字母、数字、下划线或短横线。逐字符匹配字符串，区分大小写。布尔值或数值不会自动转成字符串 |
| `type: heartbeat` | 专用字段 `maxAgeSeconds` 为 1–300 秒的整数，默认 10 秒。不需要端口、路径或心跳文件 |

**HTTP 接口**应快速返回小型 UTF-8 JSON 对象。每次交换最多约 1 秒，响应头上限 8 KiB，正文上限 16 KiB，含分块开销的总接收预算 32 KiB。探测不走代理、不跟随重定向、不解压响应。请使用独占端口和无副作用的只读接口。其他本机程序若在同一端口返回相同结果，检查可能误判。

**心跳接口**适用于 Linux 上受监督的应用主进程。启动时，监督进程创建专用的非阻塞 Unix 数据报通道，向应用传入 `JETANVIL_HEARTBEAT_FD`。不要在 `runtime.env` 中设置该变量。应用应立即取出描述符并禁止后续执行的程序继承。下面用示例的 `read_time` 展示发送时机，完整实现和异常处理见 [reader.py](../../examples/diagnostics/reader/reader.py)。

```python
import os

fd = int(os.environ.pop("JETANVIL_HEARTBEAT_FD"))
os.set_inheritable(fd, False)

def sample_and_report(port):
    sample = read_time(port)
    os.write(fd, b"ok")
    return sample
```

每次只写两个字节 `ok`，不加换行。Linux 内核需支持发送进程凭据和数据报时间戳。监督进程检查直接启动的应用 PID，忽略子进程代发、额外字节和无效数据报。使用包装脚本时，确保实际应用替换该进程。若通道繁忙，可等下一次成功采样再写。独立定时线程持续发送心跳会掩盖业务卡死。普通交互终端不会提供此描述符。

## 判断故障和选择重试策略

| 阶段 | 设备行为 | 排查建议 |
| --- | --- | --- |
| 首次启动 | 上游等待和应用首次就绪分别受 `timeoutSeconds` 限制，默认各 20 秒。首次通过前不会放行新下游 | **Waiting** 先查依赖。**Starting** 检查端口、返回类型、首次业务完成耗时和心跳发送者。启动器核验发布及环境的时间另计 |
| 运行中 | 就绪后按 `intervalSeconds` 探测。连续失败未达 `retries` 时为 **Degraded**，成功一次就清零。达到阈值后为 **Unhealthy** 并结束本次运行 | 将心跳有效期设得比正常业务间隔和预期抖动更长。间隔越短、重试次数越少，发现故障越快，也越容易受瞬时阻塞影响 |
| 进程或依赖退出 | 应用退出、上游失效可能直接结束本次运行，无需等满重试次数。下游异常不会重启上游 | 先处理最上游的故障。**On failure** 异常后约 2 秒重试，受 systemd 每 60 秒最多 5 次启动的限制。**Never** 需要人工处理 |

## 告警、断线和历史记录

- **Service alerts** 汇总当前成员的告警。选中一项定位到对应工程，查看原因、建议和本机时间。悬停时间可核对 UTC 偏移和原始时间。**Acknowledge alert** 只在当前 SSH 会话中标记本次告警已读，不会停止、重启或修复应用。故障升级、再次发生或重新连接后，仍可能出现提醒。
- VS Code 用户设置 `jetanvil.health.notifications` 默认为 `true`。通过 SSH 连接时，扩展可以在对照页隐藏期间继续检查已知的受监督服务，并对故障和恢复发出原生通知。可在通知中选 **Open diagnostics**。关闭设置后，仅在 **Compare Projects** 可见时自动轮询，不发原生通知，面板诊断仍可用。自动查询约每 5 秒一次，设备操作期间可能延后。
- 断开 SSH 或关闭 VS Code 后，工作站无法即时通知。只要设备的用户管理器仍在运行，已安装服务会继续检查并按策略恢复。最后一个登录会话退出时能否持续运行，见[账号与启动策略](services.md#启动策略)。重连后展开 **Health timeline**，按最新事件在前的顺序查看设备保存的最近 16 条状态或原因变化。设备时钟可能回拨，记录顺序以事件写入顺序为准。
- 诊断按安装版本保存，包含事件标识、时间、状态、固定原因码、失败计数，以及适用的 HTTP 状态码、退出码或依赖索引。HTTP 正文、心跳内容和自由格式应用输出不进入诊断。路径、字段名和预期值会出现在配置与界面中，请勿包含秘密。**View service logs** 经确认后另行读取应用输出，日志可能包含敏感信息。

## 从旧服务迁移

已有 `process` 和 `tcp` 声明继续可用。旧服务保留安装时的启动器，安装新版扩展不会改写设备。需要新探测或持久诊断时，先检查旧记录，再按原顺序 **Stop group**。保存配置并按需发布新版入口，先对上游、再对下游执行 **Update service**，核对 **Planned health check** 和固定版本，最后 **Start group**。独立服务首次纳入编排时，也需要更新安装。**Restart service** 沿用原安装配置。

更新或移除服务会清除旧安装的诊断历史，应用日志单独保留。工作区新增依赖或变更部署目录时，按[更改依赖或版本](orchestration.md#更改依赖或版本)处理。

## 安装版验收

需要自动化验收时，按[测试准备](../../README.md#验收安装版扩展)配置 Ubuntu 桌面环境，在仓库根目录运行 `npm run vsix`，再执行 `npm run vscode:diagnostics`。验收使用临时工程、回环 SSH 和真实的临时 systemd 用户服务，检查 HTTP 200 配合错误 JSON、告警确认、断线时心跳失效、重连后的故障记录与恢复。它使用[专用测试入口](../../apps/vscode/test/host/orchestration-probe.py)，与上述手动样例分开。
