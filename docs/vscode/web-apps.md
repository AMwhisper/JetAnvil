# Web application access over SSH

JetAnvil 0.2.42 connects an existing HTTP or HTTPS service to a trusted VS Code Project v2 workspace. The application owns the UI, authentication and interaction protocol. No display server, desktop session or JetAnvil library is required for a headless Web service. A program that only creates a native window still needs a Web output.

## Try an existing service

Open [the clock project](../../examples/diagnostics/clock/jetanvil.yaml) and connect over SSH. In **Projects**, choose **Preview Changes**, confirm **Deploy Files** if needed and select **Run Project**. In **Compare Projects**, select the clock row, open **Session → Web applications** and click **Check service**. Choose **Open in Browser** and approve forwarding. The main page returns device time as JSON. Choose **Open in VS Code → health** for the readiness endpoint. Both pages use the same SSH forward. **Copy URL** resolves a fresh address.

For your own project, right-click the active project in **Projects** and choose **Add Web Application**, or run **JetAnvil: Add Web Application**. Review the source location or enter the port manually. Static discovery looks for selected Python, Node and Compose patterns with literal ports. It does not run project code. Dynamic configuration may require manual entry. Confirm the protocol and entry path before saving.

- **Save Locally** keeps a manual entry for this workspace, project and environment in VS Code. **Remove…** removes the local entry and stops its forward.
- **Save to Project** edits and saves the manifest. Review the YAML diff. An unsaved or externally changed manifest must be reconciled first. In multi-environment projects the wizard edits the selected environment.
- Project declarations take precedence over local entries with the same ID, including when disabled. An enabled declaration also takes precedence over a local entry with the same device port.

## Project v2 reference

Place this fragment at the top level of a single-environment project, under `defaults`, or under `environments.<name>`. The example assumes an existing video dashboard.

```yaml
web:
  apps:
    monitor:
      name: Replay Monitor
      port: 5000
      path: /
      readiness: http
      forward: onRun
      open: manual
      routes:
        stream: /video_feed
        status: /status
```

| Field under `web.apps.<id>` | Meaning |
| --- | --- |
| `type`, `enabled` | Only `existing` is supported. Set `enabled: false` to suppress an inherited app. |
| `name`, `description` | Optional UI text. The app ID is the default name. |
| `port`, `protocol` | Device TCP port 1–65535, required after inheritance. Defaults to HTTP. Use `https` for TLS. |
| `path`, `routes` | Main path (default `/`) and optional named paths on this port. One enabled app per port per environment. Use simple absolute paths without an authority, dot segments, URL escapes, query or fragment. |
| `readiness` | Default `tcp` checks reachability. `http` checks the main path using HEAD, with GET on 405 or 501. The probe accepts 2xx, 3xx and 401. It does not follow redirects. HTTPS verification uses the device trust store and the address 127.0.0.1. |
| `forward`, `open` | Both default to `manual`. With `onRun`, an approved interactive start, restart, debug launch or launch of a deployed version can forward the port. Set `open` to `vscode` or `browser` to also open the main page. |

Applications and routes merge by ID under the normal environment inheritance rules. Keep IDs stable if you want to reuse saved port preferences. The legacy `debug.web` setting never authorizes forwarding. See the [schema](../../contracts/project/v2.schema.json).

## Ports and sessions

The device service must accept connections on IPv4 loopback. Prefer binding it to `127.0.0.1`. A wildcard binding can expose the service on other device interfaces. JetAnvil shows a warning when detected. The extension host binds only to `127.0.0.1`. Keep application authentication enabled because local processes can reach that address. No browser credentials belong in the manifest.

JetAnvil tries available ports from 15000 to 19999 and remembers the first successful binding per SSH target, workspace, project, environment and app. **Change port…** accepts 1024–65535. Clearing the value restores automatic allocation. Changing it closes the current forward. If a saved port is busy, choose **Cancel**, **Use another port once** or **Change saved port**. Raw port forwarding and Web applications share the SSH connection's limit of eight listeners and eight clients per listener.

With Remote SSH the local listener runs on the extension host. VS Code resolves the client-facing address, which can change. Reopen or copy the address after reconnecting. An external browser may work better for login flows or pages that block embedding. Use relative links and same-origin asset URLs to avoid hard-coded device addresses.

- Selecting another member for inspection keeps other active forwards open. In **Projects**, right-click the active project to choose **Open Web Application**. In **Compare Projects**, the **Web applications** controls apply to the project and environment marked **Inspecting**.
- **Stop forwarding** closes the tunnel and leaves the program running. Ending or replacing its managed session retires that application's forward. Disconnecting closes all listeners. Remembered ports do not reconnect on their own.
- A manually started or persistent service can be opened separately. When the runner can identify a managed process, it checks the Linux listener against that PID and its descendants. A mismatched listener blocks access. Automatic launch requires verified ownership. Without a managed PID, manual access to an unverified listener requires additional confirmation.
- **Check service** refreshes the last probe. Port ownership is checked at access time, not continuously. If the app starts slowly or pauses at a breakpoint, retry after it starts listening. If SSH refuses direct TCP channels, check server policy. A binary that needs a graphical session may still fail before it starts a server.

Open **Device → Headless Environment** or **Compare Projects → Device → Headless environment** and choose **Check headless environment**. The equivalent command, **JetAnvil: Check Headless Environment**, reports connected display evidence, SSH session display variables, common virtual display processes, boot target and user service availability. It makes no changes. An unknown session or a disconnected connector cannot establish whether a different machine will boot after power loss.

## Hardware validation

A packaged 0.2.42 VSIX on Ubuntu connected over SSH through a bastion to an Orin Nano Super running Ubuntu 24.04 ARM64. The device reported no connected display. Two isolated replay copies used the same device and separate project IDs.

| Replay copy | Device → extension host | Verified access |
| --- | --- | --- |
| Autoaim_2026 | 5000 → 15001 | Existing Flask monitor, MJPEG stream and replay status |
| comm_node | 5001 → 15000 | Read-only receipt page and status endpoint added for this test |

Both main paths returned HTTP 200. Three independently sampled frames decoded to distinct 640×426 images. A 17-frame video repeated five times produced matching 85-frame digests with zero dropped receipts in the first round. The test exchanged frame digests over a local Unix socket. VS Code and headless Chrome loaded the receipt page. A second extension launch reused the assigned ports with zero upload. Closing and reopening one forward preserved the other. Both local ports could be rebound after stopping the two projects.

The private replay fixtures, dependency archive and video stay outside the repository. The test did not use a camera, serial device, ROS 2 transport, model inference or hardware control. It did not power-cycle the device or change system packages. The public clock project exercises the same access path without those fixtures.
