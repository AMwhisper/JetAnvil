import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "vscode";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2, parseWorkspace } from "@jetanvil/core";
import { ImportWizard } from "../src/foundation.ts";

const host = vi.hoisted(() => ({
  choose: vi.fn(),
  confirm: vi.fn(),
  present: vi.fn(),
  log: { appendLine: vi.fn(), show: vi.fn() },
  trusted: true,
  content: (uri: unknown): string | undefined => undefined,
  file: (fsPath: string) => ({ scheme: "file", fsPath }),
}));
vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 1 },
  Uri: {
    file: host.file,
    from: ({ path }: { path: string }) => ({ toString: () => path }),
  },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    registerTextDocumentContentProvider: (
      _: string,
      provider: { provideTextDocumentContent: typeof host.content },
    ) => {
      host.content = provider.provideTextDocumentContent;
    },
    onDidCloseTextDocument: () => {},
    openTextDocument: (uri: unknown) => host.content(uri),
  },
  window: {
    showOpenDialog: host.choose,
    showInformationMessage: host.confirm,
    showTextDocument: host.present,
    withProgress: (_: unknown, action: () => unknown) => action(),
  },
}));

let wizard: ImportWizard;
let root: string;
beforeEach(async () => {
  vi.resetAllMocks();
  host.trusted = true;
  root = await mkdtemp(join(tmpdir(), "jetanvil-import-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  wizard = new ImportWizard({ subscriptions: [] } as unknown as ExtensionContext, host.log);
});

it("creates exactly the reviewed projects and workspace, separating analysis output from YAML", async () => {
  const dirs = [join(root, "alpha"), join(root, "beta")];
  for (const dir of dirs) await mkdir(dir);
  host.choose.mockResolvedValueOnce(dirs.map(host.file)).mockResolvedValueOnce([host.file(root)]);
  host.confirm.mockResolvedValue("Create File");
  const workspace = join(root, "jetanvil.workspace.yaml");
  expect(await wizard.run()).toEqual({ workspace });
  const files = [...dirs.map((dir) => join(dir, "jetanvil.yaml")), workspace];
  const contents = await Promise.all(files.map((path) => readFile(path, "utf8")));
  expect(contents).toEqual(host.present.mock.calls.map(([yaml]) => yaml));
  expect(host.log.appendLine).toHaveBeenCalledTimes(2);
  expect(contents[0]).not.toContain("dependency observations");
  const document = parseWorkspace(contents[2]!);
  expect(document.projects.alpha?.projectId).toBe(parseProjectV2(contents[0]!).id);
  expect(document.projects.beta?.projectId).toBe(parseProjectV2(contents[1]!).id);
  host.choose.mockResolvedValueOnce([host.file(dirs[0]!)]);
  await wizard.run();
  expect(host.confirm).toHaveBeenCalledTimes(3);
});

it("leaves the original v1 file untouched and only opens the upgrade preview", async () => {
  const path = join(root, "jetanvil.yaml");
  const original = await readFile(
    new URL("../../../examples/cuda-tool/jetanvil.yaml", import.meta.url),
    "utf8",
  );
  await writeFile(path, original);
  host.choose.mockResolvedValue([host.file(root)]);
  expect(await wizard.run()).toBeUndefined();
  expect(parseProjectV2(host.present.mock.calls[0]![0]).version).toBe(2);
  expect(host.confirm.mock.calls[0]).toHaveLength(1);
  expect(await readFile(path, "utf8")).toBe(original);
});

it("requires trust at both inspection and creation, and allows cancellation", async () => {
  host.trusted = false;
  await expect(wizard.run()).rejects.toThrow("Trust");
  expect(host.choose).not.toHaveBeenCalled();
  host.trusted = true;
  host.choose.mockResolvedValue([host.file(root)]);
  host.confirm.mockResolvedValueOnce("Cancel").mockImplementationOnce(() => {
    host.trusted = false;
    return "Create File";
  });
  expect(await wizard.run()).toBeUndefined();
  await expect(wizard.run()).rejects.toThrow("Trust");
  await expect(readFile(join(root, "jetanvil.yaml"))).rejects.toMatchObject({ code: "ENOENT" });
});
