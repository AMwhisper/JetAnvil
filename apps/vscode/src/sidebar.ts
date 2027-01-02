import { argumentsTag, displayArguments, looksSecret } from "./arguments.ts";
import type { SessionRef, SessionSnapshot } from "./processes.ts";
import {
  deployedLabel,
  gitStatusLabel,
  knownRelease,
  processPhases,
  releaseLabel,
  serviceBadge,
  serviceRunning,
  type CheckState,
  type ExplorerRow,
  type FoundationView,
  type ProcessView,
  type ViewState,
} from "./protocol.ts";

type Target = { key: string; alias?: string; environment: string };
export type SidebarNode = {
  readonly id: string;
  readonly kind:
    | "workspace"
    | "project"
    | "environment"
    | "session"
    | "page"
    | "host"
    | "terminal"
    | "resource"
    | "web"
    | "error";
  readonly label: string;
  readonly icon: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly target?: Target;
  readonly session?: SessionRef;
  /** A configured web page of this session's project. The host resolves its address. */
  readonly page?: string;
  /** Drawn at the right edge, where a narrow sidebar never cuts it. At most two characters. */
  readonly badge?: { readonly text: string; readonly tooltip: string };
  /** Read aloud in addition to the visible text, for states shown only as an icon. */
  readonly spoken?: string;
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
  checkDevice: ["Check for Jetson", "search"],
  openCheck: ["Open Jetson Check", "checklist"],
  openYaml: ["Open jetanvil.yaml", "file-code"],
  projectBuild: ["Build", "tools"],
  projectPreview: ["Preview Changes", "diff"],
  projectDeploy: ["Deploy Files", "cloud-upload"],
  updateProjectLink: ["Update Project Link", "link"],
  // The Python extension and Code Runner use the plain triangle for local runs in the same toolbar.
  processStart: ["Run Project", "vm-running"],
  processRestart: ["Restart…", "debug-restart"],
  deployRun: ["Deploy and Run", "vm-running"],
  deployRestart: ["Deploy and Restart", "debug-restart"],
  goBack: ["Go Back and Run", "history"],
  processFocus: ["Show", "terminal"],
  nativeDebug: ["Debug in VS Code", "debug-alt"],
  installDebugpy: ["Install debugpy", "cloud-download"],
  viewService: ["View Service", "server-process"],
  sshConnect: ["Connect via SSH", "remote"],
  sshReconnect: ["Reconnect SSH", "refresh"],
} as const;
export type Action = keyof typeof labels;

export function shortcut(action: Action) {
  const [title, icon] = labels[action];
  return { text: "$(" + icon + ") " + title, title, command: "jetanvil." + action };
}

/** Items of the adaptation check that still wait for the user. */
export const openItems = (check?: CheckState) => check?.view?.items.filter((item) => !item.done) ?? [];

/** What the adaptation check asks for before the first deployment. Later it never stands in the way. */
export function checkStep(
  check: CheckState | undefined,
  host: string,
): [status: string, next: Action, detail: string] | undefined {
  if (!check?.suggested && !check?.recheck) return;
  const { view } = check;
  if (!view || check.error)
    return [
      "Not checked",
      "checkDevice",
      check.error ?? "Find out what " + host + " needs before the first deployment. This only reads.",
    ];
  if (check.stale)
    return ["Project changed", "checkDevice", "The project changed after the last check."];
  const { length } = openItems(check);
  if (length)
    return [
      length + (length === 1 ? " thing" : " things") + " to do",
      "openCheck",
      view.items.find((item) => !item.done)!.title,
    ];
  if (!view.saved)
    return ["Save packages", "openCheck", "Everything is clear. Save the result to jetanvil.yaml."];
  if (check.recheck)
    return ["Check again", "checkDevice", "The connection is new. Packages on the device are used again."];
}

/** The combined setup is the next step until the deployed release is current or has its packages. Other
 * ways to deploy ask for the packages separately and download them once more. */
export function setupPending({ check, delivery }: FoundationView, row?: ExplorerRow) {
  // The row forgets its release while changed files wait. The comparison still knows it.
  const deployed = delivery?.plan?.previous ?? row?.releaseId;
  const done = deployed && (delivery?.plan?.current || row?.dependencies?.status === "ready");
  return !!check?.setup && !check.setupBlocked && !done;
}

// Presentation only. ProjectDelivery and ProjectSessions still authorize every operation.
export function projectState(state: ViewState, foundation: FoundationView, row?: ExplorerRow) {
  const { delivery, process } = foundation;
  const { build, plan } = delivery ?? {};
  const flags: string[] = [];
  const online = !!state.ssh?.connected;
  // Returning to the last device needs one click. Choosing another one stays in the menus.
  const connect = state.ssh?.host ? "sshReconnect" : "sshConnect";
  const app = process?.app;
  const running = app?.status === "running";
  const unconfirmed = app?.status === "lost" && !!app.pid;
  const failed = app?.status === "exited" ? app.failed : undefined;
  const stopped = "Stopped at start";
  const busy = !!state.discovery?.busy;
  const service = serviceRunning(row?.service?.status);
  const locked = service || !!row?.busy || app?.status === "starting" || app?.status === "stopping";
  const idle = !locked && !running && !unconfirmed;
  // The button on the entry file has one place and follows the state like every other entry.
  const pending = plan?.current === false;
  const button: Action | undefined =
    locked || unconfirmed
      ? undefined
      : running
        ? pending
          ? "deployRestart"
          : "processRestart"
        : pending
          ? "deployRun"
          : "processStart";
  const result = (status: string, next?: Action, detail?: string) => {
    if (next && !busy) flags.push("next-" + next);
    return { status, next: busy ? undefined : next, flags, detail, button };
  };
  if (state.loading) return result("Checking…");
  if (!delivery || state.discovery?.allowed === false) return result("Read-only");
  if (process?.type === "python" && process.entry) flags.push("openEntry");
  if (online && !state.dirty) flags.push("checkDevice");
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
  // The check comes first for a new project. It needs no comparison, which a large project starts by hand. A build
  // can depend on it as well, because it finds the ROS 2 distribution of the device.
  const check =
    online && !plan?.previous ? checkStep(foundation.check, state.ssh?.host ?? "the device") : undefined;
  if (build && build.status !== "built") {
    if (targetBuild && !online) return result("Connect to build", connect);
    if (check && !row?.releaseId) return result(...check);
    if (!build.commands.length) return result("Check build", undefined, build.error);
    return result(
      build.status === "failed" ? "Rebuild" : "Build",
      "projectBuild",
      [build.host, build.system, build.error].filter(Boolean).join(" · "),
    );
  }
  if (delivery.blocked) return result("Blocked", undefined, delivery.blocked);
  if (!online) return result("Offline", connect);
  flags.push("projectPreview");
  // Reads in the background after a save. A start waits for it, so no button is needed meanwhile.
  if (delivery.checking) return result("Checking files", undefined, "Comparing your files with the device.");
  const first =
    check ||
    (setupPending(foundation, row) &&
      !openItems(foundation.check).length &&
      (["Set up", "openCheck", "Install the packages, deploy and start with one confirmation."] as const));
  if (!plan || delivery.error)
    return first && !delivery.error ? result(...first) : result("Preview", "projectPreview", delivery.error);
  const detail = [
    gitStatusLabel(plan.metadata, "preview"),
    plan.needed.length + " to upload",
    plan.removed.length + " to omit",
  ].join(" · ");
  if (!plan.current) {
    flags.push("projectDeploy");
    // One review can deploy and start. A service, an unknown process or files without an entry cannot.
    const { waiting } = process ?? {};
    const reason = running && app.native ? waiting?.nativeBlocked : waiting?.blocked;
    if (!waiting || !button) return first ? result(...first) : result("Deploy", "projectDeploy", detail);
    if (!waiting.nativeBlocked) flags.push("nativeDebug", "debugArguments");
    if (!waiting.debugBlocked) flags.push("processDebug");
    if (reason) return first ? result(...first) : result("Deploy", "projectDeploy", detail);
    flags.push(button, "runArguments");
    if (failed?.back) flags.push("goBack");
    if (first) return result(...first);
    return result(failed ? stopped : "Deploy", button, detail);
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
      if (!reason && !locked) flags.push("processRestart", "runArguments");
    } else if (!locked && process.entry && !unconfirmed && !process.blocked)
      flags.push("processStart", "runArguments");
    // The debugger can also take the place of a program that runs now.
    if (!locked && process.entry && !unconfirmed && !(running && app.native)) {
      if (process.type === "python" && !process.debugBlocked && !(running && app.mode === "debug"))
        flags.push("processDebug");
      if (!process.nativeBlocked) {
        const tool = process.debugpy;
        if (process.type === "python") flags.push("checkDebugpy");
        if (
          tool?.status === "missing" ||
          tool?.status === "damaged" ||
          (tool?.status === "error" && tool.retryInstall)
        )
          flags.push("installDebugpy");
        else if (tool?.status !== "checking" && tool?.status !== "installing")
          flags.push("nativeDebug", "debugArguments");
      }
    }
  }
  if (flags.includes("updateProjectLink"))
    return result("Update Link", "updateProjectLink", delivery.linkName);
  if (running) {
    // The new files are in place, but the program still runs the old ones.
    if (app.releaseId !== plan.previous && flags.includes("processRestart"))
      return result(phase(app), "processRestart", "Restart to use the deployed release.");
    return result(phase(app), "processFocus");
  }
  if (service) return result(rowStatus(row) ?? "Service", "viewService");
  if (unconfirmed)
    return result("Unknown", undefined, "Check the host before reconnecting and previewing again.");
  if (locked) return result(rowStatus(row) ?? "Check sessions");
  if (failed?.back) {
    flags.push("goBack");
    return result(stopped, "goBack", "Start the last release that worked, with the same arguments.");
  }
  if (flags.includes("processStart")) return result(failed ? stopped : "Ready", "processStart", detail);
  if (flags.includes("nativeDebug")) return result("Debug", "nativeDebug", process?.blocked);
  if (flags.includes("installDebugpy")) return result("Install debugpy", "installDebugpy");
  // Without an entry nothing can start, and only the user knows it.
  if (process && !process.entry) return result("No start file", "openYaml", process.blocked);
  return result("Review runtime", undefined, process?.blocked);
}

/** Files that wait for deployment. A changed lock or name alone has no count. */
export function pendingFiles(foundation: FoundationView) {
  const plan = foundation.delivery?.plan;
  return plan && !plan.current ? plan.needed.length + plan.removed.length : 0;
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
    const waiting = selected && state.ssh?.connected && !state.dirty ? pendingFiles(f) : 0;
    const behind = row && running && row.releaseId && running !== row.releaseId;
    const badge = waiting
      ? {
          text: String(Math.min(waiting, 99)),
          tooltip: waiting + (waiting === 1 ? " file" : " files") + " to deploy",
        }
      : behind
        ? { text: "!", tooltip: deployed + " is deployed but not running" }
        : undefined;
    return {
      kind: "project",
      id: "project:" + m.projectId,
      label,
      target,
      flags,
      children,
      click: "setActiveTarget",
      icon: selected ? "target" : status ? "circle-filled" : "project",
      badge,
      spoken: [selected && "active target", m.environment, badge?.tooltip].filter(Boolean).join(", "),
      // Narrow sidebars cut the end. The icon marks the target, so the state comes first.
      description: [status ?? next, release, status && next, options.length > 1 && m.environment]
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
        badge?.tooltip,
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

/** What the active project offers applies to its own running program too. */
const sessionActions = ["processRestart", "deployRestart", "runArguments", "debugArguments"];

export function sessionTree(
  state: ViewState,
  sessions: SessionSnapshot[],
  actions: readonly string[] = [],
): SidebarNode[] {
  const explorer = state.foundation?.explorer;
  const rows = new Map(explorer?.rows.map((row) => [row.key, row]));
  // Name the environment only where a project has more than one to choose from.
  const plural = (projectId: string) =>
    (state.foundation?.members.find((m) => m.projectId === projectId)?.environments ?? state.environments)
      .length > 1;
  return sessions.map(({ key, lane, token, view, label, launch }) => {
    const row = rows.get(key);
    const live = view.status !== "lost";
    // An application is the usual case and has its own icon. Name the others.
    const kind = lane === "shell" ? "Shell" : view.native ? "Debug" : view.mode === "debug" && "pdb";
    const name = row
      ? [row.alias ?? row.name, (!row.member || plural(row.projectId)) && row.environment, kind]
          .filter(Boolean)
          .join(" · ")
      : label;
    const deployed = row?.releaseId;
    const version = (id: string) => releaseLabel(id, knownRelease(row, id));
    const description = [
      row && !row.member && "Session only",
      phase(view),
      version(view.releaseId),
      view.launch && argumentsTag(view.launch),
      deployed && deployed !== view.releaseId && "Deployed " + version(deployed),
    ]
      .filter(Boolean)
      .join(" · ");
    const pages = row?.member && lane === "app" && view.status === "running" ? (row.webApps ?? []) : [];
    const flags = live ? ["show"] : ["lost"];
    if (live && view.status !== "stopping") flags.push(lane);
    if (row?.member && live) {
      flags.push("inspect");
      if (row.active && lane === "app" && view.status === "running") {
        flags.push(...sessionActions.filter((action) => actions.includes(action)));
        if (launch?.source === "own" && !looksSecret(launch.args) && !state.dirty)
          flags.push("saveArguments");
      }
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
      // A session starts without pages. VS Code would keep that known row collapsed and hide them.
      id: "session:" + token + (pages.length ? ":pages" : ""),
      label: name,
      description,
      flags,
      tooltip: [
        state.ssh?.host,
        name,
        row?.environment,
        description,
        view.pid && (view.native ? "Adapter PID " : "PID ") + view.pid,
        launch && "Arguments: " + (displayArguments(launch.args) || "none"),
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
      children: pages.map((app): SidebarNode => {
        const address = app.local ? "localhost:" + app.local : "Not forwarded";
        return {
          kind: "page",
          id: "page:" + token + "/" + app.id,
          label: app.name,
          icon: "globe",
          // A paused program cannot answer. Say so before the page seems broken.
          description: view.paused ? "Waits at the breakpoint" : app.error ? "Needs attention" : address,
          tooltip: [
            app.name + " · " + address,
            view.paused && "The page answers again after you continue the program.",
            app.error,
          ]
            .filter(Boolean)
            .join("\n"),
          flags: state.dirty ? [] : ["openWebApp"],
          session: { key, lane, token },
          page: app.id,
          click: state.dirty ? undefined : "openWebApp",
        };
      }),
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
      label: "Remote Terminal",
      icon: "terminal",
      description: state.ssh.terminal ? "Open" : "Not open",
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
  } else if (explorer) {
    // Both compare the project files with each other first, so they work without a device.
    if (explorer.jetpack) resource("jetpack", "JetPack Compatibility", "versions", explorer.jetpack.status);
    if (explorer.apt && explorer.apt.status !== "empty")
      resource("packages", "System Packages", "package", explorer.apt.status);
  }
  const host = state.ssh.host;
  return [
    {
      kind: "host",
      // VS Code keeps the collapsed state of a known ID. A new connection should show its resources.
      id: online ? "ssh:connected" : "ssh:offline",
      label: host ?? "Connect via SSH",
      icon: online ? "remote" : "debug-disconnect",
      description: [online ? "Connected" : host && "Offline", f?.device && "Logical target · " + f.device]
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
      children: online ? children : [],
      click: online ? undefined : host ? "sshReconnect" : "sshConnect",
    },
    ...(online ? [] : children),
  ];
}
