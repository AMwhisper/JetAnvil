# Registry 0.1 → v2 迁移与验收

[输入文件](../../data/baseline/registry-0.1/registry.json)与原始 ZIP 中的同名文件逐字节一致。长度 34,642 字节，SHA-256 为 `82ebeaa6db5b35b6a37c1f3064fd957d558f2f8a5a88f485ea61b8d537462728`。[冻结期望](../../data/baseline/registry-0.1/expected.json)独立于生成流程。原始 schema 为 1，原型版本为 0.1，二者含义不同。generated 只代表旧文件生成时间。

## P2.2 生成结果

[完整快照](../../data/snapshots/registry-v2.json)由 [Python 生成器](../../python/registry/src/jetanvil_registry/migration) 0.2.0 离线转换。使用[根目录命令](../development.md#重建和核对快照)可以重建并复核。程序只读取本地输入。原件的 URL 作为来源记录，不从网络刷新内容。

| 检查项 | 结果 |
| --- | --- |
| 内容身份 snapshotId | `registry:sha256:f87bee866ef7bc6b0adb91e62cbe74132f9c81c6634b2d2b71860011e4926993` |
| v2 文件 SHA-256 | `4557523f1ee6f1b4d14ab458a4eb66f7d7e06744afbbeb94f42535f89e3c23de` |
| 原件覆盖 | 112 / 112 行，每行有原始值、JSON Pointer、输入摘要及对应上游引用 |
| 证据 | 112 条行级证据，另有 /sources/apt 和 /pytorch_all/42/wheel，共 114 条，全部被引用 |
| 关系 | 15 条 targets_platform、64 条 supports、48 条 listed_in、39 条 depends_on、15 条 conflicts_with，共 181 条 |
| 来源 | 0.1 迁移输入和 3 个上游，分别登记 Source 与 SourceSnapshot |
| 诊断 | 1 条已知 partial，0 条验证记录。capabilities 和 providers 为空 |

文件摘要覆盖全部字节，内容身份按[数据字典](v2.md#摘要算法)计算。生成器保留原始数据的生成时间作为 metadata.generatedAt，不把迁移运行时刻当作上游采集时间。顶层集合按 ID 排序，重复事实合并证据，嵌套分组保持原有顺序。给定同一生成器版本、解析规则和相同输入字节，输出可逐字节复现。

### 验收流程

1. 检查旧采集器的输入结构、URL、摘要格式和包索引范围。所有实体 ID 与快照 ID 使用 P2.1 的身份算法。
2. 逐行建立证据，生成有明确适用范围的声明。PyTorch 的软件、构建和发行通过 softwareRef、buildRef 直接关联。可用标签和异常片段分别保留，异常字段也附在对应发行及支持关系上。
3. 运行结构、语义、原件校验。`--expect` 在转换后使用冻结指标进行比较，期望值不参与构图。数据缺失、身份矛盾、源表错配、依赖表达式损坏或基准不符都会中止输出。
4. `--check` 逐字节比较现有快照，全程不写文件。`--out` 在同目录暂存、同步并原子替换，拒绝覆盖非 v2 文件或符号链接。警告单独写入标准错误流，退出码 0 表示成功，1 表示迁移、基准或内容比对失败，2 表示命令用法或读写失败。
5. [独立集成测试](../../tests/integration/test_generated_snapshot.py)直接从落盘快照反向核对行、来源、实体关联、所有依赖条件和冻结计数。[生成测试](../../tests/integration/test_generation.py)检查已保存的 P2.1 样本、可重复性及写入中断保护。[TypeScript 测试](../../packages/contracts/test/registry.test.ts)加载整个文件并独立计算内容身份。

非空 local_sw 仅保留未解析的清单证据并发出警告。后续只有在得到清单和硬件映射的直接证据后，才可生成有关设备支持的声明。

## 输入与计量单位

| 表 | 原始行 | v2 目标和回归断言 |
| --- | ---: | --- |
| orin_nano | 15 | 15 个 Release，15 个 L4T Platform，5 个硬件系列，15 条带 hardwareRefs 的关系，按系列展开后 61 个三元组 |
| pytorch_all | 49 | 48 个非空版本值，47 个不同 Build。容器 40、Wheel 24 个合法标签，共 64 次发行提及 |
| common_arm64 | 48 | r36.4 common 部分索引，34 个包名，48 个坐标，48 个摘要，43 个 arm64 和 5 个 all。3 个版本乘以 3 种用途得到 9 个元包根 |
| local_sw | 0 | 当前没有可验证的设备 ID、SDK Manager 清单及映射 |

112 行是三张不同粒度的表。它们没有提供 112 套可安装组合。[映射摘录](../../fixtures/registry/valid/migration.json)只选用可逐条核对的记录。使用旧文件本身作为证据定位源，保留三份上游来源摘要。缺少上游原始下载、仓库签名及实机结果，均不登记为已验证。

### Archive 与 Debian

`/orin_nano/2` 给出 JetPack 6.2.1、L4T 36.4.4 和三个 Orin 系列。按逗号切分并清理首尾空白，旧行末尾有 8 个空片段。保留原始 hardware 字符串。不能推断具体模块内存。6.0 DP 与表中的 6.0 Developer Preview 同属 dp，6.0 正式版单列。

`/common_arm64/30` 给出 nvidia-jetpack 6.2.1+b38，精确依赖同版本的 nvidia-jetpack-runtime 和 nvidia-jetpack-dev。两个元包在第 36、33 号记录。名称和版本前缀允许提供跨表候选，当前证据不足以发布 has_stack 关系。三种 nvidia-tensorrt 元包版本都指向 10.3.0.30-1+cuda12.5 的 tensorrt-libs，不能据此唯一反推 JetPack。

| Debian 字段 | 有字段的记录 | 组 | 选择器 | 多选组 |
| --- | ---: | ---: | ---: | ---: |
| Depends | 39 | 163 | 189 | 9 |
| Conflicts | 15 | 159 | 159 | 0 |

[APT 回归测试](../../tests/integration/test_apt_mapping.py)调用系统 python3-apt，以 arm64 解析原文并将每条表达式交给 v2 的 DebExpression 定义校验。两行包含 OR，组宽度最大为 11。82 种依赖目标名有 57 种未收录，77 组连一个同名候选也没有。例如 libnvinfer-bin 指向本摘录缺少的 libnvonnxparsers10。保留选择器，不能将缺少采集证据当成上游包不存在。6 个同名冲突条件也原样保留。

### PyTorch

`/pytorch_all/37` 是 PyTorch 2.0.0、Wheel 23.05、JetPack 5.1.x。范围对应 Archive 中 5.1.1 至 5.1.8 的八个候选，本次仅有 r36.4 的部分 APT 记录。安装可行性未知，不能据此构造 Wheel URL 或 Python ABI。

[Archive 与 PyTorch 回归测试](../../tests/integration/test_mapping.py)还覆盖以下边界。

- 10 个空容器值、27 个 Wheel 短横线和 1 个空版本保持区分。第 0 行只声明容器 26.12，省略 buildRef。
- 只按逗号加空格拆分多个标签，按两位年份和 01 至 12 月校验。第 42 行 `22.09, 22,10` 仅提取 22.09，保留 22,10，不猜测 22.10。
- 13 个标签同时用于两个渠道，按渠道加标签区分。相同构建 `2.8.0a0+5228986c39` 有 25.05 和 25.06 两次容器发布。声明的 6.2 保持精确值，不扩展到 6.2.1。
