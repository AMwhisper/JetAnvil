# 0.2.29 · 通用构建系统

对应[路线 P2.27](../../README.md#开发路线)。Project v2 可以按环境选择一个构建适配器。在 **Project build** 查看构建命令、实时日志和生成文件，然后在 **Project deployment** 把选定源码和产物发布为同一版本。没有 `build` 声明或使用 `system: none` 时，可以直接预览并部署源码。

## 先试两个工程

打开受信任的 Linux 工作区，使用 **JetAnvil: Open JetAnvil Workspace** 选择 [build-lab](../../examples/builds/jetanvil.workspace.yaml)。在扩展宿主机准备 Python 3、pip、setuptools、wheel、CMake 3.15 或更新版本、Make 和 C++ 编译器。构建可以在连接 SSH 前完成。

| Profile | 成员与环境 | 操作 | 发布后的文件 |
| --- | --- | --- | --- |
| `development` | [reporter / dev](../../examples/builds/reporter/jetanvil.yaml) | Python 打包 | `current/wheels/*.whl` |
| `development` | [native / dev](../../examples/builds/native/jetanvil.yaml) | 编译并安装 C++ 示例 | `current/artifacts/bin/status` |
| `archive` | [native / archive](../../examples/builds/native/package_sources.py) | 运行源码归档脚本 | `current/artifacts/sources.zip` |

1. 选择成员，保存工程和工作区文件。核对 **File preview**、**Project build**、工程内构建脚本和工具链。选择 **Build Project** 并确认。导入项目、打开页面和连接 SSH 都不会启动构建。
2. 在 **Build log** 追踪进度，点 **Open Output** 查看更多日志，或用 **Cancel build** 中止。成功后核对 **Build artifacts** 每个文件的大小和 SHA-256，展开 **Fingerprint** 查看本次构建指纹。
3. 在 **Connect via SSH** 连接已验证的 Linux 主机，使用 **Preview changes** 核对要上传、复用或移出的文件。选择 **Deploy Files** 并确认目标。重复预览应显示 **Up to date**。选择 **Device Explorer → Remote files → Current release** 可以浏览实际文件。
4. 为另一个成员重复以上步骤。切换 Profile 时，工程和环境各自拥有一份构建结果及部署目录。切回已有构建时仍须重新预览后才能部署。发布新版本不会重启服务或进程。

**仅构建可信项目。** 本地构建使用扩展宿主机账号，设备构建使用 SSH 登录账号。临时源码副本可以避免常见构建过程污染原目录，脚本仍能访问账号可读写的文件和网络。请检查脚本、环境变量和外部依赖。不要把凭据写入工程清单、参数、日志或待发布文件。

## 在 ARM64 设备上构建

从 0.2.41 开始，`python`、`cmake`、`custom` 和 [`colcon`](ros2.md) 都可以通过 SSH 在 Linux ARM64 设备上执行。例如，从 amd64 工作站为 Orin Nano 编译上面的 `native` 示例时，可在 `environments.dev` 下合并以下字段，保留原有的 `build.system`、`source` 和其他选项。

```yaml
target:
  architecture: arm64
build:
  location: target
```

1. 在设备上准备 `/usr/bin/python3` 和所选工具链，给设备的 `/tmp` 和扩展宿主机都留出暂存空间。保存配置并选择 **Connect via SSH**。核对 **Project build → Build location** 中的主机，建议使用普通 SSH 账号。
2. 核对 **File preview** 和命令后确认 **Build Project**。如果在 `dependencies.build` 中声明了 [APT 包](apt.md)，扩展会先检查设备上的版本。缺包且允许变更时，安装需要单独确认。设备端构建程序检查实际架构，通过后才接收选中的输入并在私有的 `/tmp/jetanvil-build-*` 目录中执行。
3. 输入和返回的产物分别校验 SHA-256，每个方向合计最多 8 GiB。输出树最多 2,000 个文件，不能包含符号链接、硬链接或特殊文件。扩展将产物与原始源码暂存在扩展宿主机。核对 **Build artifacts** 后，再执行 **Preview changes → Deploy Files**。单独构建不会切换设备上的发布版本。

**升级旧工程时请检查 `build.location`。** 原来用 `target` 仅发布源码的工程现在需要先构建成功。仍需直接发布源码时，请省略 `build` 或设置 `build.system: none`。

## 配置方法

以下片段可以放在单环境的 `jetanvil.yaml` 根节点，也可放在多环境的 `defaults` 或 `environments.<name>`。对象按键合并，数组整体替换。修改适配器时，把专用字段放在各自的环境中，避免继承不适用的选项。工程级 `adapters` 记录项目类型，实际执行计划由环境级 `build.system` 决定。

### Python

```yaml
build:
  system: python
  directory: wheels
  env:
    PATH: /usr/bin:/bin
```

在具有 `pyproject.toml` 或 `setup.py` 的目录运行 `python3 -m pip wheel`，使用 `--no-deps --no-build-isolation --no-index --disable-pip-version-check`。请预先安装项目需要的打包后端。可以用 `build.source` 选择子包。wheel 是否包含模型和配置文件取决于 Python 包的元数据，发布前请检查包内容。通过 `files` 选中的模型也会按部署布局独立发布。部署 wheel 不会将其安装到远程虚拟环境。纯脚本可继续直接发布，运行环境参见 [Python 依赖管理](environments.md)。

### CMake

```yaml
build:
  system: cmake
  source: src/status
  profile: Release
  options:
    SHOW_VERSION: true
  outputs: [bin/status]
runtime:
  type: binary
  entry: artifacts/bin/status
```

构建依次运行配置、并行编译和 `cmake --install`。配置使用 `CMAKE_BUILD_TYPE`，编译和安装使用同名 `--config`。默认 `Release`，编译并行度为 2。`build.options` 的键值生成 `-D` 参数，布尔值转成 `ON` 或 `OFF`。构建和安装目录由扩展管理，示例中的 [install 规则](../../examples/builds/native/src/status/CMakeLists.txt)使用相对目标 `bin`。没有安装规则或安装路径写到临时前缀外，会造成产物缺失。请为工程补充相对安装规则，或用自定义适配器复制所需文件。

### 自定义命令

```yaml
build:
  system: custom
  command: [python3, package_sources.py]
  outputs: [sources.zip]
  timeoutSeconds: 120
```

命令以参数数组直接执行，第一项为可执行文件。空格、管道、重定向和变量引用按字面值传递。需要多步操作时使用受信任的脚本，在脚本里读取环境变量。可参考 [package_sources.py](../../examples/builds/native/package_sources.py)。必须列出至少一个预期文件，生成目录里未列出的文件不发布。

### 公共字段

| 字段 | 行为 |
| --- | --- |
| `location` | 默认 `local`，指 Linux VS Code 扩展宿主机。通过 Remote SSH 打开窗口时，扩展可能在远端运行。`target` 使用 JetAnvil 当前连接的 Linux ARM64 设备 |
| `source` | 相对于暂存工程根目录的工作目录，默认 `.`。`colcon` 使用此字段选择包的源码目录，默认 `src`。只复制[文件规则](projects.md#目录和文件选择)及部署文件组选中的输入，保留原始目录结构，请包含所需脚本及配置 |
| `directory` | 发布版本内的相对子目录，默认 `artifacts`。工程在设备上的根目录由 `deployment.directory` 决定 |
| `outputs` | 临时输出目录内的相对文件名列表，最多 1,024 项，不能使用 glob、隐藏路径、绝对路径或父级跳转。Python 与 CMake 省略或留空时收集全部输出 |
| `env` | 最多 128 个字符串键值，可声明编译器和工具链。默认使用宿主机 PATH 中的绝对目录，设备端默认使用 `/usr/local/bin:/usr/bin:/bin`。`colcon` 单独设置 ROS 前缀和搜索路径。构建提供临时 HOME 和 TMPDIR，不自动加载交互终端的 shell 配置 |
| `timeoutSeconds` | 单次构建总时限，包含设备构建的输入和产物传输。默认 600 秒，范围为 1 到 3,600 秒 |

扩展为构建设置 `JETANVIL_BUILD_DIR` 和 `JETANVIL_OUTPUT_DIR`，分别存放中间文件和产物。禁止在 `env` 覆盖 `JETANVIL_*`。界面中的 `@BUILD@` 和 `@OUTPUT@` 表示自动生成命令中的临时路径，自定义命令不替换这些标记。日志面板保留最近 100 行，每行最多 2,048 个字符。构建日志总量超过 1,000 行或 256 KiB 后停止记录，构建继续。

## 发布校验与排错

- **构建后输入有变化**。预览、确认上传和使用本地工程启动前，扩展重新扫描文件选择，检查原文件和暂存发布树。输入清单、内容、执行权限或产物变化时需重新构建。发布目录不能有重名或文件与目录冲突。源码和产物合计最多 2,000 个文件，清单最多 480 KiB。输出目录须使用普通文件，避免链接和特殊文件。
- **重连或重新打开 VS Code**。已构建文件仅供本次会话使用。切换成员时可以复用，替换结果或正常关闭工作区时清理临时文件。本地构建结果可跨 SSH 重连复用，设备构建结果只在当前连接有效，即使重连同一台设备也要重新构建。每次手动构建都在干净目录执行。指纹包含构建计划、选定输入映射和发布文件摘要，不追踪系统工具链版本。部署仍按文件摘要增量传输。
- **目标架构冲突**。`location: target` 与 `target.architecture: amd64` 不兼容，设备构建发现直接生成的 amd64 ELF 时也会失败。选择本地构建时，可使用 ARM64 扩展宿主机，或在 `build.options.CMAKE_TOOLCHAIN_FILE` 指定宿主机上可用的交叉工具链。扩展会比对直接生成的 amd64 和 arm64 ELF 文件与已探测的 SSH 主机架构。归档内文件、ABI、设备库版本及 GPU 兼容性需要另行验证。
- **构建失败或取消**。原部署保持不变，先检查 **Build log** 和 **Output → JetAnvil**。确认构建脚本已被选中、工具可从 PATH 找到、Python 后端可用、CMake 安装规则生成了声明的文件。移除失败原因后重新执行 **Build Project**。

## 工作站验收

在 Ubuntu 图形会话下按[安装版扩展测试说明](../../README.md#验收安装版扩展)准备 VS Code、OpenSSH 和 Paramiko。默认测试还需系统 `/usr/bin/python3` 的 pip、setuptools 和 wheel，以及 CMake、Make 和 C++ 编译器。

```sh
npm run vsix
npm run vscode:builds
```

安装版测试从两个工程的临时副本执行构建，验证连接前打包、回环 SSH 部署、文件摘要与执行权限、ZIP 完整性、原生 ELF、成员与环境切换、重复预览以及新增文件后拦截过期构建。默认使用仓库中的示例源码。

可追加 `-- /path/to/python-root /path/to/native-root`。首个工程根目录应能打包 wheel，第二个工程根目录或 `src/<name>` 下应只有一个 CMake 包，安装结果需含 ELF 文件，自定义归档步骤读取 `src/`。带 `package.xml` 的接口包使用 Ubuntu 22.04 x86_64 上现有的 ROS 2 Humble 前缀及 Python 3.10。测试会执行指定工程的打包和 CMake 代码，使用独立的 VS Code 配置和临时 SSH 服务，不启动工程应用。这个测试能验证工作站构建与文件交付，Jetson 实机执行仍需单独验收。
