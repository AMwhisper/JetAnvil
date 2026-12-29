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
