# 0.2.30 · ROS 2 工作区与运行环境

[示例工作区](../../examples/ros2/jetanvil.workspace.yaml)在同一台设备上管理两个独立发布的工程。`sensors` 构建接口包和读取程序，`dashboard` 从指定的 `sensors` 发布版本导入接口。两个程序都能独立执行，不依赖相机、串口或已运行的节点。

## 识别包和依赖

在受信任的窗口执行 **JetAnvil: Open JetAnvil Workspace**，选择示例和 `lab` Profile。也可在仓库根目录使用 Node.js 24 或 26 和系统 Python 3.10+ 检查配置。

```sh
npm run --silent inspect -- --workspace examples/ros2/jetanvil.workspace.yaml
npm run --silent inspect -- --discover examples/ros2/workspace
```

检查 `sensors.rosWorkspace` 对应的包列表或展开 **ROS 2 workspace → Package build order**。`telemetry_interfaces` 用 `ament_cmake` 生成 `Reading`。`telemetry_reader` 用 `ament_python` 安装读取程序，因此排在接口之后。每个包展开后可查看源目录和 **External dependencies**。外部依赖是需要核对的声明，静态检查无法证明目标机已安装它们。

**JetAnvil: Import Existing Projects** 只读检查候选目录和配置。可解析的工作区会得到 `colcon` 草案。只导入 ROS 模块的 Python 工程可以是客户端。导入后请检查文件组、接口和入口，再显式指定运行环境。

- 工作区检查以选中的 `package.xml` 为准，跳过常见的 `build/`、`install/`、`log/` 和带有 `COLCON_IGNORE`、`AMENT_IGNORE` 或 `CATKIN_IGNORE` 的子树。单次最多检查 512 个包。
- 当前支持格式 2、3 及显式 `ament_cmake`、`ament_python` 的直接依赖。图包含构建、导出、执行和检查阶段声明。已选包之间按依赖拓扑排列，同时就绪的包按名称排序。未选中的依赖列在外部依赖中。
- 重名、嵌套、循环依赖、带条件或版本约束的依赖和组依赖需要人工检查。请保留工程真正需要的条件，用受支持的配置或自行管理的构建流程。构建前包图变化时，先执行 **Refresh preview** 重新核对。

## 构建和部署

在 Linux 扩展宿主机上提前准备 ROS 2、colcon、CMake、编译器、ament、rosidl 生成器和 Python 打包工具。SSH 主机需要对应的 ROS 2 运行库、rclpy 和应用的外部依赖。示例在 Ubuntu 22.04、系统 Python 3.10 和 `/opt/ros/humble` 上验证。扩展不会运行 `rosdep install`。从 0.2.31 起，可将已核实的设备包显式声明为 [APT 依赖](apt.md)，在确认后安装。

1. 选择 [sensors](../../examples/ros2/workspace/jetanvil.yaml)。检查 **File preview**、**Project build** 和脚本，再点击 **Build Project**。脚本使用扩展宿主机账号的权限。构建使用选中源码的临时副本，不要求先连接 SSH。
2. 查看 **Build log** 和 **Build artifacts**。colcon 仅选择已检查的包目录和包名，使用 `--merge-install` 和 `--executor sequential`。安装树需要包含每个包的 ament 索引和 `share/<包名>/package.xml`。扩展会排除生成的安装入口脚本和 Python 缓存，拒绝包含构建临时目录的产物。依赖自行编写的环境钩子或固定路径的包需要单独适配。
3. 选择 **Connect via SSH → Preview changes → Deploy Files**。检查发布目标、源码、安装树、可执行权限和 SHA-256。`sensors` 的 **Start** 从 `ros/lib/telemetry_reader/check_reading` 启动示例。预期输出含 `Decoded telemetry_interfaces.msg.Reading(value=12.5)`，随后进程退出。
4. 选择 [dashboard](../../examples/ros2/client/jetanvil.yaml)，构建 wheel 并发布到同一台主机的独立目录。此处直接运行源码，部署不会自动安装 wheel。刷新 **Device Explorer** 并在 **ROS 2 client** 核对 `Workspace provider` 的版本。点击 **Start**，查看消息所在路径和读数。打开 **Project Actions → Project Shell**，执行 `ros2 pkg prefix telemetry_interfaces` 核对同一条路径。

构建架构取决于运行扩展的主机。amd64 上的 ROS 消息生成会产生原生库。给 Orin Nano 8GB 发布时，建议用 Remote SSH 在具有匹配 ROS、Python 和系统 ABI 的 ARM64 主机上运行扩展。检测到 amd64 与 arm64 的 ELF 不匹配时会阻止部署。架构相同也要检查外部库版本和设备权限。`build.location: target` 仍仅发布源码。

## 工程配置

下面是 [Project v2](../../contracts/project/v2.schema.json) 中与 ROS 2 有关的字段。完整配置见示例的两个 `jetanvil.yaml`。

| 字段 | 作用 |
| --- | --- |
| `adapters.ros2.mode` | `workspace` 或 `client` 用于描述工程。仅声明适配器不会启动运行环境 |
| `target.rosDistribution` | 默认 `humble`。在两端选用 `/opt/ros/<发行版>`，共享接口的工程需一致 |
| `build.system`、`build.source` | `colcon` 在扩展宿主机执行。源码目录依次取 `build.source`、`adapters.ros2.sourceDirectory`、`src`。包直接位于根目录时用 `.` |
| `build.directory`、`build.options` | 合并安装树在发布目录下的相对前缀，默认 `artifacts`，示例用 `ros`。选项传给 CMake。保留整个安装树，请勿设置 `build.outputs` 过滤文件 |
| `runtime.type`、`runtime.entry` | `ros2` 使用本工程已发布的 `包名/可执行文件`，核对 ament 索引和执行位。`python` 和 `binary` 仍使用发布目录内的相对路径，可同时启用 ROS 2 |
| `runtime.ros2.domainId` | 整数 0–232，默认 0。示例使用 42。需要通过 DDS 通信时，请同时检查各端的 Domain ID、网络和中间件配置 |
| `runtime.ros2.provider` | 选填，同一活动 Profile 中另一个工程的别名。只引入一份已发布的 colcon 安装树，不递归加载对方的提供方或 Python 虚拟环境 |
| `isolation.ros2.mode` | `overlay` 使用发布目录。`system` 仅使用系统发行版，不能设置提供方，也不能用本地 overlay 的节点入口 |

声明本机构建的 `colcon`、`runtime.type: ros2` 或 `runtime.ros2` 都可启用 ROS 环境。客户端只需使用系统 ROS 时可填写 `runtime.ros2: {}`。原有仅传输源码的工程如需继续跳过构建，请省略 `build` 或设置 `build.system: none`。

## 运行版本与故障排查

接口绑定描述消息契约。`runtime.ros2.provider` 决定运行时加载的代码，两项需要分别配置。提供方不必正在运行。若还要求按顺序启动两个常驻服务，另行配置[服务编排](orchestration.md)。

Runner 在启动前复核工程 UUID、环境、目录、发布 ID、文件摘要和 ament 索引。它按本工程安装树、显式提供方、系统 ROS 的顺序构造 `AMENT_PREFIX_PATH`、`COLCON_PREFIX_PATH`、`CMAKE_PREFIX_PATH`、库和 Python 查找路径。应用、Python 调试、远程终端和后台服务使用同样的规则。无需手动执行 `source setup.bash`。不要在 `runtime.env` 中覆盖这些受管变量。

- **Not verified**。先检查工作区当前 Profile、发行版和 SSH 目标。部署提供方并刷新 **Device Explorer**。如果已发布文件被改动，核对差异并修复后重新验证。
- **更换接口版本**。预览并部署提供方，刷新后确认新版本，再重启客户端。运行中的会话继续引用原路径。安装服务时固定提供方版本，服务重启仍使用原版本。更换时先停止并更新服务，再启动。服务需要可验证的纯源码或已锁定发布版本。
- **找不到包或原生库**。检查终端中 `ros2 pkg prefix <包名>` 的结果、目标机上的系统依赖、Python 版本和原生架构。包的特殊启动脚本、DDS 网络与实际外设需另行验收。

## 工作站验收

准备桌面版 VS Code、系统 OpenSSH 客户端、`python3-paramiko` 和上文的工具链。测试在临时 VS Code 配置里安装 VSIX，使用工作站上的回环 SSH。

```sh
npm run vsix
npm run vscode:ros2
```

默认使用公开示例。可改用 `npm run vscode:ros2 -- /path/to/python-client /path/to/ros-workspace`。第一个目录需能生成 wheel，第二个目录需有至少两个存在依赖关系的包并提供可生成原生类型支持的 `.msg`。**请仅使用可信工程，测试会执行副本中的 Python 打包代码、CMake 和 colcon 构建脚本。**

验收检查两个发布目录中的文件和摘要，在副本中使用临时诊断入口并发导入、序列化和反序列化同一消息，通过 VS Code 终端核对提供方路径。测试还会在临时发布目录引入额外文件，确认提供方验证失效时阻止新启动，恢复后重新核对。诊断入口不运行原应用、不安装业务依赖。此流程仅验证本机回环、构建和运行环境，未覆盖 Jetson、DDS 跨机通信和外设。
