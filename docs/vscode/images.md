# P2.14 · Inference Input & Visual Results

> 本页记录图片输入和应用协议 v2。当前版本同时支持[视频输入、连续帧推理和主机监控](video.md)，视频模式使用应用协议 v3。

在 [Orin Nano 8GB 示例](../../examples/yolov8-tensorrt/jetanvil.yaml)中，开发环境使用 ONNX 构建 TensorRT FP16 Engine，发布环境复用开发环境的应用与 Engine，或部署自己上传的文件对。两个环境都可以在 **Device → Remote deployment** 中选择图片、查看检测框并校验结果。

![英文界面中咖啡照片上的杯子、勺子示例框，右侧为置信度筛选与延迟采样](images/image-results.png)

截图展示发布环境和模拟 Runner 返回的结果。内置[咖啡照片](../../examples/yolov8-tensorrt/images/coffee.png)由 Rachel Michetti 拍摄，按 [CC0](https://creativecommons.org/publicdomain/zero/1.0/) 发布，源自 [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee)。

## 在 Ubuntu 上试用

使用桌面版 VS Code 1.150 或更高的 1.x 版本。图片解码在 Linux 扩展宿主上执行，要求 `/usr/bin/python3` 3.10+ 和 `python3-pil`。使用 VS Code Remote SSH 时，扩展宿主是当前远程工作机，文件选择器也从该机器读取文件。可用下列命令检查依赖并安装仓库根目录下已打包的 VSIX。

```sh
/usr/bin/python3 -I -c 'from PIL import Image, ImageOps'
(cd dist && sha256sum -c jetanvil-0.2.14.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.14.vsix
```

1. 重载窗口，打开受信任的工作区。选择 **JetAnvil: Open YOLOv8 Example → Target → Connect via SSH**，输入[已核验的 SSH 主机别名](ssh.md#主机配置)。在 **Device** 页点击 **Orin Nano 8GB sample → Inspect**。
2. 选择 **orin-nano-dev → Prepare workspace**。在 **Artifact sync** 点击 **Preview changes**，按需 **Sync artifacts**。执行 **Simulate build → Check compatibility → Deploy application**。已有工作区显示 **Ready** 时可跳过准备。
3. 点击 **Use sample** 预览咖啡照片，点击 **Run inference**。出现 **Awaiting verification** 后，观察图片上的框和右侧类别列表。点击 **Verify result** 应显示 **Result verified**。验证不会重传图片或启动推理。
4. 悬停或选择检测框、列表项，查看对应高亮。把 **Minimum confidence** 调至 80%，示例只保留 94% 的杯子。调至 99% 时两个框都隐藏。筛选完全在界面内完成，不会修改已验证的结果。
5. 保持连接，切换至 **orin-nano-release**，准备工作区，选择 **Reuse engine → Check compatibility → Deploy application**，重复第 3、4 步。若使用独立发布文件，先同步应用和已有 Engine，选择 **Verify digest** 代替 **Reuse engine**，再检查、部署和运行。

**Simulation** 会实际传输图片，固定返回杯子 94%、勺子 78% 以及 1.3 至 1.7 ms 的五个演示值。选择其他图片也会得到同样的模拟输出。这些数据仅供检查传输、布局和交互，不代表图片内容、模型精度或 Jetson 性能。

## 选择自己的图片

**Choose image** 打开系统文件选择器，支持 JPEG、PNG。每次选择一张静态图片，文件上限 16 MiB，像素总数上限 16,777,216，单边上限 16,384 像素。链接、动画和无法解码的文件会被拒绝。可在左侧 **Target** 中执行同样的操作。

- 预览时读取一次文件，应用 EXIF 方向，透明区域合成到灰色背景。按原比例双线性缩放，居中填充到 640 × 640，填充值为 RGB (114, 114, 114)。重新编码预览时移除原始元数据。源文件在预览后被修改也不会替换本次输入，需要重新选择。
- **Run inference** 才会发送预览对应的像素。发送自选图片前会显示确认框，包括 SSH 主机、环境和图片摘要。请只向可信主机发送允许共享的图片。SSH 目标可以读取完整的预处理画面。
- 切换图片后保留当前兼容性记录与部署，清除上一轮运行、检测框和验证结果。**Clear** 切回 P2.13 全黑合成帧。切换环境、断开连接或重新选择 Engine 会清除图片选择。
- **Deployment details** 中图片 SHA-256 覆盖 1,228,800 字节的 RGB8 输入。**Result SHA-256** 覆盖远端本次完整结果记录。文件系统上原始 JPEG 或 PNG 的哈希与这两项不同。

## 在 Jetson 上得到真实检测

1. 在带有 TensorRT 10.3 和 CUDA 开发环境的 ARM64 机器上按[编译说明](deployment.md#编译示例程序)重新生成 **P2.14** 版 `bin/yolov8-onnx`。旧版应用只能处理无图片命令。把生成的程序和实际模型放入扩展宿主的项目目录。示例支持静态输入 `[1,3,640,640]`、输出 `[1,84,8400]` 的 COCO 80 类检测模型，采用线性 FP32 输入输出和 FP16 构建配置。
2. 打开真实项目，选择 **SSH host → Inspect**，核验运行时依赖和 Provider 文件。开发环境执行同步和 **Build FP16 engine**，发布环境可使用前述两条路径。只更新应用时，开发环境再次构建可复核并复用原 Engine。
3. 检查、部署、选图和运行。**Check compatibility** 和 **Run inference** 均会以 SSH 账号权限执行上传的应用，需分别确认。兼容性检查只覆盖加载和张量约束，图片协议还需由新版应用支持。
4. [原生示例](../../examples/yolov8-tensorrt/native/main.cpp)把交错 RGB8 转成归一化的 NCHW FP32 张量。每个候选选最高分的类别，剔除小于 0.25 的分数，按类别进行 IoU 阈值 0.45 的非极大值抑制，按分数从高到低保留最多 100 个框。[类别名](https://docs.ultralytics.com/datasets/detect/coco/)按模型输出通道的零基索引映射。当前不支持动态输入、分割、姿态、内置 NMS 输出和自定义类别表。

## 计时与结果校验

原生应用对同一张图片预热一次，再连续计时五次。每次测量从输入张量复制到 GPU 开始，包括 TensorRT 执行、输出复制和 CUDA 流同步。图片解码、网络传输、Engine 加载和后处理均不计入。返回最后一次输出的检测框。五次计时不能替代持续负载测试。

| 指标 | 计算方式 |
| --- | --- |
| **Mean latency** | 五个计时值的算术平均，单位 ms |
| **P95 latency** | 最近秩法的第 5 个有序样本，在本版等于最大值 |
| **Min latency** | 最短的一次计时 |
| **Estimated FPS** | 1000 除以平均毫秒数，表示串行执行的估算值 |

[Controller](../../packages/controller/src/deployment.ts) 通过同一条 SSH 连接调用 `deployment.frame`。前四块各 256 KiB，最后一块 180,224 字节。[Runner](../../python/runner/runner.py) 检查偏移、总长度和摘要，仅允许紧随其后的匹配运行消费这一帧。断线、取消和其他操作会丢弃未消费的数据。原生设备须支持 Linux `memfd_create`、文件封印以及 `/proc/self/fd`。Runner 把像素作为只读内存文件传入应用，不向远端工作区保存原图、文件名或像素。

检查和无图片推理保持 [v1 协议](deployment.md#应用协议-v1)。图片运行额外传入 `--image /proc/self/fd/<N>`，内容为逐行 RGB8，无文件头。应用以退出码 0 完成，最后一条非空标准输出为单行 UTF-8 JSON，最多 32 KiB。下面是一个格式示例。

```json
{"version":2,"operation":"run","frames":1,"detections":1,"maxScore":0.94,"latencyMs":1.5,"timingsMs":[1.3,1.4,1.5,1.6,1.7],"boxes":[{"classId":41,"score":0.94,"x1":184,"y1":125,"x2":436,"y2":436}]}
```

框坐标为填充后 640 × 640 画面中的连续像素边界，右下角严格大于左上角。Webview 根据实际填充量还原可见区域，隐藏完全落在填充区内的框。Runner 将图片摘要、检测框、五次计时、运行 ID 和应用与 Engine 身份写入 `deploy/latest.json`。**Verify result** 检查部署字节、图片摘要、记录 SHA-256、运行 ID 和完整返回内容。校验失败时会撤下过期结果。

## 自动验收

从仓库根目录按[项目测试说明](../development.md#运行测试)安装依赖。Ubuntu 图形验收还需系统 `python3-pil`、`python3-paramiko`、OpenSSH 客户端和 VS Code。若 `code` 已在 PATH 中可省略 `CODE_BIN`。

```sh
npm ci
npm run typecheck
npm test
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 .venv/bin/python -m pytest -q
npm run vsix
CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 CODE_BIN=/snap/code/current/usr/share/code/bin/code npm run vscode:ssh-smoke
```

[安装版验收](../../apps/vscode/test/host/run.cjs)在 Ubuntu 隔离配置中通过 OpenSSH 回环传输真实 PNG 的预处理像素，覆盖两个环境、独立发布文件、篡改坐标和无图模式。[图片测试](../../apps/vscode/test/image.test.ts)检查 JPEG 方向、PNG 透明度和文件限制。[Runner 测试](../../tests/integration/test_runner_frame.py)用编译出的 ELF 测试程序核对每个输入字节、只读描述符和应用返回值。[CPU 测试](../../tests/integration/test_yolov8_native.py)覆盖颜色通道、边界裁剪、NMS 和 v2 报告。工作站测试没有在真实 Jetson 上运行 TensorRT。
