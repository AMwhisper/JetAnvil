import { readFileSync } from "node:fs";
import type * as vscode from "vscode";
import { expect, it, vi } from "vitest";
import { lifecycleGraph, parseProject, planLifecycle } from "@jetanvil/core";
import { scenarioLabels, type ViewState } from "../src/protocol.ts";
import { NativeViews, pickEnvironment } from "../src/views.ts";

const host = vi.hoisted(() => ({
  status: { text: "", command: "", hide: vi.fn(), show: vi.fn(), dispose: vi.fn() },
  shortcut: {
    text: "",
    command: undefined as vscode.Command | undefined,
    hide: vi.fn(),
    show: vi.fn(),
    dispose: vi.fn(),
  },
  register: vi.fn(),
  choose: vi.fn(),
}));

vi.mock("vscode", () => ({
  ThemeIcon: class {},
  EventEmitter: class {
    fire() {}
    dispose() {}
  },
  StatusBarAlignment: { Left: 1 },
  window: {
    createStatusBarItem: (id: string) => (id === "jetanvil.projectAction" ? host.shortcut : host.status),
    createTreeView: (id: string, options: { treeDataProvider: unknown }) => {
      host.register(id, options.treeDataProvider);
      return { title: "Legacy title", dispose() {} };
    },
    showQuickPick: host.choose,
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

function setup() {
  host.register.mockClear();
  const views = new NativeViews({ subscriptions: [] } as unknown as vscode.ExtensionContext);
  const providers = new Map(host.register.mock.calls.map(([id, provider]) => [id, provider]));
  const rows = (id: string): vscode.TreeItem[] => providers.get("jetanvil." + id).getChildren();
  return { views, rows };
}

it("registers the English code-first sidebar in order and keeps v1 rehearsal titles", () => {
  const { views } = setup();
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const sections: { id: string; name: string; visibility?: string }[] = manifest.contributes.views.jetanvil;
  expect(sections.map((s) => s.name)).toEqual(["Device", "Projects", "Project Actions", "Advanced"]);
  expect(sections.at(-1)?.visibility).toBe("collapsed");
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
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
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

it("shows each workspace project once with its own live status and release tooltip", () => {
  const { views, rows } = setup();
  const current = state();
  const projectId = "b98ed1a1-ab56-4293-993d-a2efe5717fb9";
  const key = projectId + "/dev";
  current.foundation = {
    projectId,
    profiles: ["replay"],
    profile: "replay",
    alias: "clock",
    members: [
      { alias: "clock", name: "Clock", environment: "dev", projectId },
      { alias: "other", name: "Other", environment: "default", projectId: "other" },
    ],
    adapters: [],
    bindings: [],
    pending: [],
    dependencies: [],
    isolation: [],
    lock: "Absent",
    device: "edge",
    explorer: {
      selected: key,
      logKey: key,
      pinned: false,
      events: [],
      rows: [
        {
          key,
          projectId,
          name: "Clock",
          environment: "dev",
          member: true,
          active: true,
          app: { mode: "debug", status: "running", releaseId: "a".repeat(64) },
          releaseId: "b".repeat(64),
          integrity: "verified",
        },
      ],
    },
  };
  views.update(current);
  const [entry] = rows("target");
  const [project, other] = rows("project");
  expect(entry).toMatchObject({ label: "Device Explorer", description: "1 environment" });
  expect(rows("target")).toHaveLength(1);
  expect(project).toMatchObject({
    label: "Clock",
    description: "Debugging · dev",
    tooltip: expect.stringContaining("bbbbbbbbbbbb"),
    command: {
      command: "jetanvil.selectMember",
      arguments: ["clock", String(current.revision)],
    },
  });
  expect(other?.command?.arguments).toEqual(["other", String(current.revision)]);
  expect(other?.description).toBe("default");
  const row = current.foundation.explorer!.rows[0]!;
  delete row.app;
  row.busy = false;
  row.service = {
    status: {
      projectId,
      environment: row.environment,
      directory: "apps/clock",
      unit: "jetanvil-" + projectId + "-dev.service",
      available: true,
      linger: false,
      revision: "c".repeat(64),
      releaseId: row.releaseId!,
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
  expect(rows("project")[0]?.description).toBe("Service running · dev");
  views.update({ ...current, discovery: { busy: "explorer", allowed: true, devices: [] } });
  expect(host.status.text).toContain("Checking project releases");
  expect(host.status.command).toBe("jetanvil.cancelProbe");
  views.update({ ...current, foundation: { ...current.foundation, explorer: undefined } });
  expect(rows("target").some((item) => item.command?.command === "jetanvil.deviceExplorer")).toBe(false);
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
  return { current, f, delivery: f.delivery!, process: f.process! };
}

const confirmed = { current: true, previous: "d".repeat(64), needed: [], removed: [], files: [] };

it("keeps local file navigation explicit and device tools separate from project actions", () => {
  const { views, rows } = setup();
  const { current, process } = workspaceState();
  views.update(current);
  expect(rows("target").map((r) => r.label)).toEqual([
    "super-test",
    "Remote Terminal",
    "Device Explorer",
    "Remote Files",
    "Port Forwarding",
  ]);
  expect(rows("target")[0]).toMatchObject({ description: "Connected", command: undefined });
  expect(
    rows("target")
      .slice(3)
      .map((r) => r.command?.arguments),
  ).toEqual([["1"], ["1"]]);
  expect(rows("project").map((r) => r.id)).toEqual(["member:autoaim", "member:comm", "entry"]);
  expect(rows("project")[1]?.description).toBe("Running");
  expect(rows("project")[2]?.command).toMatchObject({ command: "jetanvil.openEntry", arguments: ["1"] });
  expect(rows("inspect").map((r) => r.label)).toEqual([
    "Project Overview",
    "jetanvil.yaml",
    "Workspace Profile",
    "File Selection",
    "Deployment Directory",
    "Project Link Name",
    "Dependency Review",
    "Manage Remote Sessions",
  ]);
  expect(rows("inspect").find((r) => r.id === "files")?.command?.command).toBe("jetanvil.configuration");
  expect(host.status.command).toBe("jetanvil.selectMember");
  expect(host.status.text).toContain("super-test · autoaim-replay");
  process.type = "binary";
  views.update({ ...current, ssh: { connected: false } });
  expect(rows("project").some((r) => r.id === "entry")).toBe(false);
  expect(rows("target").map((r) => r.label)).toEqual(["Connect via SSH", "Device Explorer"]);
  expect(host.status.text).toContain("Offline");
  expect(host.shortcut.command).toBeUndefined();
});

it("shares build, preview, deploy and launch gates between the tree and next-action shortcut", () => {
  const { views, rows } = setup();
  const { current, delivery, process } = workspaceState();
  const actions = () => {
    views.update(current);
    return rows("tasks").map((r) => r.id);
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
  expect(actions()).toEqual(["projectBuild"]);
  expect(host.shortcut.command).toMatchObject({ command: "jetanvil.projectBuild", arguments: ["1"] });
  delivery.build.status = "built";
  expect(actions()).toEqual(["projectBuild", "projectPreview"]);
  expect(rows("tasks")[1]?.description).toBe("Required");
  expect(host.shortcut.command).toMatchObject({ command: "jetanvil.projectPreview", arguments: ["1"] });
  current.revision++;
  delivery.plan = { ...confirmed, current: false, needed: [0], removed: ["old.py"] };
  expect(actions()).toEqual(["projectBuild", "projectPreview", "projectDeploy"]);
  expect(rows("tasks")[2]?.description).toBe("1 to upload · 1 to omit");
  expect(host.shortcut.command).toMatchObject({ command: "jetanvil.projectDeploy", arguments: ["2"] });
  delivery.progress = { phase: "upload", path: "model.onnx", bytes: 64, total: 256 };
  views.update({ ...current, discovery: { allowed: true, devices: [], busy: "project" } });
  expect(host.status.text).toContain("Uploading · File 25%");
  expect(host.status.command).toBe("jetanvil.cancelProbe");
  expect(host.shortcut.command).toBeUndefined();
  current.revision++;
  delivery.plan = confirmed;
  process.debugpy = { status: "missing", provider: null };
  expect(actions()).toEqual(["projectBuild", "projectPreview", "start", "install", "shell"]);
  expect(host.shortcut.command).toMatchObject({ command: "jetanvil.processStart", arguments: ["3"] });
  expect(rows("tasks").find((r) => r.id === "install")?.command?.command).toBe("jetanvil.installDebugpy");
  expect(rows("inspect").map((r) => r.label)).toContain("Debug with pdb");
  process.debugpy = { status: "ready", provider: "private" };
  expect(actions()).toEqual(["projectBuild", "projectPreview", "start", "native", "shell"]);
  expect(rows("tasks").every((r) => r.command?.arguments?.[0] === "3")).toBe(true);
  current.dirty = true;
  expect(actions()).toEqual(["save"]);
  expect(host.shortcut.command).toBeUndefined();
});

it("keeps live process controls after invalidation without allowing restart or new shells", () => {
  const { views, rows } = setup();
  const { current, delivery, process } = workspaceState();
  delivery.plan = confirmed;
  process.app = {
    status: "running",
    mode: "debug",
    native: "python",
    paused: true,
    releaseId: confirmed.previous,
  };
  views.update(current);
  expect(rows("tasks").map((r) => r.id)).toEqual(["projectPreview", "focus", "restart", "stop", "shell"]);
  expect(host.shortcut.command?.command).toBe("jetanvil.processFocus");
  delete delivery.plan;
  views.update(current);
  expect(rows("tasks").map((r) => r.id)).toEqual(["projectPreview", "focus", "stop"]);
  process.shell = { status: "running", mode: "shell", releaseId: confirmed.previous };
  views.update(current);
  expect(rows("tasks").map((r) => r.id)).toEqual(["projectPreview", "focus", "stop", "shell"]);
  views.update(undefined);
  expect(host.shortcut.command).toBeUndefined();
  expect(host.shortcut.hide).toHaveBeenCalled();
});

it("never exposes a launch on an offline, blocked, stale or loading project", () => {
  const { views, rows } = setup();
  const { current, delivery, process } = workspaceState();
  delivery.plan = confirmed;
  const actions = () => rows("tasks").map((r) => r.id);
  views.update({ ...current, ssh: { connected: false } });
  expect(actions()).toEqual([]);
  views.update({ ...current, loading: true });
  expect(host.shortcut.command).toBeUndefined();
  expect(actions()).toEqual(["loading"]);
  delivery.blocked = "Frozen lock mismatch";
  views.update(current);
  expect(actions()).toEqual(["issue"]);
  delete delivery.blocked;
  delivery.error = "Remote release changed";
  views.update(current);
  expect(actions()).toEqual(["projectPreview"]);
  delete delivery.error;
  process.blocked = process.nativeBlocked = process.debugBlocked = "Service is running";
  views.update(current);
  expect(actions()).toEqual(["projectPreview", "runtimeIssue", "shell"]);
  expect(rows("inspect").some((r) => r.id === "debug")).toBe(false);
});

it("preserves standalone environment selection and exposes only the local Python entry offline", () => {
  const { views, rows } = setup();
  const { current, f } = workspaceState();
  delete f.profile;
  delete f.workspace;
  delete f.alias;
  f.profiles = [];
  f.members = [];
  current.ssh = { connected: false };
  current.environments = ["default", "release"];
  views.update(current);
  expect(host.status.command).toBe("jetanvil.selectEnvironment");
  expect(rows("project").map((r) => r.label)).toEqual(["default", "release", "Open Local Entry"]);
  expect(rows("project")[1]?.command).toMatchObject({
    command: "jetanvil.selectEnvironment",
    arguments: ["release"],
  });
  expect(rows("inspect").some((r) => r.id === "profile")).toBe(false);
  views.update({
    ...current,
    foundation: { ...f, delivery: undefined, process: undefined, explorer: undefined },
  });
  expect(rows("project").some((r) => r.id === "entry")).toBe(false);
  expect(rows("target")).toEqual([]);
  expect(rows("tasks").map((r) => r.command?.command)).toEqual(["jetanvil.plan"]);
});

it("separates SSH login, a pending link update and the verified project shell", () => {
  const { views, rows } = setup();
  const { current, delivery } = workspaceState();
  views.update(current);
  expect(rows("target")[1]?.command).toMatchObject({ command: "jetanvil.remoteTerminal", arguments: ["1"] });
  delivery.linkName = "Autoaim_2026";
  delivery.plan = { ...confirmed, linkPending: true };
  views.update(current);
  expect(rows("tasks").find((r) => r.id === "projectDeploy")).toMatchObject({
    label: "Update Project Link",
    description: "~/JetAnvil/Autoaim_2026",
    command: { command: "jetanvil.projectDeploy" },
  });
  expect(rows("tasks").find((r) => r.id === "shell")).toMatchObject({
    label: "Project Shell",
    command: { command: "jetanvil.processShell" },
  });
  expect(rows("tasks").some((r) => r.label === "Start")).toBe(true);
  expect(rows("inspect").find((r) => r.id === "linkName")?.command?.command).toBe("jetanvil.projectLinkName");
  expect(host.shortcut.text).toContain("Update Link");
});
