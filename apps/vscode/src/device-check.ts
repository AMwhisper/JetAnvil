import { open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as vscode from "vscode";
import { editorFor, localPath } from "./local-paths.ts";
import type { EnvironmentPatchV2 } from "@jetanvil/contracts";
import { PyPI, type SSHConnection } from "@jetanvil/controller";
import { normalizeName, type ProjectDocument, type PythonIndex } from "@jetanvil/core";
import {
  findPythons,
  inventories,
  rosModules,
  type DesktopPython,
  type Inventory,
} from "@jetanvil/discovery/desktop";
import { checkFit, isRosModule, type Fit } from "@jetanvil/discovery/fit";
import { projectNeeds, type ProjectNeeds } from "@jetanvil/discovery/needs";
import { checkView, visualizationId, deviceChanges, listDraft, pythonDetail, sdkPage } from "./check-view.ts";
import { prepareEdit, type ProjectEdit } from "./project-edit.ts";
import type { CheckMessage, CheckState } from "./protocol.ts";

type Target = {
  /** Project and environment. */
  key: string;
  name: string;
  root: string;
  file: string;
  project: ProjectDocument;
  env: string;
  settings: EnvironmentPatchV2;
  /** The entry is a Python node of ROS 2, which also gets an environment unless the project closes it. */
  node?: true;
};
type Result = {
  connection?: WeakRef<Pick<SSHConnection, "inspectRuntime">>;
  fit: Fit;
  python?: DesktopPython;
  /** Entered addresses that are not in jetanvil.yaml yet. */
  pages: Record<string, string>;
  runs: number;
  stale?: boolean;
  created?: boolean;
};
type Draft =
  { kind: "list"; path: string; before?: string; text: string } | { kind: "project"; edit: ProjectEdit };

/** Kept for one project in this VS Code workspace. */
type Choices = {
  python?: string;
  dismissed: string[];
  /** Devices where nothing is open any more, or where the project was deployed before. */
  settled: string[];
};

const scheme = "jetanvil-check";
const rosGuide = "https://github.com/AMwhisper/JetAnvil/blob/main/docs/vscode/ros2.md";
const listFile = /^(?:requirements[^/]*\.txt|setup\.(?:py|cfg)|pyproject\.toml|CMakeLists\.txt|.+\.cmake)$/;
const { window, workspace } = vscode;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The adaptation check of the active project. It reads this computer, the device and PyPI, and it writes a
 * file of the project only after the user has seen the new content. */
export class DeviceCheck {
  private target?: Target;
  private readonly results = new Map<string, Result>();
  /** Whether a project has parts that can differ on another computer. */
  private readonly parts = new Map<string, boolean>();
  private readonly texts = new Map<string, string>();
  private draft?: Draft;
  private running = false;
  private error?: string;
  private shown = 0;
  private serial = 0;
  private index?: { source: PythonIndex; at: number };

  constructor(
    context: vscode.ExtensionContext,
    private readonly packages: () => PythonIndex = () => new PyPI(),
    private readonly storage: Pick<vscode.Memento, "get" | "update" | "keys"> = context.workspaceState,
    /** Where this computer keeps its Pythons and system packages. */
    private readonly places: { home?: string; system?: string } = {},
  ) {
    context.subscriptions.push(
      workspace.registerTextDocumentContentProvider(scheme, {
        provideTextDocumentContent: (uri) => this.texts.get(uri.path),
      }),
    );
  }

  configure(target?: Target) {
    if (target?.key !== this.target?.key || target?.root !== this.target?.root) {
      void this.discard();
      this.error = undefined;
    }
    this.target = target;
    this.finish();
  }

  sdkSite(host: string, id: string) {
    const result = this.results.get(this.id(host));
    if (!result || result.stale || this.running || this.draft || this.error) return;
    return result.fit.visualization?.sites?.find((site) => id === visualizationId(site));
  }

  private id(host: string) {
    return host + "\n" + this.target?.key;
  }
  private choices(key: string) {
    const value = this.storage.get<Partial<Choices>>("deviceCheck.v1:" + key);
    const list = (items: unknown): string[] => (Array.isArray(items) ? items : []);
    return { python: value?.python, dismissed: list(value?.dismissed), settled: list(value?.settled) };
  }
  private async choose(change: Partial<Choices>, key = this.target!.key) {
    await this.storage.update("deviceCheck.v1:" + key, { ...this.choices(key), ...change });
  }

  /** A page snapshot, including one from another SSH login, cannot authorize setup. */
  setupFit(host: string, client: SSHConnection) {
    const result = this.results.get(this.id(host));
    if (
      !result ||
      result.connection?.deref() !== client ||
      this.running ||
      this.error ||
      this.draft ||
      result.stale ||
      result.fit.conflict ||
      !this.target ||
      deviceChanges(result.fit, this.context(result, host, this.target)).length
    )
      return;
    return result.fit;
  }

  /** The result belongs to an earlier login on this device. */
  outdated(host: string, client: SSHConnection) {
    const result = this.results.get(this.id(host));
    return !!result && result.connection?.deref() !== client;
  }

  /** The user asked for the page. It returns to its next step even if it was open before. */
  show() {
    this.shown++;
  }
  /** For the page and the next step. "differs" tells whether the device has another processor than this computer. */
  state(host: string | undefined, differs: boolean): CheckState | undefined {
    const target = this.target;
    if (!target || !host) return;
    const result = this.results.get(this.id(host));
    return {
      ...(this.shown && { shown: this.shown }),
      ...(this.running && { running: true as const }),
      ...(this.error && { error: this.error }),
      ...(result?.stale && { stale: true as const }),
      ...(differs &&
        this.parts.get(target.key) &&
        !this.choices(target.key).settled.includes(host) && { suggested: true as const }),
      ...(result && { view: checkView(result.fit, this.context(result, host, target)) }),
    };
  }
  private context(result: Result, host: string, target: Target) {
    return {
      host,
      project: target.name,
      python: result.python?.label,
      settings: target.settings,
      dismissed: this.choices(target.key).dismissed,
      pages: result.pages,
      tried: result.runs > 1,
      draft: this.draft?.kind,
      created: result.created,
      home: homedir(),
    };
  }

  /** From now on the check stays out of the way on this device, until the list of packages changes. */
  settle(host: string) {
    if (!this.target) return;
    const { settled } = this.choices(this.target.key);
    if (!settled.includes(host)) void this.choose({ settled: [...settled, host].slice(-50) });
  }
  /** After an uninstall the project starts over on this device. */
  async forget(projectId: string, host: string) {
    for (const id of this.results.keys())
      if (id.startsWith(host + "\n" + projectId + "/")) this.results.delete(id);
    const keys = this.storage.keys().filter((key) => key.startsWith("deviceCheck.v1:" + projectId + "/"));
    for (const name of keys) {
      const key = name.slice("deviceCheck.v1:".length);
      const { settled, ...rest } = this.choices(key);
      if (settled.includes(host))
        await this.storage.update(name, { ...rest, settled: settled.filter((item) => item !== host) });
    }
  }
  /** A result without open items that jetanvil.yaml already contains */
  private finish() {
    const { target } = this;
    if (!target) return;
    for (const [id, result] of this.results) {
      const [host, key] = id.split("\n") as [string, string];
      if (key !== target.key || result.stale) continue;
      const view = checkView(result.fit, this.context(result, host, target));
      if (view.saved && view.items.every((item) => item.done)) this.settle(host);
    }
  }

  /** Look once whether the project has anything to compare. A plain script needs no check before it runs. */
  async prescan() {
    const { target } = this;
    if (!target || this.parts.has(target.key)) return;
    const [needs, ros] = await Promise.all([
      projectNeeds(target.root, target.settings.files, target.settings),
      rosModules(this.places),
    ]);
    const { native } = needs;
    this.parts.set(
      target.key,
      !!needs.list?.packages.length ||
        !!needs.visualization?.missing.length ||
        !!needs.visualization?.sites?.some(
          (s) => s.reviewSetup || (s.language === "python" && target.settings.deployment?.layout === "flat"),
        ) ||
        needs.imports.some((item) => !item.optional && !isRosModule(item.module, ros)) ||
        native.libraries.some((library) => library.required) ||
        native.binaries.some((file) => file.machine !== "arm64") ||
        native.instructions.length > 0,
    );
  }

  /** A saved dependency list makes the last result old. */
  touched(path: string) {
    const { target } = this;
    if (!target || !path.startsWith(target.root + "/")) return;
    // A plain script can start to use packages.
    if (!this.parts.get(target.key)) this.parts.delete(target.key);
    if (!listFile.test(basename(path)) && !path.includes("/jetanvil_viz/")) return;
    // Its parts stay known. Another look follows with the next connection or check.
    for (const [id, result] of this.results) if (id.endsWith("\n" + target.key)) result.stale = true;
    void this.choose({ settled: [] });
  }

  private python(needs: ProjectNeeds) {
    return !!needs.list || needs.imports.length > 0 || !!this.declared().length;
  }
  private declared() {
    return Object.values(this.target!.settings.dependencies ?? {})
      .flat()
      .filter((item) => item.kind === "python");
  }

  /** Which Python runs the project here. Null means to trust the list alone, undefined that the user left. */
  async choosePython(ask: boolean): Promise<DesktopPython | null | undefined> {
    const target = this.target!;
    const [needs, ros] = await Promise.all([
      projectNeeds(target.root, target.settings.files, target.settings),
      rosModules(this.places),
    ]);
    if (!this.python(needs)) return null;
    const known = this.choices(target.key).python;
    if (!ask && known !== undefined) {
      if (!known) return null;
      // The user can have chosen a folder that the search does not visit by itself.
      const places = { ...this.places, preferred: join(known, "bin/python") };
      const found = (await findPythons(target.root, places)).find((python) => python.id === known);
      if (found) return found;
    }
    const preferred = await preferredPython(target.root);
    const pythons = await findPythons(target.root, { ...this.places, preferred });
    const imports = needs.imports.filter((item) => !item.optional && !isRosModule(item.module, ros));
    const modules = [...new Set(imports.map((item) => item.module.split(".", 1)[0]!))];
    const names = [...(needs.list?.packages ?? []), ...this.declared()].map((item) =>
      normalizeName(item.name),
    );
    const list = needs.list?.files[0] ?? (names.length ? "jetanvil.yaml" : undefined);
    const rows = (await inventories(pythons, modules)).map((inventory, i) => ({
      python: pythons[i]!,
      ...pythonDetail(inventory, [...new Set(names)], modules, list && basename(list)),
    }));
    // Keep the order of the search among equals, it puts the environment of the project first.
    rows.sort((a, b) => a.missing - b.missing);
    type Item = vscode.QuickPickItem & { python?: DesktopPython | null; browse?: true };
    const kinds = { conda: "conda", venv: "venv", pyenv: "pyenv", system: "" };
    const items: Item[] = rows.map(({ python, missing, detail }) => ({
      label: `$(${missing ? "circle-outline" : "pass"}) ${python.label}`,
      description: [kinds[python.kind], "Python " + python.version].filter(Boolean).join(" · "),
      detail,
      python,
    }));
    items.push({
      label: "$(folder-opened) Browse…",
      detail: "Choose the Python of another environment",
      browse: true,
    });
    if (list)
      items.push({
        label: "$(list-tree) Use the List Only",
        detail: "Packages without a version then get the newest one",
        python: null,
      });
    const picked = await window.showQuickPick(items, {
      title: `Which Python runs ${target.name} on this computer?`,
      placeHolder: "JetAnvil only reads the names and versions of its packages",
      ignoreFocusOut: true,
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!picked) return;
    let { python } = picked;
    if (picked.browse) {
      const [file] =
        (await window.showOpenDialog({
          title: "Choose bin/python of an Environment",
          openLabel: "Use This Python",
        })) ?? [];
      if (!file) return;
      [python] = await findPythons(target.root, { ...this.places, preferred: file.fsPath });
      if (!python || !file.fsPath.startsWith(python.id + "/"))
        throw Error("This is not the Python of a virtual or conda environment.");
    }
    // The answer belongs to the project it was asked for, also when that one was read again meanwhile.
    await this.choose({ python: python?.id ?? "" }, target.key);
    return python ?? null;
  }

  async run(
    client: Pick<SSHConnection, "inspectRuntime">,
    host: string,
    python: DesktopPython | null,
    signal: AbortSignal,
    step: (text: string) => void,
  ) {
    const target = this.target!;
    const id = this.id(host);
    signal.throwIfAborted();
    this.error = undefined;
    this.running = true;
    await this.discard();
    // PyPI answers stay good for a while, so that a second look after a small change is immediate.
    if (!this.index || Date.now() - this.index.at > 10 * 60_000)
      this.index = { source: this.packages(), at: Date.now() };
    try {
      const pythons = python ? await findPythons(target.root, this.places) : [];
      const all = await inventories(pythons, []);
      const sdks = (target.settings.dependencies?.run ?? []).filter(
        (item) => item.kind === "sdk" && item.import,
      );
      const { dismissed } = this.choices(target.key);
      const work = checkFit({
        root: target.root,
        settings: target.settings,
        files: target.settings.files,
        python: python ?? undefined,
        others: pythons.map((item, i) => ({ python: item, inventory: all[i]! as Inventory })),
        index: this.index.source,
        inspect: (request) => client.inspectRuntime(request, signal),
        declared: this.declared(),
        shared: ["system-site", "system"].includes(target.settings.isolation?.python?.mode ?? ""),
        workspace: target.settings.build?.system === "colcon" || target.settings.runtime?.type === "ros2",
        ...(target.node &&
          !["isolated", "system"].includes(target.settings.isolation?.python?.mode ?? "") && { node: true }),
        manual: sdks.map((item) => ({ name: normalizeName(item.name), module: item.import! })),
        seen: this.results.get(id)?.fit.sdks ?? [],
        without: new Set(dismissed.flatMap((item) => (item.startsWith("package:") ? item.slice(8) : []))),
        step,
        ...(this.places.system !== undefined && { system: this.places.system }),
      });
      const canceled = new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
      const fit = await Promise.race([work, canceled]);
      if (this.target !== target) return;
      const old = this.results.get(id);
      this.results.set(id, {
        connection: new WeakRef(client),
        fit,
        ...(python && { python }),
        pages: old?.pages ?? {},
        runs: (old?.runs ?? 0) + 1,
        ...(old?.created && { created: true }),
      });
      this.parts.set(target.key, true);
      this.finish();
    } catch (error) {
      if (signal.aborted) throw error;
      this.error = message(error);
    } finally {
      this.running = false;
    }
  }

  private preview(name: string, text: string) {
    const uri = vscode.Uri.from({ scheme, path: "/" + ++this.serial + "/" + name });
    this.texts.set(uri.path, text);
    return uri;
  }
  /** Close the preview without writing anything. */
  async discard() {
    this.draft = undefined;
    const tabs = window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        ({ input }) =>
          (input instanceof vscode.TabInputText && input.uri.scheme === scheme) ||
          (input instanceof vscode.TabInputTextDiff && input.modified.scheme === scheme),
      );
    if (tabs.length) await window.tabGroups.close(tabs, true).then(undefined, () => {});
    this.texts.clear();
  }

  /** Returns true when the project has to be checked again. */
  async act(message: CheckMessage, host: string, current: () => boolean): Promise<boolean> {
    const again = await this.perform(message, host, current);
    if (!again) this.finish();
    return again;
  }
  private async perform(
    { action, item: id = "", index = 0 }: CheckMessage,
    host: string,
    current: () => boolean,
  ): Promise<boolean> {
    const { target } = this;
    const result = this.results.get(this.id(host));
    if (!target || !result) return false;
    const beside = { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: true };
    const { dismissed } = this.choices(target.key);
    const known = checkView(result.fit, this.context(result, host, target)).items.find(
      (item) => item.id === id,
    );
    const sdk = result.fit.sdks.find((item) => "sdk:" + item.name === id);
    switch (action) {
      case "leaveOut":
        if (!known || known.done) return false;
        await this.choose({ dismissed: [...new Set([...dismissed, id])].slice(-200) });
        return id.startsWith("package:");
      case "restore":
        if (!known?.done) return false;
        await this.choose({ dismissed: dismissed.filter((item) => item !== id) });
        return id.startsWith("package:");
      case "page": {
        const page = sdk && sdkPage(sdk.name, { settings: target.settings, pages: result.pages });
        if (page) await vscode.env.openExternal(vscode.Uri.parse(page, true));
        return false;
      }
      case "rosGuide":
        await vscode.env.openExternal(vscode.Uri.parse(rosGuide, true));
        return false;
      case "address": {
        if (!sdk) return false;
        const value = await window.showInputBox({
          title: `Where can ${sdk.name} be downloaded?`,
          prompt: "Saved with the project later, so that everyone finds the same page",
          placeHolder: "https://",
          value: sdkPage(sdk.name, { settings: target.settings, pages: result.pages }),
          ignoreFocusOut: true,
          validateInput: (text) =>
            /^https:\/\/[^\s"'<>\\]+$/.test(text.trim()) && text.length <= 1024
              ? undefined
              : "Enter an address that starts with https://",
        });
        if (value && current()) result.pages = { ...result.pages, [sdk.name]: value.trim() };
        return false;
      }
      case "open": {
        const at = /^(.+?):(\d+)$/.exec(known?.rows?.[index]?.at ?? "");
        const path = at?.[1] ?? known?.rows?.[index]?.name;
        if (!path || path.startsWith("/") || path.split("/").includes("..")) return false;
        const line = Math.max(0, Number(at?.[2] ?? 1) - 1);
        const selection = new vscode.Range(line, 0, line, 0);
        await window.showTextDocument(vscode.Uri.file(join(target.root, path)), {
          ...beside,
          preserveFocus: false,
          selection,
        });
        return false;
      }
      case "openList": {
        const file = result.fit.list?.[0];
        if (file)
          await window.showTextDocument(vscode.Uri.file(join(target.root, file)), {
            ...beside,
            preserveFocus: false,
          });
        return false;
      }
      case "list": {
        if (!result.fit.omitted.length) return false;
        await this.discard();
        const path =
          result.fit.list?.find((file) => basename(file) === "requirements.txt") ?? "requirements.txt";
        const file = join(target.root, path);
        const before = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        const text = listDraft(result.fit, result.python?.label, before);
        this.draft = { kind: "list", path: file, text, ...(before !== undefined && { before }) };
        const uri = this.preview(basename(file), text);
        if (before === undefined) await window.showTextDocument(uri, beside);
        else
          await vscode.commands.executeCommand(
            "vscode.diff",
            vscode.Uri.file(file),
            uri,
            path + " · Preview",
            beside,
          );
        return false;
      }
      case "saveList": {
        const { draft } = this;
        if (draft?.kind !== "list" || !current()) return false;
        await saveText(draft);
        this.parts.delete(target.key);
        result.created = true;
        await this.discard();
        return true;
      }
      case "project": {
        await this.discard();
        const context = this.context(result, host, target);
        const edit = await prepareEdit(target, deviceChanges(result.fit, context), {
          current,
          unsaved: "Save jetanvil.yaml first.",
        });
        if (!edit) return false;
        this.draft = { kind: "project", edit };
        const uri = this.preview("jetanvil.yaml", edit.updated);
        await vscode.commands.executeCommand(
          "vscode.diff",
          vscode.Uri.file(target.file),
          uri,
          "jetanvil.yaml · Preview",
          beside,
        );
        return false;
      }
      case "saveProject": {
        const { draft } = this;
        if (draft?.kind !== "project") return false;
        await draft.edit.save();
        await this.discard();
        return false;
      }
      case "discard":
        await this.discard();
        return false;
    }
    return false;
  }
}

/** Create the file, or replace it when nobody changed it during the preview. */
async function saveText({ path, before, text }: Extract<Draft, { kind: "list" }>) {
  if (before === undefined) {
    const file = await open(path, "wx", 0o644).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "EEXIST"
        ? Error(basename(path) + " exists now. Check again before saving.")
        : error;
    });
    await file.writeFile(text).finally(() => file.close());
    return;
  }
  const file = localPath(path);
  const doc =
    editorFor(workspace.textDocuments, file) ?? (await workspace.openTextDocument(vscode.Uri.file(path)));
  if (
    doc.isDirty ||
    doc.getText() !== before ||
    (await readFile(path, "utf8")) !== before ||
    localPath(doc.uri.fsPath) !== file
  )
    throw Error(basename(path) + " changed. Check again before saving.");
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)), text);
  if (!(await workspace.applyEdit(edit)) || !(await doc.save()))
    throw Error("Could not save " + basename(path) + ".");
}

/** The environment that the Python extension uses for this folder, if it runs. */
async function preferredPython(root: string) {
  type Environments = { getActiveEnvironmentPath?: (resource: vscode.Uri) => { path?: unknown } | undefined };
  const uri = vscode.Uri.file(root);
  const extension = vscode.extensions.getExtension<{ environments?: Environments }>("ms-python.python");
  const active = extension?.isActive
    ? extension.exports?.environments?.getActiveEnvironmentPath?.(uri)?.path
    : undefined;
  const setting = workspace.getConfiguration("python", uri).get<string>("defaultInterpreterPath");
  const path = typeof active === "string" ? active : setting;
  if (!path?.startsWith("/")) return;
  // Some environments are named by their folder.
  return /\/bin\/python[\d.]*$/.test(path) || !dirname(path) ? path : join(path, "bin/python");
}
