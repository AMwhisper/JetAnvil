import * as vscode from "vscode";
import type { Execution, ExecutionStatus, TaskStatus } from "@jetanvil/controller";
import type { TaskName } from "@jetanvil/core";
import { processPhases, scenarioLabels, serviceBadge, type ViewState } from "./protocol.ts";

const tasks: Record<TaskName, [string, string, string]> = {
  configure: ["Configure", "Validate YAML", "settings"],
  prepare: ["Prepare", "Resolve packages", "cloud-download"],
  build: ["Build", "Build engine", "tools"],
  deploy: ["Deploy", "Stage artifacts", "cloud-upload"],
  run: ["Run", "Launch app", "play"],
  verify: ["Verify", "Check deployment", "checklist"],
};

const statusLabels: Record<TaskStatus | ExecutionStatus, string> = {
  pending: "Pending",
  running: "Running",
  canceling: "Canceling",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  blocked: "Blocked",
  canceled: "Canceled",
};

function executionLabel(execution: Execution): string {
  const step = execution.tasks.find((t) => t.status === "running");
  const label = statusLabels[execution.status];
  return step ? label + " · " + tasks[step.id][0] : label;
}

function sourceName({ source, preview }: ViewState): string {
  switch (source.kind) {
    case "none":
      return "Unbound";
    case "simulation":
      return "Simulated";
    case "runner":
      if (source.sshHost)
        return source.deviceId === "local" ? "SSH observation" : "SSH · Simulated Orin Nano";
      return source.deviceId === "local" ? "Local observation" : "Simulated Orin Nano";
    case "imported":
      return preview?.device?.source === "simulated" ? "Imported simulation" : "Imported";
  }
}

function item(
  id: string,
  label: string,
  icon: string,
  description: string,
  command?: string,
  args?: unknown[],
  tooltip?: string,
): vscode.TreeItem {
  return {
    id,
    label,
    description,
    tooltip,
    iconPath: new vscode.ThemeIcon(icon),
    command: command ? { command: "jetanvil." + command, title: label, arguments: args } : undefined,
  };
}

function projectRows(state: ViewState) {
  const { environment, environments, issues, project, dirty } = state;
  const config = item("yaml", "jetanvil.yaml", "file-code", dirty ? "Unsaved" : "", "openYaml");
  if (issues?.length) {
    return [
      config,
      item(
        "issues",
        "Configuration error",
        "error",
        String(issues.length),
        "openYaml",
        [],
        issues[0]?.message,
      ),
    ];
  }
  const f = state.foundation;
  if (f) {
    return [
      item("project", f.workspace ?? project, "project", f.workspace ? "Workspace" : "Project v2", "plan"),
      ...(f.profile ? [item("profile", f.profile, "layers", "Profile", "switchProfile")] : []),
      ...f.members.map((m) =>
        item(
          "member:" + m.alias,
          m.name,
          m.alias === f.alias ? "circle-filled" : "circle-outline",
          [m.environment, m.status].filter(Boolean).join(" · "),
          "selectMember",
          [m.alias],
        ),
      ),
      config,
      ...(!f.profile
        ? environments.map((name) =>
            item(
              "env:" + name,
              name,
              name === environment ? "circle-filled" : "circle-outline",
              name === environment ? "Active" : "",
              "selectEnvironment",
              [name],
            ),
          )
        : []),
    ];
  }
  return [
    item("project", project, "project", "Workspace", "plan"),
    config,
    ...environments.map((name) => {
      const active = name === environment;
      return item(
        "env:" + name,
        name,
        active ? "circle-filled" : "circle-outline",
        active ? "Active" : "",
        "selectEnvironment",
        [name],
        state.environmentDetails?.[name],
      );
    }),
  ];
}

function taskRows({
  available,
  requested,
  preview,
  execution,
  project,
  environment,
  foundation,
  revision,
}: ViewState) {
  const stamp = [String(revision)];
  if (foundation)
    return [
      item("preview", "Review Project", "open-preview", "Project v2", "plan"),
      item(
        "files",
        "File Selection",
        "files",
        foundation.files ? foundation.files.count + " selected" : "Requires trust",
        "plan",
      ),
      ...(foundation.delivery
        ? [
            item(
              "directory",
              "Deployment Directory",
              "folder-opened",
              foundation.delivery.mode,
              "projectDirectory",
              [],
              foundation.delivery.directory,
            ),
            ...(foundation.delivery.ros
              ? [
                  item(
                    "rosWorkspace",
                    "ROS 2 environment",
                    "symbol-namespace",
                    foundation.delivery.ros.enabled
                      ? foundation.delivery.ros.distribution + " · Domain " + foundation.delivery.ros.domainId
                      : "Inactive",
                    "plan",
                    [],
                    foundation.delivery.ros.issue ?? foundation.delivery.ros.blocked,
                  ),
                ]
              : []),
            ...(foundation.delivery.build
              ? [
                  item(
                    "projectBuild",
                    "Build Project",
                    "tools",
                    foundation.delivery.build.system + " · " + foundation.delivery.build.status,
                    foundation.delivery.build.commands.length ? "projectBuild" : "plan",
                    [],
                    foundation.delivery.build.error,
                  ),
                ]
              : []),
            item(
              "projectPreview",
              "Preview Changes",
              "diff",
              foundation.delivery.plan?.current ? "Up to date" : "",
              "projectPreview",
            ),
            ...(foundation.delivery.plan && !foundation.delivery.plan.current
              ? [
                  item(
                    "projectDeploy",
                    "Deploy Files",
                    "cloud-upload",
                    foundation.delivery.plan.needed.length + " uploads",
                    "projectDeploy",
                  ),
                ]
              : []),
          ]
        : []),
      ...(foundation.process
        ? [
            item(
              "shell",
              "Remote Terminal",
              "terminal",
              foundation.process.shell?.status ?? "",
              "processShell",
              stamp,
            ),
            ...(foundation.process.app?.status === "running"
              ? [
                  item(
                    "focus",
                    foundation.process.app.native ? "Show Run and Debug" : "Show Project Terminal",
                    foundation.process.app.native ? "debug-alt" : "terminal",
                    foundation.process.app.paused
                      ? "Paused"
                      : (foundation.process.app.native ? "Adapter PID " : "PID ") +
                          foundation.process.app.pid,
                    "processFocus",
                    stamp,
                  ),
                  item("restart", "Restart Project", "debug-restart", "", "processRestart", stamp),
                  item("stop", "Stop Project", "debug-stop", "", "processStop", stamp),
                ]
              : [
                  item(
                    "start",
                    "Start Project",
                    "play",
                    foundation.process.app?.status ?? "",
                    "processStart",
                    stamp,
                  ),
                  item("native", "Debug Project in VS Code", "debug-alt", "", "nativeDebug", stamp),
                  item("debug", "Debug with pdb", "debug-alt", "", "processDebug", stamp),
                ]),
            item("manage", "Manage Remote Sessions", "list-tree", "", "processList"),
          ]
        : []),
      item("deps", "Dependency Review", "list-tree", String(foundation.dependencies.length), "dependencies"),
    ];
  const active =
    execution?.project === project &&
    execution.environment === environment &&
    execution.requested.join() === requested.join()
      ? execution
      : undefined;
  // Submit just the clicked task. Adding its parents as explicit requests changes Core's phase selection.
  const rows = available.map((task) => {
    const [title, description, icon] = tasks[task];
    const step = active?.tasks.find((t) => t.id === task);
    return item(
      task,
      title,
      step?.status === "running" ? "sync~spin" : icon,
      step ? statusLabels[step.status] : requested.includes(task) ? "Selected" : description,
      "preview",
      [task],
      `Preview ${title} and its prerequisites.` +
        (step ? " Local rehearsal · " + statusLabels[step.status] : ""),
    );
  });
  if (preview?.plan.configuration.inference?.engine === "existing") {
    rows.push(item("existing", "Use existing engine", "info", "No build step"));
  }
  return rows;
}

function targetRows(state: ViewState) {
  const f = state.foundation;
  if (f)
    return [
      ...(f.delivery && state.ssh
        ? [
            state.ssh.connected
              ? item("connection", state.ssh.host ?? "SSH", "remote", "Disconnect", "sshDisconnect")
              : item("connection", "Connect via SSH", "remote", state.ssh.host ?? "", "sshConnect"),
          ]
        : []),
      ...(f.explorer
        ? [
            item(
              "explorer",
              "Device Explorer",
              "server-environment",
              f.explorer.rows.length + (f.explorer.rows.length === 1 ? " environment" : " environments"),
              "deviceExplorer",
            ),
            ...(f.explorer.jetpack
              ? [
                  item(
                    "jetpack",
                    "JetPack Compatibility",
                    "versions",
                    [f.explorer.jetpack.device?.jetpack, f.explorer.jetpack.status]
                      .filter(Boolean)
                      .join(" · "),
                    "deviceExplorer",
                    [],
                    f.explorer.jetpack.diagnostics.join("\n") || "Check shared JetPack requirements",
                  ),
                ]
              : []),
            ...(f.explorer.apt?.declarations.length
              ? [
                  item(
                    "apt",
                    "System Packages",
                    "package",
                    "APT · " + (f.explorer.apt.installBlocked ? "read-only" : f.explorer.apt.status),
                    "deviceExplorer",
                    [],
                    f.explorer.apt.error ?? f.explorer.apt.installBlocked,
                  ),
                ]
              : []),
            ...f.explorer.rows.map((row) => {
              const release = row.error
                ? "Check failed"
                : row.integrity === "missing"
                  ? "No release"
                  : row.integrity === "changed"
                    ? "Modified"
                    : row.releaseId?.slice(0, 12);
              const status =
                serviceBadge(row)?.label ??
                (row.app?.status === "running"
                  ? row.app.mode === "debug"
                    ? "Debugging"
                    : "Running"
                  : row.busy
                    ? "In use"
                    : row.app
                      ? processPhases[row.app.status]
                      : row.busy === false
                        ? "Idle"
                        : undefined);
              return item(
                "explorer:" + row.key,
                row.name,
                row.active ? "circle-filled" : "circle-outline",
                [row.environment, status, row.shell?.status === "running" && "Shell", release]
                  .filter(Boolean)
                  .join(" · "),
                "deviceExplorer",
                [{ type: "explorer", action: "select", key: row.key, revision: state.revision }],
                row.error ?? row.directory,
              );
            }),
          ]
        : []),
      item("slot", f.device ?? "Unbound", "device-desktop", "Logical target", "plan"),
      ...f.isolation.map((name, i) => item("policy:" + i, name, "shield", "", "configuration")),
    ];
  const { source, preview } = state;
  const detail =
    source.kind === "simulation"
      ? scenarioLabels[source.scenario]
      : source.kind === "imported"
        ? source.label
        : source.kind === "runner"
          ? "Read-only"
          : "Select inputs";
  const rows = [
    item(
      "source",
      sourceName(state),
      "arrow-swap",
      detail,
      "selectSource",
      [],
      "Choose a simulation or import a device inventory. No device connection is required.",
    ),
    item("discover", "Discover Devices", "search", state.discovery?.busy ? "Working…" : "", "discover"),
    item("inspector", "Device Inspector", "circuit-board", preview?.report?.architecture ?? "", "device"),
  ];
  if (state.discovery?.allowed) {
    if (state.ssh?.connected) {
      rows.push(item("ssh", "Disconnect SSH", "debug-disconnect", state.ssh.host ?? "", "sshDisconnect"));
      if (state.ssh.workspace)
        rows.push(
          item(
            "workspace",
            "Remote Workspace",
            "remote",
            { ready: "Ready", missing: "Not prepared", stale: "Out of date" }[state.ssh.workspace.state],
            "device",
            [],
            state.ssh.workspace.path,
          ),
        );
      const artifacts = state.ssh.artifacts;
      if (artifacts) {
        const { plan, error } = artifacts;
        const detail = error
          ? "Check files"
          : plan?.current
            ? "Verified"
            : plan
              ? plan.needed.length
                ? plan.needed.length + " to upload"
                : "Update manifest"
              : "Preview changes";
        rows.push(item("artifacts", "Artifacts", "files", detail, "device"));
        rows.push(item("artifactPreview", "Preview Artifact Changes", "diff", "", "artifactPreview"));
        if (plan && !plan.current && !error)
          rows.push(
            item("artifactSync", "Sync Artifacts", "cloud-upload", state.environment, "artifactSync"),
          );
      }
      const engine = state.ssh.engine;
      if (engine) {
        const { job, mode } = engine;
        const detail = job?.status ?? (mode === "simulation" ? "Simulation" : "TensorRT FP16");
        rows.push(item("engine", "Remote Engine", "chip", detail, "device", [], job?.error ?? engine.hint));
        if (!state.discovery?.busy) {
          if (engine.actions.includes("build"))
            rows.push(
              item(
                "engineBuild",
                mode === "simulation" ? "Simulate Engine Build" : "Build Remote Engine",
                "tools",
                "FP16",
                "engineBuild",
              ),
            );
          if (engine.actions.includes("reuse"))
            rows.push(
              item(
                "engineReuse",
                "Reuse Development Engine",
                "references",
                engine.sourceEnvironment ?? "",
                "engineReuse",
              ),
            );
          if (engine.actions.includes("verify"))
            rows.push(item("engineVerify", "Verify Uploaded Engine", "verified", "SHA-256", "engineVerify"));
        }
      }
      const deployment = state.ssh.deployment;
      if (deployment) {
        const { job, mode, actions } = deployment;
        rows.push(
          item(
            "deployment",
            "Remote Deployment",
            "rocket",
            job ? statusLabels[job.status] : mode === "simulation" ? "Simulation" : "Native",
            "device",
            [],
            job?.error ?? deployment.hint,
          ),
        );
        const live = deployment.video?.live;
        if (
          live &&
          job?.operation === "run" &&
          job.status === "running" &&
          deployment.video?.frame &&
          !live.stopping
        )
          rows.push(item("stopStream", "Stop and Save Stream", "debug-stop", "", "stopStream"));
        if (!state.discovery?.busy) {
          if (actions.includes("check")) {
            rows.push(
              item(
                "chooseImage",
                "Choose Inference Image",
                "file-media",
                deployment.image?.name ?? (deployment.video ? "" : "Synthetic frame"),
                "chooseImage",
              ),
            );
            rows.push(item("useSampleImage", "Use Sample Image", "preview", "coffee.png", "useSampleImage"));
            if (deployment.image) rows.push(item("clearImage", "Clear Image", "clear-all", "", "clearImage"));
            rows.push(
              item(
                "chooseVideo",
                "Choose Inference Video",
                "device-camera-video",
                live ? "" : (deployment.video?.name ?? ""),
                "chooseVideo",
              ),
            );
            rows.push(
              item("useSampleVideo", "Use Sample Video", "preview", "coffee-pan.mp4", "useSampleVideo"),
            );
            if (deployment.video && !live)
              rows.push(item("clearVideo", "Clear Video", "clear-all", "", "clearVideo"));
            rows.push(
              item(
                "chooseLiveSource",
                "Choose Live Source",
                "broadcast",
                live?.label ?? "",
                "chooseLiveSource",
              ),
            );
            rows.push(item("useSampleStream", "Use Test Stream", "play-circle", "", "useSampleStream"));
            if (live) {
              rows.push(
                item("setStreamFps", "Set Stream FPS", "dashboard", live.fps + " FPS", "setStreamFps"),
              );
              rows.push(item("clearLiveSource", "Clear Live Source", "clear-all", "", "clearLiveSource"));
            }
          }
          for (const [op, id, label, icon] of [
            ["check", "checkCompatibility", "Check Compatibility", "verified"],
            ["deploy", "deployApplication", "Deploy Application", "cloud-upload"],
            ["run", "runInference", live ? "Start Stream" : "Run Inference", "play"],
            ["verify", "verifyResult", "Verify Result", "checklist"],
          ] as const) {
            if (actions.includes(op))
              rows.push(item(id, label, icon, deployment.completed.includes(op) ? "Succeeded" : "", id));
          }
        }
      }
    } else {
      rows.push(item("ssh", "Connect via SSH", "remote", "", "sshConnect"));
      if (state.ssh?.host)
        rows.push(item("reconnect", "Reconnect SSH", "refresh", state.ssh.host, "sshReconnect"));
    }
  }
  for (const candidate of state.discovery?.devices ?? []) {
    rows.push(
      item(
        "candidate:" + candidate.id,
        candidate.label,
        "server",
        candidate.architecture +
          (source.kind === "runner" && source.deviceId === candidate.id ? " · Selected" : ""),
        "inspect",
        [candidate.id],
        "Read-only inspection · " +
          (candidate.id === "local"
            ? state.ssh?.connected
              ? "SSH host"
              : "VS Code workspace host"
            : "Simulated sample"),
      ),
    );
  }
  const match = preview?.report?.environments.find((env) => env.name === state.environment);
  if (match)
    rows.push(
      item(
        "match",
        match.matched ? "Matched" : match.stagingOnly ? "Staging only" : "Blocked",
        match.matched ? "pass" : "warning",
        match.matched ? match.install + " new · " + match.reuse + " reused" : "Inspect issues",
        "device",
        [],
        match.diagnostics[0],
      ),
    );
  const device = preview?.device;
  if (device?.deviceId && source.kind !== "runner")
    rows.push(item("device", device.deviceId, "server", "Device ID"));
  // These are project constraints. An imported inventory may describe a different target.
  const env = preview?.plan.configuration.environment;
  if (env) {
    const { hardwareRef, releaseRef, platformRef, architecture, mode } = env.target;
    const hardware = hardwareRef.replace(/^hw:nvidia:/, "");
    const release = releaseRef
      .replace(/^release:nvidia:jetpack:/, "")
      .replace(/:ga$/, "")
      .replace(":", " ");
    const platform = platformRef.replace(/^platform:nvidia:l4t:/, "");
    rows.push(
      item("hardware", hardware, "circuit-board", "Project target", "configuration"),
      item("release", "JetPack " + release, "package", "L4T " + platform, "configuration"),
      item("architecture", architecture, "chip", mode, "configuration"),
    );
    if (env.minMemoryMiB)
      rows.push(item("memory", "Minimum memory", "layers", env.minMemoryMiB + " MiB", "configuration"));
  }
  return rows;
}

function inspectRows({ preview, loading, error, execution, foundation }: ViewState) {
  if (foundation)
    return [
      item("workspace", "Workspace Overview", "project", foundation.pending.length + " pending", "plan"),
      item("lock", "Dependency Lock", "lock", foundation.lock, "dependencies"),
      item("interfaces", "Interfaces", "references", String(foundation.bindings.length), "configuration"),
    ];
  const plan = preview?.plan;
  const resolution = plan?.resolution;
  const status = loading ? "Analyzing" : error ? "Error" : !plan ? "" : plan.ok ? "Preview" : "Blocked";
  return [
    item("plan", "Task Plan", "tasklist", status, "plan"),
    item(
      "dependencies",
      "Dependencies",
      "list-tree",
      resolution?.ok ? `${resolution.install.length} new · ${resolution.reuse.length} reused` : "",
      "dependencies",
    ),
    item("configuration", "Configuration Sources", "references", "", "configuration"),
    item("logs", "Execution Log", "output", execution ? executionLabel(execution) : "", "showLogs"),
  ];
}

export async function pickEnvironment(state: ViewState): Promise<string | undefined> {
  const choices = state.environments.map((name) => ({
    label: name,
    description: name === state.environment ? "Active" : undefined,
    detail: state.environmentDetails?.[name],
  }));
  const choice = await vscode.window.showQuickPick(choices, {
    title: "JetAnvil · Switch Environment",
    placeHolder: "Filter by environment or target",
    matchOnDetail: true,
  });
  return choice?.label;
}

const sections = { project: projectRows, tasks: taskRows, target: targetRows, inspect: inspectRows };
const headings = {
  project: "Project and Environments",
  tasks: "Project Tasks",
  target: "Target",
  inspect: "Inspect",
};

export class NativeViews {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly #status = vscode.window.createStatusBarItem(
    "jetanvil.environment",
    vscode.StatusBarAlignment.Left,
    30,
  );
  #state?: ViewState;
  readonly #trees = new Map<string, vscode.TreeView<vscode.TreeItem>>();

  titles() {
    return Object.fromEntries([...this.#trees].map(([id, tree]) => [id, tree.title]));
  }

  constructor(context: vscode.ExtensionContext) {
    this.#status.name = "JetAnvil Environment";
    context.subscriptions.push(this.#changed, this.#status);
    for (const [view, rows] of Object.entries(sections)) {
      const id = "jetanvil." + view;
      const tree = vscode.window.createTreeView<vscode.TreeItem>(id, {
        treeDataProvider: {
          onDidChangeTreeData: this.#changed.event,
          getTreeItem: (row) => row,
          getChildren: (parent) => {
            if (parent || !this.#state) return [];
            if (view !== "project" && this.#state.issues?.length) return [];
            return rows(this.#state);
          },
        },
      });
      // Explicitly refresh captions retained by windows opened with 0.2.7.
      tree.title = headings[view as keyof typeof headings];
      this.#trees.set(id, tree);
      context.subscriptions.push(tree);
    }
  }

  update(state: ViewState | undefined): void {
    this.#state = state;
    this.#changed.fire();
    if (!state) {
      this.#status.command = undefined;
      this.#status.hide();
      return;
    }
    const execution = state.execution;
    if (state.discovery?.busy) {
      this.#status.command = "jetanvil.cancelProbe";
      this.#status.text =
        "$(sync~spin) JetAnvil · " +
        {
          inspect: "Inspecting device",
          environment: "Preparing Python environment",
          apt: "Managing system packages",
          explorer: "Checking project releases",
          service: "Managing background service",
          files: "Accessing remote files",
          discover: "Discovering devices",
          connect: "Connecting via SSH",
          workspace: "Remote workspace",
          project: "Project deployment",
          build: "Building project",
          process: "Checking remote process",
          artifacts: "Checking artifacts",
          engine: "Remote engine task",
          deployment: "Remote deployment task",
          image: "Preparing image",
          video: "Preparing video",
        }[state.discovery.busy];
      this.#status.tooltip = "Cancel the device operation";
    } else if (execution?.status === "running" || execution?.status === "canceling") {
      this.#status.command = "jetanvil.showLogs";
      this.#status.text = `$(sync~spin) JetAnvil · ${execution.environment} · ${executionLabel(execution)}`;
      this.#status.tooltip = "Show local rehearsal logs for " + execution.project;
    } else if (state.foundation) {
      this.#status.command = state.foundation.profile
        ? "jetanvil.switchProfile"
        : "jetanvil.selectEnvironment";
      this.#status.text =
        "$(project) JetAnvil · " +
        (state.foundation.profile ?? state.environment) +
        (state.foundation.delivery?.plan?.current ? " · Verified" : " · Project");
      this.#status.tooltip = state.foundation.profile
        ? "Switch workspace profile"
        : "Switch project environment";
    } else if (state.issues?.length) {
      this.#status.command = "jetanvil.openYaml";
      this.#status.text = "$(error) JetAnvil · Configuration error";
      this.#status.tooltip = "Open jetanvil.yaml to inspect configuration errors.";
    } else {
      this.#status.command = "jetanvil.selectEnvironment";
      this.#status.text = `$(circuit-board) JetAnvil · ${state.environment} · ${sourceName(state)}`;
      this.#status.tooltip =
        state.source.kind === "runner"
          ? state.project + " · Switch environment\nRead-only snapshot"
          : `${state.project} · Switch environment`;
    }
    this.#status.show();
  }
}
