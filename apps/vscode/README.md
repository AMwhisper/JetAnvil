# JetAnvil for VS Code

JetAnvil is an open-source remote development platform for NVIDIA Jetson. Inspect devices over SSH, compare package changes and preview task dependencies in VS Code. Projects can declare runtime capabilities without an AI model.

**0.2.60 · Check dependencies before the first build**

- For a new project that needs a device check, JetAnvil now suggests **Check for Jetson** before the first build. You can review the ROS 2 distribution before compiling. Manual builds remain available.
- When a ROS 2 Python project already supplies PyYAML or NumPy, the next check no longer asks you to add it again. This includes direct and transitive dependencies.

A Python node with `runtime.type: ros2` now starts with the packages that JetAnvil installed for its project, next to the ROS 2 of the device. Projects and releases from before start as they did. To use the packages there, open **Compare Projects → Environment**, choose **Check for updates** and **Apply update**, then deploy again. Extension 0.2.58 and earlier cannot read the new lock.

Open a workspace or project through a symbolic link. Run and Debug use the saved contents of the same file you see in the editor. If two editors have different unsaved changes to one file, reconcile the edits first. If a link changes, copy any unsaved edits elsewhere and close the affected tabs. Run **Developer: Reload Window** from the Command Palette and verify the project before you start it.

Open a Project v2 folder or workspace in VS Code and select the JetAnvil icon. Right-click a row or press **Shift+F10** for its menu. New here? Run **Welcome: Open Walkthrough…** and choose **Get started with JetAnvil**. The v1 example keeps its task plan and original view names.

- **Projects** sets the active project and environment. Expand a project to see multiple environments. Select an environment marked **Via Profile** to choose a profile and review member changes. Choosing another target keeps your editor, cursor and selection in place. Opening a file leaves the target unchanged. **Open Local Entry** maps a published Python path back to the selected source.
- **Sessions** lists applications, debuggers and project shells on this SSH connection. Use **Show**, **Stop** or **Close Shell** on a specific row without changing targets. The Web pages of an application are listed below it and open with one click. Sessions excluded by a new profile are marked **Session only**. You can still show or end them.
- **Device** manages SSH and port forwarding. **Remote Terminal** under the host name opens the full SSH login and shows whether it is open. After a disconnect, click the host row to reconnect. **Web Applications** opens a page of the active project when it declares one. Choose [Compare Projects](#compare-projects-and-review-a-release) on the **Projects** toolbar to inspect sessions, deployment history and services. Choosing **View Details** on a project or selecting a row in **Compare Projects** changes only what you inspect. Choose **Set Active Target** to make it the target.

Choose **Connect via SSH** in **Device**. JetAnvil compares the files of the active project after you connect, save, switch projects or finish a build. This only reads. Selections above 200 MB are read only when you run or preview the project. Turn it off with `jetanvil.checkFilesAutomatically`.

Choose **Deploy and Run** or **Deploy and Restart** after a change. One review shows the files to upload and the arguments. JetAnvil verifies the new files before it stops the old program, and a click on the progress in the status bar cancels. The first deployment to a device, package installations, builds on the device and deletions always ask on their own. Choose **Deploy Files** or **Deploy without Restarting** to leave the program alone. See **Output → JetAnvil** for build logs and transfer summaries, and **Release Review** in the project menu for the full list.

**Open Project Shell** and **Debug in VS Code** are in the same menu. Application terminals open in the bottom panel. A breakpoint reveals the mapped source. Existing processes keep running when you switch targets.

Open the active project's Python entry file to see the run icon in the editor toolbar. It starts or restarts the program on the device. The arrow beside it adds **Run with Arguments…**, **Debug in VS Code** and **Debug with Arguments…**. The plain ▷ from the Python extension or Code Runner runs the file on your workstation. Files that do not start the active project and binaries show no icons. If a connection or build is missing, the icon names the next step and starts nothing by itself.

The status bar shows the host, active project, environment and state. Click to select a target. If it shows **Configuration error**, click to open the YAML. Click the separate progress indicator to request cancellation. The button beside the target is the next step of the active project, for example **Deploy and Run**, **Deploy and Restart** or **Run Project**. The project row and the top of **Release Review** suggest the same step. Turn off `jetanvil.showProjectAction` in Settings to hide it.

Press **Ctrl+Alt+W**, release it, then press **N** for the next step, **R** to run or restart, **A** to run with other arguments, **D** to debug, **W** for the Web page, **T** for the device terminal or **C** to compare projects.

### Check a project for Jetson

A project that works on your computer can miss packages, ARM64 versions or libraries on a Jetson. After you connect, **Check for Jetson** is the next step of a project that uses such parts and was never deployed to the device. You can also open it from the project menu or the Command Palette. It reads the project, the Python environment you choose, the device and the package information on PyPI. It installs and uploads nothing.

**Needs you** lists the packages that your dependency list misses, SDKs to install by hand, and compiled files or instructions that only x86 has. **Create requirements.txt…** and **Save to Project…** show the new file first and write it only after you confirm. **JetAnvil can install these** compares the versions on both sides and gives a reason for every difference. A project without a list uses the packages of the device, so the check tries to import them there. The same happens for an SDK. Both run the import code of these packages on the device.

Once the result is saved, **Set Up and Run…** shows one confirmation with the packages, the download size, the free space and the arguments. The device then downloads and verifies the packages, installs them in the environment of this project and tries to import them. After that JetAnvil deploys the files, saves the versions in `jetanvil.lock` and starts the program. An old program stops only after the new files are verified. If the connection breaks, reconnect and check again. Packages that were already downloaded are used again. If VS Code closed as well or the deployment was being submitted, **Review Pending Setup** on the same page finishes or clears the attempt.

If the device has another ROS 2 distribution, the saved result names it. Message packages of your own have to be built on the device, and the page shows where their source is.

### Open a Web application

Connect to the device. For the active project, choose **Device → Web Applications**, or right-click the project in **Projects** and choose **Open Web Application** or **Add Web Application**. For any running application, click its page in **Sessions**. In **Compare Projects**, select a member and open **Session → Web applications**. These controls apply to the project and environment marked **Inspecting**.

**Open in VS Code** keeps pages beside your source. Pages from several projects share one editor group, and reopening a page reuses its tab. Switching to a profile that removes a member or changes its environment closes that member's forward. Its program keeps running under **Sessions**.

Use **Add Web Application…** to review a suggested device port or enter one manually. **Save Locally** leaves your project files untouched. **Save to Project** writes the selected environment in `jetanvil.yaml`. The project must already provide the Web service.

Choose **Check service**, then **Open in VS Code**, **Open in Browser** or **Copy URL**. Approve the loopback forward and choose a page if the app has additional routes. **Change port…** updates the preferred extension-host port. **Stop forwarding** leaves the application running.

Open **Device → Headless Environment** to check display and session information without changing device settings.

For automatic forwarding after an approved interactive launch, set `web.apps.<id>.forward` to `onRun` and declare the device `port`. The default is manual. Prefer a device service bound to `127.0.0.1`. Other local processes can access the forwarded port. Keep authentication enabled and use the external browser for pages that block embedding.

For a program without a Web page, select a trusted Project v2 on Linux and run **JetAnvil: Add Visualization SDK…**. Choose Python or C++17, review the destination and copy missing files offline. The first copy opens a read-only example. Use **Show Example** to revisit it. Review File Selection and add the device port with **Add Web Application**. C++ builds require CMake and JsonCpp development files. The C++ dashboard runs in your process. After a regular **Run**, select its verified HTTP home page in **Sessions** to adjust display settings. Pages that open automatically are read-only.

### Name and protect a deployment

Right-click the active project and choose **Release Settings → Set Release Details**. Enter an optional name and a short note before deploying. You can also use **JetAnvil: Set Release Details** or edit the details in the **Deploy Files** review. Changes to a pending deployment require another preview and confirmation. Details are saved on the device with the next new release. Leave secrets out.

Each project, environment and deployment directory has its own sequence starting at `#001`. Older records keep their IDs. A rollback, a link update or a change to the description alone creates no release. When available, Git records the local HEAD and flags uncommitted changes under the project. Expand the row for the note, commit and full release ID.

**Preview Changes** shows the latest local Git status in **Release Review** and Output. **Deployment history** preserves the status at publication. Look for a short commit, a commit with **Uncommitted changes**, **No commits yet** or **Not tracked at deployment**. Older deployments may have no Git record. Preview uses **Not tracked** outside a repository. A failed Git check shows **Status unavailable**. Committing without a deployment change leaves the existing release unchanged. Times in **Compare Projects** use the VS Code client's local zone. Hover to see the UTC offset and original timestamp.

Choose **Mark stable** to protect a known good release. **Delete release…** permanently removes one eligible historical deployment after explicit confirmation. The default is **Cancel**. Current, stable, in-use, service-pinned and locally checkpointed releases are protected. Check other workspaces and processes started in a full SSH terminal yourself. Shared files, virtual environments and local files are retained.

### Uninstall a remote project

Back up shared data and logs. Stop applications, project shells and debuggers. Disable and remove the project's services and dependent services first. Check external SSH jobs and other workspaces separately.

Activate the project under **Projects**. Right-click it and choose **Review Remote Project Uninstall…**. Select **Uninstall remote project…** and review every environment for this project UUID on the connected SSH account. Check each deployment, shortcut, shared folder, Python environment and log entry. Stable releases and affected workspace rollback references need separate acknowledgment. Review the host, project and UUID, then choose **Permanently uninstall**. The default is **Cancel**. Removal is irreversible and includes the current deployment. Local files and locks, other projects, system packages and shared caches are preserved.

A custom deployment needs a configured path, a directory remembered for this workspace and SSH target, or a verified project link. If an old custom path has none of these, restore its setting before previewing. Changes since review, active use or unknown ownership block removal.

### Device login and project paths

**Device → Remote Terminal** opens a full OpenSSH login with the connected account's shell, startup files, home directory and prompt. It works before deployment. Switching projects keeps the same terminal. Close it with `exit` or the terminal trash icon. When disconnecting or replacing a workspace would close sessions, the login terminal or port forwards, review the affected items. The default is **Cancel**. **Run Project** uses a separate project terminal, and **Projects → Open Project Shell** opens Bash with the verified project's runtime environment. Its prompt shows `.` at the release root and `./src` inside a source folder. These sessions have the SSH account's permissions.

A confirmed Project v2 deployment creates a symlink such as `~/JetAnvil/comm_node` to the deployment's `current`. Use **Release Settings → Set Project Link Name** to change the name for this project and environment in this VS Code workspace. Clear the name to use the default. Run **Preview Changes**, then **Update Project Link** for an existing release or **Deploy Files** for a new one. Only a confirmed action writes to the host. A link-only update preserves the release ID. Existing files, directories and unrelated links are protected.

The default comes from the local directory, with an environment suffix outside the default environment. Use up to 64 ASCII letters, digits, underscores, hyphens or dots, starting with a letter or digit. After deployment or rollback, run `cd ~/JetAnvil/comm_node` again in the login terminal to enter the active release. Running programs and open project shells remain pinned to the release they started with. Edit sources locally and redeploy to keep release integrity checks valid.

Version 0.2.36 adds a live Bash prompt for each remote project and automatic Python debugger checks. To enable native Python debugging, choose **Install debugpy** after verifying the release.

Version 0.2.35 adds Jetson hardware diagnostics for a tested Orin Nano Super image with L4T 39.2.2 and TensorRT 11.4.1. In **Device Inspector** or **Device → JetPack Compatibility**, inspect the kernel, process tracking, user runtime and detected TensorRT builder. A missing user manager affects background services. You can still run foreground inference.

For Project v2, **Device → SSH User Session** detects an existing user manager. On a dedicated root-only Jetson without an active login manager or lingering, **Start temporary session** requires confirmation. The manager and its services expire after 25 minutes even if you disconnect. Reconnect and refresh, stop applications, remove test services, then choose **End temporary session**. Active services or other scopes block early shutdown. Use a normal systemd login for persistent services.

In **Projects → Workspace Orchestration**, start services in dependency order, check their health and save a set of working releases. A rollback restores the set together with its pinned Python environments.

You can debug deployed Python and C++ projects side by side in VS Code. Set breakpoints in your local sources and inspect variables, step through code and switch sessions in **Run and Debug**. Use **Compare Projects** to check which release is paused and stop a single session.

The Project v2 JetPack report checks all active workspace members across 19 JetPack and L4T combinations. Compare the release defaults with installed packages before publishing. Shared APT plans still require separate approval.

ROS 2 workspaces support package ordering, colcon builds and per-release runtime environments. Python wheel, CMake and custom builds remain available. Build on the Linux extension host or directly on the ARM64 SSH device, then preview and publish sources and artifacts together over SSH. Use **Compare Projects → Files** for verified uploads and downloads, and **Device → Forwarded Ports** for TCP forwarding. Check host load, clocks, temperature and power without running inference. Compare deployed and running releases across projects on one SSH host, pin logs and switch terminals without changing the active project. Each v2 project and environment has its own release directory, application process group and interactive shell. Existing v1 configurations retain the remote build and deployment workflow for YOLOv8 ONNX and TensorRT FP16. The extension bundles a JetPack 6.2.1 registry snapshot, Debian package facts and an Orin Nano 8GB example. Desktop VS Code 1.150 or later in the 1.x series provides the runtime for planning and rehearsal.

## Choose a workspace

Open the repository root in a trusted VS Code window and run **JetAnvil: Open JetAnvil Workspace**. The example workspaces live in the source checkout. Choose the manifest that fits your goal.

| Goal | Workspace manifest | Environment |
| --- | --- | --- |
| Try everything once: deploy, run, open a page, debug and roll back | `examples/quickstart/jetanvil.workspace.yaml` | `board` serves a page and `worker` sends it a number. Both use `default` and only need the Python standard library |
| [Debug Python and C++](#debug-python-and-c) | `examples/debug/jetanvil.workspace.yaml` | Use `development` with a Linux SSH host and LLDB |
| [Check JetPack compatibility](#check-jetpack-compatibility) | `examples/jetpack/jetanvil.workspace.yaml` | Select `development` for the Orin Nano 8GB sample or `portable` for multiple releases |
| [Check shared APT packages](#check-shared-apt-packages) | `examples/apt/jetanvil.workspace.yaml` | Select `workstation` for Ubuntu amd64, `orin` for ARM64 or `conflict` for a version conflict. All three are read-only |
| [Build and share ROS 2 interfaces](#build-and-share-ros-2-interfaces) | `examples/ros2/jetanvil.workspace.yaml` | Select `lab`. Use ROS 2 Humble on both hosts and colcon on the extension host |
| [Build Python, CMake and custom projects](#build-a-project) | `examples/builds/jetanvil.workspace.yaml` | Use `development` for a wheel and an executable, then `archive` for a ZIP file |
| [Diagnose service faults](#diagnose-application-health) | `examples/diagnostics/jetanvil.workspace.yaml` | The `development` profile uses a local HTTP server and a heartbeat from its consumer |
| [Deploy, run and debug two Python programs](#run-and-debug-project-v2-applications) | `examples/processes/jetanvil.workspace.yaml` | `clock` and `counter` both use `default` |
| [Review interfaces, dependencies and deployment files](#preview-a-multi-project-workspace) | `examples/workspace/jetanvil.workspace.yaml` | Start with the `development` profile. These projects have no application entry points |

If a workspace root or the folder containing the VS Code workspace file already has a `jetanvil.workspace.yaml`, the command opens that manifest directly.

## Preview a multi-project workspace

1. Open the `dashboard` and `metrics` workspace above. Choose **Release Review** to inspect it without an SSH connection.
2. Use **JetAnvil: Switch Profile…** to compare `development`, `release` and `interfaces-only`. The first two select a Python dashboard and a ROS 2 interface package. The last reads only the interface project. Each profile fixes its members' environments. If the new profile excludes your active project, choose a replacement or cancel. The SSH connection stays the same. Without profiles you can change each member's environment separately.
3. Use **JetAnvil: Switch Workspace Project** or select a project in the sidebar. Review **Interface bindings**, **Workspace dependencies**, **Isolation plan** and **File preview**. **Resolved** confirms interface declarations match. **Isolated** means incompatible Python requirements can use independent environments. Both installations still require verification. The sample release intentionally requires a frozen lock that has yet to be generated.
4. Use **Refresh preview** after changing source files or local settings. Machine-specific project locations and device identifiers can be read from `~/.jetanvil/settings.json` on the extension host. Use a `file:///` directory URI for project locations. A project outside the workspace folder needs confirmation unless it is an open workspace root.

## Import existing projects

Run **JetAnvil: Import Existing Projects** and select one or more project roots. The extension inspects source files and manifests without running project scripts. Python and ROS 2 metadata inspection uses the host's `/usr/bin/python3` 3.10 or later. Review warnings and dependency evidence in **Output → JetAnvil** and inspect the proposed YAML in a read-only editor.

Choose **Create File** for each file you want to save. For multiple projects, choose a directory for the workspace manifest and review it separately. Canceling a later prompt keeps any files you have already approved. Existing v2 files are reused. Existing v1 files get an upgrade preview only. Preserve the original v1 file to keep using its inference workflow.

## Debug Python and C++

1. Open the debug workspace and connect to a trusted Linux SSH host. For C++, use a system installation of `lldb-dap` or `lldb-vscode` with its matching LLDB server. The sample uses system Python and requires CMake and a C++ compiler on a matching architecture. The VSIX includes the bridge. The adapters run on the host.
2. Set breakpoints on line 3 in both `sensor/probe.py` and `worker/src/probe.cpp`. Select `sensor` and choose **Debug in VS Code** on its row. The first time, confirm the deployment, then the host, release and runtime. The Command Palette also offers **JetAnvil: Debug in VS Code**.
3. Leave Python paused. Select `worker`, build the Debug configuration and choose **Debug in VS Code** again. Under **Run and Debug → Call Stack**, select a project and inspect **Variables → Locals**. Press F10 to step over the addition. Expect `value` to change from 40 to 42 in Python and from 7 to 10 in C++. F11 steps in, Shift+F11 steps out and F5 continues.
4. Stop one session with Shift+F5 or **Stop** on its **Sessions** row. To restart a running session, choose **Restart…** on its active project. Disconnecting ends all interactive sessions on that SSH connection.

After an active Python release is verified, JetAnvil checks the selected interpreter and private tool cache. **Run Project**, **More Run Options → Debug with pdb** and **Open Project Shell** remain independent. If needed, select **Install debugpy** on the active project row or in **Compare Projects → Session** and confirm the SSH host and source. The PyPI option downloads the pinned [debugpy 1.8.20 universal wheel](https://pypi.org/project/debugpy/1.8.20/#files) on the remote host. For offline installation, place `debugpy-1.8.20-py2.py3-none-any.whl` in the remote account’s `~/.jetanvil/wheels/` first.

Both paths verify SHA-256 and test the adapter before storing it under `~/.jetanvil/tools/`. The cache is shared by this account’s projects. The project interpreter, locked dependencies and system packages stay unchanged. Select **Check again** after an external change. If the project environment itself is missing, prepare it in **Python environment** first.

Set `runtime.type` to `python` or `binary` and include the source files when deploying. The extension maps the verified file list, including remapped Python sources and the original CMake build directory. For an external C++ build with a different absolute source prefix in its symbols, set `debug.sourceMap.buildRoot` to that prefix. Use a binary with debug symbols for the target architecture. Launch mode starts a new process. Attaching to an existing PID or service is unavailable. A project and environment share one application slot across run, pdb and native debug modes, so the debugger ends a running program before it starts. A separate Bash session can stay open.

Only debug trusted code and hosts. The debug console and expressions can execute code as the SSH user. The extension carries the Debug Adapter Protocol through a dedicated SSH channel. No user-managed debug port or `launch.json` is needed. Test the installed VSIX from a checkout with `npm run vscode:debug`.

## Check JetPack compatibility

Open **Device → JetPack Compatibility** in the sidebar, with or without a connection. The release matrix compares the active projects with NVIDIA defaults. Use **Try Orin sample** for a simulated JetPack 6.2.1 device, or **Check workspace host** to inspect the machine running the extension. Switch to `legacy` for 6.0 GA, `modern` for 7.2 or `conflict` to see incompatible CUDA ranges.

After connecting, **Check SSH device** reads the selected host. Declare JetPack and L4T in `target`. Use `kind: sdk` or `kind: library` with `cuda`, `tensorrt` or `cudnn` for compute version requirements. JetAnvil checks the SSH device again before deployment, launch and system package installation. Missing evidence or conflicting requirements block these actions. The catalog describes release compatibility. The v1 resolver separates JetPack 6.2.1 package evidence from a narrow installed-file profile for Orin Nano on Ubuntu 24.04 and L4T 39.2.2. It never proposes APT changes for this profile.

## Check shared APT packages

1. Open `examples/apt/jetanvil.workspace.yaml` and select **Device → System Packages** in the sidebar. Both members declare `python3`. Switch to the `conflict` profile to see which constraints disagree. No SSH connection is needed for this check.
2. Return to the profile matching your target and connect over SSH. **Check packages** uses the device's installed packages and current APT indexes. Review the installed and candidate versions, project names, dependency phases and every proposed package, including indirect dependencies.
3. To enable changes in your own projects, set `isolation.system.allowChanges: true` for every member requesting a missing package. Frozen environments stay read-only. Choose **Install missing** and review the SSH host and versions. **Cancel** is the default. New packages may run privileged scripts. Only use trusted projects, devices and sources.
4. JetAnvil can also offer to prepare missing packages when deploying files with `deploy` dependencies or launching applications with `run` dependencies. Installation needs separate approval and a root SSH account or non-interactive sudo that permits the APT command with `DEBIAN_FRONTEND` preserved. JetAnvil requests no password.

The shared device plan includes explicit `kind: apt` entries in `deploy`, `run` and `verify`. A target build also includes `dependencies.build` APT entries. Local builds keep those requirements on the extension host. The proposed transaction must add packages without replacing, upgrading, downgrading or removing installed versions. System packages persist across release rollbacks. See the [APT guide](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/apt.md) for supported versions, troubleshooting and the rootless `npm run vscode:apt` test.

## Install ROS 2 on a Jetson

Select a ROS 2 member with `target.rosDistribution: jazzy` and connect over SSH. In **Device → ROS 2**, use **Check ROS 2** for an offline inspection. Existing installations are preserved. Managed installation covers a shared Jazzy underlay and private colcon tools on Ubuntu 24.04 ARM64.

1. For a missing underlay, connect as root and choose **Preview installation**. The device contacts GitHub, ROS and Ubuntu. Review the package versions, size and digest.
2. Installation requires native mode, `isolation.system.allowChanges: true` and an unfrozen lock. Choose **Install ROS 2…** and confirm the device and the plan. JetAnvil verifies the signed indexes and archive hashes, checks colcon and a local message round trip, then publishes `/opt/ros/jazzy` without changing the system package database. It never replaces a distribution. Project rollback and uninstall leave the underlay in place.
3. Prepare the compiler and Python build tools on the device. The shared binding check can use PyYAML and NumPy from the signed archives. Applications do not inherit those probe paths. Include PyYAML and NumPy in each Python runtime. Set the same distribution on the client and provider. Deploy the provider first and check its verified release in **Compare Projects**.

## Build and share ROS 2 interfaces

1. Open the ROS 2 example and select `sensors`. Expand **ROS 2 workspace → Package build order**. The reader needs the message generated by `telemetry_interfaces`. Review each package's source and external dependencies. Inspection needs system Python 3.10+ and runs no project scripts.
2. Install the ROS distribution, dependencies and build tools beforehand. The example uses Ubuntu 22.04, `/opt/ros/humble`, colcon, CMake, rosidl, ament, rclpy and Python wheel tools. **Projects → Build** runs trusted project code on the Linux extension host. With `build.system: colcon`, JetAnvil builds selected packages sequentially into one merged install under `build.directory`. Inspect the hashes, then select **Connect via SSH → Preview Changes → Deploy Files**.
3. Select `dashboard`. Build the wheel and deploy this member separately on the same SSH host. Refresh **Compare Projects**. Check the `sensors` release under **ROS 2 client** before selecting **Run Project**. The client prints the release prefix and a reading. The sensor example's own `telemetry_reader/check_reading` entry decodes one message and exits. Neither sample needs a running peer or network discovery.
4. Choose **Open Project Shell** in the client and run `ros2 pkg prefix telemetry_interfaces`. Its path should contain the provider release ID. New sessions use the verified release. Existing sessions keep their original paths.

Set `target.rosDistribution` (default `humble`) and `runtime.ros2.domainId` (default `0`). An explicit `runtime.ros2.provider` selects one other active member by alias. Interface bindings alone never activate code. ROS 2 nodes use `runtime.type: ros2` and `runtime.entry: package/executable` from their own colcon install. Use a host with the target architecture and a compatible ROS and Python ABI. For Jetson, set `build.location: target` to compile on the connected ARM64 device. The [ROS 2 guide](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/ros2.md) covers limitations and the `npm run vscode:ros2` loopback check.

## Build a project

1. Use **JetAnvil: Open JetAnvil Workspace** and choose `examples/builds/jetanvil.workspace.yaml`. In `development`, select `reporter` and open **Release Review → Changes → Project build**. Check the file selection and the build scripts. **Build Project** runs code with your extension host account's permissions after you confirm. No SSH connection is needed for this step.
2. Inspect **Build log**, **Build artifacts** and the SHA-256 digests. The Python adapter uses `python3 -m pip wheel` with no dependency resolution, package index or isolated backend installation. Install Python, pip, setuptools and wheel on the extension host beforehand. Files go under `wheels/` in this example. Deployment does not install the wheel.
3. Select `native` and build the C++ sample. The CMake adapter configures `build.source`, compiles and runs the project's install rules into a temporary prefix. The sample selects `artifacts/bin/status`. For the `archive` profile the custom adapter runs `python3 package_sources.py` and requires `sources.zip` under `JETANVIL_OUTPUT_DIR`. Custom commands use a literal argument array. Scripts can use `JETANVIL_BUILD_DIR` for intermediate files.
4. Choose **Connect via SSH → Preview Changes → Deploy Files** for each member you want to publish. Review the destination before confirming. Changes to selected inputs require a new build. Changing members keeps the last build for each environment in the session. Reopening VS Code requires rebuilding.

By default, `build.location: local` runs on the Linux extension host. In a Remote SSH window this is the remote VS Code host. To build directly on the connected Jetson, set `build.location: target` and connect before **Build**. Review the selected files and commands. Scripts run with the SSH account’s permissions in a temporary directory. JetAnvil returns artifacts to the extension host, checks SHA-256 and rejects detected amd64 ELF files. For standard Linux x86-64 and ARM64 glibc binaries, deployment warns about missing direct libraries. Approved launches also check indirect libraries and symbol versions with the device loader before stopping the old process. Only approve trusted builds and programs. Check dynamically opened plugins, wheels and full ABI compatibility separately. **Preview Changes** and **Deploy Files** remain separate steps. Rebuild after reconnecting to publish again.

The [build guide](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/builds.md) covers environment variables, output selection, limits and troubleshooting. Run `npm run vscode:builds` after packaging the VSIX for the Ubuntu loopback test.

## Deploy Project v2 files over SSH

1. In the `dashboard` and `metrics` workspace, select the `development` profile and `dashboard`. Save your changes and review **File preview**. Under **Device**, choose **Connect via SSH** and enter a verified OpenSSH host or alias. The Linux extension host needs `/usr/bin/ssh`. The Linux target needs a verified host key, key-based login and `/usr/bin/python3` 3.10 or later.
2. Check the host and release path. Choose **Release Settings → Set Project Deployment Directory** or run **JetAnvil: Set Project Deployment Directory** for a temporary override. The override applies to this project and environment in the current session. Clear the input to restore the project setting.
3. Choose **Preview Changes** or **JetAnvil: Preview Changes** to compare paths, sizes and hashes without uploading file contents. Review the paths to upload, reuse or omit from the next release. Open **Release Review** to inspect every file and its SHA-256. Under **To upload**, choose **Compare** to open a read-only diff of the current deployment and the pending local file. Both sides must be visible UTF-8 text files at the same path, up to 256 KiB each.
4. Choose **Deploy Files** or **JetAnvil: Deploy Files** and confirm the destination. **This writes files to the connected host.** JetAnvil uploads changed files, verifies the release and switches the `current` link in this directory. It does not install packages, create virtual environments or run project code.
5. Stay connected, switch to `metrics` and repeat in its own directory. Return to `dashboard` and select **Preview Changes** again to verify that its deployment remains **Up to date**.

The default `managed` mode uses `~/.jetanvil/projects/<project UUID>/<environment>` plus an optional relative `deployment.directory`. To save a custom root in `jetanvil.yaml`, use `direct` mode with a dedicated directory. Choose an absolute path or a path relative to the SSH account’s home. Give each project and environment a separate directory.

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

This example publishes to `~/apps/dashboard-dev/current`. See the [multi-file deployment guide](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/projects.md) for details.

## Manage Python dependencies

Use a trusted Project v2 workspace and a Linux SSH host with `/usr/bin/python3`, `venv` and system pip. In **Compare Projects**, select a member and open **Environment**. The `development` profile of the example workspace uses different `packaging` versions for `dashboard` and `metrics`.

1. Review **Dependency checks**. **Isolated** allows conflicting pins in separate environments. Resolve a **Conflict** within one environment before installation. A project uses one interpreter for all four phases. Only `kind: python` entries in the saved `dependencies` go to pip.
2. Set **Offline wheels** to use trusted wheel files and their dependencies in `~/.jetanvil/wheels/` on the target. Keep `~/.jetanvil` private to the SSH account with mode `0700`. Choose **PyPI** explicitly to allow network downloads. VS Code remembers the choice in this workspace for the SSH endpoint, configuration path, jump host, project ID and environment. A new combination defaults to offline wheels. Reconnecting rechecks the environment. Opening a lock alone never enables PyPI.
3. Choose **Install dependencies** and confirm the host, member, source and versions. First launch, debug, restart and Bash sessions can also prompt to install. Packages can execute code with your SSH account's permissions.
4. Use **Check environment** and expand **Environment details** to inspect the interpreter, fingerprint and actual versions. A **Changed** environment is preserved and blocked. Review the files and select a new environment name or restore the verified contents before retrying.

Managed interpreters live under `~/.jetanvil/environments/`. Changing a requirement selects a separate directory. Existing processes keep their interpreter until restarted. With no Python requirements or explicit `system` mode, the host interpreter stays in use. The `system-site` mode allows runtime access to system packages. Python nodes of ROS 2 get an environment of their own that also shows the system and stays on its major version of NumPy. Installation supports wheels only. Container targets require a separate runtime.

## Lock, update and roll back Python environments

With a Project v2 member selected, look for `jetanvil.lock` under **Python environment**. Each environment has a separate lock entry. **Install dependencies** still works without creating a lock in an unfrozen project.

1. **Preview lock** resolves the saved constraints in a temporary directory on the SSH host. Review the exact versions, interpreter, platform and wheel SHA-256 values for all direct and transitive packages. Check the source before confirming. PyPI can download the files twice, once for resolution and again for installation.
2. **Apply lock** verifies the wheels, installs a separate environment and checks the result before writing `jetanvil.lock` next to the project manifest. Commit the lock with the project. A checked-in lock never enables network downloads by itself.
3. **Check for updates** resolves the constraints again. Review additions, removals, version changes and changed wheel hashes. **Apply update** prepares a new environment before switching the lock. **Discard preview** keeps the old selection.
4. Under **Previous locks**, choose **Preview rollback** and **Roll back**. The extension verifies the earlier environment on the connected host without downloading packages. If the environment is missing or changed, the current lock stays in effect.

After a lock change, use **Preview Changes** and, if prompted, **Deploy Files** to publish the new selection. Restart the application or reopen its terminal to switch interpreters. The extension remembers up to five previous Python locks in this VS Code workspace and offers those matching the current requirements. Rollback leaves source files, system packages and data untouched.

Set `lock.mode` to `frozen` to require a matching lock and prevent lock edits. A Python entry does not cover ROS 2, native libraries or interface requirements. For a different Python version or platform, use a separate project environment. Reconnects default to offline wheels. Select the original source again to reuse a directory created with PyPI.

## Restore a deployment

1. Apply a Python lock if the project declares Python packages. Choose **Preview changes → Deploy Files**. Changing just the lock creates a new release with zero file uploads. Publish a second version to try rollback.
2. Under **Compare Projects → Releases**, compare **Current** and **Running** for the selected project and environment. Check the timestamps, file counts and lock digests. Numbered releases without a Python lock can be marked stable or deleted. Rollback requires either a matching Python lock or a source-only release.
3. Choose **Preview rollback** to review additions, removals, edits, executable-bit changes and the target packages. **Compare** opens a read-only VS Code diff for UTF-8 text up to 256 KiB per side. The current deployment is on the left and the restore target is on the right. Confirm **Roll back deployment** for the intended host and directory. The device verifies the source and any bound environment again before switching the remote `current` link.
4. Existing processes keep running. Activate the project, open **Compare Projects → Releases** and use **Restart deployed** or **Start deployed** for the current release. This action uses the saved local Python, binary or ROS 2 entry, arguments and working directory. Check their compatibility with the older source. Other members and existing shells keep their sessions.

See the [deployment history guide](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/releases.md) for verification, retention and recovery. System packages, databases and device drivers are outside the rollback.

## Browse remote files and forward a port

Connect to a trusted Linux SSH device in a Project v2 workspace. Right-click the active member in **Projects** and choose **Inspect Project → Open Remote Files**. The files load on their own. Choose **Device → Forwarded Ports** to manage ports. Both shortcuts open the corresponding section of **Compare Projects**. File operations belong to the selected deployment. Forwarded ports belong to the device connection.

1. Deploy a project, select its row and open **Files**. Open folders under **Current release**, use **Up** to return to a parent or **Refresh** to reload the directory. Choose **Download**, pick a new local filename and confirm the paths. Current release files are read-only and checked against the deployment manifest.
2. Switch to **Shared files** and choose **Upload file**. Select one regular file and review the SSH host, project, environment and paths. The first successful upload creates `shared/` beside `current/`. Shared files survive deployment and rollback. Your application must explicitly read them from this location.
3. Open **Device → Forwarded Ports**. For a web service already listening on the device's loopback port 8080, set **Local port** to 18080 and **Device port** to 8080. Choose **Start forwarding** and confirm. Open `http://127.0.0.1:18080/` on the extension host. **Stop** closes the listener and active channels. Disconnecting SSH closes all forwards. Reconnecting starts with none.

Transfers verify SHA-256 and never replace an existing destination. Each file can be up to 8 GiB. Directories are limited to 2,000 entries. The browser excludes hidden names, links and special files. Uploads need Linux with /proc/self/fd and hard links. Downloads also need hard links. Canceling a request near completion may leave a verified file at the destination. Refresh before retrying.

Each forward binds only `127.0.0.1` on the extension host and connects only to `127.0.0.1` on the device. All local processes with access to that listener can use it. Local ports range from 1024 to 65535 and device ports from 1 to 65535. Each device allows eight listeners with eight concurrent connections each. SSH must permit direct TCP channels. A listening port does not guarantee the remote application is reachable. With VS Code Remote SSH the extension host may be a different machine from your desktop.

Run `npm run vscode:remote-files` after building the VSIX to exercise two deployments, transfers and a private loopback echo service on Ubuntu.

## Diagnose application health

Open `examples/diagnostics/jetanvil.workspace.yaml` and connect over SSH to a Linux account with systemd user services. Deploy and install `clock` first, then `reader`. Use **On failure** for both. Confirm **Projects → Workspace Orchestration → Start group**. On an existing installation, stop the group and use **Update service** to adopt a new policy or launcher.

- `clock` uses `health: { type: http, port: 18766 }`. The device sends a loopback GET to `/health` and requires HTTP 200 with `{"status":"ok"}`. Override `path`, `jsonField` and `expected` to match a different top-level string. Allow one second for the complete response and keep the JSON body within 16 KiB. Use a dedicated port and a read-only endpoint. Redirects, custom headers and proxy settings are unsupported.
- `reader` uses `health: { type: heartbeat, maxAgeSeconds: 5 }`. Its main process writes the two bytes `ok` to the inherited `JETANVIL_HEARTBEAT_FD` only after reading and parsing a clock sample. The channel is a private, nonblocking Linux datagram socket. Do not set this variable in the runtime or send heartbeats from a child.
- To simulate a fault, create a new empty `~/.jetanvil-demo-busy-health` directory in the SSH account. The clock keeps serving time but reports a busy status. Select the warning in **Service alerts** to see the cause and suggested action. **Acknowledge alert** marks this incident as seen for the current SSH session. Remove the empty directory you created to restore the expected value. The sample allows about 14 seconds from the first failed check until automatic restart.
- **Health timeline** lists up to 16 transitions for the installed version, newest first. Events contain fixed reason codes and bounded metadata. The HTTP body stays on the device. Service logs require a separate confirmation. Updating or removing a service clears its previous timeline.

By default, VS Code checks known supervised units about every five seconds while connected, even away from **Compare Projects**. Choose **Open diagnostics** in a fault or recovery notification to inspect the project. Set `jetanvil.health.notifications` to `false` in User Settings to disable native notifications and limit automatic polling to the visible **Compare Projects** view. Device-side checks continue independently while the services run. Reconnect to review events that happened offline.

For an automated Ubuntu test, build the VSIX and run `npm run vscode:diagnostics` in the repository root. The test uses temporary systemd user units and a loopback SSH connection.

## Orchestrate a service group

In the source checkout, open `examples/orchestration/jetanvil.workspace.yaml` with **JetAnvil: Open JetAnvil Workspace**. The `development` profile uses two Python programs. Choose a host where loopback port 18765 is available.

1. Deploy `clock`, then choose **Compare Projects → Service → Install service** with **On failure**. Repeat for `reader`. Install providers before their consumers. Keep each service stopped until ready to start the pair.
2. Review **Workspace orchestration → Start group**. The group skips healthy units. After `clock` accepts TCP connections on `127.0.0.1:18765`, `reader` starts. Select a row for its pinned release, supervisor PID, latest health check, failure count and service logs. **Stop group** stops consumers first. Remove them in the same order.
3. Add a `services` map under a workspace profile to use your own members. Each key is a selected member alias. Use `dependsOn` for a list of provider aliases. A service with `{}` uses process liveness. For TCP use `health: { type: tcp, port: 18765 }`. Use a dedicated port. TCP only checks that the loopback port accepts connections. Neither check verifies application-level correctness.
4. The device checks health even without VS Code. Defaults are `intervalSeconds: 2`, `timeoutSeconds: 20` for startup and `retries: 3` consecutive failures after readiness. A sustained failure ends the application. **On failure** requests a bounded systemd restart. A consumer that loses its upstream service stops and must see healthy dependencies before it can run again. **Never** requires a manual start after failure.
5. A group action requires VS Code and SSH. On interruption, reconnect and check each state before continuing. Earlier successful starts stay in place. Use **Stop service → Update service** for changed checks or dependencies. Enable autostart separately for each required service.

To exercise this workflow on Ubuntu, build the VSIX and run `npm run vscode:orchestration` from the checkout. The test temporarily installs two user units, closes a test listener during SSH disconnection, verifies recovery and removes both units.

## Roll back a workspace

Use the service group above on one SSH host with a working systemd user manager. Run `systemctl --user status` as the SSH account to check access. A running system manager alone is insufficient.

1. Choose **Check health** in **Projects → Workspace Orchestration**. Wait for all members to be **Healthy** and confirm each service runs the deployed release. Choose **Save checkpoint** and confirm the list. The extension saves one checkpoint in this VS Code workspace for the host, profile and service group. **Replace checkpoint** overwrites it.
2. Deploy your changes. Stop the group and update the installed services to use the new releases. Keep the old releases and their locked Python environments on the device. The checkpoint stores identifiers, not copies of files.
3. Choose **Preview rollback**. Compare **Deployed**, **Service**, **Checkpoint** and **Python lock** for every member. The device verifies both sets of releases, the saved service definitions and the dependency graph before stopping anything. A change of session or observed versions requires a new preview.
4. Allow for downtime. Confirm **Roll back workspace** to stop consumers first, restore deployment links and service pins, then start **all** checkpoint members, including stopped services. Each provider must pass its health check before its consumers start.

If the switch fails, the Runner tries to restore the previous releases and the previous running set. Check the reported outcome and service logs. After SSH loss, reconnect and check all versions and health before trying again. The switch is sequential and cannot guarantee recovery from a power failure. Local sources, `jetanvil.lock`, system packages and application data stay unchanged.

For the Ubuntu extension test run `npm run vscode:workspace-rollback` in the source checkout after packaging the VSIX.

## Run a project as a background service

Use a trusted Project v2 with a foreground Python, binary or ROS 2 entry that works without a terminal. The source checkout includes `examples/services/jetanvil.yaml` and a heartbeat script. Use a saved deployment directory, clear any temporary override, and deploy a verified source-only or Python-locked release.

1. Connect to the Linux SSH account and open **Projects → Compare Projects**. Select the member and choose **Set Active Target** if necessary. In **Compare Projects → Service**, review the restart policy and confirm **Install service**. The host stores the saved runtime arguments and environment in private files. Avoid secrets in configuration and program output.
2. Choose **Start service**. **On failure** retries abnormal exits after two seconds, with at most five starts per minute. **Never** disables retries. **Running** shows process state. Check **View service logs** for application output and **Refresh logs** for a new snapshot of up to 100 lines. The device rotates output above 1 MiB at the next start, so a long run can grow beyond that size.
3. **Enable autostart** starts this unit with the user manager. **Start at login** means the last logout may end the service. For boot without login, review **Enable lingering** separately. This changes the entire SSH account and may need administrator approval. Check for **Start at boot · Enabled**.
4. Reconnect to the same account and workspace to check each member's pinned release, lock, PID, restart count and logs. A service holds the same application slot as an interactive run or debug session. An independent shell remains available.
5. **Restart service** uses the pinned release. To switch after deployment or rollback, check the saved runtime, then use **Stop service → Update service → Start service**. Updating preserves the autostart setting. Before changing deployment directories, stop the unit, disable autostart and choose **Remove service**. Releases, logs and lingering settings remain.

The extension manages only its own units under `systemctl --user`. **Unavailable** means the SSH session cannot reach the user manager. To test locally from the repository, run `npm run vsix` and `npm run vscode:services` on an Ubuntu desktop. The test creates and removes two temporary diagnostic units and autostart links without changing lingering or rebooting.

## Run and debug Project v2 applications

Open [examples/processes/jetanvil.workspace.yaml](https://github.com/AMwhisper/JetAnvil/blob/main/examples/processes/jetanvil.workspace.yaml) and select `clock`. Choose **Connect via SSH** and enter a verified OpenSSH alias or `[user@]host[:port]`. In a Remote SSH window, JetAnvil opens its own connection from the extension host using that host’s SSH configuration.

Choose **Deploy and Run** on the active project row. Verify that only `main.py` is uploaded, confirm the first deployment and then the start. If the files are already on the device, the row offers **Run Project** instead. Stay connected, switch to `counter` and repeat the same steps. Both examples use the Python standard library on an ordinary Ubuntu SSH host. **No registry capabilities** is expected.

Press Enter in `counter` to increment the count. Right-click the active project, choose **Restart…** and confirm to reset it. Under **Sessions**, choose **Show** on `clock` and press Enter to check that its uptime kept increasing. Type `q` to exit `clock`. For a Python debugging exercise, choose **More Run Options → Debug with pdb** on the row of `counter`. Enter `break 7`, `continue` and `p count` at successive `(Pdb)` prompts. Enter `continue`, press Enter at the counter prompt, then enter `p count` again to see the value change from 0 to 1.

If a program ends with an error within 5 seconds, JetAnvil shows the exit code and the last line of output. **Show Line** opens the source line named by a Python traceback. After a new deployment, **Go Back to #001 and Run** starts the last release that worked with the same arguments. Releases without a Python lock cannot be restored, so they do not offer it.

Try **Open Project Shell** with `dashboard`, then switch to `metrics`, verify its release and open its own terminal. Each opens Bash in that release directory without an application entry. The prompt shows the SSH host, project, environment, user and current path. Open a new shell after updating the extension. **Terminal commands and applications execute on the selected host with the SSH account’s permissions.** Check the host, directory and release ID before confirming a launch or restart. Python requirements may prompt for installation before a terminal opens. Prepare native dependencies before building the ROS 2 workspace.

For your own project, add a relative entry path to the single-environment configuration, `defaults` or a specific environment. Include the file in the deployment and use its path in the published layout. To run a prebuilt executable, set `runtime.type` to `binary` and select a file with execute permission.

```yaml
runtime:
  type: python
  entry: src/main.py
  args: ["--source", "day.mp4"]
  presets:
    night: ["--source", "night.mp4"]
```

**Run with Arguments…** offers the default, the presets and the last five lists you typed. Typed lists stay on this computer, and the star turns one into a preset. No shell is involved, so characters such as `*` reach the program unchanged. A restart keeps the arguments in use. Avoid passwords and tokens in arguments, because other users of the device can see them. JetAnvil warns about them and never remembers them.

Each project and environment can run one application in normal or debug mode alongside its own Bash terminal. Terminals, Web pages and debuggers share one SSH login to the host and close with the parent session. Switching workspace members leaves existing sessions running.

| Remote processes | Command Palette | Effect |
| --- | --- | --- |
| **Device → Remote Terminal** | **JetAnvil: Open Remote Terminal** | Open or focus the SSH login for the current device |
| **Projects → Open Project Shell** | **JetAnvil: Open Project Shell** | Open Bash or return to the existing shell |
| **Sessions → Close Shell** | **JetAnvil: Close Project Shell** | End the shell session |
| **Run Project** | **JetAnvil: Run Project** | Launch the configured Python script or binary. Deploys changed files first and restarts a running program |
| **Run with Arguments…** | **JetAnvil: Run with Arguments…** | Edit the arguments or choose a preset, then start |
| **Debug in VS Code** | **JetAnvil: Debug in VS Code** | Start a new Python or C++ session in Run and Debug |
| **More Run Options → Run Deployed Release** | **JetAnvil: Run Deployed Release** | Show the release history, then start the verified release on the device with the saved local runtime. Local changes stay on this host |
| **More Run Options → Debug with pdb** | **JetAnvil: Debug with pdb** | Launch Python under `pdb` in place of a running program. Enter `help` at the `(Pdb)` prompt |
| **Sessions → Show** | **JetAnvil: Manage Remote Sessions** | Return to an application, debugger or shell |
| **Restart…** | **JetAnvil: Restart…** | Restart in the same mode with the same arguments. Deploys changed files first |
| **Sessions → Stop** | **JetAnvil: Stop Project** | Stop the selected application or debugger and leave its shell running |

Check PIDs and release IDs in **Sessions**. **Stop Project** and **Close Project Shell** prompt you to choose when more than one matching session is running or the only one belongs to a different target. If a session shows **Unknown**, check the process on the host before restarting. Deploying files on their own does not restart existing sessions. Closing a terminal ends its session. **Disconnect SSH** ends all interactive sessions on the connection. Launch them manually after reconnecting.

## Monitor the SSH host

In a trusted Project v2 folder or workspace, select **Device → Connect via SSH**, then open **Monitoring / Hardware**. **Device monitoring** starts on a dedicated read-only SSH channel. It works before the first deployment and while applications, shells or debuggers are running. Selecting another project keeps the same host history.

- Review CPU usage, GPU usage, memory, temperature, CPU clock, GPU clock and power. CPU usage needs two samples. Unreadable metrics show **Unavailable**. Check the source below each value. On Orin Nano, `VDD_IN` covers the module. On an x86 workstation with `/usr/bin/nvidia-smi`, `NVIDIA GPU 0` covers one GPU.
- Choose **Interval** to sample every 1, 2 or 5 seconds. The charts show up to 60 samples. Hover for the range. **Pause** freezes the display and **Resume** starts a fresh series. A failed monitor can be restarted with **Retry**.
- Collapse the section to keep sampling while you inspect projects. Hiding or leaving **Compare Projects** closes the monitoring channel. Returning to the page resumes active monitoring. **Disconnect** also ends interactive applications and terminals managed by this connection.

## Compare projects and review a release

Use the two views in **JetAnvil Workspace** to inspect a project or review the active target. The existing command IDs still work.

| Command Palette | Command ID | Scope |
| --- | --- | --- |
| **JetAnvil: Compare Projects** | `jetanvil.deviceExplorer` | Compare the current profile's projects and sessions on one SSH host |
| **JetAnvil: Refresh Project Status** | `jetanvil.refreshDeviceExplorer` | Read the host's deployment, environment and service status again |
| **JetAnvil: Open Release Review** | `jetanvil.plan` | Review the active Project v2 target. A v1 project shows **Open Task Plan** instead |

### Compare Projects

Check the SSH host and the configured **Logical target** separately. With more than five projects you can filter by project name, alias or environment. Selecting a row changes **Inspecting**. The **Target** in **Projects** and the status bar stays in place. Choose **Set Active Target** to change the project and environment for builds, previews and launches.

- **Session** shows the application's or debugger's PID, session ID and launch release. Compare **Running** with **Deployed**. Publishing a new release leaves existing sessions on their original versions. **Show terminal**, **Show Run and Debug**, **Stop** and **Close shell** affect the indicated session on this connection. Manage a lock marked **In use elsewhere** from the original connection.
- **Releases**, **Environment**, **Files** and **Service** open details for the inspected project and environment. Use the **Device** tree for host monitoring, system packages, forwarded ports and the SSH user session.
- **Logs** follows the inspected row until you choose **Pin logs**. Check **Pinned to** when switching rows. **Follow output** requires confirmation and shows up to 100 lines of new output from one running application. Output can include terminal echo. Shell input and debugger traffic stay out of project logs. Leaving **Logs** or hiding the panel stops following output.

### Release Review

Open **Release Review** from the active project menu. Check the target, host and deployment directory before proceeding.

- **Changes** shows the build location, file selection, Git status and the upload, reuse and omission sets. A lock change alone can create a release. **Update Project Link** changes only the link.
- **Dependencies** shows the isolation plan, interface bindings and workspace requirements. Open the target's environment to verify the package source, lock and installed versions. Shared system changes require their own approval.
- **Releases** compares the current deployment with running sessions. Open deployment history for this target to inspect retained versions and preview a rollback.

Opening a section or viewing a diff does not authorize a write. Confirm the intended host, environment and changes in VS Code. Preview again after a target change or reconnection. A deployment rollback leaves local files, the local lock and existing processes in place.

For a local test, build the VSIX in the source checkout and run `npm run vscode:processes` on Ubuntu. It exercises real processes and Python `pdb` over temporary loopback SSH with standalone diagnostics in two projects imported for the test. See [remote terminals and processes](https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/processes.md) for prerequisites and limitations.

The following sections cover the v1 example workflow.

## Connect to a remote device

1. Open a trusted workspace and choose **JetAnvil: Open YOLOv8 Example**. Select **Target → Connect via SSH** and enter a known OpenSSH alias or `[user@]host[:port]`. The Linux extension host needs `/usr/bin/ssh`. The target needs a Linux account with `/usr/bin/python3` 3.10 or later. The bundled Runner runs in memory during the session.
2. Use a public key or an agent and a previously verified host key. Verify the fingerprint through a trusted channel before adding a new host to known_hosts. JetAnvil rejects unknown target keys and disables password prompts, agent forwarding and automatic port forwards on the target connection. Connections are direct by default. To use a single SSH gateway, set `"jetanvil.ssh.jumpHosts": { "orin-lab": "lab-gateway" }` in VS Code User Settings and connect to `orin-lab`. Match the exact destination, including an explicit username or port. Configure both aliases in your trusted SSH config, with independent host key checks and non-interactive authentication for the gateway. Optional **User** settings are `jetanvil.ssh.defaultHost` and `jetanvil.ssh.configFile` (absolute path to a trusted configuration). JetAnvil remembers the last successful endpoint in workspace state. Reconnect is manual.
3. In **Device**, inspect **SSH host** for actual measurements or **Orin Nano 8GB sample** for **Simulated over SSH**. The sample starts with 39 release packages installed. Development needs 6 more. Release needs 0 more. Switch environments under **Environment match**, then select **Inspect dependencies**.
4. **Check status** compares the configuration digest without uploading the configuration. **Prepare workspace** or **Update workspace** writes the effective configuration, including model path, and a manifest under `~/.jetanvil/workspaces/<project-key>/<environment>/` on the selected SSH host. This is a real write even with the sample. Preparing a workspace uploads no project files. Artifact sync is a separate action. Review the selected host, environment and configuration first.
5. **Disconnect** ends the session. **Reconnect** and inspect again to check both workspaces. If a write is interrupted, check its status before retrying. A **Ready** workspace confirms configuration integrity only. Deployment and inference require separate actions. The v1 workflow does not install packages.

When VS Code Remote SSH already hosts the extension on the target, **Local host** inspects that machine. **Connect via SSH** starts a separate connection from the extension host.

## Sync artifacts

1. After **Prepare workspace**, open **Device → Artifact sync**. To try the workflow with placeholder bytes, use the built-in example and **Orin Nano 8GB sample**. **Demo files** cannot run inference. For your own files, open the project folder containing `jetanvil.yaml`. Even with a simulated device, synchronization writes the listed files to the connected SSH host.
2. For **orin-nano-dev**, review the ONNX model from `model.path` and the application at `bin/yolov8-onnx`. For **orin-nano-release**, review the application and `engines/yolov8.engine`. **Choose file** selects a different file within the project for that environment. File choices stay in memory. Changing the project or YAML resets them.
3. Click **Preview Changes**. JetAnvil compares actual SHA-256 digests and sizes with the remote workspace. This sends metadata only. Expand **SHA-256** to inspect the expected digest. Review the destination, filenames and upload size.
4. Click **Sync artifacts** to transfer missing or changed files. Each changed file is sent in full, in chunks up to 256 KiB. **Cancel** stops the operation. The Runner verifies all selected files before publishing `inputs/artifacts.json`. Unchanged files are reused. **Up to date** describes the last verification. Preview again after a file change, a disconnect or an interrupted transfer.
5. **Staging only** means the target and dependencies pass but the existing engine still needs a compatibility check. A successful transfer establishes byte integrity only. It never marks an engine compatible, records a deployment or runs an uploaded application.

Select nonempty regular files up to 8 GiB each, outside hidden folders and without links. Both hosts need Linux with `/proc/self/fd`. The remote filesystem must support hard links. When `O_TMPFILE` is unavailable, JetAnvil uses private, randomly named staging files and removes them after publication, cancellation or normal disconnect. An abrupt process kill can leave a hidden pending file. Verified objects remain under `inputs/objects/<sha256>` in each remote workspace. Old objects are retained for reuse. This release supports project-to-device file sync only.

## Build and reuse a remote engine

1. In **orin-nano-dev**, prepare the workspace and sync the ONNX model and application. Open **Device → Remote engine**. With **Orin Nano 8GB sample**, select **Simulate build**. The Runner writes a placeholder to the SSH host. This works on Ubuntu without TensorRT. **Project Tasks → Build** still opens a preview.
2. For a real build, open your own trusted project, inspect **SSH host** on a matching Jetson and check the build dependencies. Use a trusted, self-contained ONNX file with no custom plugins. **Build FP16 engine** requires a registered `trtexec` with matching file evidence and no pending installs. Check the host and ONNX SHA-256 before confirming **Build Engine**. There is no automatic fallback to simulation.
3. Follow the log or select **Open Output**. Use **Cancel** to stop a running job. On success, expand **Engine details** for the fingerprint and SHA-256. Repeat with unchanged inputs to see **Cache hit**. After changing only the application, sync again and repeat the build to update the receipt without recompiling.
4. In the same session, switch to **orin-nano-release** and prepare its workspace. **Reuse engine** verifies the parent build and copies its engine to the release workspace on the same host. No local engine file or release upload is required. After a reconnect, inspect the device, preview the development inputs and run the development build again to revalidate the remote cache.
5. For an independently supplied release engine, sync it with the application and use **Verify digest**. This checks the uploaded file independently of the development build. Neither action runs inference or confirms runtime compatibility.

For the Orin Nano Super profile, use a local copy of the v1 YOLOv8 project with `jetpack: "7.2.2"` and `l4t: "39.2.2"`. Supply the ARM64 executable and a trusted ONNX model. TensorRT 11 uses `/usr/bin/trtexec --skipInference`. The matching Python parser must find FP16 convolution or matrix multiplication, no such layer with other compute tensor types, and FP32 input and output. A plain FP32 graph fails this check. The repository provides `examples/yolov8-tensorrt/native/prepare_yolov8n.py` for one specific export. No model weights or engines are included.

TensorRT 10 retains `/usr/src/tensorrt/bin/trtexec --fp16 --skipInference`. Both paths keep verified output in `build/<sha256>.engine` with a receipt at `build/engine.json`. Simulation and native receipts are separate by mode. A native job is limited to 30 minutes. Only use trusted models and devices. Building and reusing engines do not execute the uploaded application.

## Deploy and verify inference

After an engine build, reuse or digest check, open **Device → Remote deployment**. The same commands are available in **Target**. With **Orin Nano 8GB sample**, the Runner writes real workspace files, uses a fixed test process and reports simulated inference timings. It never executes the uploaded application in simulation.

1. **Check compatibility** binds the result to one application, engine and target. A native check **executes the uploaded application** to load the engine. Confirm the host, environment and both digests. Use only trusted files. The application runs with your SSH account permissions.
2. **Deploy application** copies and verifies both files before activating the pair. **Reuse engine** selects the parent application too. To deploy a separate release pair, sync the application and external engine, then select **Verify digest** first.
3. Select an input. **Run inference** processes an image or a synthetic frame. For a video file, choose **Run video**. For a live source, choose **Start stream**. Follow the live log, use **Cancel** to stop, or select **Open Output**. Each run has an ID, detection count, latency and SHA-256 of the result record.
4. **Verify result** reads the active files and latest remote record again. **Result verified** confirms integrity and agreement with the run. This is a functional check. It cannot measure model accuracy or production throughput.

The bundled example uses static YOLOv8 input [1, 3, 640, 640]. Native execution requires a Linux ARM64 ELF application implementing JetAnvil's application protocol (v1 for checks and synthetic frames, v2 for images, v3 for video and live capture), verified runtime providers and an executable workspace filesystem. See `examples/yolov8-tensorrt/native/main.cpp` and `docs/vscode/deployment.md` in the source repository. Reconnects, refreshed observations, artifact changes and environment switches clear the candidate. Select and check the pair again before running.

## Monitor a live camera or RTSP stream

1. After deployment, select **Sample stream** to generate a moving FFmpeg test pattern on the SSH host. With **Camera or RTSP**, select **USB camera** (V4L2 device number), **CSI camera** (Jetson Argus sensor ID), or **RTSP stream** (for example, `rtsp://camera.local:8554/live`). The SSH host needs `/usr/bin/ffmpeg` for USB, RTSP and the test pattern. CSI needs `/usr/bin/gst-launch-1.0` and Jetson Argus plugins.
2. Use **Target FPS → Change** before starting to set an upper limit of 1–30 FPS. Choose **Start stream**. Confirm the SSH host and source before opening a camera, even in simulation. The camera link uses unencrypted RTSP over TCP. Use a trusted network and a URL without secrets, credentials, queries or fragments. The decoder on the host can expose its arguments to other processes.
3. Preview frames return to this window over SSH. Slow processing skips older frames. **Frame age on host** excludes SSH delivery. **End-to-end FPS** measures results arriving at the extension. Capture retries up to three times after signal loss. A lost SSH session requires manual reconnection. Simulated detections and latency are scripted even with a real camera.
4. After the first frame, choose **Stop & save** to finish the current frame, then **Verify result** to recheck the receipt without opening the source again. The receipt contains a summary and digests. It stores no URL or recording. **Cancel & discard** ends capture without a completed result. Save before the 30-minute timeout. At 100,000 frames the controller finishes automatically.

For a local Ubuntu demo without hardware, run `npm run vscode:live` from a built checkout. See `docs/vscode/live.md` for the prerequisites and both environments.

## Run a video and monitor the SSH host

1. After deployment, select **Sample video** to preview the 17-frame pan across the bundled CC0 coffee photo. **Choose video** opens a local MP4, M4V, MOV, MKV, WebM or AVI on the Linux workspace host. That machine needs `/usr/bin/ffprobe` and `/usr/bin/ffmpeg`. Choose a regular file up to 2 GiB, 16,777,216 pixels per frame, 100,000 frames and 30 minutes.
2. **Run video** sends the file digest and each decoded frame as padded 640 × 640 RGB over SSH. The original container, audio and path stay on the workspace host. A custom clip requires confirmation even in simulation. Use **Cancel video** to stop. A canceled run has no completed result.
3. Watch the current frame, labels, confidence scores and trends. **End-to-end FPS** measures the arrival rate of results, including decoding, pacing, SSH and inference. Frames run in order and playback may lag behind the source. **SSH host telemetry** shows available GPU load, system memory and a named temperature sensor. Missing measurements appear as **Unavailable**. Simulation uses moving demo boxes and fixed latency on any clip. Telemetry always comes from the connected host.
4. On completion, **Verify result** checks the active deployment, source digest and remote receipt without resending frames. To try release, switch to **orin-nano-release**, prepare its workspace, select **Reuse engine**, check compatibility, deploy and select the video again.

For real inference rebuild and sync the current ARM64 sample. Its `--video` mode reuses one TensorRT context and CUDA stream for all frames. A job can run for up to 30 minutes including transfer. See `docs/vscode/video.md` in the source repository.

## Inspect image results

1. In **Device → Remote deployment**, select **Use sample** for the bundled coffee photo, or **Choose image** for a single JPEG or PNG up to 16 MiB and 16,777,216 pixels. Image input requires `/usr/bin/python3` with `python3-pil` on the Linux extension host. With VS Code Remote SSH this is the workspace machine.
2. Preview the image before running. **Run inference** sends the displayed snapshot as a padded 640 × 640 RGB frame to the SSH host. A custom image requires confirmation even in simulation. The original file, path and metadata stay on the extension host. **Clear** returns to the synthetic frame. Changing images keeps the deployment and discards the previous run.
3. On the result, select a box or matching class row. Adjust **Minimum confidence** to filter visible boxes locally. **Verify result** rechecks the image digest, boxes, timing samples and deployment record without sending the frame again.
4. Image mode uses one warm-up and five timed iterations of the same frame. The native sample measures input upload, execution and output retrieval. P95 is the highest of those five times. Estimated FPS is 1,000 divided by mean latency in milliseconds. Simulation always returns fixed cup and spoon boxes and example timings, including on custom images.

For actual detections, rebuild the ARM64 sample from `examples/yolov8-tensorrt/native/main.cpp`, sync it and use **SSH host** on a matching Jetson. The model must expose the static COCO detection tensor [1, 84, 8400]. See `docs/vscode/images.md` for the application protocol and the image processing steps.

The bundled coffee photograph is by Rachel Michetti, published under CC0 via [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee).

## Inspect a local device

1. Choose **JetAnvil: Open YOLOv8 Example**, open **Device** and click **Discover devices**. Device inspection requires Linux with Python 3.10 or newer at `/usr/bin/python3`. A connected Jetson is optional.
2. Choose **Inspect** on **Local host** to read the VS Code workspace host. In Remote SSH this is the remote machine. The Runner reads Linux system information, installed packages and selected Provider files. It does not scan the network or execute project code. An amd64 workstation will be blocked for the arm64 project. Restricted Mode hides the local host.
3. Inspect **Orin Nano 8GB sample** for a simulated matching target. Compare both environments in **Environment match**. Select an environment, then **Inspect dependencies** for its full package plan. Expand **Capability evidence** to compare library paths, versions and SHA-256 digests.
4. Use **Refresh** to capture a new snapshot. Changing the selected environment reuses the same snapshot. **Cancel** stops the probe. Observations stay in memory and cannot initiate a deployment. Use **Change input** to switch back to a rehearsal scenario.

The optional `python3-apt` adapter compares local arm64 versions and virtual packages outside the bundled snapshot. Missing facts can block resolution. File evidence alone cannot establish model or Engine compatibility. Only the unchanged simulated example assumes a compatible Engine.

## Try a local rehearsal

1. Open the Command Palette and choose **JetAnvil: Open YOLOv8 Example**. The initial scenario assumes the release packages are already installed. The development plan adds 6 packages and reuses 39.
2. Select a task in **Project Tasks** to preview its prerequisites. Choose **Run Local Rehearsal** to start. **Show Execution Log** opens the live output. Use **Cancel Rehearsal** to stop an active run.
3. Switch to **orin-nano-release**. This environment reuses a compatible engine and omits Build. Preview Deploy, then rehearse it to compare the two task sequences.
4. Choose **Repeat deployment** to inspect skipped work. Choose **Model changed** to see the development rebuild and the release environment's engine compatibility check.
5. In **Inspect**, review the dependencies or jump from **Configuration Sources** to the declaration in jetanvil.yaml.

Local rehearsals launch bundled processes in a temporary directory on the VS Code workspace host. They use simulated package and artifact data. The extension leaves installed packages and project files unchanged. Rehearsal tasks run locally and do not compile a TensorRT engine or run inference.

## Open your own project

Open a folder containing jetanvil.yaml. If it contains multiple projects, use **JetAnvil: Select Project Configuration**. The preview includes unsaved YAML edits. JetAnvil remembers your selected environment in workspace state.

**JetAnvil: Select Simulation or Import Inventory** lets you choose the input for a preview. Only simulated scenarios can run a local rehearsal. In Restricted Mode, the built-in example can run independently of workspace files. Rehearsing your own project and importing files require a trusted workspace.

For a device-specific preview, import a device inventory. Reopen the input selector to add artifact digests, success receipts or Debian package facts for that environment. Imported snapshots stay in memory. Import them again after changing the project or its YAML.

Extension ID · `jetanvil.jetanvil`

## License

JetAnvil is distributed under the MIT License. The VSIX includes the license and `dist/THIRD_PARTY_NOTICES.txt` for bundled dependencies and sample media.
