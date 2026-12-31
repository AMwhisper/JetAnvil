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
- 看板复用 HTTP 连接。若传一张图比等待响应更快，可以提前请求下一张。传输慢时等当前画面显示后再请求，跳过中间帧。切回后台标签页后从最近画面继续。连续几秒没有新图时会显示提示，数值和控件独立刷新。
- 看板和原有的 `/stream.mjpg` 客户端共用三个并发预览名额。名额已满时可关闭其他预览。连接异常时点击 **Retry preview**。最后一次请求后，预取可额外保留 250 毫秒的编码需求，已经开始的编码可能完成。

## 数值曲线

点击数值旁的 **History**，同时最多展开四条曲线。窗口截至最近一次快照，显示按服务端接收时间计的最近 60 秒。橙色标记表示缺测，即使同一个 200 毫秒时间段里又收到有效值也会保留。缺测和超过三秒的间隔都断开连线。“No update for …” 仅表示最近一个样本的年龄，低频数据也适用。

每段仅保留最后一个收到的值。图中最小值和最大值按这些点计算。发送端积压和聚合都可能漏掉峰值。服务端每个流在内存中最多保留 300 段，过期数据不展示。断开时保留最后快照，重新连接后刷新。若会话已更换则清空旧画面，需重新加载页面。

## 可选显示参数

共享或不可信主机上请保持默认只读。要允许查看者修改非关键显示设置，给 `start` 传入例如 `parameters={"grid": viz.Parameter(False), "opacity": viz.Parameter(0.5, 0.0, 1.0)}`。初始值必须和应用实际设置一致。最多 16 个参数，能访问回环端口的人都可以读取最后确认的值。

1. 在启动会话的线程里循环调用 `dashboard.poll(handler)`，建议每 100 毫秒内调用一次。每次最多处理一项。同步回调 `handler(name, value)` 修改成功后返回 True，拒绝时保持原值并返回 False。SDK 无法中断回调，请让回调尽快返回，不要在别处改同一个参数。
2. 在可信工作站的桌面 VS Code 中通过 **Run** 启动，在 **Sessions** 下点击已核验的 HTTP 主页，在 VS Code 内打开。要用外部浏览器，在会话菜单选 **Open Web Application**，再选 **Open in Browser**。核对地址以 `http://127.0.0.1:` 开头。设备 Runner 和 SDK 均支持时，页面会自动获得调参权限。自动打开、**Copy URL**、iframe、命名路由、Remote SSH 扩展宿主、调试会话和普通 Web 服务均不带授权票据。
3. 看到 **Control granted** 后拖动滑块或输入数值，点击 **Apply**，核对应用确认的值。仅移动滑块只会修改草稿。用完点击 **Release control**。新票兑换成功后旧令牌失效。刷新时，页面先核对本标签页会话存储中的令牌，再允许修改。断线重连时也会核对。权限持续到主动交还、另一页接管或程序结束。接管前已经送出的修改仍可能完成。
4. 应用需在两秒内确认。若回调抛出异常、主循环卡住或回执丢失，结果可能未知。不要重试，请查看 `dashboard.parameter_error`，核对实际状态并重启会话。SDK 不跨运行保存参数。详见[参数协议](../../contracts/visualization/v1/README.zh-CN.md)。

**仅在可信 Linux 桌面使用。** 若直接在本机启动程序，从包含 SDK 的文件夹执行 `python3 -m jetanvil_viz open --port 5100`。命令核验本机监听者后通过 `xdg-open` 打开页面。同一 Linux 账号下的其他进程也能为本机独立程序申请权限。JetAnvil 托管的 Run 只接受启动它的 Runner 申请。请使用可信账号和私有浏览器配置。

集成浏览器可以复用已打开的标签页。若 VS Code 只支持 iframe，JetAnvil 会改用外部浏览器打开授权页面。浏览器可能把会话数据暂存到磁盘。复制标签页可能同时复制控制令牌。离开共享工作站前请点 **Release control**。

未兑换的票据 30 秒后失效。页面会清除地址栏里的票据，但桌面启动器能看到它，浏览器历史也可能保留。请勿分享带票网址。禁用标签页存储时，刷新后需从 JetAnvil 再次打开。如需手动解锁，在可信调试器里查看 `dashboard.write_key`，在已核验的页面输入后点 **Unlock**。不要将该密钥放进日志、网址、终端输出或部署文件。

HTTP 监听本身没有加密。仅在可信的回环主机与经过验证的 SSH 转发中使用。不要公开暴露到网络，也不要用于安全关键控制。
