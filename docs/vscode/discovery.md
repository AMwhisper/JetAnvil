# P2.9 · Device Discovery & Runner Foundation

> 本页记录 0.2.9 的本机探测基线。0.2.10 增加了 [SSH 连接和远程工作区](ssh.md)。

本阶段关注工作区实际运行在哪台机器上、已有软件能提供哪些能力、每个环境还差哪些依赖。**Device** 页同时展示观测结果与环境匹配，**Dependencies** 页解释当前环境的软件包选择。

## 安装与试用

支持 Ubuntu 桌面版 VS Code 1.150 及以上的 1.x 版本。探测使用 Linux 的 `/usr/bin/python3` 3.10+ 和系统 dpkg。内置示例、Registry 快照、Debian 比较数据、Runner 和前端随扩展打包。已取得 VSIX 时可直接离线安装。在仓库根目录执行以下命令。

```sh
(cd dist && sha256sum -c jetanvil-0.2.9.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.9.vsix
```

从 Git 检出源码后，先使用 Node 24 或 26 运行 `npm ci` 和 `npm run vsix`。首次安装构建依赖需要网络或本地 npm 缓存。VSIX 是未签名的本地开发包，扩展 ID 为 `jetanvil.jetanvil`。

1. 按 **Ctrl+Shift+P**，执行 **JetAnvil: Open YOLOv8 Example**。也可直接打开 [示例目录](../../examples/yolov8-tensorrt)。
2. 打开 **Device**，选择 **Discover devices**。左侧 **Target** 和命令面板的 **JetAnvil: Discover Devices** 也提供入口。仅打开项目不会自动探测设备。
3. 选择 **Local host → Inspect**。Local 指 VS Code 工作区扩展宿主。普通 Ubuntu x86_64 工作站预期显示架构不匹配。通过 VS Code Remote SSH 打开的文件夹使用远程扩展宿主。本阶段没有独立 SSH 连接管理和局域网扫描。
4. 选择 **Orin Nano 8GB sample → Inspect**。这是独立的模拟设备，使用一份固定的[清单和文件摘要](../../examples/yolov8-tensorrt/orin-sample.json)。它不会在本机探测失败时自动替代本机。
5. 在 **Environment match** 比较两行，点击另一行的环境名切换，选择 **Inspect dependencies** 查看完整 Prepare 求解结果。展开 **Capability evidence** 中的 `tensorrt.runtime`，对照 Provider、安装版本、文件路径及两个 SHA-256 摘要。
6. 点击候选设备上的 **Refresh** 重新采集。切换环境沿用当前清单。点击 **Cancel** 停止探测，先前的结果保留并附有提示。更改项目配置后需重新探测。

![Orin Nano sample inspected in the English Device tab](images/device-inspector.png)

图片使用打包的 Webview、Runner 返回的模拟清单和实际 Core 求解结果，通过浏览器中的模拟 VS Code 消息通道展示。安装版另有独立宿主测试。

### 预期结果

| 输入 | orin-nano-dev | orin-nano-release |
| --- | --- | --- |
| Ubuntu amd64 工作站 | Blocked，架构与目标不匹配 | Blocked，架构与目标不匹配 |
| Orin Nano 8GB sample | Matched，新增 6 包、复用 39 包 | Matched，新增 0 包、复用 39 包 |
| 已换模型的同一配置和样本 | 可继续求解开发依赖 | 缺少该模型的 Engine 兼容证据，阻断 |
| 清单不完整 | 保留已采集事实，阻断求解 | 保留已采集事实，阻断求解 |

样本固定在 JetPack 6.2.1、L4T 36.4.4、原生 ARM64，模拟已装齐发布依赖。标称容量 8192 MiB、Linux MemTotal 7620 MiB、可用磁盘和时间戳都是示例值。5 个文件摘要匹配，涉及 CUDA Driver、CUDA Runtime、cuDLA、DLA 编译器和 TensorRT Runtime。另 3 个 Provider 缺少相应软件包，分别对应 Engine 构建、ONNX 解析和标准插件。一个 Provider 可以引入多个间接依赖。

开发环境的增量为 `libnvinfer-bin`、`libnvonnxparsers10`、`libnvinfer-lean10`、`libnvinfer-dispatch10`、`libnvinfer-plugin10` 和 `libnvinfer-vc-plugin10`。发布环境复用已有 Engine，无 Build 步骤。样本只对与内置示例一致的项目配置假设 Engine 兼容。实际设备的包名和库摘要无法证明某个模型的 Engine 兼容性，探测结果保留为 unknown。

设备匹配使用完整环境的需求。预览单独任务时，Core 仍按任务闭包求解。支持匹配表示依赖可规划，未证明 GPU 可用、FP16 精度、模型正确性或运行性能。

## 从事实到依赖计划

- [Python Runner](../../python/runner/runner.py) 按需读取设备树、系统版本、内核报告的内存、根文件系统剩余空间、L4T 发布文件和 dpkg 清单。它只对构建时从 Registry 生成的文件清单做只读校验，按包坐标归属文件。未安装、文件缺失、无法测量和摘要不一致分别处理。
- [RunnerClient](../../packages/controller/src/runner.ts) 通过本地标准输入输出与 Runner 通信。每次操作启动独立进程并握手，检查消息大小、版本、方法、ID 和退出状态。超时或取消结束进程组，不自动重试。
- [Core](../../packages/core/src/observation.ts) 验证数据，结合 Registry 匹配硬件和软件版本。它依据 [NVIDIA 模块表](https://docs.nvidia.com/jetson/archives/r36.4.4/DeveloperGuide/IN/QuickStart.html)区分 P3767-0003、0005 的 8 GB 与 0004 的 4 GB 模块。只有载板标识时无法断定模块型号。识别到模块规格时使用标称容量检查项目门槛，无法确认时只使用实际报告值。
- 实机的 `nvidia-l4t-core` 必须与 L4T 一致。未安装 `nvidia-jetpack` 元包时，只有 Registry 中存在唯一适用的发布关系，才推导兼容版本并附提示。[NVIDIA JetPack 6.2.1 说明](https://developer.nvidia.com/embedded/jetpack-sdk-621)列出了对应系统与软件栈。版本映射无法证明所有 SDK 组件均已安装。
- [Resolver](../../packages/core/src/resolver.ts) 对每个环境独立求解。混合架构、异常 dpkg 记录和读取不完整都会导致清单标为 partial。对于完整的本机 ARM64 清单，[可选适配器](../../apps/vscode/src/facts.ts) 通过标准输入把版本和 Provides 声明交给系统 python3-apt。无法取得额外比较数据时沿用内置事实，遇到未知比较就明确阻断。
- [Extension](../../apps/vscode/src/extension.ts) 对真实探测和样本均执行只读策略。完整清单只在本地进程间传递，不写入项目、工作区状态或日志。页面接收设备摘要、选中的依赖与 Provider 证据。受限模式只开放内置样本。要执行 [P2.8 演练](execution.md)，先从 **Change input** 选择模拟场景。

### 协议 v1

使用 UTF-8 NDJSON，每行一条 JSON-RPC 2.0 请求或响应，ID 为安全整数。每个会话先初始化，随后只发送一项操作并关闭输入。请求上限 64 KiB，响应上限 8 MiB，Controller 为每个进程设置 30 秒期限。

| 方法 | 参数 | 返回 |
| --- | --- | --- |
| `initialize` | `{"protocolVersion":1}` | 版本、Runner 版本和可调用方法 |
| `device.discover` | `{}` | 候选 ID、标签、架构、可选型号 |
| `device.inspect` | `{"deviceId":"local"}` 或 `{"deviceId":"orin-sample"}` | 带 UTC 采集时间、包清单、文件观测与告警的快照 |

协议不接受自定义命令、网络地址或探测路径。项目 YAML 无法指定进程和探测文件。Runner 不会调用安装、刷机、推理或网络服务。

## 复现验证

从仓库根目录运行。两个宿主用例都需要本地桌面会话，均在临时目录安装生成的 VSIX。默认用例仅在隔离的示例工作区模拟已信任模式，第二次使用受限模式，不修改用户的日常 VS Code 配置。

```sh
npm run typecheck
npm test
.venv/bin/python -m pytest -q
npm run vsix
npm run vscode:smoke
JETANVIL_TEST_RESTRICTED=1 npm run vscode:smoke
```

若 Snap 启动器不可用，可以在宿主命令前设置 `CODE_BIN=/snap/code/current/usr/share/code/bin/code`。测试环境为 Ubuntu 22.04.4 x86_64，VS Code 1.151.1。宿主验收包含真实本机探测、取消和清单隔离、模拟设备双环境求解及 P2.8 演练回归。Jetson 真机验证仍待进行。
