# P2.22 · 依赖管理与 Python 环境隔离

同一台 Jetson 可以为不同工程保留不同版本的 Python 包。以 [dashboard 和 metrics](../../examples/workspace/jetanvil.workspace.yaml) 的 `development` Profile 为例，前者要求 `packaging>=23,<24`，后者要求 `packaging>=24`。在 **Compare Projects** 中依次选择两行，查看各自的 **Environment**。**Dependency checks** 比较清单中的声明，**Environment details** 显示 SSH 主机上实际校验过的环境。

## 声明与冲突

在 Project v2 的单环境根节点、多环境 `defaults` 或具体环境中声明以下字段。安装使用继承和覆盖后的配置。以下内容是一个片段。

```yaml
isolation:
  python: { mode: isolated }
dependencies:
  run:
    - { kind: python, name: packaging, version: ">=23,<24" }
```

- 每个工程的每个环境共用一个 Python 解释器。JetAnvil 合并 `build`、`deploy`、`run` 和 `verify` 中的 `kind: python` 声明，统一名称大小写、连字符、下划线和点号。可省略版本或使用数字版本的 `==`、`>=`、`<=`、`>`、`<` 与逗号组合。每个环境最多 128 个直接依赖，每条规范化要求最多 256 个字符。
- 安装仅使用已保存的声明。导入已有工程时先审核提取结果。安装器不执行工程的 `setup.py`，也不接受 URL、本地路径、pip 参数、extras、环境标记或源码分发。
- Python 安装只处理虚拟环境里的依赖。[APT 系统包](apt.md)和 [ROS 2 工作区](ros2.md)分别使用独立的检查、确认和构建流程。

| 状态 | 含义与下一步 |
| --- | --- |
| **Isolated** | 不同工程要求的版本互斥，可以分别安装。分别检查安装结果 |
| **Conflict** | 同一个环境的上下界没有交集。修正对应阶段的要求或拆成不同环境 |
| **Blocked** | 可能涉及共享解释器冲突、目标不一致或不支持的安装策略。按提示修正后再试 |
| **Needs review** | 人工核对系统包可见性、ABI 或其他包管理器的版本语义 |
| **Unresolved** | 静态比较无法证明包可用。实际安装还需匹配 Python、CPU 架构和传递依赖 |

上述比较只覆盖本次选择的成员和声明。已有的其他工作区、设备上手动安装的工程及未声明的导入不参与静态求解。pip 解析传递依赖并执行 `pip check`，失败时不会把新环境标记为可用。

## 在 SSH 主机上安装

1. 目标 Linux 主机需提供 `/usr/bin/python3` 3.10+、标准库 `venv` 和系统 pip。验证使用 Ubuntu 22.04、Python 3.10.12 与 pip 22.0.2。扩展使用系统 pip 在私有环境中安装，无需给环境预装 pip。
2. **Offline wheels** 是默认选项。使用 SSH 账号在**目标主机**准备 `~/.jetanvil/wheels/`。首次创建可用 `(umask 077 && mkdir -p ~/.jetanvil/wheels)`。请核实 `~/.jetanvil` 及其环境目录归该账号所有、权限为 `0700`。wheel 目录中仅放该账号信任的普通 `.whl` 文件及全部传递依赖，不能混放索引页面、子目录或符号链接。示例需要一份满足 23.x 的 `packaging` wheel 和一份满足 24 或更高版本的 wheel。原生扩展需要匹配目标机的 Python ABI 和架构。
3. 若允许目标机联网，可在当前工程行选择 **PyPI**。确认时会显示来源。Runner 只从 PyPI 的 HTTPS 索引及其文件主机下载 wheel。缺少离线文件时不会自动切换来源。安装的包可以用 SSH 账号的权限执行代码，确认前请检查来源及名称。
4. 在受信任的窗口连接主机。选择工程，点击 **Check environment**。**Missing** 时选择 **Install dependencies**，在 VS Code 原生确认框核对主机、成员、环境与版本。该操作可在发布文件之前执行。**Deploy Files** 只发布文件。选择另一行可以准备该工程，无需切换当前编辑的成员。
5. **Ready** 表示本次校验通过。展开 **Environment details** 查看解释器、指纹和已安装版本。新启动的 Python 应用、`pdb` 和 Bash 都绑定相应解释器，可在终端运行 `python -c "print(__import__('sys').prefix)"` 对照目录。二进制入口保持原来的启动方式，[ROS 2 的 Python 节点](ros2.md#python-节点要用的包)从 0.2.59 起也使用这个环境。

## 重连时的来源选择

从 0.2.41 开始，VS Code 在当前工作区按 SSH 目标、工程 UUID 和环境名记录 **Package source**。在 **PyPI** 和 **Offline wheels** 之间切换即可更新偏好。首次使用、换到新目标或保存的值无效时，默认使用离线 wheel。旧版本没有保存来源，升级后需要为原先使用 PyPI 的环境选择一次 **PyPI**，再点击 **Check environment**。从 0.2.50 开始，保存[适配检查](../guide.md#检查工程能否在-jetson-上运行)的结果后，还没有选过来源的工程默认使用 PyPI，因为检查用的版本来自那里。

扩展按连接时使用的 SSH 别名或地址、端口、配置文件路径和跳板划分目标。若 SSH 别名改指另一台机器且这些设置保持不变，先检查来源。打开 **Compare Projects** 会重新检查实际环境，重连不会自动下载或安装依赖。偏好只保存在 VS Code 工作区状态中，项目配置和锁文件都不能自行打开联网下载。

## 复用、更新与失败处理

默认 `auto` 与 `isolated` 使用私有虚拟环境。`system-site` 允许运行时访问系统包，声明的 Python 依赖仍需安装进私有目录。ROS 2 的 Python 节点从 0.2.59 起使用[专门的环境](ros2.md#python-节点要用的包)，也能看到系统包。`system` 表示手动管理，JetAnvil 不向系统解释器安装软件。没有 Python 依赖时保持原有启动方式。容器和其他解释器路径暂不支持。从 P2.23 起，`frozen` 模式要求存在匹配的 [Python 依赖锁](python-lock.md)，不能在该模式下改写锁。

安装位置为 `~/.jetanvil/environments/<project UUID>/<environment>/<fingerprint>/`，与文件发布目录无关。指纹包括工程、环境、Python 版本、隔离模式、来源和规范化的直接依赖。相同指纹复用已校验内容。完整校验一次后会记下每个文件的大小和时间，之后没有变化就不再重新读取内容。不同要求会使用另一个目录，正在运行的应用和终端保留原环境。换回旧约束和来源可复用仍然完好的旧目录。旧环境不会自动清理。使用锁时，指纹还包括解析平台、精确版本及每个 wheel 的摘要。未使用锁时，指纹不锁定上游所有可用版本，在另一台主机新建环境时，范围约束可能得到不同的具体版本。

- 首次 **Run Project**、[Debug in VS Code](debug.md)、**Debug with pdb**、**Restart…** 或 **Projects → Open Project Shell** 会先检查环境。缺少依赖时单独请你确认安装，完成后再确认启动。安装前检查磁盘上的工程与工作区声明。重启先检查环境和发布版本，准备失败时保留旧进程。切换工程行、刷新、连接和选择来源只做查询或更新选择。
- 若安装失败，先检查系统 pip、磁盘空间、权限、wheel 版本和传递依赖。安装使用独立 SSH 通道，最长 30 分钟，取消时清理本次未完成的目录。若碰到断电或意外中断，重连后先检查状态。另一个安装正在占用同一环境时请等它结束。
- **Changed** 表示内容、权限、链接或校验记录发生变化。不要在运行中的环境里直接升级包。JetAnvil 会保留该目录并拒绝覆盖或启动。检查改动，恢复可信内容后重新验证，或在配置里选择新的环境名称再安装。在设备终端里直接运行这个环境的 Python 会写入 `__pycache__`，也会变成 **Changed**。改用 **Open Project Shell** 或给 Python 加上 `-B` 可以避免，删掉新生成的 `__pycache__` 后即可恢复。
- 首次校验和环境有变化时会重读全部文件，SD 卡上的大环境可能耗时较长。隔离只控制 Python 包和解释器的选择。各进程仍共享 SSH 账号的权限、设备和系统库，硬件访问与 ROS 2 接口兼容性需要单独验证。

## Ubuntu 回环验收

按[安装版扩展验收指南](../development.md#验收安装版扩展)运行 `npm run vscode:processes`。也可以追加 `-- /path/to/project-a /path/to/project-b`。测试复制选中的工程文件，在临时副本中替换 Python 声明并使用独立诊断入口。临时 SSH 主机提供同一测试包的 1.0、2.0 两个 wheel 和一个传递依赖。测试验证手动安装、启动时安装、缺包失败保护、不同解释器的并发运行、环境变更、调试、Shell 与重连。整个测试不下载业务依赖，不启动原工程应用，也不需要 Jetson。
