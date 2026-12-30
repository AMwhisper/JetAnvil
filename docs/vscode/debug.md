# 0.2.37 · 在 VS Code 中远程调试 Python 和 C++

JetAnvil 用 [VS Code 的调试扩展接口](https://code.visualstudio.com/api/extension-guides/debugger-extension)注册内联适配器。每次确认启动后，扩展为一个工程和环境创建独立的 SSH Runner。Runner 在远端启动 [debugpy](https://github.com/microsoft/debugpy/wiki/Debug-configuration-settings) 或 [LLDB](https://lldb.llvm.org/use/lldbdap.html)，通过标准输入输出转发[调试适配器协议](https://microsoft.github.io/debug-adapter-protocol/specification)。用户无需开放调试端口、设置转发或编写 `launch.json`。

## 准备环境

| 位置 | 要求 |
| --- | --- |
| 工作区宿主机 | 受信任的 VS Code 桌面工作区、JetAnvil 0.2.37 和已验证的 OpenSSH 连接。构建示例需 CMake 和 C++ 编译器。使用 Remote SSH 时，工作区宿主机是运行扩展的一端。 |
| Python 目标 | `runtime.type: python`。优先使用项目虚拟环境或 `/usr/bin/python3` 中可导入的 `debugpy`，也可使用当前 SSH 账号的私有工具。仅在工作站安装 Python 调试扩展无法满足远端依赖。 |
| C++ 目标 | `runtime.type: binary`。使用适合目标架构且保留调试符号的可执行文件。安装系统提供的 `lldb-dap` 或 `lldb-vscode` 及匹配的 LLDB Server，SSH 账号需有权调试自己启动的子进程。 |

## 检测和安装 debugpy

0.2.36 起，选中 Python 成员并通过 **Preview changes** 核验当前发布，或成功发布后，扩展会通过独立 SSH 通道自动检查。检查使用与调试相同的远端解释器及 `-I -B` 参数，先检查解释器，再验证当前 SSH 账号的私有缓存。它不会下载软件、启动应用或占用应用运行位置。若项目虚拟环境本身尚未准备好，先在 **Python environment** 中安装项目依赖。

1. 在 **Projects** 选择工程。右键或按 **Shift+F10** 查看当前可用的调试操作。要重新检查，可选 **More Run Options → Check Remote debugpy**。在 **Compare Projects → Session** 中也可以查看 **Python debugger · debugpy**。若为 **Ready**，可直接选择 **Debug in VS Code**。
2. 缺少时点 **Install debugpy** 并核对 SSH 主机、工程和环境。选择 **Install debugpy from PyPI** 会由 SSH 主机从 `files.pythonhosted.org` 下载固定版本。选择 **Install debugpy offline** 则只读取远端 `~/.jetanvil/wheels/debugpy-1.8.20-py2.py3-none-any.whl`。取消选择不会写入。命令面板也提供 **JetAnvil: Install debugpy** 和 **JetAnvil: Check Remote debugpy**。
3. 两个来源都使用 [PyPI 的 1.8.20 通用 wheel](https://pypi.org/project/debugpy/1.8.20/#files)。Runner 核对长度及 SHA-256 `5be9bed9ae3be00665a06acaa48f8329d2b9632f15fd09f6a9a8c8d9907e54d7`，在私有临时目录试导入后原子写入 `~/.jetanvil/tools/`。当前 SSH 账号下多个工程可复用。每次启动重新校验并临时解包，调试结束后清理。系统 Python、项目环境和 `jetanvil.lock` 不变。
4. 外部修改后点 **Check again**，缓存损坏时点 **Reinstall debugpy**。安装成功即可调试，无需重新部署。**Run Project**、**Debug with pdb** 和 Bash 不依赖该工具。若三项操作同时不可用，检查 **Preview Changes**、工程保存状态、设备连接和运行中的服务。

以下命令只检查系统解释器和 LLDB，私有 wheel 由 Runner 在启动调试时加载，普通 Python 进程不会自动看到它。

```bash
/usr/bin/python3 -I -B -c 'import debugpy.adapter.__main__'
ls /usr/bin/lldb-dap* /usr/bin/lldb-vscode* 2>/dev/null
```

Runner 在 `/usr/bin` 查找无版本后缀或后缀为 `-22` 至 `-14` 的适配器。可执行文件需归系统所有且不允许组或其他用户写入。这个范围是发现规则。工作站验收使用 debugpy 1.8.20 和 lldb-vscode-14，Orin Nano Super 验收使用系统自带的 debugpy 1.8.0 和 lldb-dap-18，其他版本仍需实际验证。VSIX 不捆绑这些工具。

## 安装 LLDB

Ubuntu 24.04 的包名是 `lldb-18`，Ubuntu 22.04 是 `lldb-14`。可以在 C++ 工程里声明它，再从 **Device → System Packages** [核对清单并安装](apt.md)：

```yaml
dependencies:
  run:
    - { kind: apt, name: lldb-18 }
isolation:
  system:
    allowChanges: true
```

在 Orin Nano Super 上，这会新增 6 个包，下载约 45 MB，不改动已有的包。没有权限时请让管理员安装。

## 同时调试两个工程

1. 在 VS Code 中打开仓库，运行 **JetAnvil: Open JetAnvil Workspace**，选择 [debug-lab](../../examples/debug/jetanvil.workspace.yaml) 的 `development` 组合，连接可信 SSH 主机。
2. 在 [sensor/probe.py](../../examples/debug/sensor/probe.py) 和 [worker/src/probe.cpp](../../examples/debug/worker/src/probe.cpp) 的第 3 行按 F9。两处断点都设在加法语句上。
3. 选择 `sensor`，执行 **Preview changes** 和 **Deploy Files**。回到已部署的成员时，先点 **Preview changes**，确认显示 **Up to date**。从 **Release Review**、侧栏或 **Compare Projects → Session** 选择 **Debug in VS Code**，也可以运行 **JetAnvil: Debug in VS Code**。核对设备、入口、环境和发布版本后确认。
4. 让 `sensor` 暂停，切换到 `worker`。先执行 **Projects → Build**，再预览、部署和调试。在 **Compare Projects** 中只选中一行即可检查其他会话。需要切换部署目标时点 **Set Active Target**，再预览文件。
5. 两行均应显示 **Paused**。选择 **Show Run and Debug**，在 **Call Stack** 中按别名和环境切换会话。**Variables → Locals** 中的 `value` 应分别为 40 和 7。在各会话中按 F10 单步到第 4 行，应分别变为 42 和 10。也可用 F11 进入函数、Shift+F11 跳出、F5 继续。
6. 在活动工程上选择 **Restart…** 重新核验并重启当前应用，或在 **Sessions** 的对应行点 **Stop**。Shift+F5 结束当前选中的 VS Code 调试会话。其他工程和独立 Bash 会话继续运行。

## 声明入口和映射源码

[Python 示例](../../examples/debug/sensor/jetanvil.yaml)和 [C++ 示例](../../examples/debug/worker/jetanvil.yaml)都使用 Project v2。`runtime.entry` 和 `runtime.cwd` 以已发布的文件根目录为基准。应用沿用核验过的 Python 环境、ROS 2 环境和声明的参数及环境变量。调试器保留 `DEBUGPY`、`PYDEVD` 和 `LLDB` 前缀的环境变量。无需设置 `runtime.terminal`，原生调试是一次性启动，不执行后台服务的重启策略。

- 省略 `debug` 时，根据 `runtime.type` 选择适配器。可显式指定 `debug.type: debugpy` 或 `debug.type: lldb`，也接受 `python` 和 `cpp`。`debug.type: pdb` 对应[终端调试](processes.md)。切换到编辑器调试前，删除该限定或改为 `debugpy`。
- 仅支持 `launch`。调试已运行的服务、按 PID 附加、自动追踪子进程和直接启动 `runtime.type: ros2` 暂不支持。调试 ROS 2 程序时需明确选择已发布的 Python 或二进制入口，并准备相应运行环境。
- 本地文件必须在工程选中的文件清单内。Python 使用目标文件路径映射，支持重命名和展平。CMake 构建会保留编译时的源码前缀用于断点映射，构建临时目录仍会正常清理。预编译的 C++ 程序默认使用工作区内源码的绝对路径。如 DWARF 使用了不同前缀，可指定以下配置。此例将本地 `src/probe.cpp` 对应到符号中的 `/build/worker/src/probe.cpp`。

```yaml
runtime:
  type: binary
  entry: bin/worker
debug:
  type: lldb
  mode: launch
  sourceMap:
    buildRoot: /build/worker
```

同一工程和环境的普通应用、pdb 和原生调试共用应用锁，Bash 另占一个会话。启动前重新核验成员、目标、清单和部署版本。发布新版本不会把旧会话切换到新文件。VS Code 用一次性票据接入当前调试器。启动路径来自已核验的发布，远程调试器不能要求工作站执行终端命令或另开调试器。仅对可信工程和主机启用调试，表达式和调试控制台可在 SSH 账号权限下执行代码。变量内容和调试流量不会作为工程输出写入 **Project logs**。

## 常见问题

| 现象 | 检查 |
| --- | --- |
| 按钮不可用 | 选中当前成员并保存配置，预览且核验已发布版本。检查是否已有应用或服务占用此工程。 |
| 断点为空心 | 检查是否选择了正确会话、源码是否已部署、标记行是否有可执行语句。C++ 建议使用 `Debug` 或 `-g -O0`，保留符号并核对源码前缀。更改源码后需重新构建、部署和调试。 |
| 提示找不到适配器 | 在 SSH 主机检查项目实际解释器或系统 LLDB。若 LLDB 启动失败，还需核对配套的 LLDB Server、CPU 架构、动态库和系统调试权限。 |
| 会话意外结束 | 断开连接会回收本次启动的调试器及子进程。若显示 `Session lost`，先在主机确认进程状态，再重连并核验版本。`Adapter PID` 是调试器进程号。 |

## 工作站验收

在 Ubuntu 图形会话中准备桌面 VS Code、Node.js 24 或 26、OpenSSH 客户端、系统 Python 的 Paramiko、CMake、g++ 和两种调试器。在仓库根目录运行以下命令。

```bash
npm run vsix
npm run vscode:debug
```

也可用 `npm run vscode:debug -- /path/to/first /path/to/second` 测试两个工程的临时副本。驱动只在副本中添加固定探针，使用专用 CMake 文件构建 C++ 探针，不启动传入工程的业务入口。测试安装本地 VSIX，通过一次性 SSH 服务核验两组上传，然后使用 VS Code 的调试 API 检查断点、源码路径、局部变量、单步、重启、停止和清理。

适配器安装在非系统目录时，测试服务可使用 `JETANVIL_TEST_DEBUGPY_LIBS`、`JETANVIL_TEST_LLDB` 和可选的 `JETANVIL_TEST_LLDB_LIBS`。回环服务会先比对 VSIX 中的 Runner，再仅在测试进程中替换适配器查找路径。正式扩展不接受这些覆盖。Ubuntu amd64 的回环验收不涵盖 Jetson ARM64 真机、业务节点或外接设备。

要验收取消、离线安装及复用，使用系统 Python 尚未安装 debugpy 的测试机，设置 `JETANVIL_TEST_DEBUGPY_WHEEL` 为已核验的通用 wheel 绝对路径，省略 `JETANVIL_TEST_DEBUGPY_LIBS`。执行上面的调试验收命令。测试只在临时回环账号中放置 wheel，并验证两次调试器检查之间的发布 ID 不变。
