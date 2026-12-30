# JetAnvil

[简体中文](README.md) · **English** · [MIT License](LICENSE)

**Develop programs for NVIDIA Jetson from VS Code.** Your source stays on your workstation. JetAnvil deploys the changes over SSH, then helps you run, debug, open Web pages and roll back. One Jetson can hold several independent projects. Ordinary Python, C++ and ROS 2 projects work without an AI model.

![Projects and sessions on the left, source code and program output in the middle, a Web page served by the program on the device on the right](docs/images/page.png)

Current version **0.2.45** · [Features](#features) · [Install](#install) · [Illustrated guide](#illustrated-guide) · [Your own project](#your-own-project) · [User guide](docs/guide.en.md) · [Progress report](docs/progress.en.md)

## Features

| Feature | What you can do | Steps |
| --- | --- | --- |
| Incremental deployment | Files are compared by SHA-256 and only changed ones are uploaded. You see the list before anything is written | [Deploy](docs/guide.en.md#publish-two-projects-to-the-same-ssh-host) |
| Releases and rollback | Every deployment has a number, a name and its Git state. Compare the differences and return to an earlier release that is still kept | [Deployed versions](docs/guide.en.md#restore-a-deployment) |
| Running and terminals | Run several programs at once, each in its own terminal. A full login terminal for the device is separate | [Run](docs/guide.en.md#run-and-debug-projects-in-vs-code-terminals) · [Terminal](docs/guide.en.md#ssh-login-and-project-paths) |
| Breakpoints | Set breakpoints in local source and step through Python and C++ on the device | [Debug](docs/guide.en.md#debug-two-projects-in-the-editor) |
| Web pages | Open a page served by your program in VS Code or a browser. Ports are forwarded for you | [Web applications](docs/guide.en.md#access-a-web-application-on-the-device) |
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

Build and install the extension from the repository root with Node.js 24 or 26:

```sh
npm ci
npm run vsix
code --install-extension ./dist/jetanvil-0.2.45.vsix
```

If you already have the package, choose **Extensions → … → Install from VSIX…** in VS Code. JetAnvil needs no installation on the device.

## Illustrated guide

These steps follow the bundled [quickstart example](examples/quickstart/jetanvil.workspace.yaml). It has two small programs. `board` serves a Web page. `worker` counts once a second and sends the number to `board`. Without a Jetson, use any Linux host you can reach over SSH. The device called `my-device` in the pictures is an Ubuntu host.

**If you are not sure what to do next, look at the left end of the status bar.** It always names the current project and its next step. Click the step to run it. JetAnvil asks before it writes to the device or starts a program.

### 1. Open the workspace and connect

<img src="docs/images/connect.png" width="308" alt="The JetAnvil sidebar before connecting, with a project row and Connect via SSH marked">

Open the `examples/quickstart` folder in VS Code and click the JetAnvil icon in the activity bar.

1. **Projects** lists both projects. The one with the target icon is active. Click the other row to switch.
2. Click **Connect via SSH** and enter an alias from `~/.ssh/config` or `user@host`. For a new device, log in once with `ssh` in a terminal first to check and save its host key.

### 2. Deploy and run

Select `board` and click **Preview Changes** in the status bar. This only compares files and writes nothing. Then click **Deploy Files**, review the list and confirm.

<img src="docs/images/deploy.png" width="560" alt="The deployment prompt names the project and device and lists the files to upload">

The files arrive in `~/JetAnvil/board` on the device. Click **Run Project** to start the program there. Switch to `worker` and repeat the three steps.

Programs run with the permissions of your SSH account, so only deploy code you trust.

### 3. Open the program's Web page

<img src="docs/images/running.png" width="308" alt="The sidebar with both projects running, with a project row, a Web page and Remote Terminal marked">

1. A project row shows its state and release.
2. The Web pages of a program are listed in **Sessions**. Click one to open it in VS Code. Approve the port forward the first time.
3. **Remote Terminal** opens a login terminal on the device, just like running `ssh` yourself.

### 4. Change the code and update the device

In `worker.py`, change `count += 1` to `count += 10`. Save the file and click **Preview Changes**. The **Release Review** page lists what changed.

<img src="docs/images/review.png" width="830" alt="The Release Review page with the next step, Compare and the project folder marked">

1. One sentence describes the current state, next to a button for the next step.
2. **Compare** shows the version on the device beside your local file.
3. The folder of the project on the device.

Click **Deploy Files** to deploy the new release. The old program keeps running until you click **Restart…**. After that, the number on the page goes up in steps of 10.

<img src="docs/images/restart.png" width="560" alt="The restart prompt shows the change from #001 to #002">

### 5. Debug with breakpoints

Stop `worker` in **Sessions**. Set a breakpoint on the line `count += 10`, press **Ctrl+Alt+J** and then **D**. If the device has no debugpy yet, click **Install debugpy** on the project row first.

![The program is paused at a breakpoint, with variables and the call stack on the left and the number on the page standing still](docs/images/debug.png)

While the program is paused, the number on the page stands still. Press F5 to continue or F10 to step. `board` keeps running the whole time.

### 6. Compare projects

Click the table icon in the **Projects** title bar to open **Compare Projects**.

<img src="docs/images/compare.png" width="830" alt="Compare Projects shows worker running #001 while #002 is deployed">

1. **Running** is the release that is running now.
2. **Deployed** is the release on the device. If they differ, restart to use the new one.
3. The tabs below show the session, releases, environment, files, logs and service of the selected project.

Looking at another project here never changes the active one.

### 7. Return to an earlier release

Open **Releases** and click **Preview rollback** on an earlier release to see the differences. If they look right, click **Roll back deployment**, then **Restart deployed** to restart the program. If no releases are listed, click **View history** first.

<img src="docs/images/rollback.png" width="830" alt="The rollback preview lists the files that would change">

### 8. View and transfer files

**Files** lists the current release on the device, and you can download from it. Keep long-lived data in **Shared files**. Updates and rollbacks never touch it.

<img src="docs/images/files.png" width="830" alt="The Files tab with the current release of board">

### Keyboard shortcuts

Press **Ctrl+Alt+J** (Cmd+Alt+J on macOS), release it, then press:

| Key | Action |
| --- | --- |
| **N** | Run the next step |
| **R** | Run the project |
| **D** | Debug with breakpoints |
| **W** | Open the program's Web page |
| **T** | Open the device terminal |
| **C** | Compare projects |

## Your own project

Run **JetAnvil: Import Existing Projects** and choose your project folder. JetAnvil reads the source and proposes a configuration. Nothing is written until you click **Create File**. You can also write `jetanvil.yaml` in the project folder yourself:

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
web:  # Only when the program serves a page.
  apps:
    main:
      name: My page
      port: 8080
```

To manage several projects together, add a `jetanvil.workspace.yaml` in the folder above them, as in the [quickstart example](examples/quickstart/jetanvil.workspace.yaml). For other fields see [application entry points](docs/guide.en.md#configure-an-application-entry-point), [projects and workspaces](docs/core/workspace.md) (Chinese) and [Web applications](docs/vscode/web-apps.md).

## More documentation

- [User guide](docs/guide.en.md): complete steps for every feature, including builds, dependencies, background services and uninstalling
- [Progress report](docs/progress.en.md): milestones, what each version contains, what has been verified and known limits
- [Development](docs/development.en.md): source layout, command line tools, tests and design notes
- [Extension guide](apps/vscode/README.md): the description that ships with the package

## License

JetAnvil's original code and documentation are available under the [MIT License](LICENSE). Copyright © 2026 AMwhisper and JetAnvil contributors.

Third-party software, vendor materials and sample assets retain their respective terms. The sample photograph by Rachel Michetti is available under CC0 via [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee). The video sample is derived from that photograph. The VSIX includes `dist/THIRD_PARTY_NOTICES.txt` with notices for bundled dependencies and sample media.
