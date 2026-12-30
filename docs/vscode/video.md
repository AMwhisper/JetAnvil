# P2.15 · Video Inference & Real-time Monitoring

在 **Device → Remote deployment** 选择一段视频，查看每帧的检测框、类别和置信度，同时观察帧率与主机状态。开发环境构建 Engine，发布环境可复用同一主机上已验证的应用和 Engine。沿用 [JetPack 6.2.1、Orin Nano 8GB 和 YOLOv8 ONNX 示例](../../examples/yolov8-tensorrt/jetanvil.yaml)，无需修改 YAML。

![英文界面回放咖啡样例的第 14 帧，显示模拟检测、端到端 FPS 和 Ubuntu 主机监控](images/video-monitor.png)

图中为英文 Webview 回放。检测框和 1.50 ms 延迟来自模拟器。温度传感器为 Ubuntu 工作站的 `x86_pkg_temp`，无法读取 Tegra GPU 负载。这里的读数不能用于评估 Orin Nano 的性能。

## 安装和输入条件

使用 Ubuntu 上的桌面版 VS Code 1.150 或更高的 1.x 版本。视频解码使用 Linux 扩展宿主的 `/usr/bin/ffprobe` 和 `/usr/bin/ffmpeg`，两个工具由 Ubuntu 的 `ffmpeg` 包提供。使用 VS Code Remote SSH 时，文件选择和解码都在工作区所在机器上。SSH 目标只需满足原有 [Runner 和工作区要求](ssh.md)，无需另外安装视频解码器。

已有 VSIX 时可在仓库根目录执行以下命令。源码构建使用 Node 24 或 26，先执行 `npm ci` 和 `npm run vsix`。安装完成后执行 **Developer: Reload Window**。

```sh
/usr/bin/ffmpeg -version | head -1
/usr/bin/ffprobe -version | head -1
(cd dist && sha256sum -c jetanvil-0.2.16.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.16.vsix
```

- **Sample video** 使用随扩展打包的 [coffee-pan.mp4](../../examples/yolov8-tensorrt/videos/coffee-pan.mp4)。这段无声 H.264 短片由 Rachel Michetti 的 [CC0 咖啡照片](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee)平移裁剪得到。画面为 640 × 426，6 FPS，共 17 帧。
- **Choose video** 选择 MP4、M4V、MOV、MKV、WebM 或 AVI 本地普通文件。实际编码需由宿主 FFmpeg 支持。大小上限 2 GiB，单帧最多 16,777,216 像素，最多 100,000 帧，视频时长和任务总耗时各限 30 分钟。任务包括 SSH 传输，建议先用短片。要从 SSH 主机采集摄像头或 RTSP，请参阅[实时流指南](live.md)。
- 选择后仅在本机计算源文件 SHA-256、读取视频信息和预览首帧。原始视频、路径、音频和字幕留在扩展宿主。**Run video** 会向指定主机发送源文件摘要及每帧的实际画面。自选视频即使模拟也要确认。**Clear** 回到全黑测试帧。切换媒体会清空上次运行结果，保留有效的兼容性检查和部署。

## 本机演示

无需配置真实设备。准备仓库根目录下的 `dist/jetanvil-0.2.16.vsix` 和 `.vsix.sha256` 校验文件。在安装了系统 Python、`python3-paramiko`、OpenSSH 客户端、FFmpeg、Node 和桌面 VS Code 的 Ubuntu 机器上，任选一条命令。

```sh
npm run vscode:video
npm run vscode:video -- --release
npm run vscode:video -- --check
```

第一条在开发环境准备好咖啡短片。第二条先在开发环境模拟构建，再切换到发布环境复用。点击 **Run video**，播放结束后点击 **Verify result**。第三条沿用相同的正常扩展激活流程，自动播放并校验两个环境，完成后关闭验收窗口。若 VS Code 不在 PATH 中，可设置 `CODE_BIN`。

保持终端打开。演示使用独立的 VS Code 配置、临时密钥和仅监听 `127.0.0.1` 的 SSH 端点。连接别名 `ja-loopback` 只在演示中生效。关闭窗口会清理本次配置、密钥与模拟部署。用户自己的 SSH 配置、扩展和项目文件保持不变。

## Ubuntu 上的两条验收路径

1. 在受信任的工作区执行 **JetAnvil: Open YOLOv8 Example**。在 **Target → Connect via SSH** 输入[主机密钥已核验的 SSH 别名](ssh.md#主机配置)。在 **Device** 选择 **Orin Nano 8GB sample → Inspect**，确认 **Simulated over SSH**。模拟仍会在所连主机创建工作区、同步文件和写入运行记录。
2. 选择 **orin-nano-dev**，执行 **Prepare workspace → Preview changes → Sync artifacts → Simulate build**。已准备的工作区或已同步的文件可跳过相应操作。
3. 在 **Remote deployment** 点击 **Check compatibility → Deploy application → Sample video → Run video**。观察 **Live** 标记、帧号、移动检测框及 **SSH host telemetry**。先点击 **Cancel video**，确认不产生可验证结果，然后再次点击 **Run video**。
4. 等待 **Awaiting verification**。模拟样例应显示 17 帧、34 个检测和 1.50 ms 平均模拟耗时。检查最后一帧的杯子与勺子，将 **Minimum confidence** 调到 80%，画面只保留 94% 的杯子。筛选不会修改汇总。点击 **Verify result** 后应显示 **Video result verified**。
5. 保持连接，切换至 **orin-nano-release**。执行 **Prepare workspace → Reuse engine**，确认 **Application from orin-nano-dev**，再执行第 3、4 步。复用无需重新上传应用或重新编译 Engine。每个环境单独选择和传输视频，分别保留自己的结果。

**Simulation** 对任意视频都返回按帧移动的示例框与固定延迟，不执行用户应用。要观察真实检测，请使用下方原生路径。**Project Tasks** 中的任务预览和本地演练不启动视频。

## 监控读数

| 英文字段 | 含义 |
| --- | --- |
| **End-to-end FPS** | 扩展宿主最近最多 10 次结果的到达间隔换算出的帧率，包含源帧率节奏、解码、SSH、推理和返回。首帧还无法计算。 |
| **Inference latency** | 原生程序每帧一次计时，包括输入复制、TensorRT 执行、输出复制和 CUDA 同步。排除模型加载、解码、网络和后处理。视频不额外预热，均值包含首帧。模拟标为 **Demo latency**。 |
| **GPU usage** | Runner 从可读取的 Tegra GPU `load` 节点取得千分比，除以 10 得到百分比。 |
| **Memory used / total** | 从 `/proc/meminfo` 计算 `MemTotal − MemAvailable` 和总量，以 MiB 表示。反映全机内存，不能作为进程显存用量。 |
| **Temperature** | 从 `/sys/class/thermal/thermal_zone*` 读取温度及传感器名称，优先 GPU、TJ、CPU，再尝试其他可用传感器。按千分之一摄氏度换算。 |

每个帧结果携带一次目标主机采样，图表保留最近 40 次。缺失值显示 **Unavailable**，曲线在缺失处断开。取消或结束后不继续轮询。**Source time** 根据平均源帧率和帧号估算，变帧率视频的时间位置可能有偏差。

## 在 Jetson 上执行真实推理

使用自己的受信任项目和实际模型，按[编译说明](deployment.md#编译示例程序)重新编译并同步当前的 [C++ 应用](../../examples/yolov8-tensorrt/native/main.cpp)。旧版应用缺少 `--video` 入口。模型使用 COCO 80 类、静态输入 `[1,3,640,640]`、输出 `[1,84,8400]` 和线性 FP32 接口。开发环境使用 `trtexec --fp16` 构建。

在 **SSH host → Inspect** 核对实际 Jetson 和运行时依赖，按[原生构建流程](engine.md#在-jetson-上构建)选择 **Build FP16 engine**。发布环境可 **Reuse engine**，也可同步单独的应用和 Engine 后 **Verify digest**。检查兼容性并部署后选择视频运行。应用以 SSH 账号的权限执行，确认框中应核对主机、环境和摘要。仅使用可信的模型、应用和 Engine。原生运行失败时不会回退到模拟。

### 连续帧与结果校验

1. [解码器](../../apps/vscode/src/video.ts)重新核对源文件摘要和首帧，使用选中文件的只读描述符，解码第一路非封面视频。应用显示方向和像素宽高比后，长边缩放至 640，居中填充 RGB 114。预览使用同一帧未填充的像素。
2. [Controller](../../packages/controller/src/video.ts) 在独占 SSH 会话内调用 `video.start`。收到 `ready` 后，用 `video.frame` 发送一帧 1,228,800 字节 RGB8，分为最多 256 KiB 的 5 块。通过 `video.poll` 接收日志和结果。检查帧号、帧摘要、框和测量范围后才发送下一帧。慢网络会降低播放速度。界面会合并频繁刷新，只在对应图像就绪后叠加检测框。
3. [Runner](../../python/runner/runner.py) 在原生模式只启动一次 `--video --engine /proc/self/fd/<N>`。应用从标准输入逐帧读满 640 × 640 × 3 字节，复用 Engine、执行上下文、CUDA 流及设备缓冲区。按类别做 NMS，每帧最多返回 100 个框。每帧向标准输出写一行 UTF-8 JSON 并立即刷新，日志走标准错误。无检测时的合法响应示例如下。

```json
{"version":3,"operation":"video","index":1,"latencyMs":8.25,"boxes":[]}
```

4. 文件结束时控制器发送 `video.finish`。应用须在完整帧边界收到 EOF 并正常退出。中途取消、帧内容或顺序错误、输入改变、断线或超时都不能作为成功运行。重新选择文件、检查连接或部署后重试。
5. 远端 `deploy/video.json` 将源文件摘要、部署身份和运行 ID 绑定到汇总及逐帧记录摘要。逐帧摘要按顺序覆盖帧号、像素摘要、检测、延迟和主机读数。Runner 不保存视频或逐帧图片。**Verify result** 复核当前部署和运行记录，比较首次运行返回的摘要及统计，不重传帧，也不重新推理。检测数为所有帧的框数之和，同一个物体可重复计数。

## 自动验收

按[运行测试](../development.md#运行测试)准备依赖。在 Ubuntu 图形会话执行以下命令，若 `code` 未在 PATH 上可通过 `CODE_BIN` 指定。

```sh
npm run typecheck
npm test
.venv/bin/python -m pytest -q
npm run vsix
npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 npm run vscode:ssh-smoke
```

安装验收使用隔离的 VS Code 配置、临时密钥和仅监听回环地址的 SSH 端点。测试分别检查两个环境的 17 帧、85 个数据块、帧摘要、真实主机内存、运行记录及免重传校验，并验证取消、篡改拒绝和受限模式。CPU 测试覆盖 C++ 输入输出与后处理，另用编译的测试应用检查常驻进程和异常退出。实际 TensorRT FP16 推理、硬件传感器和持续帧率仍需在目标 Jetson 上验收。
