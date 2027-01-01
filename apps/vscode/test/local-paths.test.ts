import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Uri } from "vscode";
import { DebugProtocol } from "../src/debug-protocol.ts";
import {
  checkFolders,
  dirtyFiles,
  editorFor,
  localPath,
  moved,
  pendingSaves,
  visiblePaths,
} from "../src/local-paths.ts";

const doc = (fsPath: string, isDirty = true, scheme = "file") => ({
  uri: { fsPath, scheme } as Uri,
  isDirty,
});

let base: string, root: string, link: string, entry: string, real: string;
beforeEach(() => {
  base = localPath(mkdtempSync(join(tmpdir(), "ja links ")));
  root = join(base, "member");
  mkdirSync(root);
  link = join(base, "workspace", "first");
  mkdirSync(join(base, "actual"));
  symlinkSync("actual", join(base, "workspace"));
  symlinkSync("../member", link);
  entry = join(link, "main.py");
  real = join(root, "main.py");
  writeFileSync(real, "pass");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("keeps the member spelling across two links even after a deletion", () => {
  const folders = new Map([
    [base, base],
    [link, root],
  ]);
  expect(visiblePaths(real, folders)).toEqual([entry, real]);
  unlinkSync(real);
  expect(localPath(entry)).toBe(real);
  expect(localPath(join(link, "old", "file"))).toBe(join(root, "old", "file"));
  expect(visiblePaths(root + "-other/main.py", new Map([[link, root]]))).toEqual([root + "-other/main.py"]);
});

it("uses the dirty buffer, checks locks and manifests, and excludes other members and virtual documents", () => {
  const dirty = doc(entry);
  const docs = [doc(real, false), dirty, doc(root + "-other/main.py"), doc(entry, true, "git")];
  expect(editorFor(docs, real)).toBe(dirty);
  expect([...pendingSaves(docs, root)]).toEqual([[real, dirty]]);
  const ws = doc(join(base, "workspace/jetanvil.workspace.yaml"));
  expect(pendingSaves([ws], root, join(base, "actual/jetanvil.workspace.yaml")).size).toBe(1);
  for (const name of ["jetanvil.yaml", "jetanvil.lock"]) {
    expect(dirtyFiles([doc(join(link, name))], [join(root, name)])).toBe(true);
    expect(dirtyFiles([doc(join(root, name))], [join(link, name)])).toBe(true);
  }
});

it("refuses a conflicting batch and a retargeted member before any save", () => {
  const alias = join(base, "other.py");
  symlinkSync(real, alias);
  const dirty = doc(alias);
  const docs = [doc(join(link, "first.py")), doc(entry), dirty];
  expect(() => pendingSaves(docs, root)).toThrow("Two editors");
  expect(() => editorFor(docs, real)).toThrow("Two editors");
  const opened = new WeakMap([[dirty, real]]);
  unlinkSync(alias);
  symlinkSync(join(base, "other"), alias);
  expect(() => pendingSaves([dirty], root, undefined, opened)).toThrow(moved);
  unlinkSync(link);
  symlinkSync(base, link);
  const folders = new Map([[link, root]]);
  expect(() => checkFolders(folders)).toThrow(moved);
  expect(visiblePaths(real, folders)).toEqual([real]);
});

it.each(["debugpy", "lldb"] as const)("maps only selected %s files through the editor link", (adapter) => {
  const send = vi.fn(),
    emit = vi.fn();
  const protocol = new DebugProtocol(
    { root: "/remote", adapter, python: "/usr/bin/python3" },
    { type: adapter === "debugpy" ? "python" : "binary", entry: "app", args: [], env: {} },
    {
      root,
      compiledSourceRoot: "/build",
      files: [{ path: "app", source: "main.py" }],
      editorPath: (file) => visiblePaths(file, new Map([[link, root]]))[0]!,
    },
    send,
    emit,
  );
  const request = (seq: number, command: string, path?: string) =>
    protocol.request({ seq, type: "request", command, arguments: path ? { source: { path } } : {} });
  request(1, "initialize");
  request(2, "launch");
  request(3, "setBreakpoints", entry);
  const remote = adapter === "debugpy" ? "/remote/app" : "/build/main.py";
  expect(send.mock.calls[2]![0].arguments.source.path).toBe(remote);
  request(4, "setBreakpoints", join(link, "other.py"));
  expect(send).toHaveBeenCalledTimes(3);
  const stackFrames = [{ source: { path: remote } }, { source: { path: entry } }];
  protocol.receive({ type: "response", command: "stackTrace", body: { stackFrames } });
  expect(emit.mock.lastCall![0].body.stackFrames).toEqual([{ source: { path: entry } }, { source: {} }]);
  // A selected file must not become an unrelated editor target during a stop.
  unlinkSync(real);
  writeFileSync(join(base, "outside"), "pass");
  symlinkSync(join(base, "outside"), real);
  protocol.receive({
    type: "event",
    event: "breakpoint",
    body: { breakpoint: { source: { path: remote } } },
  });
  expect(emit.mock.lastCall![0].body.breakpoint.source).toEqual({});
});
