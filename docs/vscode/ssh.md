# P2.10 · SSH Device Connection & Remote Workspace Foundation

> 本页保留 0.2.10 的连接与配置基线。文件传输参阅 [P2.11 产物同步](artifacts.md)，当前安装和远程构建参阅 [P2.12 验收指南](engine.md)。

在 Ubuntu 工作站打开 [YOLOv8 项目](../../examples/yolov8-tensorrt/jetanvil.yaml)，通过一个 SSH 会话检查设备，比较开发和发布所需的软件包，再按环境保存生效配置。目标为 JetPack 6.2.1、L4T 36.4.4、Orin Nano 8GB 和 TensorRT FP16。

## 安装与连接

使用 Ubuntu 桌面版 VS Code 1.150 及以上的 1.x 版本。取得本地开发包后，从仓库根目录安装。首次从源码构建的步骤见[回环验收](#ubuntu-回环验收)。

```sh
(cd dist && sha256sum -c jetanvil-0.2.10.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.10.vsix
```

升级后在原窗口执行 **Developer: Reload Window**。Project v2 的侧栏使用 **Projects**、**Sessions** 和 **Device**。本页 v1 示例的四个标题为 **Project and Environments**、**Project Tasks**、**Target** 和 **Inspect**。

### 选择连接方式

- **项目在工作站**。选择 **Connect via SSH**。扩展宿主使用 Linux 的 `/usr/bin/ssh`，远端 Linux 账户需要 `/usr/bin/python3` 3.10+、可用的非交互式登录环境和可读的 dpkg 清单。只有准备工作区才需要在远端家目录中建目录和写文件。
- **已用 VS Code Remote SSH 打开 Jetson 上的项目**。使用 **Discover devices → Local host → Inspect** 即可探测这台 Jetson。此时扩展宿主在 Jetson 上，**Connect via SSH** 会从这里另建一条连接，使用这里的 OpenSSH 配置。独立的远程工作区操作要求有 JetAnvil 自己建立的 SSH 会话。

扩展不扫描局域网，也不自动连接。请使用受信任的工作区和主机。Restricted Mode 只允许内置样本和受限的本地功能。

### 主机配置

可以直接输入 `user@host:port`，或在扩展宿主的 `~/.ssh/config` 中维护主机别名。以下为示例，请换成实际地址、账号和密钥路径。

```sshconfig
Host orin-lab
    HostName 192.0.2.10
    User jetson
    Port 22
    IdentityFile ~/.ssh/id_ed25519
    IdentitiesOnly yes
```

第一次连接前，先通过设备控制台或管理员提供的可信渠道核对主机指纹，再将已验证的主机密钥登记到 OpenSSH 的 known_hosts。未知或变更的密钥会阻止连接。JetAnvil 使用公钥或 SSH agent，带口令的密钥请先在宿主侧解锁。目标连接默认直连，禁用密码交互、配置文件中的自动端口转发和 agent 转发。0.2.34 起支持在用户设置中显式选择单个 SSH 跳板。0.2.28 起，可以在 **Device → Forwarded Ports** 单独确认[本机 TCP 端口转发](remote-files.md#转发本机-tcp-端口)。配置项语义见 [OpenSSH 客户端手册](https://man.openbsd.org/ssh_config)。

可选的 **User Settings** 只在扩展宿主上读取。留空时使用常规 OpenSSH 配置。请只指定自己信任的配置文件。

```json
{
  "jetanvil.ssh.defaultHost": "orin-lab",
  "jetanvil.ssh.configFile": "/home/alex/.ssh/config"
}
```

`defaultHost` 提供初始值。扩展将上一次成功连接的别名或地址保存在当前 VS Code 工作区状态中，供手动重连。不会将密钥、口令或 SSH 配置写到项目中。项目的 `jetanvil.yaml` 和工作区设置不能指定 SSH 目标、配置文件或启动命令。

### 通过跳板机连接

从 0.2.34 起，连接框仍只填目标地址或别名。下面假设已经核验跳板和最终设备各自的主机密钥。将两个别名放在扩展宿主的可信 OpenSSH 配置里，按需替换上面的直连示例。跳板是单独的 SSH 连接，请为它单独配置认证和严格的主机校验。

```sshconfig
Host lab-gateway
    HostName gateway.example.com
    User relay
    BatchMode yes
    StrictHostKeyChecking yes
    ForwardAgent no

Host orin-lab
    HostName 192.0.2.10
    User jetson
    HostKeyAlias lab-device
    UserKnownHostsFile ~/.ssh/lab_known_hosts
    StrictHostKeyChecking yes
```

这里假定提供方通过可信渠道给出了按 `lab-device` 登记的设备公钥。如果按真实主机名使用默认 known_hosts，请省略 `HostKeyAlias` 和 `UserKnownHostsFile`。在 **Preferences: Open User Settings (JSON)** 中加入以下设置，再用 **Connect via SSH** 输入 `orin-lab`。

```json
{
  "jetanvil.ssh.jumpHosts": {
    "orin-lab": "lab-gateway"
  }
}
```

- 键须匹配连接目标。输入 `jetson@orin-lab:2222` 时，键也要包含账号与端口。值支持单个别名、主机名或 `user@host`。跳板若使用特殊端口，在其 `Host` 段设置 `Port`。
- 扩展只读用户级映射。仅在 OpenSSH 配置中写 `ProxyJump` 不会启用跳板。不要粘贴整条 Shell 命令、参数、私钥或密码。指定 `jetanvil.ssh.configFile` 时，跳板模式要求绝对路径仅含英文字母、数字、下划线、点、斜线、加号或减号。
- 更改后手动重连。设备探测、独立 Runner 通道和端口转发沿用该连接的路由。连接成功后仍需分别核对架构、项目兼容性和[用户服务可用性](workspace-rollback.md#设备条件)。

## 从设备探测到工作区

1. 用 **Ctrl+Shift+P → JetAnvil: Open YOLOv8 Example** 打开内置示例，也可直接打开项目目录。点击 **Target → Connect via SSH**，输入 `orin-lab`。出现 **Connected** 后检查主机名。**Discover over SSH** 可刷新候选列表。
2. 在 **Device** 页选择 **SSH host → Inspect**，查看 **SSH observation**。Runner 读取架构、设备型号、内存、L4T、安装清单和指定 Provider 文件的 SHA-256。Ubuntu amd64 主机对这两个 arm64 环境均应显示 **Blocked**。扩展不会自动用样本替代主机。**Refresh** 会重新采集。
3. 没有 Jetson 时，手动选择 **Orin Nano 8GB sample → Inspect**。远端 Runner 返回[随包样本](../../examples/yolov8-tensorrt/orin-sample.json)，页面显示 **Simulated over SSH**。在 **Environment match** 点击环境名切换，两行共用同一份观测。点击 **Inspect dependencies** 查看选择原因，展开 **Capability evidence** 核对文件证据。
4. 保存配置，核对 **Remote workspace** 中的目标目录和当前环境。首次点击 **Prepare workspace**，看到 **Ready** 后切换到另一个环境单独准备。**模拟样本也会真实写入 SSH 主机**。只想查看求解结果时，停在第 3 步即可。
5. 点击 **Disconnect**，再点 **Reconnect**，重新选择并探测设备。两个环境都应显示 **Ready**。切换环境时扩展自动查询状态，**Check status** 可随时重查。修改 YAML 后需保存并重新探测。生效配置发生变化时显示 **Out of date**，核对后点击 **Update workspace**。

| 输入 | 环境 | 新增 | 复用 | 结果 |
| --- | --- | ---: | ---: | --- |
| SSH 主机为 Ubuntu amd64 | 两个环境 | — | — | 架构不符，阻止准备工作区 |
| 通过 SSH 重放 Orin Nano 8GB 样本 | `orin-nano-dev` | 6 | 39 | 需要从 ONNX 构建 Engine 的工具 |
| 同一份样本 | `orin-nano-release` | 0 | 39 | 复用兼容 Engine，无 Build 节点 |

样本已具备 39 个发布依赖。实际设备结果取决于探测数据。L4T 映射和文件摘要不保证 SDK 齐全或 Engine 兼容。扩展宿主上的可选 `python3-apt` 适配器为完整的 ARM64 清单比较快照外的版本和虚拟包。无法确认的版本可能阻断求解。详见[探测与证据边界](discovery.md)。

![发布环境的 SSH 模拟样本、两个环境的包差异和工作区状态](images/ssh-workspace.png)

图中 `orin-lab` 为界面演示别名。截图使用实际 Runner 的样本数据和模拟的 VS Code 消息通道。安装版回环验收另用临时 SSH 主机。

## 读写范围和故障处理

[Controller](../../packages/controller/src/ssh.ts) 以固定参数启动 OpenSSH，在一个会话内经标准输入发送扩展自带的 [Runner](../../python/runner/runner.py)、文件目录表和模拟样本。[启动程序](../../python/runner/bootstrap.py) 在内存运行，无需在设备上安装常驻服务。这些内容压缩后约 140 KB，每个终端和调试会话打开时各发送一次。握手使用协议版本 1，随后逐行传输 JSON-RPC。扩展宿主上的 Core 执行匹配和依赖求解。

从 0.2.48 起，连接成功后会在后台再登录一次，供终端、网页转发、调试器、监控和文件列表共用。这使用 OpenSSH 自带的连接复用，套接字放在当前账号专用的 `0700` 临时目录，断开连接时删除。打开一个通道不必重新认证，经跳板机访问时约 2.5 秒降到 0.3 秒。部署和文件传输仍使用自己的连接，大文件不会拖慢终端。共用登录不可用，或超过服务器的 `MaxSessions` 时，OpenSSH 会自动改用单独登录。

**上传突然变得很慢。** 有些线路上，个别连接的上传会一直很慢，换一条就恢复正常。遇到时取消上传，断开 SSH 后重新连接，再部署一次，本次的文件会从头上传。断开 SSH 会结束正在终端里运行的程序。

| 操作 | 远端行为 |
| --- | --- |
| `device.discover`、`device.inspect` | 只读探测或显式重放样本 |
| `workspace.status` | 只接收项目键、环境名和预期摘要，检查目录和现有配置，不创建文件 |
| `workspace.prepare` | 在已匹配且已保存的环境中，写入生效配置和清单。相同内容不重写 |

```text
~/.jetanvil/workspaces/<project-key>/<environment>/
├── manifest.json
├── inputs/environment.json
├── build/
├── deploy/
└── logs/
```

项目键取项目配置 URI、项目名和设备 ID 组成的 JSON 数组的 SHA-256 前 32 个十六进制字符。移动项目或从内置示例切换到本地副本会使用不同目录。真实观测与样本分开，每个环境独立。目录权限为 `0700`，文件为 `0600`。生效配置包含项目名、环境名、模型路径和推理参数。项目 URI 原文、YAML 注释、源码、模型文件和 Engine 不会随配置上传。

- **Not prepared** 表示当前目录尚未创建。**Ready** 表示工作区结构和配置摘要已通过检查。**Project Tasks → Prepare** 预览依赖计划，与写入远程配置是两个独立操作。
- 连接超时、取消或断线后，扩展不会自动重试写操作。若写入结果未知，请重连、重新探测并执行 **Check status**。Runner 使用锁、临时文件、原子替换和待完成摘要处理写入中断。遇到权限不符、链接、未知目录或外部改写的配置时，请核实原文件和归属，再决定怎样处理。
- **SSH host key verification failed** 时核对目标和已登记密钥。**SSH public key authentication failed** 时检查账号、密钥和宿主侧 agent。Runner 启动失败时检查 Python 版本与非交互式 shell 是否向标准输出写入额外内容。
- 断开连接会结束 Runner 进程并保留远程工作区。P2.10 不上传应用或模型，不运行远程 APT、TensorRT 编译、部署或推理。任务执行仍使用[本地演练](execution.md)。

## Ubuntu 回环验收

需要 Ubuntu 图形会话、桌面版 VS Code、Node 24 或 26、OpenSSH 客户端，以及可由 `/usr/bin/python3` 导入的 `python3-paramiko`。Paramiko 只用于测试服务器。若 `code` 不在 PATH 中，可将 `CODE_BIN` 设为 VS Code CLI 的绝对路径。本机 Snap 对应 `/snap/code/current/usr/share/code/bin/code`。

```sh
npm ci
npm run vsix
npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 npm run vscode:ssh-smoke
```

[回环测试](../../apps/vscode/test/host/loopback.py)只监听 `127.0.0.1` 的临时端口，使用临时密钥、独立家目录和 VS Code 配置。仅允许固定启动命令和与构建产物一致的 Runner 内容。无需启动系统 sshd、修改日常 SSH 配置或接入 Jetson。

传输测试先拒绝未知密钥，再验证登记过的主机。随后[安装版测试](../../apps/vscode/test/host/run.cjs)核对四个英文标题、真实主机阻断、两份样本依赖计划、不同工作区路径、重复准备不重写及断开重连后状态。受限模式另外检查扩展拒绝 SSH 连接和工作区写入。测试结束后临时目录自动清理。
