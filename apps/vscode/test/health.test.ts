import { expect, it } from "vitest";
import type { ServiceDiagnostic, ServiceStatus } from "@jetanvil/controller";
import type { ExplorerRow } from "../src/protocol.ts";
import { parseMessage } from "../src/bridge.ts";
import { HealthAlerts } from "../src/health.ts";

const projectId = "3466e4df-0dca-42cb-8e54-cbbc56efa5b7";
const key = projectId + "/dev";
const id = "b".repeat(16);
const fault: ServiceDiagnostic = {
  id,
  at: 300,
  code: "json-mismatch",
  state: "degraded",
  httpStatus: 200,
  failures: 1,
};
const ready: ServiceDiagnostic = {
  id: "1".repeat(16),
  at: 100,
  code: "ready",
  state: "healthy",
  failures: 0,
};
const recovered: ServiceDiagnostic = { ...ready, id: "2".repeat(16), code: "recovered" };
function member(events: ServiceDiagnostic[], override: Partial<ServiceStatus> = {}): ExplorerRow {
  const status: ServiceStatus = {
    available: true,
    unit: "service",
    projectId,
    environment: "dev",
    directory: "demo",
    revision: "a".repeat(64),
    releaseId: "b".repeat(64),
    lockDigest: null,
    linger: false,
    state: "active",
    pid: 10,
    restarts: 0,
    startedAt: 1,
    restart: "on-failure",
    enabled: false,
    diagnostics: events,
    health: { state: events.at(-1)?.state ?? "degraded", failures: 1, checkedAt: 301 },
    orchestration: {
      dependsOn: [],
      health: {
        type: "http",
        port: 12345,
        path: "/health",
        jsonField: "status",
        expected: "ok",
        intervalSeconds: 2,
        retries: 3,
        timeoutSeconds: 20,
      },
    },
    ...override,
  };
  return {
    key,
    projectId,
    environment: "dev",
    member: true,
    active: false,
    name: "Provider",
    directory: "demo",
    service: { status },
  };
}

it("rejects stale acknowledgments and drops fields outside the webview protocol", () => {
  const message = { type: "acknowledgeAlert", key, id };
  expect(parseMessage({ ...message, revision: 9, action: "restart" }, 9)).toEqual(message);
  for (const bad of [
    { revision: 8 },
    { key: "../other" },
    { id: "../id" },
    { id: id.toUpperCase() },
    { id: 1 },
  ])
    expect(parseMessage({ ...message, revision: 9, ...bad }, 9)).toBeUndefined();
});

it("shows the installed cause, deduplicates samples and keeps acknowledgment through a read error", () => {
  const alerts = new HealthAlerts(),
    ssh = {};
  const row = member([ready, fault]);
  const poll = () => alerts.decorate([row], ssh, true);
  expect(alerts.decorate([row], ssh, false)).toEqual([]);
  expect(poll()).toMatchObject([{ key, severity: "warning" }]);
  expect(row.service!.diagnostics!.alert).toMatchObject({
    id,
    acknowledged: false,
    detail: expect.stringContaining("HTTP 200"),
  });
  expect(alerts.acknowledge("other", id)).toBe(false);
  expect(alerts.acknowledge(key, ready.id)).toBe(false);
  expect(alerts.acknowledge(key, id)).toBe(true);
  expect(alerts.acknowledge(key, id)).toBe(false);
  expect(alerts.decorate([{ ...row, service: { error: "busy" } }], ssh, true)).toEqual([]);
  row.service!.status!.health!.failures++;
  expect(poll()).toEqual([]);
  expect(row.service!.diagnostics!.alert?.acknowledged).toBe(true);
  const failed = member([{ ...fault, state: "unhealthy", id: "c".repeat(16) }]);
  expect(alerts.decorate([failed], ssh, true)).toMatchObject([{ severity: "error" }]);
  expect(failed.service!.diagnostics!.alert?.acknowledged).toBe(false);
  const fixed = member([ready, fault, recovered]);
  expect(alerts.decorate([fixed], ssh, true)).toMatchObject([{ severity: "info" }]);
  expect(fixed.service!.diagnostics!.alert).toBeUndefined();
  expect(fixed.service!.diagnostics!.events.map((e) => e.id)).toEqual([recovered.id, id, ready.id]);
  expect(alerts.decorate([fixed], ssh, true)).toEqual([]);
  expect(alerts.acknowledge(key, id)).toBe(false);
  expect(poll()).toHaveLength(1);
});

it("announces a recovered incident between samples only to an existing observer", () => {
  const alerts = new HealthAlerts(),
    ssh = {};
  const fixed = member([ready, fault, recovered]);
  expect(alerts.decorate([member([ready])], ssh, true)).toEqual([]);
  expect(alerts.decorate([fixed], ssh, true)).toMatchObject([{ severity: "info" }]);
  expect(alerts.decorate([fixed], {}, true)).toEqual([]);
  expect(
    alerts.decorate(
      [member([fault], { state: "inactive", health: { state: "stopped", failures: 0, checkedAt: null } })],
      ssh,
      true,
    ),
  ).toEqual([]);
});

it("scopes active alerts to the member, session and installed revision", () => {
  const alerts = new HealthAlerts(),
    ssh = {};
  const row = member([fault]);
  const other = { ...member([fault]), key: projectId + "/other" };
  expect(alerts.decorate([row, other], ssh, true)).toHaveLength(2);
  expect(alerts.acknowledge(key, id)).toBe(true);
  expect(alerts.decorate([row, other], ssh, true)).toEqual([]);
  expect(other.service!.diagnostics!.alert!.acknowledged).toBe(false);
  row.service!.status!.revision = "c".repeat(64);
  expect(alerts.decorate([row], ssh, true)).toHaveLength(1);
  expect(alerts.acknowledge(key, id)).toBe(true);
  expect(alerts.decorate([row], undefined, true)).toEqual([]);
  expect(alerts.decorate([row], {}, true)).toHaveLength(1);
  expect(row.service!.diagnostics!.alert!.acknowledged).toBe(false);
});

it("does not fabricate history for older supervised units or alert on normal startup", () => {
  const alerts = new HealthAlerts(),
    ssh = {};
  const row = member([], { diagnostics: undefined });
  expect(alerts.decorate([row], ssh, true)).toHaveLength(1);
  expect(row.service!.diagnostics!.events).toEqual([]);
  expect(row.service!.diagnostics!.alert?.hint).toContain("older services");
  expect(alerts.decorate([row], ssh, true)).toEqual([]);
  expect(alerts.decorate([member([{ ...fault, state: "starting" }])], ssh, true)).toEqual([]);
  expect(alerts.decorate([member([], { orchestration: undefined, health: undefined })], ssh, true)).toEqual(
    [],
  );
});
