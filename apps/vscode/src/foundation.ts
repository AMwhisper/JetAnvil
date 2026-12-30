import * as vscode from "vscode";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  analyzeDependencies,
  checkLock,
  isolationPlan,
  parseLocalSettings,
  parseLock,
  type ProjectDocument,
} from "@jetanvil/core";
import { previewFiles } from "@jetanvil/discovery";
import {
  createConfiguration,
  draftWorkspace,
  inspectFolder,
  readManifest,
  type FolderPreview,
} from "@jetanvil/discovery/import";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { dependencyViews } from "./environments.ts";
import type { FoundationView } from "./protocol.ts";

const { window, workspace, Uri } = vscode;
const manifest = "jetanvil.workspace.yaml";
const trusted = () => {
  if (!workspace.isTrusted)
    throw Error("Trust this workspace before inspecting folders or creating configurations.");
};
const filePath = (uri: vscode.Uri) => {
  if (uri.scheme !== "file") throw Error("Choose a folder on the local or Remote SSH extension host.");
  return uri.fsPath;
};
const openText = (path: string) =>
  workspace.textDocuments.find((d) => d.uri.scheme === "file" && d.uri.fsPath === path)?.getText();

export type Selection = {
  path: string;
  profile?: string;
  alias?: string;
  environments?: ReadonlyMap<string, string>;
};

export async function findWorkspace() {
  const roots = (workspace.workspaceFolders ?? []).map((f) => f.uri);
  if (workspace.workspaceFile?.scheme === "file")
    roots.push(Uri.file(dirname(workspace.workspaceFile.fsPath)));
  for (const root of roots) {
    if (root.scheme !== "file") continue;
    const uri = Uri.joinPath(root, manifest);
    if (
      await workspace.fs.stat(uri).then(
        (s) => s.type === vscode.FileType.File,
        () => false,
      )
    )
      return uri;
  }
}

export async function pickWorkspace() {
  trusted();
  const [file] =
    (await window.showOpenDialog({
      canSelectMany: false,
      title: "Open JetAnvil Workspace",
      filters: { Workspace: ["yaml"] },
    })) ?? [];
  if (!file) return;
  if (basename(filePath(file)) !== manifest) throw Error("Choose " + manifest);
  return filePath(file);
}

export type Catalog = Awaited<ReturnType<typeof inspectWorkspace>>;
export async function loadCatalog(selection: Selection, approved: Set<string>, savedOnly = false) {
  trusted();
  const localText = await readManifest(join(homedir(), ".jetanvil", "settings.json")).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const catalog = await inspectWorkspace(selection.path, {
    profile: selection.profile,
    environments: selection.environments,
    readEditor: savedOnly ? undefined : openText,
    local: localText ? parseLocalSettings(localText) : undefined,
    confirmExternal: async (root, alias) => {
      if (
        approved.has(root) ||
        workspace.workspaceFolders?.some((f) => f.uri.scheme === "file" && f.uri.fsPath === root)
      )
        return true;
      const allow = await window.showWarningMessage(
        "Read external project " + alias + "?",
        { modal: true, detail: root },
        "Allow for Session",
      );
      if (!allow) return false;
      approved.add(root);
      return true;
    },
  });
  if (!catalog.plan.members.length)
    throw Error(catalog.plan.issues.map((x) => x.message).join("\n") || "No active members");
  return catalog;
}

export async function foundationView(
  file: vscode.Uri,
  project: ProjectDocument,
  name: string,
  catalog?: Catalog,
): Promise<FoundationView> {
  const { source } = project;
  if (source.version !== 2) throw Error("Expected a Project v2 document");
  const member = catalog?.plan.members.find((m) => m.project.id === project.id);
  if (catalog && !member) throw Error("The selected project no longer belongs to this workspace");
  if (member && member.environment.name !== name) throw Error("The workspace environment has changed");
  const entry = member?.environment ?? project.environments.get(name)!;
  const { settings } = entry;
  // Most projects never ask the Registry for capabilities. An incomplete target blocks nothing for them.
  const unplanned = entry.pending.includes("No registry capabilities");
  const pending = [
    ...entry.pending.filter(
      (reason) => !unplanned || !["No registry capabilities", "Target required"].includes(reason),
    ),
    ...(catalog?.plan.issues.map((issue) => issue.message) ?? []),
  ];
  const policy = isolationPlan(settings);
  const members = catalog?.plan.members ?? [];
  const profiles = Object.entries(catalog?.config.profiles ?? {});
  const bindings = new Map<string, Map<string, string[]>>();
  for (const [profile, config] of profiles) {
    for (const [alias, env] of Object.entries(config.members)) {
      const byEnvironment = bindings.get(alias) ?? new Map<string, string[]>();
      const names = byEnvironment.get(env) ?? [];
      names.push(profile);
      byEnvironment.set(env, names);
      bindings.set(alias, byEnvironment);
    }
  }
  const dependencies =
    catalog?.dependencies ??
    analyzeDependencies([{ projectId: source.project.id, environment: name, settings }]);
  const result: FoundationView = {
    projectId: source.project.id,
    workspace: catalog?.config.workspace.displayName ?? catalog?.config.workspace.name,
    profile: catalog?.plan.profile,
    profiles: profiles.map(([key]) => key),
    device: catalog?.plan.deviceId ?? catalog?.plan.device,
    alias: member?.alias,
    members: members.map((m) => ({
      alias: m.alias,
      name: m.project.name,
      projectId: m.project.id,
      environment: m.environment.name,
      environments: [...m.project.environments.keys()],
      profilesByEnvironment: profiles.length ? Object.fromEntries(bindings.get(m.alias) ?? []) : undefined,
    })),
    adapters: Object.keys(source.adapters ?? {}),
    bindings: catalog?.plan.bindings ?? [],
    pending,
    notes: unplanned
      ? ["No Registry capabilities declared. This project has no package plan to review."]
      : [],
    dependencies: dependencyViews(dependencies, project, catalog),
    isolation: [
      policy.strategy,
      ...(source.adapters?.python ? ["Python · " + policy.python] : []),
      ...(source.adapters?.ros2 ? ["ROS 2 · " + policy.ros2] : []),
      policy.allowSystemChanges ? "System changes require review" : "System changes disabled",
    ],
    lock: "Not checked",
  };
  if (!workspace.isTrusted || file.scheme !== "file") {
    pending.push("Open a trusted folder on the workspace host to inspect files.");
    return result;
  }
  const root = dirname(file.fsPath);
  const files = await previewFiles(root, settings.files);
  pending.push(...files.issues.map((issue) => issue.path + " · " + issue.message));
  result.files = {
    selected: files.selected.slice(0, 200),
    excluded: files.excluded.slice(0, 200),
    count: files.selected.length,
    excludedCount: files.excluded.length,
    totalBytes: files.totalBytes,
  };
  try {
    const lock = await readManifest(join(root, "jetanvil.lock"), 8 * 1024 * 1024);
    checkLock(parseLock(lock), project, name);
    result.lock = "Requirements match";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      result.lock = "Not created";
      if (settings.lock?.mode === "frozen") pending.push("Frozen mode requires a lock file.");
    } else {
      result.lock = "Needs review";
      pending.push(error instanceof Error ? error.message : "Cannot read lock file");
    }
  }
  return result;
}

/** Read-only editors allow review of all bytes before any filesystem write. */
export class ImportWizard {
  private readonly documents = new Map<string, string>();
  private serial = 0;
  constructor(
    context: vscode.ExtensionContext,
    private readonly output: Pick<vscode.OutputChannel, "appendLine" | "show">,
  ) {
    context.subscriptions.push(
      workspace.registerTextDocumentContentProvider("jetanvil-draft", {
        provideTextDocumentContent: (uri) => this.documents.get(uri.toString()),
      }),
      workspace.onDidCloseTextDocument((doc) => this.documents.delete(doc.uri.toString())),
    );
  }
  private async review(path: string, content: string, detail: string, create: boolean) {
    const uri = Uri.from({ scheme: "jetanvil-draft", path: "/" + ++this.serial + "/" + basename(path) });
    this.documents.set(uri.toString(), content);
    await window.showTextDocument(await workspace.openTextDocument(uri), { preview: false });
    if (!create) {
      void window.showInformationMessage("Upgrade preview only. The original v1 configuration is unchanged.");
      return false;
    }
    const choice = await window.showInformationMessage(
      detail + " · Create " + path + "?",
      "Create File",
      "Cancel",
    );
    if (choice !== "Create File") return false;
    trusted();
    await createConfiguration(path, content);
    return true;
  }
  async run() {
    trusted();
    const roots = workspace.workspaceFolders ?? [];
    const browse = { label: "Browse for project folders…", folder: undefined };
    const choices = roots.length
      ? await window.showQuickPick(
          [
            ...roots.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
            browse,
          ],
          {
            title: "JetAnvil · Import Existing Projects",
            canPickMany: true,
            placeHolder: "Select one or more project roots",
          },
        )
      : [browse];
    if (!choices?.length) return;
    const selected = choices.flatMap((choice) => (choice.folder ? [choice.folder.uri] : []));
    if (choices.includes(browse)) {
      const picked = await window.showOpenDialog({
        title: "Import Existing Projects",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: true,
      });
      if (!picked?.length) return;
      selected.push(...picked);
    }
    const projects: FolderPreview[] = [];
    for (const root of new Set(selected.map(filePath))) {
      trusted();
      const item = await window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Inspecting " + basename(root) },
        () => inspectFolder(root),
      );
      const { report, mode } = item;
      const summary = [
        report.name,
        report.adapters.join(" + "),
        report.files.selected.length + " files",
        report.dependencies.length + " dependency observations",
        report.issues.length + " warnings",
      ].join(" · ");
      const evidence = report.dependencies.map((d) =>
        [d.name, d.version, d.confidence, d.source + ":" + d.line].filter(Boolean).join(" · "),
      );
      const suggestions = (report.webApps ?? []).map(
        (a) =>
          a.name +
          " · Possible Web app on port " +
          a.port +
          " · " +
          a.source +
          ":" +
          a.line +
          " · Review with Add Web Application",
      );
      const notes = [
        summary,
        ...suggestions,
        ...report.issues.map((x) => x.path + " · " + x.message),
        ...evidence,
      ]
        .map((s) => s.replace(/[\r\n\x00-\x1f\x7f\u0085\u2028\u2029]/g, " "))
        .join("\n");
      // Keep observations out of the shared manifest. Only reviewed YAML is written.
      this.output.appendLine(notes);
      this.output.show(true);
      if (mode !== "existing" && !(await this.review(item.path, item.yaml, summary, mode === "create")))
        return;
      projects.push(item);
    }
    if (!projects.length) return;
    if (projects.length === 1) return { project: Uri.file(projects[0]!.path) };
    const [folder] =
      (await window.showOpenDialog({
        title: "Choose the workspace manifest folder",
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
      })) ?? [];
    if (!folder) return;
    const path = join(filePath(folder), manifest);
    const yaml = draftWorkspace(folder.fsPath, projects);
    if (await this.review(path, yaml, projects.length + " projects", true)) return { workspace: path };
  }
}
