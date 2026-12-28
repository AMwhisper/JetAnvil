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
