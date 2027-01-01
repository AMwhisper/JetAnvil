import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { checkJetPack, parseProjectV2 } from "@jetanvil/core";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import type { ProjectInspection, ProjectPlan, ProjectTarget, SSHConnection } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { DeviceExplorer } from "../src/device-explorer.ts";
import type { ProjectSessions } from "../src/processes.ts";
import { deployedLabel, explorerActions, type ProcessView } from "../src/protocol.ts";
import { SessionLogs } from "../src/session-logs.ts";

const catalog = await inspectWorkspace(
  fileURLToPath(new URL("../../../examples/processes/jetanvil.workspace.yaml", import.meta.url)),
);
const clock = catalog.plan.members.find((member) => member.alias === "clock")!;
const counter = catalog.plan.members.find((member) => member.alias === "counter")!;
const key = clock.project.id + "/default";
const other = counter.project.id + "/default";
const releaseId = "a".repeat(64);
const main: ProjectTarget = {
  projectId: clock.project.id!,
  environment: "default",
  directory: ".jetanvil/projects/" + key,
};
const plan: ProjectPlan = {
  ...main,
  current: true,
  previous: releaseId,
  needed: [],
  removed: [],
  files: [
    { path: "main.py", size: 12, sha256: "1".repeat(64), executable: false },
    { path: "data.json", size: 29, sha256: "2".repeat(64), executable: false },
  ],
};
const verified = (target: ProjectTarget): ProjectInspection => ({
  ...target,
  releaseId,
  files: 2,
  bytes: 41,
  integrity: "verified",
  busy: false,
});

function fixture() {
  const logs = new SessionLogs();
  const apps = new Map<string, ProcessView>();
  const shells = new Map<string, ProcessView>();
  const explorer = new DeviceExplorer({
    logs,
    keys: () => [...new Set([...apps.keys(), ...shells.keys()])],
    get(id: string, lane: "app" | "shell") {
      const view = (lane === "app" ? apps : shells).get(id);
      return view && { view };
    },
  } as unknown as ProjectSessions);
  const inspectProject = vi.fn<SSHConnection["inspectProject"]>(async (target) => verified(target));
  const peer = { connected: true, inspectProject };
  const inspect = (signal = new AbortController().signal) =>
    explorer.inspect(peer as unknown as SSHConnection, signal);
  const configure = (overrides = new Map<string, string>()) =>
    explorer.configure(clock.project, "default", catalog, overrides);
  configure();
  const view = () => explorer.view(true, "amd64");
  const row = (id = key) => view().rows.find((item) => item.key === id)!;
  return { explorer, apps, shells, logs, peer, inspect, configure, view, row };
}

function running(): ProcessView {
  return { mode: "run", status: "running", releaseId: "b".repeat(64), pid: 19, sessionId: "f".repeat(32) };
}

it("shows JetPack only when the project declares a Jetson target", () => {
  const { explorer, row, configure } = fixture();
  const target = { hardware: "jetson-orin-nano-series", jetpack: "6.2.1", l4t: "36.4.4" };
  const deviceProject = parseProjectV2(JSON.stringify({ ...clock.project.source, target }));
  explorer.configure(deviceProject, "default", undefined, new Map());
  expect(row().target).toBe("jetson-orin-nano-series · JetPack 6.2.1");
  configure();
  expect(row().target).toBeUndefined();
});

it.each(["processes", "diagnostics", "orchestration", "builds", "ros2"])(
  "keeps the %s workstation example independent of JetPack",
  async (example) => {
    const file = new URL("../../../examples/" + example + "/jetanvil.workspace.yaml", import.meta.url);
    const { plan } = await inspectWorkspace(fileURLToPath(file));
    expect(plan.ok).toBe(true);
    expect(checkJetPack(plan.members, undefined, plan.target).status).toBe("not-applicable");
  },
);

it("keeps the standalone service example independent of JetPack", () => {
  const file = new URL("../../../examples/services/jetanvil.yaml", import.meta.url);
  const project = parseProjectV2(readFileSync(file, "utf8"));
  const environment = project.environments.get(project.defaultEnvironment)!;
  expect(checkJetPack([{ alias: project.name, environment }]).status).toBe("not-applicable");
});

it("uses host-owned directories for both workspace and standalone projects", async () => {
  const { explorer, configure, inspect, peer, row, view } = fixture();
  expect(view()).toMatchObject({ selected: key, logKey: key, pinned: false, architecture: "amd64" });
  expect(row()).toMatchObject({
    ...main,
    key,
    name: "clock",
    alias: "clock",
    active: true,
    member: true,
    target: undefined,
  });
  expect(row(other)).toMatchObject({ active: false, member: true, directory: ".jetanvil/projects/" + other });
  expect(explorer.select(other)).toBe(true);
  expect(explorer.select("invalid")).toBe(false);
  expect(view().selected).toBe(other);
  expect(row().active).toBe(true);
  configure(new Map([[other, "/srv/apps/counter"]]));
  await inspect();
  expect(peer.inspectProject.mock.calls.map(([target]) => target)).toEqual([
    main,
    { projectId: counter.project.id, environment: "default", directory: "/srv/apps/counter" },
  ]);
  expect(row(other).releaseId).toBe(releaseId);
  configure(new Map([[other, "apps/alternate"]]));
  expect(row(other).releaseId).toBeUndefined();
  expect(row().releaseId).toBe(releaseId);
  explorer.configure(clock.project, "default", undefined, new Map());
  expect(view().rows).toHaveLength(1);
  expect(view().selected).toBe(key);
  expect(row().alias).toBeUndefined();
});

it("skips invalid overrides without inspecting the wrong location or blocking a valid neighbor", async () => {
  const { configure, peer, inspect, row } = fixture();
  configure(new Map([[other, "/etc/invalid"]]));
  await inspect();
  expect(peer.inspectProject).toHaveBeenCalledExactlyOnceWith(main, expect.any(AbortSignal));
  expect(row().integrity).toBe("verified");
  expect(row(other).directory).toBeUndefined();
  expect(row(other).error).toMatch(/system/);
});

it("pins the log source independently of the inspected member and revokes output on unpin or leave", () => {
  const { explorer, logs, apps, view, row } = fixture();
  const app = running();
  apps.set(key, app);
  logs.event(key, "Clock event");
  logs.event(other, "Counter event");
  logs.follow(key, app, app.sessionId!);
  logs.append(app, "Live clock");
  explorer.togglePin();
  explorer.select(other);
  expect(view()).toMatchObject({
    selected: other,
    logKey: key,
    pinned: true,
    output: ["Live clock"],
    outputLines: 1,
  });
  expect(view().events[0]).toContain("Clock event");
  expect(row().active).toBe(true);
  explorer.togglePin();
  expect(view()).toMatchObject({ selected: other, logKey: other, pinned: false });
  expect(view().events[0]).toContain("Counter event");
  expect(logs.read(key).output).toBeUndefined();
  explorer.select();
  expect(view().selected).toBe(key);
  logs.follow(key, app, app.sessionId!);
  explorer.select(other);
  expect(logs.read(key).output).toBeUndefined();
  explorer.select(key);
  logs.follow(key, app, app.sessionId!);
  explorer.togglePin();
  explorer.leave();
  expect(view().pinned).toBe(false);
  expect(logs.read(key).output).toBeUndefined();
});

it("retains hidden sessions for inspection and drops their rows on connection reset", async () => {
  const { explorer, apps, logs, inspect, view, row } = fixture();
  const app = running();
  apps.set(other, app);
  await inspect();
  explorer.select(other);
  logs.follow(other, app, app.sessionId!);
  logs.append(app, "private\n");
  explorer.togglePin();
  explorer.configure(
    clock.project,
    "default",
    { ...catalog, plan: { ...catalog.plan, members: [clock] } },
    new Map(),
  );
  expect(row(other)).toMatchObject({ member: false, active: false, app, releaseId });
  const offline = explorer.view(false, "amd64");
  expect(offline.architecture).toBeUndefined();
  expect(offline.events).toEqual([]);
  expect(offline.output).toBeUndefined();
  expect(offline.rows.every((r) => !r.app && !r.releaseId && !r.checkedAt)).toBe(true);
  explorer.error = "Offline";
  explorer.reset();
  expect(view()).toMatchObject({ selected: key, logKey: key, pinned: false });
  expect(view().rows).toHaveLength(1);
  expect(view().error).toBeUndefined();
  expect(row().releaseId).toBeUndefined();
  expect(logs.read(other).output).toBeUndefined();
});

it("keeps the running release and terminal separate from a new deployment and discards stale plans", () => {
  const { explorer, apps, shells, view, row } = fixture();
  apps.set(key, running());
  shells.set(key, { ...running(), mode: "shell", pid: 23 });
  explorer.record({ ...plan, directory: "apps/old" }, true);
  explorer.record({ ...plan, environment: "dev" }, true);
  expect(view().events).toHaveLength(0);
  explorer.record(plan, true);
  expect(row()).toMatchObject({
    releaseId,
    integrity: "verified",
    bytes: 41,
    files: 2,
    app: { pid: 19, releaseId: "b".repeat(64) },
    shell: { pid: 23 },
  });
  expect(view().events.at(-1)).toContain("Deployed aaaaaaaaaaaa");
  explorer.record({ ...plan, linkName: "counter" }, "link");
  expect(view().events.at(-1)).toContain("Updated ~/JetAnvil/counter · aaaaaaaaaaaa");
  row().app!.pid = 999;
  expect(row().app!.pid).toBe(19);
  expect(row(other).releaseId).toBeUndefined();
  explorer.record({ ...plan, current: false, needed: [1], removed: ["gone"] }, false);
  expect(row().integrity).toBeUndefined();
  expect(view().events.at(-1)).toMatch(/Deployment preview · 1 uploads? · 1 removals?/);
  explorer.record(plan, false);
  expect(view().events.at(-1)).toContain("Verified aaaaaaaaaaaa");
  // The programs belong to the release that was verified last.
  expect(row().nodes).toBeUndefined();
  explorer.record(plan, false, false, ["ros/lib/reader/read"]);
  expect(row().nodes).toEqual(["ros/lib/reader/read"]);
  explorer.invalidate(key);
  expect(row().releaseId).toBeUndefined();
  expect(row().app?.pid).toBe(19);
});

it("keeps release numbers as labels after a preview without keeping the history or its approvals", async () => {
  const { explorer, inspect, peer, row, view } = fixture();
  const release = { releaseId, number: 8, createdAt: 1, files: 2, bytes: 41, kind: "source" as const };
  const projectHistory = vi.fn<SSHConnection["projectHistory"]>(async (target) => ({
    ...target,
    current: releaseId,
    releases: target.projectId === main.projectId ? [release] : [{ ...release, number: 3 }],
    skipped: 0,
  }));
  Object.assign(peer, { projectHistory });
  await inspect();
  expect(row().history?.releases).toEqual([release]);
  expect(row().labels).toBeUndefined();
  explorer.record(plan, false);
  expect(row().history).toBeUndefined();
  expect(explorer.history(key)).toBeUndefined();
  expect(deployedLabel(row(), releaseId)).toBe("#008");
  explorer.configure(counter.project, "default", catalog, new Map());
  expect(deployedLabel(row(), releaseId)).toBe("#008");
  // A new release starts with its ID. A failed read must not remove the numbers already known.
  const next = "c".repeat(64);
  explorer.record({ ...plan, previous: next }, true);
  const client = peer as unknown as SSHConnection;
  const signal = new AbortController().signal;
  projectHistory.mockRejectedValueOnce(Error("Connection lost"));
  await explorer.label(client, key, signal);
  expect(deployedLabel(row(), next)).toBe("c".repeat(12));
  expect(deployedLabel(row(), releaseId)).toBe("#008");
  projectHistory.mockResolvedValueOnce({
    ...main,
    current: next,
    releases: [{ ...release, releaseId: next, number: 9 }, release],
    skipped: 0,
  });
  await explorer.label(client, key, signal);
  expect(deployedLabel(row(), next)).toBe("#009");
  expect(row().history).toBeUndefined();
  explorer.reset();
  expect(view().rows.every((r) => !r.labels && !r.history)).toBe(true);
});

it("keeps an open page while files are compared in the background", async () => {
  const { explorer, inspect, peer, row, view } = fixture();
  const release = { releaseId, number: 8, createdAt: 1, files: 2, bytes: 41, kind: "source" as const };
  const projectHistory = vi.fn<SSHConnection["projectHistory"]>(async (target) => ({
    ...target,
    current: releaseId,
    releases: [release],
    skipped: 0,
  }));
  Object.assign(peer, { projectHistory });
  await inspect();
  const events = view().events.length;
  const changed = { ...plan, current: false, needed: [1] };
  explorer.record(changed, false, true);
  explorer.record(plan, false, true);
  explorer.record(changed, false, true);
  expect(row().history?.releases).toEqual([release]);
  expect(row()).toMatchObject({ releaseId, integrity: "verified" });
  expect(view().events).toHaveLength(events);
  // Another computer deployed meanwhile. Nothing known about the old release may stay.
  explorer.record({ ...changed, previous: "c".repeat(64) }, false, true);
  expect(row().history).toBeUndefined();
  expect(row().releaseId).toBeUndefined();
});

it("isolates member failures, clears stale releases and reports changes without duplicating events", async () => {
  const { inspect, peer, view, row, logs } = fixture();
  await inspect();
  await inspect();
  expect(view().events).toHaveLength(1);
  peer.inspectProject
    .mockRejectedValueOnce(Error("Cannot verify release"))
    .mockImplementationOnce(async (target) => ({
      ...verified(target),
      integrity: "changed",
    }));
  await inspect();
  expect(row().error).toBe("Cannot verify release");
  expect(row().releaseId).toBeUndefined();
  expect(view().events.at(-1)).toContain("Release check failed");
  expect(row(other)).toMatchObject({ integrity: "changed", releaseId });
  expect(logs.read(other).events.at(-1)).toContain("changed");
  peer.inspectProject.mockResolvedValueOnce({
    ...main,
    integrity: "missing",
    releaseId: null,
    files: 0,
    bytes: 0,
    busy: false,
  });
  await inspect();
  expect(row().error).toBeUndefined();
  expect(row().integrity).toBe("missing");
  expect(view().events.at(-1)).toContain("No active release");
  peer.inspectProject.mockImplementationOnce(async (target) => ({
    ...verified(target),
    nodes: ["bin/node"],
  }));
  await inspect();
  expect([row().nodes, row(other).nodes]).toEqual([["bin/node"], undefined]);
});

it("flags external application locks without turning an exited local process into a foreign owner", async () => {
  const { inspect, peer, row, apps, shells } = fixture();
  apps.set(key, running());
  shells.set(other, { ...running(), mode: "shell" });
  peer.inspectProject.mockImplementation(async (target) => ({ ...verified(target), busy: true }));
  await inspect();
  apps.get(key)!.status = "exited";
  expect(row().busy).toBe(false);
  expect(row(other).busy).toBe(true);
  await inspect();
  expect(row().busy).toBe(true);
});

it.each(["cancel", "reset", "reconfigure", "disconnect"] as const)(
  "rejects late observations after %s without leaking partial results",
  async (reason) => {
    const { explorer, peer, inspect, configure, view } = fixture();
    const pending = Promise.withResolvers<ProjectInspection>();
    const started = Promise.withResolvers<void>();
    peer.inspectProject.mockImplementation(async (target) => {
      if (target.projectId === main.projectId) return verified(target);
      started.resolve();
      return pending.promise;
    });
    const abort = new AbortController();
    const operation = inspect(abort.signal);
    await started.promise;
    expect(view().rows.every((r) => !r.checkedAt)).toBe(true);
    if (reason === "cancel") abort.abort(Error("Canceled"));
    if (reason === "reset") explorer.reset();
    if (reason === "reconfigure") configure(new Map([[key, "new/path"]]));
    if (reason === "disconnect") peer.connected = false;
    pending.resolve(verified(peer.inspectProject.mock.calls[1]![0]));
    if (reason === "cancel") await expect(operation).rejects.toThrow("Canceled");
    else await operation;
    expect(view().events).toEqual([]);
    expect(view().rows.every((r) => !r.checkedAt)).toBe(true);
  },
);

it("propagates SSH failure instead of persisting it as one project's release error", async () => {
  const { peer, inspect, view } = fixture();
  peer.inspectProject.mockImplementationOnce(async () => {
    peer.connected = false;
    throw Error("Lost SSH");
  });
  await expect(inspect()).rejects.toThrow("Lost SSH");
  expect(view().rows.every((r) => !r.error && !r.checkedAt)).toBe(true);
});

it("accepts only current explorer intents and strips privilege-bearing fields", () => {
  for (const action of ["open", "back", "refresh", ...explorerActions]) {
    const raw = {
      type: "explorer",
      action,
      key,
      revision: 4,
      pid: 23,
      sessionId: "spoofed",
      directory: "/etc",
      command: "ignored",
      confirmed: true,
    };
    const expected = ["open", "back", "refresh"].includes(action)
      ? { type: "explorer", action }
      : { type: "explorer", action, key };
    expect(parseMessage(raw, 4)).toEqual(expected);
    expect(parseMessage(raw, 3)).toBeUndefined();
    expect(parseMessage(raw, undefined)).toBeUndefined();
  }
});
it("rejects unrecognized actions and malformed or ambiguous project identities", () => {
  const request = { type: "explorer", action: "stop", revision: 7 };
  for (const invalid of [
    null,
    undefined,
    23,
    {},
    [key],
    key + "/shell",
    key + "\n",
    clock.alias,
    "../default",
    clock.project.id + "/A",
    clock.project.id + "/constructor",
    clock.project.id + "/prototype",
    clock.project.id + "/__proto__",
    clock.project.id + "/" + "a".repeat(65),
    key.toUpperCase(),
  ]) {
    expect(parseMessage({ ...request, key: invalid }, 7)).toBeUndefined();
  }
  for (const action of ["exec", "sendText", "launch", "stopAll", "__proto__", true, {}]) {
    expect(parseMessage({ ...request, key, action }, 7)).toBeUndefined();
  }
});

it("accepts only read-only destinations for the requested scope and revision", () => {
  const request = { type: "explorer", revision: 10, key, confirmed: true, host: "ignored", path: "/etc" };
  for (const section of ["project", "history", "files", "logs", "environment", "service", "uninstall"]) {
    const raw = { ...request, action: "select", section };
    expect(parseMessage(raw, 10)).toEqual({ type: "explorer", action: "select", key, section });
    expect(parseMessage(raw, 11)).toBeUndefined();
    expect(parseMessage({ ...raw, key: "clock" }, 10)).toBeUndefined();
    expect(parseMessage({ ...raw, action: "open" }, 10)).toBeUndefined();
    expect(parseMessage({ ...raw, action: "stop" }, 10)).toBeUndefined();
  }
  for (const section of ["monitor", "headless", "jetpack", "packages", "ros", "ports", "manager", "group"]) {
    expect(parseMessage({ ...request, action: "open", section }, 10)).toEqual({
      type: "explorer",
      action: "open",
      section,
    });
    expect(parseMessage({ ...request, action: "select", section }, 10)).toBeUndefined();
  }
  for (const section of ["rollback", "start", "projectDeploy", "__proto__", ["files"], null])
    expect(parseMessage({ ...request, action: "select", section }, 10)).toBeUndefined();
  for (const type of ["selectTarget", "releaseDetails"]) {
    expect(parseMessage({ ...request, type }, 10)).toEqual({ type });
    expect(parseMessage({ ...request, type }, 11)).toBeUndefined();
  }
});

it("accepts only a preview index for native text comparison", () => {
  const request = { type: "projectDiff", revision: 42, path: "../../other", key, index: 3, approved: true };
  expect(parseMessage(request, 42)).toEqual({ type: "projectDiff", index: 3 });
  expect(parseMessage(request, 43)).toBeUndefined();
  for (const index of [-1, 0.5, 2000, NaN, "0", true, undefined])
    expect(parseMessage({ ...request, index }, 42)).toBeUndefined();
});

it("routes table controls by project and lane without accepting a PID, token, terminal or launch intent", () => {
  const raw = {
    type: "rowSession",
    revision: 12,
    key,
    lane: "app",
    action: "stop",
    sessionId: "spoofed",
    pid: 42,
    command: "ignored",
    token: "ignored",
  };
  for (const action of ["show", "stop"])
    for (const lane of ["app", "shell"])
      expect(parseMessage({ ...raw, action, lane }, 12)).toEqual({ type: "rowSession", key, action, lane });
  expect(parseMessage(raw, 11)).toBeUndefined();
  for (const patch of [
    { key: "clock" },
    { key: other + "/shell" },
    { lane: "service" },
    { action: "restart" },
  ])
    expect(parseMessage({ ...raw, ...patch }, 12)).toBeUndefined();
});
