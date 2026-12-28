# JetAnvil

[简体中文](README.md) · **English** · [MIT License](LICENSE)

**JetAnvil is an open-source remote development platform for NVIDIA Jetson.** From an Ubuntu workstation, use VS Code to inspect a device, see which dependencies it can reuse and review what would change before writing files to it.

**P2.19 · Remote Terminal & Process Management (VS Code extension 0.2.19)** lets you run and debug projects independently on the same device. Open a `jetanvil.yaml` v2 project or a multi-project workspace and publish changed programs, scripts, configuration files and optional models over SSH. Once you verify the release, use VS Code terminals to open Bash, run a program or debug Python with `pdb`. Existing v1 projects retain their workflows, including building TensorRT FP16 engines from YOLOv8 ONNX on Orin Nano 8GB, deploying the application and verifying inference results.

[Multi-project quick start](#inspect-two-projects-locally) · [General software projects](#plan-a-project-without-an-ai-model) · [Offline VS Code installation](#try-the-vs-code-extension-offline) · [Roadmap](#roadmap) · [Tests](#run-the-tests) · [Documentation](#documentation)

## What works today

| Goal | Available in P2.19 |
| --- | --- |
| Import existing projects | Inspect source and manifests statically, review a v2 draft and confirm before creating new files. Existing v1 files stay unchanged |
| Check a workspace | Select project environments by profile and verify UUIDs, interface bindings, target constraints and file selections |
| Publish project files | Give each project and environment a dedicated directory, compare files by SHA-256 and upload only changed content. After verification, switch that directory’s `current` link |
| Manage remote processes | Open Bash, run Python scripts or executables, debug Python with `pdb`, check PIDs and release IDs, and stop or restart each project and environment separately |
| Assess dependency conflicts | Compare numeric Python version constraints and review isolation suggestions. The CLI can create and verify locks for native ARM64 Debian dependencies that the Registry resolver can fully resolve |
| Inspect a device | Read JetPack, L4T, installed packages and runtime library evidence on the workspace host or over SSH |
| Plan dependencies | Declare capabilities in `jetanvil.yaml`, resolve the smallest set of additions for each environment and explain the selections |
| Preview tasks | Inspect prerequisites, build fingerprints and reasons to skip work. Rehearse locally with sample data |
| Deploy the example application | Sync changed files by SHA-256, build an engine with `trtexec` and verify reuse in a release environment |
| Monitor inference | View detections, live logs, FPS and host readings for images, video files, USB and CSI cameras or RTSP streams |

In the **Release packages installed** scenario in VS Code, the simulated device already has 39 release dependencies. Development needs six more packages on that device. Release needs none. **The resolver produces a plan. JetAnvil does not install or upgrade system packages automatically.**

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

Projects that declare only capabilities support configuration checks and dependency planning. To run an application, prepare files that can run on the target, configure file selection in a v2 project and follow the guides to [multi-file deployment](docs/vscode/projects.md) and [remote terminals and processes](docs/vscode/processes.md). The example CLI prints Chinese summaries and also supports `--json`.

## Try the VS Code extension offline

Use desktop VS Code 1.150 or later in the 1.x series on Ubuntu. To build from source, use Node.js 24 or 26 and run `npm ci` and `npm run vsix` from the repository root. Git does not include the generated `dist/` directory. If you already have the VSIX, use **Extensions → … → Install from VSIX…** or verify and install it from the command line.

```sh
(cd dist && sha256sum -c jetanvil-0.2.19.vsix.sha256)
code --install-extension ./dist/jetanvil-0.2.19.vsix
```

After installation, try a multi-project preview in your current trusted VS Code window.

1. Run **JetAnvil: Open JetAnvil Workspace** from the Command Palette. If prompted, select `examples/workspace/jetanvil.workspace.yaml`. You can also open the [multi-root example](examples/workspace/metrics-lab.code-workspace) in VS Code.
2. Run **JetAnvil: Switch Workspace Project** and examine **File preview** and **Interface bindings**. Use **JetAnvil: Switch Workspace Profile** to choose `release`. Open `dashboard` to see the frozen release environment flag its missing lock. Unresolved dependencies prevent this sample from generating a complete lock.
3. For your own folders, choose **JetAnvil: Import Existing Projects**. Review each proposal and select **Create File** to write a new configuration. Upgrades from v1 are preview-only.

### Publish two projects to the same SSH host

This step requires a reachable Linux SSH host and a verified host key. **Confirming a deployment writes files to the selected host.** Publishing files does not install dependencies, build the project or launch an application.

1. Return to `development`, select `dashboard`, then choose **Connect via SSH** under **Project deployment**. Check the account, host and release path.
2. The default `managed` mode uses `~/.jetanvil/projects/<project UUID>/<environment>` with an optional relative subdirectory from `deployment.directory`. Use **Change directory** or **JetAnvil: Set Project Deployment Directory** to override the destination for this project and environment during the current session. Clear the input to restore the YAML setting.
3. Select **Preview changes** or run **JetAnvil: Preview Project Deployment**. Expand the file lists to check what will be uploaded, reused or omitted from the new release. Select **Deploy Files** or run **JetAnvil: Deploy Project Files**. Review the prompt and confirm. After verification, find the files under `current` in the destination directory.
4. Stay connected, switch to `metrics` and use a separate directory. Preview and confirm independently. Preview `dashboard` again to see **Up to date** if nothing changed. Updating one project leaves the other project’s release in place.

To save a custom location in a v2 project, add the following fields at the root of a single-environment project or under a specific environment. The `direct` mode requires a dedicated directory, either relative to the SSH account’s home or absolute. Use a different directory for each project and environment.

```yaml
deployment:
  mode: direct
  directory: apps/dashboard-dev
```

This example publishes files under `~/apps/dashboard-dev/current`. See the [multi-file deployment guide](docs/vscode/projects.md). For the v1 workflow, run **JetAnvil: Open YOLOv8 Example** to review the task plan. The isolated demo below opens a separate window for a simulated deployment and live preview.

### Run and debug projects in VS Code terminals

**Try two runnable projects.** Open the repository root in VS Code, run **JetAnvil: Open JetAnvil Workspace** and select the [terminal example workspace](examples/processes/jetanvil.workspace.yaml). Deploy and start `clock` and `counter` separately using their default managed directories. Each publishes only `main.py` and uses the Python standard library on an ordinary Ubuntu SSH host. **No registry capabilities** means these examples declare no capabilities to resolve.

Press Enter in the `counter` terminal to increment the count. Choose **Restart** and check that the count resets to zero. Return to the `clock` terminal and press Enter to see UTC time and the continuing uptime. Type `q` in either terminal to exit that application.

1. Select a project and environment. You can launch a session immediately after a successful **Deploy Files**. After switching back to a project or reconnecting, select **Preview changes** to verify `current`. If the result is **Up to date**, proceed. Otherwise, review the differences and deploy any intended changes first.
2. In **Remote processes**, select **Open remote terminal** or run **JetAnvil: Open Remote Terminal**. Check the host, directory and release ID, then confirm. Bash opens in the verified release directory without an application entry. Try this with both `dashboard` and `metrics` above. Neither sample declares a runnable entry.
3. For your own v2 project, set `runtime.type` to `python` or `binary` and `runtime.entry` to a path relative to the published files, such as `src/main.py`. A binary needs execute permission. Save and verify the release, then choose **Start** or **JetAnvil: Start Project**. **Applications and terminal commands run with the SSH account’s permissions.** Prepare runtime dependencies first. JetAnvil does not automatically build projects or launch ROS 2 nodes.
4. **Show terminal** returns to the application terminal. **Stop** ends the application. Publishing new files does not restart it. **Restart** keeps the run or debug mode and loads the currently verified release. To debug Python, stop any running application for this project and environment, then choose **Debug** or **JetAnvil: Debug Project with Python pdb**. Enter `help` at the `(Pdb)` prompt.
5. Keep the SSH connection open and switch to another workspace member. Each project and environment can have one application process group and a separate Bash terminal. Switching members leaves them running. Use **JetAnvil: Manage Remote Sessions** to inspect PIDs and release IDs, then choose **Show Terminal** or **Stop Session**. Closing a terminal ends only its session. **Disconnect** ends all sessions on that connection. Restart them manually after reconnecting.

To try this on an Ubuntu desktop, build the VSIX, install the [test prerequisites](#run-the-tests) and run `npm run vscode:processes` separately. The test uses temporary loopback SSH and standalone diagnostic programs in two projects imported for the test. It exercises real process controls and interactive Python debugging. See [remote terminals and processes](docs/vscode/processes.md).

### Try a live stream on the workstation

Keep the VSIX and its `.vsix.sha256` file together in `dist/`. The demo needs system Python 3.10+, `python3-paramiko`, an OpenSSH client and `ffmpeg`. Run `npm run vscode:live` or choose **Tasks: Run Task → JetAnvil: Local live stream**. A separate VS Code window prepares the example over a temporary loopback SSH connection. No board or camera is required.

1. Select **Start stream**. FFmpeg generates a live test pattern. Detections and inference latency are simulated. FPS, skipped frames, reconnects and available host readings come from the running demo.
2. After the first frame, select **Stop & save → Verify result** to verify the run receipt. **Cancel & discard** stops without a completed result. Closing the demo window removes its temporary workspace.
3. Try `npm run vscode:live -- --release` for engine reuse or `npm run vscode:live -- --check` to exercise both environments automatically. See the [live stream guide](docs/vscode/live.md) for physical devices.

![Live test pattern with simulated detections, frame rate and measured host readings](docs/vscode/images/live-stream.png)

For file input, run `npm run vscode:video` or choose **Tasks: Run Task → JetAnvil: Local video demo**. Select **Run video → Verify result**. Both demos accept `--release` and `--check`. See the [local video demo](docs/vscode/video.md#本机演示).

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

![Video monitor with sample detections, end-to-end FPS and Ubuntu host readings](docs/vscode/images/video-monitor.png)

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

| Area | Planned work |
| --- | --- |
| General projects | Extend build and runtime adapters and verify published applications |
| Package management | Expand package source coverage, create isolated environments and apply approved installs and upgrades |
| Remote development and debugging | Browse remote files, attach a debugger and access remote desktops or web applications |
| Deployment and operations | Manage background services that stay up after SSH disconnects and roll back releases |
| Independent monitoring | Track CPU and GPU activity, clock rates, memory, temperature and power without an inference job, where the device supports them |
| AI tools | Support more model formats and runtimes, with optional model inspection, inference checks and result viewers |

## Architecture

The [VS Code extension](apps/vscode) and command-line examples use the same [TypeScript Core](packages/core/src/index.ts) for configuration, workspace checks and dependency analysis.

- The [Python Registry](python/registry) collects package, version and file evidence into a verifiable [offline snapshot](data/snapshots/registry-v2-jetpack-6.2.1.json).
- [Discovery](packages/discovery/src/index.ts) inspects projects statically on the workspace host and produces configuration drafts and file previews.
- [Core](packages/core/src/index.ts) resolves environment inheritance, maps each required capability to a provider, solves dependencies and previews tasks.
- The [Controller](packages/controller/src/index.ts) manages connections, file transfer, scheduling and logs.
- The [Runner](python/runner/runner.py) starts on demand on the target, inspects devices, manages workspaces and performs explicitly requested operations.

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

In an Ubuntu graphical session, run `npm run vsix` and `npm run vscode:ssh-smoke` to test the packaged extension. Image tests require `python3-pil`. Video tests need `ffmpeg` with `ffprobe`. SSH tests also require system `python3-paramiko` and the OpenSSH client. Native process and YOLOv8 post-processing tests use `cc` and a C++17-capable `g++`.

Without `python3-apt`, run `.venv/bin/python -m pytest -q python/registry/tests tests/integration/test_mapping.py` for a subset. Some Debian unit tests will skip. The full integration suite fails if the Debian parser is unavailable. Keep a supported Node.js version on `PATH` when running pytest. Cross-language checks skip without Node.js 24 or later.

[Registry v2](contracts/registry/v2.schema.json) defines snapshots. Project configurations support both [Project v1](contracts/project/v1.schema.json) and [Project v2](contracts/project/v2.schema.json). [Workspace v1](contracts/workspace/v1.schema.json), [Local Settings v1](contracts/local/v1.schema.json) and [Lock v1](contracts/lock/v1.schema.json) have independent versions. After changing a contract, run `npm run generate` and repeat the tests. The npm suite checks generated types for drift. [TypeScript validators](packages/contracts/src/index.ts) accept decoded objects and return typed data or errors with paths. Registry publication also requires Python graph validation.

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
| [Shared fixtures](fixtures/registry/README.md) | Original excerpts, synthetic records and negative cases |
| [Python migration](python/registry/src/jetanvil_registry/migration) · [TypeScript contracts](packages/contracts) | Generation and validation from source bytes, cross-language snapshot identity checks |

## Preserved prototype

The [baseline directory](data/baseline/registry-0.1) preserves the original `registry.json`, `registry.py` and `README.md` from the ZIP archive. The copies of `registry.json` and `registry.py` at the repository root also retain their original bytes. The legacy collector overwrites `registry.json` in its working directory by default. Keep it out of the baseline directory and use `--out` to save a fresh collection separately as described in the [original instructions](data/baseline/registry-0.1/README.md).

The prototype and P2.2 cover a subset of the r36.4 common APT packages. P2.3 adds subsets of four indexes checked against signed metadata. Installation and runtime behavior still need verification on the target hardware.

## License

JetAnvil's original code and documentation are available under the [MIT License](LICENSE). Copyright © 2026 AMwhisper and JetAnvil contributors.

Third-party software, vendor materials and sample assets retain their respective terms. The sample photograph by Rachel Michetti is available under CC0 via [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee). The video sample is derived from that photograph. The VSIX includes `dist/THIRD_PARTY_NOTICES.txt` with notices for bundled dependencies and sample media.
