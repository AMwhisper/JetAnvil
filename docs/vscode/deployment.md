# P2.13 · Remote Deployment & Inference Foundation

> 本页记录 P2.13 的无图片 v1 流程。当前版本还支持 [P2.14 图片输入与可视化结果](images.md)和 [P2.15 视频推理与实时监控](video.md)，分别使用 v2 和 v3 输出。

本版使用 [Orin Nano 8GB 的 YOLOv8 示例](../../examples/yolov8-tensorrt/jetanvil.yaml)，目标为 JetPack 6.2.1、L4T 36.4.4 和 TensorRT FP16。**Device → Remote deployment** 提供四个可分别调用的任务。**Project Tasks** 仍用于预览，**Run rehearsal** 仍在扩展宿主的临时目录演练。

## 在 Ubuntu 上走通两个环境

在 Ubuntu 图形会话中使用 VS Code 1.150 或更高的 1.x 版本。已有 VSIX 时，在仓库根目录校验、安装，然后执行 **Developer: Reload Window**。从源码打包见[自动验收](#自动验收)。

```sh
(cd dist && sha256sum -c jetanvil-0.2.13.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.13.vsix
```

1. 打开受信任的工作区，运行 **JetAnvil: Open YOLOv8 Example**。在 **Target → Connect via SSH** 输入[已核验主机密钥的 SSH 别名](ssh.md#主机配置)。在 **Device** 选择 **Orin Nano 8GB sample → Inspect**。用 VS Code Remote SSH 时，连接从扩展宿主发起。
2. 选择 **orin-nano-dev**，核对主机与路径。点击 **Prepare workspace** 或 **Update workspace**，已有 **Ready** 状态时跳过。通过 **Preview changes → Sync artifacts** 同步 ONNX 和应用。点击 **Simulate build**，成功后在 **Remote deployment** 依次执行下表四项操作。
3. 保持连接，切换至 **orin-nano-release**，准备该环境的工作区，点击 **Reuse engine**。确认 **Application from orin-nano-dev**，再执行下表四项操作。此流程使用父环境同步的应用和编译出的 Engine，无需再次上传文件或在发布环境编译。
4. 若使用单独的发布程序和已有 Engine，在发布环境通过[文件同步](artifacts.md)上传这一对文件，再选 **Verify digest** 并重新执行下表四项操作。此路径不依赖开发环境的构建记录或 `trtexec`。

| 操作 | 成功时应看到的结果 |
| --- | --- |
| **Check compatibility** | 为本次选中的应用、Engine 和目标生成兼容性记录。**Deploy application** 可用。 |
| **Deploy application** | 远端两份文件的大小和 SHA-256 均通过校验，活动记录指向该组合。原样重复可见 **Cache hit**。 |
| **Run inference** | 运行一次，显示 **Awaiting verification**、运行 ID、单帧检测数量、最高分、耗时和结果摘要。可用 **Cancel** 取消。 |
| **Verify result** | 重读部署文件和最近运行记录，与刚才的结果逐项核对，显示 **Result verified**。此步骤不启动新推理。 |

![发布环境使用开发应用和 Engine 进行模拟推理，并验证结果](images/remote-deployment.png)

图中使用英文 Webview 回放模拟设备与 Runner 的结果。**Simulation** 会在所连接的真实主机上写文件，仅启动扩展内置的测试程序，不执行上传的应用。固定结果为 1 帧、2 个检测、最高分 0.875、耗时 1.5 ms。这些值用于测试 UI 和协议，不代表 Orin Nano 的性能或检测精度。

## 在 Jetson 上运行原生应用

打开包含 `jetanvil.yaml` 的实际项目，准备受信任的模型和 ARM64 程序。通过 **SSH host → Inspect** 检查真机。扩展使用设备观测中的运行时依赖和 Provider 文件证据，需要满足目标要求、没有待安装的运行时包且相关 Provider 文件摘要匹配。构建还需满足 [P2.12 原生构建条件](engine.md#在-jetson-上构建)。JetAnvil 不安装系统包，也不会自动改用模拟数据。

**检查兼容性和执行推理都会以 SSH 账号的权限运行上传的程序。** 两次操作分别弹出确认框，核对目标主机、环境、应用相对路径及两个 SHA-256。只使用来源可信的应用、模型和序列化 Engine。固定参数和文件校验不提供进程沙箱。加密摘要可以验证文件内容是否变化，无法证明程序可信或模型准确。

### 编译示例程序

在具备 TensorRT 10.3 或 11.4.1 及对应 CUDA 开发头文件、链接库及 C++17 编译器的 Jetson 开发环境中，从仓库根目录编译。使用其他构建机时请采用对应的 ARM64 工具链和 sysroot。将生成的 ARM64 文件放入扩展宿主项目内相同的相对路径，也可用 **Choose file** 选择。扩展不编译 C++。

```sh
cd examples/yolov8-tensorrt
mkdir -p bin
g++ -std=c++17 -O2 -Wall -Wextra native/main.cpp \
  -I/usr/local/cuda/include -L/usr/local/cuda/lib64 \
  -lnvinfer -lcudart -o bin/yolov8-onnx
```

[示例程序](../../examples/yolov8-tensorrt/native/main.cpp)使用 [TensorRT C++ Runtime API](https://docs.nvidia.com/deeplearning/tensorrt/latest/inference-library/c-api-docs.html) 反序列化 Engine、检查张量、创建执行上下文，在 CUDA 流上调用 `enqueueV3`。兼容范围如下。

- 使用独立的静态 YOLOv8 COCO 检测模型，示例文件为 `models/yolov8.onnx`。输入为 `[1,3,640,640]`，输出为 `[1,84,8400]`，包含四个框参数和 80 个类别分数。模型不含内置 NMS、自定义插件或动态维度。
- TensorRT 10 由 `trtexec --fp16` 构建。TensorRT 11 验证显式 FP16 的 ONNX 后调用 `trtexec`，见[真机示例](orin-super-acceptance.md)。应用要求设备端线性 FP32 输入输出。张量接口类型与 Engine 内部计算精度是两个独立条件。加载外部 Engine 成功不能证明每层计算精度。
- 未选图片时，**Run inference** 使用一帧全黑 RGB 图像。耗时从准备 GPU 输入到输出复制并同步完成，包含首帧开销，不含加载和后处理。[后处理](../../examples/yolov8-tensorrt/native/detections.hpp)检查数值范围，以 0.25 作为置信度阈值，按类别执行 IoU 阈值 0.45 的非极大值抑制。零检测也可能是有效结果。
- 工作区文件系统须支持硬链接和执行临时 ELF，系统须提供 `/proc/self/fd`。Runner 不继承调用方的 `LD_LIBRARY_PATH`，动态链接库需要能通过系统加载器或应用的可信运行路径找到。

### 应用协议 v1

Runner 使用私有、已核验的应用副本和固定参数。检查时传入 `--check-engine --engine /proc/self/fd/<N>`，推理时传入 `--infer --engine /proc/self/fd/<N>`。应用需正常退出，以最后一行非空标准输出返回一个不超过 8192 字节的 UTF-8 JSON 对象。诊断日志可写入标准错误。以下是两次调用各自的响应示例。

```json
{"version":1,"operation":"check","compatible":true,"inputShape":[1,3,640,640]}
```

```json
{"version":1,"operation":"run","frames":1,"detections":0,"maxScore":0.018,"latencyMs":12.3}
```

推理响应限定 1 帧，检测数量为 0 至 8400 的整数，最高分在 0 至 1 之间，耗时在 0 至 300000 ms 之间。示例中的数值仅说明格式。自定义应用需实际加载 Engine、核对张量、完成推理并遵守此协议。Runner 校验程序报告，无法独立鉴定其实现。

## 记录与失效规则

[Extension](../../apps/vscode/src/deployment.ts) 使用 [Core 的部署指纹](../../packages/core/src/fingerprint.ts)，将实际应用摘要、Engine 摘要、环境、目标和所选运行时依赖绑定。原始设备观测与针对一对文件的检查分开保存，避免一个 Engine 的成功为其他文件解锁。工作区、项目配置、输入、主机或设备观测发生变化时，需要重新选择并验证组合。

[Controller](../../packages/controller/src/deployment.ts) 只接收固定操作和已核验的文件身份，通过 SSH 使用 `deployment.start`、`deployment.poll`、`deployment.cancel`。[Runner](../../python/runner/runner.py) 检查输入文件和 P2.12 构建记录，限制同时只有一个任务运行。模拟任务超时 30 秒，原生任务超时 300 秒。日志区显示最近 200 条，**Open Output** 查看宿主接收的日志，单个任务最多传回 512 条。

记录位于 `~/.jetanvil/workspaces/<project-key>/<environment>/deploy/`。

| 文件 | 含义 |
| --- | --- |
| `compatibility.json` | 绑定文件对、运行环境及检查 ID。原生检查每次重新运行，处于 pending 状态时不能部署或运行。 |
| `objects/<sha256>` | 应用和 Engine 的私有副本，权限为 0600。原生进程从另行核验的临时可执行副本启动。 |
| `active.json` | 校验两个文件后原子更新的活动记录。重复部署会核对已有文件。 |
| `latest.json` | 最近一次运行 ID 和结果。新运行先写入无结果的记录，成功才填入摘要数据。完整记录文件的 SHA-256 即界面显示的 **Result SHA-256**。 |

取消、失败或连接中断后，检查 **Open Output**，重新核验输入。断线重连后，开发环境重新预览并构建可复核远端缓存。发布环境再次复用或校验外部文件。数据损坏会阻止继续使用，需先核对被改动的文件和存储状态。验证只接受当前会话刚刚取得的运行 ID、记录 SHA-256 和相同的推理摘要。

## 自动验收

在仓库根目录使用 Node 24 或 26、Python 虚拟环境、OpenSSH 客户端、系统 `python3-paramiko`、C/C++17 编译器和桌面版 VS Code。若 `code` 已在 PATH 中可省略 `CODE_BIN`。

```sh
npm ci
npm run typecheck
npm test
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 .venv/bin/python -m pytest -q
npm run vsix
CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
```

[安装版测试](../../apps/vscode/test/host/run.cjs)通过真实 OpenSSH 回环和临时远端主目录核对应用与 Engine 文件、重新部署、取消、结果摘要和篡改拦截。[原生进程测试](../../tests/integration/test_runner_deployment.py)在工作站使用编译的 ELF 测试程序，替换设备与 CPU 架构探测。[CPU 后处理测试](../../tests/integration/test_yolov8_native.py)不需要 GPU。工作站验收不覆盖实体 Jetson 上的 TensorRT 链接、模型编译或 GPU 推理。
