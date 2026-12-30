# 0.2.31 · APT 系统依赖管理

[双工程示例](../../examples/apt/jetanvil.workspace.yaml)提供三个只读 Profile。`workstation` 面向 Ubuntu amd64，`orin` 面向 Orin Nano 8GB，`conflict` 刻意制造两个工程之间的 Python 解释器版本冲突。示例不会要求修改系统包。

## 先检查工作区

在受信任的 VS Code 窗口中运行 **JetAnvil: Open JetAnvil Workspace** 并选择示例。点侧栏的 **Device → System Packages** 展开共享清单，未连接设备时也可以打开。每条声明保留工程别名、环境、阶段和版本范围。

1. 选择 `workstation`。[reader](../../examples/apt/reader/jetanvil.yaml) 要求 `python3 >=3.10`，[reporter](../../examples/apt/reporter/jetanvil.yaml) 要求 `python3 >=3.8,<<4`。合并后同一套 Python 3.10 可以满足两者，实际可用性取决于设备。
2. 切到 `conflict`，第二个工程改为 `python3 <<3.10`。两个范围没有交集，离线就能看到 **Blocked**。Python 虚拟环境无法隔离设备上的 APT 软件包。
3. 切回与主机架构匹配的 Profile，连接 SSH，点击 **Check packages**。扩展读取 dpkg 清单和设备已有的 APT 索引，显示 **Installed**、**Candidate** 和逐包状态。只读阶段不刷新索引、不安装软件，也不运行工程脚本。

在仓库根目录也可检查静态约束。前两条命令应能生成计划，最后一条应报告冲突并返回退出码 1。

```sh
npm run --silent inspect -- --workspace examples/apt/jetanvil.workspace.yaml --profile workstation
npm run --silent inspect -- --workspace examples/apt/jetanvil.workspace.yaml --profile orin
npm run --silent inspect -- --workspace examples/apt/jetanvil.workspace.yaml --profile conflict
```

## 配置自己的工程

只处理开发者明确声明的 `kind: apt`。下面的 [Project v2](../../contracts/project/v2.schema.json) 片段适用于需要 ROS 2 Humble Python 客户端的工程。确认软件包名、发行版与架构后，放在单环境根节点、多环境 `defaults` 或具体环境内。数组覆盖时请保留原有依赖。

```yaml
dependencies:
  build:
    - { kind: apt, name: cmake, version: ">=3.22" }
  deploy:
    - { kind: apt, name: coreutils }
  run:
    - { kind: apt, name: python3, version: ">=3.10,<<4" }
    - { kind: apt, name: ros-humble-rclpy, version: ">=3" }
isolation:
  system:
    allowChanges: false
```

| 配置 | 生效范围 |
| --- | --- |
| `build`，`build.location` 省略或为 `local` | 列入 **Build host only**，由扩展宿主机单独准备，不发送给设备安装 |
| `build`，`build.location: target` | 从 0.2.41 起纳入设备共享清单。确认 **Build Project** 后、上传构建输入前检查 |
| `deploy` | **Deploy Files** 确认后、传输前检查。仅预览文件不会安装 |
| `run` | 应用启动、调试、重启、启动已部署版本和安装后台服务时检查。打开普通终端不会触发安装 |
| `verify` | 纳入共享清单，可从 **System packages** 手动发起检查和批量安装 |
| `isolation.system.allowChanges` | 默认 `false`。同一缺失包的全部设备请求方必须显式允许变更。仅支持原生环境，冻结环境只读 |
| `target.architecture` | 设备架构需匹配声明。工作站验收请显式指定 `amd64`，Jetson 使用 `arm64` |

例如，上面的 `cmake >=3.22` 默认只约束扩展宿主机。改为[在 ARM64 设备上构建](builds.md#在-arm64-设备上构建)后，它会和当前 Profile 中所有成员在设备上的同名包要求一起检查。若另一成员运行时要求 `cmake <<3`，两个范围不相交，**System packages** 会显示 **Blocked**。切换构建位置后请重新核对清单。

填写原生二进制包名。当前拒绝通配符、选项、架构后缀、文件路径、URL 和以 `+` 或 `-` 结尾的名字。可使用裸版本、`=`、`==`、`>=`、`<=`、`<<`、`>>` 或简写 `<`、`>`，逗号表示同时满足。比较按 Debian 的 epoch、上游版本和修订号处理，包括 `~` 排序。每个设备计划最多 128 个直接包，每包最多 32 个不同约束，安装清单最多 512 个包。

`python` 仍由[独立 Python 环境](environments.md)处理。`ros2`、`library`、`sdk`、`tool` 和导入时推断的模块都不会被擅自转换成 APT 包。由工程生成的 [ROS 2 接口](ros2.md)使用发布版本中的 overlay。[ROS 2 Jazzy 受管安装](ros2.md#检查和安装设备上的-ros-2)将文件解包到独立前缀，不登记为 dpkg 系统包。请仅在确实需要系统包时声明对应的 `kind: apt`。容器依赖需要在镜像里准备。

对声明 Jetson 平台的工程，扩展还会在安装前复查 [JetPack 兼容性](jetpack.md)。如设备证据不足、版本冲突或新增清单会破坏已声明的约束，请先处理兼容性问题。

## 允许自动安装

确认信任工程、目标机及其软件源后，在需要安装的工程中将 `isolation.system.allowChanges` 改为 `true` 并保存。**这只是允许提出写入请求，每次实际安装仍需确认。**

- 展开 **Proposed installation**，核对主机、架构、所有直接和间接包及其精确版本。点击 **Install missing**，在确认列表中选择 **Install missing packages**。默认选项是 **Cancel**。
- 执行上表所列操作时，若对应阶段有缺失包，扩展也会提出安装请求。它显示当前 Profile 的完整设备计划，可能包含其他成员、设备构建及验证阶段的缺失包。取消后不继续本次构建、部署或启动。对已满足的阶段，不会仅因为其他工程缺包而自动安装。
- 系统包对设备所有用户和工程生效，安装脚本可能以 root 运行。需要已具备权限的 SSH 账号，或目标系统允许非交互 `sudo -n` 运行相应的 APT 命令并保留 `DEBIAN_FRONTEND`。扩展不接收密码，也不修改 sudo 配置。权限不足时请交由管理员准备依赖，再重新检查。

## 冲突和恢复

Core 合并当前 Profile 的全部成员。Runner 优先复用满足条件的已安装版本，缺包时采用目标机本地 APT 策略选中的候选。它不会在历史版本中搜索替代包，也不执行系统升级、卸载、降级、解除 hold、添加源或 `apt update`。目前仅支持增加新包，已安装包不满足约束时请调整工程要求或由管理员处理。

预览包含 APT 模拟求出的必要间接依赖，禁用推荐包。任何删除、替换、需要改动已安装版本、触及受保护包或无法完整解释的事务都会被拒绝。安装前重新读取工作区，使用同一连接的最新计划重新模拟，核对 dpkg 清单、版本、架构、模拟来源标识和摘要。安装后比较完整的已安装包和 hold 清单，并在 **Output → JetAnvil** 记录已验证版本。

- **Unavailable** 表示当前索引中没有可用候选。检查 Ubuntu 发行版、软件源、架构、索引和实际二进制包名。
- **Read-only** 表示有请求方未允许变更或处于冻结模式。其他工程单独开启权限不会覆盖它。
- 设备或工作区变化、包管理器忙、权限不足、连接中断时，请重新检查。安装已经交给 APT 后，扩展会等它结束。断线后结果可能未知，不会自动重放。
- 系统安装可能产生部分变更，后续构建或发布失败也不会撤销已安装的包。[回滚工程](releases.md)和[回滚 Python 环境](python-lock.md)均不回滚系统包。未打开的工程和其他工作区不参与声明合并，设备上已安装的软件包仍受保护。

## 工作站验收

在 Ubuntu 22.04 的图形会话中准备桌面版 VS Code、Node.js 24 或 26、OpenSSH 客户端、系统 Python 3.10+、`python3-paramiko`、APT、dpkg 和 `dpkg-dev`。从仓库根目录执行测试。

```sh
npm run vsix
npm run vscode:apt
npm run vscode:apt-check
```

`vscode:apt` 使用普通用户、临时 VS Code 配置和回环 SSH。测试服务器核对 VSIX 的 Runner 内容后，仅在测试进程把 APT 与 dpkg 指向离线仓库和临时根目录，取消提权前缀。三个测试包仅含数据文件。测试检查冲突、只读成员、过期确认、间接包、独立部署和安装后复用。临时仓库的信任设置只存在于测试目录。

`vscode:apt-check` 使用原始 Runner 只读检查工作站，需要预装 `python3`、`ros-humble-rclpy` 和 `ros-humble-geometry-msgs`。回环服务器拒绝主机安装请求。两项测试均可追加 `-- /path/to/project-a /path/to/project-b`。验收会为副本提供测试声明并校验文件部署，不运行原业务入口。2026-12-30 另在 Orin Nano Super 上以 root 账号从 Ubuntu 软件源安装了 `lldb-18` 和它的 5 个依赖，结果与预览一致。实际 sudo 策略还没有验证。
