# P2.21 · 设备实时监控

在 VS Code 扩展 0.2.21 中，**Device Explorer → Device monitoring** 显示当前 SSH 主机的实时读数。同一台设备上的所有项目共享这一组读数，包括操作系统和其他程序产生的负载。可以先观察空闲状态，再启动应用进行对照。仅凭这些指标无法确定某个进程的资源占用。

![Ubuntu 工作站通过回环 SSH 连接时，两个诊断程序运行期间的实际传感器数据](images/device-monitoring.png)

上图使用隔离 VSIX 验收中采集的连续 32 组读数渲染。连接的是 `amd64` 工作站，GPU 和功耗来自 `NVIDIA GPU 0`，温度来自 `x86_pkg_temp`。右上角的 `edge` 是工作区的逻辑目标。

## 操作步骤

1. 在受信任的 Project v2 文件夹或工作区中执行 **JetAnvil: Open Device Explorer**，点击 **Connect via SSH**，使用[已核验的 OpenSSH 主机](ssh.md)。已有连接时打开页面就会采样。即使工程未配置 `runtime.entry`、尚未部署文件、没有模型或未启动应用，也能查看指标。
2. 看到 **Live** 后等到第二次采样。默认间隔为 1 秒，**Interval** 可选 1、2、5 秒。时间戳记录扩展宿主收到读数的时刻，按显示 VS Code 界面的电脑所在时区展示。图中最多保留 60 组读数。悬停可查看有效样本数与范围。延迟、缺失读数或来源变化可能导致曲线断开。
3. 点击工程行检查不同进程，或在 **Project logs** 中固定日志。工程选择和日志来源相互独立，设备读数保持连续。折叠 **Device monitoring** 只隐藏图表。**Refresh** 重新检查工程文件，不调整采样间隔。
4. **Pause** 关闭监控通道并保留当前读数。**Resume** 重新建立通道并开始新的历史序列。离开设备页、隐藏或关闭面板时停止采样并清空图表。返回设备页时，先前活动的监控自动启动，手动暂停的监控仍保持暂停。
5. **Disconnect** 同时关闭主连接、监控、应用及终端。重连后重新采样，不恢复之前的读数或进程。

## 各项指标的含义

| 英文界面 | 单位 | 采集方式与范围 |
| --- | --- | --- |
| **CPU usage** | % | 用 `/proc/stat` 的两次全核累计计数计算忙碌时间占比，排除空闲和 I/O 等待。首次采样显示 **Warming up**。计数回退或无增量时暂缺 |
| **GPU usage** | % | Jetson 从 Tegra GPU 负载读取千分数后换算。支持的 x86 工作站从 NVIDIA GPU 0 读取利用率 |
| **Memory** | MiB | 由 `/proc/meminfo` 的 `MemTotal` 减去 `MemAvailable` 得到已用量，另列总量。该项表示系统内存 |
| **Temperature** | °C | 从 Linux thermal zone 读取一个有效测点并显示其名称。优先选择 GPU、TJ、CPU、x86 package、SoC，再尝试其他区域。没有可读测点的 x86 主机可回退到 GPU 0 温度 |
| **CPU clock** | MHz | 对可读的在线核心频率取算术平均。优先使用 `scaling_cur_freq`，缺失时使用 `cpuinfo_cur_freq`。具体精度取决于 [Linux CPUFreq 驱动](https://docs.kernel.org/admin-guide/pm/cpufreq.html) |
| **GPU clock** | MHz | Jetson 读取 GPU 的 devfreq `cur_freq`。x86 使用 NVIDIA GPU 0 的图形时钟 |
| **Power** | W | 按下方的测量来源解读。传感器不可读时显示 **Unavailable**，不会根据利用率或功率模式估算 |

**功耗的测量范围取决于来源。** Orin Nano 和 Orin NX 的 `VDD_IN` 表示模组输入功耗。Runner 在 INA3221 中查找同名通道，读取标有该名称的功率值，或用同一通道的毫伏数乘以毫安数再除以 1,000,000 得到瓦数。不会累加重叠的分项功率。通道定义见 [NVIDIA Jetson Linux r36.4.4 电源与性能指南](https://docs.nvidia.com/jetson/archives/r36.4.4/DeveloperGuide/SD/PlatformPowerAndPerformance/JetsonOrinNanoSeriesJetsonOrinNxSeriesAndJetsonAgxOrinSeries.html)。

有独立 NVIDIA 显卡的 x86 工作站可通过已有的 `/usr/bin/nvidia-smi` 查询第一张显卡，单次查询限时 750 毫秒。**NVIDIA GPU 0** 的功耗只覆盖这张显卡，不包含 CPU、其他显卡及其余系统。参数说明见 [NVIDIA System Management Interface](https://docs.nvidia.com/deploy/nvidia-smi/index.html)。这两类功耗不应直接作为整机能耗对比依据。

## 连接和故障处理

- 扩展复用已核验的 SSH 配置，为监控创建独立连接。Runner 在内存中运行，可选方法 `device.sample` 只接受空参数对象。采样不要求 sudo，不写入设备配置，不启动推理。每次只等待一个请求，不会积压待执行采样。
- **单项 Unavailable** 表示该测点缺失、无权读取或数值无效。先核对顶部真实主机、架构和指标来源。配置为 Orin 的工作区连接到 Ubuntu 回环主机时读到的是 Ubuntu 的传感器。
- **监控栏 Unavailable** 表示独立通道未能建立或读取失败。检查 SSH 并发连接限制和 Runner 能力。使用 **Retry** 重新开始，已有终端和主连接可继续使用。若主连接本身断开，则需重连。
- 监控仅维护当前连接的内存历史。采样不会触发新的部署审批，也不会改变工程操作的页面版本。

## 验收

按[安装版扩展验收步骤](../../README.md#验收安装版扩展)准备依赖，在 Ubuntu 桌面运行 `npm run vscode:processes`，可附加 `-- /path/to/project-a /path/to/project-b`。测试使用工程副本、两个诊断入口和临时 SSH 服务。它检查两个进程是否共享一条监控通道，暂停和隐藏期间是否停止请求，以及重连后无应用时能否继续读取 CPU 与内存。GPU、温度、时钟和功耗按实际硬件可用性记录。

在 Orin Nano 8GB 真机上，可先连接并记录空闲值，再依次启动[两个标准库示例](processes.md)，切换工程并停止其中一个，观察剩余进程的 PID 和采样时间。核对 GPU 来源为 `Tegra`、功率来源为 `VDD_IN`，按相近时段与设备本地工具交叉检查。Ubuntu 回环测试和模拟传感器测试无法验证真机上的驱动路径、权限与读数精度。
