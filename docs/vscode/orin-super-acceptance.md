# Orin Nano Super 真机验收

这次验收使用独立 VS Code 配置，从 Ubuntu 工作站经 SSH 跳板连接一台 Orin Nano Super。设备运行 Ubuntu 24.04.5 LTS、L4T 39.2.2 和 6.8.12 系列的 Tegra 内核。Registry 由 L4T 推断 JetPack 7.2.2。下文版本与传感器数值均针对本次测试的设备镜像。

## P2.32.1 · 0.2.35 真机验证

在 Ubuntu 工作站的 VS Code 1.151.1 中，用独立配置安装本地 VSIX。验收驱动调用扩展命令、操作 VS Code 确认列表并检查扩展返回的状态。扩展通过指定跳板与已验证主机密钥的 SSH 主机通信。两套环境均选择 **SSH host**，执行模式为 `native`。另用独立 SSH 会话核对存储和服务状态。

### 复现输入

使用[独立的 v1 示例](../../examples/orin-super/jetanvil.yaml)，保留原来的 [JetPack 6.2.1 示例](../../examples/yolov8-tensorrt/jetanvil.yaml)。设备为 Orin Nano Super 8 GB，Linux 可用物理内存总量约 7422 MiB，CUDA 运行库为 13.2.86，TensorRT 为 11.4.1.31。版本推断不代表安装了完整 JetPack SDK。

- [五项已装文件证据](../../data/profiles/orin-nano-7.2.2.json)来自这台设备上的 dpkg 记录和实测文件摘要。构建需要 CUDA 与 TensorRT 运行库、ONNX 解析器、TensorRT Python 绑定和 `/usr/bin/trtexec`。运行需要前两项。版本、架构、文件和摘要不符时，先检查镜像和软件来源，不要手工放宽摘要。该清单不用于生成 APT 安装操作。
- 模型来源为 [mobilint/YOLOv8n 的固定导出](https://huggingface.co/mobilint/YOLOv8n/blob/d39c9254ebe3d8fc057e6f07e09f2b34ac5ce37d/yolov8n.onnx)，[模型卡](https://huggingface.co/mobilint/YOLOv8n/tree/d39c9254ebe3d8fc057e6f07e09f2b34ac5ce37d)标注 AGPL-3.0。使用前请核对上游条款。Git 和 VSIX 均不包含真实模型、ARM64 应用或 Engine。
- 在工作站准备该导出的本地文件。用独立的 Python 3.10 环境安装 `numpy==1.26.4`、`onnx==1.17.0` 和 `protobuf==7.37.1`。从仓库根目录执行下列命令，替换源文件路径。脚本只接受清单中的源摘要，检查静态形状、opset 17 有效性与输出摘要，不覆盖已有文件。

```sh
python3 examples/yolov8-tensorrt/native/prepare_yolov8n.py /path/to/yolov8n.onnx examples/orin-super/models/yolov8.onnx
```

在与设备匹配的 ARM64 环境中[编译 C++ 示例](deployment.md#编译示例程序)，把二进制复制到工作站的 `examples/orin-super/bin/yolov8-onnx`。本次直接在目标机的临时目录编译并比对两端摘要。应用要求静态输入 `[1,3,640,640]` 和输出 `[1,84,8400]`，输入输出均为 FP32。TensorRT 11 的解析器确认 64 个卷积或矩阵乘法层的首个输入及输出为 FP16。此检查不测量单个 GPU 内核的累加精度。

### 通过扩展部署

1. 选择 **JetAnvil: Select Project Configuration**，打开真机示例。连接 SSH 后选 **SSH host → Inspect**，在 **Jetson diagnostics** 查看内核、进程跟踪、用户运行目录和构建工具。不要选择模拟设备。此处缺少 systemd 用户会话不妨碍前台推理。
2. 在 `orin-nano-dev` 准备工作区，执行 **Preview changes → Sync artifacts**。首次传输 6,429,063 字节模型和 83,008 字节应用，重复预览无需上传。设备上的 OverlayFS 对 `O_TMPFILE` 返回 `EOPNOTSUPP`，实际走了[私有临时文件与硬链接发布](artifacts.md)。
3. 选择 **Build FP16 engine**，核对主机、环境和文件摘要。解析器检查通过后，Runner 使用 `/usr/bin/trtexec` 构建并跳过推理。首次构建任务约 261 秒，Engine 大小为 87,026,532 字节。
4. 依次执行 **Check compatibility → Deploy application → Use sample → Run inference → Verify result**。兼容性检查和推理分别执行上传的应用，需确认文件可信。**Use sample** 选择[真实咖啡照片](../../examples/yolov8-tensorrt/images/coffee.png)，600 × 400 原图缩放为 640 × 427 后补边至 640 × 640。
5. 在 `orin-nano-release` 准备工作区，选择 **Reuse engine**，重复步骤 4。兼容性检查前，环境只允许暂存。发布端不再上传模型或重新编译。重连后再从开发环境重复步骤 2–5，两份缓存均命中，两个设备目录内的 Engine 独立复算得到相同的 SHA-256。

| 文件或输入 | 本次 SHA-256 |
| --- | --- |
| 上游 FP32 ONNX | `7c535d68ea6e1ab58525e8e9d5b880a6424b3bb0f47276639aa037e394b70e72` |
| 显式 FP16 ONNX | `7235d6d9ae1370f8d073274be90fb4b5661628d059ae0dba7bcf7d4e4667345e` |
| ARM64 ELF | `426065afe96b5da0ff01d3328ef8ec9c9cd2ada9e896345057f978e06de24ad6` |
| Engine | `6f27a7861db75378647946fb2a1f49878ae123d458338c7ce0db530b001f3edb` |
| 补边后 RGB 像素 | `434c85b747d77578910dc1673e5b36b6ea1d06b20fe7ffce48317727a4f5ed72` |

### 结果与边界

| 环境 | 首次验证均值 | 最终 VSIX 重连后均值 | 最终结果 SHA-256 |
| --- | ---: | ---: | --- |
| `orin-nano-dev` | 12.78 ms | 18.59 ms | `9228fea714bdbe6dffddde9ca85980fc8c84b5bd21bf20dbfb9e7909f1735a55` |
| `orin-nano-release` | 15.41 ms | 17.19 ms | `f77e805d2de1308a23052a4b48aec610a9bb29ae2a24036b8e131613b41c9235` |

两端均返回杯子（COCO 41，92.29%）和餐桌（COCO 60，73.58%）。640 × 640 输入坐标中的框分别为 `[180,125,451,454.5]` 和 `[0,107,628,528]`。工作站上，原始 FP32 模型在 ONNX Runtime 中对应的最高分为 92.39% 和 73.25%。每次运行的 ID、耗时和结果摘要各自独立，复核步骤会重新读取对应结果。

每次预热 1 次，再对同一帧计时 5 次。均值包含主机和 GPU 间的数据传输、TensorRT 执行和 CUDA 同步，排除 SSH、模型加载、图片解码、缩放补边及后处理。单图验收不代表数据集精度、长期帧率、不同设备的 Engine 可移植性或相机与视频输入兼容性。

### 临时用户会话

使用独立的 Project v2 工作区，在 **Device Explorer → SSH user session** 确认开启 25 分钟限时会话。部署[心跳示例](../../examples/services/heartbeat.py)，通过扩展安装并启动用户服务。服务运行时，提前结束会话被拒绝。断开后再次连接，管理器倒计时继续，PID 一致，设备日志有心跳。停止并移除服务，再刷新、结束临时会话。独立检查确认服务 unit 已移除、运行目录已释放、用户管理器和临时单元均为 `inactive`，没有开启 lingering。

设备的用户管理器自身会占用 `init.scope`。手动结束时只排除该项，其余活跃服务和 scope 继续阻止关闭。未等待自动到期，也未测试重启或断电恢复。长期使用仍需正常的 systemd 用户登录配置。详见[操作说明](services.md#jetson-上的用户会话)。

### 验收后清理

独立 SSH 会话复算了两份最新结果、模型、应用程序与四份 Engine 文件的 SHA-256。核对工作区标识、心跳发布摘要、文件清单和链接归属后，已移除本次测试工作区及心跳工程和日志。复现时需要重新传输和构建。

## 0.2.34 基线验收范围

基线为 JetAnvil 0.2.34。文件部署使用原包，终端与用户服务使用基于同一版本的 Runner 兼容性测试包。前端和 Controller 未改动。两个示例来自 [clock 与 reader](../../examples/orchestration)，使用随机项目 UUID、独立目录和设备回环端口。测试没有将用户工程、模型或密钥放入示例。

| 检查项 | 操作与证据 |
| --- | --- |
| 文件部署 | 两个工程各含 Python 入口和版本标记。第一次各上传 2 个文件，设备上独立计算的 SHA-256 与预览一致。重复预览无待传文件，第二版每个工程只上传 1 个标记文件 |
| 远程终端 | VS Code 中打开交互式 Bash。标准输入输出均为 PTY，架构为 `aarch64`，实际目录与选定发布的 `releases/<id>/files` 一致，关闭后终端进程退出 |
| 设备监控 | Device Explorer 按 1 秒间隔采集 5 帧，暂停及恢复后时间戳继续前进。读到 CPU 和 GPU 利用率、729.6 MHz CPU、306 MHz GPU、7422 MiB 可见内存、45.8–46.1 °C GPU 温度及 3.39–3.63 W 的 VDD_IN 功耗。数据来自低负载采样，不能用来估计推理功耗 |
| CUDA | 驱动 API 13.2，nvcc 13.2.86，计算能力 8.7。8 个 FP32 数值完成主机到设备再返回的校验，PTX 内核逐元素乘二结果正确 |
| TensorRT | Python 绑定 11.4.1.31 和 `/usr/bin/trtexec` 11.4.1。通过 Python API 构建、序列化、重新加载并执行 `ReLU(-x)`，另用 CLI 分别构建 FP32 和显式 FP16 的合成 ONNX 网络并从 Engine 推理。三次均逐元素比对 8 个输出 |
| 应用层协作 | `clock` 在回环端口提供 UTC 时间，`reader` 解析有效时间后才向 `JETANVIL_HEARTBEAT_FD` 写入 `ok`。关闭 VS Code 后独立核对服务 PID、日志和端口输出，两个服务均持续运行 |

## 0.2.34 镜像差异与处置

**终端和服务监督。** 该内核关闭了 `CONFIG_PROC_CHILDREN`，不会提供 `/proc/self/task/<pid>/children`。兼容版保留子进程托管，在缺少这个文件时通过 `waitid` 判断是否仍有子进程，在清理阶段按 `/proc/<pid>/stat` 的父进程信息寻找候选。发信号前仍须确认归属。测试覆盖正常关闭、断线、信号终止、脱离会话的子进程和无关工程隔离。

**用户服务。** 当前 SSH 账号缺少 `pam_systemd.so`，直接启动用户管理器时日志提示 `Trying to run as user instance, but $XDG_RUNTIME_DIR is not set.` 此时仅给 SSH 客户端设置环境变量无效。验收在确认原账号没有用户会话、管理器或已配置的应用自启动项后，使用限时的 systemd 临时单元运行该账号的用户管理器，由 `user-runtime-dir@<uid>.service` 提供运行目录。未安装软件包，也未修改 PAM、SSH 或 lingering。

当新 SSH 会话缺少 `XDG_RUNTIME_DIR`，兼容版仅在确认 `/run/user/<uid>` 是本人所有的 0700 目录、其下的 systemd 目录和私有 socket 符合要求后，才为 `systemctl --user` 使用该路径。扩展不会自动启动管理器。持续部署前，需要由设备提供方配置正常的用户会话并确认重新登录后仍可使用用户服务。

**TensorRT 11。** 实测直接沿用旧参数时，CLI 报 `Unknown option: --fp16`。[旧版推理示例](engine.md) 指向 `/usr/src/tensorrt/bin/trtexec`，且使用 `--fp16`。本次对显式 FP16 ONNX 的校验在设备上直接调用 CLI 完成。0.2.34 的流程对这台镜像不兼容，简单删除参数也不能保证任意 FP32 模型按 FP16 执行。

## 0.2.34 工作区恢复记录

先在 **Device Explorer → Workspace orchestration** 按依赖关系启动服务，确认下游日志中出现新的时钟数据，再用 **Check health → Save checkpoint** 保存第一组发布。关闭窗口后用相同的 VS Code 用户配置和本地工作区重新打开，再发布第二版。版本号为发布摘要前 12 位。

| 成员 | 第一次部署 | 第二次部署 | 联合回滚后 |
| --- | --- | --- | --- |
| clock | `6c8eb5ef448d` | `4091d109f780` | `6c8eb5ef448d` |
| reader | `78fa64956673` | `76703a5fd7f3` | `78fa64956673` |

第二组服务健康后，选择 **Preview rollback**，关闭窗口并重连。确认已保存的检查点仍在，旧预览没有沿用。重新预览并确认 **Roll back workspace**。设备端 `current`、服务固定版本和程序读取的版本标记都回到第一组。两个进程通过健康检查，重启计数均为 0。工作站上的两个版本标记仍是第二版。详细交互见[工作区联合回滚](workspace-rollback.md)。

跨窗口验收需要保留 VS Code 的工作区状态。本次使用独立用户数据目录，并在普通扩展宿主中重新打开同一工作区。只在 `--extensionTestsPath` 测试进程间重启时没有保留该记录。

这两个工程只依赖 Python 标准库。真机结果只覆盖源码发布和服务固定版本的联合恢复，未验证 Python 虚拟环境换版、生产模型的正确性、相机或串口、开机自启及断电恢复。

## 0.2.34 收尾检查

通过 VS Code 先停止下游，再停止上游，按相同顺序移除服务。另在交互终端创建一个在独立会话中等待 80 秒的子进程。关闭终端后，距创建约 13 秒时，独立 SSH 检查确认父子进程均已退出。

清理时核对了项目 UUID、四个发布摘要、临时管理器的 PID 与 systemd 调用标识。仅移除本次测试的目录、日志和临时单元。回环端口已释放，用户管理器和用户运行目录单元均回到 `inactive`，未开启 lingering。以后启动服务仍需可用的用户管理器。工作站完整 Python 回归共 685 项通过。
