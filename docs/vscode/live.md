# P2.16 · Live Camera & RTSP Streaming

实时模式由 **SSH 目标主机** 打开 USB、CSI 摄像头或 RTSP 流，在目标主机推理，再将画面与检测结果一起送回 VS Code。[视频文件模式](video.md)则由 VS Code 扩展宿主解码并逐帧上传。

## 在 Ubuntu 上先看效果

在仓库根目录准备 `dist/jetanvil-0.2.16.vsix` 和对应的 `.vsix.sha256`，或用 Node 24 / 26 运行 `npm ci`、`npm run vsix`。桌面环境需要 VS Code 1.150 或更新的 1.x、系统 Python 3.10+、`python3-paramiko`、OpenSSH 客户端和支持 `testsrc2` 的 FFmpeg。必要时用 `CODE_BIN` 指定 VS Code 启动程序。

| 仓库根目录命令 | 预期行为 |
| --- | --- |
| `npm run vscode:live` | 打开开发环境，准备模拟构建、部署和实时测试图 |
| `npm run vscode:live -- --release` | 在同一连接上先构建，再进入发布环境复用 Engine |
| `npm run vscode:live -- --check` | 两个环境各采集至少 5 帧，停止、验证并自动关闭 |

也可选 **Tasks: Run Task → JetAnvil: Local live stream**。演示用独立窗口、临时密钥和仅监听 `127.0.0.1` 的 SSH 测试端点，按校验文件检查 VSIX 后安装到临时配置。保留终端，关闭演示窗口会清理测试工作区。

1. 等待 **Device → Remote deployment** 显示 **Ready to stream**。点击 **Start stream**，观察彩色测试图、帧号、检测框、主机内存和温度。示例中的 cup、spoon 和推理耗时是模拟数据。即使换成真实摄像头，**Simulation** 也只显示示例检测。
2. 首帧到达后，点击 **Stop & save**。等当前帧处理完再点 **Verify result**。看到 **Stream result verified** 表示运行记录与本次部署一致。此操作不保存视频。
3. 再次开始后点 **Cancel & discard**，确认没有可验证的新结果。可直接重新开始。想调整处理上限，停流后点 **Target FPS → Change**，输入 1–30 的整数，默认 10。改动输入或帧率后需重新运行。

![实时测试图，目标上限设为 8 FPS，移动示例框、主机帧龄、跳帧与温度](images/live-stream.png)

## 在 Jetson 上使用摄像头

在受信任的工程中使用 JetPack 6.2.1、Orin Nano 8GB、YOLOv8 ONNX 和 TensorRT FP16。按[部署指南](deployment.md#编译示例程序)编译支持 v3 `--video` 的 [ARM64 应用](../../examples/yolov8-tensorrt/native/main.cpp)，配置[已验证的 SSH 主机](ssh.md)。原生模式下，应用以 SSH 账号权限运行。只使用可信程序、模型和 Engine。

1. 在 **orin-nano-dev** 连接并检查 **SSH host**，确认设备与依赖匹配。依次执行 **Prepare workspace → Preview changes → Sync artifacts → Build FP16 engine**。在 **Remote deployment** 选择 **Check compatibility → Deploy application**。
2. 选择 **Camera or RTSP**，在 VS Code 输入框中指定来源。核对主机、环境和输入，点击 **Start stream** 并确认。也可用 **Sample stream** 单独检查视频处理链路。使用 **Minimum confidence** 本地筛选可见检测框。
3. **Stop & save → Verify result** 后保持连接，切换到 **orin-nano-release**。依次选择 **Prepare workspace → Reuse engine → Check compatibility → Deploy application**。重新选择来源并重复采集和校验。两个环境使用各自的工作区和运行记录。

| 输入 | 填写内容 | 在 SSH 目标主机上排查 |
| --- | --- | --- |
| USB camera | 设备号 0–63，例如 0 对应 `/dev/video0` | 确认账号有读取权限、设备未占用、`/usr/bin/ffmpeg` 支持 V4L2 |
| CSI camera | Argus 传感器 ID 0–63 | 检查传感器、Argus 服务、`/usr/bin/gst-launch-1.0`、`nvarguscamerasrc` 和 `nvvidconv`，参阅 [NVIDIA Jetson Linux 36.4.4 加速 GStreamer 指南](https://docs.nvidia.com/jetson/archives/r36.4.4/DeveloperGuide/SD/Multimedia/AcceleratedGstreamer.html) |
| RTSP stream | 例如 `rtsp://camera.local:8554/live` | 检查目标主机能否访问该地址，摄像头与 `/usr/bin/ffmpeg` 需支持 [RTSP over TCP](https://ffmpeg.org/ffmpeg-protocols.html#rtsp) |
| Sample stream | 无需填写 | 测试图使用 `/usr/bin/ffmpeg` 的 `lavfi` 和 `testsrc2` |

RTSP 只接受 `rtsp://`、DNS 主机名或 IPv4、可选端口与简单路径。拒绝用户名、密码、查询串和片段。摄像头到 SSH 主机这段链路使用明文 RTSP，只在可信网络中使用。不要把密钥放进路径。地址会传给目标主机上的 FFmpeg，可能对能查看进程参数的用户可见。扩展不会将地址写入 Webview、项目配置或运行记录。预览像素经 SSH 返回 VS Code。即使使用模拟检测，打开真实摄像头也会传回现场画面。

## 理解监控和失败状态

- **Target FPS** 是推理帧率上限。**End-to-end FPS** 由最近至多 10 个结果在扩展宿主上的到达时间计算，包含 SSH 和预览处理。**Frame age on host** 从 Runner 收齐一帧开始，计至生成推理结果与主机读数，未计入前端采集缓冲及 SSH 回传时间。
- **Frames skipped** 累计 Runner 丢弃的待处理帧。采集线程只保留最新的一帧。处理或网络跟不上时旧帧会被覆盖。每个预览有 640 × 360 × 3 字节 RGB 数据，Base64 编码后约 0.92 MB。链路较慢时可先降到 2–5 FPS。
- **Reconnects** 统计本次运行的采集重试次数。遇到 EOF、读取错误或 8 秒收不到完整帧，依次等待 250、500、1000 毫秒重试，整次运行最多三次。重连期间界面隐藏旧画面和框。重试耗尽后检查 **Deployment log**，排除故障再重试。SSH 连接本身断开时需手动重新连接并确认部署。
- **SSH host telemetry** 显示目标主机的实测指标。GPU、内存或温度无法读取时显示 **Unavailable**。曲线保留最近 40 个样本。模拟耗时不能用于推算硬件吞吐。
- 关闭实时面板会取消正在进行的采集。单次任务时限 30 分钟，请在超时前停止保存。达到 100,000 帧时由控制器结束采集。超时或取消不会产生完整结果。每个环境维护最新一次视频运行记录，建议在下一次运行前验证。

## 数据与校验

[Runner](../../python/runner/runner.py) 使用固定参数启动采集进程。采集输出为 640 × 360 的 RGB8，推理时上下各补 140 行 RGB 114，复用文件视频的 640 × 640 输入和同一 TensorRT 上下文。FFmpeg 对非 16:9 源等比缩放并补边。CSI 管道指定 640 × 360 输出，建议先核对传感器输出比例。

[Controller](../../packages/controller/src/video.ts) 通过 `video.start` 发起实时任务，用 `video.next` 逐次请求下一帧，`video.poll` 返回检测、指标和预览。[帧校验](../../packages/controller/src/capture.ts)会恢复上下填充并核对推理帧 SHA-256，随后扩展将同一帧编码为 PNG 并叠加检测框。控制器在处理完上一帧后才继续请求。

`video.finish` 成功后，远端 `deploy/video.json` 保存部署标识、运行 ID、帧数、检测数、平均延迟与逐帧记录摘要。实时输入的 `videoSha256` 字段是随机的 32 字节来源标识，与地址无关。逐帧摘要包含输入像素摘要、检测、计时和采集指标，记录不保存原始像素。**Verify result** 复核部署和回执，无需重新打开摄像头或再次推理。它不能证明检测准确率。

## 可重复验收

- `npm run vscode:ssh-smoke` 在隔离窗口验证安装版 VSIX、回环 SSH、两环境的测试源、停止保存与结果复核。开发环境还覆盖中途取消、保持连接与重启。设置 `JETANVIL_TEST_RESTRICTED=1` 可检查受限工作区行为。
- `.venv/bin/python -m pytest -q tests/integration/test_runner_live.py` 验证测试图、替身采集进程、帧率和重连边界、无效输入与进程清理。
- 可选的 `.venv/bin/python -m pytest -q tests/integration/rtsp_loopback.py` 需要可访问系统包的 Python 环境、`python3-gi`、`gir1.2-gst-rtsp-server-1.0`、GStreamer 基础及 good 插件和 FFmpeg。测试只监听回环地址，在第二帧后主动断开 RTSP 客户端，检查重连、后续画面摘要和最终回执。
- 本机验收使用合成画面与模拟检测。USB、CSI 实体采集以及 Jetson 上的原生 TensorRT 性能需要对应设备另行实测。
