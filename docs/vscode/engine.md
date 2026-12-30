# P2.12 · Remote Execution & TensorRT Engine Build Foundation

> 本页保留 P2.12 的构建与复用步骤。P2.13 新增独立的[兼容性检查、部署和推理操作](deployment.md)。

以 [YOLOv8 示例](../../examples/yolov8-tensorrt/jetanvil.yaml) 为例，开发环境在 SSH 主机上从 ONNX 构建 TensorRT FP16 Engine，发布环境复用同一主机上的已验证产物。构建、复用和外部文件校验各有独立按钮。**Project Tasks → Build** 仍用于预览，**Run rehearsal** 仍是本地演练。

## 在 Ubuntu 上验证两个环境

在 Ubuntu 桌面版 VS Code 1.150 或更高的 1.x 版本中安装 [本地构建的扩展](../../README.zh-CN.md#安装)，重载窗口。以下命令在仓库根目录执行。

```sh
(cd dist && sha256sum -c jetanvil-0.2.12.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.12.vsix
```

连接前参考 [SSH 配置](ssh.md#主机配置) 和 [文件同步要求](artifacts.md)。需要受信任的工作区、已核验主机密钥的 OpenSSH 连接、远端 Linux 的 `/usr/bin/python3` 3.10+ 和可写的私有家目录。两端需要 `/proc/self/fd`，远端工作区文件系统需要支持硬链接。使用 VS Code Remote SSH 时，连接从扩展宿主发起。单独探测 **Local host** 不会启用远程构建。

1. 执行 **JetAnvil: Open YOLOv8 Example**，点击 **Target → Connect via SSH**。在 **Device** 页选择 **Orin Nano 8GB sample → Inspect**，确认出现 **Simulated over SSH**。样本重放 JetPack 6.2.1、L4T 36.4.4。SSH 连接与文件写入真实发生，**Demo files** 和模拟输出是占位文件。
2. 选择 **orin-nano-dev**，在 **Remote workspace** 核对主机与目录，点击 **Prepare workspace** 或 **Update workspace**。显示 **Ready** 后，在 **Artifact sync** 点击 **Preview changes**，确认 ONNX 和应用程序，按需点击 **Sync artifacts**。
3. 在 **Remote engine** 点击 **Simulate build**，观察 **Running**、实时日志和 **Succeeded**。展开 **Engine details** 记录 SHA-256 和构建指纹。再次执行，确认出现 **Cache hit**。侧栏 **Target → Simulate Engine Build** 也能启动此任务。
4. 保持 SSH 会话，从 **Environment match** 切换至 **orin-nano-release**，准备该工作区。直接点击 **Reuse engine**，检查输出 SHA-256 与开发环境一致。Runner 在主机内复制并校验，无需本地 Engine，也无需先同步发布环境的应用程序。这个动作只准备 Engine。
5. 若项目另有预编译 Engine，可在发布环境用 **Choose file** 指定应用和 Engine，预览并同步，再点 **Verify digest**。这条路径只检查上传对象的内容，与上一步的复用结果分开保存。

![Remote engine 面板、任务日志与构建摘要](images/remote-engine.png)

截图来自英文 Webview，使用模拟的界面消息和结果。安装版 SSH 回环测试另外校验远程文件与构建记录。

## 在 Jetson 上构建

打开含有 `jetanvil.yaml` 的真实项目，选择 **SSH host → Inspect**。示例使用独立 ONNX 文件 `models/yolov8.onnx` 和应用 `bin/yolov8-onnx`。建议用与示例一致的静态输入 `[1, 3, 640, 640]`。本版不传输 ONNX 外部权重，不设置动态形状范围，不加载自定义插件。只对受信任的模型和设备执行构建。

- **Environment match** 需通过目标和依赖检查。示例要求 8192 MiB。能识别模块容量时按标称内存判断，否则使用 Linux 报告的内存值。不要把样本当作真机观测。
- **Inspect dependencies** 中开发环境必须没有待安装的软件包，且 `tensorrt.engine.build` 所选 `trtexec` 文件与 Registry 的 SHA-256 匹配。样本中开发环境还需 6 个软件包，发布环境新增 0 个。扩展不会安装软件。补齐依赖后用 **Refresh** 重新探测。
- 准备开发工作区并同步文件，点击 **Build FP16 engine** 或 **Target → Build Remote Engine**。核对确认框内的主机、环境与 ONNX 摘要，确认 **Build Engine**。原生任务不满足条件时会停止，不会自动改用模拟模式。

[Orin Nano Super 实测配置](orin-super-acceptance.md)使用 L4T 39.2.2、Ubuntu 24.04 和 TensorRT 11。Runner 先用匹配版本的 TensorRT Python 解析器验证 FP32 输入输出，要求至少一个卷积或矩阵乘法层，且这些层的首个输入和输出均为 FP16。验证通过才用 `/usr/bin/trtexec` 构建，省略 `--fp16`，保留 `--skipInference`。普通 FP32 图会被拒绝。工具、模型、设备或精度方式变化将使缓存失效。

TensorRT 10 保留以下命令。Runner 限定为 ARM64 Jetson 上由 root 拥有、组和其他人不可写的固定工具。进程使用独立参数和已打开的文件描述符，参数形式如下。占位符由 Runner 填写，界面不能提交路径、命令或附加参数。[NVIDIA 的 trtexec 说明](https://docs.nvidia.com/tao/tao-toolkit/latest/text/trtexec_integration/index.html)列出了 FP16 构建、保存 Engine 和跳过推理的相关选项。

```text
/usr/src/tensorrt/bin/trtexec --onnx=/proc/self/fd/<model> --fp16 --saveEngine=/proc/self/fd/<output> --skipInference
```

成功表示进程正常退出并得到符合大小和摘要检查的非空产物。**SHA-256 verified** 只提供文件完整性证据。任务不会反序列化 Engine、运行应用、检查检测精度或写入部署成功记录。**Staging only** 仍表明存在部署前待确认的条件。

## 缓存与故障排查

在 `~/.jetanvil/workspaces/<project-key>/<environment>/` 下，输入清单为 `inputs/artifacts.json`，外部 Engine 为 `inputs/objects/<sha256>`，构建和复用结果为 `build/<sha256>.engine`。Runner 在临时文件中写入，检查普通文件、大小（1 字节至 8 GiB）、SHA-256 和输入一致性，再原子更新 `build/engine.json`。记录包含操作、模式、配置摘要、输入、构建指纹、工具标识、输出大小和摘要。复用还记录来源环境、配置与 Engine 摘要。旧文件保留，发布环境的输入清单不受影响。

| 情况 | 操作与预期 |
| --- | --- |
| 未改变或只更新应用程序 | 重新预览、按需同步并在开发环境再次构建。检查现有文件后命中缓存，更新输入记录，跳过编译。 |
| ONNX 内容变化 | 旧预览失效。重新同步后，Core 基于实际模型摘要、模型配置、设备和构建依赖计算新指纹。 |
| 断线、重新探测或更改项目配置 | 会话中的候选记录清空。重新检查开发工作区和输入，点击构建以核验远端缓存，再切换至发布环境。 |
| 缺少 **Reuse engine** | 检查本次会话是否已成功构建、工作区是否已准备。来源须为同项目中目标、模型、推理参数和执行模式匹配的已构建祖先环境。 |
| 来源 Engine 已损坏 | 停止复用，保留上一次发布记录。在开发环境重新核验并构建，再尝试复用。 |
| 进程失败或取消 | 查看 **Open Output** 中的标准输出、标准错误和系统事件。核对配置及输入后重试。断线发生在提交附近时，应重连并重新验证结果。 |

[扩展](../../apps/vscode/src/engine.ts)在启动前复查实际输入，通过 [Controller](../../packages/controller/src/engine.ts) 在已有 SSH 连接上调用 `engine.start`、`engine.poll` 和 `engine.cancel`。[Runner](../../python/runner/runner.py) 在后台执行一个任务。原生任务限时 30 分钟，模拟任务限时 30 秒。每批最多返回 64 条带序号的日志，任务最多 512 条，超量有截断提示。Webview 保留最近 200 条，**Open Output** 可查看宿主收到的日志。**Cancel** 停止在途构建，Runner 感知连接关闭后清理进程。

## 自动验收

仓库根目录使用 Node 24 或 26。Ubuntu 图形会话需要桌面版 VS Code、OpenSSH 客户端和系统 `python3-paramiko`。后者只供临时测试服务使用。若 `code` 已在 PATH 中，可省略 `CODE_BIN`。Python 环境按[仓库说明](../development.md#重建和核对快照)初始化。

```sh
npm ci
npm run vsix
CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 .venv/bin/python -m pytest -q tests/integration/test_runner_engine.py
```

[安装版测试](../../apps/vscode/test/host/run.cjs)在隔离的 VS Code 配置中使用真实 OpenSSH 回环、临时主目录和远端 Runner。测试在任务结束前检查日志，验证取消、缓存、应用单独修改、模型重建、重连、源文件损坏拦截、发布复用和独立上传校验。[Runner 测试](../../tests/integration/test_runner_engine.py)另用替代可执行文件检查原生参数、超时、退出码、空输出和断线清理。本次 Ubuntu 验收未在实体 Jetson 上执行 NVIDIA TensorRT 编译或推理。
