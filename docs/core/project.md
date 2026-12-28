# P2.5 · jetanvil.yaml 与环境模型

一个项目可以只有一个环境，也可以把多个环境放在同一份配置里。Core 先展开继承关系，再按每个环境的最终字段生成 [P2.4 Resolver](resolver.md) 需要的 `Environment`。设备清单、软件源证据、实际选中的包和下载成本留在配置之外。

## 快速验证

在仓库根目录使用 Node 24 或 26，首次运行先执行 `npm ci`。下面三条命令分别选择单环境、查看发布环境的继承来源、解释开发环境为何需要 trtexec 所在的软件包。

```sh
npm run demo -- --project examples/yolov8-tensorrt/single/jetanvil.yaml
npm run demo -- --env orin-nano-release --show-config
npm run demo -- --env orin-nano-dev --why libnvinfer-bin
```

[示例程序](../../examples/yolov8-tensorrt/resolve.ts)默认读取同目录的多环境配置。用 `--project PATH` 指定其他文件，路径相对于调用者的工作目录。该程序使用冻结的 JetPack 6.2.1 快照和模拟的 Orin Nano 8GB 清单。省略设备文件时，示例为需要复用 Engine 的环境模拟兼容状态。传入 `--device PATH` 后，所有环境都严格使用该文件里的状态。可选的 `--facts PATH` 用于[补充设备的 Debian 版本](resolver.md#设备包含快照以外的版本)。

## 单环境简写

[完整单环境示例](../../examples/yolov8-tensorrt/single/jetanvil.yaml)直接在根节点声明目标、模型和推理设置。

```yaml
version: 1
project: { name: yolov8-onnx }
environment: orin-nano-dev
target:
  hardware: jetson-orin-nano-series
  jetpack: "6.2.1"
  l4t: "36.4.4"
  minMemoryMiB: 8192
model:
  path: models/yolov8.onnx
  opset: 17
  inputShape: [1, 3, 640, 640]
inference: { engine: build, precision: fp16 }
capabilities:
  run: [cuda.runtime]
```

省略 `environment` 时，环境名为 `default`。示例已导出 ONNX，预编译 C++ 应用自行管理 CUDA 缓冲区，因此显式请求 `cuda.runtime`。TensorRT 的构建和运行能力由推理设置推导。配置检查不打开模型，不读取设备，也不会启动构建。

## 多环境继承

[完整多环境示例](../../examples/yolov8-tensorrt/jetanvil.yaml)的等价精简写法如下。

```yaml
version: 1
project: { name: yolov8-onnx }
defaultEnvironment: orin-nano-dev

defaults:
  target:
    hardware: jetson-orin-nano-series
    jetpack: "6.2.1"
    l4t: "36.4.4"
    minMemoryMiB: 8192
  model:
    path: models/yolov8.onnx
    opset: 17
    inputShape: [1, 3, 640, 640]
  inference: { backend: tensorrt, precision: fp16, plugins: false }
  capabilities:
    run: [cuda.runtime]

environments:
  orin-nano-dev:
    inference: { engine: build }
  orin-nano-release:
    extends: orin-nano-dev
    inference: { engine: existing }
```

**覆盖顺序**从低到高为内置默认值、`defaults`、最上层父环境、沿继承链的各层子环境、当前环境、显式调用选项。父环境可以在子环境之后声明。每个命名环境都能被单独选择，公共的不完整字段应放进 `defaults`。

| 情况 | 处理 |
| --- | --- |
| 缺省字段 | 继承上一层的值 |
| 对象 | 分字段合并。例如改变 engine 会保留 precision 和 plugins |
| 标量 | 子层覆盖父层，false 也会生效 |
| 数组 | 整体替换。更改 inputShape 不保留父层的其他维度 |
| 分阶段能力列表 | 按阶段替换。写 `build: []` 清空继承的显式构建需求，其他阶段不变 |
| null | 非法，不能用作删除标记 |
| extends | 一个直接父环境，可以多级继承。不存在的父环境和循环会报错 |
| 默认环境 | 只有一个命名环境时自动选中，多个时必须显式指定存在的 defaultEnvironment |
| 单、多环境字段混用 | 配置错误，避免顶层字段与 defaults 产生优先级歧义 |

例如发布环境只改了 engine。开发环境自动推导出的 `tensorrt.engine.build` 不会进入发布环境。如果父层另外显式请求了该能力，子层需要用 `capabilities.build: []` 清除冲突。自动推导的能力仍由合并后的推理策略决定。

## 字段与能力推导

[Project Schema v1](../../contracts/project/v1.schema.json) 定义字段和类型，JSON Schema 可用于编辑器提示。配置版本与 Registry schemaVersion 分开演进。未知键会被拒绝。

| 字段 | 语义 |
| --- | --- |
| version、project.name | 整数 1 和非空项目名称 |
| environment、defaultEnvironment、extends | 环境名以小写字母开头，可含小写字母、数字、短横线和下划线，最多 64 个字符 |
| target.hardware | Registry 硬件短键，示例展开为 `hw:nvidia:jetson-orin-nano-series` |
| target.jetpack、target.l4t | 精确的点分版本字符串。建议始终加引号，避免 YAML 将 6.2 当作数字 |
| target.channel | ga、dp、beta 或 rc，默认 ga |
| target.architecture、target.mode | 默认 arm64 和 native。容器配置可表达，当前 Debian 求解器会报告不支持 |
| target.minMemoryMiB | 可选的正整数。8192 是示例对目标设备的筛选条件，不代表模型内存实测值 |
| model | 可选。声明后需要相对于项目目录的 .onnx 文件路径，禁止绝对路径、反斜杠和路径穿越。format 默认 onnx，opset 和正整数数组 inputShape 可选 |
| inference | 可选。声明后必须选择 engine。backend 默认 tensorrt，plugins 默认 false。precision 可选 fp16、fp32 或 int8，是否有 Provider 支持由快照决定 |
| capabilities | 按 build、deploy、run、verify 分组的数组。每项可用点分 ID 或带 capability 和可选 precision 的对象 |

合并后必须具有 hardware、jetpack 和 l4t，以及至少一个能力需求。无需描述推理的项目可只用显式能力。例如可用 `capabilities: { build: [{ capability: tensorrt.engine.build, precision: fp16 }] }` 单独查询构建依赖。

| 推理策略 | build 根需求 | run 根需求 | 设备前提 |
| --- | --- | --- | --- |
| engine 为 build | tensorrt.engine.build，附带指定的精度 | tensorrt.runtime | 配置提供 ONNX 模型路径 |
| engine 为 existing | 不自动请求构建能力 | tensorrt.runtime | 清单中 engine 必须为 compatible |
| plugins 为 true | 构建时另加 tensorrt.plugins | 另加 tensorrt.plugins | 是否实际需要标准插件由项目声明 |

同一阶段、同一能力的重复声明合并。给定精度优先于未指定精度，两条不同的显式精度会报错。精度限制只添加到对应的构建需求。复用 Engine 时，由调用方确认模型、精度和目标是否匹配。不会把 FP16 要求传播到 CUDA 驱动或所有运行时依赖。

## 选择环境与解释来源

```sh
node examples/yolov8-tensorrt/resolve.ts --all --show-config
node examples/yolov8-tensorrt/resolve.ts --project examples/yolov8-tensorrt/jetanvil.yaml --json
node examples/yolov8-tensorrt/resolve.ts --env orin-nano-release --plugins --why libnvinfer-plugin10
```

- `--project` 单独使用时只求解该项目的默认环境。`--env NAME` 显式选择，`--all` 独立处理全部命名环境，两者互斥。结果按实际环境名索引。
- 直接运行 `npm run demo` 会复现 P2.4 的四种场景，保留 dev、release、devAfterRelease、releaseAfterRelease 四个输出键。这是示例入口的行为。若另外传入设备清单，则只在该清单上分别求解 dev 和 release。
- `--show-config` 仅展开配置，默认显示选中的一个环境。输出包括 lineage、字段最后写入来源 origins、能力来源 needOrigins 和可交给 Resolver 的 environment。来源采用 JSON Pointer，未显式声明的内置默认值不占用来源条目。插件调用选项标为 `option:plugins`。
- `--plugins` 临时开启推理的标准插件需求。Core 也接受 `parseProject(text, { plugins: false })`，只关闭自动添加的插件，保留显式能力请求。
- `--why 包名` 解释求解后的安装或复用路径。JSON 输出可结合环境的 needOrigins 继续追到 YAML 原文。

[Core API](../../packages/core/src/index.ts)采用纯输入接口。调用者负责读取 UTF-8 配置并传入文本。

```ts
import { parseProject, selectEnvironment } from "@jetanvil/core";

const project = parseProject(text);
const selected = selectEnvironment(project, "orin-nano-release");
const result = resolver.resolve(selected.environment, device);
```

省略选择函数的第二个参数会使用默认环境。展开结果和索引只读。每次求解独立接收设备状态，发布环境不会自动接收开发环境的构建产物。

## 诊断与验收

结构校验、继承及字段完整性检查覆盖整份项目。错误以 `ProjectConfigError.issues` 返回，包含 code、path、message 和可定位时从 1 开始的行列号。未知能力、目标不匹配或已有 Engine 缺失由 Resolver 分环境诊断。示例退出码 0 表示成功，1 表示有环境无法求解，2 表示输入或配置错误。

采用 UTF-8、单文档 YAML 1.2，拒绝重复键、非字符串键、自定义标签、锚点、别名和 YAML 合并键。路径不会展开变量或执行命令。解析器限制输入为 256 KiB、32 层嵌套、10,000 个值，每个键最多 256 个 UTF-16 码元。多环境展开后的继承链条目、输入维度及显式能力项合计不超过 100,000。

| 验收场景 | 默认新增 | 开启标准插件后新增 |
| --- | ---: | ---: |
| 空清单求解 dev | 45 | 45 |
| 空清单求解 release | 39 | 40 |
| 已装发布依赖后求解 dev | 6 | 5 |
| 已装发布依赖后求解 release | 0 | 0 |

[TypeScript 对照](../../packages/core/test/project-parity.test.ts)以保留的 [P2.4 手写环境](../../examples/yolov8-tensorrt/project.ts)独立生成基准，逐项比较需求、计划、成本与所有包的解释。[命令行回归](../../tests/integration/test_p25_project.py)核对两种模式的完整 JSON 字节摘要，以及自定义文件、环境选择、错误和清单行为。P2.4 与独立 APT 模拟的交叉验证继续运行。验收范围为离线配置和求解，示例不含模型权重、Engine 或真机推理结果。
