# Progress report

[简体中文](progress.md) · [Back to README](../README.md) · [User guide](guide.en.md) · [Development](development.en.md)

Updated 2027-01-01. The current version is **0.2.60**. **9 of 12** main roadmap milestones have shipped.

| Status | Scope |
| --- | --- |
| Shipped | P2.25–P2.33, from background services to Web application access, plus automated tests, packages and offline Python and C++ dashboard SDKs |
| Planned | P2.34 container deployment, P2.35 universal AI runtime, P2.36 stability and release preparation |
| Not verified yet | Full applications, cameras, serial devices, control paths and remote power cycling |

**Python visualization** passed [synthetic two-project tests](../examples/visualization/README.md) on Ubuntu. Isolated VS Code and loopback SSH covered deployment, port ownership and independent shutdown. Separate process tests covered AVI playback, history and confirmed display gain. Dashboards now show project names and device ports, accept NumPy real scalars and remember chart choices in the tab.

## Roadmap

From VS Code you can already deploy, run and debug Python and C++ projects on one Jetson. One confirmation installs the packages of a Python project on a new device and starts it. After an edit, one confirmation updates and restarts the program. You can open its Web pages and roll back at any time. The next steps are ordered by how much they help daily work. The order may change with feedback.

| Order | Step | Result |
| --- | --- | --- |
| 1 | **P2.34 container deployment** | Docker and Compose isolate conflicting system dependencies, with GPU support on Jetson |
| 2 | **P2.35 universal AI runtime** | More model formats and inference backends besides YOLOv8 and TensorRT. Dependency data starts with JetPack 7.2.2 |
| 3 | **P2.36 stability and release preparation** | Long runs, automatic cleanup of old releases and a setup wizard |

An open trial (Alpha) will follow. The date is not set yet.

## Recent versions

**0.2.60 · Check dependencies before the first build**

- For a new project that needs a device check, JetAnvil now suggests **Check for Jetson** before the first build. You can review the ROS 2 distribution before compiling. Manual builds remain available.
- When a ROS 2 Python project already supplies PyYAML or NumPy, the next check no longer asks you to add it again. This includes direct and transitive dependencies.

**0.2.59 · Python nodes of ROS 2 see their own packages**

- A Python node with `runtime.type: ros2` always started with the system Python and never saw the packages that JetAnvil had installed. A node that uses `pyserial`, for example, still exited at once. It now starts with an environment of its project and sees the ROS 2 of the system as well. C++ nodes start as before.
- If the system has NumPy, this environment does not go beyond its major version by default, so OpenCV and cv_bridge from apt can still be imported.
- Environments, locks and releases from before start as they did. The review says that the node does not use the packages of the project, and where to update them. If packages are missing and there is no network, **Start Without Them** uses only what the device has.
- After a rollback, for **Start deployed** and for background services, the device looks at the program of that release to choose the interpreter, and not at the sources as they are now.
- Imports and the Jetson check no longer take the `setuptools` of the ROS 2 package template for a package to install. Without other Python packages, such a project can now be rolled back by default. See the [guide](guide.en.md#configure-an-application-entry-point).
- Version 0.2.58 and earlier cannot read such a lock or manage a project that was deployed with it. Before you go back to one of them, roll the project back to an earlier release or uninstall it with the new version, and restore the earlier `jetanvil.lock`. After a rollback the old version can start the project but not uninstall it, because the new environments stay on the device. Use 0.2.59 or later to remove them.

**0.2.58 · C++ dashboards on Jetson**

- The extension includes both SDKs and the linked workspace fixes from 0.2.57. If an edit arrives through a workspace link during SDK confirmation, the extension stops before copying files.
- Core and Runner recognize the literal Ubuntu package `g++` in target builds. Other action suffixes remain blocked. The [C++ example](../examples/visualization/README.md) also needs `cmake` and `libjsoncpp-dev`.
- An isolated VS Code 1.151.1 installation built and deployed both examples on an Orin Nano Super running Ubuntu 24.04.5 ARM64. Both native processes served their own pages over SSH. A second comparison needed no uploads.
- The integrated browser displayed the 480 × 270 synthetic image and chart. Applying gain 0.25 changed the decoded image. UDP frame numbers advanced, and the receiver stayed online when replay stopped. Both temporary deployments were removed and their ports released. This test used synthetic data, without the production applications or a camera.

**0.2.57 · Linked workspaces**

This independent build starts from 0.2.53. Opening a workspace through a symbolic link could run the previous deployment even after a save. File comparisons, Run and Debug now identify a source by its real local path and use the editor path for navigation. Two conflicting unsaved buffers block automatic saving.

**0.2.56 · Development preview on the C++ branch**

- The [C++17 dashboard](../cpp/visualization/README.md) serves numeric history, images and application-confirmed display controls inside the process. JsonCpp is a private dependency. Build checks and launch checks report missing libraries.
- [Add Visualization SDK](guide.en.md#add-a-dashboard-offline) copies the C++ or Python sources from the extension. Check for Jetson distinguishes local gaps from excluded inputs.
- Ubuntu tests used an isolated VS Code installation, loopback SSH and the [synthetic two-project example](../examples/visualization/README.md). Jetson testing followed in 0.2.58.

**0.2.53 · Python dashboards over SSH**

- Copy the [Python SDK](../python/visualization/README.md) next to your entry script. Publish a live image and numeric samples. The [two-project example](../examples/visualization/README.md) works without a camera.
- Each page identifies the project and device port. Use **History** to compare up to four streams. Hover over a value to see its full precision.
- A regular **Run** can grant control when you explicitly open the verified home page from **Sessions**. Automatic opens stay read only. Slow changes report their result without being resent.
- Uninstalling right after deployment now waits for the background debugger check to finish, avoiding a false warning that the project is in use.
- You can finish choosing a project, Python interpreter or environment, or entering an SSH host, even if a comparison finishes or a program exits. If the project was reloaded meanwhile, JetAnvil explains why you need to choose again and remembers the Python choice for the original project.
- If a Web service starts listening during the first startup check, JetAnvil checks ownership again before sending an HTTP request.

**0.2.52 · Install, deploy and start with one confirmation**

- Once the result of the Jetson check is saved, **Set Up and Run…** asks once. Then it installs the Python packages on the device, deploys the project and starts it. The confirmation shows the packages, the download size and whether the space is enough. You can also change the arguments there.
- The exact version of every package is known before you confirm, so you see what gets installed. The device no longer downloads everything once just to find out.
- The device downloads and checks the packages one by one. After a lost connection or a cancel, the next try keeps what is already there. Then the device imports the packages that your code uses. If an installation or an import fails, nothing is deployed and the old program keeps running.
- A connection that breaks halfway never leaves half a deployment behind. Reconnect and go on. If VS Code closed unexpectedly, or the deployment was being submitted, the check page asks you to verify and finish it, or to clear it and start again. The steps are in the [user guide](guide.en.md#set-up-and-run-with-one-confirmation).
- Before the first deployment, the status bar and the side bar suggest this step too. After a reconnect they suggest another check first, so that nothing is downloaded twice.
- When the dependencies did not change, using the button again only checks the environment.

**0.2.51 · A program can write files and still start again and roll back**

- After a program has written logs, recordings, calibration files or a database into its own folder, the same release starts again, rolls back and can be marked stable. Before, it had to be deployed once more, and a background service could not restart at all.
- New code, executables, links and files without a suffix still count as changes. Deployed files are checked one by one as before. See [files that a program writes](vscode/processes.md#程序写出的文件).
- Programs can use `spawn` and `forkserver` from multiprocessing and start scripts beside them through `__file__`. This also works when `run.sh` starts Python.
- Python started from Run, a background service or the project shell no longer leaves `__pycache__` in the release.
- A log that the old program creates during an upload no longer makes the deployment fail.
- Fixed: after saving `jetanvil.yaml`, a late file notification could cancel a running check or installation.
- Every push to `main` runs the test suite. The release workflow publishes the VSIX and checksum to [Releases](https://github.com/AMwhisper/JetAnvil/releases) after the checks pass.
- Background services installed earlier need one update to use the new rules: **Stop service → Update service → Start service**.

**0.2.50 · A more accurate Jetson check, and imports that can start**

- The Jetson check recognizes the Python packages that the device has by itself, and modules from an archive inside the project. A project that runs on the device without a list is no longer reported as incomplete.
- It now covers ROS 2. If the device has another distribution, the saved result names it, turns it on for the program and adds the PyYAML and NumPy that ROS 2 needs. Modules that the device lacks are listed. For a message package of your own, the check says that it has to be built on the device and where its source is.
- When the chosen environment lacks a module, the page names the environments of your computer that have it. If there is none, the dependency list comes first.
- **Import Existing Projects** ticks the open folder and asks which file starts the project. The question stays on screen while you read the configuration.
- After you save the result, packages install from PyPI. A source that you chose earlier stays.
- After an uninstall, the check is suggested again. **Open Jetson Check** returns to the next step when its page is already open.
- Projects with large dependencies such as PyTorch start faster. As long as the environment is unchanged, its gigabytes are not read again before every start.
- An upload shows its overall progress instead of counting each file again.

**0.2.49 · Jetson check**

- New: **Check for Jetson**. Before the first deployment it compares the project on your computer with the device. It lists the packages that install as they are, those that your list misses, SDKs to install by hand, and libraries and instructions that only x86 has. It only reads, and installs and uploads nothing.
- Versions stay the same as on your computer. If the ARM64 package of a version has no GPU support or does not exist, a suitable version takes its place with the reason beside it.
- A project without a dependency list can get a `requirements.txt` from the Python environment that runs it. You see the file before it is written.
- The result can be saved to `jetanvil.yaml`, with the versions for the device and the steps for an SDK. Your source and your existing list stay as they are.
- Installing Python packages may now take 30 minutes instead of 5, which is enough for PyTorch with CUDA.
- Fixed: a few minutes after a change to `jetanvil.yaml`, a running installation or deployment could be canceled.

**0.2.48 · One-step run and arguments**

- After an edit, one confirmation deploys and starts the program. The old program stops only after the new files are verified, and an upload can be canceled. The first deployment, package installations, builds on the device and deletions still ask on their own.
- Files are compared after you save, switch projects or connect. This only reads, uploads nothing and can be turned off in Settings.
- **Run with Arguments…** and **Debug with Arguments…** are new, and a start review lets you edit the arguments too. Lists you use often can be saved in `jetanvil.yaml` as presets. A restart keeps the arguments in use.
- If a program ends with an error right after its start, JetAnvil shows the exit code and the last line of output. Open the source line that failed, or return to the last release that worked with one click.
- The run icon in the editor follows the state and stays while the program runs. The arrow beside it offers other ways to start. The debugger can take the place of a running program.
- Terminals, Web pages and debuggers on one device share a single SSH login, and opening one sends only a third as much data as before. While programs are running, canceling an upload no longer disconnects SSH.
- Unsaved files of the project are saved before a start, as in VS Code.

**0.2.47 · Reliable confirmations**

- A confirmed action runs even if another program exits or pauses while the review is open. Earlier versions could drop it.
- If project files or the connection change during a review, JetAnvil says that nothing was done and asks you to choose the action again.
- Disconnecting needs no second look when a listed program has ended in the meantime.

**0.2.46 · Shortcut prefix**

- Shortcuts now begin with Ctrl+Alt+W on every system. Code Runner and LaTeX Workshop already use the earlier Ctrl+Alt+J.
- The quickstart page reuses its connection. Through a bastion, each refresh took about 0.13 seconds instead of 2.4.

**0.2.45 · Interface cleanup**

- The sidebar, the status bar and the top of **Release Review** always suggest the same next step.
- The Web pages of a program are listed in **Sessions**. **Remote Terminal** in **Device** shows whether it is open.
- Reviews for deploy, run and restart name the project, device and versions first. Files and paths follow.
- Both workspace pages lost duplicate buttons and fixed explanations. Status text is easier to read in light themes.
- **Files** loads on its own. While a program is paused at a breakpoint, the page explains why its Web page does not answer.
- Opening the same Web page again reuses its tab instead of adding another one.
- Release numbers and folders are readable in the high contrast light theme.
- A getting started walkthrough and a set of shortcuts are new.
- The README is now an illustrated guide. Detailed steps moved to the [user guide](guide.en.md), and the [quickstart example](../examples/quickstart/jetanvil.workspace.yaml) lets you follow along.

**0.2.44 · Field trial fixes**

- The device terminal has its own row, and every command has one name and icon.
- The run icon is a display with a small triangle, so it no longer looks like the local ▷.
- Ordinary projects no longer show a yellow Needs review notice.
- Comparing and browsing remote files works on devices whose root filesystem is overlayfs.

## Milestones and extension versions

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
| P2.33 follow-up | Interface Cleanup | One next step everywhere, Web pages below their session, reviews that name the change, leaner workspace pages, shortcuts and a walkthrough | 0.2.45–0.2.47 |
| P2.33 follow-up | One-Step Run | Automatic file comparison, one confirmation for deploy and start, arguments with presets, an explanation and a way back after a failed start, one shared SSH login | 0.2.48 |
| P2.33 follow-up | Jetson Check | Read-only comparison of dependencies and compiled files before the first deployment, a comparison of ROS 2 distributions, a draft of the dependency list, a record of SDKs installed by hand | 0.2.49–0.2.50 |
| P2.33 follow-up | Automated Tests & Releases | Every push to `main` runs [all tests](development.en.md#automated-tests-and-releases), including the Runner tests on ARM64 and the window suites with the packaged extension. The release workflow uploads the VSIX to [Releases](https://github.com/AMwhisper/JetAnvil/releases) | from 0.2.51 |
| P2.33 follow-up | Runtime Output & Worker Processes | Releases that hold logs and data start again and roll back. Every start method of multiprocessing works | 0.2.51 |
| P2.33 follow-up | One-Step Setup | After the check, one confirmation installs the Python packages, deploys and starts. An interrupted setup can be picked up again | 0.2.52 |
| P2.33 follow-up | Python Visualization | Live previews, numeric history and optional display controls over the project’s existing Web forward | 0.2.53 |
| P2.34 | Container Deployment | Docker, Compose and container isolation. Current deployments run natively and support Python virtual environments | Planned |
| P2.35 | Universal AI Runtime | Extend the YOLOv8 ONNX and TensorRT workflow to other model types and inference backends | Planned |
| P2.36 | Stability & Release Preparation | Reliability, resource cleanup, setup wizard and release preparation | Planned |

The 9/12 count excludes follow-up releases. Extension versions follow release order, so they run ahead of the roadmap numbers. Versions [0.2.26](vscode/orchestration.md) and [0.2.27](vscode/diagnostics.md) introduced service ordering and application health checks. Version 0.2.34 delivered workspace orchestration. Versions 0.2.35–0.2.41 built on that milestone.

P2.33 covers existing Web services. An embedded remote desktop is out of scope. The [Python SDK](../python/visualization/README.md) supports images and interaction. The C++ interface is on the [roadmap](#roadmap).

## Validation coverage

| Platform and version | Verified | Still to verify |
| --- | --- | --- |
| [Orin Nano Super, 0.2.50](guide.en.md#your-own-project) | The same device through a bastion. With everyday settings, extensions and window size, and only with mouse and keyboard, a copy of Autoaim_2026 went from import to a running program without a change to its code. The check took 2.3 seconds and saw Jazzy on the device and Humble on the computer. Installing 68 packages from PyPI took 276 seconds. In that environment `rclpy` sends and receives messages, and NumPy 2.2.6 handles messages with arrays. Uploading 248.5 MiB took about 200 seconds. The program ran an ONNX model on the CPU for 17 frames of a recorded video and ended normally. With PyTorch installed, a start takes about 7 seconds instead of 28 | Cameras, serial devices and the main loop of the application. Custom ROS 2 messages were not built on the device. JetPack 6 is untested |
| [Orin Nano Super, 0.2.49](guide.en.md#check-whether-a-project-can-run-on-jetson) | The same device through a bastion. The check of a copy of Autoaim_2026 took 2.5 seconds the first time. It found `torch` missing in the list and a camera SDK that is not on PyPI, and left the files and system packages of the device unchanged. Installing the result from PyPI took 259 seconds and gave the same 64 packages that the check had announced. PyTorch 2.16.0 computes the same on the GPU as on the CPU. A C++ sample showed an x86 library and AVX instructions. The test environment was removed | No application was started and no camera SDK was installed. JetPack 6 is untested |
| [Orin Nano Super, 0.2.48](../README.md#illustrated-guide) | The same device through a bastion, with new project IDs, folders and ports. The [quickstart example](../examples/quickstart/jetanvil.workspace.yaml) followed the README from connecting to rollback, including one confirmation to deploy and restart, other arguments, breakpoints and files. When a program failed right after its start, the message pointed to the line that failed, and one click returned to the last release that worked. After an upload was canceled on the way, the running program and the connection stayed. Video replay copies of Autoaim_2026 and comm_node passed deployment, launch, a one-file update, restart, rollback and uninstall. Both ends verified 170 frames, and two Python projects paused at breakpoints together. C++ programs were built on the device. After **System Packages** installed LLDB 18, one paused together with a Python program. A changed C++ source was built again and then deployed and debugged with one confirmation, and C++ also started with arguments and restarted from a breakpoint. Programs and the shared login were unchanged after five idle minutes. A new channel opened in 0.3 seconds instead of 2.5. After the shared login or every SSH process of the window was killed, the device ended the programs and released the port, and the deployments were intact after reconnecting. Files, links and the package list on the device matched the earlier state afterwards | Full applications, cameras, serial devices, control paths and remote power cycling |
| [Orin Nano Super, 0.2.46](../README.md#illustrated-guide) | The same device through a bastion. The [quickstart example](../examples/quickstart/jetanvil.workspace.yaml), with new project IDs and another port, followed the README from connecting to rollback, including breakpoints, comparison and files. Video replay copies of Autoaim_2026 and comm_node passed deployment, launch, a one-file update, restart, rollback and uninstall. Both ends verified 170 frames, and two Python projects paused at breakpoints together. C++ programs were built on the device. After **System Packages** installed LLDB 18, one paused together with a Python program, and stepping, variables, the call stack, conditional breakpoints and the exit code were correct. After every SSH process of the window was killed, the window showed the loss within 0.2 seconds. The device ended the programs, released the port and kept the deployments for the next connection. An upload cut off halfway left no partial files and could be deployed again. The temporary projects and LLDB were removed afterwards, and files, links and the package list on the device matched the earlier state | Full applications, cameras, serial devices, control paths and remote power cycling |
| [Orin Nano Super, 0.2.45](vscode/explorer.md) | Repeated the 0.2.44 scenario on the same device. Preview, deployment, file comparison, browsing and transfers, the rollback comparison, the device login terminal and uninstall all passed. Existing deployments and the package list were unchanged. With the file list of a verified release remembered, opening four nested folders through the bastion took about 3 seconds instead of 18 to 20 | No project program was started in this round. Video, debugging and disconnect cleanup rely on the 0.2.43 results |
| [Orin Nano Super, 0.2.44](vscode/remote-files.md#0244-真机验证) | The same device, whose root filesystem is overlayfs. Checks in the installed extension covered **Compare**, browsing and downloading release files, uploading to `shared/` and reading it back, the rollback comparison and the device login terminal. SHA-256 matched before and after each transfer. The temporary project was uninstalled and existing deployments were unchanged | No project program was started in this round. Video, debugging and disconnect cleanup rely on the 0.2.43 results |
| [Orin Nano Super, 0.2.43](vscode/web-apps.md#hardware-validation) | Repeated after combining the new interface with Web access. One device ran four separate replay projects at once. First deployment, a one-file update, rollback, Run Deployed Release, cleanup after disconnecting and uninstall all passed. Two Python projects paused at breakpoints together and stepped or stopped independently. Video kept updating inside VS Code and the 85-frame digest matched. The device's 10 earlier deployments and package list were unchanged | Full applications, cameras, serial devices, control paths, C++ debugging on the device and remote power cycling |
| [Orin Nano Super, 0.2.42](vscode/web-apps.md) | Separate Web forwards for Autoaim_2026 and comm_node replay copies. Both pages returned HTTP 200. Three distinct 640×426 frames decoded and the first 85-frame digest matched. VS Code and Chrome opened the receipts page. Both ports could be rebound after stop | Full applications, camera, serial and control paths, power cycling |
| [Orin Nano Super, 0.2.41](guide.en.md#build-two-projects-on-jetson) | Installed Jazzy on Ubuntu 24.04 ARM64. Built the comm_node interface and a wheel for the Autoaim_2026 replay subset on the device. Separate environments used `packaging` 24.2 and 25.0. Both processes passed local message serialization and the 85-frame replay receipt check. Two Jazzy replay nodes then exchanged images and receipts on the device, and all 255 frames in three rounds matched | Full application dependencies, camera, serial and control paths |
| [Ubuntu workstation, 0.2.40](development.en.md#test-the-packaged-extension) | Installed the VSIX and deployed copies of Autoaim_2026 and comm_node over loopback SSH. Checked Git status and uninstall scope. Diagnostic programs exercised concurrent processes, breakpoints and rollback | Running and debugging both original applications together on one Jetson with camera and serial hardware |
| [Orin Nano Super, 0.2.34 baseline and compatibility build](vscode/orin-super-acceptance.md#0234-基线验收范围) | Incremental deployment, monitoring, SSH terminal, health checks and coordinated source rollback for the `clock` and `reader` services | Coordinated Python environment changes on hardware, startup at boot and recovery after power loss |
| [Orin Nano Super, 0.2.35](guide.en.md#run-yolov8n-on-orin-nano-super) | Built and reused a YOLOv8n engine with TensorRT 11. Both environments passed single-image inference. A separate test exercised a temporary systemd user session | Sustained video workloads, camera input and other inference backends |

## Acceptance record by version

See [test the packaged extension](development.en.md#test-the-packaged-extension) to run the window suites.

| Version | Checked | Not covered |
| --- | --- | --- |
| 0.2.60 | The patched build on an Orin Nano Super with ROS 2 Jazzy covered the initial check, project Python packages, a change of entry type, rollback and a temporary user service across SSH reconnection. The packaged extension has the same executable content. | cv_bridge, two-project replay, physical I/O and reboot |
| 0.2.59 | All window suites on the workstation. The ROS 2 suite now starts a Python node that needs a package of its own, before and after its versions are locked. In an isolated window, the unchanged comm_node went from the dependency check to a running node. Projects that 0.2.58 had saved and deployed started as before, used their packages after an update and rolled back. They had an isolated lock, a `system-site` lock and an environment without a lock, the last two with NumPy 2. A program that changed from C++ to Python under the same name also rolled back correctly. The choice of NumPy was checked with pip 22, 24 and 26 | Jetson hardware, ARM64, Jazzy, Python nodes as background services, cameras and serial devices |
| 0.2.58 | All tests on GitHub. See [recent versions](#recent-versions) for the build, deployment, dashboards and controls on an Orin Nano Super | Full application logic, cameras and long runs |
| 0.2.53 | All window suites passed on GitHub after the push. Seven VS Code suites on Ubuntu covered automatic read-only opening after setup, explicit control and a return to read-only after restart. The same VSIX ran video replay copies of Autoaim_2026 and comm_node over loopback SSH and on an Orin Nano Super. The integrated browser showed a 640×426 preview and switched from two charts to four and back. The application confirmed display gain changes from 1 to 1.25 and back. Both ends verified a fresh 85-frame digest after initial startup, an independent restart, manual startup after SSH reconnection, a single-file update and rollback. The Python lock stayed unchanged | Full application logic, model inference, camera and serial I/O, ROS 2 messaging, power cycling and long runs |
| 0.2.52 | Every window suite. `npm run vscode:check` now also covers the combined setup. A cancel after the review leaves the device, the lock file and the processes unchanged. A connection lost during the second package leaves no pending record, and the first package is used again after the reconnect. With a video preset it installs two packages, deploys, saves the lock and starts. After a source change it reuses the same environment. A background service that appears after the confirmation stops the setup, and the old program keeps running. Four more interruptions were simulated on a workstation: VS Code gone during the installation, a lost connection after the submission, a restart of the device after the release, and another release deployed in between. Each could be finished or cleared. For seven real dependency lists, the chosen packages match the ranking rules of pip. On an Orin Nano Super, video replay copies of Autoaim_2026 and comm_node ran together. All nine installed packages (about 44 MB) matched the lock. After an SSH disconnect and then a forced VS Code exit during downloads, the next attempts reused two and seven verified packages respectively. Neither interruption published files or wrote a lock. Updating one Autoaim script reused the same environment and left the comm_node process and port unchanged. Both projects agreed on an 85-frame digest before and after the update | A power cut, losing SSH during the deployment commit on hardware, multi-GB downloads, a camera or a serial device |
| 0.2.51 | Every window suite. After writing each of 22 common kinds of output, 16 start again, while code, links, executables and files without a suffix are refused. A release with logs passed starting again, rollback, stable marks and a service restart. `spawn`, `forkserver` and scripts beside the entry passed with a Python entry and a shell script entry. The two-project suites still pass when every file notification arrives 1.5 seconds late. On an Orin Nano Super, each of two video replay projects restarted, updated incrementally and rolled back independently. Each stage produced a fresh matching 85-frame receipt. Slow startup required another Web service check | Hardware tests of background service restarts, camera and serial I/O. `spawn` and `forkserver` under pdb, which plain `python3 -m pdb` does not support either |
| 0.2.50 | Every window suite. `npm run vscode:check` now also deploys and uninstalls, and the check is suggested again. The quick comparison of installed environments was tested case by case. Changed content with the same size and time of modification, an extra `__pycache__` and a damaged or redirected note all lead to a complete check | The import wizard has unit tests and a manual walkthrough, but no window suite. The device results are in the table above |
| 0.2.49 | Every window suite. The new `npm run vscode:check` walks through the adaptation check with a simulated Jetson. It also confirms that closing a saved `jetanvil.yaml` no longer reloads the project, which failed before the fix. The resolved versions match those of uv one by one, for 61 and 42 packages | conda and pyenv layouts of other computers. The device results are in the table above |
| 0.2.48 | Every window suite. The new `npm run vscode:run` checks that one confirmation deploys and starts, and that SSH stays connected after a canceled upload. The README steps ran from connecting to rollback against a real OpenSSH 8.9 server with only two logins in total. The same server was used to check the explanation and the way back after a failed start, edited arguments and saved presets. When only the shared login is killed, the programs started through it end at once and the main connection stays. After every SSH process was killed, the window showed the loss within 0.2 seconds, no program was left behind, and starts worked again after reconnecting. Quotes and backslashes in arguments matched bash on 4,000 random texts. The two-project video replay, two debuggers and all seven shortcuts passed again | The keys were not pressed on Windows or macOS. Device results are in the table above |
| 0.2.47 | Every window suite, with three new checks. A confirmed start runs when another program exits during the review. Saving the program under review stops the start and explains why. A disconnect goes ahead when a listed program has ended in the meantime. The first check fails on 0.2.46. The two-project replay, two debuggers, all six shortcuts and quickstart recovery after a lost connection passed again, all over loopback SSH | Not repeated on a device |
| 0.2.46 | Only the shortcuts changed. The program files are byte for byte the same as in 0.2.45. All six shortcuts in the README were pressed over loopback SSH in an isolated window next to Code Runner and LaTeX Workshop, and those extensions still answer Ctrl+Alt+J. Every window suite passed again | The keys were not pressed on Windows or macOS. Device results are in the table above |
| 0.2.45 | Every window suite. The public [quickstart example](../examples/quickstart/jetanvil.workspace.yaml) followed every README step in an isolated window: deploy, run, open the page, update, breakpoints, comparison, rollback and files. The pictures come from that scenario. The walkthrough, pages during a breakpoint and both high contrast themes were checked too. Video replay copies of Autoaim_2026 and comm_node passed the two-project and two-debugger scenarios over loopback SSH | No project program was started on the device. The quickstart example has not run on a Jetson yet |
| 0.2.44 | Every window suite. Menu names, the run icon and the device terminal were also checked with mouse clicks in an isolated window that had the Python extension and Code Runner installed. A Runner test mounts overlayfs in a user namespace to reproduce different device numbers for folders and files. It needs no administrator rights | No project program was started on the device |
| 0.2.43 | Every window suite, including concurrent Python and C++ debugging and the new `npm run vscode:web`. Video replay copies of Autoaim_2026 and comm_node ran the same scenario over loopback SSH and on a leased Orin Nano Super. The copies used new project UUIDs and were uninstalled afterwards | The full applications, cameras, serial devices and control paths |
| 0.2.40 | Copies of Autoaim_2026 and comm_node over loopback SSH. Four Git states, a commit that leaves earlier releases unchanged and a partial selection that cancels the uninstall. Full confirmation removed the remote comm_node directory and shortcut while preserving its local files and the Autoaim_2026 deployment. Diagnostic applications exercised concurrent sessions, breakpoints, stable marks and rollback. Separate Runner tests covered multiple environments, changed shared data, service references and interrupted removal | The original application entry points and a rented device |
| 0.2.39 | Loopback SSH with three and one numbered deployments of the two copies. Diagnostic applications exercised Git provenance, the read-only diff editor, stable marks across reconnects, rollback of source and its locked environment, and both canceling and confirming deletion | The original application entry points and Jetson hardware |
| 0.2.38 | Loopback SSH login requests and input before deployment, project Bash sessions, link repair, incremental deployment and rollback. Both project links in the offline replay workspace resolved to verified releases. After a Python breakpoint and step, both processes confirmed the same 85 frames | The test server used a fixed response for login requests |
| 0.2.37 | A separate offline video replay workspace over loopback SSH. The receiver kept running while the Python debugger stepped through the sender in the local editor. After resuming, both processes agreed on the SHA-256 receipt for all 85 frames. The workspace is not part of the bundled examples | Cameras, serial devices and inference models |

## Before you deploy

- Project v2 supports [Python, CMake and custom builds](vscode/builds.md) and [colcon](vscode/ros2.md) on the extension host or the ARM64 SSH device. Scripts run with the selected account’s permissions. The TensorRT example builds its engine on the device.
- The **[compatibility catalog](registry/compatibility.md)** lists 19 platform combinations. Check the device repositories, package candidates and version conflicts before installation. [APT](vscode/apt.md) adds missing packages only after confirmation.
- **[Native debugging](vscode/debug.md)** supports launching Python and C++ programs. Attaching by PID is unavailable.
- **[Workspace rollback](vscode/workspace-rollback.md)** requires retained releases and environments. It leaves system packages, shared files and databases unchanged.
- **[Files that a program writes](vscode/processes.md#程序写出的文件)** stay with the release that wrote them and are not carried over to the next one. Such a release cannot be deleted in JetAnvil, and its project cannot be uninstalled, until you move the files away.
