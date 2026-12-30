# P2.17 · 锁文件、依赖隔离与回滚预览

每个 Project v2 工程可以在 `jetanvil.yaml` 旁保存一份 JSON 格式的 `jetanvil.lock`，随工程提交到 Git。它按环境和目标平台记录具体依赖选择。设备 ID、本机路径、SSH 凭据、安装清单、运行状态和回滚记录都留在锁文件之外。

## 在临时工程中验证

在仓库根目录使用 Node.js 24 或 26。用 `npm ci` 安装开发依赖后，下面的示例可以离线运行。先在新目录里只复制 [CUDA 工具配置](../../examples/cuda-tool-v2/jetanvil.yaml)，以免碰到已有的锁文件。

```sh
tmp=$(mktemp -d)
cp examples/cuda-tool-v2/jetanvil.yaml "$tmp/jetanvil.yaml"
npm run --silent inspect -- --project "$tmp/jetanvil.yaml" --create-lock
npm run --silent inspect -- --project "$tmp/jetanvil.yaml" --check-lock
```

两个命令应依次返回 `created` 和 `verified`，报告相同的 `digest`。在随仓库提供的 JetPack 6.2.1 快照与模拟设备空清单下，`cuda.runtime` 示例锁定 36 个软件包。这里统计的是所选包的总数。实际需要安装多少个取决于目标设备的清单。

如果当前仓库本身是一个**尚无锁文件的测试副本**，也可以直接使用相对路径。

```sh
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml --create-lock
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml --check-lock
```

- `--create-lock` 在项目目录排他创建新文件。已有文件会让命令失败，不会被覆盖。更新依赖时，可在新的测试副本中生成候选锁，比较差异后再决定是否替换旧版本。
- `--check-lock` 只读。它会按当前工程、快照和设备清单重新计算候选结果，核对现有锁的每个当前环境。校验失败不会自动更新锁文件。两种锁操作均面向整个工程，不能同时指定 `--env`。
- 默认输入是 [模拟的 Orin Nano 空清单](../../examples/yolov8-tensorrt/project.ts)。可以传入 `--device FILE` 使用[自定义清单](resolver.md#使用设备清单)。要求已有兼容 Engine 的环境还需要相应证据。命令不连接设备、不安装依赖、不启动工程。

## 能够锁定哪些依赖

[Lock Schema v1](../../contracts/lock/v1.schema.json) 可描述多种软件生态。原生 CLI [生成器](../../packages/core/src/lock.ts)只处理现有 Registry 求解器能完整解释的原生 ARM64 Debian 依赖图。它要求持久化的 Project v2 UUID、匹配的目标与 Registry 快照、完整的能力需求和可以确认来源的制品。

原生 CLI 遇到仍有 `pending` 项的工程时不会生成完整锁。例如，存在尚未求解的显式 Python 包、待确认的接口依赖、缺少平台信息或后端暂不受支持。设备清单中无法关联 Registry 制品的包也不能作为已锁定依赖。Project v1 可以继续读取和求解，创建锁前需由用户确认升级并保存 UUID。

| 字段 | 记录内容 |
| --- | --- |
| `lockVersion`、`projectId`、`generator` | 锁协议版本、工程 UUID、工具与求解器版本、规范化版本 |
| `sources`、`targets` | Registry 快照身份和可移植的平台条件 |
| `packages`、`artifacts` | 跨环境去重的精确软件包版本、架构、来源、制品文件名、大小与 SHA-256 |
| `resolutions` | 每个环境与目标组合的需求摘要、具体隔离策略、分阶段根包、Provider、包引用、依赖边与分区摘要 |
| `integrity` | 去掉整个 `integrity` 字段后，对规范化 JSON 计算的 SHA-256 |

依赖边保存在各分区中，允许同一软件包在不同环境选择不同的备选依赖。分区摘要覆盖本分区引用的目标、软件包、制品及来源。单独调整开发环境时，发布环境可以保留原有分区摘要。

[Core 对照测试](../../packages/core/test/lock.test.ts)使用升级后的双环境样例。开发和发布分别选择 45 个和 39 个包。模拟设备装齐发布依赖后，只需新增 6 个和 0 个包。只要最终选中的依赖图相同，生成的锁文件保持逐字节一致。

### P2.23 的 Python 分区

**Compare Projects → Environment** 可以独立创建 [Python 锁](../vscode/python-lock.md)。可选字段 `python[environment]` 保存归一化要求、隔离模式、解析来源、Python 版本、Linux 平台和全部 wheel 的名称、精确版本与 SHA-256。分区摘要包含工程 UUID 和环境名。只有 Python 依赖的锁保留空的原生表。更新一个环境时保留其他环境以及已有原生分区。省略 `python` 的原生锁仍按原协议校验。

`checkPythonLock` 单独核对 Python 声明。若仍有原生包、接口或能力未锁定，`checkLock` 会报告缺少证据。原生 CLI 不在本机代替目标主机解析 Python wheel。历史选择保存在 VS Code 工作区状态中。锁文件本身不包含主机路径或历史记录。

### 三层校验

1. `validateLockStructure` 检查解码后的对象是否符合 Schema。它只处理结构。
2. `parseLock` 接收最多 8 MiB 的 JSON 文本，拒绝重复键，检查文件摘要、分区摘要、引用、阶段根包和依赖可达性。摘要能发现内容变化，无法单独证明来源可信。
3. `checkLock` 核对工程身份、目标、有效需求和隔离策略。传入 `generateLock` 生成的候选锁时，还会比较所选分区，识别快照、Provider 或包选择的变化。CLI 校验时始终传入候选锁。

## 依赖隔离和冲突

[隔离分析](../../packages/core/src/isolation.ts)默认建议独立 Python 环境、ROS 2 Overlay、共享原生库并禁止系统变更。分析器区分设备共享与工程私有的依赖。调用方还可以提交同一设备上其他工作区的受保护工程。工作区预览以所选成员为输入，不会自动探测整台设备上的进程。

例如，两个普通工程分别要求 `numpy<2` 和 `numpy>=2`。各自使用独立 Python 环境时，预览可以显示 `Isolated`。若都指定使用同一系统 Python，冲突会阻止共享变更。单个环境内部的矛盾也需要单独解决。

首版只比较数值型 Python 版本的 `<`、`<=`、`>`、`>=`、`==` 及逗号组合。不支持的语法、其他生态的版本约束和系统包可见性需要复核。`Isolated` 表示作用域可以分离，`Unresolved` 表示仍缺求解证据。两者都不证明软件包已安装或二进制兼容。

## 更新和回滚预览

`environmentFingerprint` 使用分区摘要、解释器身份与 ABI、相关共享库与接口证据、环境构建器版本。只改业务源码时，可保留环境指纹，并用发布清单摘要单独记录源码变化。

`planRevision` 根据调用方提供的发布记录与当前证据，分别预览 `update` 和 `rollback`。两者都要核对工程、环境、设备和模拟或真实来源。更新还需评估新旧环境并存时的峰值磁盘占用。

| 结果 | 处理 |
| --- | --- |
| `Ready` | 证据通过，计划保留当前发布，并提示核验复用、并行准备或核验历史版本 |
| `Needs review` | 缺少清单摘要、环境证据、共享状态、数据兼容性或更新空间信息 |
| `Blocked` | 身份或摘要不匹配、共享依赖冲突、数据不可逆，或更新空间不足 |

候选版本与实际运行版本不同时，计划可返回 `restartRequired`。P2.17 仅生成预览，不创建虚拟环境、不切换进程、不回退系统包或持久化数据。详见[隔离与回滚测试](../../packages/core/test/isolation.test.ts)。
