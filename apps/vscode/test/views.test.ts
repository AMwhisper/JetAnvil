import { readFileSync } from "node:fs";
import type * as vscode from "vscode";
import { expect, it, vi } from "vitest";
import { lifecycleGraph, parseProject, planLifecycle } from "@jetanvil/core";
import { scenarioLabels, type ViewState } from "../src/protocol.ts";
import { NativeViews, pickEnvironment } from "../src/views.ts";

const host = vi.hoisted(() => ({
  status: { text: "", command: "", hide: vi.fn(), show: vi.fn(), dispose: vi.fn() },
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
    createStatusBarItem: () => host.status,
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

it("replaces stale captions in all four native views at runtime", () => {
  const { views } = setup();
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

it("opens the inspected project by revision and identity without changing the editing target", () => {
  const { views, rows } = setup();
  const current = state();
  const projectId = "b98ed1a1-ab56-4293-993d-a2efe5717fb9";
  const key = projectId + "/dev";
  current.foundation = {
    projectId,
    profiles: [],
    members: [],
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
  const [entry, project] = rows("target");
  expect(entry).toMatchObject({ label: "Device Explorer", description: "1 environment" });
  expect(project).toMatchObject({
    label: "Clock",
    description: "dev · Debugging · bbbbbbbbbbbb",
    command: {
      command: "jetanvil.deviceExplorer",
      arguments: [{ type: "explorer", action: "select", key, revision: current.revision }],
    },
  });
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
  expect(rows("target")[1]?.description).toBe("dev · Service running · bbbbbbbbbbbb");
  views.update({ ...current, discovery: { busy: "explorer", allowed: true, devices: [] } });
  expect(host.status.text).toContain("Checking project releases");
  expect(host.status.command).toBe("jetanvil.cancelProbe");
  views.update({ ...current, foundation: { ...current.foundation, explorer: undefined } });
  expect(rows("target").some((item) => item.command?.command === "jetanvil.deviceExplorer")).toBe(false);
});
