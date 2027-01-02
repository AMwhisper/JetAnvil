# Development

[简体中文](development.md) · [Back to README](../README.md) · [User guide](guide.en.md) · [Progress report](progress.en.md)

Source layout, command line tools, Registry snapshots and tests. You do not need this page to use the extension.

## Architecture

The [VS Code extension](../apps/vscode) and command-line examples use the same [TypeScript Core](../packages/core/src/index.ts) for configuration, workspace checks and dependency analysis.

- The [Python Registry](../python/registry) collects package, version and file evidence into a verifiable [offline snapshot](../data/snapshots/registry-v2-jetpack-6.2.1.json).
- [Discovery](../packages/discovery/src/index.ts) inspects projects statically on the workspace host and produces configuration drafts and file previews. [fit.ts](../packages/discovery/src/fit.ts) compares this computer with the device for the adaptation check, and [python-packages.ts](../packages/core/src/python-packages.ts) resolves packages for the Python and processor of the device.
- [Core](../packages/core/src/index.ts) resolves environment inheritance, maps each required capability to a provider, solves dependencies and previews tasks.
- The [Controller](../packages/controller/src/index.ts) manages file transfers and scheduling and opens a dedicated SSH connection for each [interactive terminal](../packages/controller/src/process.ts) and [native debug session](../packages/controller/src/debug.ts). For the combined setup, [python-setup.ts](../packages/controller/src/python-setup.ts) picks the files to install from the index of PyPI. [setup-run.ts](../apps/vscode/src/setup-run.ts) in the extension records how far it got, so that an interrupted setup can be finished or cleared.
- The [Runner](../python/runner/runner.py) starts on demand on the target, inspects devices, verifies releases, starts pseudoterminals or debug adapters and cleans up child processes. On confirmed service installation it saves a standalone launcher and a pinned release record for the systemd user manager.
- [Visualization IPC v1](../contracts/visualization/v1/README.md) defines the publisher and child protocol with shared test vectors. Try the [Python visualization preview](../python/visualization/README.md) from a project folder.

## Build from source

Use Node.js 24 or 26 in the repository root:

```sh
npm ci
npm run vsix
code --install-extension ./dist/jetanvil-0.2.60.vsix
```

The build checks the [SDK file hashes](../apps/vscode/sdk/0.2.56.json). After editing SDKs, shared assets or [short examples](../examples/visualization/minimal/), regenerate affected files, set a new snapshot filename in [visualization-sdk.mjs](../apps/vscode/visualization-sdk.mjs) and run `node apps/vscode/visualization-sdk.mjs --snapshot`. Review and commit the new list alongside older snapshots.

The package and its SHA-256 file are in `dist/`, which is not part of Git.

## Command line checks

### Inspect two projects locally

Use Node.js 24 or 26 from the repository root on Ubuntu. The initial install needs network access or a populated package cache. You can then work offline. Python and ROS 2 metadata extraction uses system `/usr/bin/python3` 3.10+. No ROS 2 installation, Jetson or model is required.

```sh
npm ci
npm run --silent inspect
npm run --silent inspect -- --workspace examples/workspace/jetanvil.workspace.yaml --profile release
npm run --silent inspect -- --discover examples/workspace/dashboard
```

The [sample workspace](../examples/workspace/jetanvil.workspace.yaml) combines a [Python dashboard](../examples/workspace/dashboard/jetanvil.yaml) and a [ROS 2 interface project](../examples/workspace/metrics/jetanvil.yaml). The default `development` profile selects two files for the dashboard and three for the interface project. Switching to `release` selects `orin-nano-release` for the dashboard and keeps `default` for the interface project. The last command previews the import and leaves existing files intact.

Check `bindings` and `dependencies` in the JSON output. The `resolved` status connects `dashboard.metric` to `metrics.metric`. The projects require disjoint versions of `packaging`. The `Isolated` status means they can use separate environments. These local checks do not create virtual environments, install packages or upload files. See [workspace and file selection](core/workspace.md) and [dependency locking and isolation](core/lock.md).

These projects demonstrate interface and dependency checks and have no application entry points. To use **Run Project** and **Debug with pdb**, open the [clock and counter workspace](../examples/processes/jetanvil.workspace.yaml). Run `npm run --silent inspect -- --workspace examples/processes/jetanvil.workspace.yaml` locally to check that each member selects one `main.py`.

### Plan a project without an AI model

A command-line utility that uses CUDA can declare its target and required capability using the [original v1 example](../examples/cuda-tool/jetanvil.yaml). The [v2 example](../examples/cuda-tool-v2/jetanvil.yaml) adds a persistent project UUID and an adapter. Both formats remain supported.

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

Projects that declare only capabilities support configuration checks and dependency planning. To run an application, prepare files that can run on the target, configure file selection in a v2 project and follow the guides to [multi-file deployment](vscode/projects.md) and [remote terminals and processes](vscode/processes.md). The `inspect` command prints JSON by default. For `plan` and `demo`, add `--json` to get structured output in place of the Chinese summary.

## YOLOv8 planning example

### Run the YOLOv8 ONNX example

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

Starting with an empty inventory, development requires 45 packages and release requires 39. With all release dependencies present, development needs six more packages and release needs zero. These counts include base system and board support packages. Results on a real device depend on the model and the installed software. See the [Core API and custom inventory guide](core/resolver.md).

### Preview tasks

By default, `npm run plan` previews `deploy` in the development environment. Repeat `--task` to select any combination of `configure`, `prepare`, `build`, `deploy`, `run` and `verify`. A build alone requires 41 packages. Deployment adds the runtime dependencies. Both `run` and `verify` depend on `deploy`. The release environment skips the build stage and stops if a compatible engine is missing.

Use `--scenario after-release` for a device with release dependencies installed. Choose `repeat` to replay a successful deployment with matching files, or `model-changed` to see how a new ONNX model triggers a rebuild and blocks release. The default example uses simulated digests and makes no changes. You can supply your own inventory with `--device` and pass artifact files explicitly. See [task graphs and fingerprints](core/lifecycle.md).

### Configure a project

Start with the [single-environment shorthand](../examples/yolov8-tensorrt/single/jetanvil.yaml). For separate development and release environments, use the [multi-environment example](../examples/yolov8-tensorrt/jetanvil.yaml) and put shared target, model and inference settings in `defaults`. An environment can inherit another with `extends`. Scalars override individual fields and arrays replace entire arrays. Core infers capabilities after merging. The `engine: existing` setting requires a compatible engine.

Use `--project` to specify the YAML file, `--env` to select one environment, `--all` to solve them independently or `--show-config` to inspect the expanded configuration and field origins. Without project or environment arguments, the resolver demo shows four inventory scenarios from P2.4. The [project configuration guide](core/project.md) explains precedence, diagnostics and validation. The example references a model path and ships without model weights.

### Cross-check the P2.3 results

These Python 3.10+ commands trace the evidence independently and run isolated APT simulations on Ubuntu. They require no Jetson, network access or installation of target packages.

```sh
python3 examples/yolov8-tensorrt/trace.py
python3 examples/yolov8-tensorrt/trace.py --simulate
python3 examples/yolov8-tensorrt/trace.py --simulate --plugins
```

The original P2.3 snapshot preserves 579 DEB candidates and eight groups of capability mappings. See [evidence and reproducibility](registry/enrichment-6.2.1.md).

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

After successful validation, `--out` creates a new file or atomically replaces a v2 file with the same parent snapshot. Identical content leaves the file untouched. Enrichment cannot overwrite the parent snapshot. For a different 0.1 input, choose another destination and omit the baseline-specific `--expect` argument. See the [migration guide](registry/migration-0.1.md).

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
.venv/bin/python -m pytest -q -n auto
(cd data/baseline/registry-0.1 && sha256sum -c SHA256SUMS)
```

The native dashboard tests require CMake and `libjsoncpp-dev`. After changing any of the four page assets, use `npm run generate` to refresh the [embedded copy](../cpp/visualization/src/assets.generated.hpp). Python dashboard and cross-language image tests need `python3-numpy` and `python3-opencv`. Image tests require `python3-pil`. Video tests need `ffmpeg` with `ffprobe`. Native process and YOLOv8 post-processing tests use `cc` and a C++17-capable `g++`.

`-n auto` runs the Python tests in parallel, one worker for each processor. Without `python3-apt`, run `.venv/bin/python -m pytest -q python/registry/tests tests/integration/test_mapping.py` for a subset. Some Debian unit tests will skip. The full integration suite fails if the Debian parser is unavailable. Keep a supported Node.js version on `PATH` when running pytest. Cross-language checks skip without Node.js 24 or later.

[Registry v2](../contracts/registry/v2.schema.json) defines snapshots. Project configurations support both [Project v1](../contracts/project/v1.schema.json) and [Project v2](../contracts/project/v2.schema.json). [Workspace v1](../contracts/workspace/v1.schema.json), [Local Settings v1](../contracts/local/v1.schema.json) and [Lock v1](../contracts/lock/v1.schema.json) have independent versions. After changing a contract, run `npm run generate` and repeat the tests. The npm suite checks generated types for drift. [TypeScript validators](../packages/contracts/src/index.ts) accept decoded objects and return typed data or errors with paths. Registry publication also requires Python graph validation.

## Test the packaged extension

Prepare desktop VS Code, the OpenSSH client and `python3-paramiko` for the system Python on Ubuntu. Run `npm run vsix` from the repository root, then choose a test below. The process, service and ROS 2 tests also need the system Python `venv` module and `python3-pip`. Each test installs the VSIX in a temporary VS Code profile. No system sshd or Jetson is required.

`npm run vscode:suites` runs every test below one after another. It shows no window and needs no desktop. Add `-- --jobs 2` to run two at once or `-- editor` for a single group. `-- --help` lists the groups.

Use `LINKED=1 npm run --silent vscode:suites -- run debug web check` to open the temporary workspace through a symbolic link and check saves, launches, breakpoints and file notifications. Omit `LINKED=1` to compare with the direct path.

A single command from the table opens a VS Code window on the desktop. Run at most three at once. Linux often limits a user to 128 inotify instances, and further windows then miss file changes. The debug suite needs LLDB. Set `JETANVIL_TEST_LLDB` to use a copy outside the system folders, as described in the [debugging guide](vscode/debug.md).

Run `npm run vscode:smoke` without SSH to check both v1 and v2 sidebar layouts and verify that switching profiles, projects and environments preserves the active source file, selection and cursor. The tests below use a temporary loopback SSH server.

| Command | What it checks |
| --- | --- |
| `npm run vscode:workspace-rollback` | Exercise health checkpoints, reconnects, drift detection, recovery from a failed start and coordinated release and Python rollback with two temporary systemd user services |
| `npm run vscode:debug` | Build a C++ probe, navigate to a Python breakpoint in the local editor, hit Python and C++ breakpoints together, step, inspect locals, restart and stop independently and verify adapter cleanup |
| `npm run vscode:registry` | Check Ubuntu host rejection, simulated 6.0 GA and 6.2.1, conflicting or missing dependencies, a target change after preview and two deployments |
| `npm run vscode:apt` | Use a [private APT root](vscode/apt.md#工作站验收) to check shared constraints, read-only policy, stale approvals, indirect packages and automatic preparation before deployment. Requires `dpkg-dev` and an unprivileged account |
| `npm run vscode:apt-check` | Read the installed Python 3, ROS 2 Humble rclpy and geometry_msgs packages and verify independent deployments |
| `npm run vscode:ros2` | [ROS 2 Humble smoke test](vscode/ros2.md#工作站验收) covering package order, colcon, two deployments, concurrent message serialization, terminal paths, provider drift and a Python node that starts with the environment of its project |
| `npm run vscode:builds` | Build a wheel, a native ELF and a custom ZIP on Ubuntu. Check independent deployments, file hashes, profile switching, unchanged previews and stale input rejection |
| `npm run vscode:remote-files` | Test sidebar shortcuts for files and ports, file browsing on two deployments, chunked uploads and downloads, overwrite protection, OpenSSH loopback forwarding, occupied ports, refused channels and cleanup on disconnect |
| `npm run vscode:check` | Walk through the adaptation check with a simulated Jetson and a package index in memory. Check that `requirements.txt` is drafted and saved, an SDK goes from missing to installed, `jetanvil.yaml` gets the result, a changed list is noticed and cancel works, all without writing to the device. The project is then deployed and uninstalled, and the check is suggested again. At the end, two test packages go through the combined setup, with a cancel, a connection lost during the download, another preset, the installation and start, a reused environment and a background service that appears halfway |
| `npm run vscode:run` | Edit, deploy and restart one project again and again. Check that comparing writes nothing, one confirmation updates the program, the old program ends only after the new files are verified, argument presets, the way back after a failed start, a canceled upload and the shared SSH login |
| `npm run vscode:visualization` | Generate two Python dashboards, deploy over loopback SSH and check child listener ownership, frame counts, independent stop and port release |
| `npm run vscode:web` | Serve a page from each of two projects. Check editor toolbar launches, listener ownership, separate forwards, a profile switch, Run Deployed Release and cleanup after disconnecting |
| `npm run vscode:diagnostics` | Two temporary systemd user units test HTTP 200 with an unexpected JSON value, alert acknowledgment, background polling, heartbeat expiry while disconnected, an isolated restart and diagnostic history after reconnecting |
| `npm run vscode:orchestration` | Two temporary user units test TCP and process readiness, ordering, recovery with SSH disconnected, persistent logs and reverse shutdown. Requires a systemd user manager and a free loopback port |
| `npm run vscode:services` | Creates, enables and removes two temporary diagnostic units in the real systemd user manager. Checks autostart links, crash recovery, separate logs, release pins, reconnects and removal. Requires a user manager. Leaves lingering unchanged and skips reboot |
| `npm run vscode:processes` | Source and selection retention during SSH connection, deployment, terminal use and process control, deployment history, joint rollback, drift rejection, explicit restart, conflicting versions, direct and transitive pins, failed updates, offline rollback, environment drift, concurrent projects, live and idle host monitoring, pause and resume, running and deployed release comparison, pinned and isolated logs, remote file changes, independent terminals and restarts, Python breakpoints, stepping, cleanup and reconnect |
| `npm run vscode:projects` | Managed and custom directories, release detail prompts, independent numbering, incremental publishing, digest verification and reconnects |
| `npm run vscode:ssh-smoke` | SSH host key checks, device discovery, simulated v1 builds and image inference, and workspace regression tests. Run `npm run vscode:build` first and install `ffmpeg` and `python3-pil` |

Append `-- /path/to/project-a /path/to/project-b` to any command in the table except `vscode:ssh-smoke` to use temporary copies of two trusted projects. **`vscode:ros2` runs Python packaging code from the first project and colcon build scripts from the second workspace.** It then starts temporary diagnostic programs. **`vscode:builds` executes the first project’s Python packaging code and the second project’s CMake rules.** Use a package at the first root and a single CMake package at the second root or under `src/`. See [test requirements](vscode/builds.md#工作站验收). The diagnostics and orchestration tests run [two diagnostic processes](../apps/vscode/test/host/orchestration-probe.py). The service test runs a [service probe](../apps/vscode/test/host/service-probe.py). The process test runs a [diagnostic script](../apps/vscode/test/host/probe.py). It compiles the original Python files to check syntax without importing or running the applications. The debug test checks local source mapping with [fixed Python and C++ probes](../examples/debug). Test actual entry points and peripherals separately on the intended host.

## Automated tests and releases

[Tests](../.github/workflows/test.yml) runs on every push to `main` and every pull request, and once a week with the newest VS Code. A skipped test counts as a failure.

| Job | What it covers |
| --- | --- |
| TypeScript | Type checks, contracts and unit tests on Node 24 and 26 |
| Python | Ubuntu 22.04 and 24.04 on x64 and ARM64, the systems below JetPack 6 and 7 |
| VSIX | The package. Download it under Artifacts on the page of the run |
| VS Code | Every window suite above with that package on a fresh Ubuntu, and the oldest supported version, 1.150 |

To release a version:

1. Update the version in `apps/vscode/package.json`, run `npm install --package-lock-only` and describe the version under “Recent versions” in both progress reports.
2. Push to `main` and wait for Tests.
3. Push a tag with the same version, for example `git tag v0.2.49 && git push origin v0.2.49`.

[Release](../.github/workflows/release.yml) compares the tag, the version and the notes, runs every test again and publishes the VSIX that passed on [Releases](https://github.com/AMwhisper/JetAnvil/releases).

## Documentation

Start with the [VS Code user guide](../apps/vscode/README.md) in English. Most design and milestone notes below are in Chinese. They describe the implementation at each stage. Install the version named in the README.

| Reference | Topics |
| --- | --- |
| [Workspace and module boundaries](decisions/0001-boundaries.md) | Roles of Registry, Core, Controller and Runner, and MVP scope |
| [Snapshot identity](decisions/0002-snapshot.md) · [Evidence and resolution](decisions/0003-evidence.md) | Accepted design decisions |
| [Data dictionary](registry/v2.md) | Fields, semantic IDs, relationships, selectors and digest algorithms |
| [0.1 migration baseline](registry/migration-0.1.md) | Mappings for the three source tables, known gaps and acceptance cases |
| [P2.3 enrichment](registry/enrichment-6.2.1.md) · [Implementation](../python/registry/src/jetanvil_registry/enrichment) | APT indexes, inspected files, providers and simulations for both environments |
| [P2.4 resolver](core/resolver.md) · [Core](../packages/core) · [Baseline](../examples/yolov8-tensorrt/project.ts) | Capabilities, device inventories, minimal additions, explanations and cross-checks |
| [P2.5 configuration](core/project.md) · [Example](../examples/yolov8-tensorrt/jetanvil.yaml) | Single and multiple environments, inheritance, overrides and inferred requirements |
| [P2.6 lifecycle](core/lifecycle.md) · [Preview CLI](../examples/yolov8-tensorrt/lifecycle.ts) | Task dependencies, stage requirements, fingerprints and reasons for skipped or blocked tasks |
| [P2.7 visual workspace](vscode/workspace.md) · [Extension](../apps/vscode) | Offline installation, environment selection, task plans, dependency inspection and extension host tests |
| [P2.8 local rehearsal](vscode/execution.md) · [Controller](../packages/controller) | English UI, scheduling, logs, cancellation, skipped tasks and failure handling |
| [P2.9 discovery](vscode/discovery.md) · [Runner](../python/runner/runner.py) | Read-only inspection, device matching, provider file verification and dependency plans |
| [P2.10 SSH and remote workspaces](vscode/ssh.md) · [Connection](../packages/controller/src/ssh.ts) | Connection management, remote inspection, environment configuration sync and loopback tests |
| [P2.11 artifact sync](vscode/artifacts.md) · [FileTransport](../packages/controller/src/transport.ts) | File selection, incremental transfers, chunked uploads, SHA-256 checks and remote manifests |
| [P2.12 remote builds](vscode/engine.md) · [Engine task](../packages/controller/src/engine.ts) | Streaming logs, cancellation, TensorRT FP16 builds, verification and reuse across environments |
| [P2.13 deployment and inference](vscode/deployment.md) · [Deployment task](../packages/controller/src/deployment.ts) | Compatibility checks, application and engine deployment, single-frame inference and verification |
| [P2.14 image inference](vscode/images.md) · [Native application](../examples/yolov8-tensorrt/native/main.cpp) | Image preview and transfer, interactive boxes, classes, confidence, latency and estimated FPS |
| [P2.15 video and monitoring](vscode/video.md) · [Video sample](../examples/yolov8-tensorrt/videos/coffee-pan.mp4) | Continuous inference, live detections, end-to-end FPS, host GPU, memory and temperature |
| [P2.16 camera and RTSP streams](vscode/live.md) | Capture on the target, latest-frame preview, rate limits, reconnection and run verification |
| [P2.17 projects and workspaces](core/workspace.md) · [Offline inspection CLI](../examples/workspace/inspect.ts) | Import previews, v1 compatibility, file selection, profiles, device slots and shared interfaces |
| [P2.17 locks and isolation](core/lock.md) | Conflicts, environment fingerprints, lock creation and verification, update and rollback previews |
| [P2.18 multi-file project deployment](vscode/projects.md) | Incremental SSH sync, custom directories and independent releases for each project and environment |
| [P2.19 remote terminals and processes](vscode/processes.md) | Project terminals, start, stop, manual restart, Python debugging and multi-project loopback tests |
| [P2.20 Compare Projects and Release Review](vscode/explorer.md) | Manage projects on one host, check integrity and running releases, pin logs and switch terminals |
| [P2.23 dependency locking and rollback](vscode/python-lock.md) | Wheel hashes, frozen policy, update previews, verified rollback and troubleshooting |
| [0.2.35 hardware acceptance](vscode/orin-super-acceptance.md) · [Model preparation](../examples/yolov8-tensorrt/native/prepare_yolov8n.py) | Measured files, explicit FP16, engine reuse, inference and temporary user sessions |
| [0.2.34 workspace orchestration](vscode/workspace-rollback.md) · [Two-service example](../examples/orchestration/jetanvil.workspace.yaml) | Health checkpoints, version comparison, coordinated rollback and failure recovery |
| [0.2.33 native debugging](vscode/debug.md) · [Two-project example](../examples/debug/jetanvil.workspace.yaml) | SSH adapter sessions, source mapping and troubleshooting |
| [0.2.32 JetPack compatibility](vscode/jetpack.md) · [Registry sources](registry/compatibility.md) | Device matching, shared SDK constraints and offline reproduction |
| [0.2.31 native dependencies](vscode/apt.md) | APT constraints, simulation, installation, conflict protection and isolated tests |
| [0.2.30 ROS 2 workspaces](vscode/ros2.md) | Discovery, package order, merged colcon installs, shared interfaces and runtime checks |
| [0.2.29 universal builds](vscode/builds.md) | Python wheels, CMake install rules, custom outputs, architecture checks and deployment |
| [0.2.28 remote files and port forwarding](vscode/remote-files.md) | Directory scope, verified uploads and downloads, local SSH forwarding and troubleshooting |
| [0.2.27 application health and diagnostics](vscode/diagnostics.md) | HTTP and heartbeat checks, fault drills, alerts, offline recovery and upgrading older services |
| [0.2.26 service orchestration](vscode/orchestration.md) | Dependency declarations, readiness checks, group controls and recovery |
| [P2.25 background services](vscode/services.md) | Systemd user units, autostart, crash recovery, reconnects and persistent output |
| [P2.24 deployment history](vscode/releases.md) | Release identity, joint rollback, explicit restart and verification |
| [P2.22 dependency management and environment isolation](vscode/environments.md) | Version conflicts, offline wheels, private Python environments, launch checks and troubleshooting |
| [P2.21 device monitoring](vscode/monitoring.md) | Dedicated SSH sampling, sensor sources, trends, pause and resume, Ubuntu and Jetson checks |
| [Shared fixtures](../fixtures/registry/README.md) | Original excerpts, synthetic records and negative cases |
| [Python migration](../python/registry/src/jetanvil_registry/migration) · [TypeScript contracts](../packages/contracts) | Generation and validation from source bytes, cross-language snapshot identity checks |

## Preserved prototype

The [baseline directory](../data/baseline/registry-0.1) preserves the original `registry.json`, `registry.py` and `README.md` from the ZIP archive. The copies of `registry.json` and `registry.py` at the repository root also retain their original bytes. The legacy collector overwrites `registry.json` in its working directory by default. Keep it out of the baseline directory and use `--out` to save a fresh collection separately as described in the [original instructions](../data/baseline/registry-0.1/README.md).

The prototype and P2.2 cover a subset of the r36.4 common APT packages. P2.3 adds subsets of four indexes checked against signed metadata. Installation and runtime behavior still need verification on the target hardware.
