import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionContext } from "vscode";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2, parseWorkspace } from "@jetanvil/core";
import { ImportWizard } from "../src/foundation.ts";

const host = vi.hoisted(() => ({
  choose: vi.fn(),
  pick: vi.fn(),
  message: vi.fn(),
  warning: vi.fn(),
  present: vi.fn(),
  command: vi.fn(),
  close: vi.fn(),
  folders: undefined as undefined | { name: string; uri: { scheme: string; fsPath: string } }[],
  log: { appendLine: vi.fn(), show: vi.fn() },
  trusted: true,
  content: (uri: unknown): string | undefined => undefined,
  file: (fsPath: string) => ({ scheme: "file", fsPath }),
}));
vi.mock("vscode", () => ({
  ProgressLocation: { Notification: 1 },
  TabInputText: class {},
  commands: { executeCommand: host.command },
  Uri: {
    file: host.file,
    from: ({ path }: { path: string }) => ({ toString: () => path }),
  },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    get workspaceFolders() {
      return host.folders;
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
    showQuickPick: host.pick,
    showInformationMessage: host.message,
    showWarningMessage: host.warning,
    showTextDocument: host.present,
    tabGroups: { all: [], close: host.close },
    withProgress: (_: unknown, action: () => unknown) => action(),
  },
}));

type Row = { label: string; description?: string; detail?: string; picked?: boolean };
/** Answer each question by the start of its title. */
const answer = (answers: Record<string, string | (() => string)>) =>
  host.pick.mockImplementation(async (rows: Row[], { title }: { title: string }) => {
    const [, reply] = Object.entries(answers).find(([start]) => title.startsWith("JetAnvil · " + start))!;
    const label = typeof reply === "string" ? reply : reply();
    return rows.find((row) => row.label === label);
  });
const questions = () => host.pick.mock.calls.map(([, options]) => options.title.slice("JetAnvil · ".length));

let wizard: ImportWizard;
let root: string;
beforeEach(async () => {
  vi.resetAllMocks();
  host.close.mockResolvedValue(true);
  host.folders = undefined;
  host.trusted = true;
  root = await mkdtemp(join(tmpdir(), "jetanvil-import-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  wizard = new ImportWizard({ subscriptions: [] } as unknown as ExtensionContext, host.log);
});

it("creates exactly the reviewed projects and workspace, separating analysis output from YAML", async () => {
  const dirs = [join(root, "alpha"), join(root, "beta")];
  for (const dir of dirs) await mkdir(dir);
  host.choose.mockResolvedValueOnce(dirs.map(host.file)).mockResolvedValueOnce([host.file(root)]);
  answer({ Create: "Create File" });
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
  expect(questions()).toEqual([
    "Create jetanvil.yaml in alpha?",
    "Create jetanvil.yaml in beta?",
    "Create jetanvil.workspace.yaml in " + basename(root) + "?",
  ]);
  // Each question waits for its answer, and the file replaces its draft afterwards.
  expect(host.pick.mock.calls.every(([, options]) => options.ignoreFocusOut)).toBe(true);
  expect(host.command.mock.calls.map(([name, uri]) => [name, uri.fsPath])).toEqual(
    files.map((path) => ["vscode.open", path]),
  );
});

it("asks which file starts the project and writes it to the draft", async () => {
  const start = 'if __name__ == "__main__":\n    pass\n';
  await mkdir(join(root, "app"));
  await writeFile(join(root, "app/tool.py"), start);
  await writeFile(join(root, "app/main.py"), start);
  await writeFile(join(root, "app/library.py"), "import json\n");
  host.folders = [{ name: "robot", uri: host.file(root) }];
  let first: Row[] = [];
  host.pick.mockImplementation(async (rows: Row[], { title }: { title: string }) => {
    if (title.endsWith("Import Existing Projects")) return (first = rows).filter((row) => row.picked);
    if (title.includes("Which file starts")) {
      expect(rows.map((row) => row.label)).toEqual(["app/main.py", "app/tool.py", "Choose Later"]);
      return rows[0];
    }
    // Look at the findings, then answer the same question again.
    return rows[host.log.show.mock.calls.length ? 0 : 1];
  });
  expect(await wizard.run()).toEqual({ project: host.file(join(root, "jetanvil.yaml")) });
  // The only open folder is ticked. Enter alone imports it.
  expect(first.map((row) => [row.label, !!row.picked])).toEqual([
    ["robot", true],
    ["Browse for project folders…", false],
  ]);
  const project = parseProjectV2(await readFile(join(root, "jetanvil.yaml"), "utf8"));
  expect(project.environments.get("default")!.settings.runtime).toEqual({
    type: "python",
    entry: "app/main.py",
  });
  expect(host.log.show).toHaveBeenCalledOnce();
  expect(host.pick.mock.lastCall![0][0]).toMatchObject({
    description: join(root, "jetanvil.yaml"),
    detail: "python · 3 files · starts app/main.py",
  });
  expect(host.pick.mock.lastCall![0][1]).toEqual({
    label: "Show Findings",
    description: "0 dependency observations · 0 warnings",
  });
});

it("imports without a start file when the user wants to choose later, and stops when the user leaves", async () => {
  await writeFile(join(root, "main.py"), 'if "__main__" == __name__:\n    pass\n');
  host.choose.mockResolvedValue([host.file(root)]);
  answer({ "Which file starts": "", Create: "Create File" });
  expect(await wizard.run()).toBeUndefined();
  expect(host.present).not.toHaveBeenCalled();
  answer({ "Which file starts": "Choose Later", Create: "Create File" });
  await wizard.run();
  expect(await readFile(join(root, "jetanvil.yaml"), "utf8")).not.toContain("runtime:");
});

it("says so when no folder was ticked", async () => {
  host.folders = [
    { name: "one", uri: host.file(root) },
    { name: "two", uri: host.file(root) },
  ];
  host.pick.mockImplementation(async (rows: Row[]) => rows.filter((row) => row.picked));
  expect(await wizard.run()).toBeUndefined();
  expect(host.warning).toHaveBeenCalledWith("JetAnvil · No folder was ticked, so nothing was imported.");
  host.pick.mockResolvedValue(undefined);
  expect(await wizard.run()).toBeUndefined();
  expect(host.warning).toHaveBeenCalledOnce();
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
  expect(host.message.mock.calls[0]).toHaveLength(1);
  expect(host.pick).not.toHaveBeenCalled();
  expect(await readFile(path, "utf8")).toBe(original);
});

it("requires trust at both inspection and creation, and allows cancellation", async () => {
  host.trusted = false;
  await expect(wizard.run()).rejects.toThrow("Trust");
  expect(host.choose).not.toHaveBeenCalled();
  host.trusted = true;
  host.choose.mockResolvedValue([host.file(root)]);
  answer({ Create: "Cancel" });
  expect(await wizard.run()).toBeUndefined();
  answer({
    Create: () => {
      host.trusted = false;
      return "Create File";
    },
  });
  await expect(wizard.run()).rejects.toThrow("Trust");
  await expect(readFile(join(root, "jetanvil.yaml"))).rejects.toMatchObject({ code: "ENOENT" });
});
