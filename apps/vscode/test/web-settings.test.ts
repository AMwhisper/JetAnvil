import type * as vscode from "vscode";
import { beforeEach, expect, it, vi } from "vitest";
import { parseProjectV2, webApps } from "@jetanvil/core";
import { addWebApp, entries, saveLocal, webProject, type AppSpec } from "../src/web-settings.ts";

const host = vi.hoisted(() => ({
  detect: vi.fn(),
  read: vi.fn(),
  open: vi.fn(),
  apply: vi.fn(),
  pick: vi.fn(),
  input: vi.fn(),
  trusted: true,
}));
vi.mock("@jetanvil/discovery", () => ({ detectWebApps: host.detect }));
vi.mock("@jetanvil/discovery/import", () => ({ readManifest: host.read }));
vi.mock("vscode", () => ({
  window: { showQuickPick: host.pick, showInputBox: host.input },
  Uri: { file: (fsPath: string) => ({ scheme: "file", fsPath }) },
  Range: class {},
  WorkspaceEdit: class {
    text = "";
    replace(_file: string, _range: unknown, text: string) {
      this.text = text;
    }
  },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    textDocuments: [],
    openTextDocument: host.open,
    applyEdit: host.apply,
  },
}));

const id = "0194c12a-2d17-4c88-b827-93a0c93bb840";
const yaml = "# Keep this comment\nversion: 2\nproject: { id: " + id + ", name: Replay }\n";
const multi =
  yaml +
  "defaultEnvironment: dev\ndefaults:\n  web:\n    apps:\n      disabled: { enabled: false }\n      replay: { port: 5000 }\nenvironments:\n  dev: {}\n  prod: {}\n";
const local: AppSpec = { name: "Receipts", port: 5001, protocol: "http", path: "/status" };
const file = "/tmp/replay/jetanvil.yaml";
const hint = { name: "Flask", port: 5001, path: "/", source: "app.py", line: 17 };

beforeEach(() => {
  vi.resetAllMocks();
  host.trusted = true;
  host.detect.mockResolvedValue([hint]);
});

function setup(source = multi) {
  let text = source;
  const project = parseProjectV2(source);
  const data = new Map<string, unknown>();
  const store = {
    get: (key: string) => data.get(key),
    update: vi.fn(async (key: string, value: unknown) => {
      data.set(key, value);
    }),
    keys: () => [...data.keys()],
  } as unknown as vscode.Memento;
  const doc = {
    isDirty: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    save: vi.fn(async () => true),
  };
  host.open.mockResolvedValue(doc);
  host.read.mockImplementation(async () => source);
  host.apply.mockImplementation(async (edit: { text: string }) => {
    text = edit.text;
    return true;
  });
  const target = webProject(file, project, project.defaultEnvironment, undefined, store);
  const input: Record<string, string> = {
    "Device port": "5001",
    "Application ID": "receipts",
    "Display name": "Receipts",
    "Entry path": "/status",
  };
  const choices = [0, 0, 0];
  host.pick.mockImplementation(async (items: unknown[]) => items[choices.shift() ?? 0]);
  host.input.mockImplementation(
    async (options: { prompt: string; value: string }) => input[options.prompt] ?? options.value,
  );
  const add = (current = () => true) => addWebApp(target, store, current);
  return { project, store, doc, target, input, choices, add };
}

it("uses source hints only as editable suggestions and scopes local choices by project, environment and workspace", async () => {
  const { project, target, store, choices, add } = setup();
  choices[0] = 1;
  await add();
  expect(host.detect).toHaveBeenCalledWith("/tmp/replay", project.environments.get("dev")!.settings.files);
  expect(host.pick.mock.calls[0]![0][1]).toMatchObject({ description: "app.py:17" });
  expect(host.input.mock.calls[2]![0].value).toBe("Flask");
  expect(target.scope).toBe("single/" + id + "/dev");
  expect(target.local).toEqual({ receipts: local });
  expect(host.apply).not.toHaveBeenCalled();
  expect(entries(webProject(file, project, "dev", undefined, store))).toMatchObject([
    { id: "replay" },
    { id: "receipts", ...local, forward: "manual", open: "manual" },
  ]);
  expect(webProject(file, project, "dev", "workspace", store).local).toEqual({});
  expect(webProject(file, project, "prod", undefined, store).local).toEqual({});
  await saveLocal(store, target, {});
  expect(entries(target)).toHaveLength(1);
});

it("ignores invalid, shadowed and duplicate local declarations and never auto-starts a stored target", () => {
  const { target } = setup();
  target.local = {
    disabled: { ...local, port: 5100 },
    replay: { ...local, port: 5200 },
    bad: { ...local, path: "//elsewhere" },
    same: { ...local, port: 5000 },
    tool: { ...local, forward: "onRun", open: "browser" } as AppSpec,
    duplicate: local,
    "bad id": { ...local, port: 5300 },
    huge: { ...local, port: 70000 },
  };
  expect(entries(target)).toMatchObject([
    { id: "replay", port: 5000 },
    { id: "tool", port: 5001, forward: "manual", open: "manual" },
  ]);
});

it.each([multi, yaml])(
  "saves a reviewed manual application with comments and correct environment scope",
  async (source) => {
    const { target, doc, store, choices, add } = setup(source);
    choices[2] = 1;
    host.detect.mockRejectedValue(new Error("No files"));
    await add();
    expect(doc.save).toHaveBeenCalledOnce();
    expect(store.update).not.toHaveBeenCalled();
    expect(doc.getText()).toContain("# Keep this comment");
    const saved = parseProjectV2(doc.getText());
    expect(webApps(saved.environments.get(target.env)!.settings)).toContainEqual(
      expect.objectContaining({ id: "receipts", ...local }),
    );
    if (saved.environments.has("prod"))
      expect(webApps(saved.environments.get("prod")!.settings)).toMatchObject([{ id: "replay" }]);
  },
);

it("refuses a declaration that would invalidate a downstream inherited environment", async () => {
  const { choices, add } = setup(
    multi.replace("prod: {}", "prod: { extends: dev, web: { apps: { other: { port: 5001 } } } }"),
  );
  choices[2] = 1;
  await expect(add()).rejects.toThrow(/already used/);
  expect(host.apply).not.toHaveBeenCalled();
});

it.each([
  ["Device port", "5000"],
  ["Device port", "0"],
  ["Device port", "65536"],
  ["Application ID", "disabled"],
  ["Application ID", "replay"],
  ["Application ID", "constructor"],
  ["Entry path", "//other"],
  ["Display name", "  "],
])("rejects unsafe or conflicting %s (%s)", async (field, value) => {
  const { input, store, add } = setup();
  input[field] = value;
  await expect(add()).rejects.toThrow();
  expect(host.apply).not.toHaveBeenCalled();
  expect(store.update).not.toHaveBeenCalled();
});

it("rejects overwriting a locally defined ID with either storage choice", async () => {
  const { store, target, add } = setup();
  await saveLocal(store, target, { receipts: { ...local, port: 5050 } });
  await expect(add()).rejects.toThrow("ID is already in use");
  expect(host.apply).not.toHaveBeenCalled();
  expect(store.update).toHaveBeenCalledOnce();
});

it("checks workspace trust and stale selections after async prompts", async () => {
  const { store, add } = setup();
  host.trusted = false;
  await add();
  expect(host.detect).not.toHaveBeenCalled();
  host.trusted = true;
  await add(() => host.pick.mock.calls.length < 3);
  expect(store.update).not.toHaveBeenCalled();
  expect(host.apply).not.toHaveBeenCalled();
});

it("does not replace dirty or externally changed files", async () => {
  const { doc, choices, add } = setup();
  choices[2] = 1;
  doc.isDirty = true;
  await expect(add()).rejects.toThrow("Save jetanvil.yaml");
  doc.isDirty = false;
  choices.push(0, 0, 1);
  host.read.mockResolvedValue(multi + "# changed\n");
  await expect(add()).rejects.toThrow("project changed");
  expect(host.apply).not.toHaveBeenCalled();
});

it("protects live edits that arrive during a save", async () => {
  const { doc, choices, add } = setup();
  choices[2] = 1;
  host.apply.mockResolvedValue(true);
  await expect(add()).rejects.toThrow("interrupted");
  expect(doc.save).not.toHaveBeenCalled();
});

it("keeps hidden local IDs across a temporary project declaration without marking a project app as local", async () => {
  const { store, project } = setup();
  const plain = parseProjectV2(yaml + "environment: dev\n");
  const old = webProject(file, plain, "dev", undefined, store);
  await saveLocal(store, old, { disabled: local, replay: { ...local, port: 5050 } });
  const current = webProject(file, project, "dev", undefined, store);
  expect(current.local).toEqual({});
  await saveLocal(store, current, { other: { ...local, port: 5052 } });
  expect(webProject(file, plain, "dev", undefined, store).local).toEqual({
    ...old.local,
    other: { ...local, port: 5052 },
  });
  await expect(saveLocal(store, old, {})).rejects.toThrow("project changed");
});
