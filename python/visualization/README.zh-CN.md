# JetAnvil Python 可视化

[English](README.md) · [双工程示例](../../examples/visualization/README.zh-CN.md) · [本机协议](../../contracts/visualization/v1/README.zh-CN.md)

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

使用 JetAnvil 的[已有 Web 应用](../../docs/vscode/web-apps.md)入口转发设备端口 5100，访问路径为 `/`。第二个工程选择不同的设备端口。仅接受 IPv4 回环连接，Host 为 localhost 或 127.0.0.1，允许转发后的端口号。**设备和转发主机上的其他用户也能读到数值**，请勿发布秘密。此预览版不支持公网暴露或代理域名。默认禁止参数写入。

- 显式启动，指定 1024–65535 的独立端口。同步启动子进程，握手期限 5 秒。不可用时只停用可视化，查看 active 和 error 获取状态。端口参数无效时抛出 ValueError。
- 流 ID 使用稳定的小写名称，如 frame_time。标签和单位固定，最多 64 个流。可发布有限浮点数、安全整数或 None。非有限浮点数表示缺测。元数据不合规、元数据变化、值无效或会话不可用时返回 False。新样本可以替换尚未发送的同流旧值。dropped 记录替换次数。
- 后台线程向同一进程组的子进程发送采样。浏览器每秒读取一次最新值。程序换版后重新加载页面。fork 出的进程不能复用父进程的会话。
- 使用上下文管理器或调用 close()。子进程随会话结束，退出后不保存数据。若子进程无响应，限时关闭时可能丢弃未发送的样本。
- NumPy 标量请先用 float() 或 .item() 转为 Python 标量。

## 可选实时图像

使用 `viz.start(port=5100, preview=True)` 并在循环中调用 `dashboard.image(frame)`。发布进程需要 NumPy 与支持 JPEG 的 OpenCV，无需相机。预留流名 `video` 和一个流名额。**设备和转发主机上的其他用户都可能看到画面。** 仅在可信主机上使用非敏感视频。

- 输入 uint8 NumPy 灰度图（高 × 宽）或 BGR 图（高 × 宽 × 3）。单边不超过 4096，总像素不超过 8,294,400。支持非连续切片，接收后可复用原数组。编码中的帧之外只保留一帧待处理图像。用 `images_dropped` 查看被替换和 JPEG 超限的数量。
- 未订阅、输入无效、正在复制、未启用预览或超过每秒 10 帧时返回 False。True 表示已入队。后台以质量 75 编码 JPEG，超过 4 MiB 跳过此帧。用 `image_error` 查看输入、大小或编码错误。永久故障需重启会话。原生编码卡死可能在关闭后保留一个后台线程。
- 最多三个查看者共享 MJPEG。慢客户端可能跳帧或断开，点击 **Retry preview** 重试。最后一个页面离开后稍有延迟再停止订阅，已开始的编码可能完成。预览故障不影响数值流。

## 数值曲线

点击数值旁的 **History**，同时最多展开四条曲线。窗口截至最近一次快照，显示按服务端接收时间计的最近 60 秒。橙色标记表示缺测，即使同一个 200 毫秒时间段里又收到有效值也会保留。缺测和超过三秒的间隔都断开连线。“No update for …” 仅表示最近一个样本的年龄，低频数据也适用。

每段仅保留最后一个收到的值。图中最小值和最大值按这些点计算。发送端积压和聚合都可能漏掉峰值。服务端每个流在内存中最多保留 300 段，过期数据不展示。断开时保留最后快照，重新连接后刷新。若会话已更换则清空旧画面，需重新加载页面。

## 可选显示参数

共享或不可信主机上请保持默认只读。要允许查看者修改非关键显示设置，给 `start` 传入例如 `parameters={"grid": viz.Parameter(False), "opacity": viz.Parameter(0.5, 0.0, 1.0)}`。初始值必须和应用实际设置一致。最多 16 个参数，能访问回环端口的人都可以读取最后确认的值。

1. 在启动会话的线程里循环调用 `dashboard.poll(handler)`，建议每 100 毫秒内调用一次。每次最多处理一项。同步回调 `handler(name, value)` 修改成功后返回 True，拒绝时保持原值并返回 False。SDK 无法中断回调，请让回调尽快返回，不要在别处改同一个参数。
2. 在可信本地调试器或其他受保护的通道中查看 `dashboard.write_key`。不要将其放进日志、命令行、网址或部署文件。用可信外部浏览器打开经 SSH 转发的 IPv4 数字地址，输入前核对设备和转发端口。嵌入页面和 localhost 主机名不支持写入。
3. 输入密钥后点 **Unlock**。选择一项，拖动滑块或按方向键调整草稿，精确值或极端范围用数字框输入。只有点击 **Apply** 才提交，核对应用已确认的值。结束后点 **Release control**。同时仅一个页面能写入。令牌只在页面内存中保存，从解锁或上次成功修改起 60 秒后过期。重开页面可能需要等旧令牌过期。
4. 应用需在两秒内确认。若回调抛出异常、主循环卡住或回执丢失，结果可能未知。不要重试，请查看 `dashboard.parameter_error`，核对实际状态并重启会话。SDK 不跨运行保存参数。详见[参数协议](../../contracts/visualization/v1/README.zh-CN.md)。

HTTP 监听本身没有加密。仅在可信的回环主机与经过验证的 SSH 转发中使用。不要公开暴露到网络，也不要用于安全关键控制。
