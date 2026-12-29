# P2.11 · File Transport & Artifact Synchronization

P2.11 将项目目录中的文件同步到已连接的 SSH 主机。开发环境在设备上构建 Engine，需要 ONNX 和应用程序。发布环境使用已有的 Engine，只需应用程序和 Engine。两者都通过 **Device → Artifact sync** 预览差异并显式同步。

从 [P2.12](engine.md) 起，还可以在开发环境远程构建，并在同一主机的发布环境中直接复用 Engine。下面的发布环境同步步骤适用于另行上传现成 Engine 的场景。

## 在 Ubuntu 上试用

在 Ubuntu 桌面版 VS Code 1.150 或更高的 1.x 版本中，安装本地 VSIX 并重载窗口。也可以通过 **Extensions → … → Install from VSIX…** 安装。

```sh
(cd dist && sha256sum -c jetanvil-0.2.11.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.11.vsix
```

使用[受信任的 SSH 配置](ssh.md#主机配置)。工作区扩展宿主需要 Linux、OpenSSH 客户端和 `/proc/self/fd`。SSH 目标需要 Linux、`/usr/bin/python3` 3.10+、可写的私有家目录、`/proc/self/fd` 和支持硬链接的文件系统。直接连接从扩展宿主发起，使用 VS Code Remote SSH 时，扩展宿主就是当前远程机器。

### 用内置示例了解流程

1. 在受信任的窗口执行 **JetAnvil: Open YOLOv8 Example**。选择 **Target → Connect via SSH** 并输入已核验的主机别名。连接成功后选择 **Orin Nano 8GB sample → Inspect**。此例重放 JetPack 6.2.1 和 L4T 36.4.4 的设备清单。
2. 选择 **orin-nano-dev**，核对 **Environment match** 和 **Remote workspace** 中的主机与目录。点击 **Prepare workspace**。已经显示 **Ready** 时，直接进入下一步。
3. 在 **Artifact sync** 点击 **Preview changes**。展开 **SHA-256** 查看各文件摘要。预览只传文件角色、大小、摘要及工作区标识，远端读取现有内容进行比较。
4. 核对列表后点击 **Sync artifacts**。页面显示 **Hashing**、**Uploading**、**Verifying** 和传输字节数。**Up to date** 表示本次校验时，远程清单及已选文件内容均相符。再次点击 **Preview changes** 会重新检查文件。内容未变时无需上传。
5. 点击 **orin-nano-release**，在独立目录中重复以上操作。**Disconnect → Reconnect** 后重新探测并预览，验证同一份产物是否可复用。

**Demo files** 是与本地演练共用的[占位字节](../../examples/yolov8-tensorrt/fixtures.ts)，仅在内置示例搭配模拟设备时提供。**Simulated over SSH** 只表示设备数据来自样本，连接和对远程目录的写入均真实发生。使用自己的项目搭配模拟设备时，同步会上传你的实际文件。

![发布环境复用应用、仅上传 Engine 的英文界面](images/artifact-sync.png)

图中使用内置占位文件和模拟的 VS Code 消息通道演示已有应用的场景。下文列出的回环测试在安装版扩展中另外执行。

## 使用自己的项目

在 VS Code 中打开包含 `jetanvil.yaml` 的项目文件夹，保存配置。先用 **SSH host → Inspect** 探测设备，再按上面的步骤准备工作区。默认路径以该 YAML 所在目录为根。示例配置见 [YOLOv8 ONNX](../../examples/yolov8-tensorrt/jetanvil.yaml)。

| 当前环境 | 推理配置 | 本次同步选择的文件 |
| --- | --- | --- |
| `orin-nano-dev` | `engine: build` | `models/yolov8.onnx` 和 `bin/yolov8-onnx` |
| `orin-nano-release` | `engine: existing` | `bin/yolov8-onnx` 和 `engines/yolov8.engine` |

- ONNX 路径读取生效配置的 `model.path`。默认应用路径为 `bin/<项目名>`，名称不适合作为文件名时使用 `bin/app`。Engine 默认路径为 `engines/<模型文件名去掉扩展名>.engine`，未配置模型时使用项目名。
- 可点击每行的 **Choose file** 选择项目目录内的另一个文件。Engine 支持 `.engine`、`.plan` 或 `.trt`。选择仅用于当前环境的传输，切换环境时保留在内存中，重开项目或修改 YAML 后重置。选择模型文件不会改写 YAML。
- 每个文件允许 1 字节至 8 GiB。使用普通文件，避开隐藏目录、符号链接和多重硬链接。扩展不会递归上传目录。应用应由用户准备为适合目标的程序，传输阶段不尝试加载或执行它。
- **Staging only** 表示现有 Engine 兼容性尚未证实。只有其余目标约束、设备清单和软件依赖均通过时才允许预置文件。完整任务计划仍阻止部署，传输成功不会改变 Engine 兼容性，也不会生成构建或部署回执。架构不匹配或清单不完整仍为 **Blocked**。

## 如何判断增量与完整性

[FileTransport](../../packages/controller/src/transport.ts) 按文件计算 SHA-256。每次同步前再次读取本地文件，预览后发生变化时停止并要求重新预览。上传时按不超过 256 KiB 的原始字节分块，通过 SSH 会话发送 Base64 编码的块，逐块核对角色和下一偏移量。传输总量只统计文件内容，不含 SSH 和 RPC 开销。

[Runner](../../python/runner/runner.py) 在已准备的工作区中检查配置摘要和文件角色。每个环境单独存储内容，目录结构如下。

```text
~/.jetanvil/workspaces/<project-key>/<environment>/
├── manifest.json
└── inputs/
    ├── environment.json
    ├── artifacts.json
    └── objects/<sha256>
```

| 操作 | 行为 |
| --- | --- |
| `artifact.status` | 只读检查现有字节，返回需要传输的角色和清单是否一致 |
| `artifact.begin` | 复核工作区，确认增量范围并建立会话内事务。若远端需要更多文件，客户端要求重新预览 |
| `artifact.chunk` | 仅按已声明的角色、顺序和偏移接收内容，写入私有临时文件 |
| `artifact.commit` | 回读并校验新文件，重新核对复用文件、配置及前一份清单，通过后以原子替换发布清单 |
| `artifact.abort` | 放弃当前事务，释放临时文件。正常断线时也会清理未发布的暂存文件 |

清单记录版本、项目键、环境、配置摘要以及每个角色的大小和 SHA-256。**Manifest update only** 表示所需内容已经存在，只需更新清单引用。文件级增量会完整重传有变化的单个文件。旧对象保留在此环境的私有目录内，便于恢复旧版本，无自动清理。当前范围为工作区到设备的单向同步，不含跨环境共享、跨连接的分块续传、反向下载、APT 安装、模型构建或推理。

Runner 优先使用 `O_TMPFILE`。遇到不支持匿名临时文件的 OverlayFS 时，Runner 在私有目录中排他创建随机名的 `.pending-*` 文件，权限为 0600。发布时核对文件和链接数，通过打开的描述符建立硬链接并移除暂存名。强制终止进程可能遗留隐藏文件，不能把它视为有效产物。

### 异常处理

- **Cancel** 后重新预览。若连接已关闭，先 **Reconnect → Inspect → Check status**。提交期间断线时，先检查实际状态，扩展不会自动重试写入。
- **Out of date** 表示配置摘要或目录结构有变化。核对环境后点击 **Update workspace**，再预览产物。工作区的 **Ready** 只涉及配置。
- 若已登记的对象损坏，预览会将对应文件重新标为 **To upload**，手动同步后再验证。遇到未知文件冲突、目录权限不正确、链接或清单不合法时，先核查归属，不要直接覆盖。
- 若提示硬链接或 `/proc/self/fd` 不可用，请检查远端家目录所在文件系统和挂载环境。同步需要空间暂存新文件，并保留以前的内容。

## Ubuntu 回环验收

使用 Node 24 或 26、Ubuntu 图形会话、VS Code、OpenSSH 和系统 Python 的 `python3-paramiko`。测试只监听临时回环地址，不依赖实体 Jetson。详情见 [SSH 测试准备](ssh.md#ubuntu-回环验收)。

```sh
npm ci
npm run vsix
npm run vscode:ssh-smoke
JETANVIL_TEST_RESTRICTED=1 npm run vscode:ssh-smoke
```

[测试驱动](../../apps/vscode/test/host/run.cjs)安装 VSIX，在临时项目写入带有零字节、跨越多个分块的二进制测试数据。测试副本使用 opset 16，避免继承内置样本的兼容性假设。内置示例仍保留原始 opset 17。[回环服务器](../../apps/vscode/test/host/loopback.py)独立记录每块的角色、偏移和解码后大小。驱动将远端字节、清单及 SHA-256 与本地文件逐一对比。

| 环境 | 首次文件内容 | 重复预览及重连 | 单文件内容变更 | 远端应用损坏 |
| --- | ---: | ---: | ---: | ---: |
| `orin-nano-dev` | 1,081,382 B | 0 B | 仅模型 786,469 B | 仅应用 294,913 B |
| `orin-nano-release` | 1,343,492 B | 0 B | 仅 Engine 1,048,579 B | 仅应用 294,913 B |

以上为固定测试字节数，不能据此估算实际 YOLOv8 模型大小、传输性能或推理性能。测试还核对过期计划被拒绝、两环境独立、修改后的项目允许暂存但无法部署、Restricted Mode 禁止传输。临时文件会在验收完成后清理。
