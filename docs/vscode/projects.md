# P2.18 · 发布多文件工程

JetAnvil 0.2.18 可以把一组经过选择和校验的文件发布到一台 SSH 主机。每次只更新当前工程的当前环境。成功后可从目标根目录下的 `current/` 访问整套文件。切换其他工程、环境或 Profile 不会隐式更新设备。

**此操作会真实写入 SSH 主机。** 从 0.2.32 起，声明 Jetson 目标或受支持的设备 SDK 的工程会在发布前执行 [JetPack 兼容性检查](jetpack.md)。下面的示例指定 Orin Nano 8GB、JetPack 6.2.1 和 L4T 36.4.4。普通 Ubuntu 主机可改用[通用双工程示例](../../examples/processes/jetanvil.workspace.yaml)。如声明 [APT 部署依赖](apt.md)，安装缺失包还需单独确认。发布成功只证明文件已核验，程序不会自动启动。需要运行旧版 YOLOv8 示例时请保留 v1 配置并使用[原有部署流程](deployment.md)。

从 0.2.29 起，声明本地构建的环境先执行 [Build Project](builds.md)。文件预览与发布会验证输入和产物，并将选定源码与构建产物作为同一个版本发布。

## 用两个工程试一次

1. 用 Ubuntu 桌面版 VS Code 1.150 或更高的 1.x 版本安装 [JetAnvil VSIX](../../README.zh-CN.md#安装)。在受信任的窗口中执行 **JetAnvil: Open JetAnvil Workspace**，选择[示例工作区](../../examples/workspace/jetanvil.workspace.yaml)，切换至 `development`。如需导入自己的目录，先使用 **JetAnvil: Import Existing Projects**，审阅后分别保存。详见[工程与工作区](../core/workspace.md)。
2. 选择 `dashboard`，在 **Device** 中点 **Connect via SSH**。填入已验证的 OpenSSH 主机别名或 `[user@]host[:port]`。需使用密钥或 SSH agent，主机密钥应已核验。目标 Linux 主机需提供 `/usr/bin/python3` 3.10+，本地和远程均需可访问 `/proc/self/fd`，目标文件系统应支持文件锁、私有权限、符号链接和原子重命名。参见 [SSH 连接说明](ssh.md)。
3. 核对工程、环境、SSH 主机和 **Release path**。右键点击 **Projects** 中的活动工程，选择 **Release Settings → Set Project Deployment Directory** 临时修改根目录，或保留本页的默认值。清空输入并确认即可恢复 YAML 配置。覆盖值仅在本次扩展会话内按工程 UUID 与环境保存，不修改仓库。连接其他主机前请重新核对该值。
4. 保存编辑后会自动比较，工程行末尾显示等待部署的文件数。也可以点 **Projects → Preview Changes**，在 **Output → JetAnvil** 查看摘要。需要完整清单时打开 **Release Review**，核对 **To upload**、**To reuse** 和 **Omit from next release**，展开文件可查看 SHA-256。预览发送目标和清单元数据，不发送文件内容，也不会创建目标目录。界面中的本地 **File preview** 最多显示各 200 项，部署计划单独读取完整清单。
5. 点 **Deploy Files** 并在 VS Code 的确认列表中复核实际主机、目录和数量。选 **Cancel** 可放弃，选 **Deploy Files** 才写入。上传期间可取消。收到 **Files deployed** 后再次预览，应显示 **Up to date**。在命令面板也可以执行 **JetAnvil: Preview Changes** 和 **JetAnvil: Deploy Files**。
6. 保持当前 SSH 连接，切换到 `metrics`。使用另一个专属目录重复上述操作。重新选中 `dashboard` 后会再次自动比较。两个工程各自选择何时发布，接口关联不触发联动发布。

## 工程短路径

从 0.2.38 起，Project v2 的发布同时在 SSH 账号的 `~/JetAnvil/` 中创建软链接，指向该部署目录下的 `current`。发布、单工程回滚和工作区联合回滚共用这个指针。Runner 仍按发布 ID 校验文件，应用和工程 Shell 保持启动时的版本。

- 默认名称取本机工程目录名。名称不适用时尝试工程名，再使用带简短工程 ID 的名称。非默认环境会追加环境名。在工程右键菜单选择 **Release Settings → Set Project Link Name** 可更改该工作区中当前工程和环境的偏好。名称限 1–64 个 ASCII 字母、数字、点、下划线或连字符，须以字母或数字开头。清空后恢复默认。
- 在 **Projects → Preview Changes** 核对计划。首次发布用 **Deploy Files**。仅需改名、修复或为旧版本补链时，选择 **Update Project Link**，保留现有发布版本且不上传文件。只改偏好或预览不会写入设备。改名仅清理同一部署中由 JetAnvil 创建且身份未变的旧链接。
- 同一账号下名称需唯一。已有同名文件、目录或其他软链接时，请另选名称。请为 `~/JetAnvil` 保留由当前账号拥有的真实目录，不允许组或其他用户写入。**Deployment Directory** 改变版本存储根目录，原目录的链接仍然保留。新目录需使用空闲名称。
- 打开 **Device → Remote Terminal**，运行 `ls -l ~/JetAnvil` 查看链接。部署或回滚后重新执行 `cd ~/JetAnvil/工程名` 进入当前版本。请在工作站编辑并发布源码，直接改写链接里的文件会影响版本校验。

## 目录和文件选择

| 使用方式 | 配置或操作 | 当前文件树 |
| --- | --- | --- |
| 默认托管 | 省略 `deployment` | `~/.jetanvil/projects/<projectId>/<environment>/current/` |
| 托管子目录 | `mode: managed` 和 `directory: camera` | `~/.jetanvil/projects/<projectId>/<environment>/camera/current/` |
| 固定相对目录 | `mode: direct` 和 `directory: apps/metrics` | `~/apps/metrics/current/` |
| 固定绝对目录 | `mode: direct` 和 `directory: /srv/edge/dashboard` | `/srv/edge/dashboard/current/` |
| 临时指定 | **JetAnvil: Set Project Deployment Directory** | 与 `direct` 规则相同 |

路径中的 `~` 仅用于界面展示。输入相对路径时直接写 `apps/metrics`。首次发布使用新目录或 SSH 用户拥有的空目录。指定绝对路径时应确保已有父目录可供该用户安全访问和创建子目录。扩展不会提权。目标路径不得包含隐藏目录、父级跳转、符号链接或不安全的可写父目录。系统目录与 JetAnvil 保留目录受保护。一个根目录归一个工程 UUID 和一个环境所有，不能嵌套部署或接管其他工程的根目录。改变路径不会迁移或清理原路径。

下面的片段可以放在 Project v2 单环境根节点、多环境 `defaults` 或具体环境中。

```yaml
files:
  useGitIgnore: true
  followSymlinks: false
  groups:
    source:
      include: ["src/**", "scripts/**", "pyproject.toml"]
      required: true
    config:
      include: ["config/**"]
      exclude: ["config/private/**"]
    models:
      include: ["models/**/*.onnx", "models/**/*.engine"]
deployment:
  mode: direct
  directory: apps/dashboard-dev
  layout: preserve
  groups: [source, config, models]
```

- 新导入草案默认从工程根目录开始选择文件，包括 ROS 2 工作区 `src/` 外的脚本和配置。已有 YAML 的文件规则保持有效。默认排除 Git 元数据、常见凭据路径、日志、构建缓存和被忽略的文件。**仍需人工复核配置文件中的敏感内容。**
- `deployment.groups` 省略时选择所有匹配的组。列出组名时发布这些组的并集。未匹配的必需组、空发布清单、同名冲突会阻止发布。默认 `preserve` 保留子目录。`flat` 仅使用文件名，同名时拒绝覆盖。显式开启 `followSymlinks` 时，只允许把本次选中的工程内普通文件复制为链接对应路径的文件。硬链接、设备文件和链接本身不发布。
- `lock.mode: frozen` 要求有效且与该环境需求匹配的 `jetanvil.lock`。示例 `release` 的仪表盘故意保留缺锁提示。普通模式的包和接口提示仍需在启动前检查。参见[锁文件的有效范围](../core/lock.md)。
- 单次清单最多 2,000 个文件，传输请求主体最多 480 KiB，单文件最大 8 GiB，空文件可发布。远程普通文件权限为 `0600`，带可执行位的为 `0700`。当前不保留空目录、文件所有者和时间戳。

## 增量、故障和容量

[文件筛选](../../packages/discovery/src/deployment.ts)和[传输器](../../packages/controller/src/project.ts)分开运行。预览、确认各扫描一次，按目标相对路径、大小、可执行位和 SHA-256 对照。变更的文件整份传输，每块最多 256 KiB。未变更文件从远程当前版本复制，减少网络流量。仅移除文件时可以上传零字节并切换版本。预览后源文件、成员、远端版本或差异集合发生变化时需要再次确认。

[Runner](../../python/runner/runner.py)在目标目录记录 `.jetanvil-project.json`。每次发布都在单独的 `releases/<release-id>/files/` 中准备完整副本，逐文件核对内容、权限和清单，最后原子替换 `current` 链接。旧版本仍保留。程序可以在自己的目录里[写日志和数据](processes.md#程序写出的文件)，这些内容留在写出它们的版本里，不会自动合入新版本。每次变更都需要容纳一整套新文件的磁盘空间。从 0.2.24 起，发布清单还记录部署时间及 Python 环境绑定。仅更换锁也会创建新版本。从 0.2.39 起，扩展还会记录部署编号、可选名称和备注、能读取的 Git 提交与改动状态。可在 **Compare Projects → Releases** 中[保护稳定版本、比较回滚差异和手动清理旧版本](releases.md)。从 0.2.40 起，**Preview Changes** 显示本机 Git 状态，历史按本机时区显示发布时的记录。也可在 [Projects 菜单卸载整个远端工程](releases.md#卸载远端工程)。当前没有自动清理，显式 `deployment.retention` 会提示不支持。

遇到失败时，先看 **Output → JetAnvil**。切换前的校验失败不会替换 `current`。若提交时断连或取消，客户端可能无法确定切换是否已经发生。重新连接并预览，检查活动版本和摘要，勿直接重复提交。强制终止或掉电可能留下未激活的草稿。目录冲突时应改用新的专属目录，不要删除其他工程的归属标记。

## 在 Ubuntu 上复验

安装 Node.js 24 或 26、桌面 VS Code、OpenSSH 客户端和可供系统 Python 使用的 `python3-paramiko`。从仓库根目录安装依赖并构建 VSIX，运行以下命令。

```sh
npm ci
npm run vsix
npm run vscode:projects
```

若要使用两个自选目录，替换下列路径。

```sh
npm run vscode:projects -- /path/to/project-a /path/to/project-b
```

测试在临时 VS Code 配置中离线安装 VSIX，使用仅监听回环地址的 SSH 服务。它重新扫描两个根目录并生成临时导入草案，不沿用项目的已有部署设置。第一个副本使用托管目录，第二个使用专属绝对目录。测试检查实际上传字节数、远程文件摘要和权限、无变更、过期预览、修改、移除、发布详情确认、独立编号和重连。只修改临时副本，不执行工程代码。该测试使用 Ubuntu 工作站架构。另可用 [Registry 验收](jetpack.md)覆盖 Orin Nano 8GB 模拟观测。原仓库、用户日常 VS Code 配置和系统 sshd 均保持不变。
