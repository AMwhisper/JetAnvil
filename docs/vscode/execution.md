# P2.8 · Controller & Execution Foundation

> 本页记录 0.2.8 的本地演练。当前版本的安装与设备探测参见 [P2.9 验收指南](discovery.md)。

JetAnvil 0.2.8 在 VS Code 里按 [P2.6 任务计划](../core/lifecycle.md)运行本地演练。内置示例使用 JetPack 6.2.1、L4T 36.4.4、Orin Nano 8GB 和 YOLOv8 ONNX，推理目标为 TensorRT FP16。扩展的命令、侧栏、提示、日志和 Webview 均为英文。

**演练范围**　工作站确实会启动进程、处理文件、计算摘要、核验结果。包清单、ONNX、Engine 和应用均为模拟数据。演练不连接设备，不调用 APT、trtexec 或 GPU，不生成真机部署回执。成功表示本地流程与计划一致。模型精度、性能、显存占用和设备安装结果仍需真机验证。

## 离线安装

桌面版 VS Code 1.150 及以上的 1.x 版本可使用本地构建的未签名 VSIX。安装包包含所需代码、Registry 快照、Debian 事实和示例。试用无需单独安装 Node、Python 或 Jetson SDK。

在仓库根目录执行以下命令。第二条命令将扩展安装到当前 VS Code 配置。只做隔离验收可直接使用文末的宿主测试。

```sh
(cd dist && sha256sum -c jetanvil-0.2.8.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.8.vsix
```

也可以在 **Extensions → … → Install from VSIX…** 中选择同一文件。扩展 ID 为 `jetanvil.jetanvil`。如果此前已安装 0.2.7，请按 VS Code 提示重新加载窗口。

## 在两个环境里运行同一组任务

1. 按 **Ctrl+Shift+P**，执行 **JetAnvil: Open YOLOv8 Example**。起始视图为 `orin-nano-dev`、**Release packages installed** 和 **Deploy**。
2. 从右上角的任务下拉框选择 **Run + Verify**。预览里应有 6 个新增包和 39 个复用包。切到 **Dependencies** 可查看 Provider 和依赖路径。**Configuration** 可以跳转到 YAML 来源。
3. 点击 **Run rehearsal**，或执行 **JetAnvil: Run Local Rehearsal**。进入 **Execution** 后检查步骤顺序和退出状态。开发环境先构建模拟 Engine，再暂存应用和 Engine。Run 和 Verify 都依赖 Deploy，两者共用同一次部署。
4. 在左侧 **Project and Environments** 选择 `orin-nano-release`。保留同一场景和任务，再次点击 **Run rehearsal**。Prepare 应为 **Skipped**，任务列表中没有 Build。Verify 检查的是 39 个包和两个文件。
5. 选择 **Repeat deployment** 重试，然后分别在两套环境选择 **Model changed**。开发环境会重建。发布环境的 Plan 会报告 Engine 不兼容，并阻止执行。切回其他场景即可继续。
6. 调试中可点 **Cancel** 或执行 **JetAnvil: Cancel Rehearsal**。任务很快结束时，请使用下方的自动验收复现运行中取消。演练期间可以浏览各个页签。若关闭工作区面板，可用 **JetAnvil: Open Release Review or Task Plan** 重新打开，再切回 **Execution**。

| 场景 | orin-nano-dev | orin-nano-release |
| --- | --- | --- |
| First deployment | 新增 45，构建并部署 | 新增 39，使用兼容 Engine 部署 |
| Release packages installed | 新增 6，复用 39，构建并部署 | 新增 0，复用 39，跳过 Prepare，部署 |
| Repeat deployment | 跳过 Prepare、Build、Deploy | 跳过 Prepare、Deploy |
| Model changed | 跳过 Prepare，重建并重新部署 | Engine 不兼容，启动前阻断 |

表格采用 **Run + Verify**。两条成功路径均执行 Configure、Run 和 Verify。单独预览 Build 只需要 41 个包。在发布环境中没有 Build，直接从开发环境的 Build 切过去会回到 Configure。

每次运行都按当前场景重新初始化。**Repeat deployment** 使用预设的历史回执和文件摘要。连续点击两次 **First deployment** 会得到两次首次部署演练。

## 读取执行记录

每次执行有独立 ID。任务按 **Pending → Running → Succeeded** 显示。无需启动的任务显示 **Skipped** 并说明理由。错误会标记 **Failed**，剩余未调度的任务显示 **Blocked**。取消时显示 **Canceling**，清理后显示 **Canceled**。

- **Log** 显示本机时间、流、任务及正文。悬停时间可核对 UTC 偏移和原始时间。可以按 **stdout**、**stderr**、**System** 过滤。向上滚动暂停自动跟随，点 **Follow** 恢复。
- **Open Output** 或 **JetAnvil: Show Execution Log** 打开 VS Code 的 **JetAnvil** 输出通道。每行带运行 ID 前缀和序号。这里可以跨预览查看本次宿主会话的输出。
- Webview 保留最近 300 行，超出后显示省略行数。切换到新计划时执行视图重置。扩展不持久保存运行记录。

下图来自打包后的 Webview 在浏览器中的回放，使用 Controller 实际输出和模拟的 VS Code 消息通道。安装包的宿主验证单独进行。

第一张图展示开发环境在已有发布包时的 Deploy 演练。Build 仍在运行，Deploy 等待其完成。

![Development environment executing Build with live logs](images/dev-execution.png)

第二张图展示发布环境首次部署的 Run + Verify。任务没有 Build，Verify 已复核 39 个软件包坐标。

![Release environment completing Run and Verify](images/release-execution.png)

## 使用自己的项目

通过 **JetAnvil: Select Project Configuration** 打开项目，使用 **Select input** 或 **JetAnvil: Select Simulation or Import Inventory** 选择输入。支持 [P2.5 单环境和多环境配置](../core/project.md)。

- 预览允许未保存的编辑。执行自有项目需要保存文件、信任工作区、选择模拟场景并得到无阻塞计划。受限模式下仍可运行内置只读示例。
- 导入设备清单、摘要或 Debian 事实只用于预览。清单不会被当成设备连接。选择模拟场景后才能演练。
- 场景复用内置 Orin Nano 设备数据和固定的模拟文件。自定义目标必须与清单兼容。**Release packages installed** 需要项目中恰有一个复用 Engine 的环境。单独的开发配置可选择 **First deployment**。
- Local 指扩展宿主所在机器。通过 VS Code Remote SSH 打开目录时，它可能是远程工作区主机。本版本未实现由 Controller 建立 SSH 连接、跨机传输文件或调用目标端 Runner。

## 执行边界

| 模块 | 职责 |
| --- | --- |
| [Core](../../packages/core/src/lifecycle.ts) | 对显式目标求任务闭包，决定所需包、指纹、阻塞和跳过。预览仍为纯计算。 |
| [Extension Host](../../apps/vscode/src/extension.ts) | 维护当前配置和计划，校验来源、信任状态和版本，接收用户启动或取消请求，转发日志。 |
| [Controller](../../packages/controller/src/controller.ts) | 复核任务图和跳过条件，每个实例一次执行一个计划，按拓扑顺序串行调度，管理运行 ID、日志序号、失败和清理。 |
| [Local Executor](../../packages/controller/src/executor.ts) | 使用绝对路径、参数数组、明确的环境和工作目录启动前台进程，解析 UTF-8 输出，处理退出、取消及超时。 |
| [演练适配器](../../packages/controller/src/rehearsal.ts)和[任务入口](../../examples/yolov8-tensorrt/rehearsal-task.ts) | 建立独立临时目录，使用扩展内置脚本和固定文件名模拟任务。成功、失败和取消后清理。 |

每次执行固定当前 YAML 和计划。页面只能发送允许的操作，无法指定命令、可执行文件或实际计划。扩展不会执行项目脚本或读取 YAML 中声明的模型文件。切换项目、环境、场景和任务的操作在运行期间被锁定。工作区文件变化延至清理后处理，不会自动执行新计划。

每个非跳过步骤独立启动一个进程，超时 30 秒。Ubuntu 下取消和超时会向进程组发送 SIGTERM，必要时在 400 毫秒后升级为 SIGKILL。任一步骤失败即停止本次调度，包括尚未启动的并列任务。清理失败也会报告错误。进程输出逐行进入 Output，Webview 以最多 32 毫秒的间隔合并连续输出，任务状态改变时立即刷新。

| 步骤 | 本地实际操作 |
| --- | --- |
| Configure | 重新解析 YAML，比对有效配置，初始化包清单、输入和模拟的历史产物。 |
| Prepare | 将求解器选中的名称、架构和版本写入临时清单，并核对数量和内容。 |
| Build | 核对 ONNX 模拟摘要、构建 Provider 和构建指纹，写入模拟 Engine 并计算实际文件摘要。 |
| Deploy | 根据新产物或已有 Engine 的摘要计算部署指纹，复制并核对 Engine 和应用，写入临时清单。 |
| Run | 打开暂存文件并执行 CPU 校验和计算，检查文件可读性。 |
| Verify | 复核包坐标、两个已部署文件的摘要，以及本轮新写入的部署清单。 |

## 从源码验收

使用 Node 24 或 26。首次安装开发依赖需要 npm 缓存或网络。宿主测试需要带图形会话的 Ubuntu 桌面和 VS Code。

```sh
npm ci
npm run typecheck
npm test
npm run vsix
npm run vscode:smoke
```

如果本机的 Snap 启动器不可用，可以指定同一安装中的 CLI 路径。

```sh
CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:smoke
```

[宿主测试](../../apps/vscode/test/host/smoke.mjs)会在临时用户目录和扩展目录中安装打包的 VSIX，打开临时项目，运行[验收脚本](../../apps/vscode/test/host/run.cjs)，完成后删除测试目录。脚本通过实际扩展命令对照 P2.6 CLI 的完整计划摘要，检查 Webview 就绪、双环境执行、实时输出、取消、运行期间的操作锁定、跳过、重建及阻断。它不改动日常 VS Code 配置。

[本地进程测试](../../apps/vscode/test/rehearsal.test.ts)还会故意损坏临时 Engine 和已部署的应用，检查非零退出码、stderr、后续阻断和临时目录清理。运行测试不会接触工作区里的模型或设备。

此次安装版验收环境为 Ubuntu 22.04.4 LTS x86_64，VS Code 1.151.1。两个环境的单独 Run、Verify 和组合 Run + Verify 均通过，Model changed 在发布环境中按预期阻断。
