import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as vscode from "vscode";
import { parseDocument } from "yaml";
import {
  isWebPath,
  parseProjectV2,
  webApps,
  type ProjectDocument,
  type ResolvedWebApp,
} from "@jetanvil/core";
import { detectWebApps, type WebAppSuggestion } from "@jetanvil/discovery";
import { readManifest } from "@jetanvil/discovery/import";

export type AppSpec = Pick<ResolvedWebApp, "name" | "port" | "path" | "protocol">;
export type WebProject = {
  file: string;
  project: ProjectDocument;
  env: string;
  scope: string;
  declared: ResolvedWebApp[];
  local: Record<string, AppSpec>;
};

const key = (scope: string) => "webApps.v1." + scope;
const changed = "The project changed. Refresh the project and try again.";

function readLocal(store: vscode.Memento, scope: string): Record<string, AppSpec> {
  const value = store.get<Record<string, AppSpec>>(key(scope));
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}

export function webProject(
  file: string,
  project: ProjectDocument,
  env: string,
  workspace: string | undefined,
  store: vscode.Memento,
): WebProject {
  const settings = project.environments.get(env)?.settings;
  if (project.version !== 2 || !project.id || !settings) throw Error("Select a Project v2 environment.");
  const scope = [workspace ?? "single", project.id, env].join("/");
  const local = readLocal(store, scope);
  for (const id of Object.keys(settings.web?.apps ?? {})) delete local[id];
  return { file, project, env, scope, declared: webApps(settings), local };
}

function declaredIds(target: WebProject) {
  // A disabled declaration still reserves its ID across inherited environments.
  return target.project.environments.get(target.env)!.settings.web?.apps ?? {};
}

export function entries(target: WebProject): ResolvedWebApp[] {
  const result = [...target.declared];
  const ids = declaredIds(target);
  const ports = new Set(result.map((app) => app.port));
  for (const [id, spec] of Object.entries(target.local)) {
    if (Object.hasOwn(ids, id) || !spec || typeof spec !== "object" || ports.has(spec.port)) continue;
    // Stored data cannot opt in to forwarding, opening a browser, or extra routes.
    const { name, port, protocol, path } = spec;
    if (typeof name !== "string" || !isWebPath(path) || !["http", "https"].includes(protocol)) continue;
    try {
      const [app] = webApps({ web: { apps: { [id]: { name, port, protocol, path } } } });
      if (app) {
        result.push(app);
        ports.add(port);
      }
    } catch {
      // One invalid saved entry should not hide the project's valid applications.
    }
  }
  return result;
}

export async function saveLocal(store: vscode.Memento, target: WebProject, local: Record<string, AppSpec>) {
  const previous = readLocal(store, target.scope);
  const next = { ...local };
  // Keep hidden settings if YAML now declares the same application ID.
  for (const id of Object.keys(declaredIds(target))) {
    if (Object.hasOwn(local, id)) throw Error(changed);
    if (Object.hasOwn(previous, id)) next[id] = previous[id]!;
    delete previous[id];
  }
  if (!isDeepStrictEqual(target.local, previous)) throw Error(changed);
  await store.update(key(target.scope), Object.keys(next).length ? next : undefined);
  target.local = { ...local };
}

async function saveToProject(target: WebProject, id: string, spec: AppSpec, current: () => boolean) {
  const uri = vscode.Uri.file(target.file);
  const doc = await vscode.workspace.openTextDocument(uri);
  const original = await readManifest(target.file);
  if (!current() || !vscode.workspace.isTrusted) return;
  if (doc.isDirty) throw Error("Save jetanvil.yaml before adding a web application.");
  const project = parseProjectV2(original);
  if (original !== doc.getText() || !isDeepStrictEqual(project.source, target.project.source))
    throw Error(changed);
  const yaml = parseDocument(original, { version: "1.2", schema: "core", resolveKnownTags: false });
  const prefix = "environments" in project.source ? ["environments", target.env] : [];
  yaml.setIn([...prefix, "web", "apps", id], spec);
  // Validate every inheriting environment before editing a single byte.
  const updated = yaml.toString({ lineWidth: 0 });
  parseProjectV2(updated);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(original.length)), updated);
  if (!(await vscode.workspace.applyEdit(edit)) || doc.getText().replaceAll("\r\n", "\n") !== updated)
    throw Error("The edit was interrupted. Review jetanvil.yaml before saving.");
  if (!(await doc.save())) throw Error("Could not save jetanvil.yaml. Review the editor for changes.");
}

export async function addWebApp(target: WebProject, store: vscode.Memento, current: () => boolean) {
  const local = target.local;
  const active = () => vscode.workspace.isTrusted && current() && target.local === local;
  if (!active()) return;
  const { settings } = target.project.environments.get(target.env)!;
  const ports = new Set(entries(target).map((app) => app.port));
  const title = "JetAnvil · Add Web Application · " + target.project.name + " · " + target.env;
  let hints: WebAppSuggestion[] = [];
  try {
    hints = await detectWebApps(dirname(target.file), settings.files);
  } catch {
    // Static discovery is optional. Manual entry works even with missing sources.
  }
  if (!active()) return;
  const picked = await vscode.window.showQuickPick(
    [
      { label: "Enter manually…", hint: undefined },
      ...hints
        .filter((hint) => !ports.has(hint.port))
        .map((hint) => ({
          label: hint.name + " · " + hint.port,
          description: hint.source + ":" + hint.line,
          hint,
        })),
    ],
    { title, placeHolder: "Review a source suggestion or enter a device port" },
  );
  if (!picked || !active()) return;
  const input = async (prompt: string, value: string, validateInput: (s: string) => string | undefined) => {
    const typed = await vscode.window.showInputBox({ title, prompt, value, validateInput });
    if (!active() || typed === undefined) return;
    const error = validateInput(typed);
    if (error) throw Error(error);
    return typed;
  };
  const portText = await input("Device port", String(picked.hint?.port ?? ""), (text) => {
    if (!/^[1-9][0-9]{0,4}$/.test(text) || Number(text) > 65535) return "Enter a port from 1 to 65535.";
    if (ports.has(Number(text)))
      return "This port is already declared. Add a route to the existing application.";
  });
  if (!portText) return;
  const id = await input("Application ID", "web-" + portText, (text) => {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(text) || ["constructor", "prototype"].includes(text))
      return "Use a lowercase letter followed by letters, digits, underscores or hyphens. Maximum 64 characters.";
    if (Object.hasOwn(declaredIds(target), text) || Object.hasOwn(target.local, text))
      return "This application ID is already in use.";
  });
  if (!id) return;
  const name = await input("Display name", picked.hint?.name ?? id, (text) =>
    !text.trim() || text.length > 1024 || /[\x00-\x1f\x7f]/.test(text) ? "Enter a display name." : undefined,
  );
  if (!name) return;
  const protocol = await vscode.window.showQuickPick(["http", "https"] as const, {
    title,
    placeHolder: "Protocol",
  });
  if ((protocol !== "http" && protocol !== "https") || !active()) return;
  const path = await input("Entry path", picked.hint?.path ?? "/", (text) =>
    isWebPath(text) ? undefined : "Use a path such as / or /dashboard, without a host, query or fragment.",
  );
  if (!path) return;
  const spec: AppSpec = { name: name.trim(), port: Number(portText), protocol, path };
  webApps({ web: { apps: { [id]: spec } } });
  const action = await vscode.window.showQuickPick(
    [
      { label: "Save Locally", description: "Only this workspace and environment", local: true },
      { label: "Save to Project", description: "Update and save " + target.file, local: false },
    ],
    { title, placeHolder: id + " · " + protocol + "://127.0.0.1:" + portText + path },
  );
  if (!active() || !action) return;
  if (action.local) await saveLocal(store, target, { ...target.local, [id]: spec });
  else await saveToProject(target, id, spec, active);
}
