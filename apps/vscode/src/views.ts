import * as vscode from "vscode";
import type { Execution, ExecutionStatus, TaskStatus } from "@jetanvil/controller";
import type { TaskName } from "@jetanvil/core";
import { scenarioLabels, type ViewState } from "./protocol.ts";
import type { SessionSnapshot } from "./processes.ts";
import { deviceTree, projectTree, sessionTree, shortcut, type SidebarNode } from "./sidebar.ts";
import { uploadSize } from "./review-prompts.ts";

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

function taskRows(state: ViewState) {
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

function inspectRows(state: ViewState) {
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

const legacy = { project: projectRows, target: targetRows, tasks: taskRows, inspect: inspectRows };
const headings = { project: "Projects", sessions: "Sessions", target: "Device" };
const legacyHeadings = {
  project: "Project and Environments",
  tasks: "Project Tasks",
  target: "Target",
  inspect: "Inspect",
};
type Element = SidebarNode | vscode.TreeItem;
type Section = keyof typeof legacy | keyof typeof headings;

const badgeScheme = "jetanvil-row";
/** VS Code draws file badges at the right edge of a row, so a long name or state never hides them. */
const badges: vscode.FileDecorationProvider = {
  provideFileDecoration(uri) {
    if (uri.scheme !== badgeScheme) return;
    const { text, tooltip } = JSON.parse(uri.query) as NonNullable<SidebarNode["badge"]>;
    return { badge: text, tooltip };
  },
};

function treeItem(node: SidebarNode): vscode.TreeItem {
  const { id, label, icon, description, tooltip, click, children, flags, badge, spoken } = node;
  const row = item(id, label, icon, description ?? "", click, click ? [node] : undefined, tooltip);
  // Each badge has its own address. A new state needs no change event.
  if (badge)
    row.resourceUri = vscode.Uri.from({ scheme: badgeScheme, path: "/" + id, query: JSON.stringify(badge) });
  row.contextValue = ":" + [node.kind, ...(flags ?? [])].join(":") + ":";
  if (children?.length)
    row.collapsibleState =
      node.kind === "workspace" || node.kind === "host" || node.kind === "session"
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed;
  row.accessibilityInformation = { label: [label, description, spoken].filter(Boolean).join(", ") };
  return row;
}

function transferLabel(progress: NonNullable<NonNullable<ViewState["foundation"]>["delivery"]>["progress"]) {
  if (!progress) return "Project deployment";
  const phase = { hash: "Hashing", upload: "Uploading", verify: "Verifying" }[progress.phase];
  const { all } = progress;
  if (all?.total) return `${phase} ${Math.floor((100 * all.bytes) / all.total)}% of ${uploadSize(all.total)}`;
  return progress.total
    ? phase + " · File " + Math.floor((100 * progress.bytes) / progress.total) + "%"
    : phase;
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
  readonly #progress = vscode.window.createStatusBarItem(
    "jetanvil.operation",
    vscode.StatusBarAlignment.Left,
    28,
  );
  readonly #trees = new Map<Section, vscode.TreeView<Element>>();
  readonly #roots = new Map<Section, Element[]>();
  readonly #issued = new WeakSet<SidebarNode>();
  readonly #current = new Set<SidebarNode>();
  #revision?: number;
  #legacy = false;
  #lastTarget?: string;
  #action?: vscode.Command;
  #entry?: string | string[];
  #launch?: string;
  readonly #contexts = new Map<string, string>();
  private setContext(name: string, value: boolean | string | string[]) {
    const key = JSON.stringify(value);
    if (this.#contexts.get(name) === key) return;
    this.#contexts.set(name, key);
    void vscode.commands.executeCommand("setContext", "jetanvil." + name, value);
  }

  /** Offer editor actions on one source file only. VS Code compares the path for each editor group. */
  setEntry(path?: string | string[]) {
    this.#entry = path;
    this.setContext("runEntry", path && this.#launch ? [path].flat() : []);
    this.setContext("runMode", this.#launch ?? "");
  }

  titles() {
    return Object.fromEntries(
      [...this.#trees]
        .filter(([view]) => (this.#legacy ? view in legacy : view in headings))
        .map(([view, tree]) => ["jetanvil." + view, tree.title]),
    );
  }

  constructor(context: vscode.ExtensionContext) {
    this.#status.name = "JetAnvil Target";
    this.#shortcut.name = "JetAnvil Project Action";
    this.#progress.name = "JetAnvil Operation";
    context.subscriptions.push(
      this.#changed,
      this.#status,
      this.#shortcut,
      this.#progress,
      vscode.window.registerFileDecorationProvider(badges),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("jetanvil.showProjectAction")) this.updateShortcut();
      }),
    );
    const views = { ...legacyHeadings, ...headings };
    for (const view of Object.keys(views) as Section[]) {
      const tree = vscode.window.createTreeView<Element>("jetanvil." + view, {
        treeDataProvider: {
          onDidChangeTreeData: this.#changed.event,
          getTreeItem: (row) => ("kind" in row ? treeItem(row) : row),
          getChildren: (parent) =>
            !parent
              ? (this.#roots.get(view) ?? [])
              : "kind" in parent && this.#current.has(parent)
                ? (parent.children ?? [])
                : [],
        },
      });
      tree.title = views[view];
      this.#trees.set(view, tree);
      context.subscriptions.push(tree);
    }
  }

  // VS Code passes the provider's element to context actions. Never accept a
  // caller-created object, or redirect an obsolete click to the new selection.
  issued(arg: unknown): arg is SidebarNode {
    return !!arg && typeof arg === "object" && this.#issued.has(arg as SidebarNode);
  }

  resolve(arg: unknown, revision: number): SidebarNode | undefined {
    if (this.issued(arg) && this.#revision === revision && this.#current.has(arg)) return arg;
  }

  /** The active project's next step. The status bar item and the keyboard shortcut share it. */
  get action() {
    return this.#action;
  }

  private updateShortcut() {
    if (
      this.#action &&
      vscode.workspace.getConfiguration("jetanvil").get<boolean>("showProjectAction", true)
    ) {
      this.#shortcut.command = this.#action;
      this.#shortcut.show();
    } else {
      this.#shortcut.command = undefined;
      this.#shortcut.hide();
    }
  }

  update(state: ViewState | undefined, sessions: SessionSnapshot[] = []): void {
    this.#revision = state?.revision;
    this.#roots.clear();
    this.#current.clear();
    this.#action = undefined;
    const f = state?.foundation;
    const invalid = !!state?.issues?.length;
    this.#legacy = !!state && !f && !invalid;
    this.setContext("legacy", this.#legacy);
    this.setContext("hasTarget", !!f && !invalid);
    this.setContext("hasMembers", !!f?.members.length);
    this.setContext("hasProfiles", !!f?.profiles.length);
    this.setContext("knownHost", !!state?.ssh?.host);
    for (const lane of ["app", "shell"])
      this.setContext(
        lane === "app" ? "hasApplication" : "hasShell",
        sessions.some((s) => s.lane === lane && ["running", "starting"].includes(s.view.status)),
      );
    if (!state || this.#legacy) this.#lastTarget = undefined;
    this.#launch = undefined;
    if (state && this.#legacy) {
      for (const view of Object.keys(legacy) as (keyof typeof legacy)[])
        this.#roots.set(view, legacy[view](state));
    }
    if (state && f && !invalid) {
      const { projects, action, active } = projectTree(state, f);
      this.#launch = f.delivery && !state.loading ? action.button : undefined;
      this.#roots.set("project", projects);
      this.#roots.set("sessions", sessionTree(state, sessions, action.flags));
      this.#roots.set("target", deviceTree(state));
      const host = state.ssh?.connected ? state.ssh.host : "Offline";
      const target = (f.alias ?? state.project) + " · " + state.environment;
      this.#lastTarget = target;
      const caption = [host, target, action.status !== "Offline" && action.status]
        .filter(Boolean)
        .join(" / ");
      this.#status.text = "$(target) " + caption.replaceAll("$(", "\\$(");
      this.#status.command = "jetanvil.selectTarget";
      const release = f.explorer?.rows.find((row) => row.key === active)?.releaseId;
      this.#status.tooltip = [
        "Select active target",
        f.workspace,
        f.profile,
        target,
        host,
        f.device && "Logical target · " + f.device,
        f.process?.app?.status === "running" && "Running · " + f.process.app.releaseId,
        release && "Deployed · " + release,
        action.detail,
      ]
        .filter(Boolean)
        .join("\n");
      // A running program or service needs nothing. The target item already shows its state.
      if (action.next && action.next !== "processFocus" && action.next !== "viewService") {
        const { text, title, command } = shortcut(action.next);
        this.#shortcut.text = text;
        this.#shortcut.tooltip = [title, host, target].join(" · ");
        this.#action = { title, command, arguments: [String(state.revision)] };
      }
    } else if (state && invalid) {
      this.#roots.set("project", [
        {
          kind: "error",
          id: "issues",
          label: "Configuration error",
          icon: "error",
          description: this.#lastTarget && "Last target · " + this.#lastTarget,
          tooltip: state.issues?.[0]?.message,
          click: "openYaml",
        },
      ]);
      this.#roots.set("sessions", sessionTree(state, sessions));
      this.#roots.set("target", deviceTree(state));
    }
    this.setEntry(this.#entry);
    const remember = (row: SidebarNode) => {
      this.#issued.add(row);
      this.#current.add(row);
      row.children?.forEach(remember);
    };
    for (const rows of this.#roots.values()) for (const row of rows) if ("kind" in row) remember(row);
    const titles = this.#legacy ? legacyHeadings : headings;
    const count = sessions.filter((s) => s.view.status !== "lost").length;
    for (const [view, tree] of this.#trees) {
      const title = titles[view as keyof typeof titles];
      if (title && tree.title !== title) tree.title = title;
      if (view === "sessions") {
        tree.description = count ? String(count) : undefined;
        tree.message =
          this.#current.size && !sessions.length
            ? "No active sessions" + (this.#lastTarget ? " · " + this.#lastTarget : "")
            : undefined;
      }
    }
    this.#changed.fire();
    this.updateShortcut();
    const operation = this.#legacy ? this.#status : this.#progress;
    this.#progress.hide();
    this.#progress.command = undefined;
    if (!state) {
      this.#status.command = undefined;
      this.#status.hide();
      return;
    }
    const execution = state.execution;
    if (state.discovery?.busy) {
      const progress = state.discovery.busy === "project" ? state.foundation?.delivery?.progress : undefined;
      operation.command = "jetanvil.cancelProbe";
      operation.text =
        "$(sync~spin) JetAnvil · " +
        (state.discovery.step ??
          {
            inspect: "Inspecting device",
            check: "Checking for Jetson",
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
          }[state.discovery.busy]);
      operation.tooltip = [progress?.path, "Cancel the device operation"].filter(Boolean).join("\n");
      operation.show();
    }
    // A busy V2 operation has its own cancellation item. Keep the selector stable.
    if (!invalid && (f || state.discovery?.busy)) {
      if (f) this.#status.show();
      return;
    }
    if (invalid) {
      this.#status.command = "jetanvil.openYaml";
      this.#status.text = "$(error) JetAnvil · Configuration error";
      this.#status.tooltip = state.issues?.[0]?.message;
    } else if (execution?.status === "running" || execution?.status === "canceling") {
      this.#status.command = "jetanvil.showLogs";
      this.#status.text = `$(sync~spin) JetAnvil · ${execution.environment} · ${executionLabel(execution)}`;
      this.#status.tooltip = "Show local rehearsal logs for " + execution.project;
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
