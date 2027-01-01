import { readFileSync } from "node:fs";
import type * as vscode from "vscode";
import { expect, it, vi } from "vitest";
import { lifecycleGraph, parseProject, planLifecycle } from "@jetanvil/core";
import { scenarioLabels, type FoundationView, type ViewState } from "../src/protocol.ts";
import { shortcut, type SidebarNode } from "../src/sidebar.ts";
import type { LaunchArguments } from "../src/arguments.ts";
import type { SessionSnapshot } from "../src/processes.ts";
import { NativeViews, pickEnvironment } from "../src/views.ts";

const host = vi.hoisted(() => ({
  enabled: false,
  config: vi.fn(),
  execute: vi.fn(),
  progress: { text: "", command: "", tooltip: "", hide: vi.fn(), show: vi.fn(), dispose: vi.fn() },
  status: { tooltip: "", text: "", command: "", hide: vi.fn(), show: vi.fn(), dispose: vi.fn() },
  shortcut: {
    text: "",
    command: undefined as vscode.Command | undefined,
    hide: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  },
  register: vi.fn(),
  choose: vi.fn(),
  badges: undefined as vscode.FileDecorationProvider | undefined,
}));

vi.mock("vscode", () => ({
  ThemeIcon: class {},
  Uri: { from: (parts: object) => ({ ...parts }) },
  EventEmitter: class {
    fire() {}
    dispose() {}
  },
  StatusBarAlignment: { Left: 1 },
  commands: { executeCommand: host.execute },
  workspace: { getConfiguration: () => ({ get: () => host.enabled }), onDidChangeConfiguration: host.config },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  window: {
    createStatusBarItem: (id: string) =>
      id === "jetanvil.projectAction"
        ? host.shortcut
        : id === "jetanvil.operation"
          ? host.progress
          : host.status,
    createTreeView: (id: string, options: { treeDataProvider: unknown }) => {
      host.register(id, options.treeDataProvider);
      return { title: "Legacy title", dispose() {} };
    },
    showQuickPick: host.choose,
    registerFileDecorationProvider: (provider: vscode.FileDecorationProvider) => {
      host.badges = provider;
      return { dispose() {} };
    },
  },
}));

const project = parseProject(
  readFileSync(new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url), "utf8"),
);

function state(environment = project.defaultEnvironment): ViewState {
  const plan = planLifecycle(project, { environment, tasks: ["configure"] });
  return {
    revision: 1,
    project: project.name,
    environments: [...project.environments.keys()],
    environment,
    available: lifecycleGraph(plan.configuration.inference!.engine).nodes.map((node) => node.id),
    requested: ["configure"],
    source: { kind: "none" },
    tab: "plan",
    dirty: false,
    loading: false,
    preview: { plan, fields: [], lineage: [], explanations: {} },
  };
}

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

type Menu = { command?: string; submenu?: string; when: string; group: string };

// Exercise the contributed when clauses against real context values, including flag order.
function menu(view: string, row: vscode.TreeItem, inline = true): string[] {
  const entries: Menu[] = manifest.contributes.menus["view/item/context"];
  return entries
    .filter(
      (e) =>
        e.group.startsWith("inline") === inline &&
        e.when.startsWith("view == jetanvil." + view + " && ") &&
        new RegExp(e.when.split("/")[1]!).test(row.contextValue ?? ""),
    )
    .map((e) => (e.command ?? e.submenu!).replace("jetanvil.", ""));
}

function setup() {
  vi.clearAllMocks();
  host.enabled = false;
  const views = new NativeViews({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  const providers = new Map(host.register.mock.calls.map(([id, provider]) => [id, provider]));
  const provider = (id: string) => providers.get("jetanvil." + id);
  const nodes = (id: string, parent?: SidebarNode): SidebarNode[] => provider(id).getChildren(parent);
  const rows = (id: string, parent?: SidebarNode): vscode.TreeItem[] =>
    nodes(id, parent).map(provider(id).getTreeItem);
  const projects = () => rows("project", nodes("project")[0]);
  return { views, rows, nodes, projects };
}

it("registers the English code-first sidebar in order and keeps v1 rehearsal titles", () => {
  const { views } = setup();
  const sections: { id: string; name: string; when?: string }[] = manifest.contributes.views.jetanvil.filter(
    (s: { when?: string }) => s.when !== "jetanvil.legacy",
  );
  expect(sections.map((s) => s.name)).toEqual(["Projects", "Sessions", "Device"]);
  expect(views.titles()).toEqual(Object.fromEntries(sections.map((s) => [s.id, s.name])));
  views.update(state());
  expect(views.titles()).toEqual({
    "jetanvil.project": "Project and Environments",
    "jetanvil.tasks": "Project Tasks",
    "jetanvil.target": "Target",
    "jetanvil.inspect": "Inspect",
  });
});

it("submits a single task per command and drops Build when switching to existing Engine", () => {
  const { views, rows } = setup();
  views.update(state());
  expect(rows("tasks").map((item) => item.command?.arguments)).toEqual([
    ["configure"],
    ["prepare"],
    ["build"],
    ["deploy"],
    ["run"],
    ["verify"],
  ]);
  expect(rows("tasks").every((item) => item.command?.command === "jetanvil.preview")).toBe(true);
  expect(rows("project").find((item) => item.label === "orin-nano-release")?.command?.arguments).toEqual([
    "orin-nano-release",
  ]);
  expect(rows("target")[0]?.label).toBe("Unbound");
  views.update({ ...state("orin-nano-release"), source: { kind: "simulation", scenario: "model-changed" } });
  expect(rows("tasks").some((item) => item.label === "Build")).toBe(false);
  expect(rows("target")[0]?.description).toBe(scenarioLabels["model-changed"]);
  expect(host.status.command).toBe("jetanvil.selectEnvironment");
  expect(host.status.text).toContain("orin-nano-release · Simulated");
});

it("distinguishes imported simulations and clears stale commands after errors or project removal", () => {
  const { views, rows } = setup();
  const current = state();
  current.source = { kind: "imported", label: "test.json" };
  current.preview!.device = { source: "simulated" };
  views.update(current);
  expect(host.status.text).toContain("Imported simulation");
  views.update({ ...current, issues: [{ code: "schema", path: "/version", message: "Invalid version" }] });
  expect(rows("tasks")).toEqual([]);
  expect(rows("inspect")).toEqual([]);
  expect(host.status.command).toBe("jetanvil.openYaml");
  views.update(undefined);
  expect(rows("project")).toEqual([]);
  expect(host.status.hide).toHaveBeenCalled();
});

it("returns only a chosen environment name and preserves cancellation", async () => {
  host.choose.mockResolvedValueOnce({ label: "orin-nano-release" });
  expect(await pickEnvironment(state())).toBe("orin-nano-release");
  expect(await pickEnvironment(state())).toBeUndefined();
});

it("shows task progress and links the status bar to logs only during execution", () => {
  const { views, rows } = setup();
  const current = state();
  current.source = { kind: "simulation", scenario: "first" };
  current.requested = ["build"];
  current.execution = {
    id: "execution-1",
    project: current.project,
    environment: current.environment,
    requested: ["build"],
    status: "running",
    startedAt: 10,
    logs: [],
    droppedLogs: 0,
    tasks: [
      { id: "configure", status: "succeeded" },
      { id: "prepare", status: "skipped" },
      { id: "build", status: "running" },
    ],
  };
  views.update(current);
  expect(
    rows("tasks")
      .slice(0, 3)
      .map((row) => row.description),
  ).toEqual(["Succeeded", "Skipped", "Running"]);
  expect(rows("inspect").find((row) => row.id === "logs")).toMatchObject({
    label: "Execution Log",
    description: "Running · Build",
    command: { command: "jetanvil.showLogs" },
  });
  expect(host.status.command).toBe("jetanvil.showLogs");
  expect(host.status.text).toContain("Running · Build");
  views.update({ ...current, execution: { ...current.execution, status: "canceling" } });
  expect(host.status.text).toContain("Canceling");
  views.update({
    ...current,
    execution: { ...current.execution, status: "canceled", tasks: [{ id: "build", status: "canceled" }] },
  });
  expect(host.status.command).toBe("jetanvil.selectEnvironment");
  expect(rows("tasks").find((row) => row.id === "build")?.description).toBe("Canceled");
  views.update({ ...state("orin-nano-release"), execution: current.execution });
  expect(rows("tasks").some((row) => row.description === "Skipped")).toBe(false);
});

it("registers English rehearsal commands with mutually exclusive action states", () => {
  expect(JSON.stringify(manifest.contributes)).not.toMatch(/\p{Script=Han}/u);
  const enabled = new Map(
    manifest.contributes.commands.map((c: { command: string; enablement?: string }) => [
      c.command,
      c.enablement,
    ]),
  );
  expect(enabled.get("jetanvil.execute")).toBe("jetanvil.canExecute");
  expect(enabled.get("jetanvil.cancel")).toBe("jetanvil.busy && !jetanvil.probing");
  expect(enabled.has("jetanvil.showLogs")).toBe(true);
  expect(enabled.get("jetanvil.selectEnvironment")).toBe("!jetanvil.busy");
  expect(enabled.get("jetanvil.preview")).toBe("!jetanvil.busy");
});

function workspaceState() {
  const current: ViewState = {
    ...state(),
    project: "autoaim-replay",
    environment: "default",
    environments: ["default"],
    ssh: { connected: true, host: "super-test" },
    foundation: {
      projectId: "a",
      workspace: "Offline video replay",
      profiles: ["replay"],
      profile: "replay",
      alias: "autoaim",
      members: [
        { alias: "autoaim", name: "autoaim-replay", projectId: "a", environment: "default" },
        { alias: "comm", name: "comm-replay", projectId: "b", environment: "default", status: "Running" },
      ],
      adapters: ["python"],
      bindings: [],
      pending: [],
      dependencies: [],
      isolation: [],
      lock: "Not created",
      process: { type: "python", entry: "RV_Autoaim_2026/start.py" },
      delivery: { directory: "projects/a", mode: "managed", override: false },
      explorer: { selected: "a/default", logKey: "a/default", rows: [], events: [], pinned: false },
    },
  };
  const f = current.foundation!;
  f.explorer!.selected = "b/default";
  f.explorer!.rows = f.members.map(({ alias, name, projectId, environment }) => ({
    alias,
    name,
    projectId: projectId!,
    environment,
    key: projectId + "/" + environment,
    active: projectId === "a",
    member: true,
    directory: "projects/" + projectId,
  }));
  return { current, f, delivery: f.delivery!, process: f.process! };
}

const confirmed = { current: true, previous: "d".repeat(64), needed: [], removed: [], files: [] };

it("keeps the active target independent of the project inspected in Compare Projects", () => {
  const { views, nodes, rows, projects } = setup();
  const { current, f } = workspaceState();
  f.explorer!.rows[1]!.releaseId = confirmed.previous;
  views.update(current);
  expect(rows("project")).toMatchObject([{ label: f.workspace, description: "replay", collapsibleState: 2 }]);
  expect(menu("project", rows("project")[0]!)).toEqual(["switchProfile"]);
  const [active, other] = projects();
  expect(projects().map((p) => p.label)).toEqual(["autoaim", "comm"]);
  // The icon marks the target. A screen reader hears it with the environment.
  expect(active!.description).toBe("Preview");
  expect(active!.accessibilityInformation?.label).toBe("autoaim, Preview, active target, default");
  expect(menu("project", active!)).toEqual(["projectPreview"]);
  expect(menu("project", active!, false)).toEqual(
    expect.arrayContaining(["openEntry", "openYaml", "viewUninstall"]),
  );
  expect(other!.description).toContain("Running");
  expect(other!.tooltip).toContain("dddddddddddd");
  expect(menu("project", other!)).toEqual(["viewDetails"]);
  expect(menu("project", other!, false)).toContain("setActiveTarget");
  expect(menu("project", other!, false)).toContain("openYaml");
  expect(menu("project", other!, false)).not.toContain("viewUninstall");
  const member = nodes("project", nodes("project")[0])[1]!;
  expect(other!.command?.command).toBe("jetanvil.setActiveTarget");
  expect(other!.command?.arguments?.[0]).toBe(member);
  expect(member.target).toEqual({ key: "b/default", alias: "comm", environment: "default" });
  expect(host.status.text).toContain("super-test / autoaim · default");
  expect(host.execute).toHaveBeenCalledWith("setContext", "jetanvil.hasProfiles", true);
  expect(rows("tasks")).toEqual([]);
  expect(rows("inspect")).toEqual([]);
});

it("routes profile-locked environments through the profile picker only", () => {
  const { views, nodes, rows } = setup();
  const { current, f } = workspaceState();
  const member = f.members[1]!;
  member.environments = ["default", "release"];
  member.profilesByEnvironment = { release: ["production"] };
  f.profiles.push("production");
  views.update(current);
  const environments = () => rows("project", nodes("project", nodes("project")[0])[1]);
  expect(environments()[0]?.description).toBe("Selected");
  expect(menu("project", environments()[0]!, false)).toContain("viewDetails");
  const locked = environments()[1]!;
  expect(locked.command?.command).toBe("jetanvil.switchProfile");
  expect(locked.tooltip).toContain("production");
  expect(menu("project", locked, false)).toEqual(["switchProfile"]);
  delete f.profile;
  views.update(current);
  expect(environments()[1]!.command).toMatchObject({
    command: "jetanvil.setActiveTarget",
    arguments: [{ target: { key: "b/release", alias: "comm", environment: "release" } }],
  });
});

it("exposes standalone environments without workspace or profile actions", () => {
  const { views, nodes, rows } = setup();
  const { current, f } = workspaceState();
  delete f.profile;
  delete f.workspace;
  delete f.alias;
  f.profiles = [];
  f.members = [];
  current.ssh = { connected: false };
  current.environments = ["default", "release"];
  views.update(current);
  expect(rows("project")).toMatchObject([{ label: current.project, collapsibleState: 1 }]);
  const environments = rows("project", nodes("project")[0]);
  expect(environments.map((r) => r.label)).toEqual(current.environments);
  expect(environments[0]?.description).toBe("Active");
  expect(environments[1]?.command).toMatchObject({
    command: "jetanvil.setActiveTarget",
    arguments: [{ target: { key: "a/release" } }],
  });
  expect(menu("project", rows("project")[0]!, false)).toContain("openEntry");
  expect(menu("project", rows("project")[0]!, false)).not.toContain("switchProfile");
  expect(host.status.command).toBe("jetanvil.selectTarget");
  expect(host.status.text).toContain("Offline / autoaim-replay · default");
  expect(host.execute).toHaveBeenCalledWith("setContext", "jetanvil.hasMembers", false);
});

it("keeps host actions and resources separate from the verified project shell", () => {
  const { views, rows, nodes, projects } = setup();
  const { current, f, delivery } = workspaceState();
  f.device = "jetson-orin";
  delivery.plan = confirmed;
  views.update(current);
  const device = rows("target")[0]!;
  expect(device.label).toBe("super-test");
  expect(device.description).toContain("Logical target · jetson-orin");
  expect(menu("target", device, false)).toContain("remoteTerminal");
  expect(menu("project", projects()[0]!, false)).toContain("processShell");
  const [terminal, ...resources] = nodes("target", nodes("target")[0]);
  const [login, ...others] = rows("target", nodes("target")[0]);
  expect(resources.map((n) => n.section)).toEqual(expect.arrayContaining(["monitor", "manager", "service"]));
  expect(others.every((r) => r.command?.command === "jetanvil.openResource")).toBe(true);
  // Inline icons stay hidden until the pointer reaches the row. The login is a labeled row of its own.
  expect(menu("target", device)).toEqual([]);
  expect(login).toMatchObject({ label: "Remote Terminal", description: "Not open" });
  expect(login!.tooltip).toContain("super-test");
  expect(login!.command).toMatchObject({ command: "jetanvil.remoteTerminal", arguments: [terminal] });
  expect(menu("target", login!, false)).toEqual([]);
  // It needs a connection only, before any project has been inspected on the device.
  views.update({ ...current, foundation: { ...f, explorer: undefined, delivery: undefined } });
  expect(rows("target", nodes("target")[0]).map((r) => r.label)).toEqual(["Remote Terminal"]);
  views.update({ ...current, ssh: { ...current.ssh!, terminal: true } });
  expect(rows("target", nodes("target")[0])[0]!.description).toBe("Open");
  views.update(current);
  // VS Code would keep a known row collapsed after connecting, which hides every resource.
  expect(device.collapsibleState).toBe(2);
  const connected = device.id;
  views.update({ ...current, ssh: { connected: false, host: "super-test" } });
  expect(rows("target")[0]!.id).not.toBe(connected);
  expect(menu("target", rows("target")[0]!, false)).toContain("sshReconnect");
  // One click returns to the last device. Only a new user has to choose one.
  expect(rows("target")[0]!.command?.command).toBe("jetanvil.sshReconnect");
  expect(menu("project", projects()[0]!)).toEqual(["sshReconnect"]);
  expect(nodes("target", nodes("target")[0])).toEqual([]);
  expect(menu("project", projects()[0]!, false)).not.toContain("processShell");
  // Before the first connection the row itself says what a click does.
  views.update({ ...current, ssh: { connected: false } });
  const first = rows("target")[0]!;
  expect(first.label).toBe("Connect via SSH");
  expect(first.description).toBe("Logical target · jetson-orin");
  expect(first.command?.command).toBe("jetanvil.sshConnect");
  expect(rows("target")).toHaveLength(1);
});

it("keeps the checks that need no device in reach while offline", () => {
  const { views, rows, nodes } = setup();
  const { current, f } = workspaceState();
  const offline = { ...current, ssh: { connected: false, host: "super-test" } };
  const explorer = { ...f.explorer!, jetpack: { status: "compatible" }, apt: { status: "blocked" } };
  views.update({ ...offline, foundation: { ...f, explorer: explorer as never } });
  expect(rows("target").map((r) => [r.label, r.description])).toEqual([
    ["super-test", "Offline"],
    ["JetPack Compatibility", "compatible"],
    ["System Packages", "blocked"],
  ]);
  expect(nodes("target").map((n) => n.section)).toEqual([undefined, "jetpack", "packages"]);
  expect(
    rows("target")
      .slice(1)
      .map((r) => r.command?.command),
  ).toEqual(Array(2).fill("jetanvil.openResource"));
  // Projects without system packages have nothing to compare.
  views.update({
    ...offline,
    foundation: { ...f, explorer: { ...explorer, apt: { status: "empty" } } as never },
  });
  expect(rows("target").map((r) => r.label)).toEqual(["super-test", "JetPack Compatibility"]);
});

function withWebApps(rows: NonNullable<FoundationView["explorer"]>["rows"]) {
  for (const row of rows)
    row.webApps = [
      {
        id: "demo",
        name: "Demo",
        devicePort: 8000,
        path: "/",
        protocol: "http",
        routes: [],
        localOnly: false,
        onRun: false,
      },
    ];
}

it("scopes web application commands to the active project and display checks to the SSH device", () => {
  const { views, rows, nodes, projects } = setup();
  const { current, f } = workspaceState();
  const explorer = f.explorer!;
  explorer.headless = {};
  withWebApps(explorer.rows);
  views.update(current);
  const actions = (index: number) =>
    menu("project", projects()[index]!, false).filter((action) => action.endsWith("WebApp"));
  expect(actions(0)).toEqual(["openWebApp", "addWebApp"]);
  expect(actions(1)).toEqual([]);
  const device = rows("target", nodes("target")[0]).find((row) => row.label === "Headless Environment");
  expect(menu("target", device!, false)).toContain("checkHeadless");
  explorer.rows[0]!.webApps = [];
  views.update(current);
  expect(actions(0)).toEqual(["addWebApp"]);
  views.update({ ...current, ssh: { connected: false } });
  expect(actions(0)).toEqual([]);
});

it("shows the active target's pages under Device and opens a session's own page from Sessions", () => {
  const { views, rows, nodes } = setup();
  const { current, f } = workspaceState();
  const explorer = f.explorer!;
  const page = () => rows("target", nodes("target")[0]).find((row) => row.label === "Web Applications");
  views.update(current);
  expect(page()).toBeUndefined();
  withWebApps(explorer.rows);
  explorer.rows[1]!.webApps![0]!.local = 15001;
  views.update(current);
  // The other project's forward never counts toward the active target.
  expect(page()).toMatchObject({
    description: "autoaim · 0 of 1",
    command: { command: "jetanvil.openWebApp" },
  });
  expect(menu("target", page()!, false)).toEqual(["openWebApp", "addWebApp", "viewDetails"]);
  explorer.rows[0]!.webApps![0]!.local = 15000;
  views.update(current);
  expect(page()?.description).toBe("autoaim · 1 of 1");
  const other = session("b/default");
  const actions = (s: SessionSnapshot) => {
    views.update(current, [s]);
    return menu("sessions", rows("sessions")[0]!, false);
  };
  expect(actions(other)).toContain("openWebApp");
  expect(nodes("sessions")[0]!.session?.key).toBe("b/default");
  // Each page is listed under its own program with its address. One click opens it.
  const listed = () => rows("sessions", nodes("sessions")[0]);
  expect(rows("sessions")[0]!.collapsibleState).toBe(2);
  expect(listed()).toMatchObject([
    { label: "Demo", description: "localhost:15001", command: { command: "jetanvil.openWebApp" } },
  ]);
  expect(listed()[0]!.command!.arguments).toEqual([nodes("sessions", nodes("sessions")[0])[0]]);
  expect(nodes("sessions", nodes("sessions")[0])[0]).toMatchObject({
    page: "demo",
    session: { key: "b/default", lane: "app" },
  });
  expect(menu("sessions", listed()[0]!, false)).toEqual(["openWebApp"]);
  delete explorer.rows[1]!.webApps![0]!.local;
  views.update(current, [other]);
  expect(listed()[0]!.description).toBe("Not forwarded");
  views.update(current, [{ ...other, view: { ...other.view, native: "python", paused: true } }]);
  expect(listed()[0]).toMatchObject({ description: "Waits at the breakpoint" });
  expect(listed()[0]!.tooltip).toContain("after you continue the program");
  // VS Code keeps a known row collapsed. The row gets a new ID when its pages appear and keeps it while paused.
  const paused = rows("sessions")[0]!.id;
  views.update(current, [other]);
  expect(rows("sessions")[0]!.id).toBe(paused);
  views.update(current, [{ ...other, view: { ...other.view, status: "starting" } }]);
  expect(rows("sessions")[0]!.id).not.toBe(paused);
  expect(rows("sessions")[0]!.collapsibleState).toBeFalsy();
  views.update(current, [{ ...other, view: { ...other.view, status: "stopping" } }]);
  expect(listed()).toEqual([]);
  expect(actions({ ...other, view: { ...other.view, status: "stopping" } })).not.toContain("openWebApp");
  expect(actions(session("b/default", "shell"))).not.toContain("openWebApp");
  explorer.rows[1]!.webApps = [];
  expect(actions(other)).not.toContain("openWebApp");
  current.dirty = true;
  views.update(current);
  expect(page()?.command).toBeUndefined();
  expect(menu("target", page()!, false)).toEqual(["viewDetails"]);
});

it("offers the verified deployed release without a local build or preview, only while the target is idle", () => {
  const { views, projects } = setup();
  const { current, f, delivery, process } = workspaceState();
  const row = f.explorer!.rows[0]!;
  const offered = () => {
    views.update(current);
    const item = projects()[0]!;
    const flag = item.contextValue!.includes(":runDeployed:");
    expect(menu("project", item, false).includes("runOptions")).toBe(flag);
    return flag;
  };
  expect(offered()).toBe(false);
  row.releaseId = confirmed.previous;
  row.integrity = "verified";
  expect(offered()).toBe(true);
  delivery.build = {
    status: "ready",
    system: "cmake",
    location: "local",
    host: "ubuntu",
    source: ".",
    directory: "build",
    commands: [["cmake", "--build", "build"]],
    log: [],
  };
  process.type = "binary";
  expect(offered()).toBe(true);
  expect(menu("project", projects()[0]!)).toEqual(["projectBuild"]);
  delete delivery.build;
  row.integrity = "changed";
  expect(offered()).toBe(false);
  row.integrity = "verified";
  row.busy = true;
  expect(offered()).toBe(false);
  row.busy = false;
  process.app = session().view;
  expect(offered()).toBe(false);
  delete process.app;
  delivery.blocked = "Frozen lock mismatch";
  expect(offered()).toBe(false);
  delete delivery.blocked;
  current.dirty = true;
  expect(offered()).toBe(false);
  current.dirty = false;
  current.ssh = { connected: false };
  expect(offered()).toBe(false);
  // The submenu lists the action itself under the same condition.
  const options: Menu[] = manifest.contributes.menus["jetanvil.runOptions"];
  expect(options.find((item) => item.command === "jetanvil.runDeployed")?.when).toContain("/:runDeployed:/");
});

it("limits editor actions to one mapped source, with one run button that follows the state", () => {
  const { views } = setup();
  const { current, process, delivery } = workspaceState();
  const entry = "/work/autoaim/RV_Autoaim_2026/start.py";
  const context = (name: string) =>
    host.execute.mock.calls.findLast(([, key]) => key === "jetanvil." + name)?.[2] as string[];
  const mapped = () => context("runEntry");
  const button = () => (mapped().length ? context("runMode") : undefined);
  const toolbar: Menu[] = manifest.contributes.menus["editor/title"];
  const items = toolbar.filter((item) => item.when.includes("resourcePath"));
  // The JetAnvil page keeps its device actions in its own toolbar. No other editor shows them.
  for (const { when } of toolbar.filter((item) => !items.includes(item)))
    expect(when).toMatch(/^activeWebviewPanelId == 'jetanvil.workspace' && jetanvil.projectV2/);
  const modes = ["processStart", "deployRun", "processRestart", "deployRestart"];
  expect(items.map((item) => (item.command ?? item.submenu!).replace("jetanvil.", ""))).toEqual([
    ...modes,
    "runMenu",
    "plan",
  ]);
  // Only one of the four shows at a time, always in the same place, with the other ways to run beside it.
  const shown = items.filter((item) => item.group.startsWith("navigation"));
  expect(shown.map((item) => item.when.split("jetanvil.runMode == ")[1])).toEqual([...modes, undefined]);
  expect(shown.map((item) => item.group.split("@")[1])).toEqual(["1", "1", "1", "1", "2"]);
  const more: Menu[] = manifest.contributes.menus["jetanvil.runMenu"];
  expect(more.slice(0, 4).map((item) => item.when)).toEqual(modes.map((id) => "jetanvil.runMode == " + id));
  expect(more.slice(4).map((item) => item.command)).toEqual([
    "jetanvil.runArguments",
    "jetanvil.nativeDebug",
    "jetanvil.debugArguments",
  ]);
  // The Python extension and Code Runner add plain triangles here, and those run the file on the workstation.
  const { icon } = manifest.contributes.commands.find(
    (c: { command: string }) => c.command === "jetanvil.processStart",
  );
  expect(icon).toBe("$(vm-running)");
  for (const { when } of items) {
    expect(when).toContain("isWorkspaceTrusted");
    expect(when).toContain("resourcePath in jetanvil.runEntry");
  }
  views.update(current);
  expect(mapped()).toEqual([]);
  views.setEntry(entry);
  expect(button()).toBe("processStart");
  // A missing connection or preview keeps the action. The host explains the next step.
  views.update({ ...current, ssh: { connected: false } });
  expect(button()).toBe("processStart");
  delivery.plan = { ...confirmed, current: false, needed: [0] };
  views.update(current);
  expect(button()).toBe("deployRun");
  process.app = session().view;
  views.update(current);
  expect(button()).toBe("deployRestart");
  delivery.plan = confirmed;
  views.update(current);
  expect(button()).toBe("processRestart");
  // The state is unclear while a program starts, stops or lost its connection.
  for (const status of ["starting", "stopping", "lost"] as const) {
    process.app = { ...session().view, status };
    views.update(current);
    expect(mapped(), status).toEqual([]);
  }
  process.app = { ...session().view, status: "exited" };
  views.update(current);
  expect(button()).toBe("processStart");
  views.update({ ...current, loading: true });
  expect(mapped()).toEqual([]);
  views.update({ ...current, foundation: undefined, issues: [{ code: "x", path: "", message: "Invalid" }] });
  expect(mapped()).toEqual([]);
  views.update(current);
  expect(mapped()).toEqual([entry]);
  views.setEntry();
  expect(mapped()).toEqual([]);
  views.setEntry(entry);
  views.update(undefined);
  expect(mapped()).toEqual([]);
});

it("shows one name and icon for an action in menus, tooltips, the status bar and the palette", () => {
  type Command = { command: string; title: string; icon?: string; shortTitle?: string };
  const commands = new Map<string, Command>(
    manifest.contributes.commands.map((c: Command) => [c.command, c] as const),
  );
  // VS Code ignores shortTitle in tree menus and tooltips, so a second name would only show up there.
  expect([...commands.values()].filter((c) => c.shortTitle)).toEqual([]);
  for (const action of [
    "projectBuild",
    "projectPreview",
    "projectDeploy",
    "updateProjectLink",
    "processStart",
    "processRestart",
    "deployRun",
    "deployRestart",
    "goBack",
    "nativeDebug",
    "installDebugpy",
    "viewService",
    "sshConnect",
  ] as const) {
    const { text, title, command } = shortcut(action);
    const declared = commands.get(command)!;
    expect(title).toBe(declared.title);
    expect(text).toBe(declared.icon + " " + declared.title);
  }
  // Inline actions without an icon would be an empty gap.
  const inline: Menu[] = manifest.contributes.menus["view/item/context"];
  for (const { command } of inline.filter((item) => item.group.startsWith("inline")))
    expect(commands.get(command!)?.icon, command).toMatch(/^\$\([a-z-]+\)$/);
  // Each Project version sees only its own name for the two shared tabs.
  const palette: Menu[] = manifest.contributes.menus.commandPalette;
  const when = (id: string) => palette.find((item) => item.command === "jetanvil." + id)?.when;
  expect(commands.get("jetanvil.plan")?.title).toBe("Open Release Review");
  expect([when("plan"), when("configuration")]).toEqual(["!jetanvil.legacy", "!jetanvil.legacy"]);
  expect([when("taskPlan"), when("configurationSources")]).toEqual(["jetanvil.legacy", "jetanvil.legacy"]);
});

it("rejects forged and obsolete tree elements even after a same-revision refresh", () => {
  const { views, nodes } = setup();
  const { current } = workspaceState();
  views.update(current);
  const workspace = nodes("project")[0]!;
  const old = nodes("project", workspace)[0]!;
  expect(views.resolve(old, current.revision)).toBe(old);
  expect(views.resolve(old, current.revision + 1)).toBeUndefined();
  expect(views.issued({ ...old })).toBe(false);
  expect(views.resolve({ ...old }, current.revision)).toBeUndefined();
  views.update(current);
  expect(views.issued(old)).toBe(true);
  expect(views.resolve(old, current.revision)).toBeUndefined();
  expect(nodes("project", workspace)).toEqual([]);
});

it("keeps target selection stable and cancellation separate from the optional action shortcut", () => {
  const { views, projects } = setup();
  const { current, delivery } = workspaceState();
  views.update(current);
  expect(host.shortcut.command).toBeUndefined();
  host.enabled = true;
  host.config.mock.calls[0]![0]({
    affectsConfiguration: (key: string) => key === "jetanvil.showProjectAction",
  });
  expect(host.shortcut.command).toMatchObject({ command: "jetanvil.projectPreview", arguments: ["1"] });
  delivery.progress = { phase: "upload", path: "model.onnx", bytes: 64, total: 256 };
  views.update({ ...current, discovery: { allowed: true, devices: [], busy: "project" } });
  expect(host.status.command).toBe("jetanvil.selectTarget");
  expect(host.progress.command).toBe("jetanvil.cancelProbe");
  expect(host.progress.text).toContain("Uploading · File 25%");
  delivery.progress.all = { bytes: 90 * 1024 ** 2, total: 248.5 * 1024 ** 2 };
  views.update({ ...current, discovery: { allowed: true, devices: [], busy: "project" } });
  expect(host.progress.text).toContain("Uploading 36% of 248.5 MiB");
  expect(host.progress.tooltip).toContain("model.onnx");
  expect(host.progress.show).toHaveBeenCalled();
  expect(host.shortcut.command).toBeUndefined();
  expect(menu("project", projects()[0]!)).toEqual([]);
  views.update(current);
  expect(host.progress.command).toBeUndefined();
  expect(host.shortcut.command?.command).toBe("jetanvil.projectPreview");
  views.update(undefined);
  expect(host.shortcut.command).toBeUndefined();
  expect(host.status.hide).toHaveBeenCalled();
});

it("shares build, preview, deploy, link, run and debug gates with the optional shortcut", () => {
  const { views, projects } = setup();
  const { current, delivery, process } = workspaceState();
  host.enabled = true;
  const expectActions = (...commands: string[]) => {
    views.update(current);
    const row = projects()[0]!;
    expect(menu("project", row)).toEqual(commands);
    expect(host.shortcut.command).toMatchObject({
      command: "jetanvil." + commands[0],
      arguments: [String(current.revision)],
    });
    return row;
  };
  delivery.build = {
    status: "ready",
    system: "python",
    location: "local",
    host: "ubuntu",
    source: ".",
    directory: "build",
    commands: [["python3", "-m", "compileall"]],
    log: [],
  };
  expectActions("projectBuild");
  delivery.build.status = "built";
  expectActions("projectPreview");
  current.revision++;
  delivery.plan = { ...confirmed, current: false, needed: [0], removed: ["old.py"] };
  expect(expectActions("projectDeploy").tooltip).toContain("1 to upload · 1 to omit");
  current.revision++;
  delivery.linkName = "Autoaim_2026";
  delivery.plan = { ...confirmed, linkPending: true };
  expect(expectActions("updateProjectLink").tooltip).toContain(delivery.linkName);
  delivery.plan.linkUpdated = true;
  process.debugpy = { status: "missing", provider: null };
  const row = expectActions("processStart", "installDebugpy");
  expect(menu("project", row, false)).toContain("runOptions");
  process.debugpy = { status: "installing" };
  expectActions("processStart");
  process.debugpy = { status: "ready", provider: "private" };
  expectActions("processStart", "nativeDebug");
});

it("offers one review for changed files and the start, wherever the program stands", () => {
  const { views, projects, rows } = setup();
  const { current, f, delivery, process } = workspaceState();
  host.enabled = true;
  const row = f.explorer!.rows[0]!;
  const show = () => {
    views.update(current, process.app ? [{ ...session(), view: process.app }] : []);
    return projects()[0]!;
  };
  const next = () => menu("project", show());
  delivery.plan = { ...confirmed, current: false, needed: [0] };
  process.waiting = {};
  expect(next()).toEqual(["deployRun"]);
  expect(host.shortcut.command?.command).toBe("jetanvil.deployRun");
  expect(menu("project", show(), false)).toEqual(
    expect.arrayContaining(["deployRun", "runArguments", "nativeDebug", "projectDeploy", "runOptions"]),
  );
  expect(menu("project", show(), false)).not.toContain("processStart");
  // The first deployment asks twice, but it still starts from the same place.
  delivery.plan.previous = null;
  expect(next()).toEqual(["deployRun"]);
  delivery.plan.previous = confirmed.previous;

  const using = (launch: LaunchArguments) => {
    row.app = process.app = { ...session().view, launch };
    views.update(current, [{ ...session(), view: process.app, launch }]);
    return rows("sessions")[0]!;
  };
  using({ args: [], source: "default" });
  expect(next()).toEqual(["deployRestart"]);
  const running = using({ args: ["--fast"], source: "own" });
  // A click on the row shows the terminal, so the restart takes the first place.
  expect(menu("sessions", running)).toEqual(["deployRestart", "stopSession"]);
  expect(menu("sessions", running, false)).toEqual(
    expect.arrayContaining([
      "showSession",
      "deployRestart",
      "runArguments",
      "debugArguments",
      "saveArguments",
    ]),
  );
  expect(running.description).toBe("Running · dddddddddddd · own arguments");
  expect(running.tooltip).toContain("Arguments: --fast");
  const secret = using({ args: ["--token", "abc"], source: "own" });
  expect(secret.tooltip).toContain("Arguments: --token •••");
  expect(menu("sessions", secret, false)).not.toContain("saveArguments");
  const night = using({ args: ["--source", "night.mp4"], source: "preset", preset: "night" });
  expect(night.description).toBe("Running · dddddddddddd · night");
  const plain = using({ args: [], source: "default" });
  expect(plain.description).toBe("Running · dddddddddddd");
  expect(plain.tooltip).toContain("Arguments: none");

  // Files that could not run afterwards are only deployed.
  process.waiting = { blocked: "Check runtime.entry." };
  expect(next()).toEqual(["projectDeploy"]);
  delete process.app;
  delete row.app;
  expect(next()).toEqual(["projectDeploy"]);
  process.waiting = {};
  row.service = { status: { state: "active" } } as unknown as typeof row.service;
  expect(next()).toEqual(["projectDeploy"]);
});

it("offers the last working release after a program stopped right at its start", () => {
  const { views, projects } = setup();
  const { current, f, delivery, process } = workspaceState();
  host.enabled = true;
  const row = f.explorer!.rows[0]!;
  delivery.plan = confirmed;
  const next = () => {
    row.app = process.app;
    views.update(current);
    return menu("project", projects()[0]!);
  };
  process.app = { ...session().view, status: "exited", exitCode: 1, failed: { seconds: 0.4 } };
  expect(next()).toContain("processStart");
  process.app.failed!.back = "c".repeat(64);
  expect(next()).toEqual(["goBack"]);
  expect(host.shortcut.command?.command).toBe("jetanvil.goBack");
  expect(host.status.text).toContain("Stopped at start");
  // After a repair the new files come first, and the way back stays in the menu.
  delivery.plan = { ...confirmed, current: false, needed: [0] };
  process.waiting = {};
  expect(next()).toEqual(["deployRun"]);
  expect(menu("project", projects()[0]!, false)).toContain("goBack");
  delete process.app.failed;
  expect(next()).toEqual(["deployRun"]);
  expect(menu("project", projects()[0]!, false)).not.toContain("goBack");
});

it("shows that files are compared in the background without taking the run button away", () => {
  const { views, projects } = setup();
  const { current, delivery } = workspaceState();
  host.enabled = true;
  views.setEntry("/work/start.py");
  delivery.checking = true;
  views.update(current);
  const row = projects()[0]!;
  expect(row.description).toBe("Checking files");
  expect(menu("project", row)).toEqual([]);
  expect(menu("project", row, false)).toContain("projectPreview");
  expect(host.shortcut.command).toBeUndefined();
  expect(host.execute).toHaveBeenLastCalledWith("setContext", "jetanvil.runMode", "processStart");
  // The status bar names the current step of a start.
  views.update({
    ...current,
    discovery: { allowed: true, devices: [], busy: "process", step: "Stopping #001" },
  });
  expect(host.progress.text).toBe("$(sync~spin) JetAnvil · Stopping #001");
});

it("puts the state ahead of the version, which narrow sidebars cut first", () => {
  const { views, projects } = setup();
  const { current, f, delivery, process } = workspaceState();
  const row = f.explorer!.rows[0]!;
  row.releaseId = confirmed.previous;
  row.labels = [
    { releaseId: confirmed.previous, number: 8, createdAt: 1, files: 1, bytes: 1, kind: "source" },
    { releaseId: "e".repeat(64), number: 9, createdAt: 2, files: 1, bytes: 1, kind: "source" },
  ];
  delivery.plan = confirmed;
  const description = () => {
    views.update(current);
    return projects()[0]!.description;
  };
  expect(description()).toBe("Ready · #008");
  row.app = process.app = session().view;
  expect(description()).toBe("Running · #008");
  row.releaseId = "e".repeat(64);
  delete delivery.plan;
  expect(description()).toBe("Running · #008 · Deployed #009 · Preview");
  // Name the environment only where there is a choice, after everything that changes.
  f.members[0]!.environments = ["default", "release"];
  expect(description()).toBe("Running · #008 · Deployed #009 · Preview · default");
});

it("draws waiting changes and an outdated program at the edge of the row, where nothing cuts them", () => {
  const { views, projects } = setup();
  const { current, f, delivery, process } = workspaceState();
  const row = f.explorer!.rows[0]!;
  const badge = () => {
    views.update(current);
    const uri = projects()[0]!.resourceUri;
    const token = undefined as unknown as vscode.CancellationToken;
    return uri && host.badges!.provideFileDecoration(uri, token);
  };
  row.releaseId = confirmed.previous;
  delivery.plan = confirmed;
  expect(badge()).toBeUndefined();
  delivery.plan = { ...confirmed, current: false, needed: [0], removed: ["old.py"] };
  expect(badge()).toEqual({ badge: "2", tooltip: "2 files to deploy" });
  delivery.plan.needed = Array.from({ length: 400 }, (_, index) => index);
  expect(badge()).toMatchObject({ badge: "99", tooltip: "401 files to deploy" });
  current.dirty = true;
  expect(badge()).toBeUndefined();
  current.dirty = false;
  // Released files are in place, but the program still runs the previous version.
  delivery.plan = { ...confirmed, previous: "e".repeat(64) };
  row.releaseId = "e".repeat(64);
  row.app = process.app = session().view;
  expect(badge()).toEqual({ badge: "!", tooltip: "eeeeeeeeeeee is deployed but not running" });
  expect(menu("project", projects()[0]!)).toEqual(["processRestart"]);
  expect(host.badges!.provideFileDecoration({ scheme: "file" } as vscode.Uri, undefined!)).toBeUndefined();
});

it("requires SSH for target builds and permits local builds offline", () => {
  const { views, projects } = setup();
  const { current, delivery } = workspaceState();
  current.ssh = { connected: false };
  delivery.build = {
    status: "ready",
    system: "python",
    location: "target",
    host: "super-test",
    source: ".",
    directory: "build",
    commands: [["python3", "-m", "compileall"]],
    log: [],
  };
  views.update(current);
  expect(menu("project", projects()[0]!)).toEqual(["sshConnect"]);
  expect(menu("project", projects()[0]!, false)).not.toContain("projectBuild");
  delivery.build.location = "local";
  views.update(current);
  expect(menu("project", projects()[0]!)).toEqual(["projectBuild"]);
});

it("hides launch and shell actions when configuration or delivery is unsafe", () => {
  const { views, projects } = setup();
  const { current, delivery } = workspaceState();
  host.enabled = true;
  delivery.plan = confirmed;
  function check(expected?: string) {
    views.update(current);
    const row = projects()[0]!;
    expect(menu("project", row)).toEqual(expected ? [expected] : []);
    expect(host.shortcut.command?.command).toBe(expected && "jetanvil." + expected);
    for (const action of ["processStart", "nativeDebug", "processShell", "projectDeploy"])
      expect(menu("project", row, false)).not.toContain(action);
  }
  current.loading = true;
  check();
  current.loading = false;
  current.dirty = true;
  check();
  current.dirty = false;
  delivery.blocked = "Frozen lock mismatch";
  check();
  delete delivery.blocked;
  delivery.error = "Remote release changed";
  check("projectPreview");
  delete delivery.error;
  delivery.plan = { ...confirmed, previous: null };
  check("projectPreview");
  current.discovery = { allowed: false, devices: [] };
  check();
});

function session(key = "a/default", lane: SessionSnapshot["lane"] = "app"): SessionSnapshot {
  return {
    key,
    lane,
    token: key + "-" + lane,
    label: key + " " + lane,
    view: {
      status: "running",
      mode: lane === "shell" ? "shell" : "run",
      releaseId: confirmed.previous,
      pid: 105,
    },
  };
}

it("binds mixed versions and cross-environment controls to the original session", () => {
  const { views, rows, nodes, projects } = setup();
  const { current, f, process, delivery } = workspaceState();
  delivery.plan = confirmed;
  const app = session();
  process.app = { ...app.view, mode: "debug", native: "python", paused: true };
  const shell = session("a/release", "shell");
  const row = f.explorer!.rows[0]!;
  row.app = process.app;
  row.releaseId = "e".repeat(64);
  f.explorer!.rows.push({
    ...row,
    key: shell.key,
    environment: "release",
    member: false,
    active: false,
    app: undefined,
    shell: shell.view,
  });
  views.update(current, [{ ...app, view: process.app }, shell]);
  const [debug, other] = rows("sessions");
  expect(debug!.description).toContain("Paused · dddddddddddd · Deployed eeeeeeeeeeee");
  expect(debug!.description).not.toContain("PID");
  expect(debug!.tooltip).toContain("Adapter PID 105");
  expect(projects()[0]?.description).toContain("Paused · dddddddddddd · Deployed eeeeeeeeeeee");
  expect(menu("project", projects()[0]!)).toEqual(["processFocus"]);
  expect(menu("sessions", debug!)).toEqual(["processRestart", "stopSession"]);
  expect(menu("sessions", debug!, false)).toContain("processRestart");
  expect(other!.label).toContain("release · Shell");
  expect(other!.description).toContain("Session only");
  expect(menu("sessions", other!)).toEqual(["showSession", "closeSessionShell"]);
  expect(menu("sessions", other!, false)).not.toContain("processRestart");
  expect(nodes("sessions")[1]!.session).toEqual({ key: shell.key, lane: "shell", token: shell.token });
  expect(host.execute).toHaveBeenCalledWith("setContext", "jetanvil.hasShell", true);
  delete delivery.plan;
  views.update(current, [app, shell]);
  expect(menu("sessions", rows("sessions")[0]!, false)).not.toContain("processRestart");
  expect(menu("sessions", rows("sessions")[0]!)).toContain("stopSession");
});

it("keeps live controls and the last target visible when configuration breaks", () => {
  const { views, rows } = setup();
  const { current } = workspaceState();
  const app = session();
  views.update(current, [app]);
  views.update(
    {
      ...current,
      foundation: undefined,
      issues: [{ code: "schema", path: "/version", message: "Invalid version" }],
    },
    [app],
  );
  expect(rows("project")[0]).toMatchObject({
    label: "Configuration error",
    description: "Last target · autoaim · default",
    command: { command: "jetanvil.openYaml" },
  });
  expect(host.status.command).toBe("jetanvil.openYaml");
  expect(menu("sessions", rows("sessions")[0]!)).toEqual(["showSession", "stopSession"]);
  expect(menu("sessions", rows("sessions")[0]!, false)).not.toContain("processRestart");
  expect(host.execute).toHaveBeenCalledWith("setContext", "jetanvil.hasTarget", false);
});

it("offers refresh instead of stop or restart for unconfirmed session termination", () => {
  const { views, rows, projects } = setup();
  const { current, process, delivery } = workspaceState();
  delivery.plan = confirmed;
  const app = session();
  process.app = { ...app.view, status: "lost" };
  views.update(current, [{ ...app, view: process.app }]);
  const lost = rows("sessions")[0]!;
  expect(lost.command).toBeUndefined();
  expect(lost.description).toContain("Unknown");
  expect(lost.tooltip).toContain("Termination unconfirmed");
  expect(menu("sessions", lost)).toEqual([]);
  expect(menu("sessions", lost, false)).toEqual(["refreshDevice"]);
  expect(menu("project", projects()[0]!)).toEqual([]);
  expect(host.execute).toHaveBeenCalledWith("setContext", "jetanvil.hasApplication", false);
});

it("keeps log actions on the matching ordinary application and honors pinned logs", () => {
  const { views, rows } = setup();
  const { current, f } = workspaceState();
  const app = session();
  const running = { ...app, view: { ...app.view, sessionId: "own" } };
  const explorer = f.explorer!;
  function actions(s: SessionSnapshot) {
    views.update(current, [s]);
    return menu("sessions", rows("sessions")[0]!, false);
  }
  expect(actions(running)).toEqual(expect.arrayContaining(["viewLogs", "followSession"]));
  explorer.output = [];
  expect(actions(running)).toContain("unfollowSession");
  explorer.pinned = true;
  explorer.logKey = "b/default";
  expect(actions(running)).not.toContain("viewLogs");
  expect(actions(running)).not.toContain("followSession");
  explorer.pinned = false;
  expect(actions({ ...running, view: { ...running.view, mode: "debug" } })).not.toContain("followSession");
  expect(actions(session("a/default", "shell"))).not.toContain("viewLogs");
});

it("allows retry after a failed launch without a PID and blocks a service conflict", () => {
  const { views, projects } = setup();
  const { current, f, delivery, process } = workspaceState();
  delivery.plan = confirmed;
  process.app = { ...session().view, status: "lost", pid: undefined, error: "Failed to start" };
  const row = f.explorer!.rows[0]!;
  row.app = process.app;
  views.update(current);
  expect(menu("project", projects()[0]!)).toContain("processStart");
  expect(projects()[0]?.tooltip).toContain("Failed to start");
  delete row.app;
  delete process.app;
  row.service = {
    status: {
      projectId: "a",
      environment: "default",
      directory: "projects/a",
      unit: "jetanvil-a-default.service",
      available: true,
      linger: false,
      revision: "c".repeat(64),
      releaseId: confirmed.previous,
      lockDigest: null,
      state: "active",
      enabled: true,
      restart: "on-failure",
      pid: 120,
      restarts: 1,
      startedAt: 12345678,
    },
  };
  views.update(current);
  expect(menu("project", projects()[0]!)).toEqual(["viewService"]);
  expect(menu("project", projects()[0]!, false)).not.toContain("processStart");
  expect(projects()[0]?.description).toContain("Service running");
});

it("keeps menu contributions resolvable and the palette scoped to the workflow", () => {
  const { commands, menus, submenus, configuration } = manifest.contributes;
  const ids = new Set(commands.map((c: Menu) => c.command));
  const groups = new Set(submenus.map((s: { id: string }) => s.id));
  expect(ids.size).toBe(commands.length);
  expect(configuration.properties["jetanvil.showProjectAction"].default).toBe(true);
  for (const menu of Object.values(menus) as Menu[][])
    for (const item of menu) {
      if (item.command) expect(ids.has(item.command), item.command).toBe(true);
      else expect(groups.has(item.submenu), item.submenu).toBe(true);
    }
  // Shortcuts and the first-run guide may only point to commands that exist.
  const { keybindings, walkthroughs } = manifest.contributes;
  expect(new Set(keybindings.map((k: { key: string }) => k.key)).size).toBe(keybindings.length);
  for (const { command, key, when, ...rest } of keybindings) {
    expect(ids.has(command), command).toBe(true);
    // The first key hides the same key of other extensions. Code Runner and LaTeX Workshop use Ctrl+Alt+J,
    // PlatformIO and Arduino upload firmware with Ctrl+Alt+U. Check popular extensions before changing it.
    expect(key).toMatch(/^ctrl\+alt\+w [a-z]$/);
    expect(when).toMatch(/^jetanvil\./);
    // Cmd+Alt+W toggles whole words in the find widget on macOS, so no platform has its own key.
    expect(rest).toEqual({});
  }
  for (const path of ["../README.md", "../../../README.md", "../../../README.zh-CN.md"]) {
    const text = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(new Set(text.match(/(?:Ctrl|Cmd)\+Alt\+[A-Z]/g)), path).toEqual(new Set(["Ctrl+Alt+W"]));
  }
  const steps: { description: string; media: { svg: string } }[] = walkthroughs[0].steps;
  expect(steps).toHaveLength(4);
  for (const { description, media } of steps) {
    const links = [...description.matchAll(/\(command:([\w.]+)\)/g)].map((match) => match[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(ids.has(link), link).toBe(true);
    expect(readFileSync(new URL("../" + media.svg, import.meta.url), "utf8")).toContain("aria-label=");
  }
  const palette = new Map(menus.commandPalette.map((m: Menu) => [m.command, m.when]));
  expect(palette.get("jetanvil.run")).toBe("jetanvil.legacy");
  // Run and Debug guide a missing connection. Every other remote action needs one.
  expect(palette.get("jetanvil.processStart")).toBe("jetanvil.projectV2");
  expect(palette.get("jetanvil.addVisualizationSdk")).toBe("jetanvil.projectV2");
  expect(palette.get("jetanvil.nativeDebug")).toBe("jetanvil.projectV2");
  expect(palette.get("jetanvil.runDeployed")).toContain("jetanvil.sshConnected");
  expect(palette.get("jetanvil.stopSession")).toBe("false");
  expect(configuration.properties["jetanvil.checkFilesAutomatically"].default).toBe(true);
  expect(palette.get("jetanvil.runArguments")).toBe("jetanvil.projectV2");
  // Run Project and Restart lead to the same review, so the palette lists each action once.
  expect(palette.get("jetanvil.deployRun")).toBe("false");
  expect(palette.get("jetanvil.deployRestart")).toBe("false");
});
