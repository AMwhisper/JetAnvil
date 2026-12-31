# JetAnvil Python 可视化

[English](README.md) · [本机协议](../../contracts/visualization/v1/README.zh-CN.md)

源码预览版适用于 Linux 上的 CPython 3.10 或更新版本。把整个 `jetanvil_viz` 目录放到入口脚本旁边，连同其中的 HTML、JavaScript 和 CSS 一起部署。服务仅使用标准库，无需安装系统服务、额外包或更换扩展。

```python
import time
import jetanvil_viz as viz

with viz.start(port=5100) as dashboard:
    if not dashboard.active:
        print(dashboard.error)
    for count in range(600):
        dashboard.value("processed", count, label="Processed", unit="frames")
        time.sleep(0.1)
```

使用 JetAnvil 的[已有 Web 应用](../../docs/vscode/web-apps.md)入口转发设备端口 5100，访问路径为 `/`。第二个工程选择不同的设备端口。仅接受 IPv4 回环连接，Host 为 localhost 或 127.0.0.1，允许转发后的端口号。**设备和转发主机上的其他用户也能读到数值**，请勿发布秘密。此预览版不支持公网暴露、代理域名或参数写入。

- 显式启动，指定 1024–65535 的独立端口。同步启动子进程，握手期限 5 秒。不可用时只停用可视化，查看 active 和 error 获取状态。端口参数无效时抛出 ValueError。
- 流 ID 使用稳定的小写名称，如 frame_time。标签和单位固定，最多 64 个流。可发布有限浮点数、安全整数或 None。非有限浮点数表示缺测。元数据不合规、元数据变化、值无效或会话不可用时返回 False。新样本可以替换尚未发送的同流旧值。dropped 记录替换次数。
- 后台线程向同一进程组的子进程发送采样。浏览器每秒读取一次最新值。程序换版后重新加载页面。fork 出的进程不能复用父进程的会话。
- 使用上下文管理器或调用 close()。子进程随会话结束，退出后不保存数据。若子进程无响应，限时关闭时可能丢弃未发送的样本。
- NumPy 标量请先用 float() 或 .item() 转为 Python 标量。
