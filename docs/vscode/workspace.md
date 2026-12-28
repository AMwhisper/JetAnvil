# P2.7 · JetAnvil 可视化工作区

> 本页记录 0.2.7 的只读版本。当前版本改用英文界面并增加本地演练，安装和验收请参阅 [P2.8 执行指南](execution.md)。

JetAnvil 0.2.7 可以在 Ubuntu 工作站上离线检查 Jetson 项目的配置、软件包和任务计划。扩展 ID 为 `jetanvil.jetanvil`，支持桌面版 VS Code 1.150 及以上的 1.x 版本。本次实际宿主验收使用 Ubuntu x64、VS Code 1.151.1，Extension Host 内置 Node 24.22.3。

## 拿到 VSIX 后如何验收

只需要安装包和桌面版 VS Code。示例项目、JetPack 6.2.1 快照、Debian 事实、Core 和界面资源均已打包。扩展运行不依赖系统 Node、Python、网络服务或其他扩展。

在安装包所在目录运行以下命令。如果同时取得校验文件，可以先核对摘要。

```sh
sha256sum -c jetanvil-0.2.7.vsix.sha256
code --install-extension ./jetanvil-0.2.7.vsix
code --list-extensions --show-versions | grep '^jetanvil\.jetanvil@'
```

也可以在“扩展”面板的“…”菜单中选择“从 VSIX 安装”。这是本地构建的未签名开发包，未发布到 Marketplace。手动安装会添加到当前 VS Code 配置。下文的自动验收使用独立临时目录。

1. 按 **Ctrl+Shift+P**，搜索 **JetAnvil**，选择 **打开内置 YOLOv8 模拟项目**。不需要预先打开仓库。左侧铁砧图标可以展开工作区。
2. 初始项目为 `yolov8-onnx`，环境为 `orin-nano-dev`，任务为 Deploy，场景为“已装发布依赖”。确认页面标有“模拟 · 只读”，显示新增 6 包、复用 39 包。展开 Deploy 查看等待新 Engine 摘要的原因。
3. 进入“依赖分析”，将软件包筛选为“新增”，展开 `libnvinfer-lean10`。选择路径应经过 `tensorrt.engine.build`、trtexec 和 `libnvinfer-bin`。切换到能力或提供方，核对入口文件及证据。
4. 从左侧选择 `orin-nano-release`，或点击底部 JetAnvil 环境名称使用 Quick Pick。确认 Build 已从任务列表移除。进入“配置来源”，`precision` 继承自 defaults，第 23 行。点击 `engine` 的来源应打开只读示例第 36 行，值为 `existing`。
5. 保持 Deploy 任务，切换下表四种场景，检查决策。再选择“运行 + 验证”，确认两者均直接依赖 Deploy。
6. 切回开发环境，选择“首次部署”并预览 Build。应只需 41 包，切回 Deploy 为 45 包。若在 Build 预览中直接切换到发布环境，界面返回 Configure，不会自动改成 Deploy。

| Deploy 场景 | orin-nano-dev | orin-nano-release |
| --- | --- | --- |
| 首次部署 | 新增 45 包，计划在目标端构建 | 新增 39 包，假定已有兼容 Engine |
| 已装发布依赖 | 新增 6 包，复用 39 包 | 新增 0 包，复用 39 包，仍需部署 |
| 重复部署 | 跳过 Prepare、Build、Deploy | 跳过 Prepare、Deploy |
| 更换模型 | 输入变化，重新构建，部署等待新摘要 | 模拟旧 Engine 不兼容，Prepare 和后续任务阻塞 |

“计划”表示需要执行的操作，“可跳过”表示当前证据满足增量条件，“待定”表示需要等待上游实际产物，“阻塞”表示缺少前置条件。预览不会通过 SSH 连接设备、修改软件包、写入缓存成功记录、构建 TensorRT Engine 或运行模型。示例使用合成摘要，FP16 是构建偏好。

## 打开自己的项目

- 打开包含 [jetanvil.yaml](../../examples/yolov8-tensorrt/jetanvil.yaml) 的目录。扩展可以发现子目录中的项目，选择工作区上次使用的项目或较浅层的配置。也可从命令面板运行“JetAnvil · 选择项目配置”。在仓库根目录调试时请注意区分[多环境](../../examples/yolov8-tensorrt/jetanvil.yaml)和[单环境](../../examples/yolov8-tensorrt/single/jetanvil.yaml)示例。
- 用户项目默认未绑定设备，先做 Configure。编辑器尚未保存的内容会参与校验。重复键、无效继承与结构错误显示在“问题”面板，修复后自动刷新。切换环境使用工作区状态，不回写 YAML。
- “目标 → 选择输入”支持明确选择模拟场景。模拟场景用于对比当前项目的不同环境。内置清单固定为 JetPack 6.2.1、Orin Nano 8GB、L4T 36.4.4。其他目标可能得到目标不匹配诊断。“已装发布依赖”要求恰好有一个复用 Engine 的环境。
- 在已信任的工作区，可导入[设备清单](../core/resolver.md)，再从同一入口导入[产物摘要及成功记录](../core/lifecycle.md)和可选的 Debian facts。导入 JSON 单文件上限 16 MiB。单独导入设备清单即可预览 Prepare。Build 和 Deploy 还需稳定的 deviceId 及相应的模型、应用、Engine 摘要。
- 导入的清单只绑定当前环境，按导入时的内容读取，不会随着磁盘 JSON 自动变更。切换项目、修改 YAML 或重载扩展后，请重新导入。缺失数据不会从模拟场景补齐。请针对当前模型、精度和设备重新评估发布 Engine 的兼容性。
- 支持的任务取决于最终配置。仅声明能力的项目提供 Configure、Prepare。只读预览保留 Resolver 的 BSP 警告和按包坐标复用提示。遇到错误可以检查“输出 → JetAnvil”。

## 模块边界

| 代码 | 职责 |
| --- | --- |
| [扩展清单](../../apps/vscode/package.json) · [激活入口](../../apps/vscode/src/extension.ts) | 活动栏、命令、项目发现、监听与错误恢复 |
| [原生视图](../../apps/vscode/src/views.ts) · [状态](../../apps/vscode/src/model.ts) | 项目、任务、目标、检查视图，按项目隔离环境选择 |
| [输入适配](../../apps/vscode/src/files.ts) | VS Code URI、用户主动选择的文件、诊断、受限模式 |
| [预览服务](../../apps/vscode/src/preview.ts) · [Worker 客户端](../../apps/vscode/src/client.ts) | 延迟加载并校验快照与 facts，复用索引和求解器，隔离耗时求解 |
| [面板](../../apps/vscode/src/panel.ts) · [消息校验](../../apps/vscode/src/bridge.ts) | 脚本 nonce、限制本地资源、按版本过滤过期请求、受控 YAML 跳转 |
| [React 工作区](../../apps/vscode/webview-ui/workspace.tsx) | 计划、依赖与配置来源，使用主题颜色、键盘焦点和文字状态 |
| [P2.6 生命周期](../core/lifecycle.md) | 任务闭包、阶段过滤、最小增量、指纹与阻塞判断 |

扩展作为 Workspace Extension 运行。工作区可以位于本机或 Remote SSH 主机。当前页面显示项目目标和预览输入，未根据工作区位置推断物理设备身份。真实连接、文件传输和任务调度留给后续 Controller。

## 从源码构建和调试

在仓库根目录使用 Node 24 或 26。首次安装开发依赖需要 npm 网络访问或已填充的本机缓存。

```sh
npm ci
npm run typecheck
npm test
npm run vsix
npm run vscode:smoke
```

`npm run vscode:build` 只构建扩展。按 F5 并选择“JetAnvil · YOLOv8”可用开发宿主打开项目。通过 [vsce](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#packaging-extensions) 打包，输出为 `dist/jetanvil-0.2.7.vsix` 和同名的 `.sha256` 校验文件。构建使用 esbuild 打包宿主和 Worker，用 Vite 打包 React。VSIX 只带编译产物、说明、必要数据和图标，第三方许可文本位于 `dist/THIRD_PARTY_NOTICES.txt`。

[自动验收](../../apps/vscode/test/host/smoke.mjs)需要可启动桌面版 VS Code 的 Ubuntu 图形会话。默认从 PATH 选择 code，也可设置 CODE_BIN 指向本机 VS Code CLI。脚本创建临时用户和扩展目录、安装本地 VSIX、复制示例 YAML，再通过 VS Code 的[扩展测试入口](https://code.visualstudio.com/api/working-with-extensions/testing-extension)和独立的[宿主测试驱动](../../apps/vscode/test/host/run.cjs)调用已安装扩展。检查命令注册、未绑定项目、错误恢复、Webview 握手、YAML 跳转以及与 P2.6 CLI 的完整计划摘要，最后删除临时目录。

[后台测试](../../apps/vscode/test/preview.test.ts)还覆盖 44 个单任务组合，即开发环境 6 个任务、发布环境 5 个任务，各 4 种场景。另有[输入隔离与过期结果测试](../../apps/vscode/test/session.test.ts)、[侧栏测试](../../apps/vscode/test/views.test.ts)和[页面渲染测试](../../apps/vscode/test/webview.test.tsx)。原始 Registry 及 P2.5 配置均保留。扩展内的示例只将首行仓库相对 Schema 注释替换为普通注释，以保持来源行号。
