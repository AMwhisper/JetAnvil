import * as vscode from "vscode";
import type { Execution, ExecutionStatus, TaskStatus } from "@jetanvil/controller";
import type { TaskName } from "@jetanvil/core";
import {
  deployedLabel,
  gitStatusLabel,
  processPhases,
  scenarioLabels,
  serviceBadge,
  type ExplorerRow,
  type FoundationView,
  type ViewState,
} from "./protocol.ts";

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

function runtimeStatus(row?: ExplorerRow): string | undefined {
  if (!row) return;
  const service = serviceBadge(row);
  if (service) return service.label;
  const app = row.app;
  if (app?.status === "running")
    return app.paused ? "Paused" : app.mode === "debug" ? "Debugging" : "Running";
  if (app?.status === "starting" || app?.status === "stopping") return processPhases[app.status];
  if (row.busy) return "In use";
  if (app) return processPhases[app.status];
  if (row.busy === false) return "Idle";
}

function memberRows(state: ViewState, f: FoundationView) {
  const rows: vscode.TreeItem[] = [];
  const stamp = String(state.revision);
  // A profile can hide a live session. Only registered members can become the editing target.
  const observed = f.explorer?.rows.filter((row) => row.member) ?? [];
  if (f.members.length) {
    for (const m of f.members) {
      const row = observed.find((r) => r.projectId === m.projectId && r.environment === m.environment);
      const active = m.alias === f.alias;
      const status = runtimeStatus(row) ?? m.status;
      const release = row?.releaseId && deployedLabel(row, row.releaseId);
      rows.push(
        item(
          "member:" + m.alias,
          m.name,
          active ? "circle-filled" : "circle-outline",
          [status, (!status || m.environment !== "default") && m.environment].filter(Boolean).join(" · "),
          "selectMember",
          [m.alias, stamp],
          [active ? "Active project" : "Switch project", m.alias, m.environment, status, release, row?.error]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    }
  } else {
    const status = runtimeStatus(observed.find((row) => row.active));
    for (const name of state.environments) {
      const active = name === state.environment;
      rows.push(
        item(
          "env:" + name,
          state.environments.length === 1 ? state.project : name,
          active ? "circle-filled" : "circle-outline",
          active ? (status ?? (state.environments.length === 1 ? name : "Active")) : "",
          "selectEnvironment",
          [name],
          state.environmentDetails?.[name],
        ),
      );
    }
  }
  if (f.process?.type === "python" && f.process.entry)
    rows.push(item("entry", "Open Local Entry", "go-to-file", "", "openEntry", [stamp], f.process.entry));
  return rows;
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
  if (state.foundation) return memberRows(state, state.foundation);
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

function requiresBuild(delivery?: FoundationView["delivery"]) {
  const build = delivery?.build;
  return build && build.status !== "built";
}

function verified(state: ViewState) {
  const delivery = state.foundation?.delivery;
  return !!(
    state.ssh?.connected &&
    !state.loading &&
    !state.dirty &&
    !requiresBuild(delivery) &&
    !delivery?.blocked &&
    !delivery?.error &&
    delivery?.plan?.current &&
    delivery.plan.previous
  );
}

function projectActions(state: ViewState, f: FoundationView) {
  const { delivery, process } = f;
  if (state.loading) return [item("loading", "Checking project…", "sync~spin", "")];
  if (!delivery) return [item("review", "Project Overview", "open-preview", "Read-only", "plan")];
  const rows: vscode.TreeItem[] = [];
  const { build, plan } = delivery;
  const stamp = [String(state.revision)];
  const connected = state.ssh?.connected;
  const ready = verified(state);
  if (state.dirty) rows.push(item("save", "Open jetanvil.yaml", "file-code", "Save first", "openYaml"));
  else {
    const needsBuild = requiresBuild(delivery);
    if (build?.commands.length)
      rows.push(
        item(
          "projectBuild",
          "Build",
          "tools",
          build.system + (build.location === "target" ? " · SSH ARM64" : "") + " · " + build.status,
          "projectBuild",
          stamp,
          build.error,
        ),
      );
    else if (build && needsBuild)
      rows.push(item("buildIssue", "Check Build Settings", "warning", "", "plan", [], build.error));
    if (delivery.blocked)
      rows.push(item("issue", "Review Deployment", "warning", "Blocked", "plan", [], delivery.blocked));
    else if (connected && !needsBuild) {
      rows.push(
        item(
          "projectPreview",
          "Preview Changes",
          "diff",
          plan ? (ready ? "Up to date · " : "") + gitStatusLabel(plan.metadata, "preview") : "Required",
          "projectPreview",
          stamp,
          delivery.error ??
            (plan
              ? "Local " + gitStatusLabel(plan.metadata, "preview") + " at last preview"
              : "Compare the files before deploying or starting a session."),
        ),
      );
      if (plan?.current && plan.linkPending && !delivery.error) {
        rows.push(
          item(
            "projectDeploy",
            "Update Project Link",
            "link",
            "~/JetAnvil/" + delivery.linkName,
            "projectDeploy",
            stamp,
          ),
        );
      } else if (plan && !plan.current && !delivery.error) {
        const detail = [
          plan.needed.length + " to upload",
          plan.removed.length && plan.removed.length + " to omit",
        ]
          .filter(Boolean)
          .join(" · ");
        rows.push(item("projectDeploy", "Deploy Files", "cloud-upload", detail, "projectDeploy", stamp));
      }
    }
  }
  if (!connected || !process) return rows;

  // Keep controls for existing PTYs available even when a new launch needs another preview.
  const { app, shell, debugpy, blocked, debugBlocked, nativeBlocked } = process;
  if (app?.status === "running") {
    const reason = app.native ? nativeBlocked : app.mode === "debug" ? debugBlocked : blocked;
    rows.push(
      item(
        "focus",
        app.native ? "Show Run and Debug" : "Show Project Terminal",
        app.native ? "debug-alt" : "terminal",
        app.paused ? "Paused" : "",
        "processFocus",
        stamp,
      ),
    );
    if (ready && !reason) rows.push(item("restart", "Restart", "debug-restart", "", "processRestart", stamp));
    rows.push(item("stop", "Stop", "debug-stop", "", "processStop", stamp));
  } else if (ready && app?.status !== "starting" && app?.status !== "stopping") {
    if (process.entry && !blocked) rows.push(item("start", "Start", "play", "", "processStart", stamp));
    else
      rows.push(item("runtimeIssue", "Review Runtime", "warning", "Start unavailable", "plan", [], blocked));
    if (process.entry && !nativeBlocked) {
      if (
        debugpy?.status === "missing" ||
        debugpy?.status === "damaged" ||
        (debugpy?.status === "error" && debugpy.retryInstall)
      )
        rows.push(
          item(
            "install",
            debugpy.status === "damaged" ? "Reinstall debugpy" : "Install debugpy",
            "cloud-download",
            "For VS Code",
            "installDebugpy",
            stamp,
          ),
        );
      else if (debugpy?.status === "checking" || debugpy?.status === "installing")
        rows.push(
          item(
            "checking",
            "Python Debugger",
            "sync~spin",
            debugpy.status === "checking" ? "Checking" : "Installing",
          ),
        );
      else rows.push(item("native", "Debug in VS Code", "debug-alt", "", "nativeDebug", stamp));
    }
  }
  if (
    shell?.status === "running" ||
    (ready && !process.shellBlocked && shell?.status !== "starting" && shell?.status !== "stopping")
  )
    rows.push(
      item(
        "shell",
        "Project Shell",
        "terminal",
        shell?.status === "running" ? "Show" : "",
        "processShell",
        stamp,
        "Open Bash in the verified release with this project's runtime environment.",
      ),
    );
  return rows;
}

function taskRows(state: ViewState) {
  if (state.foundation) return projectActions(state, state.foundation);
  const { available, requested, preview, execution, project, environment } = state;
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
  if (f) {
    const rows: vscode.TreeItem[] = [];
    const stamp = [String(state.revision)];
    if (f.delivery && state.ssh)
      rows.push(
        state.ssh.connected
          ? item(
              "connection",
              state.ssh.host ?? "SSH",
              "remote",
              "Connected",
              undefined,
              [],
              "Use Disconnect SSH in the Device toolbar to disconnect.",
            )
          : item("connection", "Connect via SSH", "remote", state.ssh.host ?? "", "sshConnect"),
      );
    if (state.ssh?.connected)
      rows.push(
        item(
          "login",
          "Remote Terminal",
          "terminal",
          "SSH",
          "remoteTerminal",
          stamp,
          "Open a full SSH login shell in the account's home directory. No project environment is loaded.",
        ),
      );
    if (f.explorer) {
      const count = f.explorer.rows.length;
      rows.push(
        item(
          "explorer",
          "Device Explorer",
          "server-environment",
          count + (count === 1 ? " environment" : " environments"),
          "deviceExplorer",
        ),
      );
      if (state.ssh?.connected) {
        const apps = f.explorer.rows.find((r) => r.active)?.webApps;
        if (apps?.length)
          rows.push(
            item("webApps", "Open Web Application", "globe", String(apps.length), "openWebApp", stamp),
          );
        rows.push(item("remoteFiles", "Remote Files", "files", "", "remoteFiles", stamp));
        rows.push(item("forwarding", "Port Forwarding", "plug", "", "portForwarding", stamp));
      }
    }
    return rows;
  }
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
      rows.push(
        item("login", "Remote Terminal", "terminal", "SSH", "remoteTerminal", [String(state.revision)]),
      );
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

function advancedRows(state: ViewState, f: FoundationView) {
  const { delivery, process, explorer } = f;
  const stamp = [String(state.revision)];
  const rows = [
    item(
      "overview",
      "Project Overview",
      "open-preview",
      f.pending.length ? f.pending.length + " pending" : "",
      "plan",
      [],
      f.pending.join("\n") || f.workspace,
    ),
    item("yaml", "jetanvil.yaml", "file-code", state.dirty ? "Unsaved" : "", "openYaml"),
  ];
  if (f.profile) rows.push(item("profile", "Workspace Profile", "layers", f.profile, "switchProfile"));
  rows.push(
    item(
      "files",
      "File Selection",
      "files",
      f.files ? f.files.count + " selected" : "Requires trust",
      "configuration",
    ),
  );
  if (delivery) {
    rows.push(
      item(
        "directory",
        "Deployment Directory",
        "folder-opened",
        delivery.mode,
        "projectDirectory",
        stamp,
        delivery.directory,
      ),
      item(
        "linkName",
        "Project Link Name",
        "link",
        delivery.linkName ?? "",
        "projectLinkName",
        stamp,
        "Choose a directory name under ~/JetAnvil/ for this project and environment.",
      ),
    );
    const ros = delivery.ros;
    if (ros)
      rows.push(
        item(
          "rosWorkspace",
          "ROS 2 Environment",
          "symbol-namespace",
          ros.enabled ? ros.distribution + " · Domain " + ros.domainId : "Inactive",
          "plan",
          [],
          ros.issue ?? ros.blocked,
        ),
      );
  }
  rows.push(
    item("deps", "Dependency Review", "list-tree", f.lock, "dependencies", [], f.isolation.join("\n")),
  );
  if (explorer?.jetpack)
    rows.push(
      item(
        "jetpack",
        "JetPack Compatibility",
        "versions",
        explorer.jetpack.status,
        "deviceExplorer",
        [],
        explorer.jetpack.diagnostics.join("\n"),
      ),
    );
  if (explorer?.apt?.declarations.length)
    rows.push(
      item(
        "apt",
        "System Packages",
        "package",
        explorer.apt.installBlocked ? "Read-only" : explorer.apt.status,
        "deviceExplorer",
        [],
        explorer.apt.error ?? explorer.apt.installBlocked,
      ),
    );
  if (f.bindings.length)
    rows.push(item("interfaces", "Interfaces", "references", String(f.bindings.length), "dependencies"));
  if (process && state.ssh?.connected) {
    if (verified(state) && process.type === "python") {
      if (!process.nativeBlocked)
        rows.push(
          item(
            "debugpy",
            "Check debugpy",
            "inspect",
            process.debugpy?.status ?? "",
            "checkDebugpy",
            stamp,
            process.debugpy?.status === "error" ? process.debugpy.error : undefined,
          ),
        );
      if (
        !process.debugBlocked &&
        (!process.app || !["running", "starting", "stopping"].includes(process.app.status))
      )
        rows.push(item("debug", "Debug with pdb", "debug-alt", "", "processDebug", stamp));
    }
    rows.push(item("manage", "Manage Remote Sessions", "list-tree", "", "processList"));
  }
  return rows;
}

function inspectRows(state: ViewState) {
  if (state.foundation) return advancedRows(state, state.foundation);
  const { preview, loading, error, execution } = state;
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

const sections = { target: targetRows, project: projectRows, tasks: taskRows, inspect: inspectRows };
const headings = {
  target: "Device",
  project: "Projects",
  tasks: "Project Actions",
  inspect: "Advanced",
};
const legacyHeadings = {
  project: "Project and Environments",
  tasks: "Project Tasks",
  target: "Target",
  inspect: "Inspect",
};

function transferLabel(progress: NonNullable<FoundationView["delivery"]>["progress"]) {
  if (!progress) return "Project deployment";
  const phase = { hash: "Hashing", upload: "Uploading", verify: "Verifying" }[progress.phase];
  return progress.total
    ? phase + " · File " + Math.floor((100 * progress.bytes) / progress.total) + "%"
    : phase;
}

// Reuse reviewed tree commands and revisions. A running session offers Show, never a one-click stop.
function shortcut(state: ViewState, f: FoundationView) {
  const rows = projectActions(state, f);
  const actions = [
    ["projectDeploy", f.delivery?.plan?.current ? "$(link) Update Link" : "$(cloud-upload) Deploy"],
    ["start", "$(play) Start"],
    ["focus", f.process?.app?.native ? "$(debug-alt) Show" : "$(terminal) Show"],
    ["projectPreview", "$(diff) Preview"],
    ["projectBuild", "$(tools) Build"],
  ] as const;
  for (const [id, text] of actions) {
    const command = rows.find((row) => row.id === id)?.command;
    if (command) return { text, command };
  }
}

export class NativeViews {
  readonly #changed = new vscode.EventEmitter<void>();
  readonly #status = vscode.window.createStatusBarItem(
    "jetanvil.environment",
    vscode.StatusBarAlignment.Left,
    30,
  );
  readonly #shortcut = vscode.window.createStatusBarItem(
    "jetanvil.projectAction",
    vscode.StatusBarAlignment.Left,
    29,
  );
  #state?: ViewState;
  readonly #trees = new Map<string, vscode.TreeView<vscode.TreeItem>>();

  titles() {
    return Object.fromEntries([...this.#trees].map(([id, tree]) => [id, tree.title]));
  }

  constructor(context: vscode.ExtensionContext) {
    this.#status.name = "JetAnvil Environment";
    this.#shortcut.name = "JetAnvil Project Action";
    context.subscriptions.push(this.#changed, this.#status, this.#shortcut);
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
    const titles = state && !state.foundation ? legacyHeadings : headings;
    for (const view of Object.keys(sections) as (keyof typeof sections)[]) {
      const tree = this.#trees.get("jetanvil." + view)!;
      if (tree.title !== titles[view]) tree.title = titles[view];
      const description =
        view === "tasks" && state?.foundation
          ? state.project
          : view === "project" && state?.foundation
            ? (state.foundation.profile ?? (state.environments.length > 1 ? state.project : undefined))
            : undefined;
      if (tree.description !== description) tree.description = description;
    }
    this.#changed.fire();
    const action =
      state?.foundation && !state.discovery?.busy && !state.loading && !state.issues?.length
        ? shortcut(state, state.foundation)
        : undefined;
    if (action) {
      this.#shortcut.text = action.text;
      this.#shortcut.command = action.command;
      this.#shortcut.tooltip = [action.command.title, state?.project, state?.environment, state?.ssh?.host]
        .filter(Boolean)
        .join(" · ");
      this.#shortcut.show();
    } else {
      this.#shortcut.command = undefined;
      this.#shortcut.hide();
    }
    if (!state) {
      this.#status.command = undefined;
      this.#status.hide();
      return;
    }
    const execution = state.execution;
    if (state.discovery?.busy) {
      const progress = state.discovery.busy === "project" ? state.foundation?.delivery?.progress : undefined;
      this.#status.command = "jetanvil.cancelProbe";
      this.#status.text =
        "$(sync~spin) JetAnvil · " +
        {
          inspect: "Inspecting device",
          environment: "Preparing Python environment",
          apt: "Managing system packages",
          rosInstall: "Managing ROS 2",
          explorer: "Checking project releases",
          service: "Managing background service",
          files: "Accessing remote files",
          discover: "Discovering devices",
          connect: "Connecting via SSH",
          workspace: "Remote workspace",
          project: transferLabel(progress),
          build: "Building project",
          process: "Checking remote process",
          artifacts: "Checking artifacts",
          engine: "Remote engine task",
          deployment: "Remote deployment task",
          image: "Preparing image",
          video: "Preparing video",
        }[state.discovery.busy];
      this.#status.tooltip = [progress?.path, "Cancel the device operation"].filter(Boolean).join("\n");
    } else if (execution?.status === "running" || execution?.status === "canceling") {
      this.#status.command = "jetanvil.showLogs";
      this.#status.text = `$(sync~spin) JetAnvil · ${execution.environment} · ${executionLabel(execution)}`;
      this.#status.tooltip = "Show local rehearsal logs for " + execution.project;
    } else if (state.issues?.length) {
      this.#status.command = "jetanvil.openYaml";
      this.#status.text = "$(error) JetAnvil · Configuration error";
      this.#status.tooltip = "Open jetanvil.yaml to inspect configuration errors.";
    } else if (state.foundation) {
      const f = state.foundation;
      const device = state.ssh?.connected ? state.ssh.host : undefined;
      const status = runtimeStatus(f.explorer?.rows.find((row) => row.active));
      const caption = [
        device,
        state.project,
        state.environment !== "default" && state.environment,
        device ? (status ?? (verified(state) ? "Verified" : undefined)) : "Offline",
      ]
        .filter(Boolean)
        .join(" · ");
      this.#status.text = (device ? "$(remote) " : "$(project) ") + caption.replaceAll("$(", "\\$(");
      this.#status.command = f.profile ? "jetanvil.selectMember" : "jetanvil.selectEnvironment";
      this.#status.tooltip = f.profile ? "Switch project · " + f.profile : "Switch project environment";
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
