import type { SessionRef, SessionSnapshot } from "./processes.ts";
import {
  deployedLabel,
  gitStatusLabel,
  knownRelease,
  processPhases,
  releaseLabel,
  serviceBadge,
  serviceRunning,
  type ExplorerRow,
  type FoundationView,
  type ProcessView,
  type ViewState,
} from "./protocol.ts";

type Target = { key: string; alias?: string; environment: string };
export type SidebarNode = {
  readonly id: string;
  readonly kind:
    "workspace" | "project" | "environment" | "session" | "host" | "terminal" | "resource" | "web" | "error";
  readonly label: string;
  readonly icon: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly target?: Target;
  readonly session?: SessionRef;
  readonly section?: ViewState["deviceSection"];
  readonly flags?: string[];
  readonly click?: string;
  readonly children?: SidebarNode[];
};

function rowStatus(row?: ExplorerRow) {
  if (!row) return;
  const service = serviceBadge(row);
  if (service) return service.label;
  if (row.app?.status === "lost") return row.app.pid ? "Unknown" : "Launch failed";
  if (row.app && !["exited", "stopped"].includes(row.app.status)) return phase(row.app);
  if (row.busy) return "In use";
}

function phase(view: ProcessView) {
  if (view.status === "lost") return "Unknown";
  if (view.status !== "running") return processPhases[view.status];
  return view.paused ? "Paused" : view.native || view.mode === "debug" ? "Debugging" : "Running";
}

const labels = {
  projectBuild: ["Build", "tools"],
  projectPreview: ["Preview Changes", "diff"],
  projectDeploy: ["Deploy Files", "cloud-upload"],
  updateProjectLink: ["Update Project Link", "link"],
  // The Python extension and Code Runner use the plain triangle for local runs in the same toolbar.
  processStart: ["Run Project", "vm-running"],
  processFocus: ["Show", "terminal"],
  nativeDebug: ["Debug in VS Code", "debug-alt"],
  installDebugpy: ["Install debugpy", "cloud-download"],
  viewService: ["View Service", "server-process"],
  sshConnect: ["Connect via SSH", "remote"],
} as const;
type Action = keyof typeof labels;

export function shortcut(action: Action) {
  const [title, icon] = labels[action];
  return { text: "$(" + icon + ") " + title, title, command: "jetanvil." + action };
}

// Presentation only. ProjectDelivery and ProjectSessions still authorize every operation.
export function projectState(state: ViewState, foundation: FoundationView, row?: ExplorerRow) {
  const { delivery, process } = foundation;
  const { build, plan } = delivery ?? {};
  const flags: string[] = [];
  const online = !!state.ssh?.connected;
  const app = process?.app;
  const running = app?.status === "running";
  const unconfirmed = app?.status === "lost" && !!app.pid;
  const busy = !!state.discovery?.busy;
  const service = serviceRunning(row?.service?.status);
  const locked = service || !!row?.busy || app?.status === "starting" || app?.status === "stopping";
  const idle = !locked && !running && !unconfirmed;
  const result = (status: string, next?: Action, detail?: string) => {
    if (next && !busy) flags.push("next-" + next);
    return { status, next: busy ? undefined : next, flags, detail, idle };
  };
  if (state.loading) return result("Checking…");
  if (!delivery || state.discovery?.allowed === false) return result("Read-only");
  if (process?.type === "python" && process.entry) flags.push("openEntry");
  flags.push("settings");
  if (state.dirty) return result("Save YAML", undefined, "Save jetanvil.yaml first.");
  // The release on the device can start while local changes still wait for a build or review.
  if (
    online &&
    idle &&
    process?.entry &&
    !delivery.blocked &&
    row?.releaseId &&
    row.integrity === "verified" &&
    !row.error
  )
    flags.push("runDeployed");
  const targetBuild = build?.location === "target";
  if (build?.commands.length && (online || !targetBuild)) flags.push("projectBuild");
  if (build && build.status !== "built") {
    if (targetBuild && !online) return result("Connect to build", "sshConnect");
    if (!build.commands.length) return result("Check build", undefined, build.error);
    return result(
      build.status === "failed" ? "Rebuild" : "Build",
      "projectBuild",
      [build.host, build.system, build.error].filter(Boolean).join(" · "),
    );
  }
  if (delivery.blocked) return result("Blocked", undefined, delivery.blocked);
  if (!online) return result("Offline", "sshConnect");
  flags.push("projectPreview");
  if (!plan || delivery.error) return result("Preview", "projectPreview", delivery.error);
  const detail = [
    gitStatusLabel(plan.metadata, "preview"),
    plan.needed.length + " to upload",
    plan.removed.length + " to omit",
  ].join(" · ");
  if (!plan.current) {
    flags.push("projectDeploy");
    return result("Deploy", "projectDeploy", detail);
  }
  if (!plan.previous) return result("Preview", "projectPreview");
  if (plan.linkPending && !plan.linkUpdated) flags.push("updateProjectLink");
  if (process) {
    if (!process.shellBlocked && !["starting", "stopping"].includes(process.shell?.status ?? ""))
      flags.push("processShell");
    if (running) {
      const reason = app.native
        ? process.nativeBlocked
        : app.mode === "debug"
          ? process.debugBlocked
          : process.blocked;
      if (!reason && !locked) flags.push("processRestart");
    } else if (!locked && process.entry && !unconfirmed) {
      if (!process.blocked) flags.push("processStart");
      if (process.type === "python" && !process.debugBlocked) flags.push("processDebug");
      if (!process.nativeBlocked) {
        const tool = process.debugpy;
        if (process.type === "python") flags.push("checkDebugpy");
        if (
          tool?.status === "missing" ||
          tool?.status === "damaged" ||
          (tool?.status === "error" && tool.retryInstall)
        )
          flags.push("installDebugpy");
        else if (tool?.status !== "checking" && tool?.status !== "installing") flags.push("nativeDebug");
      }
    }
  }
  if (flags.includes("updateProjectLink"))
    return result("Update Link", "updateProjectLink", delivery.linkName);
  if (running) return result(phase(app), "processFocus");
  if (service) return result(rowStatus(row) ?? "Service", "viewService");
  if (unconfirmed)
    return result("Unknown", undefined, "Check the host before reconnecting and previewing again.");
  if (locked) return result(rowStatus(row) ?? "Check sessions");
  if (flags.includes("processStart")) return result("Ready", "processStart", detail);
  if (flags.includes("nativeDebug")) return result("Debug", "nativeDebug", process?.blocked);
  if (flags.includes("installDebugpy")) return result("Install debugpy", "installDebugpy");
  return result("Review runtime", undefined, process?.blocked);
}

export function projectTree(state: ViewState, f: FoundationView) {
  const active = f.projectId + "/" + state.environment;
  const observations = new Map(f.explorer?.rows.filter((r) => r.member).map((r) => [r.key, r]));
  const action = projectState(state, f, observations.get(active));
  const members: FoundationView["members"] = f.members.length
    ? f.members
    : [
        {
          name: state.project,
          alias: state.project,
          environment: state.environment,
          projectId: f.projectId,
          environments: state.environments,
        },
      ];
  const projects = members.map((m): SidebarNode => {
    const key = m.projectId + "/" + m.environment;
    const target = { key, alias: f.members.length ? m.alias : undefined, environment: m.environment };
    const selected = key === active;
    const row = observations.get(key);
    const label = target.alias ?? m.name;
    const status = rowStatus(row) ?? m.status;
    const running =
      row?.app && ["starting", "running", "stopping"].includes(row.app.status)
        ? row.app.releaseId
        : undefined;
    const deployed = row?.releaseId ? deployedLabel(row, row.releaseId) : undefined;
    const release =
      row && running && running !== row.releaseId
        ? [deployedLabel(row, running), deployed && "Deployed " + deployed].filter(Boolean).join(" · ")
        : deployed;
    const flags = selected ? ["active", ...action.flags] : ["inactive"];
    if (row) {
      flags.push("inspect");
      if (row.dependencies) flags.push("pythonEnvironment");
      if (row.directory && state.ssh?.connected) flags.push("remote");
      if (selected && state.ssh?.connected && row.webApps && !state.dirty) {
        flags.push("addWebApp");
        if (row.webApps.length) flags.push("openWebApp");
      }
    }
    const options = m.environments ?? (selected ? state.environments : [m.environment]);
    const children =
      options.length > 1
        ? options.map((env): SidebarNode => {
            const mapped = env === m.environment;
            const locked = !!f.profile && !mapped;
            const profiles =
              m.profilesByEnvironment && Object.hasOwn(m.profilesByEnvironment, env)
                ? (m.profilesByEnvironment[env] ?? [])
                : [];
            const description = locked ? "Via Profile" : mapped ? (selected ? "Active" : "Selected") : "";
            return {
              kind: "environment",
              id: "environment:" + m.projectId + "/" + env,
              label: env,
              icon: locked ? "lock" : mapped ? "check" : "circle-outline",
              description,
              tooltip: [m.name, env, locked ? profiles.join(", ") || "No profile mapping" : description].join(
                " · ",
              ),
              flags: locked
                ? ["profile"]
                : [mapped && selected ? "active" : "inactive", ...(mapped && row ? ["inspect"] : [])],
              target: { ...target, key: m.projectId + "/" + env, environment: env },
              click: locked ? "switchProfile" : "setActiveTarget",
            };
          })
        : undefined;
    const next = selected && action.status !== status ? action.status : undefined;
    return {
      kind: "project",
      id: "project:" + m.projectId,
      label,
      target,
      flags,
      children,
      click: "setActiveTarget",
      icon: selected ? "target" : status ? "circle-filled" : "project",
      // Narrow sidebars cut the end. Keep the state ahead of the version.
      description: [m.environment, selected && "Target", status ?? next, release, status && next]
        .filter(Boolean)
        .join(" · "),
      tooltip: [
        selected ? "Active target" : "Set active target",
        m.name,
        m.alias,
        m.environment,
        state.ssh?.host,
        status,
        release,
        selected && action.detail,
        row?.error,
        row?.app?.error,
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
  const root: SidebarNode = {
    id: "workspace",
    kind: "workspace",
    label: f.workspace ?? "Workspace",
    icon: "root-folder-opened",
    description: f.profile ?? "No Profile",
    children: projects,
    flags: [...(f.profiles.length ? ["profile"] : []), ...(f.explorer?.orchestration ? ["group"] : [])],
    tooltip: [f.workspace, f.profile, f.device && "Logical target · " + f.device].filter(Boolean).join(" · "),
  };
  return { projects: f.members.length ? [root] : projects, action, active };
}

export function sessionTree(state: ViewState, sessions: SessionSnapshot[], restart: boolean): SidebarNode[] {
  const explorer = state.foundation?.explorer;
  const rows = new Map(explorer?.rows.map((row) => [row.key, row]));
  return sessions.map(({ key, lane, token, view, label }) => {
    const row = rows.get(key);
    const live = view.status !== "lost";
    const kind = lane === "shell" ? "Shell" : view.native ? "Debug" : view.mode === "debug" ? "pdb" : "App";
    const name = row ? [row.alias ?? row.name, row.environment, kind].join(" · ") : label;
    const deployed = row?.releaseId;
    const version = (id: string) => releaseLabel(id, knownRelease(row, id));
    const description = [
      row && !row.member && "Session only",
      phase(view),
      version(view.releaseId),
      deployed && deployed !== view.releaseId && "Deployed " + version(deployed),
      view.pid && (view.native ? "Adapter PID " : "PID ") + view.pid,
    ]
      .filter(Boolean)
      .join(" · ");
    const flags = live ? ["show"] : ["lost"];
    if (live && view.status !== "stopping") flags.push(lane);
    if (row?.member && live) {
      flags.push("inspect");
      if (row.active && lane === "app" && restart) flags.push("processRestart");
      if (lane === "app" && view.status === "running" && row.webApps?.length && !state.dirty)
        flags.push("openWebApp");
      if (explorer && lane === "app" && (!explorer.pinned || explorer.logKey === key)) {
        flags.push("logs");
        if (view.mode === "run" && view.status === "running" && view.sessionId)
          flags.push(explorer.logKey === key && explorer.output ? "unfollow" : "follow");
      }
    }
    return {
      kind: "session",
      id: "session:" + token,
      label: name,
      description,
      flags,
      tooltip: [
        state.ssh?.host,
        name,
        description,
        view.releaseId,
        deployed && "Deployed " + deployed,
        row && !row.member && "Switch back to this environment or profile to start a new session.",
        !live && "Termination unconfirmed. Check the host before restarting.",
      ]
        .filter(Boolean)
        .join("\n"),
      session: { key, lane, token },
      icon: !live
        ? "warning"
        : lane === "shell"
          ? "terminal"
          : view.paused
            ? "debug-pause"
            : view.native
              ? "debug-alt"
              : "run",
      click: live ? "showSession" : undefined,
    };
  });
}

export function deviceTree(state: ViewState): SidebarNode[] {
  const f = state.foundation;
  const explorer = f?.explorer;
  const online = !!state.ssh?.connected;
  if (!state.ssh || (!online && !f?.delivery)) return [];
  const children: SidebarNode[] = [];
  function resource(
    section: NonNullable<ViewState["deviceSection"]>,
    label: string,
    icon: string,
    description?: string,
  ) {
    children.push({
      id: "resource:" + section,
      kind: "resource",
      label,
      icon,
      description,
      section,
      click: "openResource",
      flags: [section],
    });
  }
  if (online)
    children.push({
      id: "terminal",
      kind: "terminal",
      label: "Open Remote Terminal",
      icon: "terminal",
      description: "SSH login",
      tooltip:
        "Open or focus the full SSH login shell of " + state.ssh.host + ".\nNo deployment is required.",
      click: "remoteTerminal",
    });
  if (online && explorer) {
    resource("monitor", "Monitoring / Hardware", "pulse", explorer.architecture);
    if (explorer.headless)
      resource("headless", "Headless Environment", "device-desktop", explorer.headless.result?.display);
    if (explorer.jetpack) resource("jetpack", "JetPack Compatibility", "versions", explorer.jetpack.status);
    if (explorer.orchestration) resource("group", "Services / Health", "server-process");
    else resource("service", "Services / Health", "server-process", f?.alias ?? state.project);
    if (explorer.forwarding)
      resource("ports", "Forwarded Ports", "plug", String(explorer.forwarding.ports.length));
    const apps = explorer.rows.find((row) => row.active)?.webApps;
    if (apps?.length) {
      const target = f?.alias ?? state.project;
      const forwarded = apps.filter((app) => app.local).length + " of " + apps.length;
      children.push({
        id: "webApps",
        kind: "web",
        label: "Web Applications",
        icon: "globe",
        description: target + " · " + forwarded,
        tooltip: [
          "Open a page of the active target · " + target,
          forwarded + " forwarded",
          ...apps.map((app) => app.name),
        ].join("\n"),
        flags: state.dirty ? [] : ["openWebApp"],
        click: state.dirty ? undefined : "openWebApp",
      });
    }
    if (explorer.apt) resource("packages", "System Packages", "package", explorer.apt.status);
    if (explorer.rosInstall) resource("ros", "ROS 2", "symbol-namespace", explorer.rosInstall.distribution);
    resource("manager", "SSH User Session", "account", explorer.userManager?.state);
  }
  const host = state.ssh.host;
  return [
    {
      kind: "host",
      // VS Code keeps the collapsed state of a known ID. A new connection should show its resources.
      id: online ? "ssh:connected" : "ssh:offline",
      label: host ?? "SSH",
      icon: online ? "remote" : "debug-disconnect",
      description: [online ? "Connected" : "Offline", f?.device && "Logical target · " + f.device]
        .filter(Boolean)
        .join(" · "),
      tooltip: [
        online ? host : host && "Last host · " + host,
        state.ssh.error,
        f?.device && "Logical target · " + f.device,
      ]
        .filter(Boolean)
        .join("\n"),
      flags: online ? ["connected"] : host ? ["offline", "reconnect"] : ["offline"],
      children,
      click: online ? undefined : "sshConnect",
    },
  ];
}
