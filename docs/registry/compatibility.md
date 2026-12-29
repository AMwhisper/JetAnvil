# P2.30 · JetPack 兼容性目录

[离线目录](../../data/snapshots/jetpack.json)按 JetPack 版本、发布渠道和 L4T 版本区分 19 组平台，覆盖 Orin Nano 的 17 个 JetPack 版本号。每行保留适用的硬件系列、Ubuntu 基线、默认 CUDA、TensorRT、cuDNN 版本和对应的 NVIDIA SDK 资料链接。版本字段均为字符串，保留 `9.20`、`24.04` 等版本中的零。

## 来源和范围

[Registry v2 6.2.1 快照](../../data/snapshots/registry-v2-jetpack-6.2.1.json)含 15 条已解析的 `targets_platform` 关系。生成器保留这些关系的硬件范围，并按[人工核对的补充资料](../../data/enrichment/jetpack.json)加入四条关系。平台配对以 [NVIDIA JetPack Archive](https://developer.nvidia.com/embedded/jetpack-archive) 为依据。

- JetPack 5.1.5 同时列出 L4T 35.6.1 和 [35.6.2](https://developer.nvidia.com/embedded/jetson-linux-r3562)。这两组使用同一 SDK 默认组件表。
- [JetPack 6.0 DP](https://developer.nvidia.com/embedded/jetpack-sdk-60dp) 对应 36.2，[6.0 GA](https://developer.nvidia.com/embedded/jetpack-sdk-60) 对应 36.3。生成器保留渠道以区分同名版本。
- [7.2](https://developer.nvidia.com/embedded/jetpack/downloads/archive-7.2)、[7.2.1](https://developer.nvidia.com/embedded/jetpack/downloads/archive-7.2.1) 和 [7.2.2](https://developer.nvidia.com/embedded/jetpack/downloads/archive-7.2.2) 明确列出 Orin 家族。目录取其与父快照已有硬件的交集，未收录 Thor。7.0、7.1 没有 Orin 声明，因此也未收录。

| JetPack | L4T | Ubuntu | CUDA | TensorRT | cuDNN |
| --- | --- | --- | --- | --- | --- |
| [5.1.1](https://developer.nvidia.com/embedded/jetpack-sdk-511) 至 [5.1.8](https://developer.nvidia.com/embedded/jetpack-sdk-518) | 35.3.1、35.4.1、35.5.0、35.6.0、35.6.1、35.6.2、35.6.4、35.6.5、35.7.0 | 20.04 | 11.4 | 8.5 | 8.6 |
| 6.0 DP、6.0 GA | 36.2、36.3 | 22.04 | 12.2 | 8.6 | 8.9 |
| [6.1](https://developer.nvidia.com/embedded/jetpack-sdk-61) 至 [6.2.3](https://developer.nvidia.com/embedded/jetpack-sdk-623) | 36.4、36.4.3、36.4.4、36.5.0、36.5.2 | 22.04 | 12.6 | 10.3 | 9.3 |
| 7.2、7.2.1 | 39.2、39.2.1 | 24.04 | 13.2 | 10.16 | 9.20 |
| 7.2.2 | 39.2.2 | 24.04 | 13.2 | 11.4 | 9.20 |

表中每组只描述发布页列出的默认组合，精度为主版本和次版本。NVIDIA 允许在部分设备上单独更新计算栈，例如 [JetPack 6.2.1 发布页](https://developer.nvidia.com/embedded/jetpack-sdk-621) 说明了使用 36.3 BSP 的场景。仅凭 BSP 无法证明 SDK、特定补丁版本、DEB 或动态库已经安装。自定义组合需要额外的设备证据。此目录没有增加任何软件包、Provider、Engine 兼容性或真机验证声明。[DEB 快照证据](enrichment-6.2.1.md)仍限于 JetPack 6.2.1。0.2.35 另设[已安装文件清单](../../data/profiles/orin-nano-7.2.2.json)，记录一台 Orin Nano Super 的包版本、路径和文件 SHA-256。它只允许复用通过比对的本机文件，不能生成 APT 安装计划或证明其他镜像可用。

## 离线复现

在仓库根目录使用已安装 Registry 依赖的 Python 3.10+ 环境运行。指定源码路径可避免调用虚拟环境内早期安装的 Registry 包。

```sh
PYTHONPATH=python/registry/src .venv/bin/python -m jetanvil_registry compatibility \
  data/snapshots/registry-v2-jetpack-6.2.1.json \
  --profile data/enrichment/jetpack.json \
  --check data/snapshots/jetpack.json
.venv/bin/python -m pytest -q python/registry/tests/test_compatibility.py
```

将 `--check` 换为 `--out` 可写入目录。生成过程校验父快照和补充资料的 SHA-256，检查渠道、硬件范围和默认组件是否齐全，按 L4T 版本排序后输出确定的 JSON 字节。它不会联网抓取网页。摘要绑定本仓库审核过的输入文件，外部网页可能继续变化。

更新数据时，应逐项核对 NVIDIA 归档、对应 SDK 发布说明和补充 BSP 的硬件清单。对 6.2.3 使用发布页中各组件的详细条目，对 7.2 系列使用版本表。确认资料后更新[生成器](../../python/registry/src/jetanvil_registry/compatibility.py)的输入摘要，重新生成目录并同步扩展所用的快照摘要及边界测试。已有 Registry 0.1 和两个 v2 快照均保持原样。
