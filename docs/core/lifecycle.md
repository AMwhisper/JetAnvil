# P2.6 · 任务图与部署生命周期

[预览入口](../../examples/yolov8-tensorrt/lifecycle.ts)读取 [P2.5 的示例项目](../../examples/yolov8-tensorrt/jetanvil.yaml)，由 [Core](../../packages/core/src/lifecycle.ts) 展开任务前置条件，调用 [Resolver](resolver.md)，根据当前文件摘要和上次成功记录判断能否跳过构建或部署。整个过程可以在 Ubuntu 工作站离线完成，不连接设备、不写缓存、不执行命令。

示例针对 JetPack 6.2.1、L4T 36.4.4、Orin Nano 8GB。假设已有导出的 YOLOv8 ONNX 和预编译 C++ 应用，模型输入为 `[1,3,640,640]`，构建时偏好 FP16。示例没有附带模型、应用或 Engine。FP16 偏好和模拟结果均不能证明真机精度、性能或安装可行性。

## 先看两个环境

在仓库根目录使用 Node 24 或 26，首次运行先执行 `npm ci`。

```sh
npm run plan -- --all
npm run plan -- --env orin-nano-dev --task build
npm run plan -- --env orin-nano-release --task verify
npm run plan -- --all --scenario after-release
npm run plan -- --all --scenario repeat --task run --task verify
node examples/yolov8-tensorrt/lifecycle.ts --all --json
```

这两条命令预期返回退出码 1，可用来检查失败路径。第一条仍会给出开发环境的可行计划。

```sh
npm run plan -- --all --scenario model-changed
npm run plan -- --env orin-nano-release --task build
```

| 场景 | orin-nano-dev | orin-nano-release |
| --- | --- | --- |
| first，默认预览 deploy | 新增 45 包，构建后再部署 | 新增 39 包，使用已有兼容 Engine |
| after-release | 复用 39 包，新增 6 包，构建后再部署 | 复用 39 包，新增 0 包，仍需确认部署 |
| repeat | 复用 45 包，跳过准备、构建和部署 | 复用 39 包，跳过准备和部署 |
| model-changed | 复用 45 包，模型摘要变化，重建并重新评估部署 | 模拟旧 Engine 与新模型不兼容，阻塞 |
| repeat 下请求 run 和 verify | 两项均列入计划，共享一次前置检查 | 两项均列入计划，无构建步骤 |

默认场景从空包清单开始，包含基础系统和 BSP 包。加 `--plugins` 后首次部署开发仍为 45 包，发布为 40 包，已装发布依赖时开发只需新增 5 包。包数来自求解结果，详情及警告保留在 JSON 的 `resolution` 中。

[场景生成器](../../examples/yolov8-tensorrt/scenarios.ts)只构造内存输入。`after-release` 要求项目中有且仅有一个使用已有 Engine 的环境，只继承其已装包坐标。`repeat` 假定所选环境曾完整部署成功，并分别提供历史记录和当前文件摘要。`model-changed` 以此为起点更换模型，同时把原 Engine 标为不兼容。所有场景都使用明确标记的模拟清单和占位内容摘要。每次调用互相独立。

## 任务图

任务图由合并后的 `inference.engine` 决定。环境改名、使用[单环境简写](../../examples/yolov8-tensorrt/single/jetanvil.yaml)或调整 YAML 声明顺序都不会改变依赖规则。

```text
engine = build
configure ── prepare ── build ── deploy ──┬── run
                                         └── verify

engine = existing
configure ── prepare ── deploy ──┬── run
                                └── verify
```

| 请求 | 纳入计划的工作 |
| --- | --- |
| configure | 展开配置，选择目标和能力。无需 Registry、设备或文件摘要 |
| prepare | 显式请求时检查完整环境。作为前置任务时只求解当前任务需要的阶段。新增包数为 0 时跳过安装 |
| build | 只求解 build 阶段，在目标端用选中的 trtexec 从 ONNX 构建 Engine。单独构建不要求应用文件 |
| deploy | 准备部署和运行依赖，按策略取得 Engine，再部署 Engine 和预编译应用。不会启动应用 |
| run | 部署就绪后启动应用。每次显式请求都保留该动作 |
| verify | 部署就绪后做独立的部署检查，额外求解 verify 阶段。无需启动常驻应用，每次请求都保留该动作 |

**单独构建比完整部署少 4 个包。** 在示例空清单上，`build` 只需 41 个包。随后部署会补齐 CUDA 应用运行所需的 4 个包。构建依赖不变时两次得到的构建指纹相同。若提供首次构建成功的记录和匹配的 Engine 摘要，第二次可以跳过构建。只在 verify 阶段声明的未满足需求不会影响独立 build、deploy 或 run。显式把 prepare 加入请求会检查所有阶段。

`--task` 可重复指定，默认目标为 deploy。仅展开请求及其传递前置任务，去重后按稳定拓扑顺序输出。run 与 verify 同时出现时先展示 run，两者没有互相等待的依赖。[TaskGraph](../../packages/core/src/task-graph.ts) 拒绝空图、未知任务、重复定义、重复边、缺失前置节点和环。仅声明 capabilities 的项目可以调用 configure 和 prepare。已有 Engine 策略下请求 build 会返回 task 诊断，整个请求不生成部分可执行步骤。

## 增量判断

[指纹实现](../../packages/core/src/fingerprint.ts)对固定字段顺序的 UTF-8 JSON 计算 SHA-256。构建与部署使用独立的版本标记。修改构建方式或部署内容定义时应递增相应版本。

| 指纹 | 纳入计算的输入 |
| --- | --- |
| 两者共有 | 稳定设备 ID、目标五个字段、Registry 快照 ID、相应阶段选中的能力、Provider、文件路径及摘要、DEB 版本和对应的传递硬依赖 |
| jetanvil/tensorrt-build/v1 | build 阶段、ONNX 内容摘要、格式、opset、输入形状、后端、精度和插件策略 |
| jetanvil/deploy/v1 | deploy 和 run 阶段、环境名、实际 Engine 和应用内容摘要 |

依赖按身份排序。包从新增变成复用、软件包枚举顺序、成本、证据解释和 YAML 写法不影响指纹。相同内容改名不强制重建。只替换应用会重新部署，保留有效的构建结果。仅按包坐标匹配时会保留 Resolver 的提示，包坐标本身不能证明真机文件字节相同。

跳过任务需要同时满足以下条件。

1. 上次成功记录的项目、环境、设备 ID 和清单来源与本次一致。仅接受版本 1 和 `status: succeeded`。模拟与实测清单隔离。
2. 当前任务输入指纹与记录一致。
3. 构建还要求当前工作区的 Engine 摘要与成功记录一致，设备没有报告缺失、未知或不兼容。部署还要求目标位置的 Engine 和应用摘要都与本次待部署文件一致。

缺少当前产物观测、文件被修改或记录不匹配，均会重新列入计划。需要重建时，deploy 显示 `awaiting-build`，暂不提供部署指纹。得到新 Engine 的实际摘要并确认构建成功后才能重新计算部署指纹。计划不会用旧 Engine、模型或构建指纹推测新输出。

发布环境始终先由 Resolver 检查 `device.engine === "compatible"`。这一结论由调用方针对当前模型、精度、目标和 Engine 给出。文件存在、摘要匹配或历史成功记录都无法替代兼容性判断。未报告、missing、unknown 或 incompatible 会阻塞 prepare 及其后续步骤，禁止自动回退到构建。

## 使用自己的清单和产物

`--project PATH`、`--env NAME`、`--all`、`--plugins` 与[配置示例](project.md)一致。未选环境时采用项目默认值。`--all` 与 `--env` 互斥。同一次显式输入会传给所有选中的环境，若各环境的模型、设备或历史不同，请分开调用。

传入 [设备清单](resolver.md) 后停用全部示例摘要和兼容性假设，不能再指定 `--scenario`。以下命令中的路径由调用方提供，均相对于当前工作目录。可用 `--facts PATH` 补充 Debian 版本事实。

```sh
npm run plan -- --device device.json --task prepare
npm run plan -- --device device.json --device-id nano-01 --task build --model models/yolov8.onnx
npm run plan -- --env orin-nano-release --device device.json --device-id nano-01 \
  --engine detector.engine --app detector --task verify
npm run plan -- --device device.json --inputs inputs.json --task deploy --json
```

示例入口只对显式指定的 `--model`、`--engine`、`--app` 文件流式计算摘要，不跟随 YAML 内模型路径自动打开文件。也可在 `--inputs` 的 JSON 对象中直接提供这些值。两处同时指定时必须一致。摘要只用于识别内容，不解析 ONNX 或验证二进制文件能否执行。

| inputs.json 字段 | 含义 |
| --- | --- |
| deviceId | 稳定的物理设备身份，构建和部署必需。也可用 --device-id 指定 |
| modelSha256 | ONNX 内容，构建必需 |
| applicationSha256 | 待部署的预编译应用，部署必需 |
| engineSha256 | 工作区已有的构建输出，或发布环境要复用的 Engine。发布部署必需 |
| deployed | 可选，目标位置当前的 engineSha256 和 applicationSha256，缺省时重新部署 |
| previous | 可选，上一次已确认成功的任务记录。缺省时不跳过构建或部署 |

所有摘要均为 64 位小写十六进制。下面以示例开发环境的模拟值展示一份完整输入。真实接入时由调用方独立采集当前观测，只在对应任务成功且产物已确认后保存记录。首次部署可以省略 previous 和 deployed。

```json
{
  "deviceId": "simulated-orin-nano-8gb",
  "modelSha256": "fbf5c8c1555008c2203ebb98f2e42615a7df3ea0edb5cfa73fba5f8e020fb51e",
  "engineSha256": "d81c9053414a6e803288046456feafe8294b8b1950c4ae3fa867807c018d31b8",
  "applicationSha256": "10d66fd8d32e862fab98c214d1a720dfed70061540da9274e75653a89a2dbcb2",
  "deployed": {
    "engineSha256": "d81c9053414a6e803288046456feafe8294b8b1950c4ae3fa867807c018d31b8",
    "applicationSha256": "10d66fd8d32e862fab98c214d1a720dfed70061540da9274e75653a89a2dbcb2"
  },
  "previous": {
    "version": 1,
    "project": "yolov8-onnx",
    "environment": "orin-nano-dev",
    "deviceId": "simulated-orin-nano-8gb",
    "source": "simulated",
    "build": {
      "status": "succeeded",
      "fingerprint": "3338cd08834bd5e5a7f1ecab18239ac1592f531e11455a8e21b70f8b7707c067",
      "engineSha256": "d81c9053414a6e803288046456feafe8294b8b1950c4ae3fa867807c018d31b8"
    },
    "deploy": {
      "status": "succeeded",
      "fingerprint": "f65b630789aaeea602b0c3b728a91177db722c36649f67b0ee2d530fe899ecf2"
    }
  }
}
```

## Core 接口和预览状态

```ts
import { parseProject, parseDevice, parseLifecycleInputs, planLifecycle } from "@jetanvil/core";

const project = parseProject(yaml);
const config = planLifecycle(project, { tasks: ["configure"] });
const preview = planLifecycle(
  project,
  { environment: "orin-nano-dev", tasks: ["verify"] },
  { resolver, device: parseDevice(inventory), inputs: parseLifecycleInputs(observations) },
);
```

调用方传入已加载的 [Resolver](resolver.md)。[公共接口](../../packages/core/src/index.ts)还导出 `lifecycleGraph`、`TaskGraph`、`buildFingerprint` 和 `deployFingerprint`。单独调用指纹函数时传入同一次求解的环境与成功计划，计划必须包含相应阶段的 Provider。

JSON 顶层 `preview: true` 表示只读预览。`plans` 按环境名索引，包含完整配置需求、显式请求、任务顺序、直接依赖、状态和原因。存在准备步骤时附带原始求解结果，便于复核包增量和 Provider。人类可读输出只显示指纹前 12 位，程序应使用 JSON 中的完整值。

- `planned` 表示列入计划，仍需执行或在前置步骤完成后重新评估。
- `up-to-date` 表示当前证据允许跳过该步骤。
- `blocked` 表示条件不足，原因可从 diagnostics 追溯，后续依赖任务也会被阻塞。
- 退出码 0 表示预览可行，1 表示至少一个环境受阻，2 表示参数、配置或外部输入错误。预览成功不代表任务已经执行。

[单元测试](../../packages/core/test/lifecycle.test.ts)覆盖阶段隔离、独立调用、丢失或变化的文件与跨设备复用保护。[命令行测试](../../tests/integration/test_p26_lifecycle.py)比较 P2.5 的完整求解结果，并验证显式文件输入和只读行为。后续调度、执行、远程文件传输和成功记录持久化由 Controller 负责，边界见 [ADR 0001](../decisions/0001-boundaries.md)。
