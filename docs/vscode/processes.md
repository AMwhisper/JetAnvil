# P2.19 · 远程终端与进程管理

JetAnvil 0.2.19 在 VS Code 的原生终端中运行 Project v2 已发布的应用。一个工程可以在调试器中暂停，另一个继续运行。每个工程还可以单独开一个交互式 Bash。所有操作都以选定 SSH 账号的权限执行，请先确认主机、工程内容和入口可信。

## 用两个小工程体验

先安装 [VSIX](../../README.md#安装)，打开仓库根目录并信任窗口。准备一台已核验主机密钥、支持密钥或 SSH agent 登录的 Linux 主机。Ubuntu 工作站可充当目标，示例只需要 Python 标准库。SSH 端需提供 `/usr/bin/python3` 3.10+、交互式伪终端、可用的 `/proc/self/fd` 和 `/proc/self/task/<pid>/children`、子进程收养功能和目录锁。远程 Shell 另需 `/bin/bash`。参见 [SSH 连接](ssh.md)和[文件发布](projects.md)。

1. 在当前窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择 [examples/processes/jetanvil.workspace.yaml](../../examples/processes/jetanvil.workspace.yaml)。如果已打开带其他工作区清单的根目录，命令会优先加载那个清单。
2. 选择 `clock`，点 **Connect via SSH**，填写已配置的主机别名或 `[user@]host[:port]`。在 **Projects** 的活动工程行选择 **Preview Changes**，确认仅包含 `main.py`。首次发布选择 **Deploy Files** 并确认。
3. 在 `clock` 行点击 **Run Project**。确认框的标题写着工程和主机，第一行是版本号和入口，下面列出文件夹和完整发布 ID。确认后在终端按 Enter 刷新 UTC 时间和运行时长。
4. 保持连接，选中 `counter` 并重复发布和启动。**Sessions** 应同时显示两个运行中的应用。在第二个终端按 Enter 计数，输入 `r` 可归零。两边都可以用 `q` 正常退出。
5. 右键活动工程，选择 **Restart…** 并确认。观察 `counter` 会话 ID 变化、计数归零。在 **Sessions** 的 `clock` 行点 **Show** 并按 Enter，运行时长应继续增长。可用 **JetAnvil: Manage Remote Sessions** 查看所有仍活跃的应用、调试器和 Shell，即使当前 Profile 未列出它们。
6. 在 **Sessions** 的 `counter` 行点 **Stop**，仅停止它的应用。更换成员、切换环境或重连后，先用 **Preview Changes** 确认 **Up to date**。右键点击 **Projects** 中的 `counter`，选择 **More Run Options → Debug with pdb** 可进入下方调试流程。

**Sessions** 中的操作只作用于所选会话，活动工程保持不变。应用声明的[网页](web-apps.md)列在它下面，点一下就打开。若从命令面板执行 **Stop Project** 或 **Close Project Shell**，有多个同类会话或唯一会话属于其他目标时，需先选择会话。切换 Profile 后，原项目或环境可能标为 **Session only**。这时仍可查看和结束原会话。要重新启动，请先切回包含该成员的 Profile，选中相应环境并重新核验发布。

**Device** 中主机名下方的 **Remote Terminal** 打开设备账号的完整 SSH 登录会话，行尾显示它是否已打开。只要已连接，即使尚无任何发布也可以用。主机、端口、配置文件、跳板和主机密钥检查沿用当前连接。扩展不注入工程的 Python 或 ROS 2 环境。输入 `exit` 或关闭该终端即可退出，断开 SSH 也会关闭它。登录后可用 `cd ~/JetAnvil/clock` 进入[工程短路径](projects.md#工程短路径)。

**Projects → Open Project Shell** 在所选发布版本的文件根目录打开独立 Bash，无需 `runtime.entry`。它加载工程环境，跳过用户的 Bash 启动脚本。在 **Sessions** 的 Shell 行点 **Show** 聚焦已有会话，点 **Close Shell** 结束它。手动修改的环境变量不会自动传给应用。两种终端都有该 SSH 账号的文件访问权限。

从 0.2.36 起，新开的 Bash 在第一行显示 SSH 主机、工程、环境、用户名和当前路径，第二行保留权限标记和输入空间。例子中的 `orin-lab` 是已选择的主机别名，`clock` 是工程名，`default` 是环境。运行 `cd /tmp` 后能看到路径更新。

```text
[orin-lab | clock · default] jetson:/tmp
$
```

从 0.2.38 起，工程 Shell 在版本根目录显示 `.`，子目录显示 `./src`，离开后显示实际路径。用 `pwd -P` 可以确认完整的物理路径。重新发布或回滚后，已有工程终端仍指向原版本，关闭后重新核验再打开即可切换。

## Python 断点

[计数器](../../examples/processes/counter/main.py)第 7 行打印当前计数。确认 **Debug with pdb** 后，在应用终端的 `(Pdb)` 提示符逐条输入。

| 输入 | 预期结果 |
| --- | --- |
| `break 7` | 在打印计数的位置设置断点 |
| `continue` | 首次停在第 7 行 |
| `p count` | 显示 `0` |
| `next` | 执行打印，停在读取输入的下一行 |
| `continue` | 程序等待键盘输入，在应用提示符按 Enter 后再次命中断点 |
| `p count` | 显示 `1` |
| `quit` | 退出调试器，另一个工程继续运行 |

使用 `help`、`list` 和 `where` 查看命令、源码和调用栈。调试使用远端 Python 自带的 `pdb`。需要编辑器断点、变量面板或 C++ 调试时，请用 [Debug in VS Code](debug.md)。调试器可以执行 Python 表达式，只在可信主机上使用。

## 配置自己的入口

以下片段适用于 Project v2 单环境根节点、多环境的 `defaults` 或某个环境。发布清单须包含对应入口和工作目录下的文件。

```yaml
runtime:
  type: python
  entry: src/main.py
  cwd: src
  args: ["--verbose"]
  env:
    APP_MODE: development
  terminal: true
  restart: never
debug:
  type: pdb
  mode: launch
  terminal: true
```

- `entry` 和可选的 `cwd` 都相对于**发布后的文件根目录**。省略 `cwd` 即从该根目录启动。使用 `flat` 布局时，入口也应按展平后的路径填写。不要使用绝对路径、`..` 或包含命令行的字符串。
- `python` 在受管环境使用 `<venv>/bin/python -B -u`，其余情况使用 `/usr/bin/python3 -B -u`。调试加 `-m pdb`，省略 `debug` 时默认可用。`binary` 直接启动可执行文件，目标架构、运行库和执行权限需匹配。
- `args` 的每个元素传作一个参数，不进行 Shell 展开。最多 128 个参数和 64 个环境变量，单值至多 4096 UTF-8 字节。变量名使用大写英文字母、下划线和数字，首位不能是数字。保留 `VIRTUAL_ENV`、`PATH`、`HOME`、`SHELL`、`TERM`、`PWD`、`USER`、`LOGNAME`、`IFS`、`ENV`、`BASH_ENV` 以及 `PYTHON`、`LD_` 前缀。不要将凭据写入项目清单或命令行。
- 此阶段支持手动重启、交互终端和启动式 Python 调试。省略 `restart` 或设为 `never`。依赖规划、锁文件和设备声明不保证程序可运行。从 P2.22 起，可在启动、调试或打开终端时确认[自动安装 Python 依赖](environments.md)。交互式启动不会构建 ROS 2 工作区、执行自定义激活脚本或创建常驻服务。需要断线后继续运行时，使用独立的[后台服务](services.md)。v1 推理流程保持原有入口。

## 发布与进程的关系

同一 SSH 账号下，应用锁按工程 UUID 和环境区分。正常运行和调试共用一个位置，修改别名或部署目录不能绕过锁。每个终端都有独立的 SSH 连接和远端 PTY。工程终端标题显示工程、环境、模式和主机。设备登录终端标题为 `SSH · 主机`，不占用应用或工程 Shell 的位置。展开 **Release** 可查看完整发布与会话 ID。PID 用于识别进程，停止操作只接受本会话的标识。

- 启动和重启都需确认。扩展重新读取配置、匹配工程成员、检查冻结锁、重新扫描源文件并和活动版本比较。Runner 复核清单、文件摘要、权限和目录后启动。若重启前的复核失败，旧进程保留。旧进程停止后若新入口启动失败，需排查后手动重试。
- 回滚后若本地源码或锁已不同，请用 **Deployment history → Restart deployed** 运行已恢复的远端版本。该操作使用本地保存的入口、参数、工作目录和环境变量。详见[部署版本与联合回滚](releases.md)。
- 发布新版本只切换 `current`。已启动的进程仍使用原来的入口和工作目录，界面会提示版本不同。应用若自行访问 `current` 会读到新版本。请把运行日志和缓存写到发布目录之外，否则下一次校验可能要求重新发布。
- **Stop** 和关闭终端都只结束对应会话。Runner 会回收它启动的子进程，包括后台任务。正常退出时终端保留输出和退出码，可按 Enter 关闭。**Disconnect SSH**、关闭工作区或扩展退出会结束关联会话。意外断网后，清理由远端检测到断开时触发。若 **Sessions** 显示 **Unknown** 或终端提示 **Connection lost**，请在主机上检查进程状态，再手动重连和启动。
- 在 **Sessions** 右键运行中的普通应用，选择 **Follow Output…**，确认后才会显示后续输出。若其他工程已固定日志，请先取消固定。可用 **Stop Following** 停止跟随，应用会继续运行。
- Webview 只发送操作意图。设备登录终端由 OpenSSH 直接连接目标账号。工程终端默认只在 VS Code 原生终端和 Runner 之间传输内容。从 P2.20 起，在 [Compare Projects → Logs](explorer.md) 中确认 **Follow output** 后，普通应用的新输出也会显示在 Webview 中，可能包含终端回显。Shell 和调试器内容仍只在原生终端显示。**Output → JetAnvil** 记录操作状态和错误。受限模式不能启动远程会话。

## Ubuntu 回环验收

在 Ubuntu 图形会话中使用桌面版 VS Code 1.150 或更新的 1.x 版本、Node.js 24 或 26、OpenSSH 客户端和系统 Python 的 `python3-paramiko`、`venv` 模块及 `python3-pip`。从仓库根目录执行。

```sh
npm ci
npm run vsix
npm run vscode:processes
```

也可以指定两个可信工程目录。

```sh
npm run vscode:processes -- /path/to/project-a /path/to/project-b
```

测试使用独立 VS Code 配置安装 VSIX，在临时目录中复制选中的文件，为两个工程各添加一份 [诊断入口](../../apps/vscode/test/host/probe.py)。测试在副本中用本地测试 wheel 替换 Python 依赖声明，验证互斥版本的独立安装和使用。诊断入口检查部署的 Python 源文件能否编译，不导入原工程模块。诊断程序不依赖原工程的设备、依赖包或启动设置。测试通过本机回环 SSH 验证托管及自定义目录、双进程并行、交互终端、过期操作拒绝、重启、停止、断点、单步和断连回收。测试还会在首次发布前用 OpenSSH 请求 PTY 和登录 Shell。测试服务器只对固定的输入返回回执。工程 Shell 用真实 Bash 验证虚拟环境和短提示符。测试结束后清理临时配置与副本。此项使用工作站架构，验收结果不代表 Jetson 硬件或原工程功能已验证。
