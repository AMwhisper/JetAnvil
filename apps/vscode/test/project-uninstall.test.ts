import type { ProjectUninstallPlan } from "@jetanvil/controller";
import { parseProjectV2 } from "@jetanvil/core";
import { expect, it, vi } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import { confirmUninstall, DirectRoots, uninstallReview } from "../src/project-uninstall.ts";

const projectId = "3466e4df-0dca-42cb-8e54-cbbc56efa5b7";
const otherId = "1a7ee8bb-3845-417c-9b35-35c708a7516d";
const project = (id = projectId) =>
  parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id, name: "replay" },
      defaultEnvironment: "dev",
      environments: {
        dev: {},
        release: { deployment: { mode: "direct", directory: "/srv/edge/replay" } },
        local: { deployment: { mode: "direct" } },
        docker: { deployment: { mode: "container" } },
      },
    }),
  );

function memory() {
  const saved = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (saved.has(key) ? saved.get(key) : fallback) as T,
    update: async (key: string, value: unknown) => {
      if (value === undefined) saved.delete(key);
      else saved.set(key, structuredClone(value));
    },
  };
}

it("combines native environments, UI-only directories and remembered direct roots across reconnects", async () => {
  const store = memory();
  const roots = new DirectRoots(store, "ssh-a", projectId);
  await roots.remember("local", "apps/old");
  await roots.remember("local", "apps/old");
  await roots.remember("release", "/srv/edge/replay");
  await roots.remember("retired", "apps/legacy");
  const overrides = new Map([
    [projectId + "/dev", "apps/dev"],
    [projectId + "/release", "apps/release"],
    [projectId + "/local", "apps/ui-only"],
    [projectId + "/docker", "apps/docker"],
    [otherId + "/dev", "apps/unrelated"],
  ]);
  const restored = new DirectRoots(store, "ssh-a", projectId);
  expect(restored.request(project(), overrides)).toEqual({
    projectId,
    targets: [
      { environment: "dev", directory: ".jetanvil/projects/" + projectId + "/dev" },
      { environment: "dev", directory: "apps/dev" },
      { environment: "local", directory: "apps/ui-only" },
      { environment: "release", directory: "/srv/edge/replay" },
      { environment: "release", directory: "apps/release" },
      { environment: "local", directory: "apps/old" },
      { environment: "retired", directory: "apps/legacy" },
    ],
  });
  expect(restored.request(project(), new Map()).targets).toContainEqual({
    environment: "local",
    directory: "apps/old",
  });
});

it("scopes remembered paths and cleanup to one SSH connection identity and project UUID", async () => {
  const store = memory();
  const roots = new DirectRoots(store, "ssh-a", projectId);
  const otherHost = new DirectRoots(store, "ssh-b", projectId);
  const otherProject = new DirectRoots(store, "ssh-a", otherId);
  const paths = (source: DirectRoots, id = projectId) =>
    source.request(project(id), new Map()).targets.map((t) => t.directory);
  const defaults = paths(roots);
  const otherDefaults = paths(otherProject, otherId);
  await roots.remember("dev", "a/one");
  await otherHost.remember("dev", "b/one");
  await otherProject.remember("dev", "a/two");
  expect(paths(roots)).toEqual([...defaults, "a/one"]);
  expect(() => paths(roots, otherId)).toThrow(/project changed/i);
  await roots.clear();
  expect(paths(roots)).toEqual(defaults);
  expect(paths(otherHost)).toEqual([...defaults, "b/one"]);
  expect(paths(otherProject, otherId)).toEqual([...otherDefaults, "a/two"]);
});

const stable = "a".repeat(64);
const pinned = "b".repeat(64);
const dev = { environment: "dev", files: 3, bytes: 524 };
const plan: ProjectUninstallPlan = {
  projectId,
  digest: "f".repeat(64),
  blockers: [],
  items: [
    {
      ...dev,
      kind: "deployment",
      path: "apps/dev",
      current: pinned,
      releaseIds: [stable, pinned],
      stableIds: [stable],
    },
    { ...dev, kind: "shared", path: "apps/dev/shared" },
    { ...dev, kind: "link", path: "JetAnvil/replay" },
    { ...dev, kind: "logs", path: ".jetanvil/services/" + projectId + "/dev" },
    { ...dev, kind: "process", path: ".jetanvil/processes/" + projectId + "/dev" },
    { ...dev, kind: "python", path: ".jetanvil/environments/" + projectId + "/dev" },
    {
      environment: "release",
      kind: "deployment",
      path: "/srv/edge/replay",
      files: 2,
      bytes: 104,
      current: null,
      releaseIds: ["c".repeat(64)],
      stableIds: [],
    },
  ],
};
const pins = { [pinned]: "Saved workspace checkpoint", ["d".repeat(64)]: "Unrelated" };

it("lists every remote path and adds explicit warnings for stable and checkpoint releases", () => {
  const { rows, summary } = uninstallReview(plan, pins);
  expect(summary).toMatch(/2 environments.*3 releases.*1 stable.*1 checkpoint/);
  expect(rows).toHaveLength(plan.items.length + 2);
  for (const item of plan.items) {
    const path = item.path.startsWith("/") ? item.path : "~/" + item.path;
    expect(rows.find((row) => row.detail === path)).toMatchObject({
      label: expect.stringContaining(item.environment),
      description: expect.stringContaining(
        item.files + (item.files === 1 ? " file · " : " files · ") + item.bytes + " bytes",
      ),
    });
  }
  expect(rows[0]?.description).toContain("Current " + pinned.slice(0, 12));
  expect(rows.find((row) => row.detail === stable)?.label).toContain("Delete stable release");
  expect(rows.find((row) => row.detail === pinned)?.label).toContain("Invalidate workspace rollback");
  expect(uninstallReview(plan, {}).summary).not.toContain("checkpoint");
});

type Args = Parameters<typeof confirmUninstall>;
const review = uninstallReview(plan, pins);
const confirm = (
  check: Args[4],
  pick: Args[5],
  valid: Args[6] = () => true,
  subject = plan,
  preview = review,
) => confirmUninstall(subject, preview, "edge-lab", "replay", check, pick, valid);

it("requires every native review row including warnings, then a separate destructive choice", async () => {
  const checked = await confirm(
    async (rows, options) => {
      expect(options).toMatchObject({ canPickMany: true, ignoreFocusOut: true });
      expect(options.title).toMatch(/edge-lab.*replay/);
      expect(rows.some((row) => row.picked)).toBe(false);
      return [...rows].reverse();
    },
    async (rows) => {
      expect(rows[0]?.label).toBe("Cancel");
      expect(rows.some((row) => row.description === projectId)).toBe(true);
      expect(rows[1]).toMatchObject({ label: "Permanently uninstall replay", description: review.summary });
      return rows[1];
    },
  );
  expect(checked).toBe(true);
});

it("rejects cancellation, omissions, duplicate substitutions and copied rows before confirmation", async () => {
  const pick = vi.fn();
  const { rows } = review;
  for (const selection of [undefined, [], rows.slice(1), rows.map((row) => ({ ...row }))])
    expect(await confirm(async () => selection, pick)).toBe(false);
  for (const id of [stable, pinned]) {
    const missingWarning = rows.map((row) => (row.detail === id ? rows[0]! : row));
    expect(await confirm(async () => missingWarning, pick)).toBe(false);
  }
  expect(pick).not.toHaveBeenCalled();
});

it("rejects Cancel, closing the dialog, the project ID and a copied destructive choice", async () => {
  const all: Args[4] = async (rows) => rows;
  for (const index of [0, 2, 3]) expect(await confirm(all, async (rows) => rows[index])).toBe(false);
  expect(await confirm(all, async (rows) => ({ ...rows[1]! }))).toBe(false);
});

it("refuses blocked, empty or expired plans before showing either prompt", async () => {
  const check = vi.fn();
  const pick = vi.fn();
  expect(await confirm(check, pick, () => true, { ...plan, blockers: ["Stop the service."] })).toBe(false);
  expect(await confirm(check, pick, () => true, { ...plan, items: [] })).toBe(false);
  expect(await confirm(check, pick, () => true, plan, { ...review, rows: [] })).toBe(false);
  expect(await confirm(check, pick, () => false)).toBe(false);
  expect(check).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
});

it("rechecks the active connection and plan after each asynchronous prompt", async () => {
  let valid = true;
  const pick = vi.fn();
  const duringReview = await confirm(
    async (rows) => {
      valid = false;
      return rows;
    },
    pick,
    () => valid,
  );
  expect(duringReview).toBe(false);
  expect(pick).not.toHaveBeenCalled();
  valid = true;
  const duringConfirmation = await confirm(
    async (rows) => rows,
    async (rows) => {
      valid = false;
      return rows[1];
    },
    () => valid,
  );
  expect(duringConfirmation).toBe(false);
});

it("accepts only the current project key from the webview, never paths or consent", () => {
  const intent = { type: "projectUninstall", key: projectId + "/dev" };
  const raw = {
    ...intent,
    revision: 5,
    projectId: otherId,
    path: "/srv/other",
    directory: "apps/other",
    targets: [{ environment: "dev", directory: "apps/other" }],
    digest: plan.digest,
    confirm: true,
    approved: true,
  };
  expect(parseMessage(raw, 5)).toStrictEqual(intent);
  expect(parseMessage(raw, 6)).toBeUndefined();
  expect(parseMessage(raw, undefined)).toBeUndefined();
  for (const key of [undefined, projectId, "../other", projectId + "/../dev", projectId + "/constructor"])
    expect(parseMessage({ ...raw, key }, 5)).toBeUndefined();
});
