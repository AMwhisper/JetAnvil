# 开发与测试

[English](development.en.md) · [返回 README](../README.zh-CN.md) · [操作手册](guide.md) · [进度报告](progress.md)

源码结构、命令行工具、Registry 快照和测试方法都在这里。只使用扩展时不需要读这一页。

## 架构

[VS Code 扩展](../apps/vscode)与命令行示例共用 [TypeScript Core](../packages/core/src/index.ts) 的配置、工作区和依赖分析逻辑。

- [Python Registry](../python/registry) 整理软件包、版本和文件证据，生成可离线核验的[快照](../data/snapshots/registry-v2-jetpack-6.2.1.json)。
- [Discovery](../packages/discovery/src/index.ts) 在工作区宿主机静态收集工程证据，生成配置草案和文件清单。[fit.ts](../packages/discovery/src/fit.ts) 对照电脑和设备，给出适配检查的结果，[python-packages.ts](../packages/core/src/python-packages.ts) 按设备的 Python 和架构求解包版本。
- [Core](../packages/core/src/index.ts) 展开环境配置，将所需能力（Capability）匹配到具体实现（Provider），求解依赖并预览任务。
- [Controller](../packages/controller/src/index.ts) 管理文件传输和任务调度，为每个[交互终端](../packages/controller/src/process.ts)和[原生调试会话](../packages/controller/src/debug.ts)建立独立 SSH 连接。[python-setup.ts](../packages/controller/src/python-setup.ts) 按 PyPI 的索引为一次确认选出要装的文件，扩展里的 [setup-run.ts](../apps/vscode/src/setup-run.ts) 记下进行到哪一步，中断后据此补完或清掉。
- [Runner](../python/runner/runner.py) 在目标端按需启动，探测设备、校验发布文件、启动伪终端或调试适配器并回收会话子进程。确认安装服务时，它会为 systemd 用户管理器保存独立启动器和固定版本信息。
- [可视化本机协议 v1](../contracts/visualization/v1/README.zh-CN.md) 定义发布端与子进程的通信规则，附共享测试向量。[Python 可视化预览版](../python/visualization/README.zh-CN.md)可部署到工程目录。

## 从源码打包

在仓库根目录使用 Node.js 24 或 26：

```sh
npm ci
npm run vsix
code --install-extension ./dist/jetanvil-0.2.60.vsix
```

构建前会核对[扩展内 SDK 的文件摘要](../apps/vscode/sdk/0.2.56.json)。修改 SDK、共享网页资源或[短示例](../examples/visualization/minimal/)后，先更新生成文件，再给 [visualization-sdk.mjs](../apps/vscode/visualization-sdk.mjs) 中的快照指定新文件名，执行 `node apps/vscode/visualization-sdk.mjs --snapshot`。保留旧快照，核对后提交新清单。

安装包和它的 SHA-256 文件在 `dist/`，这个目录不进 Git。

## 命令行检查

### 在本机检查两个工程

在 Ubuntu 工作站的仓库根目录使用 Node.js 24 或 26。首次安装开发依赖需要网络或本地缓存，之后可以离线试用。静态提取 Python 和 ROS 2 元数据需要系统 `/usr/bin/python3` 3.10+。无需安装 ROS 2、连接 Jetson 或准备模型。

```sh
npm ci
npm run --silent inspect
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml --profile release
npm run --silent inspect -- --discover examples/workspace/dashboard
```

[示例工作区](../examples/workspace/jetanvil.workspace.yaml)包含 [Python 仪表盘](../examples/workspace/dashboard/jetanvil.yaml)和 [ROS 2 接口工程](../examples/workspace/metrics/jetanvil.yaml)。默认 `development` 组合会选中仪表盘的 2 个文件和接口工程的 3 个文件。切换到 `release` 后，仪表盘改用 `orin-nano-release`，接口工程仍用 `default`。最后一条命令显示导入预览，保留原配置。

在 JSON 中查看 `bindings` 和 `dependencies`。`dashboard.metric` 的 `resolved` 表示已匹配 `metrics.metric`。两个工程对 `packaging` 的版本要求互斥，`Isolated` 表示可分别管理。上述命令只在本机检查，不创建虚拟环境、不安装依赖，也不上传文件。详见[工作区与文件筛选](core/workspace.md)和[依赖锁定与隔离](core/lock.md)。

这两个工程用于演示接口和依赖检查，没有配置应用入口。要用 **Run Project** 和 **Debug with pdb**，请打开 [clock 和 counter 工作区](../examples/processes/jetanvil.workspace.yaml)。也可先在本机运行 `npm run --silent inspect -- --workspace examples/processes/jetanvil.workspace.yaml`，确认两个成员各选中一个 `main.py`。

### 普通软件工程无需模型

假设你在开发一个使用 CUDA 运行库的命令行工具。[原有 v1 示例](../examples/cuda-tool/jetanvil.yaml)只声明目标平台和所需能力。[v2 示例](../examples/cuda-tool-v2/jetanvil.yaml)增加了持久工程 UUID 和适配器。两种格式均受支持。

```yaml
version: 1
project:
  name: cuda-tool
target:
  hardware: jetson-orin-nano-series
  jetpack: "6.2.1"
  l4t: "36.4.4"
capabilities:
  run: [cuda.runtime]
```

安装开发依赖后，先检查 v2 工程，再使用原有 v1 命令查看任务和选择依据。

```sh
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml
npm run plan -- --project examples/cuda-tool/jetanvil.yaml --task prepare
npm run demo -- --project examples/cuda-tool/jetanvil.yaml --why cuda-cudart-12-6
```

`npm run plan` 会列出 `configure` 和 `prepare` 两步。使用自带的 JetPack 6.2.1 快照和空包清单时，计划新增 36 个包。`--why` 可以追溯其中一个包的选择依据。

> `run:cuda.runtime` → `provider:nvidia:cudart` → `cuda-cudart-12-6=12.6.68-1`

仅声明能力的工程可检查配置和预览依赖。若要运行应用，请先准备可在目标机运行的文件，在 v2 工程中配置文件选择规则，再按[多文件部署指南](vscode/projects.md)和[远程终端与进程管理指南](vscode/processes.md)操作。

## YOLOv8 依赖规划示例

### 试跑 YOLOv8 ONNX 示例

在仓库根目录使用 Node 24 或 26。安装开发依赖后，示例可以完全离线运行。

```sh
npm ci
npm run plan -- --all
npm run plan -- --task build
npm run plan -- --all --scenario repeat --task run --task verify
npm run demo
npm run demo -- --env orin-nano-release --show-config
npm run demo -- --env orin-nano-dev --why libnvinfer-bin
npm run demo -- --project examples/yolov8-tensorrt/single/jetanvil.yaml
npm run demo -- --why libnvinfer-lean10
npm run demo -- --plugins --why libnvinfer-plugin10
node examples/yolov8-tensorrt/resolve.ts --json
```

假设 Orin Nano 8GB 原生运行预编译 C++ 推理程序，开发环境通过 `trtexec` 从 ONNX 构建，偏好 FP16。发布环境复用兼容 Engine。默认从空包清单出发，开发需要 45 个包，发布需要 39 个包。在发布依赖已装齐的清单上，开发只新增 6 个包，再次发布新增 0 个。数字包含基础系统和 BSP 依赖，真机结果取决于现有清单与模型。详见 [Core API、自定义清单与求解边界](core/resolver.md)。

### 预览任务

`npm run plan` 默认预览开发环境的 `deploy`。用 `--task` 单独选择 configure、prepare、build、deploy、run 或 verify，可以重复指定。单独构建只需 41 个包。部署会补齐运行依赖，验证和运行各自依赖部署。发布环境没有构建节点，缺少兼容 Engine 时停止。

使用 `--scenario after-release` 模拟设备已有发布依赖，`repeat` 模拟此前已成功部署且文件仍然匹配，`model-changed` 模拟更换 ONNX 后的重建和发布阻塞。默认示例使用模拟摘要，全程只读。支持用 `--device` 和显式文件输入自己的观测。详见[任务图、指纹与预览示例](core/lifecycle.md)。

### 配置项目

可以从[单环境简写](../examples/yolov8-tensorrt/single/jetanvil.yaml)开始。需要区分开发与发布时，使用[多环境配置](../examples/yolov8-tensorrt/jetanvil.yaml)，把共用的目标、模型和推理参数放在 `defaults`。环境通过 `extends` 继承另一个环境，标量按字段覆盖，数组整体替换。Core 在合并后推导能力，`engine: existing` 要求已有兼容引擎。

`--project` 指定文件，`--env` 选择环境，`--all` 分别求解全部环境，`--show-config` 只查看展开结果和字段来源。省略项目文件且不指定环境时，示例仍演示 P2.4 的四种清单组合。[配置参考](core/project.md)给出优先级、诊断和验证方式。模型路径仅用于描述项目，示例不附带模型文件。

### 与 P2.3 对照

以下 Python 3.10+ 命令独立追溯证据并在 Ubuntu 上运行隔离的 APT 模拟。无需 Jetson、联网或安装目标包。

```sh
python3 examples/yolov8-tensorrt/trace.py
python3 examples/yolov8-tensorrt/trace.py --simulate
python3 examples/yolov8-tensorrt/trace.py --simulate --plugins
```

P2.3 的 579 个 DEB 候选和 8 组能力映射均保留在原快照中。详见[证据链与静态检查复现](registry/enrichment-6.2.1.md)。

## 重建和核对快照

以下命令在仓库根目录执行。生成、增强版语义校验和全量测试需要与系统 Python 匹配的 `python3-apt`。假设 Ubuntu 已安装 `python3-venv` 和 `python3-pip`。首次安装开发依赖需要联网或本地包缓存。

```sh
/usr/bin/python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install './python/registry[test]'
baseline=data/baseline/registry-0.1
.venv/bin/jetanvil-registry migrate "$baseline/registry.json" \
  --expect "$baseline/expected.json" --check data/snapshots/registry-v2.json
.venv/bin/jetanvil-registry validate data/snapshots/registry-v2.json \
  --source "source:jetanvil:registry-0.1=$baseline/registry.json"
.venv/bin/jetanvil-registry enrich data/snapshots/registry-v2.json \
  --profile data/enrichment/jetpack-6.2.1 \
  --check data/snapshots/registry-v2-jetpack-6.2.1.json
```

安装完成后，最后三条命令只读。`migrate --check` 比对 P2.1 冻结指标和 P2.2 输出字节，预期包含 112 行、114 条证据、181 条关系和一条已知的 Wheel 部分解析警告。`validate` 检查图与证据。`enrich --check` 离线重放 P2.3 采集记录和能力目录，核对 1,890 个依赖组和增强快照的全部字节。要写出迁移快照，使用以下命令。

```sh
.venv/bin/jetanvil-registry migrate data/baseline/registry-0.1/registry.json \
  --expect data/baseline/registry-0.1/expected.json \
  --out data/snapshots/registry-v2.json
```

`--out` 只在验证成功后写入新文件或原子替换具有相同父快照的 v2 文件。结果相同时保留原文件。增强命令禁止覆盖父快照。对不同的 0.1 输入，另选输出路径并省略仅针对冻结基线的 `--expect`。详细边界见[生成与验收记录](registry/migration-0.1.md)。

只检查结构或校验 P2.2 时可以创建普通隔离环境，安装 `./python/registry`。已安装系统 pip 但缺少 venv 的 pip 引导文件时，第一条命令可加 `--without-pip`，保留 `--system-site-packages`。修改 Python 源码或契约后，重新安装即可更新命令行程序。pytest 直接测试工作区源码。

- `validate` 默认检查结构、ID、图中引用、证据和快照身份。`--source` 可重复绑定不同来源的本地原件，核对原件 SHA-256 和 JSON Pointer 原值。对 0.1 还核对对应上游 URL 和摘要。非 JSON 材料只校验字节摘要。
- `--structure-only` 可单独检查结构，不能与 `--source` 同用。输出区分检查层级和绑定的原件数。成功退出码 0，校验不通过为 1，校验命令的读取、JSON 解析或用法错误为 2。同坐标异内容会报告警告并保留两者。
- 校验器不会下载材料、执行厂商命令、重跑采集器或改写快照。图通过校验并不保证原始声明真实或依赖可解。迁移时使用系统 Debian 解析器构建依赖分组，集成测试再逐项反向核对。

## 运行测试

TypeScript 工作区支持 Node 24 和 26，默认版本见 .nvmrc。Python 全量测试还使用系统的 `dpkg-deb`、`readelf` 和 `apt-get`。用 npm 锁文件安装依赖，运行共享样本、类型检查和基准回归。

```sh
npm ci
npm run typecheck
npm test
python3 tools/debian_facts.py data/snapshots/registry-v2-jetpack-6.2.1.json \
  --check examples/yolov8-tensorrt/debian-facts.json
.venv/bin/python -m pytest -q -n auto
(cd data/baseline/registry-0.1 && sha256sum -c SHA256SUMS)
```

C++ 看板测试还需要 CMake 和 `libjsoncpp-dev`。修改四份页面原件后，用 `npm run generate` 同步[内嵌资源](../cpp/visualization/src/assets.generated.hpp)。Python 看板和跨语言图像测试需要 `python3-numpy` 和 `python3-opencv`。图片测试需要 `python3-pil`，视频测试需要包含 `ffprobe` 的 `ffmpeg` 包。原生进程测试与 YOLOv8 后处理测试还需 `cc` 和支持 C++17 的 `g++`。

`-n auto` 按处理器数量并行运行 Python 测试。没有 python3-apt 时可以单独运行 `.venv/bin/python -m pytest -q python/registry/tests tests/integration/test_mapping.py`。此时个别 Debian 单元测试会跳过。全量集成测试要求 Debian 解析器，缺少它会明确失败。运行 pytest 时请确认 PATH 中使用受支持的 Node，缺少 Node 24+ 时会跳过跨语言对照。

[Registry v2](../contracts/registry/v2.schema.json) 定义快照结构。项目配置支持 [Project v1](../contracts/project/v1.schema.json) 和 [Project v2](../contracts/project/v2.schema.json)。[Workspace v1](../contracts/workspace/v1.schema.json)、[Local Settings v1](../contracts/local/v1.schema.json) 和 [Lock v1](../contracts/lock/v1.schema.json) 各自维护版本。修改契约后运行 `npm run generate`，再运行以上测试。`npm test` 会检查生成类型是否过期。[TypeScript 验证器](../packages/contracts/src/index.ts)接受已解码对象，返回带类型的数据或带路径的错误。Registry 发布前还需 Python 的图语义检查。

## 验收安装版扩展

在 Ubuntu 上准备桌面版 VS Code、OpenSSH 客户端和系统 Python 的 `python3-paramiko`。从仓库根目录执行 `npm run vsix`，再按需要选一项测试。进程、服务和 ROS 2 验收还需系统 Python 的 `venv` 模块和 `python3-pip`。每项测试都会在独立的临时 VS Code 配置中安装 VSIX，无需开启系统 sshd 或连接 Jetson。

`npm run vscode:suites` 依次运行下表的全部测试，不显示窗口，也不需要图形桌面。加 `-- --jobs 2` 同时运行两个，加 `-- editor` 只运行一组，`-- --help` 列出各组。

用 `LINKED=1 npm run --silent vscode:suites -- run debug web check` 通过软链接打开临时工作区，验证保存、启动、断点和文件通知。省略 `LINKED=1` 即可对照真实路径的结果。

单独运行下表中的一条命令时，会在桌面上打开一个 VS Code 窗口。并行运行时建议不超过三个，Linux 常见的 128 个 inotify 实例上限会让更多窗口收不到文件变更事件。调试套件需要 LLDB，可用 `JETANVIL_TEST_LLDB` 指定未安装到系统的版本，见[调试指南](vscode/debug.md)。

运行 `npm run vscode:smoke` 可在无需 SSH 的情况下检查 v1 与 v2 侧栏，以及切换 Profile、工程和环境时源码标签、选区与光标是否保留。下列回环测试使用本机临时 SSH 服务。

| 命令 | 验收内容 |
| --- | --- |
| `npm run vscode:workspace-rollback` | 用两个临时 systemd 用户服务验证检查点、重连、版本变更拦截、启动失败后的恢复和源码与 Python 环境联合回滚 |
| `npm run vscode:debug` | 构建 C++ 探针，验证断点跳转到本机 Python 源码、双工程同时命中断点、单步、局部变量、独立重启与停止、调试器回收 |
| `npm run vscode:registry` | 核对 Ubuntu 架构、模拟 6.0 GA 和 6.2.1，验证冲突、证据缺失、预览后换版和双工程部署 |
| `npm run vscode:apt` | 在[临时 APT 根目录](vscode/apt.md#工作站验收)检查共享约束、只读保护、过期计划、间接包安装和部署前自动准备。需普通用户和 `dpkg-dev` |
| `npm run vscode:apt-check` | 只读核对工作站已安装的 Python 3、ROS 2 Humble 的 rclpy 和 geometry_msgs，验证两个工程独立发布 |
| `npm run vscode:ros2` | [ROS 2 Humble 验收](vscode/ros2.md#工作站验收)，验证多包排序、colcon、两个工程的部署、并发消息编解码、终端路径与接口变更保护，以及 Python 节点用工程环境启动 |
| `npm run vscode:builds` | 在 Ubuntu 构建 wheel、原生 ELF 和自定义 ZIP，验证分工程部署、摘要、切换环境、重复预览与过期构建拦截 |
| `npm run vscode:remote-files` | 验证侧栏文件与端口入口、两个工程的远程浏览、分块传输、同名保护、OpenSSH 回环转发、端口占用、通道拒绝与断线清理 |
| `npm run vscode:check` | 用模拟的 Jetson 和内存中的包索引走完适配检查。检查生成并保存 `requirements.txt`、SDK 从缺失到装好、写入 `jetanvil.yaml`、清单变化后的提示和取消，这些步骤都不写设备。随后部署再卸载，确认会重新推荐检查。最后用两个测试包走完一次确认：取消、下载时断线、换预设、安装启动、沿用环境，以及中途出现后台服务 |
| `npm run vscode:run` | 反复修改、部署和重启同一个工程。检查自动比较不写设备、一次确认完成更新、新文件核对后才停旧程序、参数预设、启动失败后退回、取消上传和一次 SSH 登录 |
| `npm run vscode:visualization` | 生成两个公开的 Python 可视化工程，通过回环 SSH 部署，检查子进程监听归属、帧号传递、单独停止与端口回收 |
| `npm run vscode:web` | 两个工程各自提供页面，验证编辑器入口启动、监听进程归属、单独关闭与恢复转发、切换 Profile、Run Deployed Release 和断线清理 |
| `npm run vscode:diagnostics` | 用两个临时 systemd 用户服务验证 HTTP 200 业务异常、告警确认、后台轮询、断线时心跳超时、独立重启和重连后的诊断时间线 |
| `npm run vscode:orchestration` | 使用两个临时 systemd 用户服务验证 TCP 就绪、进程存活、依赖顺序、断开 SSH 后的故障恢复、日志和逆序停止。需要可用的用户管理器及本机空闲端口 |
| `npm run vscode:services` | 在真实 systemd 用户管理器中创建、启用并清理两个临时诊断服务。验证自启动链接、崩溃恢复、日志隔离、固定版本、重连及卸载。需要可用的用户管理器，不修改 lingering、不重启工作站 |
| `npm run vscode:processes` | 检查连接、部署、打开终端和启停时的源码与选区保留，以及部署历史、联合回滚、变更拦截、显式重启、离线安装互斥版本、锁定直接与传递依赖、更新与回滚、失败保护、环境变更检测、双工程并行、主机监控与暂停恢复、空闲采样、运行与部署版本对照、日志固定与隔离、远端文件变更检测、独立终端与重启、Python 断点与单步、断连清理和重连 |
| `npm run vscode:projects` | 托管目录与自定义目录、发布详情输入、独立编号、增量发布、摘要校验和重连 |
| `npm run vscode:ssh-smoke` | SSH 主机密钥检查、设备探测、v1 模拟构建和图片推理、工作区回归。先运行 `npm run vscode:build`，并准备 `ffmpeg` 和 `python3-pil` |

除 `vscode:ssh-smoke` 外，表中的命令可在末尾添加 `-- /path/to/project-a /path/to/project-b`，改用两个可信工程的临时副本。**`vscode:ros2` 会执行第一个工程的 Python 打包代码和第二个工作区的 colcon 构建脚本**，随后只启动临时诊断入口。**`vscode:builds` 会执行第一个工程的 Python 打包代码和第二个工程的 CMake 规则**，请先检查[工具链和目录要求](vscode/builds.md#工作站验收)。应用诊断和编排测试运行[两个诊断进程](../apps/vscode/test/host/orchestration-probe.py)。单服务测试使用[服务探针](../apps/vscode/test/host/service-probe.py)。进程测试运行[诊断脚本](../apps/vscode/test/host/probe.py)，只对原工程的 Python 文件做编译检查。调试测试用[固定的 Python 与 C++ 探针](../examples/debug)验证本地源码映射。要验证真实入口及外设，请在目标环境另行运行应用。

## 自动测试与发布

[Tests](../.github/workflows/test.yml) 在每次推送到 `main` 和每个 pull request 时运行。每周一还会用最新的 VS Code 再跑一次。有测试被跳过也算失败。

| 任务 | 内容 |
| --- | --- |
| TypeScript | Node 24 和 26，类型检查、契约和单元测试 |
| Python | Ubuntu 22.04 和 24.04 的 x64 与 ARM64，对应 JetPack 6 和 7 的系统 |
| VSIX | 打包。安装包可以在运行页面的 Artifacts 下载 |
| VS Code | 在全新的 Ubuntu 上安装这个包，运行上表的全部窗口测试。另用 1.150 检查支持的最低版本 |

发布一个版本：

1. 更新 `apps/vscode/package.json` 的版本号，运行 `npm install --package-lock-only`，并在两份进度报告的“最近几版”写好说明。
2. 推送到 `main`，等 Tests 通过。
3. 推送与版本号相同的标签，例如 `git tag v0.2.49 && git push origin v0.2.49`。

[Release](../.github/workflows/release.yml) 会核对标签、版本号和说明，把全部测试重新运行一遍，然后将通过测试的那个 VSIX 发布到 [Releases](https://github.com/AMwhisper/JetAnvil/releases)。

## 阅读顺序

[VS Code 扩展使用指南（英文）](../apps/vscode/README.md)覆盖安装版的主要操作。各阶段文档记录了当时的实现，安装时以 README 的版本号为准。

| 入口 | 内容 |
| --- | --- |
| [工作区与模块边界](decisions/0001-boundaries.md) | Registry、Core、Controller、Runner 的分工和后续 MVP |
| [快照与身份](decisions/0002-snapshot.md) · [证据与求解](decisions/0003-evidence.md) | 已采纳的设计决策 |
| [数据字典](registry/v2.md) | 字段、语义 ID、关系、选择器及摘要算法 |
| [0.1 映射基准](registry/migration-0.1.md) | 三张来源表的映射、已知缺口和验收案例 |
| [P2.3 验收说明](registry/enrichment-6.2.1.md) · [增强程序](../python/registry/src/jetanvil_registry/enrichment) | APT 索引、实查文件、Provider 目录和两种环境的模拟 |
| [P2.4 求解说明](core/resolver.md) · [Core](../packages/core) · [原始基准](../examples/yolov8-tensorrt/project.ts) | 能力查询、设备清单、最小增量、选择原因与独立对照 |
| [P2.5 配置说明](core/project.md) · [示例配置](../examples/yolov8-tensorrt/jetanvil.yaml) | 单环境、多环境、继承覆盖与能力推导 |
| [P2.6 生命周期](core/lifecycle.md) · [预览入口](../examples/yolov8-tensorrt/lifecycle.ts) | 任务依赖、分阶段求解、构建与部署指纹、跳过和阻塞原因 |
| [P2.7 可视化工作区](vscode/workspace.md) · [扩展工程](../apps/vscode) | 离线安装、环境切换、任务计划、依赖分析、配置定位、宿主验收 |
| [P2.8 本地演练](vscode/execution.md) · [Controller](../packages/controller) | 英文界面、进程调度、日志、取消、任务跳过和失败处理 |
| [P2.9 设备发现](vscode/discovery.md) · [Runner](../python/runner/runner.py) | 本机只读探测、设备匹配、Provider 文件校验、两套环境的依赖求解 |
| [P2.10 SSH 与远程工作区](vscode/ssh.md) · [SSH 连接](../packages/controller/src/ssh.ts) | 连接管理、远程探测、双环境配置同步和 SSH 回环验收 |
| [P2.11 产物同步](vscode/artifacts.md) · [FileTransport](../packages/controller/src/transport.ts) | 文件选择、增量计划、分块上传、SHA-256 校验和远程清单提交 |
| [P2.12 远程构建](vscode/engine.md) · [Engine 任务](../packages/controller/src/engine.ts) | SSH 实时日志、取消、TensorRT FP16 构建、产物校验与跨环境复用 |
| [P2.13 部署与推理](vscode/deployment.md) · [Deployment 任务](../packages/controller/src/deployment.ts) | 兼容性检查、应用与 Engine 成对部署、单帧推理、结果校验 |
| [P2.14 图片推理与可视化](vscode/images.md) · [原生程序](../examples/yolov8-tensorrt/native/main.cpp) | 图片预览与传输、交互检测框、类别与置信度、延迟和估算 FPS |
| [P2.15 视频推理与实时监控](vscode/video.md) · [视频样例](../examples/yolov8-tensorrt/videos/coffee-pan.mp4) | 连续帧、实时检测画面、端到端 FPS、主机 GPU、内存和温度 |
| [P2.16 摄像头与 RTSP 实时流](vscode/live.md) | 目标主机采集、最新帧预览、限帧、重连和运行记录校验 |
| [P2.17 工程与工作区](core/workspace.md) · [离线检查入口](../examples/workspace/inspect.ts) | 导入预览、v1 兼容、文件筛选、Profile、设备槽位与共享接口 |
| [P2.17 锁文件与隔离](core/lock.md) | 依赖冲突、环境指纹、锁文件生成与校验、更新和回滚预览 |
| [P2.18 多文件工程部署](vscode/projects.md) | SSH 增量同步、自定义目录和按工程与环境独立发布 |
| [P2.19 远程终端与进程管理](vscode/processes.md) | 工程终端、启动与停止、手动重启、Python 调试与多工程回环验收 |
| [P2.20 多工程对照与发布审查](vscode/explorer.md) | 同一主机上的多工程视图、发布完整性、运行版本、项目日志与终端切换 |
| [P2.23 Python 依赖锁定与环境回滚](vscode/python-lock.md) | 版本与摘要、冻结策略、差异预览、独立更新、离线回滚及故障处理 |
| [0.2.35 真机验收](vscode/orin-super-acceptance.md) · [模型准备工具](../examples/yolov8-tensorrt/native/prepare_yolov8n.py) | 设备证据、显式 FP16、双环境构建与推理、临时用户会话 |
| [0.2.34 工作区编排](vscode/workspace-rollback.md) · [双服务示例](../examples/orchestration/jetanvil.workspace.yaml) | 健康检查点、版本对照、联合回滚与失败恢复 |
| [0.2.33 原生远程调试](vscode/debug.md) · [双工程示例](../examples/debug/jetanvil.workspace.yaml) | SSH 调试通道、源码映射、并发会话和故障排查 |
| [0.2.32 JetPack 兼容性](vscode/jetpack.md) · [数据来源](registry/compatibility.md) | 设备匹配、跨工程版本约束与离线复现 |
| [0.2.31 原生依赖管理](vscode/apt.md) | APT 版本合并、模拟、新增包安装、冲突保护和验收 |
| [0.2.30 ROS 2 工作区](vscode/ros2.md) | 工作区识别、包排序、colcon 合并安装、共享接口、运行环境与验收 |
| [0.2.29 通用构建系统](vscode/builds.md) | Python wheel、CMake 安装、自定义产物选择、架构核对和部署 |
| [0.2.28 远程文件与端口转发](vscode/remote-files.md) | 文件目录、上传下载、SSH 本机转发和故障排查 |
| [0.2.27 应用健康检查与故障诊断](vscode/diagnostics.md) | HTTP 与心跳检查、告警确认、故障模拟、离线恢复和旧服务升级 |
| [0.2.26 服务编排与健康检查](vscode/orchestration.md) | 依赖声明、就绪判断、组操作、断线恢复和故障排查 |
| [P2.25 后台服务与持久运行](vscode/services.md) | 用户服务、开机自启动、崩溃恢复、断线重连和持久化日志 |
| [P2.24 部署版本与联合回滚](vscode/releases.md) | 版本标识、历史记录、源码与依赖联合回滚、重启和故障处理 |
| [P2.22 依赖管理与环境隔离](vscode/environments.md) | 版本冲突、离线 wheel、按工程创建 Python 虚拟环境、启动前检查与故障排查 |
| [P2.21 设备实时监控](vscode/monitoring.md) | 独立 SSH 采集、传感器来源、实时趋势、暂停与恢复、Ubuntu 和 Jetson 验收 |
| [共享样本](../fixtures/registry/README.md) | 原始数据摘录、虚构验证记录、反例 |
| [Python 迁移程序](../python/registry/src/jetanvil_registry/migration) · [TypeScript contracts](../packages/contracts) | 从原始字节生成和校验，跨语言复算快照身份 |

## 保留的原型

[基线目录](../data/baseline/registry-0.1) 保存 ZIP 中原始的 registry.json、registry.py 和 README.md。根目录的 registry.json、registry.py 也保留原字节。旧采集器默认会覆盖当前目录的 registry.json，请勿在基线目录运行它。需要重新采集时请按[原说明](../data/baseline/registry-0.1/README.md)通过 `--out` 另存新文件。

原型和 P2.2 的 APT 数据只覆盖 r36.4 common 的部分包。P2.3 收录 4 份经签名元数据核验的索引子集。候选覆盖和离线模拟都不能证明真机可以安装和运行。
