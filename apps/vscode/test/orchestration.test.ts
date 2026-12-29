import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import type { SSHConnection, ServiceStatus } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { serviceGroup, decorateInstalled } from "../src/orchestration.ts";
import { BackgroundService, allowedServiceAction } from "../src/service.ts";
import type { ExplorerRow } from "../src/protocol.ts";

const catalog = await inspectWorkspace(
  fileURLToPath(new URL("../../../examples/orchestration/jetanvil.workspace.yaml", import.meta.url)),
);
const id = (target: Pick<ServiceStatus, "projectId" | "environment">) =>
  target.projectId + "/" + target.environment;

function fixture() {
  const group = serviceGroup(catalog)!;
  const services = new Map<string, BackgroundService>();
  const remote = new Map<string, ServiceStatus>();
  const steps = group.steps;
  const upstream = steps[0]!.key;
  const downstream = steps[1]!.key;
  for (const [index, step] of steps.entries()) {
    const status: ServiceStatus = {
      ...step.target,
      state: "inactive",
      available: true,
      linger: false,
      unit: "jetanvil-" + step.target.projectId + "-default.service",
      revision: (index ? "a" : "b").repeat(64),
      releaseId: "c".repeat(64),
      enabled: false,
      restart: "on-failure",
      lockDigest: null,
      restarts: 0,
      pid: null,
      startedAt: null,
      orchestration: step.plan,
      health: { state: "stopped", failures: 0, checkedAt: null },
    };
    const service = new BackgroundService(step.target);
    services.set(step.key, service);
    service.view.status = status;
    remote.set(step.key, status);
  }
  const rows = (): ExplorerRow[] =>
    steps.map((s) => ({
      ...s.target,
      key: s.key,
      name: s.alias,
      alias: s.alias,
      active: s.key === upstream,
      member: true,
      service: { ...services.get(s.key)!.view },
    }));
  const change = (key: string, patch: Partial<ServiceStatus>) => {
    const status = { ...remote.get(key)!, ...patch };
    remote.set(key, status);
    return status;
  };
  const update = (key: string, active: boolean) =>
    change(key, {
      state: active ? "active" : "inactive",
      pid: active ? 123 : null,
      health: { state: active ? "healthy" : "stopped", failures: 0, checkedAt: active ? 1 : null },
    });
  const controlService = vi.fn<SSHConnection["controlService"]>(async (request) => {
    expect(request.expected).toBe(remote.get(id(request))?.revision);
    return update(id(request), request.action === "start");
  });
  const serviceStatus = vi.fn<SSHConnection["serviceStatus"]>(async (target) => remote.get(id(target))!);
  const abort = new AbortController();
  const prepare = (action: "start" | "stop") => group.prepare(action, rows(), (key) => services.get(key));
  const execute = (action: "start" | "stop", members = prepare(action)) =>
    group.run(action, members!, { controlService, serviceStatus }, abort.signal, vi.fn(), vi.fn(), vi.fn());
  return {
    group,
    rows,
    remote,
    services,
    update,
    upstream,
    downstream,
    prepare,
    execute,
    controlService,
    serviceStatus,
    change,
    abort,
  };
}

it("accepts a revisioned group intent without any Webview-supplied targets, settings or order", () => {
  const input = {
    type: "orchestrationAction",
    action: "start",
    revision: 3,
    order: ["untrusted"],
    command: "arbitrary",
    health: { type: "tcp", port: 1 },
  };
  expect(parseMessage(input, 3)).toEqual({ type: input.type, action: "start" });
  expect(parseMessage(input, 4)).toBeUndefined();
  expect(parseMessage({ ...input, action: "delete" }, 3)).toBeUndefined();
});

it("binds dependency names to saved deployment identities and rejects changed or partial selections", () => {
  const { group, rows, upstream, downstream } = fixture();
  const preview = rows();
  expect(group.view(preview).order).toEqual([upstream, downstream]);
  expect(preview[1]?.service?.dependencies).toEqual(["clock"]);
  expect(group.matches(serviceGroup(catalog))).toBe(true);
  expect(group.matches(serviceGroup({ ...catalog, plan: { ...catalog.plan, profile: "other" } }))).toBe(
    false,
  );
  const blocked = serviceGroup(catalog, new Map([[upstream, "transient"]]))!;
  expect(blocked.view(preview).startBlocked).toMatch(/temporary/);
  expect(group.matches(blocked)).toBe(false);
  const incomplete = serviceGroup({ ...catalog, roots: new Map() })!;
  expect(incomplete.view(rows()).order).toEqual([]);
  expect(incomplete.view(rows()).stopBlocked).toMatch(/member/);
});

it("uses installed health for individual control guards and rejects a drifted policy for the group", () => {
  const { group, rows, upstream, downstream } = fixture();
  const view = rows();
  decorateInstalled(view);
  expect(
    allowedServiceAction({ type: "serviceAction", key: upstream, action: "remove" }, view[0]!, false),
  ).toBe(false);
  expect(
    allowedServiceAction({ type: "serviceAction", key: downstream, action: "start" }, view[1]!, false),
  ).toBe(false);
  const status = view[0]!.service!.status!;
  view[0]!.service!.status = {
    ...status,
    orchestration: { dependsOn: [], health: { ...status.orchestration!.health, port: 1111 } },
  };
  expect(group.view(view).startBlocked).toMatch(/Update/);
  expect(view[1]!.service?.installBlocked).toMatch(/clock/);
  expect(group.view(view).stopBlocked).toMatch(/individually/);
});

it("starts in dependency order, confirms readiness and stops in reverse", async () => {
  const { execute, controlService, upstream, downstream, prepare } = fixture();
  expect(await execute("start")).toEqual({ action: "start", completed: ["clock", "reader"] });
  expect(prepare("start")).toBeUndefined();
  expect(await execute("stop")).toEqual({ action: "stop", completed: ["reader", "clock"] });
  expect(controlService.mock.calls.map(([target]) => id(target))).toEqual([
    upstream,
    downstream,
    downstream,
    upstream,
  ]);
});

it("skips a prerequisite that is already healthy and does not roll it back on failure", async () => {
  const { execute, update, controlService, group, services, upstream, remote } = fixture();
  services.get(upstream)!.view.status = update(upstream, true);
  controlService.mockRejectedValueOnce(Error("no launch"));
  expect(await execute("start")).toBeUndefined();
  expect(group.progress.error).toMatch(/reader.*no launch/);
  expect(controlService).toHaveBeenCalledTimes(1);
  expect(remote.get(upstream)?.health?.state).toBe("healthy");
});

it("reads the whole group again before writing a single unit", async () => {
  const { execute, prepare, change, downstream, group, controlService } = fixture();
  const members = prepare("start");
  change(downstream, { revision: "d".repeat(64) });
  expect(await execute("start", members)).toBeUndefined();
  expect(controlService).not.toHaveBeenCalled();
  expect(group.progress.error).toMatch(/reader changed/);
});

it("stops a partial start if the prerequisite degrades before the next service", async () => {
  const { execute, upstream, controlService, update, change, group } = fixture();
  controlService.mockImplementationOnce(async () => {
    const result = update(upstream, true);
    change(upstream, { health: { state: "degraded", failures: 1, checkedAt: 22 } });
    return result;
  });
  expect(await execute("start")).toBeUndefined();
  expect(controlService).toHaveBeenCalledTimes(1);
  expect(group.progress.error).toMatch(/clock is not healthy.*Completed: clock/);
});

it("does not start another member after cancellation or retry an uncertain change", async () => {
  const { execute, controlService, abort, group, update, upstream } = fixture();
  controlService.mockImplementationOnce(async () => {
    abort.abort();
    return update(upstream, true);
  });
  expect(await execute("start")).toBeUndefined();
  expect(controlService).toHaveBeenCalledTimes(1);
  expect(group.progress.busy).toBeUndefined();
  expect(group.progress.error).toMatch(/interrupted/);
});

it("updates the check time without expiring controls until a real health transition", async () => {
  const { services, serviceStatus, update, change, upstream, abort } = fixture();
  const service = services.get(upstream)!;
  service.view.status = update(upstream, true);
  change(upstream, { health: { state: "healthy", checkedAt: 500, failures: 0 } });
  expect(await service.read({ serviceStatus }, abort.signal)).toBe(false);
  expect(service.view.status.health?.checkedAt).toBe(500);
  change(upstream, { health: { state: "degraded", checkedAt: 600, failures: 1 } });
  expect(await service.read({ serviceStatus }, abort.signal)).toBe(true);
});

function checkpointFixture() {
  const f = fixture();
  const store = new Map<string, unknown>();
  const memory = {
    get: (key: string) => store.get(key),
    update: async (key: string, value: unknown) => {
      store.set(key, structuredClone(value));
    },
  } as Pick<import("vscode").Memento, "get" | "update">;
  const { checkpoint } = f.group;
  checkpoint.bind("host-a", memory);
  for (const step of f.group.steps) f.services.get(step.key)!.view.status = f.update(step.key, true);
  const rows = () =>
    f.rows().map((r) => ({ ...r, integrity: "verified" as const, releaseId: r.service!.status!.releaseId! }));
  const pins = f.group.steps.map((s, i) => ({
    ...s.target,
    releaseId: "c".repeat(64),
    lockDigest: null,
    definition: (i ? "1" : "2").repeat(64),
  }));
  return { ...f, rows, checkpoint, memory, pins, store };
}

it("saves only a complete healthy set and scopes saved pins to host, profile and membership", async () => {
  const { checkpoint, rows, pins, memory, store } = checkpointFixture();
  expect(checkpoint.prepare(rows(), "checkpoint")).toHaveLength(2);
  expect(checkpoint.prepare(rows().slice(1), "checkpoint")).toBeUndefined();
  for (const patch of [{ releaseId: "e".repeat(64) }, { busy: true }, { integrity: "changed" }])
    expect(
      checkpoint.prepare([{ ...rows()[0]!, ...patch } as ExplorerRow, rows()[1]!], "checkpoint"),
    ).toBeUndefined();
  await checkpoint.save(pins);
  expect(checkpoint.view(rows()).checkpoint?.members).toHaveLength(2);
  expect(checkpoint.prepare(rows(), "previewRollback")).toBeUndefined();
  checkpoint.bind("host-b", memory);
  expect(checkpoint.view(rows()).checkpoint).toBeUndefined();
  const other = serviceGroup({ ...catalog, plan: { ...catalog.plan, profile: "other" } })!.checkpoint;
  other.bind("host-a", memory);
  expect(other.view(rows()).checkpoint).toBeUndefined();
  const reload = serviceGroup(catalog)!.checkpoint;
  reload.bind("host-a", memory);
  expect(reload.view(rows()).checkpoint?.members[0]?.releaseId).toBe(pins[0]!.releaseId);
  // Corrupt local state cannot redirect a service to an arbitrary directory.
  store.set([...store.keys()][0]!, {
    createdAt: Date.now(),
    members: pins.map((p) => ({ ...p, directory: "other" })),
  });
  reload.reset();
  reload.bind("host-a", memory);
  expect(reload.view(rows()).checkpoint).toBeUndefined();
});

it("binds the preview to exact service revisions, active states, release links and the connection", async () => {
  const { checkpoint, pins, rows, memory } = checkpointFixture();
  await checkpoint.save(pins);
  const next = rows().map((row) => ({ ...row, releaseId: "d".repeat(64) }));
  const selected = checkpoint.prepare(next, "previewRollback")!;
  expect(selected[0]).toMatchObject({
    expectedCurrent: "d".repeat(64),
    releaseId: "c".repeat(64),
    definition: pins[0]!.definition,
  });
  expect(checkpoint.prepare(next, "rollback")).toBeUndefined();
  checkpoint.approve(selected);
  expect(checkpoint.prepare(next, "rollback")).toEqual(selected);
  expect(JSON.stringify(checkpoint.view(next))).not.toContain(pins[0]!.definition);
  for (const patch of [{ revision: "b".repeat(64) }, { state: "inactive" as const }]) {
    checkpoint.approve(selected);
    const changed = next.map((row) => ({
      ...row,
      service: { ...row.service, status: { ...row.service!.status!, ...patch } },
    }));
    expect(checkpoint.view(changed).preview).toBe(false);
    expect(checkpoint.prepare(next, "rollback")).toBeUndefined();
  }
  checkpoint.approve(selected);
  expect(checkpoint.prepare(rows(), "rollback")).toBeUndefined();
  checkpoint.reset();
  checkpoint.bind("host-a", memory);
  expect(checkpoint.prepare(next, "rollback")).toBeUndefined();
});

it("reports health for the whole group without starting a stopped member", async () => {
  const { group, services, controlService, serviceStatus, update, downstream, abort } = checkpointFixture();
  const check = () =>
    group.check(
      (key) => services.get(key),
      { serviceStatus, controlService },
      abort.signal,
      vi.fn(),
      vi.fn(),
    );
  expect(await check()).toEqual({ action: "check", healthy: true });
  update(downstream, false);
  expect(await check()).toEqual({ action: "check", healthy: false });
  expect(group.progress.message).toMatch(/reader.*stopped/);
  expect(controlService).not.toHaveBeenCalled();
  expect(serviceStatus).toHaveBeenCalledTimes(4);
});

it.each(["check", "checkpoint", "previewRollback", "rollback"])(
  "accepts only the scoped %s intent",
  (action) => {
    const raw = {
      type: "orchestrationAction",
      action,
      revision: 8,
      members: ["untrusted"],
      releaseId: "f".repeat(64),
      approved: true,
    };
    expect(parseMessage(raw, 8)).toEqual({ type: "orchestrationAction", action });
    expect(parseMessage(raw, 9)).toBeUndefined();
  },
);
