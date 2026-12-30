# P2.3 · JetPack 6.2.1 的 Debian 依赖与 Provider

本次交付是可离线重建的[增强快照](../../data/snapshots/registry-v2-jetpack-6.2.1.json)。它继承 [P2.2 父快照](../../data/snapshots/registry-v2.json)的全部实体、关系和原始证据 ID，新增 Debian 声明、包内文件和能力映射。共 729 条证据、1,389 条关系和 38 条验证记录。设备状态与安装选择留在图外。

目标按 [NVIDIA JetPack 6.2.1 发布说明](https://developer.nvidia.com/embedded/jetpack-sdk-621) 选取 L4T 36.4.4、CUDA 12.6、TensorRT 10.3。仓库布局依据 [Jetson Linux r36.4.4 的软件包说明](https://docs.nvidia.com/jetson/archives/r36.4.4/DeveloperGuide/SD/SoftwarePackagesAndTheUpdateMechanism.html)。能力声明仅覆盖 Orin Nano 系列、JetPack 6.2.1 GA、此 L4T、原生 ARM64。8GB 是项目示例的输入，设备型号和内存仍待探测。

## 从 YOLOv8 项目追到包内文件

在仓库根目录运行[示例](../../examples/yolov8-tensorrt/trace.py)。第一条命令只需 Python 3.10+。后两条在 Ubuntu 上使用临时 ARM64 软件源、索引和 dpkg 状态，调用 `apt-get --simulate --no-download --no-remove --no-install-recommends`。不更新系统软件源，不下载或安装目标包。

```sh
python3 examples/yolov8-tensorrt/trace.py
python3 examples/yolov8-tensorrt/trace.py --simulate
python3 examples/yolov8-tensorrt/trace.py --simulate --plugins
```

假设有预编译的 C++ 应用，直接调用 CUDA Runtime 管理缓冲区和流，输入已导出的 YOLOv8 ONNX，opset 17、固定形状 1×3×640×640。开发环境构建并运行，发布环境已有匹配目标和运行时的 Engine，默认不需要标准插件。没有引入训练、导出、C++ 编译或 Python 运行依赖。示例没有读取真实模型，无法确认算子支持、插件需求或实际精度。

| 能力 | Provider 短键 | DEB | 检查的入口文件 | 使用条件 |
| --- | --- | --- | --- | --- |
| `tensorrt.engine.build` | trtexec | libnvinfer-bin | /usr/src/tensorrt/bin/trtexec | 从 ONNX 构建，偏好 FP16 |
| `tensorrt.onnx.parse` | nvonnxparser | libnvonnxparsers10 | libnvonnxparser.so.10 | 解析 ONNX |
| `tensorrt.runtime` | nvinfer | libnvinfer10 | libnvinfer.so.10 | 完整运行时，构建与运行 |
| `tensorrt.plugins` | nvinfer-plugin | libnvinfer-plugin10 | libnvinfer_plugin.so.10 | 项目需要标准插件时 |
| `cuda.runtime` | cudart | cuda-cudart-12-6 | libcudart.so.12 | 示例 C++ 应用 |
| `cuda.driver` | cuda-driver | nvidia-l4t-cuda | libcuda.so.1 | 目标 BSP 驱动 |
| `cuda.cudla` | cudla | libcudla-12-6 | libcudla.so.1 | TensorRT 动态链接 |
| `jetson.dla.compiler` | nvdla-compiler | nvidia-l4t-dla-compiler | libnvdla_compiler.so | TensorRT 动态链接 |

完整绝对路径、包 SHA-256、能力范围和 9 条 `requires` 声明见[目录](../../data/enrichment/jetpack-6.2.1/catalog.json)。沿 `provides` 反查 Provider，再按阶段沿 `requires` 展开。示例在某项能力缺少匹配或存在歧义时失败。通用 Resolver 仍需结合项目、设备已有环境、BSP 保护和冲突进行选择。

例如 `provider:nvidia:trtexec` 通过 `artifactRef` 指向 `libnvinfer-bin` 的内容 ID，`filePath` 在该包的 `files[]` 中唯一命中。该文件带执行位，静态检查可见 `--onnx`、`--fp16`、`--saveEngine` 和 `--skipInference`。软件包、目录和可执行文件三类证据支持构建候选。它们无法证明所有层都采用 FP16。TensorRT 包的版本原文是 `10.3.0.30-1+cuda12.5`，CUDA Runtime 包为 `12.6.68-1`，不会改写版本后缀。

**为什么 GPU 推理还需要两个名字中带 DLA 的库？** 索引里的 `libnvinfer10` 没有 Depends 字段。包内 `libnvinfer.so.10` 指向 `libnvinfer.so.10.3.0`，其 ELF 的 DT_NEEDED 同时列出 `libcudla.so.1` 和 `libnvdla_compiler.so`。只看 Debian 声明会漏掉这条加载链。目录单独表达库需求，未声明设备有 DLA 加速能力。

### 开发与发布模拟

| 场景 | 从空状态模拟发布 | 从空状态模拟开发 | 在模拟发布状态上补齐开发 |
| --- | ---: | ---: | ---: |
| 默认，无标准插件需求 | 39 | 45 | 6 |
| 假设需要标准插件 | 40 | 45 | 5 |

空状态结果包含基础操作系统和 BSP 包。默认增量包含 `libnvinfer-bin`、`libnvonnxparsers10`、`libnvinfer-plugin10`、`libnvinfer-lean10`、`libnvinfer-dispatch10`、`libnvinfer-vc-plugin10`。`libnvinfer-bin` 的精确版本依赖会把多个运行时变体和标准插件一起带入开发环境。发布环境已含插件时增量减少一个包。

`devAfterRelease` 来自以模拟发布结果重建的 dpkg 状态，另与两次空状态结果的差集交叉核对。两种场景的 `unmatchedNeeded` 均为空，只表示对应实查文件中的 DT_NEEDED 名称都能在同组实查路径中找到。未验证加载器搜索路径、符号版本、动态加载、驱动初始化、设备内存或模型执行。实际发布前还需确认 Engine 兼容性。以上数量不能直接用作目标设备的安装清单。

## APT 覆盖与证据

| ARM64 索引 | 读取记录 | 收录 DEB |
| --- | ---: | ---: |
| NVIDIA r36.4 common / main | 219 | 164 |
| NVIDIA r36.4 t234 / main | 210 | 6 |
| Ubuntu ports jammy / main | 5,968 | 358 |
| Ubuntu ports jammy / universe | 57,941 | 51 |
| 合计 | 64,338 | 579 |

四份索引均为 partial。收录 516 个 arm64 和 63 个 all。Ubuntu 仅含 jammy 发行仓库，未合入 updates、security 或设备已装版本。NVIDIA r36.4 可包含多个 BSP 版本，本例限制 BSP 到 36.4.4，同时保留原有的全部 48 个 DEB 根和目录指定的实查根。共同出现在快照中的历史元包不自动归属于 JetPack 6.2.1。

用 libapt 解析并比较 ARM64 条件，保留 OR 组中所有合格候选，按包摘要去重并递归遍历 Depends 和 Pre-Depends。处理架构限定、Multi-Arch 和带版本的虚拟包。比如 `cuda-cudart-dev-12-6` 声明 `Provides: libcudart.so.12-dev (= 12.6.68)`，虚拟包按声明版本匹配。无版本的 Provides 不能满足带版本要求。Debian Provides 与 JetAnvil 的能力映射分开处理。

- 父快照的 163 组 Depends 中，无候选组由 77 降至 0。未覆盖的目标名由 57 降至 25，余下均位于已有其他可行候选的 OR 组。
- 增强图覆盖 1,810 组 Depends 和 80 组 Pre-Depends，共 1,966 个选择器。每组至少有一个候选。完整图仍有 28 个备选名称未覆盖。没有将冲突包、推荐包或建议包当成必装项。
- 保留 76 条 Conflicts 和 115 条 Breaks 关系，另有 88 个包声明 Provides、109 个包声明 Replaces。覆盖检查逐组进行，不能据此认定所有包可同时安装。

一个容易混淆的例子是 `libcuda.so.1`。实查确认 `nvidia-l4t-cuda` 包内包含这个文件，目录据此将它关联到 `cuda.driver`。本次索引中没有同名 Debian 包或虚拟包声明，所以该名称仍在缺失备选项中。文件存在、Debian 名称匹配和项目能力匹配分别判断。

[采集记录](../../data/enrichment/jetpack-6.2.1/capture.json)的 `/indexes` 保存签名来源和索引属性，`/rows` 保存入选的 Debian 字段，`/inspections` 保存检查过的成员。每条证据用 JSON Pointer 指向采集记录或目录，并在有原件时关联上游快照。

1. 使用固定主密钥指纹和 gpgv 验证 InRelease，从签名正文核对仓库身份、发行、组件、架构、索引 SHA-256 和长度。共 3 份 InRelease，Ubuntu 两个组件共享同一份。图中按 4 个索引各记录一次签名检查和一次索引摘要检查。该步骤不保证上游数据仍为最新。
2. 15 个 DEB 逐个核对长度、SHA-256、包名、版本、架构，记录 15 次 digest 与 15 次 inspection。其余 564 个包仅保存索引声明。使用 dpkg-deb 读取归档，在包内解析链接，用 readelf 检查 32 条路径，得到 31 个不同 ELF 摘要。`libcuda.so` 和 `libcuda.so.1` 指向同一成员。未执行包内文件或维护脚本。
3. `provides` 和 `requires` 以 declared 记录，同时引用目录、适用范围和文件证据。Debian 表达式逐条对照原始行，文件路径和摘要对照检查结果。快照不含设备实测、安装计划或执行命令。

## 复现

按[仓库说明](../development.md#重建和核对快照)安装 Python 工具和系统 python3-apt。以下命令在仓库根目录执行。常规重放只读本地冻结输入。完整校验绑定三份材料，核对 JSON Pointer、原始值与内容摘要。

```sh
cli=.venv/bin/jetanvil-registry
parent=data/snapshots/registry-v2.json
profile=data/enrichment/jetpack-6.2.1
child=data/snapshots/registry-v2-jetpack-6.2.1.json

"$cli" enrich "$parent" --profile "$profile" --check "$child"
"$cli" validate "$child" \
  --source source:jetanvil:registry-0.1=data/baseline/registry-0.1/registry.json \
  --source "source:jetanvil:jp621:capture=$profile/capture.json" \
  --source "source:jetanvil:jp621:catalog=$profile/catalog.json"
```

要写出新文件，将 `--check "$child"` 换成 `--out /tmp/jetanvil-jp621.json`。程序拒绝改写父快照。父快照、目录和采集记录均按字节固定，任一变动都会中止。变更版本或刷新来源需要单独审查数据和摘要。

如需复查原始包，另需 Ubuntu 的 ubuntu-keyring、gpg、gpgv、dpkg-deb、binutils 和约 1 GiB 的可用临时空间。下面第一条 Python 命令按需从官方源下载 23 个缓存文件，合计约 140 MiB。只使用匹配冻结摘要的文件。如果上游轮换，需使用保留的匹配缓存。仓库不附带厂商二进制。第二条命令全程离线重采，除本次检查时间外逐项比较，然后按原采集时间重建并比对快照。

```sh
cache=/tmp/jetanvil-23
python3 tools/fetch_jp621.py "$cache"
"$cli" enrich "$parent" --profile "$profile" --verify-cache "$cache" --check "$child"
```

本次子快照的文件 SHA-256 为 `f68a3ca88cdaa1e55a709be45645ae94b07a87d7d547aee9d7e8195798747c92`。图身份为 `registry:sha256:975b10a91f0106f9a170d2ac60abb2cce11334c27b6f29671ea6ec20b118b4b6`。二者分别按文件字节和[图身份规则](v2.md)计算。

[独立 APT 回归](../../tests/integration/test_p23_apt.py)重新解析所有声明并检查候选可达性。[端到端回归](../../tests/integration/test_p23_enrichment.py)核对重放、原件、文件和能力映射、父快照保护与两种模拟。[TypeScript 测试](../../packages/contracts/test/registry.test.ts)从同一 JSON Schema 消费快照并独立复算图身份。
