# 0.2.32 · JetPack 版本匹配与依赖检查

两个工程部署到一台 Jetson 时会共享 BSP 和系统运行库。打开 [JetPack 示例工作区](../../examples/jetpack/jetanvil.workspace.yaml)，查看 **Compare Projects → Device → JetPack compatibility**。页面按当前 Profile 合并所有启用的工程，切换到另一个工程查看日志不会移除其他成员的版本要求。

## 在工作站比较版本

无需连接设备。打开 **Release matrix** 可查看候选版本，点 **Show all releases** 可与其他发布版本对照。[目录](../registry/compatibility.md)中的 Ubuntu、CUDA、TensorRT 和 cuDNN 均为 NVIDIA 默认值。

| Profile | 共同满足声明的出厂组合 | 点击 **Try Orin sample** 后 |
| --- | --- | --- |
| `development` | 6.2.1 GA，L4T 36.4.4 | 匹配 CUDA 12.6 和 TensorRT 10.3 |
| `portable` | 6.0 GA、6.1、6.2、6.2.1、6.2.2、6.2.3 | 6.2.1 属于候选集合 |
| `legacy` | 6.0 GA，L4T 36.3 | 样例版本高于指定版本 |
| `modern` | 7.2、7.2.1、7.2.2 | 样例不满足 Ubuntu 24.04 和 CUDA 13 要求 |
| `conflict` | 无 | `runtime` 要求 CUDA ≥ 12.6，`board` 要求 CUDA < 12.6 |

用 **JetAnvil: Switch Workspace Profile** 切换。**Check workspace host** 读取当前扩展宿主机。在 VS Code Remote SSH 中，宿主机是运行扩展的远端机器。连接部署 SSH 后只提供 **Check SSH device**。连接或配置改变后需重新检查。示例和本机检查都不能批准 SSH 写入。

## 配置工程

在 Project v2 的根节点、`defaults` 或环境中填写以下字段。在同一设备上使用多个工程时，可以在工作区 `devices.<slot>.target` 写共同约束。硬件、版本、渠道和架构须一致，内存下限取最大值。切换 Profile 时未选中的工程不参与计算。

```yaml
target:
  hardware: jetson-orin-nano-series
  architecture: arm64
  minMemoryMiB: 8192
  jetpack: "6.2.1"
  channel: ga
  l4t: "36.4.4"
  os: Ubuntu
  osVersion: "22.04"
dependencies:
  run:
    - {kind: sdk, name: cuda, version: ">=12.6,<13"}
    - {kind: library, name: tensorrt, version: ">=10.3,<11"}
```

- `target.jetpack` 和 `target.l4t` 选择明确版本。要跨版本筛选，可省略这两项并在依赖中声明范围。默认渠道为 `ga`，6.0 开发预览版需显式选择 `dp`。L4T 36.3.0 与官方简写 36.3 表示同一版本。
- 识别 `kind: sdk`、`kind: library` 中的 `jetpack`、`l4t`、`cuda`、`tensorrt` 和 `cudnn`，名称忽略大小写。支持数字版本、`=`、`==`、`>=`、`<=`、`<`、`>`、`<<`、`>>` 和逗号组合。计算库只比较主、次版本，需要补丁或 DEB 发布号时请使用 [APT 声明](apt.md)。数组覆盖时要保留仍然需要的依赖。
- 设备检查覆盖 `deploy`、`run`、`verify` 及显式指定 `build.location: target` 的构建依赖。扩展宿主机上的构建工具单独管理。容器和私有库不能用系统包证明兼容。其他第三方库、ROS 消息与 Python 包仍走各自的检查流程。
- 普通 Linux 工程不需要填写 JetPack。仅用于工作站的 CUDA 工程可显式指定 `architecture: amd64`，并去掉 Jetson 目标和 JetPack、L4T 要求。

## 读懂检查结果

1. **Not checked** 是离线候选。**Compatible** 表示当前观测满足所检查的声明。**Incompatible** 表示设备、版本或共享要求存在冲突。**Unverified** 表示缺少证据、清单不完整、存在多条运行库版本线或版本语法不支持。
2. Runner 读取设备树、L4T 发布文件、原生 dpkg 清单和系统信息。设备识别当前针对 Orin Nano。8GB 模组按标称 8192 MiB 判断，Linux 可用内存单独展示。无法唯一确认模组、BSP 与已安装核心包不一致时，检查不能通过。
3. 若仅能从 L4T 唯一映射到 JetPack，结果标注 **Inferred**。`target.jetpack` 可以据此匹配平台。若工程显式依赖 `kind: sdk, name: jetpack`，还需 `nvidia-jetpack` 元包证据。版本号如 `6.2.1+b38` 保留原始 dpkg 记录，并按 6.2.1 匹配。
4. CUDA、TensorRT、cuDNN 分别取 `cuda-cudart-X-Y`、`libnvinferN`、`libcudnnN` 或 `libcudnnN-cuda-M`。**Default** 和 **Observed** 可不同。对单独更新的计算库，以真实运行库包及声明范围为准。未收录的 JetPack 与 BSP 组合无法自动放行。
5. **Deploy Files**、应用启动和调试、启动已部署版本、服务安装与启动、启用自启、服务组启动及 APT 写入前会重新检查 SSH 目标。检查未通过时仍可预览文件、查看日志、打开终端和停止服务。APT 新增清单若会引入冲突，也会在写入前被拦截。Registry 不会执行刷机、升级 JetPack 或自动把 SDK 名称转换成 APT 包。

设备兼容性检查不能保证程序、模型、ABI 或 TensorRT Engine 可运行。v1 求解器保留 [JetPack 6.2.1 的 DEB 证据](../registry/enrichment-6.2.1.md)，并为 [Orin Nano 的 L4T 39.2.2 镜像](orin-super-acceptance.md)单独比对五项已装文件。例如 5.1 系列的发行数据可离线检查，实际连接仍要求目标机提供 `/usr/bin/python3` 3.10+ 及 [SSH 所需环境](ssh.md)。

## 命令行与工作站验收

在仓库根目录用 Node.js 24 或 26 运行。`--observation` 只读取导出的 Runner 观测，不向设备写入。它与 v1 解析器的 `--device` 输入格式不同。下面第三个命令应报告冲突并以 1 退出。

```sh
npm run --silent inspect -- --workspace examples/jetpack/jetanvil.workspace.yaml --profile portable
npm run --silent inspect -- --workspace examples/jetpack/jetanvil.workspace.yaml --profile development --observation examples/yolov8-tensorrt/orin-sample.json
npm run --silent inspect -- --workspace examples/jetpack/jetanvil.workspace.yaml --profile conflict
```

在 Ubuntu amd64 桌面会话中准备 VS Code、OpenSSH 客户端和系统 `python3-paramiko`。以下命令使用独立 VS Code 配置离线安装 VSIX，启动临时回环 SSH 服务。也可在最后一行追加 `-- /path/to/project-a /path/to/project-b` 测试两个本地工程的副本。

```sh
npm run vsix
npm run vscode:registry
```

测试先用真实 Runner 核对 Ubuntu 架构，再由测试专用 SSH 转发层替换指定的设备观测，分别模拟 6.0 GA 和 6.2.1，检查 CUDA 冲突、缺包和确认部署前换版。文件上传、当前版本切换和摘要校验使用 VSIX 中的真实 Runner。测试声明只写入临时副本，不安装系统包，不执行原工程入口。该流程没有验证 Jetson 硬件或原工程的运行结果。
