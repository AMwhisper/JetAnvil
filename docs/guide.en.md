# User guide

[简体中文](guide.md) · [Back to README](../README.md) · [Progress report](progress.en.md) · [Development](development.en.md)

Each section covers one task. If you are new here, follow the [illustrated guide](../README.md#illustrated-guide) in the README first.

- **Start here** · [Choose an example](#choose-an-example) · [What works today](#what-works-today) · [Try the VS Code extension offline](#try-the-vs-code-extension-offline)
- **Everyday work** · [Work from the sidebar](#work-from-the-sidebar) · [SSH login and project paths](#ssh-login-and-project-paths) · [Run and debug projects in VS Code terminals](#run-and-debug-projects-in-vs-code-terminals) · [Debug two projects in the editor](#debug-two-projects-in-the-editor) · [Access a Web application on the device](#access-a-web-application-on-the-device) · [Browse remote files and forward ports](#browse-remote-files-and-forward-ports) · [Monitor device load and power](#monitor-device-load-and-power) · [Compare projects and review a release](#compare-projects-and-review-a-release)
- **Deployed versions** · [Restore a deployment](#restore-a-deployment) · [Uninstall a remote project](#uninstall-a-remote-project)
- **Your own project** · [Import or preview your own projects](#import-or-preview-your-own-projects) · [Check whether a project can run on Jetson](#check-whether-a-project-can-run-on-jetson) · [Configure an application entry point](#configure-an-application-entry-point) · [Publish two projects to the same SSH host](#publish-two-projects-to-the-same-ssh-host)
- **Builds and dependencies** · [Build and deploy projects](#build-and-deploy-projects) · [Build two projects on Jetson](#build-two-projects-on-jetson) · [Build and share ROS 2 interfaces](#build-and-share-ros-2-interfaces) · [Check JetPack compatibility](#check-jetpack-compatibility) · [Manage shared APT packages](#manage-shared-apt-packages) · [Isolate Python dependencies](#isolate-python-dependencies) · [Lock, update and roll back Python environments](#lock-update-and-roll-back-python-environments)
- **Background services** · [Run a background service](#run-a-background-service) · [Orchestrate services and check health](#orchestrate-services-and-check-health) · [Diagnose application faults](#diagnose-application-faults) · [Roll back a workspace](#roll-back-a-workspace)
- **AI inference examples** · [Run YOLOv8n on Orin Nano Super](#run-yolov8n-on-orin-nano-super) · [Try a live stream on the workstation](#try-a-live-stream-on-the-workstation) · [Monitor the sample coffee video](#monitor-the-sample-coffee-video) · [Remote devices and workspaces](#remote-devices-and-workspaces) · [Discover and match a local device](#discover-and-match-a-local-device) · [Rehearse locally](#rehearse-locally)

## Start here

### Choose an example

| Goal | Start here | Requirements |
| --- | --- | --- |
| Deploy, run, open a page, debug and roll back, step by step with pictures | [Illustrated guide](../README.md#illustrated-guide) | Any Linux host you can reach over SSH, a Jetson or an ordinary Ubuntu machine |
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
| Inspect files, interfaces and dependency conflicts locally | [Inspect dashboard and metrics](development.en.md#inspect-two-projects-locally) | Local Node.js and Python, no SSH needed |
| Test deployment, restarts and breakpoints automatically | [Run the loopback tests](development.en.md#test-the-packaged-extension) | An Ubuntu desktop session. The tests start a temporary SSH server |
| Try YOLOv8 ONNX, TensorRT FP16 and live monitoring | [Try the bundled inference example](#try-a-live-stream-on-the-workstation) | Simulate inference on the workstation or use a compatible Jetson for real inference |

### What works today

For a new project, define the files, destination and entry point in `jetanvil.yaml` v2. Group projects with `jetanvil.workspace.yaml` v1. Existing `jetanvil.yaml` v1 projects retain task previews and the TensorRT inference workflow.

| Goal | Available in 0.2.60 |
| --- | --- |
| Access Web applications | Manage pages per project and environment, check port ownership, remember local ports and inspect headless devices |
| C++ dashboards | Show raw pixels or OpenCV images alongside charts in the application process with the [C++ SDK](../cpp/visualization/README.md) |
| Dashboards | Show a live preview and charts over the same SSH connection. Use [Python](../python/visualization/README.md) or [C++](../cpp/visualization/README.md) for display settings confirmed by the application |
| Import existing projects | Inspect source and manifests statically, review a v2 draft and confirm before creating new files. Existing v1 files stay unchanged |
| Check a project for Jetson | Before the first deployment, compare the dependency list, the imports and the compiled files with the device. Find forgotten packages, SDKs to install by hand and different versions, and draft a `requirements.txt` |
| Set up and run with one confirmation | Turn the checked result into exact package versions. After one confirmation, download, install and import them on the device, then deploy and start. An interrupted setup can be picked up again |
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

### Try the VS Code extension offline

Use desktop VS Code 1.150 or later in the 1.x series on Ubuntu. For the current source version, [build the VSIX](development.en.md#build-from-source) and open the `dist` directory. For published versions, download the VSIX and its `.sha256` file from [Releases](https://github.com/AMwhisper/JetAnvil/releases). After verification, install it with the command below or choose **Extensions → … → Install from VSIX…**.

```sh
sha256sum -c jetanvil-0.2.60.vsix.sha256
code --install-extension jetanvil-0.2.60.vsix
```

## Everyday work

### Work from the sidebar

In a trusted VS Code window, run **JetAnvil: Open JetAnvil Workspace** and select the [clock and counter workspace](../examples/processes/jetanvil.workspace.yaml). In **Projects**, select `clock`, right-click it and choose **Open Local Entry**. Select a few lines in `main.py`, then click `counter`. The status bar now targets `counter`. The editor keeps the `clock` file, cursor and selection. Switching editor tabs leaves the target unchanged.

- **Projects** sets the target for builds, deployments and launches. Expand a project to see its environments. Select an environment marked **Via Profile** to choose a profile and review the member changes. Right-click a node or press **Shift+F10** to open its menu. From the active project, open **Release Review**, inspect dependencies or [change the deployment directory](#publish-two-projects-to-the-same-ssh-host).
- **Sessions** lists applications, debuggers and project shells. The Web pages of an application are listed below it and open with one click. Choose **Show**, **Stop** or **Close Shell** on a session without switching targets. Sessions excluded by a new profile are marked **Session only**. You can still show or end them.
- **Device** manages SSH, the login terminal and forwarded ports. After a disconnect, click the host row to reconnect. If the active project declares Web applications, choose **Web Applications** to open a page. Open [Compare Projects](#compare-projects-and-review-a-release) from the **Projects** toolbar for monitoring, services and deployment history. Choosing **View Details** on a project or selecting a row in **Compare Projects** changes only what you inspect. Choose **Set Active Target** to change the target.

Each project row shows its state, deployed release and next step. The number at the end counts files waiting to be deployed. A `!` means that a newer release is deployed but not running yet. Choose **Restart…** to switch to it.

**JetAnvil compares files by itself after you save, switch projects or connect.** Comparing only reads. It uploads nothing and leaves running programs alone. Several saves in a row share one comparison. Selections above 200 MB are read only when you run the project or choose **Preview Changes**. The setting `jetanvil.checkFilesAutomatically` turns this off. Projects with a build need **Build** first and are compared afterwards. Follow builds and transfers in **Output → JetAnvil**.

**After a change, one confirmation updates and starts the program.** Choose **Deploy and Run** or **Deploy and Restart**. The review lists the files to upload and the arguments. JetAnvil then uploads and verifies the files, stops the old program and starts the new one. The old program keeps running until the files are verified, and a click on the progress in the status bar cancels. To deploy only, choose **Deploy without Restarting** in the review or **Deploy Files** in the menu. Some actions always ask on their own: the first deployment to a device, installing Python or system packages, building on the device and deleting anything there.

Open the active project's Python entry file to see the run icon in the editor toolbar. The program runs on the device. The icon follows the state. It is a display with a small triangle while nothing runs, and a restart arrow while the program runs. The small arrow beside it opens more ways to run, such as other arguments and breakpoints. The plain ▷ comes from the Python extension or Code Runner and runs the file on your workstation. Files from other projects and binary projects show no icons, and they stay hidden while a background service is running. Without a connection or build, a click names the next step.

Unsaved files of the project are saved before a start, as VS Code does before debugging. The setting `debug.saveBeforeStart` applies here too. Files that changed outside VS Code are found as well, because a start compares again.

When you open a workspace or member through a symbolic link, **Open Local Entry** and breakpoints reuse an open source tab. If two tabs have unsaved edits to the same file, reconcile and save those changes before running. If a link changes, copy any unsaved edits elsewhere and close the affected tabs. Run **Developer: Reload Window** from the Command Palette and verify the project before you start it. External projects still require approval. The deployment selection still follows `files.followSymlinks`.

To start the release already on the device without uploading local changes, right-click the active project and choose **More Run Options → Run Deployed Release**. JetAnvil opens **Releases** to show the version, then asks for confirmation.

Click the target in the status bar to switch projects or environments. If it shows **Configuration error**, click to open the YAML. Click the separate progress indicator to request cancellation. The button beside the target is the next step of the active project. The project row and the top of **Release Review** suggest the same step. Turn off `jetanvil.showProjectAction` in Settings to hide it. Common actions also have [keyboard shortcuts](../README.md#keyboard-shortcuts).

**Open Local Entry** finds the Python `runtime.entry` in the project’s selected source files before deployment. For binaries, open the source from the VS Code file explorer. Local windows use files on your workstation. In a Remote SSH window the files live on the extension host. JetAnvil connects separately to the deployment target. See [SSH settings](vscode/ssh.md).

### SSH login and project paths

1. Choose **Device → Connect via SSH**, then **Remote Terminal** under the host name. The login shell starts in the SSH account’s home directory with its normal startup files, environment and prompt. No preview or deployment is required. Switching projects keeps the same terminal. Type `exit` to end the login. **Disconnect SSH** also closes it.
2. Select a member in **Projects**. Project v2 uses the local folder name for links such as `~/JetAnvil/Autoaim_2026` and `~/JetAnvil/comm_node`. Other environments add a suffix, for example `Autoaim_2026-model-check`. Choose **Release Settings → Set Project Link Name** to override the name for this project and environment in the local VS Code workspace. Clear it to restore the default. Use 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.
3. Run **Projects → Preview Changes**. Confirm **Deploy Files** for a new release. If the files are **Up to date** and the link is missing or renamed, confirm **Update Project Link** to keep the same release ID with zero uploads. A preview alone makes no changes. If the name is taken, choose another one. Existing files, directories and unrelated links are preserved.
4. In the login terminal, run `ls -l ~/JetAnvil` and `cd ~/JetAnvil/comm_node`. Each symlink points to the environment’s `current`. After a deployment or rollback, repeat the same `cd` to enter the newly active release. Existing shells and processes stay in their original directories. Edit local sources and redeploy to keep remote integrity checks valid.

Terminals, Web pages and debuggers on one device share a single SSH login, so they open faster. File uploads use another connection and never slow down a terminal. If an upload is much slower than usual, disconnect and connect again. That usually helps.

**Run Project** opens a separate application terminal. For interactive work with the verified project environment, use **Projects → Open Project Shell**. Its Bash prompt shows the host, project, environment and user, with `.` at the release root or `./src` in a subdirectory. Run `pwd -P` for the full path. Both shells have the SSH account’s permissions. Project isolation applies to runtime configuration and dependencies.

### Run and debug projects in VS Code terminals

1. Open the repository root in a trusted VS Code window. Press **Ctrl+Shift+P**, run **JetAnvil: Open JetAnvil Workspace** and select [examples/processes/jetanvil.workspace.yaml](../examples/processes/jetanvil.workspace.yaml). If a workspace root or the directory containing the VS Code workspace file already contains a manifest with that name, the extension opens it first.
2. Select `clock` under **Projects**. Under **Device → Connect via SSH**, enter an OpenSSH alias or `[user@]host[:port]`. Verify the host key first and use public key authentication or an SSH agent. The Linux target needs `/usr/bin/python3` 3.10 or later.
3. JetAnvil compares the files after connecting. Choose **Deploy and Run** on the active row. For the first deployment, check the host, destination and single **Upload** entry for `main.py`, select **Deploy Files**, then confirm the start. If the files are already up to date, the row offers **Run Project** instead. **Deployment writes files to the host. Applications and terminal commands run with the SSH account’s permissions.**
4. Stay connected, switch to `counter`, and deploy and run it in the same way. Both projects use the `default` environment without profiles.
5. Press Enter in the `counter` terminal to increment the count. Right-click the active project, choose **Restart…** and confirm. Check that the count resets to zero. Under **Sessions**, choose **Show** on `clock` and press Enter. Its uptime should have kept increasing. Type `q` to exit either program.

**Arguments.** Click the small arrow beside the run icon or right-click the active project, then choose **Run with Arguments…**. You can also select the **Arguments** row in a start review. The box starts with the current arguments. Below it are the project default, the presets from `jetanvil.yaml` and the last five lists you used. Put quotes around anything with spaces. No shell is involved, so `*`, `$` and `|` reach the program unchanged, and the box points that out. A restart keeps the arguments in use. After a stop, the next start uses the project default. The star saves the arguments as a preset, which adds one line to the YAML. Arguments you type stay on this computer. Anything that looks like a password or token brings up a warning and is never remembered, because other users of the device can see the arguments of a program.

**When a start fails.** If a program ends with an error within 5 seconds, JetAnvil shows the exit code and the last line of output. **Show Line** opens the source line if the traceback names one. After a new deployment, **Go Back to #001 and Run** starts the last release that worked, with the same arguments. Your local files stay as they are.

**Files that a program writes.** A program can write logs, recordings, calibration files and databases into its own folder. The same release still starts again and rolls back afterwards. New `.py`, `.pyc` and `.so` files, executables, links and files without a suffix count as changes and need another deployment. The files stay with the release that wrote them and are not carried over to the next one. Find them with **Remote Terminal** in the project folder under `~/JetAnvil/`. To run Python by hand, use **Open Project Shell**, or add `-B` in **Remote Terminal**. Otherwise the `__pycache__` it leaves counts as a change too.

**Try a breakpoint.** Select `counter` and choose **More Run Options → Debug with pdb**. The running program ends first. At successive `(Pdb)` prompts, enter `break 7`, `continue` and `p count`. Expect `0`. Enter `continue` again and press Enter at the application prompt. At the next breakpoint, `p count` should print `1`. Use `quit` to leave the debugger. See [remote terminals and process management](vscode/processes.md).

### Debug two projects in the editor

Open the [debug workspace](../examples/debug/jetanvil.workspace.yaml), select `development` and connect over SSH to a trusted Linux host. For C++, install `lldb-dap` or `lldb-vscode` and its matching LLDB server on the target. The adapters are separate from the VSIX, and JetAnvil can [install them](vscode/debug.md#安装-lldb). The example uses system Python and a native CMake toolchain. For Orin, [build on the device](vscode/builds.md#在-arm64-设备上构建) or use an ARM64 build host or a suitable cross-toolchain.

When a Python release is verified, JetAnvil checks for `debugpy` in the remote interpreter and the SSH account’s tool cache. If it is missing, choose **Install debugpy** on the active project row or in **Compare Projects → Session**. Choose PyPI or the offline wheel on the device. The private installation leaves system Python, project environments and lock files unchanged. Use **More Run Options → Check Remote debugpy** to repeat the check. **Run Project**, Bash and **Debug with pdb** work without it. [Installation and offline setup](../apps/vscode/README.md#debug-python-and-c).

1. Set a breakpoint on line 3 in both [probe.py](../examples/debug/sensor/probe.py) and [probe.cpp](../examples/debug/worker/src/probe.cpp).
2. Under **Projects**, select `sensor` and choose **Debug in VS Code**. The first time, confirm the deployment and then the start. Leave Python paused.
3. Switch to `worker`. Choose **Projects → Build**, then **Debug in VS Code**. Both projects should show **Paused**. Select a session in **Run and Debug → Call Stack** and check **Variables → Locals**. Press F10 to step over the addition. Expect `value` to change from 40 to 42 in Python and from 7 to 10 in C++.
4. Choose **Stop** on one debugger in **Sessions**. You can still step through the other or press F5 to continue. To restart a running session, choose **Restart…** on its active project. Disconnecting ends interactive sessions on that connection.

Launch mode starts a new process from the verified release. Attaching to existing PIDs or services is unavailable. No manual port configuration or `launch.json` is needed. Debug expressions can run code as the SSH user. See [debugger setup and source mapping](../apps/vscode/README.md#debug-python-and-c).

### Access a Web application on the device

An existing HTTP service can use its current application code. The [clock example](../examples/diagnostics/clock/jetanvil.yaml) runs as a background service and needs an SSH host with systemd user services. Open its folder, connect over SSH and choose **Deploy Files** in **Projects**. Then choose **Install service** and **Start service** in **Compare Projects → Service**. For your own terminal program, keep `restart: never` and choose **Deploy and Run**.

1. Select a project in **Compare Projects** and open **Session → Web applications**. The example declares device port `18766`. For your own service, use **Add Web Application…** to review a source suggestion or enter a port, protocol and path. **Save Locally** keeps the entry in this workspace. **Save to Project** updates `jetanvil.yaml`.
2. Choose **Check service**, then **Open in VS Code**, **Open in Browser** or **Copy URL**. Approve SSH forwarding and pick **Main page** for `/time` or **health** for `/health`. Both pages share a port.
3. A program paused at a breakpoint cannot answer. Its page row then shows **Waits at the breakpoint** until you continue. Set a preferred local port with **Change port…**. **Stop forwarding** leaves the program running. Switching projects keeps other running members accessible. To forward on launch, set `forward: onRun` for the app and review the ports in the launch confirmation.

The automatic check can finish before a slow application starts listening. If the program is still running and you see `No service is listening on the device port.`, check the terminal for startup messages. Once the service is ready, choose **Check service** under **Session → Web applications** and open the page again. You can keep the program running.

### Add a dashboard offline

1. Save your files and select the active Project v2 in a trusted Linux workspace. Run **JetAnvil: Add Visualization SDK…** from the Command Palette. No SSH connection is needed. Choose **Python** or **C++**.
2. C++ suggestions include folders where CMakeLists.txt calls `add_executable`, `ament_auto_add_executable` or a ROS 2 component registration macro directly. Pick a suggested destination or enter an existing parent directory relative to the project. Use `.` for the project root. JetAnvil adds `jetanvil_viz` under that directory. Review **Create** and **Keep** before confirming. Both SDKs can share one folder. Copying needs Linux `/proc` and a filesystem with hard links.
3. A read-only example opens after the first copy. Run the command again and choose **Show Example** to revisit it. For ROS 2 Python packages, choose **Open setup.py** on the check page and merge the two entries in the example comments. Integrate the calls into your own code and review **File Selection** and deployment groups. The command does not edit YAML, CMake or ROS 2 packaging, install packages or deploy anything.
4. **Check for Jetson** also offers **Add Visualization SDK…** for missing sources. If existing files are excluded, use **File Selection** and review ignore rules. Run **Check Again** after changing the files.

Running the command again keeps identical files. If a listed file differs, the command names it and copies nothing. Back up or rename the existing folder before switching versions, including any other SDK it contains. If an operation is interrupted, inspect any new files listed in the error before retrying.

For C++17 projects, [enable the preview](../cpp/visualization/README.md#show-an-image). In **Add Web Application…** enter the session’s device port manually and use `/` as the path. Give each project its own port. After starting the project, open the page from **Sessions**. Images and charts share one forward and the dashboard runs inside the C++ process. If you enable [display settings](../cpp/visualization/README.md#confirm-display-settings-from-the-application), use a regular **Run** on local desktop VS Code, then choose **Open in VS Code** or **Open in Browser** in **Sessions**. A verified HTTP home page gets a single-use invitation valid for 30 seconds. Each port has its own control session. You can also unlock manually on a trusted workstation. The application confirms changes at its next poll.

For a Python project without its own Web server, copy the [visualization SDK](../python/visualization/README.md) beside the entry script. For ROS 2 Python packages, [include the SDK and page data in setup.py](../python/visualization/README.md). **Check for Jetson** lists missing SDK files. **Add Web Application…** can suggest a literal device port from an unambiguous top-level import and a call such as `viz.start(port=5100)`, including inside a function or a with-block. For dynamic ports, enter the port manually. Keep the path at `/`. For writable display settings choose **Open in VS Code** or **Open in Browser** and verify the forwarded address starts with `http://127.0.0.1:`. Use a regular Run in local desktop VS Code. Only manually opening the verified HTTP home page can issue a single-use invitation. A new grant revokes the previous token. Choose **Release control** when done. Invitations can remain in browser history and expire unused after 30 seconds. The extension does not handle the write key.

In the [two-project example](../examples/visualization/README.md), the tabs show **Autoaim_2026** and **comm_node** with their device ports. Set `title` in `viz.start` to choose your own name. The first two charts open automatically. Choose **History** to show up to four. Hover over a measurement for its full value.

Each entry point has a fixed scope. **Device → Web Applications** and the **Projects** menu use the active project. The page rows and menus in **Sessions** use the project that owns that application. The controls in **Compare Projects** use the project and environment marked **Inspecting**. If a profile switch removes a member or changes its environment, its forward closes and the program keeps running. The review lists affected pages before you confirm.

For a device without a monitor, open **Device → Headless Environment**. You can also run **JetAnvil: Check Headless Environment** to inspect the SSH session and display status. The application must provide its own HTTP or HTTPS service. See [Web application configuration and hardware validation](vscode/web-apps.md).

### Browse remote files and forward ports

Connect over SSH from a trusted Project v2 workspace. Right-click the active row in **Projects** and choose **Inspect Project → Open Remote Files** for that environment. Choose **Device → Forwarded Ports** to manage ports on the current SSH connection. Both shortcuts open the relevant section in **Compare Projects**.

1. After deployment, choose **Inspect Project → Open Remote Files**. The files of **Current release** load on their own. You can also select a row in **Compare Projects** and open **Files**. **Refresh** reads the device again. Enter a folder or choose **Up** to return. Select **Download**, choose a new local filename and confirm the paths. The current release is read-only.
2. Select **Shared files → Upload file**. The first successful upload creates `shared/` alongside `current/` in the deployment directory. Use it for inputs or results that should survive a release change or rollback. Applications must explicitly read or write this location.
3. For a web service already listening on the device at `127.0.0.1:8080`, expand **Port forwarding**. Set **Local port** to `18080` and **Device port** to `8080`. Choose **Start forwarding** and confirm. Open `http://127.0.0.1:18080/` on the extension host. Choose **Stop** or disconnect SSH to close the forward.

Each transfer verifies SHA-256 and accepts up to 8 GiB per file. Existing files are never overwritten. Both ends use IPv4 loopback. Forwarding requires a new confirmation after reconnecting. With VS Code Remote SSH, the local port lives on the extension host. See the [extension guide](../apps/vscode/README.md#browse-remote-files-and-forward-a-port).

### Monitor device load and power

In a trusted Project v2 folder or workspace, select **Device → Connect via SSH**, then open **Monitoring / Hardware**. **Device monitoring** samples the host while this page is visible. No deployment, model or inference job is required. All projects on the host share the same readings. You can inspect a different project on this page or pin its logs while sampling continues.

![Monitoring charts showing live CPU, GPU, memory, temperature, clocks and GPU power on Ubuntu](vscode/images/device-monitoring.png)

This view uses measurements from the Ubuntu loopback SSH test. The **Power** source `NVIDIA GPU 0` identifies the first discrete GPU. On Orin Nano, `VDD_IN` measures module input power. Unreadable metrics show **Unavailable**.

- Sampling starts at one second. Choose 1, 2 or 5 seconds under **Interval**. CPU usage appears with the second sample. Hover over a chart for its sample count, minimum and maximum.
- **Pause** freezes readings. **Resume** starts a fresh series. Hiding **Compare Projects** stops sampling. Returning to it resumes a previously active monitor. Application terminals keep running in both cases. See the [device monitoring guide](vscode/monitoring.md).

### Compare projects and review a release

Leave `clock` and `counter` running. Choose **Compare Projects** on the **Projects** toolbar or run **JetAnvil: Compare Projects**. Both views in **JetAnvil Workspace** share the **Target** shown in the sidebar and status bar. Check the SSH host, workspace and profile. **Logical target** comes from the configuration.

1. Select `clock` to change only **Inspecting**. With more than five projects you can filter by name, alias or environment. Compare **State**, **Running**, **Deployed** and **Health**. A session can keep running an earlier release after deployment. Use **Refresh Project Status** at the top right of the editor to check the host again.
2. Choose **Pin logs** in **Logs**, then select `counter`. **Pinned to** still identifies `clock`. Under **Session**, **Show terminal** and **Stop** act on the selected `counter` session. Confirm **Follow output** only for a trusted application in run mode. New output can include terminal echo. Use **Releases**, **Environment**, **Files** and **Service** to inspect the selected row.
3. To publish `counter`, check for **Target** and choose **Set Active Target** if needed. Open **Release Review** from the active project menu or run **JetAnvil: Open Release Review**. In **Changes**, check the build location, deployment directory, Git state and file changes. **Dependencies** and **Releases** link to environment and history details for this target. Deployment, dependency installation and rollback each require separate approval.

   <img src="images/review.png" width="830" alt="The Release Review page with the next step, Compare and the project folder marked">

   In the picture, 1 is the next step beside one sentence about the current state. 2 compares the version on the device with your local file. 3 is the folder of the project on the device.

When **Disconnect SSH** or a workspace change would close interactive sessions, the SSH login terminal or port forwards, JetAnvil lists the affected items and defaults to **Cancel**. After reconnecting, JetAnvil compares the files of the active project by itself. Check systemd services in **Compare Projects**. See the [project comparison and release review guide](vscode/explorer.md).

## Deployed versions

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
2. In **Compare Projects**, select the project and environment. Under **Releases**, compare **Current** with **Running**. If no releases are listed, choose **View history**. Expand a version to see its full ID and lock digest. The list shows up to 50 retained releases for that destination.
3. Choose **Preview rollback** to review additions, removals, edits, executable-bit changes and the target packages. **Compare** opens a read-only VS Code diff with the current device release on the left and the restore target on the right. Each side supports up to 256 KiB of UTF-8 text. Binary models still appear in the change list. Confirm **Roll back deployment** for the intended host and directory. The device rechecks the target files, environment and active release ID before switching `current`.
4. The running application stays on its original version. Use **Set Active Target** if needed, then open **Compare Projects → Releases** and choose **Restart deployed**, or **Start deployed** (also **More Run Options → Run Deployed Release**), to run the current release with the **saved local** Python or binary entry, arguments and working directory. Check that these settings still fit the older files.

**Cleaning up old releases.** Choose **Mark stable** to protect a known good release. **Delete release…** permanently removes one old deployment after explicit confirmation. The default is **Cancel**. Current, stable, in-use, service-pinned and locally checkpointed releases are protected. Check other workspaces and processes you launched in a full SSH terminal yourself. A release that holds [files written by a program](vscode/processes.md#程序写出的文件) is refused, so that no data is lost. Move them away in **Remote Terminal** first. Deletion preserves local files, shared data and Python environments.

Projects without declared Python packages can restore source alone. Numbered releases with unlocked Python dependencies support stable marks and deletion. Rollback is unavailable for them. Legacy records without an environment binding remain view-only. Restoring a deployment leaves local source, `jetanvil.lock`, other projects, databases and system packages untouched. A frozen project requires a matching lock. See the [deployment history guide](vscode/releases.md).

### Uninstall a remote project

1. Back up shared files and logs. Move away files that programs wrote into their releases, because they block the uninstall. Stop applications, debuggers and project shells in all environments. Disable and remove associated background services. Check for jobs started from a full SSH login or another workstation.
2. Activate the project under **Projects** and connect to the intended SSH account. Right-click the project and choose **Review Remote Project Uninstall…**, then **Uninstall remote project…**. Review the host, project UUID, deployment directories, all releases, shortcuts, shared files, project Python environments and service logs. The device blocks removal when it detects active use or cannot verify ownership.
3. Check every item, including separate warnings for stable releases and affected workspace rollback references. Choose **Permanently uninstall** to proceed. **Cancel** is the default. An incomplete selection changes nothing. **Removal is irreversible** and includes the current release and deployment counters. Local sources, settings and locks, other projects, system packages and shared caches stay in place.

JetAnvil scans managed environments by project UUID. It locates custom paths using current settings, paths remembered for this workspace and SSH target, or verified project shortcuts. Restore the original directory setting before previewing if an old custom path has lost all three references.

## Your own project

### Import or preview your own projects

Run **JetAnvil: Import Existing Projects**. If the window has one folder, it is ticked already. You can also choose one or more other project roots. For a Python project, JetAnvil asks which file starts it. It lists the files with `if __name__ == "__main__"`, and you can change the choice in `jetanvil.yaml` later. Then review each proposal and select **Create File** to write a new configuration. **Show Findings** opens the evidence and warnings. Upgrades from v1 are preview-only.

To explore multiple environments, use **JetAnvil: Open JetAnvil Workspace** to select the [dashboard and metrics workspace](../examples/workspace/jetanvil.workspace.yaml) or open the [multi-root example](../examples/workspace/metrics-lab.code-workspace). Switch members in **Projects** or run **JetAnvil: Switch Workspace Project**. Open **Release Review** to inspect **File preview** and **Interface bindings**. Choose **Switch Profile…** on the workspace row or run **JetAnvil: Switch Profile…**. Review the changes and switch to `release`. The frozen `dashboard` environment flags its missing lock. Unresolved dependencies prevent this sample from generating a complete lock.

### Check whether a project can run on Jetson

A project that works on your computer often lacks three things on a Jetson: packages that its list forgot, packages without an ARM64 version, and libraries that only run on x86. **JetAnvil: Check for Jetson** finds them before you deploy. It only reads the project, the Python environment you choose, the device and the package information on PyPI. It installs and uploads nothing. PyPI receives package names and versions, nothing else.

1. Choose **Connect via SSH**. If the project uses third-party packages or compiled files and was never deployed to this device, the next step in the status bar is **Check for Jetson**. It is suggested again after you uninstall the project from the device. At any other time, open it from the context menu in **Projects** or from the Command Palette.
2. The first time, JetAnvil asks which Python runs this project. Choose a conda environment, a virtual environment or the system Python. The list says what each one lacks. If none fits, choose **Use the List Only**, and packages without a version get the newest one. The choice stays on this computer. Click the environment name on the page to change it.
3. **Needs you** lists what is left for you, with the reason and the line. Click a place to open the source. The button at the top is always the first thing to do. Skip what you do not need, and take it back with **Undo**.

| Finding | What to do |
| --- | --- |
| Packages that the code uses and the list misses | Click **Create requirements.txt…**. The draft opens on the right, with the versions of your environment. Only **Save File** writes it, and the check runs again. An existing `requirements.txt` gets new lines at the end |
| Modules that the chosen environment does not have either | If another environment of your computer has the module, the page names it, so choose that one. Otherwise add the package to the list yourself. JetAnvil does not guess package names |
| Packages that are not on PyPI, such as `gxipy` from a camera maker | Follow the three steps on the page to download and install it, then click **Check Again**. It counts as installed once the device can really `import` it. This runs the import code of that module |
| x86 `.so` and `.a` files, SSE and AVX instructions | Ask the maker for the ARM64 version or change that code. JetAnvil never edits your source |
| TensorRT engines | They only fit the kind of GPU that made them, so make them again on the device |
| Another ROS 2 distribution on the device | Nothing. When you save the result, `target.rosDistribution` gets the one of the device, and the program starts with the ROS 2 environment. The environment of the project also gets PyYAML and NumPy, which ROS 2 needs. If the device has no ROS 2, save first and then install it in **Device → ROS 2** |
| Modules that the ROS 2 of the device lacks, such as `sensor_msgs` in a minimal installation | Install the package on the device. The page shows how its apt name is formed |
| Message packages that are not part of ROS 2, such as your own `interface` | They have to be built on the device. The page names the folder with the source. See [ROS 2 workspaces](vscode/ros2.md) (Chinese) for the steps |

4. **JetAnvil can install these** compares the versions. They are the same as on your computer unless the page gives a reason. For example, PyTorch 2.7.1 for ARM64 has no GPU support, so a version for the CUDA of the device takes its place. A project without a list uses the packages of the device. The check then tries on the device to import what the code needs. If all of it is there, you have nothing to do, and the page shows the versions. For the versions of your computer, click **Create requirements.txt…** there.
5. When nothing is left, click **Save to Project…**, look at the difference and click **Save to Project**. `jetanvil.yaml` then holds the versions for the device and the steps for the SDK. `requirements.txt` keeps the versions of your computer.
6. The button at the top becomes **Set Up and Run…**. Continue with [Set up and run with one confirmation](#set-up-and-run-with-one-confirmation). To go step by step instead, click **Open Python Environment** and **Install dependencies**. The source is PyPI by default. More about this is in [Isolate Python dependencies](#isolate-python-dependencies).

The list decides what is installed. Imports only help to find what it misses. For Python, the first of these counts: `requirements.txt` with the files behind `-r` and `-c`, `[project]` in `pyproject.toml`, then `setup.py` and `setup.cfg`. For C++, JetAnvil reads `CMakeLists.txt` and `*.cmake` and finds the system packages from the files installed on your computer. Modules from a `.zip`, `.whl` or `.egg` inside the project belong to the project and are not listed as dependencies.

An SDK that you install by hand is recorded in `jetanvil.yaml`, so that everyone who opens the project sees the same steps. You can add a `note`:

```yaml
dependencies:
  run:
    - kind: sdk
      name: gxipy
      import: gxipy
      page: https://en.daheng-imaging.com/list-58-1.html
      note: Linux SDK for ARM64, with the Python package
```

Known limits:

- PyTorch with GPU support needs JetPack 7. JetPack 6 needs builds that only NVIDIA publishes. The check then says that the package runs on the CPU.
- Python packages that are published only as source are not built on the device. Another version with a ready-made package is chosen.
- An SDK installed by hand belongs to the system Python, which the default isolated environment does not see. Set `isolation.python.mode` to `system-site` when the program needs it. Python nodes of ROS 2 see it by default.
- Add missing system packages of a C++ project to `dependencies.build` yourself, then install them in **Device → System Packages**.
- For ROS 2, the distribution and its Python modules are compared, but not the packages that C++ code uses.
- `environment.yml`, `poetry.lock`, `uv.lock` and `conanfile` are not read yet.

### Set up and run with one confirmation

Once the result of the check is in `jetanvil.yaml`, the button at the top of the page is **Set Up and Run…**. JetAnvil first works out what to install and asks you once. Then it downloads, installs, uploads and starts. Nothing changes on the device before you confirm.

1. Click **Set Up and Run…**. Your computer reads the package information on PyPI and picks the exact version of every package for the device. It downloads no packages for this. If the project uses the packages in `~/.jetanvil/wheels` on the device, only those files are checked, without the network.
2. Review the confirmation. The top says how many packages it installs, how much it downloads and whether it stops a running program. Below are the start command, the deployment folder, the files to upload, the free space and the version of every package. It warns you when the space may not be enough. SDKs that you install by hand and that are still missing are named first.
3. To start with other arguments, choose **Arguments**. Edit them or pick a preset. You return to the same confirmation, and the change counts for this start only.
4. Choose **Set Up and Run**. If SDKs are named, the button is **Run Anyway**. Choose it only if this start does not need them. The device downloads the packages one by one, checks their SHA-256 and installs them in the virtual environment of this project. It then tries to import the ones that your code uses directly. After that JetAnvil uploads and deploys the files, records the versions in `jetanvil.lock` and starts the program. An old program keeps running until the new files are verified.
5. The top of the page shows the progress, and **Cancel** stops it. Verified packages stay on the device, so the next try does not download them again. They are removed after a successful installation.

Once the program runs, the top of the page shows the usual next step, such as **Restart**. The button returns after you change the dependency list and check again. An environment that is already installed is only checked, not installed again.

If the connection breaks during the download, the installation or the upload, JetAnvil says that the setup was interrupted. The deployment on the device and the lock file stay as they were. Reconnect, click **Check Again** and then **Set Up and Run…** to go on. Packages that were already downloaded are marked Reused.

If VS Code closed unexpectedly as well, or the deployment was already being submitted, a record stays on your computer and the page shows **A previous setup needs review**. Click **Review Pending Setup** and choose one of the options. None of them starts a program:

| Option | When it appears | What it does |
| --- | --- | --- |
| **Clear Pending Setup** | The deployment was not being submitted yet | Clears the record on your computer. The lock file did not change, and you can start again |
| **Verify and Finish** | The deployment was being submitted, and its outcome is unknown. You have to be connected to the same device, with the same deployment folder | If the release on the device and its Python environment are the ones of that setup, `jetanvil.lock` is completed. Otherwise it gives the reason and changes nothing |
| **Discard Record…** | The deployment was being submitted. Use it when the release does not match or you no longer use that device | Asks once more, then removes only the record on your computer. Compare the release and the lock file in **Deployment history** afterwards |

Finish what the check still lists first. An SDK that you install by hand is the exception. The button then sits beside the main one, so a project that can use a video instead of the camera can already run. Every time you reconnect, click **Check Again** to get the button back.

These projects are installed and deployed in separate steps, and JetAnvil gives the reason:

- Projects that are built on the device or run as a background service.
- Projects that build their own ROS 2 packages with colcon, or use another project through `runtime.ros2.provider`.
- Projects where `isolation.python.mode` is not `isolated`, or without Python packages to install.
- Projects with missing APT packages or ROS 2 modules. Install those, and the button works.

### Configure an application entry point

For a v2 project that publishes `main.py` at the release root, add the following fields to the single-environment configuration, to `defaults` or to a specific environment. See the complete [counter/jetanvil.yaml](../examples/processes/counter/jetanvil.yaml).

```yaml
runtime:
  type: python
  entry: main.py
  args: ["--source", "day.mp4"]
  presets:
    night: ["--source", "night.mp4", "--conf", "0.35"]
```

- `args` holds the default arguments. `presets` names other lists to choose in **Run with Arguments…**. Both are optional. Each list element is one argument, so spaces need no extra quotes. In configurations with several environments, the presets in `defaults` and in the environment are merged by name.
- **Run Project** uses the entry path relative to the published files. For prebuilt programs, use `type: binary` and a file with execute permission. Python entries can use managed virtual environments. Install native libraries and external ROS 2 dependencies beforehand. For ROS 2 nodes, use `type: ros2` with a `package/executable` entry. A Python node starts with an environment of its project that also shows the ROS 2 and the apt packages of the system. Without a network, **Start Without Them** uses only what the device has. With `isolation.python.mode: isolated` a node always starts that way, because a closed environment has no ROS 2. C++ nodes do not use the environment. JetAnvil looks at the built program to tell them apart, and for a deployed release at the program of that release.
- **Projects → Open Project Shell** starts Bash in the verified release directory even without `runtime.entry`. Each project and environment can have one shell alongside one running or debugging application.
- **Restart…** keeps the run or debug mode and the arguments in use. If files changed, it deploys them first and the review lists them. Deploying files on their own leaves existing processes running.
- **Sessions** and **JetAnvil: Manage Remote Sessions** list PIDs and release IDs across projects. Choose **Show**, **Stop** or **Close Shell** on a session row. Switching members preserves sessions. Closing a terminal ends that session. **Disconnect SSH** ends the interactive sessions. Systemd manages background services independently.

### Publish two projects to the same SSH host

The workspace below requires an Orin Nano 8GB with JetPack 6.2.1, L4T 36.4.4 and a verified SSH host key. For an ordinary Ubuntu workstation, use the [generic two-project example](../examples/processes/jetanvil.workspace.yaml). **Confirming a deployment writes files to the selected host.** If the environment declares a local build, run **Projects → Build** first. Projects with deployment-phase APT requirements check those packages first. Publishing does not launch the application.

1. In the [dashboard and metrics workspace](../examples/workspace/jetanvil.workspace.yaml), select the `development` profile and `dashboard`, then choose **Device → Connect via SSH**. Check the account, host and release path.
2. The default `managed` mode uses `~/.jetanvil/projects/<project UUID>/<environment>` with an optional relative subdirectory from `deployment.directory`. Use **Release Settings → Set Project Deployment Directory** or **JetAnvil: Set Project Deployment Directory** to override the destination for this project and environment during the current session. Clear the input to restore the YAML setting.
3. Choose **Projects → Preview Changes** or run **JetAnvil: Preview Changes**. Read the changes in **Output → JetAnvil**. If the release needs updating, choose **Deploy Files** or run **JetAnvil: Deploy Files**. The Quick Pick lists paths to upload (**Upload**), paths to leave out of this release (**Omit**) and a count of reused files. Omitted files remain in the old release. Check the destination and file list. Only selecting **Deploy Files** confirms the operation. After verification, find the files under `current` in the destination directory.
4. Stay connected, switch to `metrics` and use a separate directory. Preview and confirm independently. Preview `dashboard` again to see **Up to date** if nothing changed. Updating one project leaves the other project’s release in place.

To save a custom location in a v2 project, add the following fields at the root of a single-environment project or under a specific environment. The `direct` mode requires a dedicated directory, either relative to the SSH account’s home or absolute. Use a different directory for each project and environment.

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

This example publishes files under `~/apps/dashboard-dev/current`. See the [multi-file deployment guide](vscode/projects.md). For the v1 workflow, run **JetAnvil: Open YOLOv8 Example** to review the task plan. A [separate demo window](#try-a-live-stream-on-the-workstation) simulates the whole deployment with a live preview.

## Builds and dependencies

### Build and deploy projects

1. In a trusted window, run **JetAnvil: Open JetAnvil Workspace** and select the [two-project build example](../examples/builds/jetanvil.workspace.yaml). In `development`, select [reporter](../examples/builds/reporter/jetanvil.yaml). Review **Release Review → Changes → Project build**, the selected files and the build scripts. Choose **Projects → Build** and confirm. You can do this before connecting to SSH. **Build scripts run with your account permissions on the extension host.**
2. Follow the build in **Output → JetAnvil** and expand a file under **Build artifacts** in **Release Review** to check its SHA-256. Python produces `wheels/*.whl`. Select [native](../examples/builds/native/jetanvil.yaml) and build with CMake to produce `artifacts/bin/status`. Switch to the `archive` profile and build `native` again to create `artifacts/sources.zip` with a custom script.
3. Choose **Device → Connect via SSH**. For each member and environment you want to publish, choose **Projects → Preview Changes → Deploy Files**. Confirm the source and artifact list for the same release. Rebuild after changing selected inputs. Projects without a `build` section retain the direct preview and deployment workflow.

The default `build.location: local` uses the Linux extension host. That is the workstation in a local window or the remote VS Code host in a Remote SSH window. Choose `target` to build on the ARM64 device connected to JetAnvil. JetAnvil blocks detected amd64/arm64 ELF mismatches with the SSH host. Precompiled binary entries also get an architecture check. See the [extension guide](../apps/vscode/README.md#build-a-project).

**Device library checks for binary entries (development preview)**

- **Before building** the [C++ dashboard](../cpp/visualization/README.md), make sure the build host has `libjsoncpp-dev`. CMake tests compilation and linking. The device needs the shared library version required by that particular executable.
- **Deploy Files** checks the verified ELF entry’s direct requirements against the device cache, system directories, program search paths and ROS 2 environment. File deployment never runs the entry. Look for warnings in **Release Review** and **Output → JetAnvil**. The files stay deployed and an existing process keeps its previous release.
- After you approve **Run**, **Restart**, native debugging, service installation, start, restart or workspace rollback, JetAnvil uses the device’s system loader to check indirect dependencies and symbol versions before stopping an existing session. Only approve trusted projects. Provide any confirmed missing libraries before retrying. JetAnvil suggests a JsonCpp package only when the device has a matching APT candidate. The check installs nothing. Verify the package name, add it to `dependencies.run` with `kind: apt`, then review and confirm installation under **Device → System Packages**. For a missing symbol version, try rebuilding on the device with `build.location: target`.
- Checks cover dynamically linked Linux x86-64 and ARM64 entries using the standard glibc loader. Scripts, static binaries, custom loaders and inconclusive checks do not block launch. Test dynamically opened plugins, wheels and full ABI compatibility separately.

### Build two projects on Jetson

The Orin Nano Super replay test used `target.architecture: arm64` and `target.rosDistribution: jazzy` in both environments. The workstation did not need Jazzy. The bundled Humble example still builds locally by default.

1. **Prepare the device.** Select a ROS 2 member, connect over SSH and use **Device → ROS 2 → Check ROS 2** offline. If Jazzy is missing on Ubuntu 24.04 ARM64, connect as root and choose **Preview installation**. Review the package names, versions, size and digest fetched online. **Install ROS 2…** requires native mode, `isolation.system.allowChanges: true` and an unfrozen lock. JetAnvil checks signed indexes and archive hashes, tests the staged installation and publishes to `/opt/ros/jazzy`. Existing installations and system dpkg records are preserved. Removing a project leaves the shared underlay in place. See [requirements and scope](vscode/ros2.md#检查和安装设备上的-ros-2).
2. **Deploy the provider first.** In the `comm_node` environment, use `build: { system: colcon, location: target, source: src/interface, directory: ros }`. Select the interface package in the file groups and prepare the compiler on the device. Review the sources and commands. Choose **Build → Preview Changes → Deploy Files** and verify the release in **Compare Projects**.
3. **Deploy the client.** For Autoaim_2026, use `build: { system: python, location: target, directory: wheels }` and `runtime.ros2: { provider: comm_node, domainId: 42 }`. Set domain ID 42 on the provider too. Declare runtime dependencies such as PyYAML and NumPy in both environments. Publishing a wheel does not install it. Replay starts from the deployed Python source.
4. **Run the receiver before the replay client.** Builds run as the SSH user in a temporary directory. Artifacts return to the extension host for SHA-256 verification. Deployment needs separate confirmation. Rebuild before publishing after a reconnect. The test exchanged frame numbers and digests over a Unix socket and checked ROS 2 messages with a local serialization round trip.

### Build and share ROS 2 interfaces

The [ROS 2 example](../examples/ros2/jetanvil.workspace.yaml) has a multi-package workspace called `sensors` and a Python client called `dashboard`. They share a generated message and deploy independently. To inspect the package order without installing ROS, run `npm run --silent inspect -- --workspace examples/ros2/jetanvil.workspace.yaml` from the repository root.

1. In a trusted window, use **JetAnvil: Open JetAnvil Workspace** to open the example. Select the `lab` profile and [sensors](../examples/ros2/workspace/jetanvil.yaml). Choose **Release Review** and expand **ROS 2 workspace → Package build order**. Check that `telemetry_interfaces` precedes `telemetry_reader` and review the external dependencies for each package.
2. Prepare ROS 2 Humble and the required packages on both hosts. Review the scripts and choose **Projects → Build**. Colcon creates one merged install on the Linux extension host. Check **Build artifacts** in **Release Review**. Choose **Device → Connect via SSH**, then **Projects → Preview Changes → Deploy Files** to publish the source and `ros/`. Choose **Run Project** to run `telemetry_reader/check_reading`. It decodes one message and exits.
3. Select [dashboard](../examples/ros2/client/jetanvil.yaml), build its wheel and deploy to the same host. Refresh **Compare Projects**. Check the `sensors` release under **ROS 2 client** in **Release Review** and choose **Run Project** to print the interface path and reading. Use **Projects → Open Project Shell** and run `ros2 pkg prefix telemetry_interfaces`. Look for that same release ID in the path. This example needs no long-running nodes.

The client explicitly selects `runtime.ros2.provider: sensors`. Both members set `runtime.ros2.domainId` to `42`. Running sessions keep their paths when the provider changes. You can build directly on the Orin Nano. Ubuntu amd64 builds require a matching target. See the [ROS 2 workspace and runtime guide](vscode/ros2.md).

### Check JetPack compatibility

Run **JetAnvil: Open JetAnvil Workspace** in a trusted VS Code window and select the [two-project JetPack example](../examples/jetpack/jetanvil.workspace.yaml). Open **Device → JetPack Compatibility** in the sidebar. It works without a connection.

1. Stay offline and select `development`. **Release matrix** shows that the two projects share JetPack 6.2.1 GA and L4T 36.4.4. Select **Try Orin sample** to compare the stock release with simulated CUDA 12.6 and TensorRT 10.3 packages. **Check workspace host** shows why an amd64 machine cannot match this target.
2. Use **JetAnvil: Switch Profile…** to select `portable` and compare six candidates. `legacy` selects 6.0 GA and `modern` selects the 7.2 series. In `conflict` the two CUDA ranges do not overlap, so **Incompatible** appears even offline.
3. Connect to your device and choose **Check SSH device**. JetAnvil checks the SSH host again before publishing or launching projects that target Jetson. Resolve incompatible requirements or missing evidence for the indicated member first. The sample cannot authorize deployment.

The [catalog](registry/compatibility.md) covers 17 JetPack version numbers, distinguishes 6.0 DP from GA and retains both L4T versions for 5.1.5. Component defaults come from NVIDIA release documentation. The 6.2.1 resolver keeps its DEB snapshot. The [7.2.2 profile](../data/profiles/orin-nano-7.2.2.json) only reuses installed files with matching versions and SHA-256 digests. See [configuration, CLI checks and acceptance tests](vscode/jetpack.md).

### Manage shared APT packages

Open the [two-project APT example](../examples/apt/jetanvil.workspace.yaml) with **JetAnvil: Open JetAnvil Workspace**. All example profiles are read-only.

1. Select `workstation` and open **Device → System Packages** in the sidebar. The `reader` project requires `python3 >=3.10`. The `reporter` project requires `python3 >=3.8,<<4`. Both requests appear under one package.
2. Switch to `conflict`. The second project now requires `python3 <<3.10`. The two requirements have no overlap, so the panel shows **Blocked** even offline.
3. Select `workstation` for Ubuntu amd64 or `orin` for Orin Nano 8GB. Connect via SSH and choose **Check packages** to compare installed versions, candidates and the proposed APT transaction.

For your own projects, add explicit `kind: apt` entries to `dependencies.deploy`, `run` or `verify`. With `build.location: target`, APT entries in `dependencies.build` also enter the device conflict checks and the pre-build installation plan. Every project requesting a missing package must opt in with `isolation.system.allowChanges: true` before you can choose **Install missing**. Deploying or launching a project can also prompt for missing dependencies in the corresponding phase. **Every system installation requires separate confirmation. Package scripts can run as root.** JetAnvil accepts only plans that add packages and preserve installed versions. Rolling back a release leaves system packages in place. See [version constraints, device permissions and isolated testing](vscode/apt.md).

### Isolate Python dependencies

Open the [dashboard and metrics workspace](../examples/workspace/jetanvil.workspace.yaml) in a trusted window and select `development`. The SSH host needs `/usr/bin/python3` with `venv` and system pip.

1. Connect over SSH, open **Projects → Compare Projects** and select `dashboard`. Open **Environment → Dependency checks**. This project needs `packaging>=23,<24` while `metrics` needs `packaging>=24`. **Isolated** means separate installations can coexist. Incompatible requirements within one environment produce **Conflict** and block installation.
2. Place trusted compatible wheels, including transitive dependencies, in `~/.jetanvil/wheels/` on the SSH host. Alternatively, select **PyPI** to allow network downloads. Choose **Install dependencies**, review the host, member, source and requirements, then confirm. Repeat for the other member. VS Code remembers the choice in this workspace per SSH endpoint, config path, jump host, project ID and environment. A new combination defaults to offline wheels. Reconnecting rechecks the environment. A lock file alone never enables PyPI.
3. When both show **Ready**, compare their interpreters and installed versions in **Environment details**. Once the files are deployed, select and verify each member in **Projects**. Use **Projects → Open Project Shell** and run `python -c "print(__import__('packaging').__version__)"` to compare versions.

For projects with a Python entry point, a start or restart checks the dependencies first. If some are missing, JetAnvil asks to install them and then asks for the start. Python dependencies use project environments. APT packages have separate checks and approval. See [environment setup and troubleshooting](vscode/environments.md).

### Lock, update and roll back Python environments

Select a member in **Compare Projects** and open **Environment**. You can start with **Preview lock** before installing anything. Existing unlocked environments remain supported.

1. **Preview lock → Apply lock** resolves dependencies on the SSH host. Check the Python version, platform and wheel hashes under **Proposed lock**. On approval, the extension prepares and verifies a separate environment before saving `jetanvil.lock` in the project. Commit this file with the project.
2. **Check for updates → Apply update** resolves the current constraints again. Review additions, removals, version changes and wheels whose hash changed at the same version. A failed installation preserves the current lock.
3. **Previous locks → Preview rollback → Roll back** verifies and reuses the earlier directory. An intact environment works even after removing the original wheels. The VS Code workspace keeps up to five previous choices per project environment and offers those matching the current declarations.

After changing a lock, select that member under **Projects**. Choose **Projects → Preview Changes** and, if prompted, **Deploy Files** before starting a new application or shell. Existing processes keep their interpreters. See the [extension guide](../apps/vscode/README.md#lock-update-and-roll-back-python-environments).

## Background services

### Run a background service

Try the [heartbeat example](../examples/services/jetanvil.yaml) to run a process independently of VS Code. It uses the Python standard library and logs its UTC time and PID every 30 seconds.

1. Open this checkout in a trusted window, run **JetAnvil: Select Project Configuration** and choose `examples/services/jetanvil.yaml`. Connect to an SSH host with a working `systemctl --user`. Choose **Projects → Preview Changes → Deploy Files** and confirm the upload of `heartbeat.py`.
2. Open **Compare Projects → Service**. Choose **On failure → Install service**, check the host, project and release, then confirm. Choose **Start service** separately, note the PID and open **View service logs** for up to 100 recent lines. The service and interactive application share one slot per project and environment.
3. **Enable autostart** starts this unit with the user manager. With **Start at login**, the last logout may stop it. To start without a login, review **Enable lingering** separately and check for **Start at boot · Enabled**. Lingering affects every user service under this account and may require administrator approval.
4. Reconnect to the same SSH account, select the same project and environment, and check its PID, restart counter and logs. **Restart service** keeps the pinned release even after deployment or rollback. Use **Stop service → Update service → Start service** to adopt the current deployment.

To clean up, choose **Stop service**, **Disable autostart** if enabled, then **Remove service**. Removal preserves logs, releases and the account's lingering setting. See the [background service guide](vscode/services.md).

### Orchestrate services and check health

Start `clock` on a local port, then launch `reader` when the clock is ready. The [two sample projects](../examples/orchestration) use only the Python standard library.

1. In a trusted window with this checkout open, run **JetAnvil: Open JetAnvil Workspace** and select [examples/orchestration/jetanvil.workspace.yaml](../examples/orchestration/jetanvil.workspace.yaml). Connect to an SSH account with a systemd user session. Reserve `127.0.0.1:18765` on the target for this example.
2. Open `clock` first, then `reader`. For each project, choose **Projects → Preview Changes → Deploy Files**, then **Compare Projects → Service → On failure → Install service**. Leave both stopped until both are installed.
3. Review the order under **Workspace orchestration** and confirm **Start group**. When both services are **Healthy**, select `reader` and open **View service logs** to see clock samples. **Stop group** stops `reader` before `clock`. Remove the services in the same order.
4. Declare health checks and `dependsOn` under `profiles.<profile>.services` in your workspace. Unlisted projects stay independent. The device checks the process, loopback TCP port, local HTTP endpoint or main-process heartbeat as configured. Consecutive failures trigger the installed recovery policy. A TCP check only confirms that the port accepts connections. It cannot identify the listener or validate the application protocol.

Checks run with the installed services. See [background services](#run-a-background-service) for the conditions for continued operation after SSH disconnects. After editing a check or dependency, stop the service and confirm **Update service** to apply the new policy. See [orchestration and troubleshooting](vscode/orchestration.md).

### Diagnose application faults

In the [two-project example](../examples/diagnostics/jetanvil.workspace.yaml), `clock` serves local HTTP requests and `reader` consumes time samples. Both programs use the Python standard library and run on Ubuntu.

1. Open the sample workspace and connect over SSH. Follow the [service installation steps](#orchestrate-services-and-check-health) for `clock` and then `reader`. Choose **On failure** for both. In **Projects → Workspace Orchestration**, confirm **Start group** and wait for both services to become **Healthy**.
2. `clock` uses `health: { type: http, port: 18766 }`. The device requests `127.0.0.1:18766/health` and expects HTTP 200 with the top-level JSON string `"status": "ok"`. Create a new empty directory named `.jetanvil-demo-busy-health` in the SSH account's home. The server still returns 200 but changes the status to `"busy"`.
3. Select `clock` in **Service alerts** to read the cause and suggested action. **Acknowledge alert** marks the current incident as seen for this connection. Remove the empty directory you just created and open **Health timeline** to see recovery. You have about 14 seconds after the first failed check before the example restarts.
4. `reader` uses `health: { type: heartbeat, maxAgeSeconds: 5 }`. Its [main process](../examples/diagnostics/reader/reader.py) writes the bytes `ok` to `JETANVIL_HEARTBEAT_FD` only after parsing a sample successfully. This detects a stalled work loop even when the process stays alive. Choose **Stop group** when finished.

While connected, VS Code polls known supervised services about every five seconds. It can notify you of faults and recoveries even away from **Compare Projects**. Disable `jetanvil.health.notifications` in User Settings to limit automatic polling to the visible **Compare Projects** view and keep alerts in the panel. Live notifications require SSH. Device checks and recovery continue while the services run. Reconnect to see up to 16 transitions for the installed version. Diagnostic events omit HTTP bodies. Stop older services and choose **Update service** to adopt the new launcher. See the [extension guide](../apps/vscode/README.md#diagnose-application-health) for the probe contract.

### Roll back a workspace

Continue with `clock` and `reader` above. If both new releases start but use incompatible protocols, you can return to a pair you have tested together.

1. Choose **Projects → Workspace Orchestration → Check health**. Confirm that both services are **Healthy** and each runs its deployed release. Test an application request, then choose **Save checkpoint** and confirm the list.
2. Keep the old releases and their Python environments on the device. Stop the group, deploy each new release, choose **Update service** for each and select **Start group**. Keep the original checkpoint until you have tested the new pair.
3. To restore the pair, select **Preview rollback**. Compare **Deployed**, **Service**, **Checkpoint** and **Python lock**. Allow for downtime before confirming **Roll back workspace**. The device stops consumers first, switches releases and starts all members in dependency order, including previously stopped services. Each must pass its health check.

Each VS Code workspace keeps one checkpoint per SSH destination, profile and service group. If the switch fails, the Runner attempts to restore the previous releases and running set. After a disconnect, reconnect and check the outcome before retrying. Local sources, `jetanvil.lock`, databases, shared files and APT packages are outside the rollback. See [recovery details](vscode/workspace-rollback.md) and [single-hop SSH settings](vscode/ssh.md#通过跳板机连接).

## AI inference examples

These examples use the Project v1 inference workflow. The last three sections cover connecting, syncing, building and deploying by hand.

### Run YOLOv8n on Orin Nano Super

We tested 0.2.35 from VS Code on Ubuntu with an 8 GB Orin Nano Super running Ubuntu 24.04.5 and L4T 39.2.2. The BSP identifies JetPack 7.2.2 by inference. The extension verified the installed CUDA runtime, TensorRT runtime, ONNX parser, Python bindings and `trtexec`. No package installation was needed.

1. Open the [hardware example](../examples/orin-super/jetanvil.yaml). Use the [preparation script](../examples/yolov8-tensorrt/native/prepare_yolov8n.py) with the exact [YOLOv8n export](https://huggingface.co/mobilint/YOLOv8n/blob/d39c9254ebe3d8fc057e6f07e09f2b34ac5ce37d/yolov8n.onnx) to produce `models/yolov8.onnx`. Compile the [C++ example](../examples/yolov8-tensorrt/native/main.cpp) against the target CUDA and TensorRT libraries and place the ARM64 executable in `bin/yolov8-onnx`. Weights and engines are excluded from Git and the VSIX. TensorRT 11 uses explicit FP16 with FP32 input and output. The [JetPack 6.2.1 example](../examples/yolov8-tensorrt/jetanvil.yaml) retains the TensorRT 10 `--fp16` flag.
2. Connect over SSH, select **SSH host → Inspect** and review **Jetson diagnostics**. In `orin-nano-dev`, prepare the workspace, preview and sync the artifacts, then choose **Build FP16 engine**. Confirm the host and digests.
3. Select **Check compatibility → Deploy application → Use sample → Run inference → Verify result**. Both the check and the inference run execute the uploaded program on the device. **Use sample** selects the coffee photo. Switch to `orin-nano-release`, prepare its workspace, select **Reuse engine**, then repeat the check, deployment and inference steps.

Both runs verified the same engine digest and returned identical boxes for cup (92.3%) and dining table (73.6%). This single-image check does not establish model accuracy or sustained throughput. See the [hardware acceptance record](vscode/orin-super-acceptance.md).

For Project v2, **Device → SSH User Session** reports the account's systemd status. An idle, dedicated root-only Jetson without a normal user manager may offer **Start temporary session**. **Services stop after 25 minutes**, even if SSH disconnects. Use a normal user manager for long-running deployments.

### Try a live stream on the workstation

Keep the VSIX and its `.vsix.sha256` file together in `dist/`. The demo needs system Python 3.10+, `python3-paramiko`, an OpenSSH client and `ffmpeg`. Run `npm run vscode:live` or choose **Tasks: Run Task → JetAnvil: Local live stream**. A separate VS Code window prepares the example over a temporary loopback SSH connection. No board or camera is required.

1. Select **Start stream**. FFmpeg generates moving color bars and blocks so you can check that frames keep updating. Detections and inference latency are simulated. FPS, skipped frames, reconnects and available host readings come from the running demo.
2. After the first frame, select **Stop & save → Verify result** to verify the run receipt. **Cancel & discard** stops without a completed result. Closing the demo window removes its temporary workspace.
3. Try `npm run vscode:live -- --release` for engine reuse or `npm run vscode:live -- --check` to exercise both environments automatically. See the [live stream guide](vscode/live.md) for physical devices.

### Monitor the sample coffee video

Run `npm run vscode:video` or choose **Tasks: Run Task → JetAnvil: Local video demo**. When the coffee clip appears, select **Run video → Verify result**. The screenshot shows simulated detections for the cup and spoon alongside measurements from the Ubuntu host. Both demos accept `--release` and `--check`. See the [local video demo](vscode/video.md#本机演示).

![Coffee video with simulated cup and spoon detections, end-to-end FPS and Ubuntu host readings](vscode/images/video-monitor.png)

### Remote devices and workspaces

1. In a trusted workspace, choose **JetAnvil: Open YOLOv8 Example**. Select **Target → Connect via SSH** and enter an OpenSSH alias with a verified host key. Authentication uses a public key or SSH agent.
2. In **Device**, choose **SSH host → Inspect** for actual measurements or **Orin Nano 8GB sample → Inspect** to replay the sample over SSH. The sample is labeled **Simulated over SSH**. Each environment resolves independently against the same observation.
3. Select an environment under **Environment match** and review **Inspect dependencies**. Check the host and environment before selecting **Prepare workspace**. This writes the effective configuration and manifest to the selected host, even with simulated device data.
4. Under **Artifact sync**, select **Preview changes**. Confirm the files, then choose **Sync artifacts**. Development syncs the ONNX model and application. A new preview recomputes digests so unchanged files can be reused.
5. For **orin-nano-dev**, open **Remote engine → Simulate build**. For a native build, open your own project on a matching Jetson target, check dependencies and select **Build FP16 engine**. Expand **Engine details** and repeat with unchanged inputs to see **Cache hit**.
6. Under **Remote deployment**, choose **Check compatibility → Deploy application**. Use **Camera or RTSP** for a source on the SSH host or **Sample stream** for a test pattern. Select **Start stream**, review the preview and charts, then select **Stop & save → Verify result**. **Minimum confidence** filters visible detections.
7. Stay connected, switch to **orin-nano-release**, prepare the release workspace and select **Reuse engine**. No local engine upload is required. Alternatively, sync an external engine and application, then select **Verify digest**. Repeat step 6. See the [engine guide](vscode/engine.md) and [deployment guide](vscode/deployment.md).

The built-in **Demo files** are placeholders. Use **Choose file** in your own project to select actual artifacts. Sync writes the selected files to the SSH host even in simulation. It does not install software or run inference. See [artifact synchronization](vscode/artifacts.md).

For file playback, select **Sample video** or **Choose video**, then **Run video**. The Linux extension host needs `ffmpeg` and `ffprobe`. The 17-frame coffee sample uses moving demo boxes and simulated latency. Missing host metrics appear as **Unavailable**. See [video inference and monitoring](vscode/video.md).

For an image, the extension host needs system Python and `python3-pil`. Select **Use sample** or **Choose image** for JPEG or PNG, then **Run inference → Verify result** to see timing statistics for five iterations. Native checks and inference execute the uploaded Linux ARM64 application with your SSH account permissions after confirmation. Only use trusted files. The [C++ sample](../examples/yolov8-tensorrt/native/main.cpp) handles videos, images and a synthetic black frame. See [image inference](vscode/images.md).

![Coffee photograph with simulated boxes and timing results](vscode/images/image-results.png)

See the [SSH guide](vscode/ssh.md) for host configuration, file locations, troubleshooting and Ubuntu loopback tests.

### Discover and match a local device

1. Choose **JetAnvil: Open YOLOv8 Example**, open **Device** and click **Discover devices**.
2. **Local host → Inspect** reads the VS Code workspace host. An x86_64 workstation is blocked for the two ARM64 environments. Restricted Mode exposes only the sample.
3. Select **Orin Nano 8GB sample → Inspect**. Expand **Capability evidence** for file digests. Change environments and choose **Inspect dependencies** to review additions and reuse.

The extension UI is in English. Inspection needs Linux and Python 3.10+ at `/usr/bin/python3`. It requires no network, Jetson SDK or administrator access. The Runner replays the sample through the same protocol. See [device discovery](vscode/discovery.md).

![JetAnvil Device Inspector](vscode/images/device-inspector.png)

### Rehearse locally

Select **Change input → Release packages installed** and choose **Run + Verify**. Review the plan, select **Run rehearsal** and open **Execution** for live progress and logs. Rehearsal uses simulated artifacts and needs neither Python nor a Jetson. Inspecting or importing an inventory does not trigger installation, compilation or inference. See [local execution](vscode/execution.md).
