# JetAnvil Registry 0.1 · 采集原型

在 Linux 上安装 Python 3.10+ 和 curl，解压后进入 JetAnvil 目录运行。

    python3 -m venv .venv
    .venv/bin/python -m pip install lxml
    .venv/bin/python registry.py --out updated.json

每次运行重新获取官方网页和指定 APT 分支，无需 Jetson。默认抓取 common 的 r36.4 分支。可用 --suite r35.4 等参数切换。--cache 指向包含 archive、torch、apt 三个原始文件的目录，使用时须保证 apt 与 suite 一致。原始文件未打包。

## 可选的本地清单

在 SDK Manager 选择 JetPack 后进入第二步，退出。对 ~/.nvsdkm/dist/ 下选定的 sdkml3_*.json 使用 --manifest 文件路径，可重复传参。仅提取 sw 组件 ID、硬件引用及 schemaVersion，不执行安装脚本。当前未用完整清单验证，不解析 hwdata，不把引用自动判定为兼容。官方说明 https://docs.nvidia.com/sdk-manager/extra-config-file/index.html

## 数据边界

registry.json 是采集时的独立数据表。sources 保存原始 URL 和 SHA256。orin_nano 来自 JetPack Archive 中明确提及 Orin Nano 且有 L4T 的条目。pytorch_all 为全平台 Jetson 官方表，保留原始版本范围和空值，不能全部套用到 Orin Nano。common_arm64 为指定分支的部分计算相关包版本，Depends 保留 Debian 约束，未包含 t234 仓库。文件摘要用于追溯，未验证 APT 签名。没有推断跨表兼容性、安装软件或验证真机。更新时请另存新文件，审阅差异后再采用。
