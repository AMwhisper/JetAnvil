import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import localSchema from "../../../contracts/local/v1.schema.json" with { type: "json" };
import workspaceSchema from "../../../contracts/workspace/v1.schema.json" with { type: "json" };
import {
  validateLocalSettingsStructure,
  validateWorkspaceStructure,
  type LocalSettingsV1,
  type WorkspaceV1,
} from "../src/index.js";

const ajv = new Ajv2020({ strict: true, ownProperties: true });
const workspace = ajv.compile(workspaceSchema);
const local = ajv.compile(localSchema);
const workspaceId = "63efe6a2-21b4-4fdc-962e-13e988e98910";
const logger = "abfdbdf8-4344-4b55-b5f3-a67fe35e1124";
const ui = "b023ec49-43ee-4578-aa7a-96028d1193c4";
const base: WorkspaceV1 = {
  version: 1,
  workspace: { id: workspaceId, name: "lab" },
  projects: { logger: { projectId: logger, path: "../Logger" }, ui: { projectId: ui } },
};
const complete: WorkspaceV1 = {
  ...base,
  devices: { edge: { displayName: "Jetson", target: { architecture: "arm64", jetpack: "6.2.1" } } },
  profiles: {
    dev: { members: { logger: "default", ui: "development" }, device: "edge" },
    release: { members: { logger: "prod", ui: "release" } },
  },
  defaultProfile: "dev",
  bindings: [{ provider: "logger.data", consumer: "ui.events" }],
};
const settings: LocalSettingsV1 = {
  version: 1,
  workspaces: {
    [workspaceId]: {
      projects: {
        [logger]: "file:///home/developer/Log%20Service",
        [ui]: "vscode-remote://ssh-remote+workstation/home/dev/app",
      },
      devices: { edge: "ssh:sample-1234" },
    },
  },
};

it("preserves aliases and user-local overrides without inserting defaults or opening project paths", () => {
  for (const input of [base, complete]) {
    expect(workspace(input)).toBe(true);
    expect(validateWorkspaceStructure(input)).toStrictEqual({ ok: true, value: input });
  }
  for (const input of [{ version: 1 }, settings]) {
    expect(local(input)).toBe(true);
    expect(validateLocalSettingsStructure(input)).toStrictEqual({ ok: true, value: input });
  }
});

function rejectWorkspace(input: unknown) {
  expect(workspace(input)).toBe(false);
  expect(validateWorkspaceStructure(input).ok).toBe(false);
}
function rejectLocal(input: unknown) {
  expect(local(input)).toBe(false);
  expect(validateLocalSettingsStructure(input).ok).toBe(false);
}

const withServices = (services: unknown) => ({
  ...base,
  profiles: { dev: { members: { ui: "dev", logger: "default" }, services } },
});

it("accepts optional profile services and bounded health checks without injecting defaults", () => {
  const input = withServices({
    ui: { dependsOn: ["logger"], health: { type: "process" } },
    logger: { health: { type: "tcp", port: 65535, intervalSeconds: 30, timeoutSeconds: 120, retries: 10 } },
  });
  const copy = structuredClone(input);
  expect(workspace(input)).toBe(true);
  expect(validateWorkspaceStructure(input)).toStrictEqual({ ok: true, value: copy });
  expect(validateWorkspaceStructure(withServices({ logger: {}, ui: { dependsOn: [] } })).ok).toBe(true);
  rejectWorkspace({ ...base, services: { logger: {} } });
});

it("allows HTTP and heartbeat defaults and their exact field limits", () => {
  for (const health of [
    { type: "http", port: 1 },
    {
      type: "http",
      port: 65535,
      path: "/" + "a".repeat(95),
      jsonField: "X".repeat(32),
      expected: "_".repeat(32),
    },
    { type: "heartbeat" },
    { type: "heartbeat", maxAgeSeconds: 1 },
    { type: "heartbeat", maxAgeSeconds: 300 },
  ]) {
    const input = withServices({ logger: { health } });
    const expected = structuredClone(input);
    expect(validateWorkspaceStructure(input)).toStrictEqual({ ok: true, value: expected });
  }
});

it.each([
  { host: "example.org" },
  { headers: {} },
  { method: "POST" },
  { maxAgeSeconds: 1 },
  { port: 0 },
  { port: "8080" },
  ...["", "/", "/../api", "/a//b", "/path/", "/a?b", "/health#x", "/a%20b", "/a\n", "/" + "a".repeat(96)].map(
    (path) => ({ path }),
  ),
  ...["_status", "0a", "a.b", "a-b", "a\r", "a".repeat(33)].map((jsonField) => ({ jsonField })),
  ...[true, 1, null, "", "a\n", "ok!", "a".repeat(33)].map((expected) => ({ expected })),
])("rejects unsafe HTTP endpoints and invalid selectors %#", (patch) =>
  rejectWorkspace(withServices({ ui: { health: { type: "http", port: 80, ...patch } } })),
);

const names = Array.from({ length: 33 }, (_, i) => "svc-" + i);
it("bounds the number of services and direct dependencies independently", () => {
  const services = Object.fromEntries(names.map((key) => [key, {}]));
  rejectWorkspace(withServices(services));
  delete services["svc-32"];
  services["svc-0"] = { dependsOn: names.slice(1, 17) };
  expect(validateWorkspaceStructure(withServices(services)).ok).toBe(true);
  services["svc-0"] = { dependsOn: names.slice(1, 18) };
  rejectWorkspace(withServices(services));
});

it.each([
  null,
  {},
  { ui: null },
  { ui: { command: "start" } },
  { ui: { dependsOn: "logger" } },
  { ui: { dependsOn: ["logger", "logger"] } },
  { ui: { dependsOn: ["prototype"] } },
  { "invalid.alias": {} },
])("rejects malformed service maps %#", (services) => rejectWorkspace(withServices(services)));

it.each([
  {},
  { type: "http" },
  { type: "heartbeat", port: 1234 },
  { type: "heartbeat", path: "/health" },
  { type: "heartbeat", maxAgeSeconds: 0 },
  { type: "heartbeat", maxAgeSeconds: 301 },
  { type: "heartbeat", maxAgeSeconds: 0.5 },
  { type: "heartbeat", maxAgeSeconds: "10" },
  { type: "tcp", port: 80, jsonField: "status" },
  { type: "tcp", port: 80, expected: "ok" },
  { type: "process", maxAgeSeconds: 1 },
  { type: "tcp" },
  { type: "tcp", port: 0 },
  { type: "tcp", port: 65536 },
  { type: "tcp", port: "443" },
  { type: "tcp", port: 80, host: "example.com" },
  { type: "process", port: 80 },
  { type: "process", command: "check" },
  { type: "process", intervalSeconds: 0 },
  { type: "process", intervalSeconds: 31 },
  { type: "process", timeoutSeconds: 0 },
  { type: "process", timeoutSeconds: 121 },
  { type: "process", retries: 0 },
  { type: "process", retries: 11 },
  { type: "process", retries: 1.5 },
])("rejects invalid health probes %#", (health) => rejectWorkspace(withServices({ ui: { health } })));

it.each([
  { ...base, version: "1" },
  { ...base, version: 2 },
  { ...base, project: { name: "wrong document" } },
  { ...base, projects: {} },
  { ...base, projects: { ui: { path: "ui" } } },
  { ...base, projects: { ui: { projectId: ui, target: {} } } },
  { ...base, workspace: { id: workspaceId, name: "  " } },
  { ...base, profiles: {} },
  { ...base, profiles: { dev: { members: {} } } },
  { ...base, profiles: { dev: { members: { ui: "dev" }, extends: "release" } } },
  { ...base, devices: { edge: { sshKey: "forbidden" } } },
  { ...base, devices: { edge: { target: { jetpack: 6.2 } } } },
  { ...base, bindings: [{ consumer: "ui.events" }] },
  { ...base, bindings: [{ provider: "logger.data", consumer: "ui" }] },
  { ...base, bindings: [{ provider: "a.b.c", consumer: "ui.events" }] },
  settings,
])("rejects invalid workspace structure %#", rejectWorkspace);

it.each(["", "/root", "~/ui", "C:\\dev", "..\\ui", "file:///dev", "x//ui", "ui/*", "$ROOT", "a\nb"])(
  "rejects non-portable workspace path %j",
  (path) => rejectWorkspace({ ...base, projects: { ui: { projectId: ui, path } } }),
);

it.each(["__proto__", "constructor", "prototype", "a.b", "ABC", "dev\n", "a".repeat(65)])(
  "rejects invalid and reserved names at every endpoint %j",
  (key) => {
    rejectWorkspace({ ...base, projects: { [key]: { projectId: ui } } });
    rejectWorkspace({ ...base, profiles: { dev: { members: { ui: key } } } });
    rejectWorkspace({ ...base, bindings: [{ consumer: key + ".events", provider: "logger.data" }] });
    rejectWorkspace({ ...base, bindings: [{ consumer: "ui." + key, provider: "logger.data" }] });
    rejectLocal({ version: 1, workspaces: { [workspaceId]: { devices: { [key]: "edge" } } } });
  },
);

it.each(["id", "00000000-0000-0000-0000-000000000000", logger.toUpperCase(), ui + "\n"])(
  "keeps canonical project and workspace UUIDs consistent across documents %j",
  (id) => {
    rejectWorkspace({ ...base, workspace: { ...base.workspace, id } });
    rejectWorkspace({ ...base, projects: { ui: { projectId: id } } });
    rejectLocal({ version: 1, workspaces: { [id]: {} } });
    rejectLocal({ version: 1, workspaces: { [workspaceId]: { projects: { [id]: "file:///ui" } } } });
  },
);

it.each([
  { version: 1, password: "forbidden" },
  { version: 1, workspaces: { [workspaceId]: { privateKey: "forbidden" } } },
  { version: 1, workspaces: { [workspaceId]: { devices: { edge: "user@host" } } } },
  { version: 1, workspaces: { [workspaceId]: { devices: { edge: { password: "forbidden" } } } } },
  { version: 2 },
  base,
])("rejects credentials, project data and invalid local settings %#", rejectLocal);

it.each(["../ui", "/usr/src", "file://remote/dir", "https://host/a", "file:///x?token=key", "file:///x%"])(
  "rejects invalid local directory URI %j",
  (uri) => rejectLocal({ version: 1, workspaces: { [workspaceId]: { projects: { [ui]: uri } } } }),
);
