# JetAnvil

**English** · [简体中文](README.zh-CN.md) · [MIT License](LICENSE) · [![Tests](https://github.com/AMwhisper/JetAnvil/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AMwhisper/JetAnvil/actions/workflows/test.yml)

**Develop programs for NVIDIA Jetson from VS Code.** Your source stays on your workstation. JetAnvil deploys the changes over SSH, then helps you run, debug, open Web pages and roll back. One Jetson can hold several independent projects. Ordinary Python, C++ and ROS 2 projects work without an AI model.

![Projects and sessions on the left, source code and program output in the middle, a Web page served by the program on the device on the right](docs/images/page.png)

Branch preview **0.2.56** · Main **0.2.53** · [Features](#features) · [Install](#install) · [Illustrated guide](#illustrated-guide) · [Your own project](#your-own-project) · [User guide](docs/guide.en.md) · [Progress report](docs/progress.en.md)

## Features

| Feature | What you can do | Steps |
| --- | --- | --- |
| Jetson check and setup | Before the first deployment, compare the project on your computer with the device: which packages install with the same version, what your list misses and what you have to install by hand. The check only reads. After that, one confirmation installs the Python packages, deploys and starts the program | [Check](docs/guide.en.md#check-whether-a-project-can-run-on-jetson) · [Set up and run](docs/guide.en.md#set-up-and-run-with-one-confirmation) |
| Incremental deployment | Files are compared with the device after every save, and only changed ones are uploaded. After an edit, one confirmation deploys and restarts the program | [Deploy](docs/guide.en.md#publish-two-projects-to-the-same-ssh-host) |
| Releases and rollback | Every deployment has a number, a name and its Git state. Compare the differences and return to an earlier release that is still kept | [Deployed versions](docs/guide.en.md#restore-a-deployment) |
| Running and terminals | Run several programs at once, each in its own terminal. Choose other arguments for a start, and see the reason when one fails. A full login terminal for the device is separate | [Run](docs/guide.en.md#run-and-debug-projects-in-vs-code-terminals) · [Terminal](docs/guide.en.md#ssh-login-and-project-paths) |
| Breakpoints | Set breakpoints in local source and step through Python and C++ on the device | [Debug](docs/guide.en.md#debug-two-projects-in-the-editor) |
| Web pages | Open a page served by your program in VS Code or a browser. Ports are forwarded for you | [Web applications](docs/guide.en.md#access-a-web-application-on-the-device) |
| Visualization | Live images, charts and app-confirmed settings. The 0.2.56 preview includes both SDKs offline | [Python SDK](python/visualization/README.md) · [C++ SDK](cpp/visualization/README.md) |
| Several projects | See on one page which release each project has deployed and which one is running | [Compare](docs/guide.en.md#compare-projects-and-review-a-release) |
| Device and files | Watch CPU, GPU, memory, temperature and power. Browse, upload and download files | [Monitor](docs/guide.en.md#monitor-device-load-and-power) · [Files](docs/guide.en.md#browse-remote-files-and-forward-ports) |
| Builds | Build with Python wheels, CMake, colcon or your own command, on the workstation or on the Jetson | [Build](docs/guide.en.md#build-and-deploy-projects) · [On Jetson](docs/guide.en.md#build-two-projects-on-jetson) · [ROS 2](docs/guide.en.md#build-and-share-ros-2-interfaces) |
| Dependencies | Find version conflicts in JetPack, APT and Python. Each project has its own virtual environment that you can lock and roll back | [JetPack](docs/guide.en.md#check-jetpack-compatibility) · [APT](docs/guide.en.md#manage-shared-apt-packages) · [Python](docs/guide.en.md#isolate-python-dependencies) |
| Background services | Keep programs running after SSH disconnects and restart them after a crash. Start several services in order and roll them back together | [Service](docs/guide.en.md#run-a-background-service) · [Order](docs/guide.en.md#orchestrate-services-and-check-health) · [Joint rollback](docs/guide.en.md#roll-back-a-workspace) |
| AI inference | Build a TensorRT engine from ONNX and view YOLOv8 detections on images, video, cameras or RTSP | [YOLOv8n](docs/guide.en.md#run-yolov8n-on-orin-nano-super) · [Live stream](docs/guide.en.md#try-a-live-stream-on-the-workstation) |

The [user guide](docs/guide.en.md#what-works-today) has a more detailed list.

## Install

| Where | What you need |
| --- | --- |
| Workstation | Ubuntu, desktop VS Code 1.150 or later in the 1.x series, and an OpenSSH client |
| Device | A Jetson or another Linux host with `/usr/bin/python3` 3.10 or later that accepts a public key or SSH agent |

For the current source version, [build the VSIX](docs/development.en.md#build-from-source) and install it from the `dist` folder.

```sh
code --install-extension jetanvil-0.2.56.vsix
```

You can also choose **Extensions → … → Install from VSIX…** in VS Code. JetAnvil needs no installation on the device. For published versions, see [Releases](https://github.com/AMwhisper/JetAnvil/releases).

## Illustrated guide

These steps follow the bundled [quickstart example](examples/quickstart/jetanvil.workspace.yaml). It has two small programs. `board` serves a Web page. `worker` counts once a second and sends the number to `board`. Without a Jetson, use any Linux host you can reach over SSH. The device called `my-device` in the pictures is an Ubuntu host.

**If you are not sure what to do next, look at the left end of the status bar.** It always names the current project and its next step. Click the step to run it. JetAnvil asks before it writes to the device or starts a program.

### 1. Open the workspace and connect

<img src="docs/images/connect.png" width="308" alt="The JetAnvil sidebar before connecting, with a project row and Connect via SSH marked">

Open the `examples/quickstart` folder in VS Code and click the JetAnvil icon in the activity bar.

1. **Projects** lists both projects. The one with the target icon is active. Click the other row to switch.
2. Click **Connect via SSH** and enter an alias from `~/.ssh/config` or `user@host`. For a new device, log in once with `ssh` in a terminal first to check and save its host key.

### 2. Deploy and run

After connecting, JetAnvil compares the files by itself. This only reads and writes nothing. Select `board` and click **Deploy and Run** in the status bar.

<img src="docs/images/deploy.png" width="560" alt="The deployment prompt names the project and device and lists the files to upload">

The first deployment asks twice. Check the folder `~/JetAnvil/board` and the file list, then confirm the start. Switch to `worker` and do the same.

Programs run with the permissions of your SSH account, so only deploy code you trust.

### 3. Open the program's Web page

<img src="docs/images/running.png" width="308" alt="The sidebar with both projects running, with a project row, a Web page and Remote Terminal marked">

1. A project row shows its state and release.
2. The Web pages of a program are listed in **Sessions**. Click one to open it in VS Code. Approve the port forward the first time.
3. **Remote Terminal** opens a login terminal on the device, just like running `ssh` yourself.

### 4. Change the code and confirm once

In `worker.py`, change `count += 1` to `count += 10` and save. A **1** at the end of the project row means that one file waits to be deployed. Click the run icon at the top right of the editor, or **Deploy and Restart** in the status bar.

<img src="docs/images/restart.png" width="560" alt="The restart prompt with the rows for deploy and restart, arguments and compare marked">

1. Press Enter. JetAnvil uploads and verifies the file, stops the old program and starts the new one. The old program keeps running until the files are verified. Click the progress in the status bar to cancel.
2. The arguments of this start. Select the row to change them.
3. **Compare** shows the version on the device beside your local file.

The page keeps its address, and the number goes up in steps of 10. If a new program stops right after its start, JetAnvil shows the reason and offers one click back to the last release that worked.

To see the whole list first, right-click the project row and open [**Release Review**](docs/guide.en.md#compare-projects-and-review-a-release).

### 5. Start with other arguments

`worker` takes `--every` for the seconds between two numbers. Click the small arrow beside the run icon and choose **Run with Arguments…**.

<img src="docs/images/arguments.png" width="560" alt="The arguments box with the typed arguments and the preset called fast marked">

1. Edit the text. Put quotes around anything with spaces, as in a terminal. The star on the right saves it as a preset.
2. Or choose a preset. `fast` is written in `worker/jetanvil.yaml`, so Git can share it.

Choose `fast` and the number on the page changes faster. A restart keeps these arguments. After a stop, the next start returns to the project default.

### 6. Debug with breakpoints

Set a breakpoint on the line `count += 10`, press **Ctrl+Alt+W** and then **D**. The running `worker` ends and the debugger starts it again. If the device has no debugpy yet, click **Install debugpy** on the project row first.

![The program is paused at a breakpoint, with variables and the call stack on the left and the number on the page standing still](docs/images/debug.png)

While the program is paused, the number on the page stands still. Press F5 to continue or F10 to step. `board` keeps running the whole time.

### 7. Compare projects

Click the table icon in the **Projects** title bar to open **Compare Projects**.

<img src="docs/images/compare.png" width="830" alt="Compare Projects shows worker running #001 while #002 is deployed">

1. **Running** is the release that is running now.
2. **Deployed** is the release on the device. Here the new release of `worker` is deployed but not running yet. Restart to use it.
3. The tabs below show the session, releases, environment, files, logs and service of the selected project.

Looking at another project here never changes the active one.

### 8. Return to an earlier release

Open **Releases** and click **Preview rollback** on an earlier release to see the differences. If they look right, click **Roll back deployment**, then **Restart deployed** to restart the program. If no releases are listed, click **View history** first.

<img src="docs/images/rollback.png" width="830" alt="The rollback preview lists the files that would change">

### 9. View and transfer files

**Files** lists the current release on the device, and you can download from it. Keep long-lived data in **Shared files**. Updates and rollbacks never touch it.

<img src="docs/images/files.png" width="830" alt="The Files tab with the current release of board">

### Keyboard shortcuts

Press **Ctrl+Alt+W**, release it, then press:

| Key | Action |
| --- | --- |
| **N** | Run the next step |
| **R** | Run or restart the project |
| **A** | Run with other arguments |
| **D** | Debug with breakpoints |
| **W** | Open the program's Web page |
| **T** | Open the device terminal |
| **C** | Compare projects |

## Your own project

Open your project folder and run **JetAnvil: Import Existing Projects**. JetAnvil reads the source, asks which file starts the program and proposes a configuration. Nothing is written until you choose **Create File**. You can also write `jetanvil.yaml` in the project folder yourself:

```yaml
version: 2
project:
  id: "3f0c6a52-6c1e-4f0e-9d57-0a4f6a1d2b30"  # Use a new UUID for each project.
  name: my-app
files:
  groups:
    source:
      include: ["src/**"]
      required: true
runtime:
  type: python  # Or binary, ros2.
  entry: src/main.py
  args: ["--source", "day.mp4"]  # Optional default arguments.
  presets:  # Optional choices for Run with Arguments.
    night: ["--source", "night.mp4"]
web:  # Only when the program serves a page.
  apps:
    main:
      name: My page
      port: 8080
```

To manage several projects together, add a `jetanvil.workspace.yaml` in the folder above them, as in the [quickstart example](examples/quickstart/jetanvil.workspace.yaml). For other fields see [application entry points](docs/guide.en.md#configure-an-application-entry-point), [projects and workspaces](docs/core/workspace.md) (Chinese) and [Web applications](docs/vscode/web-apps.md).

With the file in place, connect the device and run **JetAnvil: Check for Jetson** to see what is missing first. The steps are in [the check](docs/guide.en.md#check-whether-a-project-can-run-on-jetson). Once the result is saved, **Set Up and Run…** asks once and then [installs the packages, deploys and starts](docs/guide.en.md#set-up-and-run-with-one-confirmation).

## More documentation

- [User guide](docs/guide.en.md): complete steps for every feature, including builds, dependencies, background services and uninstalling
- [Progress report](docs/progress.en.md): milestones, what each version contains, what has been verified and known limits
- [Development](docs/development.en.md): source layout, command line tools, tests and design notes
- [Extension guide](apps/vscode/README.md): the description that ships with the package

## License

JetAnvil's original code and documentation are available under the [MIT License](LICENSE). Copyright © 2026 AMwhisper and JetAnvil contributors.

Third-party software, vendor materials and sample assets retain their respective terms. The sample photograph by Rachel Michetti is available under CC0 via [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee). The video sample is derived from that photograph. The VSIX includes `dist/THIRD_PARTY_NOTICES.txt` with notices for bundled dependencies and sample media.
