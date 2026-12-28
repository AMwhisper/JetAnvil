# ADR 0001 · 工作区和运行边界

已采纳，第一阶段。

Ubuntu 工作站必须能离线评估一个项目。Registry 的生成依赖 Python 和 Debian 工具，用户侧有 CLI、VS Code 两种入口。将协议和数据契约放在同一仓库的 `contracts/`，各语言独立打包。npm Workspaces 管理 TypeScript，Python 子项目各有 pyproject.toml。只建立本阶段用到的包。

| 边界 | 职责 | P2.1 |
| --- | --- | --- |
| python/registry | 采集、规范化、证据和发布前校验 | 校验与映射测试 |
| packages/contracts | 从同一 JSON Schema 获得类型、运行时校验 | Registry v2 |
| packages/core | 项目配置、Capability、Resolver、依赖解释、任务图 | 后续 |
| packages/controller | 设备 I/O、APT 适配、调度、Local / SSH Executor、文件传输 | 后续 |
| apps/cli、apps/vscode | 同一 Controller API 的展示与交互 | 后续 |
| python/runner | 按需启动的目标端标准库进程 | 后续 |

Core 不访问设备，也不执行安装。优先保护 BSP 和现有环境，再比较变更量与存储、下载成本。dev 与 release 独立求解，构建、部署和运行可单独调用。在 VS Code Remote SSH 中以 Core 所在主机判定 local。Runner 经本地或 SSH stdio 交换 UTF-8 NDJSON 封装的 JSON-RPC 2.0。握手协商协议和能力，请求 ID、执行 ID、日志序号分离，断线结果未知时禁止自动重放有副作用的任务。

第一个离线 CLI MVP 只使用项目样本和设备清单做查询、解释、依赖模拟和任务预览。前端、远程执行与真机结论均不属于 Registry 契约的验收范围。
