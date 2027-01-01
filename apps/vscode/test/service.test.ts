import { expect, it, vi } from "vitest";
import type { ServiceStatus, SSHConnection, VerifiedRelease } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import {
  BackgroundService,
  allowedServiceAction,
  serviceInstallBlock,
  servicePrompt,
} from "../src/service.ts";
import { ReleaseHistory } from "../src/release-history.ts";
import type { ExplorerRow, ServiceMessage } from "../src/protocol.ts";
import type { ProjectDelivery } from "../src/project-delivery.ts";

const target = {
  projectId: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7",
  environment: "dev",
  directory: "apps/metrics",
};
const key = target.projectId + "/dev";
const releaseId = "a".repeat(64);
const revision = "b".repeat(64);
const unit = "jetanvil-" + target.projectId + "-dev.service";
const status: ServiceStatus = {
  ...target,
  unit,
  available: true,
  linger: false,
  state: "inactive",
  revision,
  releaseId,
  lockDigest: null,
  enabled: false,
  restart: "on-failure",
  pid: null,
  restarts: 0,
  startedAt: null,
};
const row: ExplorerRow = {
  ...target,
  key,
  active: true,
  member: true,
  name: "Metrics",
  integrity: "verified",
  releaseId,
  service: { status },
  history: {
    current: releaseId,
    skipped: 0,
    releases: [{ kind: "source", createdAt: 1, releaseId, files: 1, bytes: 3 }],
  },
};
const install: ServiceMessage = {
  type: "serviceAction",
  key,
  action: "install",
  releaseId,
  restart: "on-failure",
};
const intent = (action: Exclude<ServiceMessage["action"], "install">): ServiceMessage => ({
  type: "serviceAction",
  action,
  key,
});
const signal = new AbortController().signal;
const runtime = { entry: "main.py", type: "python", args: ["local"], env: { SAMPLE: "secret-value" } };
const delivery = {
  key,
  view: { directory: target.directory },
  settings: { runtime: { ...runtime, terminal: false, restart: "on-failure" } },
} as unknown as ProjectDelivery;

it("ignores supplied units, commands, revisions and arguments, and rejects stale or malformed actions", () => {
  for (const msg of [
    install,
    intent("start"),
    intent("stop"),
    intent("linger"),
    intent("logs"),
    intent("remove"),
  ]) {
    const raw = {
      ...msg,
      revision: 8,
      runtime: { entry: "remote" },
      expected: revision,
      unit: "unrelated.service",
      pid: 123,
    };
    expect(parseMessage(raw, 8)).toEqual(msg);
    expect(parseMessage(raw, 9)).toBeUndefined();
  }
  for (const edit of [
    { action: "execute" },
    { releaseId: "latest" },
    { key: "../dev" },
    { restart: "always" },
  ])
    expect(parseMessage({ ...install, ...edit, revision: 1 }, 1)).toBeUndefined();
});

it("requires a verified current release and an idle active member for installation", () => {
  expect(serviceInstallBlock(row, delivery)).toBeUndefined();
  expect(
    serviceInstallBlock(row, { ...delivery, view: { ...delivery.view, override: true } } as ProjectDelivery),
  ).toMatch(/temporary override/);
  expect(allowedServiceAction(install, row, false)).toBe(true);
  expect(allowedServiceAction(install, row, true)).toBe(false);
  for (const patch of [
    { member: false },
    { releaseId: "f".repeat(64) },
    { active: false },
    { service: { status, installBlocked: "not saved" } },
  ])
    expect(allowedServiceAction(install, { ...row, ...patch }, false)).toBe(false);
  expect(serviceInstallBlock({ ...row, busy: true }, delivery)).toMatch(/Stop/);
  expect(serviceInstallBlock({ ...row, integrity: "changed" }, delivery)).toMatch(/verify/);
  const other = {
    ...row,
    active: false,
    service: { status: { ...status, state: "active" as const, pid: 123 } },
  };
  expect(allowedServiceAction(intent("stop"), other, true)).toBe(true);
  expect(allowedServiceAction(intent("start"), other, false)).toBe(false);
  expect(allowedServiceAction(intent("remove"), other, false)).toBe(false);
  expect(
    allowedServiceAction(
      intent("remove"),
      { ...row, service: { status: { ...status, enabled: true } } },
      false,
    ),
  ).toBe(false);
});

it("distinguishes per-service autostart from the account-wide linger setting", () => {
  expect(servicePrompt(intent("enable"), status, delivery)?.warning).toMatch(/login/);
  expect(servicePrompt(intent("enable"), { ...status, linger: true }, delivery)?.warning).toMatch(/at boot/);
  expect(servicePrompt(intent("linger"), status, delivery)?.warning).toMatch(/all its user services/);
  for (const linger of [true, null])
    expect(
      allowedServiceAction(intent("linger"), { ...row, service: { status: { ...status, linger } } }, false),
    ).toBe(false);
  expect(JSON.stringify(servicePrompt(install, status, delivery))).not.toContain("secret-value");
});

it("says for the deployed release, not for the local build, what the service starts with", () => {
  const program = "ros/lib/reader/read";
  const ros = { program, summary: "ROS 2 humble · Domain 0" };
  const node = {
    ...delivery,
    ros,
    settings: { runtime: { type: "ros2", entry: "reader/read" } },
  } as unknown as ProjectDelivery;
  const detail = (nodes?: string[], project = node) =>
    servicePrompt(install, status, project, undefined, nodes)!.detail;
  expect(detail([program])).toContain("Python packages of this release");
  for (const nodes of [undefined, [], ["ros/lib/reader/other"]])
    expect(detail(nodes)).toContain("Check libraries with the device loader");
  expect(detail(undefined, delivery)).not.toMatch(/libraries|packages/);
});

it("revalidates saved settings around release verification and forwards only the pinned entry", async () => {
  const service = new BackgroundService(target);
  service.view.status = { ...status, state: "absent", revision: null, releaseId: null };
  const history = new ReleaseHistory(target);
  Object.assign(history.view, row.history);
  const verified: VerifiedRelease = {
    ...target,
    releaseId,
    current: releaseId,
    binding: { kind: "source" },
    files: [{ path: "main.py", size: 3, executable: false, sha256: "d".repeat(64) }],
  };
  const installService = vi.fn(async () => status);
  const client = { installService, verifyRelease: vi.fn(async () => verified) } as unknown as SSHConnection;
  const validate = vi.fn(async () => {});
  await service.perform(client, install, signal, vi.fn(), { history, validate, delivery });
  expect(validate).toHaveBeenCalledTimes(2);
  expect(installService).toHaveBeenCalledExactlyOnceWith(
    { ...target, runtime, expected: null, releaseId, restart: "on-failure" },
    signal,
  );
  validate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("changed"));
  await expect(
    service.perform(client, install, signal, vi.fn(), { history, validate, delivery }),
  ).rejects.toThrow(/changed/);
  expect(installService).toHaveBeenCalledTimes(1);
});

it("keeps logs out of command replies, clears them on a new revision and never fetches logs while polling", async () => {
  const service = new BackgroundService(target);
  const serviceStatus = vi
    .fn()
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, revision: "e".repeat(64) });
  const serviceLogs = vi.fn(async () => ({
    ...target,
    revision,
    lines: ["sensitive output"],
    truncated: true,
  }));
  const client = { serviceStatus, serviceLogs } as unknown as SSHConnection;
  await service.read(client, signal);
  expect(serviceLogs).not.toHaveBeenCalled();
  expect(await service.perform(client, intent("logs"), signal, vi.fn())).toEqual({
    lineCount: 1,
    truncated: true,
  });
  expect(serviceLogs).toHaveBeenCalledWith({ ...target, expected: revision }, signal);
  expect(service.view.logs?.lines).toEqual(["sensitive output"]);
  await service.read(client, signal);
  expect(service.view.logs).toBeUndefined();
  expect(serviceLogs).toHaveBeenCalledTimes(1);
});

it("keeps polling installed services through a transient read failure without authorizing stale controls", async () => {
  const service = new BackgroundService(target);
  const client = {
    serviceStatus: vi
      .fn()
      .mockResolvedValueOnce(status)
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce({ ...status, state: "absent", revision: null, releaseId: null }),
  };
  expect(service.shouldPoll).toBe(false);
  await service.read(client, signal);
  expect(service.shouldPoll).toBe(true);
  expect(await service.read(client, signal)).toBe(true);
  expect(service.view.status).toBeUndefined();
  expect(service.shouldPoll).toBe(true);
  expect(await service.read(client, signal)).toBe(false);
  expect(await service.read(client, signal)).toBe(true);
  expect(service.view.status).toEqual(status);
  expect(service.view.error).toBeUndefined();
  await service.read(client, signal);
  expect(service.shouldPoll).toBe(false);
});

it("shows the saved HTTP or heartbeat check before installation and reserves only the heartbeat channel", () => {
  const common = { intervalSeconds: 1, timeoutSeconds: 20, retries: 2 };
  const http = {
    dependsOn: [],
    health: {
      ...common,
      type: "http" as const,
      port: 18766,
      path: "/ready",
      jsonField: "state",
      expected: "online",
    },
  };
  const plan = { dependsOn: [], health: { ...common, type: "heartbeat" as const, maxAgeSeconds: 7 } };
  expect(servicePrompt(install, status, delivery, { plan: http })?.detail).toContain(
    "GET http://127.0.0.1:18766/ready · JSON state = online",
  );
  expect(servicePrompt(install, status, delivery, { plan })?.detail).toContain("Heartbeat within 7 s");
  const reserved = {
    ...delivery,
    settings: { runtime: { ...runtime, env: { JETANVIL_HEARTBEAT_FD: "7" } } },
  } as unknown as ProjectDelivery;
  expect(serviceInstallBlock({ ...row, service: { plan } }, reserved)).toContain("reserved");
  expect(serviceInstallBlock(row, reserved)).toBeUndefined();
});

it("watches only installed supervised services in the background and retries transient errors", async () => {
  const service = new BackgroundService(target);
  const client = {
    serviceStatus: vi
      .fn()
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce({ ...status, orchestration: { dependsOn: [], health: { type: "process" } } })
      .mockRejectedValueOnce(Error("busy"))
      .mockRejectedValueOnce(Error("busy"))
      .mockResolvedValueOnce(status),
  };
  for (const expected of [false, true, true, true, false]) {
    await service.read(client, signal);
    expect(service.watchHealth).toBe(expected);
  }
});
