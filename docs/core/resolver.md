# P2.4 · Registry 查询和最小增量求解

自 P2.5 起，[示例入口](../../examples/yolov8-tensorrt/resolve.ts)从 [jetanvil.yaml](../../examples/yolov8-tensorrt/jetanvil.yaml) 展开环境。下文引用的手写 TypeScript 环境继续作为独立验收基准。[配置参考](project.md)介绍单环境简写、继承和覆盖。

[TypeScript Core](../../packages/core/src/index.ts) 读取调用者提供的 Registry、项目环境和设备清单。Core 不读取设备、访问软件源、调用 APT 或安装软件。示例和测试负责输入输出。所有结果只描述指定快照、清单和策略下的依赖集合。

## 先看结果

在仓库根目录使用 Node 24 或 26，首次运行前执行 `npm ci`。下列示例只需工作区依赖和随仓库保存的数据。

```sh
npm run demo
npm run demo -- --plugins
npm run demo -- --why libnvinfer-lean10
npm run demo -- --why libcudla-12-6
node examples/yolov8-tensorrt/resolve.ts --json
```

[项目输入](../../examples/yolov8-tensorrt/project.ts)沿用 [P2.3 的假设](../registry/enrichment-6.2.1.md)。JetPack 6.2.1 GA、L4T 36.4.4、Orin Nano 系列、原生 ARM64。示例以标称 8 GiB 选择设备，这个条件由项目指定。Registry 对硬件的证据只到系列，模型执行所需显存和可用内存均未测量。

| 环境与清单 | 新增 | 复用 | 下载估算 | 安装占用估算 |
| --- | ---: | ---: | ---: | ---: |
| orin-nano-dev，空清单 | 45 | 0 | 126.22 MiB | 494.72 MiB |
| orin-nano-release，空清单 | 39 | 0 | 114.31 MiB | 446.32 MiB |
| orin-nano-dev，已装发布依赖 | 6 | 39 | 11.91 MiB | 48.40 MiB |
| orin-nano-release，已装发布依赖 | 0 | 39 | 0 | 0 |

空清单是为了对照 APT 而构造的状态，包含从基础系统到 BSP 的成本。开发使用预先导出的 YOLOv8 ONNX，构建入口请求 `tensorrt.engine.build`，要求工具支持 FP16 选项。实际采用的逐层精度未知。两个环境都运行预编译 C++ 程序，运行入口请求 `tensorrt.runtime` 和 `cuda.runtime`。示例不需要 Python、PyTorch 或编译器。发布环境要求调用者确认已有兼容 Engine，状态缺失时返回 `engine` 诊断。

默认新增的六个包为 `libnvinfer-bin`、`libnvonnxparsers10`、`libnvinfer-lean10`、`libnvinfer-dispatch10`、`libnvinfer-plugin10` 和 `libnvinfer-vc-plugin10`。启用 `--plugins` 后，两个阶段额外请求 `tensorrt.plugins`，发布变为 40 个包。开发本来就通过 `libnvinfer-bin` 引入标准插件，总数仍为 45。已有发布依赖时新增 5 个包，下载约 7.19 MiB，安装占用约 30.49 MiB。

## 查询和解释

`@jetanvil/core` 导出下列 API。输入是解码后的对象。[示例入口](../../examples/yolov8-tensorrt/resolve.ts)演示如何从文件构造它们。项目配置在本阶段使用展开后的强类型 `Environment`，供未来 CLI 与 VS Code 共享。

| 调用 | 返回或检查 |
| --- | --- |
| `new Registry(graph, expectedSnapshotId)` | 调用共享结构校验器，检查重复 ID、关键引用和 DEB 身份，复算图摘要。示例额外固定 P2.3 的可信 ID |
| `registry.matchTarget(target)` | 核对 Release、Platform 和 Hardware，以及带硬件范围的 targets_platform 关系 |
| `registry.query(need, target)` | 返回 matches 和 rejected。每项匹配含 Provider、DEB、文件、提供能力的关系和适用的 requires |
| `registry.relationsFrom(id)`、`registry.evidence.get(ref)` | 从选择回查关系、JSON Pointer 和证据原值 |
| `parseDevice(json)`、`matchDevice(registry, env, device)` | 先检查清单形状，再核对目标、内存、清单完整性、BSP 和 Engine |
| `new Resolver(registry, facts).resolve(env, device, options)` | 独立求解一个环境。成功返回 capabilities、install、reuse、cost、warnings 和搜索统计，失败只返回上下文及 diagnostics |
| `explain(plan, packageName)` | 返回一条回到项目入口的短路径、关系 ID、行动和匹配依据。未选中的包返回 undefined |

例如 `--why libnvinfer-lean10` 可以追到构建需求、trtexec、libnvinfer-bin 和该包的精确版本依赖。发布不需要构建时没有这条路径。`--why libcudla-12-6` 可以追到运行时 nvinfer 的 cuDLA 库需求。这个加载要求独立于设备是否具有 DLA 计算单元。

每个能力选择保存作用阶段、可选精度、上游请求、Provider、文件路径及摘要、原始凭据和其他合格 Provider 的最优整套成本。如果备选方案无法满足硬约束，其成本为 null。每个包的 reasons 保存直接的 Provider 需求以及选中的依赖组、组内候选、命中选择器和关系 ID。对同一阶段的重复需求去重，构建和运行分别保留解释，同一 DEB 只计费一次。

## 使用设备清单

可将以下 JSON 保存为 `/tmp/jetanvil-device.json`。这是一个故意简化的模拟清单，假设已装 TensorRT 主包且尚无其他包，用于观察固定版本和文件证据的复用。

```json
{
  "source": "simulated",
  "target": {
    "hardwareRef": "hw:nvidia:jetson-orin-nano-series",
    "releaseRef": "release:nvidia:jetpack:6.2.1:ga",
    "platformRef": "platform:nvidia:l4t:36.4.4",
    "architecture": "arm64",
    "mode": "native"
  },
  "memoryMiB": 8192,
  "inventory": "complete",
  "engine": "compatible",
  "installed": [{
    "packageName": "libnvinfer10",
    "packageVersion": "10.3.0.30-1+cuda12.5",
    "architecture": "arm64",
    "files": [{
      "path": "/usr/lib/aarch64-linux-gnu/libnvinfer.so.10",
      "present": true
    }]
  }]
}
```

```sh
npm run demo -- --device /tmp/jetanvil-device.json --why libnvinfer10
```

传入 `--device` 后，两个环境分别从同一份输入清单求解。此例开发新增 44 个包，发布新增 38 个包，均复用 1 个。若把 `engine` 改为 `missing`，开发仍可求解，发布会停止。两个方案均成功时退出码为 0，出现不可解的环境时为 1，输入读取或初始化失败为 2。JSON 输出可与 `--why` 一起使用。

- `source: observed` 表示外部采集的设备清单。对于 L4T，必须能确认 nvidia-l4t-core 的平台版本。模拟的空清单允许该包缺失。未知包清单请用 `inventory: partial`，Core 会拒绝断言最小增量。
- `installed` 仅放置已配置完成的包。支持 arm64 和 all，同名只能出现一次。可附 `packageSha256`、`multiArch`、`debProvides` 和文件观测。错误的包摘要、明确缺失的实查路径或链接目标、冲突的文件摘要都会阻止相应的复用。
- match 分为 new、digest、coordinate、inventory。软件包坐标相同并不能证明设备上文件未变。fileState 分为 planned、unmeasured、present、digest-match。缺少设备文件观测时不会自动标为已检验。
- `engine` 的 compatible、incompatible、unknown、missing 是调用者对当前模型、精度和目标的结论。可选的 `freeBytes` 按新增包的 Installed-Size 总和限制候选，未计解压峰值、下载缓存或 Engine 构建空间。

### 设备包含快照以外的版本

[libapt 预处理工具](../../tools/debian_facts.py)使用系统 python3-apt 排序版本并解析 Debian Provides。默认的[冻结数据](../../examples/yolov8-tensorrt/debian-facts.json)包含 849 个版本文本和 87 条不同的 Provides 原文。它不包含求解结果。示例用文件 SHA-256 核对这份数据。

若比较涉及未收录的版本或 Provides 声明，请从可信的本地清单重新计算。保留原有冻结文件。

```sh
snapshot=data/snapshots/registry-v2-jetpack-6.2.1.json
device=/tmp/jetanvil-device.json
facts=/tmp/jetanvil-device-facts.json
/usr/bin/python3 tools/debian_facts.py "$snapshot" --device "$device" --out "$facts"
/usr/bin/python3 tools/debian_facts.py "$snapshot" --device "$device" --check "$facts"
npm run demo -- --device "$device" --facts "$facts" --why libnvinfer10
```

自定义 facts 由调用者提供并负责核验。snapshotId 防止跨图误用，不能单独证明版本排序可信。快照以外的已装包可按已知声明满足普通依赖。若其自身的依赖、Breaks 和 Conflicts 未知，结果会附带警告。已装包不能凭包名替代指向特定内容的 Provider。

## 如何确定最小增量

1. 按项目目标过滤范围、阶段和精度。只接受有已验证 ARM64 包和实查文件证据的本地 Provider。按阶段递归展开 requires，按阶段和能力键处理重复项与循环。
2. 联合枚举合格的 Provider 分配，固定各 Provider 的制品 ID。已装包均受保护，禁止替换、升级、降级和卸载。遇到同坐标多个摘要时，必须有清单摘要消除歧义。
3. 对 Depends、Pre-Depends 的每组 OR 搜索可行选择，处理版本、架构和虚拟包，并双向检查 Conflicts 与 Breaks。已选包可以满足后续需求，循环不会导致无限展开。只计硬依赖。
4. 优先最少新增包，其次最小安装占用，最后最小下载量。已知成本优先于未知成本。按确定顺序遍历，相同成本保留先到的解。搜索使用当前成本作为下界剪枝。默认最多 50,000 个搜索状态，可用 `maxStates` 调整。超限返回 `limit`，即使已找到一个候选也不发布为最优解。

这里的最小值受限于本快照和上述保护策略。install 按包名排序，未生成解包、Pre-Depends 配置时序或维护脚本执行顺序。unmatchedNeeded 只比较实查文件中 DT_NEEDED 的名称，不能验证动态加载器、ABI 或设备运行。真正执行前仍需要目标设备的 APT 校验。Core 不做网络查询、包安装、Engine 构建或模型推理。

## 验收

```sh
npm run typecheck
npm test
.venv/bin/python -m pytest -q tests/integration/test_p24_debian.py tests/integration/test_p24_resolver.py
```

[Debian 交叉检查](../../tests/integration/test_p24_debian.py)用 libapt 核对 2,591 个依赖及冲突选择器在 579 个 DEB 上的匹配集合。[端到端检查](../../tests/integration/test_p24_resolver.py)独立调用 P2.3 的 `trace.py --simulate`，逐项比较两种插件配置下的包名和版本、阶段、能力、Provider、入口路径、文件摘要以及已有发布依赖时的复用与增量。另用自定义清单验证两个环境的失败隔离。

[Core 单元测试](../../packages/core/test)覆盖查询、图身份、设备负面证据、虚拟包、成本与空间约束、循环和冲突回退。合成案例验证了多个 Provider 或 OR 分支共享依赖时，求解器会比较整套成本。
