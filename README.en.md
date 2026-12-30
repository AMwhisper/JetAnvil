# JetAnvil

[简体中文](README.md) · **English** · [MIT License](LICENSE)

**JetAnvil is an open-source remote development platform for NVIDIA Jetson.** From VS Code on an Ubuntu workstation, inspect device dependencies, build projects, deploy changed files over SSH and debug Python and C++ side by side. Run projects in separate terminals or as systemd user services. Python scripts and prebuilt programs can run without an AI model.

**VS Code extension 0.2.44** · [Sidebar and editor actions](#work-from-the-sidebar) · [Web applications](#access-a-web-application-on-the-device) · [Build on Jetson](#build-two-projects-on-jetson) · [Git status and local time](#restore-a-deployment) · [Uninstall a remote project](#uninstall-a-remote-project)

**9 of 12 [roadmap milestones](#roadmap) have shipped**. P2.33 brings existing Web applications to VS Code or a browser over SSH, including live video and status pages for multiple projects. Version 0.2.43 combines it with the three-view sidebar, project comparison and release review in a single interface. Version 0.2.44 gives each action one name and icon after a trial on real hardware. It also fixes comparing and browsing remote files on devices with an overlayfs root.

[Offline installation](#try-the-vs-code-extension-offline) · [Work from the sidebar](#work-from-the-sidebar) · [SSH login and project paths](#ssh-login-and-project-paths) · [Orin Nano Super inference](#run-yolov8n-on-orin-nano-super) · [Tests](#run-the-tests) · [Documentation](#documentation)

<details>
<summary>Browse guides by feature</summary>

[Workspace rollback](#roll-back-a-workspace) · [Native debugging](#debug-two-projects-in-the-editor) · [Check JetPack compatibility](#check-jetpack-compatibility) · [APT](#manage-shared-apt-packages) · [ROS 2](#build-and-share-ros-2-interfaces) · [Builds](#build-and-deploy-projects) · [Files and ports](#browse-remote-files-and-forward-ports) · [Application diagnostics](#diagnose-application-faults) · [Service orchestration](#orchestrate-services-and-check-health) · [Background services](#run-a-background-service) · [Deployment history](#restore-a-deployment) · [Python locks](#lock-update-and-roll-back-python-environments) · [Python environments](#isolate-python-dependencies) · [Device monitoring](#monitor-device-load-and-power) · [Compare Projects](#compare-projects-and-review-a-release) · [General software projects](#plan-a-project-without-an-ai-model)

</details>

## Choose an example

| Goal | Start here | Requirements |
| --- | --- | --- |
| Manage one project while editing another | [Work from the sidebar](#work-from-the-sidebar) | A Project v2 workspace in VS Code. Open a local entry point without SSH |
| Deploy YOLOv8n to Orin Nano Super | [Run hardware inference](#run-yolov8n-on-orin-nano-super) | L4T 39.2.2, TensorRT 11.4.1, an explicitly typed FP16 model and an ARM64 executable |
| Restore two dependent services together | [Save and restore a healthy set](#roll-back-a-workspace) | One SSH host with systemd user services and retained releases and environments |
| Find a JetPack release for two projects | [Check JetPack compatibility](#check-jetpack-compatibility) | Try the Orin Nano 8GB sample offline on a workstation |
| Check shared system packages and version conflicts | [Manage shared APT packages](#manage-shared-apt-packages) | Offline for constraints, Debian or Ubuntu over SSH for installed versions |
| Use the same ROS 2 message in two projects | [Build and share ROS 2 interfaces](#build-and-share-ros-2-interfaces) | Compatible ROS 2 Humble installations on both hosts, plus colcon, ament, rosidl, CMake and Python packaging tools on the extension host |
| Build a Python wheel, a C++ executable and a source archive | [Build and deploy projects](#build-and-deploy-projects) | Python, pip, setuptools, wheel, CMake, Make and a C++ compiler on the Linux extension host |
| Open an application dashboard | [Access a Web application on the device](#access-a-web-application-on-the-device) | Project v2, an existing service and SSH with TCP forwarding enabled |
| Retrieve deployed files or forward a TCP port | [Browse remote files and forward ports](#browse-remote-files-and-forward-ports) | A deployed v2 project. Port forwarding requires direct TCP channels on the SSH server |
| Detect an unhealthy endpoint or a stalled work loop | [Try HTTP and heartbeat alerts](#diagnose-application-faults) | A Linux SSH host with systemd user services and free loopback port 18766 |
| Wait for a provider before launching a consumer | [Orchestrate clock and reader](#orchestrate-services-and-check-health) | An SSH host with systemd user services and an available loopback TCP port |
| Keep an application running across SSH connections | [Start the heartbeat service](#run-a-background-service) | An SSH host with systemd user services and lingering for operation after the last logout |
| Debug Python and C++ side by side | [Debug workspace](#debug-two-projects-in-the-editor) | A Linux SSH host with LLDB, plus CMake and a C++ compiler on the build host |
| Run two programs on one host and debug them independently | [Start clock and counter](#run-and-debug-projects-in-vs-code-terminals) | The extension and a Linux SSH host. An ordinary Ubuntu machine works |
| Inspect files, interfaces and dependency conflicts locally | [Inspect dashboard and metrics](#inspect-two-projects-locally) | Local Node.js and Python, no SSH needed |
| Test deployment, restarts and breakpoints automatically | [Run the loopback tests](#test-the-packaged-extension) | An Ubuntu desktop session. The tests start a temporary SSH server |
| Try YOLOv8 ONNX, TensorRT FP16 and live monitoring | [Try the bundled inference example](#try-a-live-stream-on-the-workstation) | Simulate inference on the workstation or use a compatible Jetson for real inference |

## What works today

For a new project, define the files, destination and entry point in `jetanvil.yaml` v2. Group projects with `jetanvil.workspace.yaml` v1. Existing `jetanvil.yaml` v1 projects retain task previews and the TensorRT inference workflow.

| Goal | Available in 0.2.44 |
| --- | --- |
| Access Web applications | Manage pages per project and environment, check port ownership, remember local ports and inspect headless devices |
| Import existing projects | Inspect source and manifests statically, review a v2 draft and confirm before creating new files. Existing v1 files stay unchanged |
| Check a workspace | Select project environments by profile and verify UUIDs, interface bindings, target constraints and file selections |
| Match JetPack releases | Compare 19 JetPack, channel and L4T combinations. Check the module, memory, Ubuntu and declared CUDA, TensorRT and cuDNN versions |
| Manage system packages | Combine APT requirements for the active profile, compare installed and candidate versions, and install missing packages and their dependencies after approval |
| Manage ROS 2 workspaces | Discover packages from `package.xml`, review dependency order, build with colcon and set the distribution, domain ID and interface release for applications, terminals and services |
| Build projects | On the Linux extension host or the ARM64 SSH device, select Python, CMake or a custom command per environment. Follow the log, inspect artifact hashes and publish the results with selected sources |
| Publish project files | Give each project and environment a dedicated directory, compare files by SHA-256 and upload only changed content. After verification, switch that directory’s `current` link |
| Manage projects on one device | Compare deployed and running releases in **Compare Projects**, inspect PIDs and logs, and switch between application, debugger and Bash terminals |
| Monitor a device | Track CPU and GPU usage, memory, temperature, CPU and GPU clocks and power across the last 60 samples, even when no application or inference task is running |
| Manage files and ports | Browse a release and its shared folder, verify transfers with SHA-256 and forward local TCP ports over SSH |
| Orchestrate a workspace | Start services in dependency order, check group health and restore a set of releases and pinned Python environments together |
| Diagnose application faults | Validate an HTTP response or track progress from the main process. Inspect failure causes, acknowledge alerts and review recovery events after reconnecting |
| Orchestrate services | Declare dependencies and checks per profile. Start in readiness order, stop in reverse, and track health and automatic recovery on the device |
| Manage background services | Pin a deployment and Python lock per project and environment, configure autostart and crash recovery, reconnect to inspect persistent logs or control individual services |
| Debug remote applications | Set breakpoints in local Python and C++ sources, step through each session and inspect variables and call stacks. Track paused projects and release IDs in **Compare Projects** |
| Manage remote processes | Open Bash, run Python scripts or executables, debug Python with `pdb`, check PIDs and release IDs, and stop or restart each project and environment separately |
| Manage deployments | Check local time and Git status in **Deployment history**. Mark stable releases, compare changes, roll back or review a full remote uninstall |
| Lock and roll back | Pin direct and transitive versions and wheel SHA-256 hashes in `jetanvil.lock`, review changes and restore a verified environment per project |
| Install Python dependencies | In **Compare Projects → Environment**, review conflicts and approve offline wheels or PyPI. Run, debug and open Bash in a separate virtual environment for each project and environment |
| Assess dependency conflicts | Compare numeric Python version constraints and review isolation suggestions. The CLI can create and verify locks for native ARM64 Debian dependencies that the Registry resolver can fully resolve |
| Inspect a device | Read JetPack, L4T, installed packages and runtime library evidence on the workspace host or over SSH |
| Plan dependencies | Declare capabilities in `jetanvil.yaml`, resolve the smallest set of additions for each environment and explain the selections |
| Preview tasks | Inspect prerequisites, build fingerprints and reasons to skip work. Rehearse locally with sample data |
| Deploy the example application | Sync changed files by SHA-256, build an engine with `trtexec` and verify reuse in a release environment |
| Monitor inference | View detections, live logs, FPS and host readings for images, video files, USB and CSI cameras or RTSP streams |

In the **Release packages installed** scenario in VS Code, the simulated device already has 39 release dependencies. Development needs six more packages on that device. Release needs none. The bundled v1 example only produces a plan. Project v2 can request a separate approval to [install missing APT packages](#manage-shared-apt-packages).

## Inspect two projects locally

Use Node.js 24 or 26 from the repository root on Ubuntu. The initial install needs network access or a populated package cache. You can then work offline. Python and ROS 2 metadata extraction uses system `/usr/bin/python3` 3.10+. No ROS 2 installation, Jetson or model is required.

```sh
npm ci
npm run --silent inspect
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml --profile release
npm run --silent inspect -- --discover examples/workspace/dashboard
```

The [sample workspace](examples/workspace/jetanvil.workspace.yaml) combines a [Python dashboard](examples/workspace/dashboard/jetanvil.yaml) and a [ROS 2 interface project](examples/workspace/metrics/jetanvil.yaml). The default `development` profile selects two files for the dashboard and three for the interface project. Switching to `release` selects `orin-nano-release` for the dashboard and keeps `default` for the interface project. The last command previews the import and leaves existing files intact.

Check `bindings` and `dependencies` in the JSON output. The `resolved` status connects `dashboard.metric` to `metrics.metric`. The projects require disjoint versions of `packaging`. The `Isolated` status means they can use separate environments. These local checks do not create virtual environments, install packages or upload files. See [workspace and file selection](docs/core/workspace.md) and [dependency locking and isolation](docs/core/lock.md).

These projects demonstrate interface and dependency checks and have no application entry points. To use **Run Project** and **Debug with pdb**, open the [clock and counter workspace](examples/processes/jetanvil.workspace.yaml). Run `npm run --silent inspect -- --workspace examples/processes/jetanvil.workspace.yaml` locally to check that each member selects one `main.py`.

## Plan a project without an AI model

A command-line utility that uses CUDA can declare its target and required capability using the [original v1 example](examples/cuda-tool/jetanvil.yaml). The [v2 example](examples/cuda-tool-v2/jetanvil.yaml) adds a persistent project UUID and an adapter. Both formats remain supported.

```yaml
version: 1
project:
  name: cuda-tool
target:
  hardware: jetson-orin-nano-series
  jetpack: "6.2.1"
  l4t: "36.4.4"
capabilities:
  run: [cuda.runtime]
```

After installing development dependencies, inspect the v2 project and use the original v1 commands to review tasks and package selection.

```sh
npm run --silent inspect -- --project examples/cuda-tool-v2/jetanvil.yaml
npm run plan -- --project examples/cuda-tool/jetanvil.yaml --task prepare
npm run demo -- --project examples/cuda-tool/jetanvil.yaml --why cuda-cudart-12-6
```

The plan lists two steps, `configure` and `prepare`. With the bundled JetPack 6.2.1 snapshot and an empty package inventory, it proposes 36 additions. The `--why` flag traces a package back to the requirement that selected it.

> `run:cuda.runtime` → `provider:nvidia:cudart` → `cuda-cudart-12-6=12.6.68-1`

Projects that declare only capabilities support configuration checks and dependency planning. To run an application, prepare files that can run on the target, configure file selection in a v2 project and follow the guides to [multi-file deployment](docs/vscode/projects.md) and [remote terminals and processes](docs/vscode/processes.md). The `inspect` command prints JSON by default. For `plan` and `demo`, add `--json` to get structured output in place of the Chinese summary.

## Try the VS Code extension offline

Use desktop VS Code 1.150 or later in the 1.x series on Ubuntu. To build from source, use Node.js 24 or 26 and run `npm ci` and `npm run vsix` from the repository root. Git does not include the generated `dist/` directory. If you already have the VSIX, use **Extensions → … → Install from VSIX…** or verify and install it from the command line.

```sh
(cd dist && sha256sum -c jetanvil-0.2.44.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.44.vsix
```

### Work from the sidebar

In a trusted VS Code window, run **JetAnvil: Open JetAnvil Workspace** and select the [clock and counter workspace](examples/processes/jetanvil.workspace.yaml). In **Projects**, select `clock`, right-click it and choose **Open Local Entry**. Select a few lines in `main.py`, then click `counter`. The status bar now targets `counter`. The editor keeps the `clock` file, cursor and selection. Switching editor tabs leaves the target unchanged.

- **Projects** sets the target for builds, deployments and launches. Expand a project to see its environments. Select an environment marked **Via Profile** to choose a profile and review the member changes. Right-click a node or press **Shift+F10** to open its menu. From the active project, open **Release Review**, inspect dependencies or [change the deployment directory](#publish-two-projects-to-the-same-ssh-host).
- **Sessions** lists applications, debuggers and project shells. Choose **Show**, **Stop** or **Close Shell** on a session without switching targets. Right-click a running application and choose **Open Web Application** for its own page. Sessions excluded by a new profile are marked **Session only**. You can still show or end them.
- **Device** manages SSH, the login terminal and forwarded ports. If the active project declares Web applications, choose **Web Applications** to open a page. Open [Compare Projects](#compare-projects-and-review-a-release) from the **Projects** toolbar for monitoring, services and deployment history. Choosing **View Details** on a project or selecting a row in **Compare Projects** changes only what you inspect. Choose **Set Active Target** to change the target.

Save your changes. On the active project row, choose **Build** if required, then **Preview Changes**. Review **Deploy Files** or **Update Project Link** when changes are pending. After verification, choose **Run Project** or **Debug in VS Code** for a supported entry point. Preview again after switching targets or reconnecting. Follow builds and transfers in **Output → JetAnvil**.

Open the active project's Python entry file to see **Run Project** in the editor toolbar. Its icon is a display with a small triangle, and the program runs on the device. The plain ▷ beside it comes from the Python extension or Code Runner and runs the file on your workstation. The **…** menu adds **Debug in VS Code** and the release review. Files from other projects and binary projects show no buttons, and they stay hidden while an application or service is running. Without a connection, build or preview, the button names the next step. Each step keeps its own confirmation.

To start the release already on the device without uploading local changes, right-click the active project and choose **More Run Options → Run Deployed Release**. JetAnvil opens **Releases** to show the version, then asks for confirmation.

Click the target in the status bar to switch projects or environments. If it shows **Configuration error**, click to open the YAML. Click the separate progress indicator to request cancellation. Enable `jetanvil.showProjectAction` in Settings for an optional next-action shortcut. It is off by default.

**Open Local Entry** finds the Python `runtime.entry` in the project’s selected source files before deployment. For binaries, open the source from the VS Code file explorer. Local windows use files on your workstation. In a Remote SSH window the files live on the extension host. JetAnvil connects separately to the deployment target. See [SSH settings](docs/vscode/ssh.md).

### SSH login and project paths

1. Choose **Device → Connect via SSH**, then **Open Remote Terminal** under the host name. The login shell starts in the SSH account’s home directory with its normal startup files, environment and prompt. No preview or deployment is required. Switching projects keeps the same terminal. Type `exit` to end the login. **Disconnect SSH** also closes it.
2. Select a member in **Projects**. Project v2 uses the local folder name for links such as `~/JetAnvil/Autoaim_2026` and `~/JetAnvil/comm_node`. Other environments add a suffix, for example `Autoaim_2026-model-check`. Choose **Release Settings → Set Project Link Name** to override the name for this project and environment in the local VS Code workspace. Clear it to restore the default. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.
3. Run **Projects → Preview Changes**. Confirm **Deploy Files** for a new release. If the files are **Up to date** and the link is missing or renamed, confirm **Update Project Link** to keep the same release ID with zero uploads. A preview alone makes no changes. If the name is taken, choose another one. Existing files, directories and unrelated links are preserved.
4. In the login terminal, run `ls -l ~/JetAnvil` and `cd ~/JetAnvil/comm_node`. Each symlink points to the environment’s `current`. After a deployment or rollback, repeat the same `cd` to enter the newly active release. Existing shells and processes stay in their original directories. Edit local sources and redeploy to keep remote integrity checks valid.

**Run Project** opens a separate application terminal. For interactive work with the verified project environment, use **Projects → Open Project Shell**. Its Bash prompt shows the host, project, environment and user, with `.` at the release root or `./src` in a subdirectory. Run `pwd -P` for the full path. Both shells have the SSH account’s permissions. Project isolation applies to runtime configuration and dependencies.

### Run and debug projects in VS Code terminals

1. Open the repository root in a trusted VS Code window. Press **Ctrl+Shift+P**, run **JetAnvil: Open JetAnvil Workspace** and select [examples/processes/jetanvil.workspace.yaml](examples/processes/jetanvil.workspace.yaml). If a workspace root or the directory containing the VS Code workspace file already contains a manifest with that name, the extension opens it first.
2. Select `clock` under **Projects**. Under **Device → Connect via SSH**, enter an OpenSSH alias or `[user@]host[:port]`. Verify the host key first and use public key authentication or an SSH agent. The Linux target needs `/usr/bin/python3` 3.10 or later.
3. Choose **Projects → Preview Changes** and check **Output → JetAnvil**. On the first deployment, choose **Deploy Files**. In the Quick Pick, check the host, destination and single **Upload** entry for `main.py`. Select **Deploy Files** to confirm. If you see **Up to date**, go straight to the next step. **Deployment writes files to the host. Applications and terminal commands run with the SSH account’s permissions.**
4. Choose **Run Project** on the active row and confirm. Stay connected, switch to `counter` and repeat the preview, deployment and launch. Both projects use the `default` environment without profiles.
5. Press Enter in the `counter` terminal to increment the count. Right-click the active project, choose **Restart…** and confirm. Check that the count resets to zero. Under **Sessions**, choose **Show** on `clock` and press Enter. Its uptime should have kept increasing. Type `q` to exit either program.

**Try a breakpoint.** Under **Sessions**, choose **Stop** on `counter`, then **Projects → Preview Changes** to verify the release. Select **More Run Options → Debug with pdb**. At successive `(Pdb)` prompts, enter `break 7`, `continue` and `p count`. Expect `0`. Enter `continue` again and press Enter at the application prompt. At the next breakpoint, `p count` should print `1`. Use `quit` to leave the debugger. See [remote terminals and process management](docs/vscode/processes.md).

### Debug two projects in the editor

Open the [debug workspace](examples/debug/jetanvil.workspace.yaml), select `development` and connect over SSH to a trusted Linux host. For C++, install `lldb-dap` or `lldb-vscode` and its matching LLDB server on the target. The adapters are separate from the VSIX. The example uses system Python and a native CMake toolchain. Use an ARM64 build host or a suitable cross-toolchain for Orin.

When a Python release is verified, JetAnvil checks for `debugpy` in the remote interpreter and the SSH account’s tool cache. If it is missing, choose **Install debugpy** on the active project row or in **Compare Projects → Session**. Choose PyPI or the offline wheel on the device. The private installation leaves system Python, project environments and lock files unchanged. Use **More Run Options → Check Remote debugpy** to repeat the check. **Run Project**, Bash and **Debug with pdb** work without it. [Installation and offline setup](apps/vscode/README.md#debug-python-and-c).

1. Set a breakpoint on line 3 in both [probe.py](examples/debug/sensor/probe.py) and [probe.cpp](examples/debug/worker/src/probe.cpp).
2. Under **Projects**, select `sensor`. On its row, choose **Preview Changes** and **Deploy Files**. After verification, choose **Debug in VS Code**. Confirm the launch and leave Python paused.
3. Switch to `worker`. Choose **Projects → Build**, preview, deploy and debug. Both projects should show **Paused**. Select a session in **Run and Debug → Call Stack** and check **Variables → Locals**. Press F10 to step over the addition. Expect `value` to change from 40 to 42 in Python and from 7 to 10 in C++.
4. Choose **Stop** on one debugger in **Sessions**. You can still step through the other or press F5 to continue. To restart a running session, choose **Restart…** on its active project. Disconnecting ends interactive sessions on that connection.

Launch mode starts a new process from the verified release. Attaching to existing PIDs or services is unavailable. No manual port configuration or `launch.json` is needed. Debug expressions can run code as the SSH user. See [debugger setup and source mapping](apps/vscode/README.md#debug-python-and-c).

### Run YOLOv8n on Orin Nano Super

We tested 0.2.35 from VS Code on Ubuntu with an 8 GB Orin Nano Super running Ubuntu 24.04.5 and L4T 39.2.2. The BSP identifies JetPack 7.2.2 by inference. The extension verified the installed CUDA runtime, TensorRT runtime, ONNX parser, Python bindings and `trtexec`. No package installation was needed.

1. Open the [hardware example](examples/orin-super/jetanvil.yaml). Use the [preparation script](examples/yolov8-tensorrt/native/prepare_yolov8n.py) with the exact [YOLOv8n export](https://huggingface.co/mobilint/YOLOv8n/blob/d39c9254ebe3d8fc057e6f07e09f2b34ac5ce37d/yolov8n.onnx) to produce `models/yolov8.onnx`. Compile the [C++ example](examples/yolov8-tensorrt/native/main.cpp) against the target CUDA and TensorRT libraries and place the ARM64 executable in `bin/yolov8-onnx`. Weights and engines are excluded from Git and the VSIX. TensorRT 11 uses explicit FP16 with FP32 input and output. The [JetPack 6.2.1 example](examples/yolov8-tensorrt/jetanvil.yaml) retains the TensorRT 10 `--fp16` flag.
2. Connect over SSH, select **SSH host → Inspect** and review **Jetson diagnostics**. In `orin-nano-dev`, prepare the workspace, preview and sync the artifacts, then choose **Build FP16 engine**. Confirm the host and digests.
3. Select **Check compatibility → Deploy application → Use sample → Run inference → Verify result**. Both the check and the inference run execute the uploaded program on the device. **Use sample** selects the coffee photo. Switch to `orin-nano-release`, prepare its workspace, select **Reuse engine**, then repeat the check, deployment and inference steps.

Both runs verified the same engine digest and returned identical boxes for cup (92.3%) and dining table (73.6%). This single-image check does not establish model accuracy or sustained throughput. See the [hardware acceptance record](docs/vscode/orin-super-acceptance.md).

For Project v2, **Device → SSH User Session** reports the account's systemd status. An idle, dedicated root-only Jetson without a normal user manager may offer **Start temporary session**. **Services stop after 25 minutes**, even if SSH disconnects. Use a normal user manager for long-running deployments.

### Check JetPack compatibility

Run **JetAnvil: Open JetAnvil Workspace** in a trusted VS Code window and select the [two-project JetPack example](examples/jetpack/jetanvil.workspace.yaml). Open **Compare Projects → Device → JetPack compatibility**.

1. Stay offline and select `development`. **Release matrix** shows that the two projects share JetPack 6.2.1 GA and L4T 36.4.4. Select **Try Orin sample** to compare the stock release with simulated CUDA 12.6 and TensorRT 10.3 packages. **Check workspace host** shows why an amd64 machine cannot match this target.
2. Use **JetAnvil: Switch Profile…** to select `portable` and compare six candidates. `legacy` selects 6.0 GA and `modern` selects the 7.2 series. In `conflict` the two CUDA ranges do not overlap, so **Incompatible** appears even offline.
3. Connect to your device and choose **Check SSH device**. JetAnvil checks the SSH host again before publishing or launching projects that target Jetson. Resolve incompatible requirements or missing evidence for the indicated member first. The sample cannot authorize deployment.

The [catalog](docs/registry/compatibility.md) covers 17 JetPack version numbers, distinguishes 6.0 DP from GA and retains both L4T versions for 5.1.5. Component defaults come from NVIDIA release documentation. The 6.2.1 resolver keeps its DEB snapshot. The [7.2.2 profile](data/profiles/orin-nano-7.2.2.json) only reuses installed files with matching versions and SHA-256 digests. See [configuration, CLI checks and acceptance tests](docs/vscode/jetpack.md).

### Manage shared APT packages

Open the [two-project APT example](examples/apt/jetanvil.workspace.yaml) with **JetAnvil: Open JetAnvil Workspace**. All example profiles are read-only.

1. Select `workstation` and open **Compare Projects → Device → System packages**. The `reader` project requires `python3 >=3.10`. The `reporter` project requires `python3 >=3.8,<<4`. Both requests appear under one package.
2. Switch to `conflict`. The second project now requires `python3 <<3.10`. The two requirements have no overlap, so the panel shows **Blocked** even offline.
3. Select `workstation` for Ubuntu amd64 or `orin` for Orin Nano 8GB. Connect via SSH and choose **Check packages** to compare installed versions, candidates and the proposed APT transaction.

For your own projects, add explicit `kind: apt` entries to `dependencies.deploy`, `run` or `verify`. With `build.location: target`, APT entries in `dependencies.build` also enter the device conflict checks and the pre-build installation plan. Every project requesting a missing package must opt in with `isolation.system.allowChanges: true` before you can choose **Install missing**. Deploying or launching a project can also prompt for missing dependencies in the corresponding phase. **Every system installation requires separate confirmation. Package scripts can run as root.** JetAnvil accepts only plans that add packages and preserve installed versions. Rolling back a release leaves system packages in place. See [version constraints, device permissions and isolated testing](docs/vscode/apt.md).

### Build two projects on Jetson

The Orin Nano Super replay test used `target.architecture: arm64` and `target.rosDistribution: jazzy` in both environments. The workstation did not need Jazzy. The bundled Humble example still builds locally by default.

1. **Prepare the device.** Select a ROS 2 member, connect over SSH and use **Device → ROS 2 → Check ROS 2** offline. If Jazzy is missing on Ubuntu 24.04 ARM64, connect as root and choose **Preview installation**. Review the package names, versions, size and digest fetched online. **Install ROS 2…** requires native mode, `isolation.system.allowChanges: true` and an unfrozen lock. JetAnvil checks signed indexes and archive hashes, tests the staged installation and publishes to `/opt/ros/jazzy`. Existing installations and system dpkg records are preserved. Removing a project leaves the shared underlay in place. See [requirements and scope](docs/vscode/ros2.md#检查和安装设备上的-ros-2).
2. **Deploy the provider first.** In the `comm_node` environment, use `build: { system: colcon, location: target, source: src/interface, directory: ros }`. Select the interface package in the file groups and prepare the compiler on the device. Review the sources and commands. Choose **Build → Preview Changes → Deploy Files** and verify the release in **Compare Projects**.
3. **Deploy the client.** For Autoaim_2026, use `build: { system: python, location: target, directory: wheels }` and `runtime.ros2: { provider: comm_node, domainId: 42 }`. Set domain ID 42 on the provider too. Declare runtime dependencies such as PyYAML and NumPy in both environments. Publishing a wheel does not install it. Replay starts from the deployed Python source.
4. **Run the receiver before the replay client.** Builds run as the SSH user in a temporary directory. Artifacts return to the extension host for SHA-256 verification. Deployment needs separate confirmation. Rebuild before publishing after a reconnect. The test exchanged frame numbers and digests over a Unix socket and checked ROS 2 messages with a local serialization round trip.

### Build and share ROS 2 interfaces

The [ROS 2 example](examples/ros2/jetanvil.workspace.yaml) has a multi-package workspace called `sensors` and a Python client called `dashboard`. They share a generated message and deploy independently. To inspect the package order without installing ROS, run `npm run --silent inspect -- --workspace examples/ros2/jetanvil.workspace.yaml` from the repository root.

1. In a trusted window, use **JetAnvil: Open JetAnvil Workspace** to open the example. Select the `lab` profile and [sensors](examples/ros2/workspace/jetanvil.yaml). Choose **Release Review** and expand **ROS 2 workspace → Package build order**. Check that `telemetry_interfaces` precedes `telemetry_reader` and review the external dependencies for each package.
2. Prepare ROS 2 Humble and the required packages on both hosts. Review the scripts and choose **Projects → Build**. Colcon creates one merged install on the Linux extension host. Check **Build artifacts** in **Release Review**. Choose **Device → Connect via SSH**, then **Projects → Preview Changes → Deploy Files** to publish the source and `ros/`. Choose **Run Project** to run `telemetry_reader/check_reading`. It decodes one message and exits.
3. Select [dashboard](examples/ros2/client/jetanvil.yaml), build its wheel and deploy to the same host. Refresh **Compare Projects**. Check the `sensors` release under **ROS 2 client** in **Release Review** and choose **Run Project** to print the interface path and reading. Use **Projects → Open Project Shell** and run `ros2 pkg prefix telemetry_interfaces`. Look for that same release ID in the path. This example needs no long-running nodes.

The client explicitly selects `runtime.ros2.provider: sensors`. Both members set `runtime.ros2.domainId` to `42`. Running sessions keep their paths when the provider changes. You can build directly on the Orin Nano. Ubuntu amd64 builds require a matching target. See the [ROS 2 workspace and runtime guide](docs/vscode/ros2.md).

### Build and deploy projects

1. In a trusted window, run **JetAnvil: Open JetAnvil Workspace** and select the [two-project build example](examples/builds/jetanvil.workspace.yaml). In `development`, select [reporter](examples/builds/reporter/jetanvil.yaml). Review **Release Review → Changes → Project build**, the selected files and the build scripts. Choose **Projects → Build** and confirm. You can do this before connecting to SSH. **Build scripts run with your account permissions on the extension host.**
2. Follow the build in **Output → JetAnvil** and expand a file under **Build artifacts** in **Release Review** to check its SHA-256. Python produces `wheels/*.whl`. Select [native](examples/builds/native/jetanvil.yaml) and build with CMake to produce `artifacts/bin/status`. Switch to the `archive` profile and build `native` again to create `artifacts/sources.zip` with a custom script.
3. Choose **Device → Connect via SSH**. For each member and environment you want to publish, choose **Projects → Preview Changes → Deploy Files**. Confirm the source and artifact list for the same release. Rebuild after changing selected inputs. Projects without a `build` section retain the direct preview and deployment workflow.

The default `build.location: local` uses the Linux extension host. That is the workstation in a local window or the remote VS Code host in a Remote SSH window. Choose `target` to build on the ARM64 device connected to JetAnvil. JetAnvil blocks detected amd64/arm64 ELF mismatches with the SSH host. Check wheel contents, runtime libraries and ABI compatibility separately. See the [extension guide](apps/vscode/README.md#build-a-project).

### Access a Web application on the device

An existing HTTP service can use its current application code. The [clock example](examples/diagnostics/clock/jetanvil.yaml) runs as a background service and needs an SSH host with systemd user services. Open its folder, connect over SSH and choose **Preview Changes → Deploy Files** in **Projects**. Then choose **Install service** and **Start service** in **Compare Projects → Service**. For your own terminal program, keep `restart: never` and choose **Run Project** after verification.

1. Select a project in **Compare Projects** and open **Session → Web applications**. The example declares device port `18766`. For your own service, use **Add Web Application…** to review a source suggestion or enter a port, protocol and path. **Save Locally** keeps the entry in this workspace. **Save to Project** updates `jetanvil.yaml`.
2. Choose **Check service**, then **Open in VS Code**, **Open in Browser** or **Copy URL**. Approve SSH forwarding and pick **Main page** for `/time` or **health** for `/health`. Both pages share a port.
3. Set a preferred local port with **Change port…**. **Stop forwarding** leaves the program running. Switching projects keeps other running members accessible. To forward on launch, set `forward: onRun` for the app and review the ports in the launch confirmation.

Each entry point has a fixed scope. **Device → Web Applications** and the **Projects** menu use the active project. The **Sessions** menu uses the project that owns that application. The controls in **Compare Projects** use the project and environment marked **Inspecting**. If a profile switch removes a member or changes its environment, its forward closes and the program keeps running. The review lists affected pages before you confirm.

For a device without a monitor, open **Device → Headless Environment** or **Compare Projects → Device → Headless environment**. You can also run **JetAnvil: Check Headless Environment** to inspect the SSH session and display status. The application must provide its own HTTP or HTTPS service. See [Web application configuration and hardware validation](docs/vscode/web-apps.md).

### Browse remote files and forward ports

Connect over SSH from a trusted Project v2 workspace. Right-click the active row in **Projects** and choose **Inspect Project → Open Remote Files** for that environment. Choose **Device → Forwarded Ports** to manage ports on the current SSH connection. Both shortcuts open the relevant section in **Compare Projects**.

1. After deployment, choose **Inspect Project → Open Remote Files** and click **Refresh** to list **Current release**. You can also select a row in **Compare Projects** and open **Files**. Enter a folder or choose **Up** to return. Select **Download**, choose a new local filename and confirm the paths. The current release is read-only.
2. Select **Shared files → Upload file**. The first successful upload creates `shared/` alongside `current/` in the deployment directory. Use it for inputs or results that should survive a release change or rollback. Applications must explicitly read or write this location.
3. For a web service already listening on the device at `127.0.0.1:8080`, expand **Port forwarding**. Set **Local port** to `18080` and **Device port** to `8080`. Choose **Start forwarding** and confirm. Open `http://127.0.0.1:18080/` on the extension host. Choose **Stop** or disconnect SSH to close the forward.

Each transfer verifies SHA-256 and accepts up to 8 GiB per file. Existing files are never overwritten. Both ends use IPv4 loopback. Forwarding requires a new confirmation after reconnecting. With VS Code Remote SSH, the local port lives on the extension host. See the [extension guide](apps/vscode/README.md#browse-remote-files-and-forward-a-port).

### Diagnose application faults

In the [two-project example](examples/diagnostics/jetanvil.workspace.yaml), `clock` serves local HTTP requests and `reader` consumes time samples. Both programs use the Python standard library and run on Ubuntu.

1. Open the sample workspace and connect over SSH. Follow the [service installation steps](#orchestrate-services-and-check-health) for `clock` and then `reader`. Choose **On failure** for both. In **Projects → Workspace Orchestration**, confirm **Start group** and wait for both services to become **Healthy**.
2. `clock` uses `health: { type: http, port: 18766 }`. The device requests `127.0.0.1:18766/health` and expects HTTP 200 with the top-level JSON string `"status": "ok"`. Create a new empty directory named `.jetanvil-demo-busy-health` in the SSH account's home. The server still returns 200 but changes the status to `"busy"`.
3. Select `clock` in **Service alerts** to read the cause and suggested action. **Acknowledge alert** marks the current incident as seen for this connection. Remove the empty directory you just created and open **Health timeline** to see recovery. You have about 14 seconds after the first failed check before the example restarts.
4. `reader` uses `health: { type: heartbeat, maxAgeSeconds: 5 }`. Its [main process](examples/diagnostics/reader/reader.py) writes the bytes `ok` to `JETANVIL_HEARTBEAT_FD` only after parsing a sample successfully. This detects a stalled work loop even when the process stays alive. Choose **Stop group** when finished.

While connected, VS Code polls known supervised services about every five seconds. It can notify you of faults and recoveries even away from **Compare Projects**. Disable `jetanvil.health.notifications` in User Settings to limit automatic polling to the visible **Compare Projects** view and keep alerts in the panel. Live notifications require SSH. Device checks and recovery continue while the services run. Reconnect to see up to 16 transitions for the installed version. Diagnostic events omit HTTP bodies. Stop older services and choose **Update service** to adopt the new launcher. See the [extension guide](apps/vscode/README.md#diagnose-application-health) for the probe contract.

### Orchestrate services and check health

Start `clock` on a local port, then launch `reader` when the clock is ready. The [two sample projects](examples/orchestration) use only the Python standard library.

1. In a trusted window with this checkout open, run **JetAnvil: Open JetAnvil Workspace** and select [examples/orchestration/jetanvil.workspace.yaml](examples/orchestration/jetanvil.workspace.yaml). Connect to an SSH account with a systemd user session. Reserve `127.0.0.1:18765` on the target for this example.
2. Open `clock` first, then `reader`. For each project, choose **Projects → Preview Changes → Deploy Files**, then **Compare Projects → Service → On failure → Install service**. Leave both stopped until both are installed.
3. Review the order under **Workspace orchestration** and confirm **Start group**. When both services are **Healthy**, select `reader` and open **View service logs** to see clock samples. **Stop group** stops `reader` before `clock`. Remove the services in the same order.
4. Declare health checks and `dependsOn` under `profiles.<profile>.services` in your workspace. Unlisted projects stay independent. The device checks the process, loopback TCP port, local HTTP endpoint or main-process heartbeat as configured. Consecutive failures trigger the installed recovery policy. A TCP check only confirms that the port accepts connections. It cannot identify the listener or validate the application protocol.

Checks run with the installed services. See [background services](#run-a-background-service) for the conditions for continued operation after SSH disconnects. After editing a check or dependency, stop the service and confirm **Update service** to apply the new policy. See [orchestration and troubleshooting](docs/vscode/orchestration.md).

### Roll back a workspace

Continue with `clock` and `reader` above. If both new releases start but use incompatible protocols, you can return to a pair you have tested together.

1. Choose **Projects → Workspace Orchestration → Check health**. Confirm that both services are **Healthy** and each runs its deployed release. Test an application request, then choose **Save checkpoint** and confirm the list.
2. Keep the old releases and their Python environments on the device. Stop the group, deploy each new release, choose **Update service** for each and select **Start group**. Keep the original checkpoint until you have tested the new pair.
3. To restore the pair, select **Preview rollback**. Compare **Deployed**, **Service**, **Checkpoint** and **Python lock**. Allow for downtime before confirming **Roll back workspace**. The device stops consumers first, switches releases and starts all members in dependency order, including previously stopped services. Each must pass its health check.

Each VS Code workspace keeps one checkpoint per SSH destination, profile and service group. If the switch fails, the Runner attempts to restore the previous releases and running set. After a disconnect, reconnect and check the outcome before retrying. Local sources, `jetanvil.lock`, databases, shared files and APT packages are outside the rollback. See [recovery details](docs/vscode/workspace-rollback.md) and [single-hop SSH settings](docs/vscode/ssh.md#通过跳板机连接).

### Run a background service

Try the [heartbeat example](examples/services/jetanvil.yaml) to run a process independently of VS Code. It uses the Python standard library and logs its UTC time and PID every 30 seconds.

1. Open this checkout in a trusted window, run **JetAnvil: Select Project Configuration** and choose `examples/services/jetanvil.yaml`. Connect to an SSH host with a working `systemctl --user`. Choose **Projects → Preview Changes → Deploy Files** and confirm the upload of `heartbeat.py`.
2. Open **Compare Projects → Service**. Choose **On failure → Install service**, check the host, project and release, then confirm. Choose **Start service** separately, note the PID and open **View service logs** for up to 100 recent lines. The service and interactive application share one slot per project and environment.
3. **Enable autostart** starts this unit with the user manager. With **Start at login**, the last logout may stop it. To start without a login, review **Enable lingering** separately and check for **Start at boot · Enabled**. Lingering affects every user service under this account and may require administrator approval.
4. Reconnect to the same SSH account, select the same project and environment, and check its PID, restart counter and logs. **Restart service** keeps the pinned release even after deployment or rollback. Use **Stop service → Update service → Start service** to adopt the current deployment.

To clean up, choose **Stop service**, **Disable autostart** if enabled, then **Remove service**. Removal preserves logs, releases and the account's lingering setting. See the [background service guide](docs/vscode/services.md).

### Isolate Python dependencies

Open the [dashboard and metrics workspace](examples/workspace/jetanvil.workspace.yaml) in a trusted window and select `development`. The SSH host needs `/usr/bin/python3` with `venv` and system pip.

1. Connect over SSH, open **Projects → Compare Projects** and select `dashboard`. Open **Environment → Dependency checks**. This project needs `packaging>=23,<24` while `metrics` needs `packaging>=24`. **Isolated** means separate installations can coexist. Incompatible requirements within one environment produce **Conflict** and block installation.
2. Place trusted compatible wheels, including transitive dependencies, in `~/.jetanvil/wheels/` on the SSH host. Alternatively, select **PyPI** to allow network downloads. Choose **Install dependencies**, review the host, member, source and requirements, then confirm. Repeat for the other member. VS Code remembers the choice in this workspace per SSH endpoint, config path, jump host, project ID and environment. A new combination defaults to offline wheels. Reconnecting rechecks the environment. A lock file alone never enables PyPI.
3. When both show **Ready**, compare their interpreters and installed versions in **Environment details**. Once the files are deployed, select and verify each member in **Projects**. Use **Projects → Open Project Shell** and run `python -c "print(__import__('packaging').__version__)"` to compare versions.

For projects with a Python entry point, **Run Project**, **More Run Options → Debug with pdb** and **Restart…** can prepare dependencies after confirmation. Python dependencies use project environments. APT packages have separate checks and approval. See [environment setup and troubleshooting](docs/vscode/environments.md).

### Lock, update and roll back Python environments

Select a member in **Compare Projects** and open **Environment**. You can start with **Preview lock** before installing anything. Existing unlocked environments remain supported.

1. **Preview lock → Apply lock** resolves dependencies on the SSH host. Check the Python version, platform and wheel hashes under **Proposed lock**. On approval, the extension prepares and verifies a separate environment before saving `jetanvil.lock` in the project. Commit this file with the project.
2. **Check for updates → Apply update** resolves the current constraints again. Review additions, removals, version changes and wheels whose hash changed at the same version. A failed installation preserves the current lock.
3. **Previous locks → Preview rollback → Roll back** verifies and reuses the earlier directory. An intact environment works even after removing the original wheels. The VS Code workspace keeps up to five previous choices per project environment and offers those matching the current declarations.

After changing a lock, select that member under **Projects**. Choose **Projects → Preview Changes** and, if prompted, **Deploy Files** before starting a new application or shell. Existing processes keep their interpreters. See the [extension guide](apps/vscode/README.md#lock-update-and-roll-back-python-environments).

### Restore a deployment

Right-click the active project in **Projects** and choose **Release Settings → Set Release Details**. For example, name an Autoaim_2026 deployment `video-replay` and note which video both nodes processed. You can also use **JetAnvil: Set Release Details** or edit the details in the **Deploy Files** review. Both fields are optional. The device stores them with the next new deployment. Review the updated preview before confirming.

Each project, environment and deployment directory on a device has its own sequence. Autoaim_2026 and comm_node can both start at `#001`. Rolling back, updating a link or changing notes alone creates no release. Deleting a single release leaves its number reserved. Older records retain their IDs. When Git is available, the extension records local HEAD and flags **Uncommitted changes** under the project. Expand a row to see the notes, full commit and release ID.

**Preview shows local state. History shows the deployment snapshot.** After **Preview Changes**, check **Release Review** or **Output → JetAnvil** for the latest Git observation. History uses the local time zone of the computer displaying VS Code. Hover over a time to see its UTC offset and original timestamp.

| Git label | Meaning |
| --- | --- |
| `Git · a1b2c3d4e5f6` | A commit with no pending changes under this project. The short hash is an example |
| `Git · a1b2c3d4e5f6 · Uncommitted changes` | The project has staged, unstaged or untracked changes |
| `Git · No commits yet` | The repository has no commits yet |
| `Git · Not tracked` / `Git · Not tracked at deployment` | Preview found no repository, or this release has no Git association. Older records can lack that information |

A failed Git check displays **Status unavailable**. A Git commit alone never rewrites a published release. If the files and environment match, preview may show your new commit while `#001` keeps its original record.

1. For a Project v2 application with Python dependencies, apply a lock and verify the environment on the SSH host. Publish with **Projects → Preview Changes → Deploy Files**. Publish again after changing a file or the lock. A lock-only update reuses every file with zero uploads.
2. In **Compare Projects**, select the project and environment. Under **Releases**, compare **Current** with **Running**. Expand a version to see its full ID and lock digest. The list shows up to 50 retained releases for that destination.
3. Choose **Preview rollback** to review additions, removals, edits, executable-bit changes and the target packages. **Compare** opens a read-only VS Code diff with the current device release on the left and the restore target on the right. Each side supports up to 256 KiB of UTF-8 text. Binary models still appear in the change list. Confirm **Roll back deployment** for the intended host and directory. The device rechecks the target files, environment and active release ID before switching `current`.
4. The running application stays on its original version. Use **Set Active Target** if needed, then open **Compare Projects → Releases** and choose **Restart deployed**, or **Start deployed** (also **More Run Options → Run Deployed Release**), to run the current release with the **saved local** Python or binary entry, arguments and working directory. Check that these settings still fit the older files.

**Cleaning up old releases.** Choose **Mark stable** to protect a known good release. **Delete release…** permanently removes one old deployment after explicit confirmation. The default is **Cancel**. Current, stable, in-use, service-pinned and locally checkpointed releases are protected. Check other workspaces and processes you launched in a full SSH terminal yourself. Deletion preserves local files, shared data and Python environments.

Projects without declared Python packages can restore source alone. Numbered releases with unlocked Python dependencies support stable marks and deletion. Rollback is unavailable for them. Legacy records without an environment binding remain view-only. Restoring a deployment leaves local source, `jetanvil.lock`, other projects, databases and system packages untouched. A frozen project requires a matching lock. See the [deployment history guide](docs/vscode/releases.md).

### Uninstall a remote project

1. Back up shared files and logs. Stop applications, debuggers and project shells in all environments. Disable and remove associated background services. Check for jobs started from a full SSH login or another workstation.
2. Activate the project under **Projects** and connect to the intended SSH account. Right-click the project and choose **Review Remote Project Uninstall…**, then **Uninstall remote project…**. Review the host, project UUID, deployment directories, all releases, shortcuts, shared files, project Python environments and service logs. The device blocks removal when it detects active use or cannot verify ownership.
3. Check every item, including separate warnings for stable releases and affected workspace rollback references. Choose **Permanently uninstall** to proceed. **Cancel** is the default. An incomplete selection changes nothing. **Removal is irreversible** and includes the current release and deployment counters. Local sources, settings and locks, other projects, system packages and shared caches stay in place.

JetAnvil scans managed environments by project UUID. It locates custom paths using current settings, paths remembered for this workspace and SSH target, or verified project shortcuts. Restore the original directory setting before previewing if an old custom path has lost all three references.

### Monitor device load and power

In a trusted Project v2 folder or workspace, select **Device → Connect via SSH**, then open **Monitoring / Hardware**. **Device monitoring** samples the host while this page is visible. No deployment, model or inference job is required. All projects on the host share the same readings. You can inspect a different project on this page or pin its logs while sampling continues.

![Monitoring charts showing live CPU, GPU, memory, temperature, clocks and GPU power on Ubuntu](docs/vscode/images/device-monitoring.png)

This view uses measurements from the Ubuntu loopback SSH test. The **Power** source `NVIDIA GPU 0` identifies the first discrete GPU. On Orin Nano, `VDD_IN` measures module input power. Unreadable metrics show **Unavailable**.

- Sampling starts at one second. Choose 1, 2 or 5 seconds under **Interval**. CPU usage appears with the second sample. Hover over a chart for its sample count, minimum and maximum.
- **Pause** freezes readings. **Resume** starts a fresh series. Hiding **Compare Projects** stops sampling. Returning to it resumes a previously active monitor. Application terminals keep running in both cases. See the [device monitoring guide](docs/vscode/monitoring.md).

### Compare projects and review a release

Leave `clock` and `counter` running. Choose **Compare Projects** on the **Projects** toolbar or run **JetAnvil: Compare Projects**. Both views in **JetAnvil Workspace** share the **Target** shown in the sidebar and status bar. Check the SSH host, workspace and profile. **Logical target** comes from the configuration.

1. Filter by name, alias or environment. Select `clock` to change only **Inspecting**. Compare **State**, **Running**, **Deployed** and **Health**. A session can keep running an earlier release after deployment. Use **JetAnvil: Refresh Project Status** to check the host again.
2. Choose **Pin logs** in **Logs**, then select `counter`. **Pinned to** still identifies `clock`. Under **Session**, **Show terminal** and **Stop** act on the selected `counter` session. Confirm **Follow output** only for a trusted application in run mode. New output can include terminal echo. Use **Releases**, **Environment**, **Files** and **Service** to inspect the selected row.
3. To publish `counter`, check for **Target** and choose **Set Active Target** if needed. Open **Release Review** from the active project menu or run **JetAnvil: Open Release Review**. In **Changes**, check the build location, deployment directory, Git state and file changes. **Dependencies** and **Releases** link to environment and history details for this target. Deployment, dependency installation and rollback each require separate approval.

When **Disconnect SSH** or a workspace change would close interactive sessions, the SSH login terminal or port forwards, JetAnvil lists the affected items and defaults to **Cancel**. Reconnect to check deployments and systemd services. Select **Projects → Preview Changes** before launching an interactive application again. See the [project comparison and release review guide](docs/vscode/explorer.md).

### Import or preview your own projects

Run **JetAnvil: Import Existing Projects** and select one or more project roots. Review each proposal and select **Create File** to write a new configuration. Upgrades from v1 are preview-only.

To explore multiple environments, use **JetAnvil: Open JetAnvil Workspace** to select the [dashboard and metrics workspace](examples/workspace/jetanvil.workspace.yaml) or open the [multi-root example](examples/workspace/metrics-lab.code-workspace). Switch members in **Projects** or run **JetAnvil: Switch Workspace Project**. Open **Release Review** to inspect **File preview** and **Interface bindings**. Choose **Switch Profile…** on the workspace row or run **JetAnvil: Switch Profile…**. Review the changes and switch to `release`. The frozen `dashboard` environment flags its missing lock. Unresolved dependencies prevent this sample from generating a complete lock.

### Publish two projects to the same SSH host

The workspace below requires an Orin Nano 8GB with JetPack 6.2.1, L4T 36.4.4 and a verified SSH host key. For an ordinary Ubuntu workstation, use the [generic two-project example](examples/processes/jetanvil.workspace.yaml). **Confirming a deployment writes files to the selected host.** If the environment declares a local build, run **Projects → Build** first. Projects with deployment-phase APT requirements check those packages first. Publishing does not launch the application.

1. In the [dashboard and metrics workspace](examples/workspace/jetanvil.workspace.yaml), select the `development` profile and `dashboard`, then choose **Device → Connect via SSH**. Check the account, host and release path.
2. The default `managed` mode uses `~/.jetanvil/projects/<project UUID>/<environment>` with an optional relative subdirectory from `deployment.directory`. Use **Release Settings → Set Project Deployment Directory** or **JetAnvil: Set Project Deployment Directory** to override the destination for this project and environment during the current session. Clear the input to restore the YAML setting.
3. Choose **Projects → Preview Changes** or run **JetAnvil: Preview Changes**. Read the changes in **Output → JetAnvil**. If the release needs updating, choose **Deploy Files** or run **JetAnvil: Deploy Files**. The Quick Pick lists paths to upload (**Upload**), paths to leave out of this release (**Omit**) and a count of reused files. Omitted files remain in the old release. Check the destination and file list. Only selecting **Deploy Files** confirms the operation. After verification, find the files under `current` in the destination directory.
4. Stay connected, switch to `metrics` and use a separate directory. Preview and confirm independently. Preview `dashboard` again to see **Up to date** if nothing changed. Updating one project leaves the other project’s release in place.

To save a custom location in a v2 project, add the following fields at the root of a single-environment project or under a specific environment. The `direct` mode requires a dedicated directory, either relative to the SSH account’s home or absolute. Use a different directory for each project and environment.

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

This example publishes files under `~/apps/dashboard-dev/current`. See the [multi-file deployment guide](docs/vscode/projects.md). For the v1 workflow, run **JetAnvil: Open YOLOv8 Example** to review the task plan. The isolated demo below opens a separate window for a simulated deployment and live preview.

### Configure an application entry point

For a v2 project that publishes `main.py` at the release root, add the following fields to the single-environment configuration, to `defaults` or to a specific environment. See the complete [counter/jetanvil.yaml](examples/processes/counter/jetanvil.yaml).

```yaml
runtime:
  type: python
  entry: main.py
```

- **Run Project** uses the entry path relative to the published files. For prebuilt programs, use `type: binary` and a file with execute permission. Python entries can use managed virtual environments. Install native libraries and external ROS 2 dependencies beforehand. For ROS 2 nodes, use `type: ros2` with a `package/executable` entry.
- **Projects → Open Project Shell** starts Bash in the verified release directory even without `runtime.entry`. Each project and environment can have one shell alongside one running or debugging application.
- **Restart…** keeps the run or debug mode and uses the currently verified release. Publishing new files leaves existing processes running. After switching members or reconnecting, use **Projects → Preview Changes** before starting or restarting an application.
- **Sessions** and **JetAnvil: Manage Remote Sessions** list PIDs and release IDs across projects. Choose **Show**, **Stop** or **Close Shell** on a session row. Switching members preserves sessions. Closing a terminal ends that session. **Disconnect SSH** ends the interactive sessions. Systemd manages background services independently.

### Try a live stream on the workstation

Keep the VSIX and its `.vsix.sha256` file together in `dist/`. The demo needs system Python 3.10+, `python3-paramiko`, an OpenSSH client and `ffmpeg`. Run `npm run vscode:live` or choose **Tasks: Run Task → JetAnvil: Local live stream**. A separate VS Code window prepares the example over a temporary loopback SSH connection. No board or camera is required.

1. Select **Start stream**. FFmpeg generates moving color bars and blocks so you can check that frames keep updating. Detections and inference latency are simulated. FPS, skipped frames, reconnects and available host readings come from the running demo.
2. After the first frame, select **Stop & save → Verify result** to verify the run receipt. **Cancel & discard** stops without a completed result. Closing the demo window removes its temporary workspace.
3. Try `npm run vscode:live -- --release` for engine reuse or `npm run vscode:live -- --check` to exercise both environments automatically. See the [live stream guide](docs/vscode/live.md) for physical devices.

### Monitor the sample coffee video

Run `npm run vscode:video` or choose **Tasks: Run Task → JetAnvil: Local video demo**. When the coffee clip appears, select **Run video → Verify result**. The screenshot shows simulated detections for the cup and spoon alongside measurements from the Ubuntu host. Both demos accept `--release` and `--check`. See the [local video demo](docs/vscode/video.md#本机演示).

![Coffee video with simulated cup and spoon detections, end-to-end FPS and Ubuntu host readings](docs/vscode/images/video-monitor.png)

<details>
<summary>Connect, sync, build and deploy manually in VS Code</summary>

### Remote devices and workspaces

1. In a trusted workspace, choose **JetAnvil: Open YOLOv8 Example**. Select **Target → Connect via SSH** and enter an OpenSSH alias with a verified host key. Authentication uses a public key or SSH agent.
2. In **Device**, choose **SSH host → Inspect** for actual measurements or **Orin Nano 8GB sample → Inspect** to replay the sample over SSH. The sample is labeled **Simulated over SSH**. Each environment resolves independently against the same observation.
3. Select an environment under **Environment match** and review **Inspect dependencies**. Check the host and environment before selecting **Prepare workspace**. This writes the effective configuration and manifest to the selected host, even with simulated device data.
4. Under **Artifact sync**, select **Preview changes**. Confirm the files, then choose **Sync artifacts**. Development syncs the ONNX model and application. A new preview recomputes digests so unchanged files can be reused.
5. For **orin-nano-dev**, open **Remote engine → Simulate build**. For a native build, open your own project on a matching Jetson target, check dependencies and select **Build FP16 engine**. Expand **Engine details** and repeat with unchanged inputs to see **Cache hit**.
6. Under **Remote deployment**, choose **Check compatibility → Deploy application**. Use **Camera or RTSP** for a source on the SSH host or **Sample stream** for a test pattern. Select **Start stream**, review the preview and charts, then select **Stop & save → Verify result**. **Minimum confidence** filters visible detections.
7. Stay connected, switch to **orin-nano-release**, prepare the release workspace and select **Reuse engine**. No local engine upload is required. Alternatively, sync an external engine and application, then select **Verify digest**. Repeat step 6. See the [engine guide](docs/vscode/engine.md) and [deployment guide](docs/vscode/deployment.md).

The built-in **Demo files** are placeholders. Use **Choose file** in your own project to select actual artifacts. Sync writes the selected files to the SSH host even in simulation. It does not install software or run inference. See [artifact synchronization](docs/vscode/artifacts.md).

For file playback, select **Sample video** or **Choose video**, then **Run video**. The Linux extension host needs `ffmpeg` and `ffprobe`. The 17-frame coffee sample uses moving demo boxes and simulated latency. Missing host metrics appear as **Unavailable**. See [video inference and monitoring](docs/vscode/video.md).

For an image, the extension host needs system Python and `python3-pil`. Select **Use sample** or **Choose image** for JPEG or PNG, then **Run inference → Verify result** to see timing statistics for five iterations. Native checks and inference execute the uploaded Linux ARM64 application with your SSH account permissions after confirmation. Only use trusted files. The [C++ sample](examples/yolov8-tensorrt/native/main.cpp) handles videos, images and a synthetic black frame. See [image inference](docs/vscode/images.md).

![Coffee photograph with simulated boxes and timing results](docs/vscode/images/image-results.png)

See the [SSH guide](docs/vscode/ssh.md) for host configuration, file locations, troubleshooting and Ubuntu loopback tests.

### Discover and match a local device

1. Choose **JetAnvil: Open YOLOv8 Example**, open **Device** and click **Discover devices**.
2. **Local host → Inspect** reads the VS Code workspace host. An x86_64 workstation is blocked for the two ARM64 environments. Restricted Mode exposes only the sample.
3. Select **Orin Nano 8GB sample → Inspect**. Expand **Capability evidence** for file digests. Change environments and choose **Inspect dependencies** to review additions and reuse.

The extension UI is in English. Inspection needs Linux and Python 3.10+ at `/usr/bin/python3`. It requires no network, Jetson SDK or administrator access. The Runner replays the sample through the same protocol. See [device discovery](docs/vscode/discovery.md).

![JetAnvil Device Inspector](docs/vscode/images/device-inspector.png)

### Rehearse locally

Select **Change input → Release packages installed** and choose **Run + Verify**. Review the plan, select **Run rehearsal** and open **Execution** for live progress and logs. Rehearsal uses simulated artifacts and needs neither Python nor a Jetson. Inspecting or importing an inventory does not trigger installation, compilation or inference. See [local execution](docs/vscode/execution.md).

</details>

## Roadmap

P2.25–P2.33 have shipped. P2.34–P2.36 are planned. The 9/12 count excludes follow-up releases. P2.33 covers existing Web services. An embedded remote desktop is out of scope. Image and interaction helpers for Python and C++ are future work.

**Why is the extension at 0.2.44 while the roadmap is at P2.33?** Extension versions follow release order. Versions [0.2.26](docs/vscode/orchestration.md) and [0.2.27](docs/vscode/diagnostics.md) introduced service ordering and application health checks. Version 0.2.34 delivered workspace orchestration. Versions 0.2.35–0.2.41 built on that milestone.

### Validation coverage

| Platform and version | Verified | Still to verify |
| --- | --- | --- |
| [Orin Nano Super, 0.2.44](docs/vscode/remote-files.md#0244-真机验证) | The same device, whose root filesystem is overlayfs. Checks in the installed extension covered **Compare**, browsing and downloading release files, uploading to `shared/` and reading it back, the rollback comparison and the device login terminal. SHA-256 matched before and after each transfer. The temporary project was uninstalled and existing deployments were unchanged | No project program was started in this round. Video, debugging and disconnect cleanup rely on the 0.2.43 results |
| [Orin Nano Super, 0.2.43](docs/vscode/web-apps.md#hardware-validation) | Repeated after combining the new interface with Web access. One device ran four separate replay projects at once. First deployment, a one-file update, rollback, Run Deployed Release, cleanup after disconnecting and uninstall all passed. Two Python projects paused at breakpoints together and stepped or stopped independently. Video kept updating inside VS Code and the 85-frame digest matched. The device's 10 earlier deployments and package list were unchanged | Full applications, cameras, serial devices, control paths, C++ debugging on the device and remote power cycling |
| [Orin Nano Super, 0.2.42](docs/vscode/web-apps.md) | Separate Web forwards for Autoaim_2026 and comm_node replay copies. Both pages returned HTTP 200. Three distinct 640×426 frames decoded and the first 85-frame digest matched. VS Code and Chrome opened the receipts page. Both ports could be rebound after stop | Full applications, camera, serial and control paths, power cycling |
| [Orin Nano Super, 0.2.41](#build-two-projects-on-jetson) | Installed Jazzy on Ubuntu 24.04 ARM64. Built the comm_node interface and a wheel for the Autoaim_2026 replay subset on the device. Separate environments used `packaging` 24.2 and 25.0. Both processes passed local message serialization and the 85-frame replay receipt check | Full application dependencies, ROS 2 node communication, camera, serial and control paths |
| [Ubuntu workstation, 0.2.40](#test-the-packaged-extension) | Installed the VSIX and deployed copies of Autoaim_2026 and comm_node over loopback SSH. Checked Git status and uninstall scope. Diagnostic programs exercised concurrent processes, breakpoints and rollback | Running and debugging both original applications together on one Jetson with camera and serial hardware |
| [Orin Nano Super, 0.2.34 baseline and compatibility build](docs/vscode/orin-super-acceptance.md#0234-基线验收范围) | Incremental deployment, monitoring, SSH terminal, health checks and coordinated source rollback for the `clock` and `reader` services | Coordinated Python environment changes on hardware, startup at boot and recovery after power loss |
| [Orin Nano Super, 0.2.35](#run-yolov8n-on-orin-nano-super) | Built and reused a YOLOv8n engine with TensorRT 11. Both environments passed single-image inference. A separate test exercised a temporary systemd user session | Sustained video workloads, camera input and other inference backends |

### Before you deploy

- Project v2 supports [Python, CMake and custom builds](docs/vscode/builds.md) and [colcon](docs/vscode/ros2.md) on the extension host or the ARM64 SSH device. Scripts run with the selected account’s permissions. The TensorRT example builds its engine on the device.
- The **[compatibility catalog](docs/registry/compatibility.md)** lists 19 platform combinations. Check the device repositories, package candidates and version conflicts before installation. [APT](docs/vscode/apt.md) adds missing packages only after confirmation.
- **[Native debugging](docs/vscode/debug.md)** supports launching Python and C++ programs. Attaching by PID is unavailable.
- **[Workspace rollback](docs/vscode/workspace-rollback.md)** requires retained releases and environments. It leaves system packages, shared files and databases unchanged.

### Milestones and extension versions

| ID | Milestone | Scope | Status |
| --- | --- | --- | --- |
| P2.25 | Background Services & Persistent Runtime | systemd user services, autostart and crash recovery | 0.2.25 |
| P2.26 | Remote Files & Port Forwarding | Browse releases, transfer files and forward TCP ports | 0.2.28 |
| P2.27 | Universal Build System | Python, CMake and custom build adapters | 0.2.29 |
| P2.28 | ROS 2 Workspace Support | ROS 2 workspaces, builds and environment management | 0.2.30 |
| P2.29 | Native Dependency Management | APT, system dependencies and conflict protection | 0.2.31 |
| P2.30 | Registry Expansion | Match devices and shared dependencies across JetPack releases | 0.2.32 |
| P2.31 | Native Remote Debugging | Native Python and C++ debugging in VS Code | 0.2.33 |
| P2.32 | Workspace Orchestration | Coordinated startup, health checks and multi-project rollback | 0.2.34 |
| P2.32.1 | Jetson Hardware Compatibility | TensorRT 11, user sessions and Orin Nano Super hardware validation | 0.2.35 |
| P2.32 addendum | Terminal and debugger setup | Dynamic Bash prompts and optional per-user debugpy installation | 0.2.36 |
| P2.32.2 | Code-First Workspace & UI Refactoring | Keep the source editor in place, run sidebar and status bar actions, review deployments in the Quick Pick | 0.2.37 |
| P2.32.2 follow-up | SSH Login & Project Links | Full device login, release-relative prompts and named links that follow rollbacks | 0.2.38 |
| P2.32.2 follow-up | Deployment History | Numbered releases, names and notes, Git provenance, stable marks, rollback diffs and protected deletion | 0.2.39 |
| P2.32.2 follow-up | Remote Project Uninstall | Git status in preview and history, local time and itemized cross-environment removal | 0.2.40 |
| P2.32.3 | Two-project Jetson validation | Saved Python package sources, managed Jazzy installation, on-device builds and replay | 0.2.41 |
| P2.33 | Web Application Access | Existing services, stable ports, per-project SSH forwarding, browser and VS Code access, headless diagnostics | 0.2.42 |
| P2.33 follow-up | Unified Workspace UI | Three-view sidebar, project comparison, release review and editor actions, combined with Web application access | 0.2.43 |
| P2.33 follow-up | Field Trial Fixes | Device terminal on its own row, one name and icon per action, quieter review notices, support for overlayfs roots | 0.2.44 |
| P2.34 | Container Deployment | Docker, Compose and container isolation. Current deployments run natively and support Python virtual environments | Planned |
| P2.35 | Universal AI Runtime | Extend the YOLOv8 ONNX and TensorRT workflow to other model types and inference backends | Planned |
| P2.36 | Stability & Release Preparation | Reliability, resource cleanup, setup wizard and release preparation | Planned |

## Architecture

The [VS Code extension](apps/vscode) and command-line examples use the same [TypeScript Core](packages/core/src/index.ts) for configuration, workspace checks and dependency analysis.

- The [Python Registry](python/registry) collects package, version and file evidence into a verifiable [offline snapshot](data/snapshots/registry-v2-jetpack-6.2.1.json).
- [Discovery](packages/discovery/src/index.ts) inspects projects statically on the workspace host and produces configuration drafts and file previews.
- [Core](packages/core/src/index.ts) resolves environment inheritance, maps each required capability to a provider, solves dependencies and previews tasks.
- The [Controller](packages/controller/src/index.ts) manages file transfers and scheduling and opens a dedicated SSH connection for each [interactive terminal](packages/controller/src/process.ts) and [native debug session](packages/controller/src/debug.ts).
- The [Runner](python/runner/runner.py) starts on demand on the target, inspects devices, verifies releases, starts pseudoterminals or debug adapters and cleans up child processes. On confirmed service installation it saves a standalone launcher and a pinned release record for the systemd user manager.

## Run the YOLOv8 ONNX example

Use Node.js 24 or 26 from the repository root. After installing the development dependencies, you can run the examples offline.

```sh
npm ci
npm run plan -- --all
npm run plan -- --task build
npm run plan -- --all --scenario repeat --task run --task verify
npm run demo
npm run demo -- --env orin-nano-release --show-config
npm run demo -- --env orin-nano-dev --why libnvinfer-bin
npm run demo -- --project examples/yolov8-tensorrt/single/jetanvil.yaml
npm run demo -- --why libnvinfer-lean10
npm run demo -- --plugins --why libnvinfer-plugin10
node examples/yolov8-tensorrt/resolve.ts --json
```

The example targets an Orin Nano 8GB running a precompiled native C++ application. The development environment builds an engine from ONNX using `trtexec` with FP16 preferred. The release environment reuses a compatible engine.

Starting with an empty inventory, development requires 45 packages and release requires 39. With all release dependencies present, development needs six more packages and release needs zero. These counts include base system and board support packages. Results on a real device depend on the model and the installed software. See the [Core API and custom inventory guide](docs/core/resolver.md).

### Preview tasks

By default, `npm run plan` previews `deploy` in the development environment. Repeat `--task` to select any combination of `configure`, `prepare`, `build`, `deploy`, `run` and `verify`. A build alone requires 41 packages. Deployment adds the runtime dependencies. Both `run` and `verify` depend on `deploy`. The release environment skips the build stage and stops if a compatible engine is missing.

Use `--scenario after-release` for a device with release dependencies installed. Choose `repeat` to replay a successful deployment with matching files, or `model-changed` to see how a new ONNX model triggers a rebuild and blocks release. The default example uses simulated digests and makes no changes. You can supply your own inventory with `--device` and pass artifact files explicitly. See [task graphs and fingerprints](docs/core/lifecycle.md).

### Configure a project

Start with the [single-environment shorthand](examples/yolov8-tensorrt/single/jetanvil.yaml). For separate development and release environments, use the [multi-environment example](examples/yolov8-tensorrt/jetanvil.yaml) and put shared target, model and inference settings in `defaults`. An environment can inherit another with `extends`. Scalars override individual fields and arrays replace entire arrays. Core infers capabilities after merging. The `engine: existing` setting requires a compatible engine.

Use `--project` to specify the YAML file, `--env` to select one environment, `--all` to solve them independently or `--show-config` to inspect the expanded configuration and field origins. Without project or environment arguments, the resolver demo shows four inventory scenarios from P2.4. The [project configuration guide](docs/core/project.md) explains precedence, diagnostics and validation. The example references a model path and ships without model weights.

### Cross-check the P2.3 results

These Python 3.10+ commands trace the evidence independently and run isolated APT simulations on Ubuntu. They require no Jetson, network access or installation of target packages.

```sh
python3 examples/yolov8-tensorrt/trace.py
python3 examples/yolov8-tensorrt/trace.py --simulate
python3 examples/yolov8-tensorrt/trace.py --simulate --plugins
```

The original P2.3 snapshot preserves 579 DEB candidates and eight groups of capability mappings. See [evidence and reproducibility](docs/registry/enrichment-6.2.1.md).

## Rebuild and verify registry snapshots

Run the commands from the repository root. Generation, validation of the enriched snapshot and the full test suite require `python3-apt` matching the system Python. The example assumes Ubuntu with `python3-venv` and `python3-pip` installed. The first dependency installation needs network access or cached packages.

```sh
/usr/bin/python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install './python/registry[test]'
baseline=data/baseline/registry-0.1
.venv/bin/jetanvil-registry migrate "$baseline/registry.json" \
  --expect "$baseline/expected.json" --check data/snapshots/registry-v2.json
.venv/bin/jetanvil-registry validate data/snapshots/registry-v2.json \
  --source "source:jetanvil:registry-0.1=$baseline/registry.json"
.venv/bin/jetanvil-registry enrich data/snapshots/registry-v2.json \
  --profile data/enrichment/jetpack-6.2.1 \
  --check data/snapshots/registry-v2-jetpack-6.2.1.json
```

The last three commands are read-only.

- `migrate --check` compares the frozen P2.1 metrics and P2.2 output bytes. Expect 112 rows, 114 evidence records, 181 relationships and one known warning about partial parsing of a Python wheel.
- `validate` checks the graph and its supporting evidence.
- `enrich --check` replays the P2.3 observations and capability catalog offline, verifying 1,890 dependency groups and the exact bytes of the enriched snapshot.

To write a migration snapshot, run the following command.

```sh
.venv/bin/jetanvil-registry migrate data/baseline/registry-0.1/registry.json \
  --expect data/baseline/registry-0.1/expected.json \
  --out data/snapshots/registry-v2.json
```

After successful validation, `--out` creates a new file or atomically replaces a v2 file with the same parent snapshot. Identical content leaves the file untouched. Enrichment cannot overwrite the parent snapshot. For a different 0.1 input, choose another destination and omit the baseline-specific `--expect` argument. See the [migration guide](docs/registry/migration-0.1.md).

For structure checks or P2.2 validation alone, install `./python/registry` in a standard isolated environment. If the system has pip but lacks its venv bootstrap files, add `--without-pip` to the first command and keep `--system-site-packages`. Reinstall the package after modifying Python sources or contracts to update the CLI. Pytest runs against the source tree.

- By default, `validate` checks structure, IDs, graph references, evidence and snapshot identity. Repeat `--source` to bind local originals for SHA-256 and JSON Pointer value checks. For 0.1 it also checks upstream URLs and digests. For non-JSON materials it checks only byte digests.
- Use `--structure-only` for structural validation alone. It is mutually exclusive with `--source`. Output identifies the validation level and the number of bound originals. The exit codes are 0 for success, 1 for validation failure and 2 for read, JSON parsing or usage errors. Distinct records at the same coordinates produce a warning and both are retained.
- Validation runs offline and leaves snapshots unchanged. It never invokes vendor commands or collectors. Passing these checks establishes internal consistency. Source accuracy and dependency solvability require separate checks. Migration uses the system Debian parser to construct dependency groups, which the integration tests check independently.

## Run the tests

The TypeScript workspaces support Node.js 24 and 26. See `.nvmrc` for the default. The full Python suite also uses `dpkg-deb`, `readelf` and `apt-get`. Install the locked npm dependencies, then run type checks, shared fixtures and baseline regression tests.

```sh
npm ci
npm run typecheck
npm test
python3 tools/debian_facts.py data/snapshots/registry-v2-jetpack-6.2.1.json \
  --check examples/yolov8-tensorrt/debian-facts.json
.venv/bin/python -m pytest -q
(cd data/baseline/registry-0.1 && sha256sum -c SHA256SUMS)
```

Image tests require `python3-pil`. Video tests need `ffmpeg` with `ffprobe`. Native process and YOLOv8 post-processing tests use `cc` and a C++17-capable `g++`.

Without `python3-apt`, run `.venv/bin/python -m pytest -q python/registry/tests tests/integration/test_mapping.py` for a subset. Some Debian unit tests will skip. The full integration suite fails if the Debian parser is unavailable. Keep a supported Node.js version on `PATH` when running pytest. Cross-language checks skip without Node.js 24 or later.

[Registry v2](contracts/registry/v2.schema.json) defines snapshots. Project configurations support both [Project v1](contracts/project/v1.schema.json) and [Project v2](contracts/project/v2.schema.json). [Workspace v1](contracts/workspace/v1.schema.json), [Local Settings v1](contracts/local/v1.schema.json) and [Lock v1](contracts/lock/v1.schema.json) have independent versions. After changing a contract, run `npm run generate` and repeat the tests. The npm suite checks generated types for drift. [TypeScript validators](packages/contracts/src/index.ts) accept decoded objects and return typed data or errors with paths. Registry publication also requires Python graph validation.

### Test the packaged extension

Use an Ubuntu graphical session with desktop VS Code, the OpenSSH client and `python3-paramiko` for the system Python. Run `npm run vsix` from the repository root, then choose a test below. The process and service tests also need the system Python `venv` module and `python3-pip`. Each test installs the VSIX in a temporary VS Code profile. No system sshd or Jetson is required.

Version 0.2.44 passed every suite in the table below again on Ubuntu. Menu names, the run icon and the device terminal were also checked with mouse clicks in an isolated window that had the Python extension and Code Runner installed. A Runner test mounts overlayfs in a user namespace to reproduce different device numbers for folders and files. It needs no administrator rights.

Version 0.2.43 passed every suite in the table below on Ubuntu, including concurrent Python and C++ debugging and the new `npm run vscode:web`. Video replay copies of Autoaim_2026 and comm_node then ran the same scenario over loopback SSH and on a leased Orin Nano Super. The copies used new project UUIDs and were uninstalled from the device afterwards. These tests did not run the full applications or start a camera, serial device or control path.

Each suite opens a VS Code window. Run at most three at once. Linux often limits a user to 128 inotify instances, and further windows then miss file changes. The debug suite needs LLDB. Set `JETANVIL_TEST_LLDB` to use a copy outside the system folders, as described in the [debugging guide](docs/vscode/debug.md).

The 0.2.40 Ubuntu tests installed the VSIX in a disposable VS Code profile and deployed copies of Autoaim_2026 and comm_node over loopback SSH. They exercised four Git states and checked that a commit alone left earlier releases unchanged. Partial selection canceled the uninstall. Full confirmation removed the remote comm_node directory and shortcut while preserving its local files and the Autoaim_2026 deployment. Diagnostic applications also exercised concurrent sessions, breakpoints, stable marks and rollback. Separate Runner tests covered multiple environments, changed shared data, service references and interrupted removal. These tests used neither the original application entry points nor a rented device.

The 0.2.39 Ubuntu loopback tests installed the VSIX in a temporary VS Code profile. Copies of Autoaim_2026 and comm_node retained three and one numbered deployments respectively. Diagnostic applications exercised Git provenance, the read-only diff editor, stable marks across reconnects, rollback of source and its locked environment, and both canceling and confirming deletion. These tests used no Jetson hardware or original application entry points.

The 0.2.38 Ubuntu loopback tests covered pre-deployment SSH login requests and input, project Bash sessions, link repair, incremental deployment and rollback. The test server used a fixed response for login requests. Both project links in the offline replay workspace resolved to verified releases. After a Python breakpoint and step, both processes confirmed the same 85 frames.

For 0.2.37 we also tested a separate offline video replay workspace on Ubuntu over loopback SSH. The receiver kept running while the Python debugger stepped through the sender in the local editor. After resuming, the two processes agreed on the SHA-256 receipt for all 85 frames. This check used file input without a camera, serial device or inference model. The replay workspace is separate from the bundled examples.

Run `npm run vscode:smoke` without SSH to check both v1 and v2 sidebar layouts and verify that switching profiles, projects and environments preserves the active source file, selection and cursor. The tests below use a temporary loopback SSH server.

| Command | What it checks |
| --- | --- |
| `npm run vscode:workspace-rollback` | Exercise health checkpoints, reconnects, drift detection, recovery from a failed start and coordinated release and Python rollback with two temporary systemd user services |
| `npm run vscode:debug` | Build a C++ probe, navigate to a Python breakpoint in the local editor, hit Python and C++ breakpoints together, step, inspect locals, restart and stop independently and verify adapter cleanup |
| `npm run vscode:registry` | Check Ubuntu host rejection, simulated 6.0 GA and 6.2.1, conflicting or missing dependencies, a target change after preview and two deployments |
| `npm run vscode:apt` | Use a [private APT root](docs/vscode/apt.md#工作站验收) to check shared constraints, read-only policy, stale approvals, indirect packages and automatic preparation before deployment. Requires `dpkg-dev` and an unprivileged account |
| `npm run vscode:apt-check` | Read the installed Python 3, ROS 2 Humble rclpy and geometry_msgs packages and verify independent deployments |
| `npm run vscode:ros2` | [ROS 2 Humble smoke test](docs/vscode/ros2.md#工作站验收) covering package order, colcon, two deployments, concurrent message serialization, terminal paths and provider drift |
| `npm run vscode:builds` | Build a wheel, a native ELF and a custom ZIP on Ubuntu. Check independent deployments, file hashes, profile switching, unchanged previews and stale input rejection |
| `npm run vscode:remote-files` | Test sidebar shortcuts for files and ports, file browsing on two deployments, chunked uploads and downloads, overwrite protection, OpenSSH loopback forwarding, occupied ports, refused channels and cleanup on disconnect |
| `npm run vscode:web` | Serve a page from each of two projects. Check editor toolbar launches, listener ownership, separate forwards, a profile switch, Run Deployed Release and cleanup after disconnecting |
| `npm run vscode:diagnostics` | Two temporary systemd user units test HTTP 200 with an unexpected JSON value, alert acknowledgment, background polling, heartbeat expiry while disconnected, an isolated restart and diagnostic history after reconnecting |
| `npm run vscode:orchestration` | Two temporary user units test TCP and process readiness, ordering, recovery with SSH disconnected, persistent logs and reverse shutdown. Requires a systemd user manager and a free loopback port |
| `npm run vscode:services` | Creates, enables and removes two temporary diagnostic units in the real systemd user manager. Checks autostart links, crash recovery, separate logs, release pins, reconnects and removal. Requires a user manager. Leaves lingering unchanged and skips reboot |
| `npm run vscode:processes` | Source and selection retention during SSH connection, deployment, terminal use and process control, deployment history, joint rollback, drift rejection, explicit restart, conflicting versions, direct and transitive pins, failed updates, offline rollback, environment drift, concurrent projects, live and idle host monitoring, pause and resume, running and deployed release comparison, pinned and isolated logs, remote file changes, independent terminals and restarts, Python breakpoints, stepping, cleanup and reconnect |
| `npm run vscode:projects` | Managed and custom directories, release detail prompts, independent numbering, incremental publishing, digest verification and reconnects |
| `npm run vscode:ssh-smoke` | SSH host key checks, device discovery, simulated v1 builds and inference, and workspace regression tests |

Append `-- /path/to/project-a /path/to/project-b` to any command in the table except `vscode:ssh-smoke` to use temporary copies of two trusted projects. **`vscode:ros2` runs Python packaging code from the first project and colcon build scripts from the second workspace.** It then starts temporary diagnostic programs. **`vscode:builds` executes the first project’s Python packaging code and the second project’s CMake rules.** Use a package at the first root and a single CMake package at the second root or under `src/`. See [test requirements](docs/vscode/builds.md#工作站验收). The diagnostics and orchestration tests run [two diagnostic processes](apps/vscode/test/host/orchestration-probe.py). The service test runs a [service probe](apps/vscode/test/host/service-probe.py). The process test runs a [diagnostic script](apps/vscode/test/host/probe.py). It compiles the original Python files to check syntax without importing or running the applications. The debug test checks local source mapping with [fixed Python and C++ probes](examples/debug). Test actual entry points and peripherals separately on the intended host.

## Documentation

Start with the [VS Code user guide](apps/vscode/README.md) in English. Most design and milestone notes below are in Chinese. They describe the implementation at each stage. Use the version in this README for installation.

| Reference | Topics |
| --- | --- |
| [Workspace and module boundaries](docs/decisions/0001-boundaries.md) | Roles of Registry, Core, Controller and Runner, and MVP scope |
| [Snapshot identity](docs/decisions/0002-snapshot.md) · [Evidence and resolution](docs/decisions/0003-evidence.md) | Accepted design decisions |
| [Data dictionary](docs/registry/v2.md) | Fields, semantic IDs, relationships, selectors and digest algorithms |
| [0.1 migration baseline](docs/registry/migration-0.1.md) | Mappings for the three source tables, known gaps and acceptance cases |
| [P2.3 enrichment](docs/registry/enrichment-6.2.1.md) · [Implementation](python/registry/src/jetanvil_registry/enrichment) | APT indexes, inspected files, providers and simulations for both environments |
| [P2.4 resolver](docs/core/resolver.md) · [Core](packages/core) · [Baseline](examples/yolov8-tensorrt/project.ts) | Capabilities, device inventories, minimal additions, explanations and cross-checks |
| [P2.5 configuration](docs/core/project.md) · [Example](examples/yolov8-tensorrt/jetanvil.yaml) | Single and multiple environments, inheritance, overrides and inferred requirements |
| [P2.6 lifecycle](docs/core/lifecycle.md) · [Preview CLI](examples/yolov8-tensorrt/lifecycle.ts) | Task dependencies, stage requirements, fingerprints and reasons for skipped or blocked tasks |
| [P2.7 visual workspace](docs/vscode/workspace.md) · [Extension](apps/vscode) | Offline installation, environment selection, task plans, dependency inspection and extension host tests |
| [P2.8 local rehearsal](docs/vscode/execution.md) · [Controller](packages/controller) | English UI, scheduling, logs, cancellation, skipped tasks and failure handling |
| [P2.9 discovery](docs/vscode/discovery.md) · [Runner](python/runner/runner.py) | Read-only inspection, device matching, provider file verification and dependency plans |
| [P2.10 SSH and remote workspaces](docs/vscode/ssh.md) · [Connection](packages/controller/src/ssh.ts) | Connection management, remote inspection, environment configuration sync and loopback tests |
| [P2.11 artifact sync](docs/vscode/artifacts.md) · [FileTransport](packages/controller/src/transport.ts) | File selection, incremental transfers, chunked uploads, SHA-256 checks and remote manifests |
| [P2.12 remote builds](docs/vscode/engine.md) · [Engine task](packages/controller/src/engine.ts) | Streaming logs, cancellation, TensorRT FP16 builds, verification and reuse across environments |
| [P2.13 deployment and inference](docs/vscode/deployment.md) · [Deployment task](packages/controller/src/deployment.ts) | Compatibility checks, application and engine deployment, single-frame inference and verification |
| [P2.14 image inference](docs/vscode/images.md) · [Native application](examples/yolov8-tensorrt/native/main.cpp) | Image preview and transfer, interactive boxes, classes, confidence, latency and estimated FPS |
| [P2.15 video and monitoring](docs/vscode/video.md) · [Video sample](examples/yolov8-tensorrt/videos/coffee-pan.mp4) | Continuous inference, live detections, end-to-end FPS, host GPU, memory and temperature |
| [P2.16 camera and RTSP streams](docs/vscode/live.md) | Capture on the target, latest-frame preview, rate limits, reconnection and run verification |
| [P2.17 projects and workspaces](docs/core/workspace.md) · [Offline inspection CLI](examples/workspace/inspect.ts) | Import previews, v1 compatibility, file selection, profiles, device slots and shared interfaces |
| [P2.17 locks and isolation](docs/core/lock.md) | Conflicts, environment fingerprints, lock creation and verification, update and rollback previews |
| [P2.18 multi-file project deployment](docs/vscode/projects.md) | Incremental SSH sync, custom directories and independent releases for each project and environment |
| [P2.19 remote terminals and processes](docs/vscode/processes.md) | Project terminals, start, stop, manual restart, Python debugging and multi-project loopback tests |
| [P2.20 Compare Projects and Release Review](docs/vscode/explorer.md) | Manage projects on one host, check integrity and running releases, pin logs and switch terminals |
| [P2.23 dependency locking and rollback](docs/vscode/python-lock.md) | Wheel hashes, frozen policy, update previews, verified rollback and troubleshooting |
| [0.2.35 hardware acceptance](docs/vscode/orin-super-acceptance.md) · [Model preparation](examples/yolov8-tensorrt/native/prepare_yolov8n.py) | Measured files, explicit FP16, engine reuse, inference and temporary user sessions |
| [0.2.34 workspace orchestration](docs/vscode/workspace-rollback.md) · [Two-service example](examples/orchestration/jetanvil.workspace.yaml) | Health checkpoints, version comparison, coordinated rollback and failure recovery |
| [0.2.33 native debugging](docs/vscode/debug.md) · [Two-project example](examples/debug/jetanvil.workspace.yaml) | SSH adapter sessions, source mapping and troubleshooting |
| [0.2.32 JetPack compatibility](docs/vscode/jetpack.md) · [Registry sources](docs/registry/compatibility.md) | Device matching, shared SDK constraints and offline reproduction |
| [0.2.31 native dependencies](docs/vscode/apt.md) | APT constraints, simulation, installation, conflict protection and isolated tests |
| [0.2.30 ROS 2 workspaces](docs/vscode/ros2.md) | Discovery, package order, merged colcon installs, shared interfaces and runtime checks |
| [0.2.29 universal builds](docs/vscode/builds.md) | Python wheels, CMake install rules, custom outputs, architecture checks and deployment |
| [0.2.28 remote files and port forwarding](docs/vscode/remote-files.md) | Directory scope, verified uploads and downloads, local SSH forwarding and troubleshooting |
| [0.2.27 application health and diagnostics](docs/vscode/diagnostics.md) | HTTP and heartbeat checks, fault drills, alerts, offline recovery and upgrading older services |
| [0.2.26 service orchestration](docs/vscode/orchestration.md) | Dependency declarations, readiness checks, group controls and recovery |
| [P2.25 background services](docs/vscode/services.md) | Systemd user units, autostart, crash recovery, reconnects and persistent output |
| [P2.24 deployment history](docs/vscode/releases.md) | Release identity, joint rollback, explicit restart and verification |
| [P2.22 dependency management and environment isolation](docs/vscode/environments.md) | Version conflicts, offline wheels, private Python environments, launch checks and troubleshooting |
| [P2.21 device monitoring](docs/vscode/monitoring.md) | Dedicated SSH sampling, sensor sources, trends, pause and resume, Ubuntu and Jetson checks |
| [Shared fixtures](fixtures/registry/README.md) | Original excerpts, synthetic records and negative cases |
| [Python migration](python/registry/src/jetanvil_registry/migration) · [TypeScript contracts](packages/contracts) | Generation and validation from source bytes, cross-language snapshot identity checks |

## Preserved prototype

The [baseline directory](data/baseline/registry-0.1) preserves the original `registry.json`, `registry.py` and `README.md` from the ZIP archive. The copies of `registry.json` and `registry.py` at the repository root also retain their original bytes. The legacy collector overwrites `registry.json` in its working directory by default. Keep it out of the baseline directory and use `--out` to save a fresh collection separately as described in the [original instructions](data/baseline/registry-0.1/README.md).

The prototype and P2.2 cover a subset of the r36.4 common APT packages. P2.3 adds subsets of four indexes checked against signed metadata. Installation and runtime behavior still need verification on the target hardware.

## License

JetAnvil's original code and documentation are available under the [MIT License](LICENSE). Copyright © 2026 AMwhisper and JetAnvil contributors.

Third-party software, vendor materials and sample assets retain their respective terms. The sample photograph by Rachel Michetti is available under CC0 via [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee). The video sample is derived from that photograph. The VSIX includes `dist/THIRD_PARTY_NOTICES.txt` with notices for bundled dependencies and sample media.
