import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import type { QuickPickItem, Uri } from "vscode";
import { parseProjectDocument } from "@jetanvil/core";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { foundationView, type Selection } from "../src/foundation.ts";
import { pickProfile, retainedProfileAlias, reviewProfile, selectTarget } from "../src/target-selection.ts";

const pick = vi.hoisted(() => vi.fn<(items: QuickPickItem[]) => Promise<QuickPickItem | undefined>>());
vi.mock("vscode", () => ({
  Uri: {},
  commands: {},
  window: { showQuickPick: pick },
  workspace: { isTrusted: true },
}));

const path = fileURLToPath(new URL("../../../examples/workspace/jetanvil.workspace.yaml", import.meta.url));
const workspace = await inspectWorkspace(path);
const release = await inspectWorkspace(path, { profile: "release" });
const reduced = await inspectWorkspace(path, { profile: "interfaces-only" });
const dashboard = workspace.plan.members.find((m) => m.alias === "dashboard")!;
const file = { scheme: "file", fsPath: join(workspace.roots.get("dashboard")!, "jetanvil.yaml") } as Uri;
const view = await foundationView(file, dashboard.project, dashboard.environment.name, workspace);
const previous: Selection = { path, alias: view.alias, profile: view.profile };
const dev = "orin-nano-dev";
const prod = "orin-nano-release";

beforeEach(() => {
  pick.mockReset();
});

it("exposes real environments and profile mappings even for inactive members", () => {
  expect(view.members).toMatchObject([
    {
      alias: "dashboard",
      environment: dev,
      environments: [dev, prod],
      profilesByEnvironment: { [dev]: ["development"], [prod]: ["release"] },
    },
    {
      alias: "metrics",
      environment: "default",
      environments: ["default"],
      profilesByEnvironment: { default: ["development", "release", "interfaces-only"] },
    },
  ]);
});

it("asks for a complete target only when the project has Registry requirements", async () => {
  const notices = async (extra: object) => {
    const config = {
      version: 2,
      project: { id: "0c7f7b0e-3a53-4c39-9f7e-2f6f3f0f6a01", name: "tool" },
      target: { architecture: "arm64" },
      ...extra,
    };
    const project = parseProjectDocument(JSON.stringify(config));
    const { pending, notes } = await foundationView(file, project, project.defaultEnvironment);
    return { pending, notes };
  };
  // An ordinary Python, C++ or ROS 2 project deploys and runs without either, on a Jetson or an x86 host.
  for (const architecture of ["arm64", "amd64"])
    expect(await notices({ target: { architecture } })).toEqual({
      pending: [],
      notes: [expect.stringContaining("No Registry capabilities declared.")],
    });
  expect(await notices({ capabilities: { run: ["cuda.runtime"] } })).toEqual({
    pending: ["Target required"],
    notes: [],
  });
  // Anything else that is unresolved stays visible.
  const other = await notices({ deployment: { mode: "container" } });
  expect(other.pending).toEqual(["Unsupported execution target"]);
});

it("never overrides profile bindings or reselects the current target", () => {
  expect(selectTarget(previous, view, "dashboard", dev)).toBeUndefined();
  expect(selectTarget(previous, view, "dashboard", prod)).toBeUndefined();
  expect(selectTarget(previous, view, "metrics", dev)).toBeUndefined();
  expect(selectTarget(previous, view, "other")).toBeUndefined();
  expect(selectTarget(previous, view, "metrics", "default")).toEqual({ ...previous, alias: "metrics" });
  expect(selectTarget({ ...previous, profile: "stale" }, view, "metrics")).toBeUndefined();
});

it("selects a member and environment atomically without profiles, preserving UUID preferences", async () => {
  const manifest = JSON.stringify({ ...workspace.config, profiles: undefined, defaultProfile: undefined });
  const readEditor = (file: string) => (file === path ? manifest : undefined);
  const catalog = await inspectWorkspace(path, { readEditor });
  const metrics = catalog.plan.members.find((m) => m.alias === "metrics")!;
  const selected = { path, alias: metrics.alias, environments: new Map([[metrics.project.id!, "default"]]) };
  const free = await foundationView(
    { scheme: "file", fsPath: join(catalog.roots.get(metrics.alias)!, "jetanvil.yaml") } as Uri,
    metrics.project,
    metrics.environment.name,
    catalog,
  );
  const next = selectTarget(selected, free, "dashboard", prod);
  expect(next?.alias).toBe("dashboard");
  expect(next?.environments?.get(dashboard.project.id!)).toBe(prod);
  expect(next?.environments?.get(metrics.project.id!)).toBe("default");
  expect(selected.environments.size).toBe(1);
  expect(selectTarget(selected, free, "dashboard", "unknown")).toBeUndefined();
  expect(selectTarget(selected, free, "metrics", "default")).toBeUndefined();
  const resolved = await inspectWorkspace(path, { readEditor, environments: next?.environments });
  expect(resolved.plan.members.map((m) => m.environment.name)).toEqual([prod, "default"]);
});

it("reviews profile changes and preserves the current member only when alias and UUID match", async () => {
  pick.mockImplementation(async (items) => items[1]);
  expect(await pickProfile(view)).toBe("release");
  expect(retainedProfileAlias(view, release)).toBe("dashboard");
  expect(retainedProfileAlias({ ...view, projectId: "different" }, release)).toBeUndefined();
  expect(await reviewProfile(view, release, "orin-lab")).toBe("dashboard");
  const labels = pick.mock.calls[1]![0].map((item) => item.label);
  expect(labels[0]).toBe("Cancel");
  expect(labels).toContain("SSH unchanged · orin-lab");
  expect(labels).toContain("dashboard · " + dev + " → " + prod);
  expect(labels.filter((label) => label.startsWith("Switch to "))).toHaveLength(1);
});

it("requires an explicit replacement even with one remaining member and ignores non-action rows", async () => {
  const running = {
    ...view,
    members: view.members.map((m) => (m.alias === "dashboard" ? { ...m, status: "Running" } : m)),
  };
  expect(retainedProfileAlias(running, reduced)).toBeUndefined();
  expect(await pickProfile(running)).toBeUndefined();
  expect(await reviewProfile(running, reduced)).toBeUndefined();
  pick.mockImplementationOnce(async (items) => items[0]);
  expect(await reviewProfile(running, reduced)).toBeUndefined();
  pick.mockImplementationOnce(async (items) => items.find((item) => item.label.includes("Excluded")));
  expect(await reviewProfile(running, reduced)).toBeUndefined();
  const exclusion = pick.mock.lastCall![0].find((item) => item.label.includes("Excluded"));
  expect(exclusion?.detail).toContain("Sessions");
  pick.mockImplementationOnce(async (items) => items[1]);
  expect(await reviewProfile(running, reduced)).toBe("metrics");
  expect(running.alias).toBe("dashboard");
  expect(running.profile).toBe("development");
});

it("discloses only the Web forwards that a profile switch closes", async () => {
  const app = {
    name: "Page",
    protocol: "http" as const,
    path: "/",
    routes: [],
    localOnly: false,
    onRun: false,
  };
  const rows = view.members.map((m) => ({
    key: m.projectId + "/" + m.environment,
    projectId: m.projectId!,
    name: m.name,
    alias: m.alias,
    environment: m.environment,
    active: m.alias === view.alias,
    member: true,
    webApps: [
      { ...app, id: "open", devicePort: 8000, local: 15000 },
      { ...app, id: "closed", devicePort: 8001 },
    ],
  }));
  const explorer = { rows, selected: rows[0]!.key, logKey: rows[0]!.key, events: [], pinned: false };
  await reviewProfile({ ...view, explorer }, release, "orin-lab");
  const items = pick.mock.lastCall![0];
  // The other member keeps its environment, so its forward stays open and is not listed.
  expect(
    items.filter((item) => item.detail?.includes("forwarding")).map((item) => [item.label, item.detail]),
  ).toEqual([["dashboard · " + dev + " → " + prod, "Stops forwarding 1 Web application"]]);
});
