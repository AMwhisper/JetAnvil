# P2.17 · 工程与多工程工作区

JetAnvil 用 `jetanvil.yaml` 描述单个工程，用 `jetanvil.workspace.yaml` 选择一起检查的工程及其环境。独立使用工程时可以省略工作区。源码目录、依赖声明和 Git 仓库都可以保留原有布局。

本阶段提供静态导入、配置检查、依赖冲突分析与文件清单预览。**工作区检查通过只说明成员与接口配置匹配。** 依赖是否可用、目标平台是否匹配、文件是否齐全要分别查看。预览不会连接设备、上传文件、执行项目脚本或安装软件包。

## 在 Ubuntu 工作站上试用

在仓库根目录使用 Node.js 24 或 26，先用 `npm ci` 安装开发依赖。安装后可离线运行。示例不需要 Jetson、ROS 2、摄像头或 GPU。Python 与 ROS 2 元数据的静态提取需要系统 `/usr/bin/python3` 3.10+。

```sh
npm run --silent inspect
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml --profile release
npm run --silent inspect -- --profile interfaces-only
npm run --silent inspect -- --project examples/workspace/dashboard/jetanvil.yaml --env orin-nano-dev
npm run --silent inspect -- --discover examples/workspace/metrics
```

[示例工作区](../../examples/workspace/jetanvil.workspace.yaml)组织了一个 [Python 仪表盘](../../examples/workspace/dashboard/jetanvil.yaml)和一个 [ROS 2 接口工程](../../examples/workspace/metrics/jetanvil.yaml)。工作区使用 `dashboard` 和 `metrics` 作为成员别名。[Multi-root 文件](../../examples/workspace/metrics-lab.code-workspace)用于让编辑器同时打开多个目录。工程关联和环境选择保存在 JetAnvil 工作区配置里。

| Profile | dashboard | metrics | 检查结果 |
| --- | --- | --- | --- |
| `development`，默认 | `orin-nano-dev` | `default` | 仪表盘选中两个文件，接口工程选中三个文件。`dashboard.metric` 绑定到 `metrics.metric` |
| `release` | `orin-nano-release` | `default` | 仪表盘继承开发环境并关闭调试终端。两个工程仍使用同一个接口定义 |
| `interfaces-only` | 未选中 | `default` | 只读取接口工程，不要求加载仪表盘 |

[检查命令](../../examples/workspace/inspect.ts)把 JSON 输出到标准输出。`--silent` 去掉 npm 的命令前缀。无参数时检查上述示例，检查自己的工程请明确指定 `--project FILE`、`--discover DIR` 或 `--workspace FILE`，三者互斥。

- `--discover` 返回导入模式、拟议 YAML 和静态证据。`--project` 展开工程内的全部环境，`--env` 可限制为一个环境。默认用内置模拟设备做可用的 Registry 检查，可传 `--device FILE` 替换成[设备清单](resolver.md)。
- `--workspace` 接受 `--profile`、`--local` 和可重复的 `--allow-root`。它读取所选成员，检查目标、绑定关系与依赖约束。设备槽位只描述选择条件。
- 工作区关系检查不通过或联合依赖分析返回 `Conflict`、`Blocked` 时，命令退出码为 1。参数、配置或文件读取错误为 2。常规检查完成返回 0 时仍应检查 `pending`、`files.issues` 和依赖诊断。单工程预览可返回局部 Registry 结果，不能据此推断整个工程可部署。

## P2.17.1 · 四份配置契约

| 类型 | 文件 | 维护者与用途 |
| --- | --- | --- |
| [Project v2](../../contracts/project/v2.schema.json) | `jetanvil.yaml` | 工程维护者声明身份、环境、文件和需求 |
| [Workspace v1](../../contracts/workspace/v1.schema.json) | `jetanvil.workspace.yaml` | 团队选择工程成员、环境组合、逻辑设备和接口关联 |
| [Local Settings v1](../../contracts/local/v1.schema.json) | 本机 JSON 文件 | 用户指定工程副本和设备 ID，建议放在仓库之外 |
| [Lock v1](lock.md) | `jetanvil.lock` | 已求解的工程依赖，生成和校验规则见专页 |

工程、工作区和本地配置使用独立的 `version`。读取入口根据文档类型选择契约。Project v1 和 Workspace v1 虽然版本号相同，但根字段分别为 `project` 和 `workspace`，不能互换。未知字段会产生错误。

`@jetanvil/contracts` 提供相应的 TypeScript 类型与结构检查。`@jetanvil/core` 再检查身份、继承和跨对象引用。Project 和 Workspace 沿用[单文档 YAML 1.2 规则](project.md)，拒绝重复键、自定义标签、锚点、别名及合并键。配置文档上限为 256 KiB，最多 32 层嵌套和 10,000 个值。Local Settings 必须是 JSON，同样拒绝重复键。

## P2.17.2 · 工程身份与环境

最小工程只需一个持久 UUID 和非空名称。下面的 UUID 仅供演示。导入新工程时应保存导入预览生成的 UUID。

```yaml
version: 2
project:
  id: "a14634e9-2d97-4751-8673-45bf59fd70ae"
  name: cuda-tool
```

这份配置可以导入。没有声明 Registry 能力不影响部署和运行，此时 Core 在环境的 `pending` 中记录 `No registry capabilities`，`target` 不完整时再记录 `Target required`。从 0.2.44 起，VS Code 把两者合并为 **Release Review → Dependencies** 中的一行说明。工程声明了 `capabilities` 或 `inference`，却没有完整的 `target` 时，仍以 **Needs review** 提示。可参考[完整 CUDA 示例](../../examples/cuda-tool-v2/jetanvil.yaml)补齐平台和运行能力，无需模型。

| 字段 | 规则 |
| --- | --- |
| `project` | `id` 和 `name` 必填。可另设 `displayName`、`version`、`description` 和 `tags` |
| `adapters` | 按键组合 `generic`、`python`、`ros2`、`cmake`、`cuda`、`ai` |
| `interfaces` | `requires` 与 `provides` 分别声明所需与提供的接口。每个接口有局部键、`kind`、`name` 和可选 `version` |
| `target` | 可声明硬件、系统、架构、JetPack、L4T、ROS 发行版等。版本号应加引号 |
| `dependencies`、`capabilities` | 按 `build`、`deploy`、`run`、`verify` 分阶段声明具体包和抽象能力 |
| `files`、`models` | 文件选择规则和可选的具名模型资源。模型必须有工程相对路径 |
| `inference` | `model` 引用 `models` 中的键。构建 Engine 时必须选择模型。识别模型文件本身不启用推理 |
| `build`、`deployment` | 按环境选择 [Python、CMake 或自定义构建](../vscode/builds.md)，声明部署选项。绝对部署目录仅允许用于 `direct` 模式。引用的文件组必须存在 |
| `runtime`、`debug`、`tasks` | 描述运行、调试和自定义任务。`runtime.args` 是默认启动参数，`runtime.presets` 按名称列出可选的几组参数，见[启动参数](../vscode/processes.md#启动参数)。检查未知前置任务、禁用的前置任务及环，不执行命令 |
| `isolation`、`lock` | 描述隔离与版本管理策略。当前仅分析，详见[锁文件说明](lock.md) |

前三行是工程级字段。其余字段在单环境时直接写在根节点，环境名默认为 `default`，可用 `environment` 指定。多环境时在 `defaults` 里放公共字段，在 `environments.<name>` 里放差异。两个形式不能混用。

- 命名环境只能 `extends` 本工程内的一个父环境，支持多级继承，拒绝不存在的父环境和循环。多个环境需要显式 `defaultEnvironment`。环境键最多 64 个字符，以小写字母开头，后续允许小写字母、数字、短横线和下划线。保留 `constructor`、`prototype`。
- 从 `defaults` 到各级父环境再到当前环境，对象逐字段合并，数组整体替换。显式 `false` 和 `[]` 有效，不能用 `null` 删除字段。展开后再推导能力。`lineage` 展示继承链，`origins` 用 JSON Pointer 指向生效字段来源。
- `environmentKey` 使用工程 UUID、设备 ID、环境名计算，工程显示名、目录和工作区别名不参与。该标识供 v2 规划使用，现有 v1 远程目录和已部署内容不会在导入时迁移。

### 保留 v1 或预览升级

```sh
npm run --silent inspect -- --project examples/cuda-tool/jetanvil.yaml
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml
npm run --silent inspect -- --discover examples/cuda-tool
```

前两条命令解析不同版本的同一类需求。用示例空清单时均显示新增 36 个包、复用 0 个。第三条返回 `upgrade` 草案，原文件不变。已有 v1 工程仍可使用原有 `npm run plan` 和 `npm run demo`。

[文档解析器](../../packages/core/src/project-document.ts)用 `parseProjectDocument` 提供统一只读视图，同时保留原有 v1 解析入口及其严格条件。`upgradeProjectV1` 接收显式 UUID，把原来的 `model` 转为 `models.primary`，按实际生效环境连接 `inference.model`。加入 Workspace 前需单独审阅并保存 v2 配置，未保存的 v1 工程会报告 `upgrade-required`。

## P2.17.3 · 发现与导入

[Discovery](../../packages/discovery/src/index.ts)扫描用户选择的目录。它将工程根与内部包区分开，同一个 ROS 2 工作区下的多个 `package.xml` 只生成一个工程草案。

| 输入 | 能静态确定的内容 |
| --- | --- |
| `setup.py`、`pyproject.toml`、`requirements*.txt` | 提取字面量软件包名、简单版本约束和来源。Python 3.11+ 用 `tomllib`，3.10 只读取基础数组并提示复核 |
| Python 文件 | 用 AST 读取导入，排除可识别的标准库与本地模块。导入名可能不同于发行包名，只列为候选 |
| `package.xml`、`msg/`、`srv/`、`action/` | 识别 ROS 2 包名、构建类型、部分声明依赖和接口候选。XML 拒绝 DTD 和自定义实体 |
| `CMakeLists.txt`、`*.cu`、`*.cuh` | 识别 CMake、常见的单行 `find_package` 和 CUDA 特征 |
| 模型后缀 | 识别 ONNX、PyTorch、TensorRT、TFLite、GGUF 和 Safetensors 文件名。不会加载模型或推断可运行性 |
| `MANIFEST.in` 与被排除的旧二进制文件名 | 提示缺少的简单 `include` 项和历史 CPython ABI 线索，不据此选择目标环境 |

`--discover` 中的 `report` 保存扫描证据，`draft` 包含拟议配置。依赖条目携带 `source`、`line`、`confidence` 和阶段。仅静态声明的依赖进入新工程草案，并排除工作区内部 ROS 包依赖。条件依赖、动态表达式、复杂要求和索引选项需要人工复核。发现共享接口后仍需明确选择提供方。

| 模式 | 目录状态 | 结果 |
| --- | --- | --- |
| `create` | 没有 `jetanvil.yaml` | 生成含新 UUID 的 v2 草案。保存之前再次预览可能产生不同 UUID |
| `existing` | 已有合法 v2 | 保留原文和原 UUID，发现结果另列 |
| `upgrade` | 已有合法 v1 | 提供升级建议，不改写 v1 文件 |

无效配置直接报错。检查命令不会自动保存草案。[导入辅助函数](../../packages/discovery/src/import.ts)在创建新文件前复核配置，并以独占方式创建，拒绝覆盖同名文件。

元数据提取仅向隔离的系统 Python 进程传递受限文本，无需安装工程的依赖。单份源码最多 256 KiB，合计最多 4 MiB。静态解析子进程限制为 256 MiB 地址空间、6 秒 CPU 时间、10 秒超时。读不到证据时需检查 `issues`，不能把空结果当作零依赖。

## P2.17.4 · 文件清单预览

下面的片段可放在单环境根节点或多环境的 `defaults` 中。

```yaml
files:
  groups:
    source:
      include: ["src/**/*.py", "pyproject.toml"]
      required: true
    configuration:
      include: ["config/**/*.yaml"]
      exclude: ["config/local/**"]
  exclude: ["**/*.tmp"]
  useGitIgnore: true
  followSymlinks: false
```

[预览器](../../packages/discovery/src/files.ts)返回 `selected`、`excluded`、`totalBytes` 和 `issues`。同一路径可属于多个组，字节数只计一次。必需组没有匹配文件会产生诊断。未声明分组时默认使用 `source` 组和 `**/*`。按项目配置预览最终分组请用 `--project`，`--discover` 显示的是导入前的默认扫描。

- 使用工程内相对路径和 `/` 分隔符。最多 256 条 glob，每条最多 256 个字符，支持 `*`、`?`、`**`，禁用括号和花括号扩展。禁止绝对路径和 `..` 路径穿越。
- 默认遵守各级 `.gitignore`。即使设置 `useGitIgnore: false`，构建目录、安装产物、日志、缓存、嵌套工程、JetAnvil 元数据和常见凭据路径仍受保护。按名称筛查不能发现普通文件内容里的所有敏感信息，提交前需要复核。
- 默认不跟随符号链接。显式开启后，仅允许指向同一工程内已选中的普通文件，目录链接和越界目标继续排除。
- 扫描上限为 50,000 个目录条目和 40 层嵌套。部分排除目录整体计为一条，`excluded.length` 不等于 Git 跟踪的排除文件总数。预览不复制文件，也不代表已经做过传输摘要校验。

## P2.17.5 · 依赖作用域与隔离建议

[联合分析](../../packages/core/src/isolation.ts)按包生态与名称分组，先检查共享作用域，再比较 Python 数值版本上下界。示例的仪表盘在运行时要求 `packaging>=23,<24`，接口工程在验证时要求 `packaging>=24`。各自策略采用独立 Python 环境，组合预览会返回 `Isolated`。这只表示版本要求可以分开管理，尚未创建虚拟环境。

| 状态 | 解读 |
| --- | --- |
| `Isolated` | 跨环境要求没有公共版本，隔离策略允许分别求解 |
| `Unresolved` | 未发现矛盾，安装状态和二进制兼容性仍需证据 |
| `Needs review` | 存在系统包可见性或版本语义的不确定性 |
| `Conflict` | 同一独立环境内已确认约束互斥 |
| `Blocked` | 共享或受保护环境的约束互斥，或平台需求冲突 |

默认是原生运行、Python 独立、ROS 2 Overlay、原生库共享且不允许修改系统。Python 版本比较支持数值版本的 `<`、`<=`、`==`、`>=` 和 `>` 及逗号组合。[APT 依赖](../vscode/apt.md)按 Debian 版本规则检查，构建宿主机和部署设备分开计算。Python 预发行版、环境标记等需要额外证据。Core 可接收受保护的环境请求，当前 CLI 只联合分析所选成员，不会枚举设备上其他工作区的进程。环境指纹、更新和回滚检查都是预览，不能切换运行中的版本。依赖冻结范围见[锁文件说明](lock.md)。

从 0.2.32 起，[JetPack 检查](../vscode/jetpack.md)合并当前 Profile 的设备目标和受支持的 SDK、共享库声明。离线检查给出发行版候选，设备检查独立核对已安装包。

## P2.17.6 · Workspace、Profile 与绑定

Workspace 的 `workspace.id` 和 `workspace.name` 必填。`projects` 至少有一个成员。别名在当前工作区内唯一，`projectId` 必须与加载的 v2 工程 UUID 一致。同一工作区登记两个相同 UUID 副本会报 `duplicate-project`，位置指向其他工程会报 `identity-mismatch`。

- `projects.<alias>.path` 相对于工作区配置文件所在目录，指向工程目录。可以用 `../` 精确引用另一个仓库。若省略路径，需要通过 Local Settings 指定副本。
- 没有 `profiles` 时，选择所有启用的成员及其各自的默认环境。多个 Profile 需要 `defaultProfile`。指定 Profile 后仅加载 `members` 明确列出的成员。引用未知、禁用的成员或不存在的环境会产生错误，不回退到其他环境。
- `profiles.<name>.device` 指向 `devices` 中的逻辑槽位。对同一槽位检查硬件、架构、系统版本和运行模式等约束，最低内存取各项要求中的最大值。选择槽位不会探测设备，也不会改写任何工程的环境。
- 从 P2.26 起，`profiles.<name>.services` 可单独声明需要编排的成员、`dependsOn` 和 `health`。成员、依赖都使用当前 Profile 内的别名。Core 拒绝循环与缺失依赖，按拓扑顺序返回规范化的 `services`。未声明时，输出保持原来的结构。检查结果不代表设备端已经安装服务。参见[编排示例](../../examples/orchestration/jetanvil.workspace.yaml)与[健康检查指南](../vscode/orchestration.md)。
- 从 P2.27 起，`health.type` 可选择 `http` 或 `heartbeat`。前者必填 `port`，默认检查 `/health` 的 `status` 是否为字符串 `"ok"`。后者默认要求 10 秒内收到主进程发出的心跳。Core 补全默认值，Runner 仅在用户确认安装后执行检查。见[应用健康检查与故障诊断](../vscode/diagnostics.md)。
- `bindings` 通过 `consumer` 和 `provider` 连接两个工程的 `别名.接口键`。类型、名称必须一致，使用方指定版本时按版本字符串精确匹配。一个使用端只允许一个提供方，不接受工程自绑定。接口关联不会隐式创建进程启动顺序。

未显式指定提供方时，即使只有一个兼容候选，状态仍为 `candidate`。其他未完成的状态包括 `ambiguous`、`missing`、`incompatible` 和 `disabled`。核对双方声明并显式配置后状态才会变为 `resolved`。成员中的 `pending` 保留独立分析时的待确认事项，工作区内的实际绑定结果以 `bindings` 为准。

### 本地路径和设备 ID

Local Settings 可以放在工程仓库之外，例如 `~/.jetanvil/settings.json`。示例仅把工作区的 `edge` 槽位绑定到本地设备 ID，下面的工程路径展示如何覆盖成员的相对路径。

```json
{
  "version": 1,
  "workspaces": {
    "2345a8b4-0146-494a-bc40-72d09dd14e64": {
      "projects": {
        "9b94dc8d-0553-4bc9-870a-7c0a0010e41b": "file:///srv/projects/dashboard"
      },
      "devices": {
        "edge": "lab-orin-01"
      }
    }
  }
}
```

本机工程映射使用工程 UUID 作为键，优先于工作区成员路径。示例中的 `/srv/projects/dashboard` 需要替换为已有且 UUID 匹配的副本。没有路径覆盖需求时可删掉 `projects` 对象。不要在这里存 SSH 密码或私钥。Schema 允许 `vscode-remote` URI，当前[文件系统加载器](../../packages/discovery/src/workspace.ts)只读取工作区宿主机上的 `file:///` 目录 URI。

使用外部副本时，CLI 要求在 `--allow-root` 中逐一给出允许的工程根目录。它会解析真实路径并精确比较，允许上级目录不会连带批准所有子目录。

```sh
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml \
  --local "$HOME/.jetanvil/settings.json" --allow-root /srv/projects/dashboard
```

## P2.17.7 · 在 VS Code 中导入和预览

安装 [JetAnvil 0.2.17 或更高版本](../../apps/vscode/README.md) 后，在受信任的 Ubuntu 工作区打开命令面板。以下操作都在当前窗口完成。

1. 执行 **JetAnvil: Open JetAnvil Workspace**。扩展会在已打开的根目录和 VS Code 工作区文件旁查找同名清单。找不到时，选择 `examples/workspace/jetanvil.workspace.yaml`。
2. 用 **JetAnvil: Switch Profile…** 切换环境组合，用 **JetAnvil: Switch Workspace Project** 或左侧工程列表切换成员。有 Profile 时按其指定的环境检查。无 Profile 时可逐个切换环境，当前会话按工程 UUID 保留选择，并对所有成员重新分析。
3. 查看 **Interface bindings**、**Workspace dependencies** 和 **Isolation plan**。发布示例开启了冻结锁检查，锁文件缺失会显示 **Needs review**。**File preview** 列出选中和排除原因，两类各显示前 200 项，搜索只作用于已显示的路径。修改源码或本地设置后用 **Refresh preview** 更新。
4. 导入自己的目录时执行 **JetAnvil: Import Existing Projects**。Python 工程先选启动文件，再在只读编辑器审阅配置。确认框里的 **Show Findings** 会打开 **Output → JetAnvil** 里的证据和警告。选择 **Create File** 只创建当前确认的文件。多选时，最后单独选定工作区配置目录并审阅。中途取消会保留之前已确认创建的文件。已有 v1 文件只展示升级草案。

扩展从宿主机的 `~/.jetanvil/settings.json` 读取本地映射。工作区外的工程目录需要单独确认，已作为 VS Code 根目录打开的工程除外。Restricted Mode 禁用目录导入、工作区加载和文件扫描。工程预览本身不会触发部署。从 0.2.18 开始，可以通过[多文件部署](../vscode/projects.md)将选中的工程独立发布到 SSH 主机。需要运行现有示例时选择 **JetAnvil: Open YOLOv8 Example**。

### 维护与回归

修改契约后从仓库根目录运行 `npm run generate`，再执行 `npm run typecheck` 和 `npm test`。类型生成检查会报告过期文件。单独验证工程发现与导入可以运行 `npm test -w @jetanvil/discovery`。继续阅读[原有工程配置规则](project.md)、[Registry 求解说明](resolver.md)和[任务图与指纹](lifecycle.md)。
