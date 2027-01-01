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

## 检查和安装设备上的 ROS 2

从 0.2.41 开始，在受信任的窗口保存 ROS 2 工程并连接 SSH 后，可点击 **Device → ROS 2** 查看对应发行版。发行版取自当前成员的 `target.rosDistribution`，默认 `humble`。从 0.2.50 开始，[适配检查](../guide.md#检查工程能否在-jetson-上运行)会按设备上已有的发行版填写这一项。

1. **Check ROS 2** 离线检查设备的 `/opt/ros/<发行版>`、目录权限、`rclpy`、`geometry_msgs`、`ament_cmake` 和 `rosidl_default_generators` 的 ament 索引、当前 Python 对应的 rclpy 和 geometry_msgs 类型支持库以及 colcon 可执行文件。**Existing · Ready** 表示已有安装通过上述检查，**Managed · Ready** 表示还核对了 JetAnvil 的安装记录。**Missing** 表示目录不存在。已有目录不完整或权限不符合要求时会显示 **Blocked**，请先由管理员检查。
2. **Preview installation** 仅为缺少 **Jazzy** 的 **Ubuntu 24.04 ARM64** 设备生成安装计划。预览和安装都需要以 **root** 身份连接 SSH。设备需有 `curl`、`gpgv`、Ubuntu 归档密钥、APT 和 `dpkg-deb`。预览会联网获取 ROS 签名密钥，在临时目录中刷新 ROS 和 Ubuntu 的软件包索引并校验签名。展开计划核对包名、精确版本、下载大小和摘要，最多 512 个包、合计 512 MiB。
3. **Install ROS 2…** 还要求当前工程使用原生环境、`isolation.system.allowChanges: true` 且 `lock.mode` 未冻结。核对 SSH 主机和清单后，在确认框选择 **Install ROS 2 jazzy**。扩展会重新计算计划，校验摘要和下载文件的 SHA-256，解包到暂存目录，检查 `colcon build --help` 和 `geometry_msgs.msg.Point` 的序列化及反序列化，再发布到 `/opt/ros/jazzy`。已有目录不会被覆盖。计划变化、重连或操作中断后，先重新检查，仍缺少时再预览。

该操作为设备上的工程提供共享 ROS 2 基础环境和前缀内的私有 colcon 工具。它使用独立的 APT 缓存，只下载并解包，不改写系统软件源或 dpkg 安装记录。**System packages** 仍按设备的 dpkg 清单检查 [APT 声明](apt.md)。请按工程需要另外准备编译器、构建工具和外部依赖。安装自检只验证共享绑定。它使用系统 Python 和已校验包中可用的 PyYAML、NumPy，临时路径随自检结束清理。应用不会继承这些临时路径或私有 colcon 模块。请在每个隔离环境中声明 PyYAML、NumPy 等依赖，直接使用系统 Python 时需自行准备这些模块。构建不会自动安装 ROS 2，工程回滚也不会撤销共享安装。准备完成后，建议换回普通 SSH 账号再构建工程。

## 构建和部署

示例默认在 Linux 扩展宿主机上构建，使用 Ubuntu 22.04、系统 Python 3.10 和 `/opt/ros/humble`。请在构建机上提前准备 ROS 2、colcon、CMake、编译器、ament、rosidl 生成器和 Python 打包工具。SSH 主机需要对应的 ROS 2 运行库、rclpy 和应用的外部依赖。扩展不会运行 `rosdep install`。从 0.2.31 起，可将已核实的设备包显式声明为 [APT 依赖](apt.md)，在确认后安装。

1. 选择 [sensors](../../examples/ros2/workspace/jetanvil.yaml)。检查 **File preview**、**Project build** 和脚本，再点击 **Projects → Build**。脚本使用扩展宿主机账号的权限。构建使用选中源码的临时副本，不要求先连接 SSH。
2. 查看 **Build log** 和 **Build artifacts**。colcon 仅选择已检查的包目录和包名，使用 `--merge-install` 和 `--executor sequential`。安装树需要包含每个包的 ament 索引和 `share/<包名>/package.xml`。扩展会排除生成的安装入口脚本和 Python 缓存，拒绝包含构建临时目录的产物。依赖自行编写的环境钩子或固定路径的包需要单独适配。
3. 选择 **Connect via SSH → Preview Changes → Deploy Files**。检查发布目标、源码、安装树、可执行权限和 SHA-256。`sensors` 的 **Run Project** 从 `ros/lib/telemetry_reader/check_reading` 启动示例。预期输出含 `Decoded telemetry_interfaces.msg.Reading(value=12.5)`，随后进程退出。
4. 选择 [dashboard](../../examples/ros2/client/jetanvil.yaml)，构建 wheel 并发布到同一台主机的独立目录。此处直接运行源码，部署不会自动安装 wheel。刷新 **Compare Projects** 并在 **ROS 2 client** 核对 `Workspace provider` 的版本。点击 **Run Project**，查看消息所在路径和读数。如果设备安装了 ROS 2 命令行工具，可打开 **Projects → Open Project Shell**，执行 `ros2 pkg prefix telemetry_interfaces` 核对同一条路径。

**在 ARM64 设备上生成消息接口。** amd64 上的 ROS 消息生成会产生本机原生库。要直接在设备上编译，请在 `sensors` 原有的 `build` 中增加 `location: target`，保留 `system: colcon`，先连接设备再按[设备构建流程](builds.md#在-arm64-设备上构建)操作。扩展仍在本地检查包图，设备使用所选发行版和可用的私有 colcon 工具构建。产物回传并通过验证后，仍需预览和部署。`dashboard` 可使用这份已发布的 overlay。若使用 Jazzy，两个工程的 `target.rosDistribution` 都要改为 `jazzy`。架构相同也要检查 Python 和系统 ABI、外部库版本及设备权限。

## 工程配置

下面是 [Project v2](../../contracts/project/v2.schema.json) 中与 ROS 2 有关的字段。完整配置见示例的两个 `jetanvil.yaml`。

| 字段 | 作用 |
| --- | --- |
| `adapters.ros2.mode` | `workspace` 或 `client` 用于描述工程。仅声明适配器不会启动运行环境 |
| `target.rosDistribution` | 默认 `humble`。构建和运行时选用 `/opt/ros/<发行版>`，共享接口的工程需一致 |
| `build.system`、`build.location` | `colcon` 默认在扩展宿主机执行。`target` 在当前 Linux ARM64 SSH 设备执行，扩展宿主机无需安装 ROS 2 |
| `build.source` | 源码目录依次取 `build.source`、`adapters.ros2.sourceDirectory`、`src`。包直接位于根目录时用 `.` |
| `build.directory`、`build.options` | 合并安装树在发布目录下的相对前缀，默认 `artifacts`，示例用 `ros`。选项传给 CMake。保留整个安装树，请勿设置 `build.outputs` 过滤文件 |
| `runtime.type`、`runtime.entry` | `ros2` 使用本工程已发布的 `包名/可执行文件`，核对 ament 索引和执行位，[Python 节点](#python-节点要用的包)会用上工程的包。`python` 和 `binary` 仍使用发布目录内的相对路径，可同时启用 ROS 2 |
| `runtime.ros2.domainId` | 整数 0–232，默认 0。示例使用 42。需要通过 DDS 通信时，请同时检查各端的 Domain ID、网络和中间件配置 |
| `runtime.ros2.provider` | 选填，同一活动 Profile 中另一个工程的别名。只引入一份已发布的 colcon 安装树，可来自本地或设备构建，不递归加载对方的提供方或 Python 虚拟环境 |
| `isolation.ros2.mode` | `overlay` 使用发布目录。`system` 仅使用系统发行版，不能设置提供方，也不能用工程 overlay 的节点入口 |

声明 `build.system: colcon`、`runtime.type: ros2` 或 `runtime.ros2` 都可启用 ROS 环境。客户端只需使用系统 ROS 时可填写 `runtime.ros2: {}`。原有仅传输源码的工程如需继续跳过构建，请省略 `build` 或设置 `build.system: none`。

## Python 节点要用的包

从 0.2.59 开始，`runtime.type: ros2` 的 Python 节点用工程自己的环境启动，可以导入 `dependencies` 里声明的 Python 包。这份环境专给节点用，也能看到系统里的 ROS 2 和用 apt 安装的 Python 包，页面上写作 **Venv for ROS 2 nodes**。C++ 节点，以及没有声明 Python 包的工程，启动方式不变。

| `isolation.python.mode` | 节点怎样启动 |
| --- | --- |
| 不填、`auto` 或 `system-site` | 用工程的环境。缺包时先请你确认安装，也可以选 **Start Without Them**，这次只用系统里的包 |
| `isolated` | 只用系统里的包。隔离环境看不到 ROS 2，所以节点不用它，**Open Project Shell** 仍会用 |
| `system` | 只用系统里的包，由你自己安装 |

- **怎样算 Python 节点**。看构建出来的程序，第一行写着 `python3` 就是，包括 colcon 生成的入口和原样安装的脚本。Shell 脚本、C++ 程序，以及首行还带其他选项的脚本，照旧启动。准备环境时还没有构建结果，先按源码判断。由 CMake 生成、源码里看不出来的 Python 脚本，把模式设为 `system-site`。
- **每个版本各自判断**。回滚、**Start deployed** 和后台服务都由设备检查那个版本里的程序，不看现在的源码。同一个名字以前是 C++ 程序，现在是 Python 节点，也不会弄错。确认框会写明用不用得上那个版本的包。
- **同名的包**。工程的包和 apt 的包同名时，用工程的。`/opt/ros` 里的包排在最前面。
- **NumPy 的版本**。系统里有 NumPy 时，这份环境默认不超过它的大版本，因为用 apt 安装的 OpenCV 和 cv_bridge 是按它编译的，遇到更新的大版本会导入失败。在这个范围内选不出来，并且工程自己或者最后选中的某个包写明要更新的大版本，才会换成新的。下载失败、文件损坏，或者只是离线目录里没有合适的 NumPy，都直接报错。其他编译过的包是否兼容，要实际运行才知道。
- **以前的工程**。0.2.58 及更早版本装好的环境、锁和部署版本都还能用，节点照旧只用系统里的包。启动确认框会写 `Starts without the packages of this project`。要用上这些包，打开 **Compare Projects → Environment**，选择 **Check for updates → Apply update**，再部署一次。没有锁的工程，在启动时确认安装即可。已经安装的后台服务要更新一次才会改变。
- **模板里的 setuptools**。`ros2 pkg create` 生成的 `setup.py` 都有 `install_requires=['setuptools']`。它只在构建时用到，导入工程和适配检查都不会把它当成要安装的包。写了版本号时仍会记进清单。

0.2.58 及更早版本的扩展读不了这种新锁，也不能管理用它部署的工程。要退回旧版扩展，先在新版里把工程回滚到以前的版本或者卸载，再恢复原来的 `jetanvil.lock`。回滚以后旧版能照常启动，但新的环境和发布记录还留在设备上，旧版卸载整个工程时会提示 `Python environment changed or cannot be verified`。要清理它们，换回 0.2.59 或更新的版本。

## 运行版本与故障排查

接口绑定描述消息契约。`runtime.ros2.provider` 决定运行时加载的代码，两项需要分别配置。提供方不必正在运行。若还要求按顺序启动两个常驻服务，另行配置[服务编排](orchestration.md)。

Runner 在启动前复核工程 UUID、环境、目录、发布 ID、文件摘要和 ament 索引。它按本工程安装树、显式提供方、系统 ROS 的顺序构造 `AMENT_PREFIX_PATH`、`COLCON_PREFIX_PATH`、`CMAKE_PREFIX_PATH`、库和 Python 查找路径。应用、Python 调试、远程终端和后台服务使用同样的规则。无需手动执行 `source setup.bash`。不要在 `runtime.env` 中覆盖这些受管变量。

- **Not verified**。先检查工作区当前 Profile、发行版和 SSH 目标。部署提供方并刷新 **Compare Projects**。如果已发布文件被改动，核对差异并修复后重新验证。
- **更换接口版本**。预览并部署提供方，刷新后确认新版本，再重启客户端。运行中的会话继续引用原路径。安装服务时固定提供方版本，服务重启仍使用原版本。更换时先停止并更新服务，再启动。服务需要可验证的纯源码或已锁定发布版本。
- **找不到包或原生库**。检查终端中 `ros2 pkg prefix <包名>` 的结果、目标机上的系统依赖、Python 版本和原生架构。包的特殊启动脚本、DDS 网络与实际外设需另行验收。

## 工作站验收

准备桌面版 VS Code、系统 OpenSSH 客户端、`python3-paramiko` 和上文的工具链。测试在临时 VS Code 配置里安装 VSIX，使用工作站上的回环 SSH。

```sh
npm run vsix
npm run vscode:ros2
```

默认使用公开示例。可改用 `npm run vscode:ros2 -- /path/to/python-client /path/to/ros-workspace`。第一个目录需能生成 wheel，第二个目录需有至少两个存在依赖关系的包并提供可生成原生类型支持的 `.msg`。**请仅使用可信工程，测试会执行副本中的 Python 打包代码、CMake 和 colcon 构建脚本。**

验收检查两个发布目录中的文件和摘要，在副本中使用临时诊断入口并发导入、序列化和反序列化同一消息，通过 VS Code 终端核对提供方路径。测试还会在临时发布目录引入额外文件，确认提供方验证失效时阻止新启动，恢复后重新核对。最后启动一个测试用的 `ament_python` 节点，确认它用工程环境里的测试包启动，锁定版本前后各一次。诊断入口不运行原应用、不安装业务依赖。此流程仅验证本机回环、构建和运行环境，未覆盖 Jetson、DDS 跨机通信和外设。
