/** File-system boundary shared by the desktop extension and the offline CLI. */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EnvironmentPatchV2, LocalSettingsV1 } from "@jetanvil/contracts";
import {
  analyzeDependencies,
  parseProjectDocument,
  parseWorkspace,
  pythonMode,
  resolveWorkspace,
  selectWorkspaceProfile,
  type ProjectDocument,
} from "@jetanvil/core";
import { projectInputs } from "./deployment.ts";
import { readManifest } from "./import.ts";
import { inspectRosWorkspace, pythonEntry } from "./ros.ts";

export const manifestDigest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Whether the project starts a Python node of ROS 2. Its sources are only read when its environment depends on it. */
export async function startsNode(root: string, settings: EnvironmentPatchV2) {
  const { runtime, build } = settings;
  if (pythonMode({ settings, node: true }) !== "ros2") return false;
  try {
    const sources = await projectInputs(root, settings);
    const workspace = await inspectRosWorkspace(root, sources, build?.source ?? "src");
    return await pythonEntry(root, sources, workspace, runtime?.entry);
  } catch {
    // The ROS 2 view of that project names the problem. Until then its environment stays closed.
    return false;
  }
}

type OpenOptions = {
  profile?: string;
  environments?: ReadonlyMap<string, string>;
  local?: LocalSettingsV1;
  confirmExternal?: (root: string, alias: string) => Promise<boolean>;
  // Preserve the spelling used by the editor without changing deployment identities.
  onRoot?: (opened: string, root: string) => void;
  readEditor?: (file: string) => string | undefined;
};

export async function inspectWorkspace(file: string, options: OpenOptions = {}) {
  const base = await realpath(dirname(file));
  options.onRoot?.(dirname(file), base);
  const config = parseWorkspace(options.readEditor?.(file) ?? (await readManifest(file)));
  const selected = selectWorkspaceProfile(config, options.profile);
  const local = options.local?.workspaces?.[config.workspace.id];
  const projects = new Map<string, ProjectDocument>();
  const roots = new Map<string, string>();
  const manifestDigests = new Map<string, string>();
  for (const alias of Object.keys(selected.members).sort()) {
    const member = config.projects[alias]!;
    const uri = local?.projects?.[member.projectId];
    if (uri && !uri.startsWith("file:///")) throw Error("Use a file URI on the workspace host for " + alias);
    if (!uri && !member.path) continue;
    const configured = uri ? fileURLToPath(uri) : resolve(base, member.path!);
    const root = await realpath(configured);
    const path = relative(base, root);
    if (
      (path === ".." || path.startsWith("../") || isAbsolute(path)) &&
      !(await options.confirmExternal?.(root, alias))
    )
      throw Error("External project directory needs explicit confirmation: " + alias + " (" + root + ")");
    // "../sibling" belongs to the real workspace's parent. Resolving it
    // lexically above an editor link could pick a completely different folder.
    const part = relative(base, configured);
    const outside = part === ".." || part.startsWith("../") || isAbsolute(part);
    options.onRoot?.(uri || outside ? configured : resolve(dirname(file), part), root);
    const yaml = join(root, "jetanvil.yaml");
    // A delayed watcher event must compare against the exact text we parsed,
    // including an unsaved editor revision. Never reopen a member to snapshot it.
    const text = options.readEditor?.(yaml) ?? (await readManifest(yaml));
    const document = parseProjectDocument(text);
    manifestDigests.set(yaml, manifestDigest(text));
    projects.set(alias, document);
    roots.set(alias, root);
  }
  const plan = resolveWorkspace(config, projects, {
    profile: options.profile,
    environments: options.environments,
    local: options.local,
  });
  const nodes = new Set<string>();
  for (const { alias, environment } of plan.members)
    if (await startsNode(roots.get(alias)!, environment.settings)) nodes.add(alias);
  const dependencies = analyzeDependencies(
    plan.members.map(({ alias, project, environment }) => ({
      projectId: project.id!,
      environment: environment.name,
      settings: environment.settings,
      node: nodes.has(alias),
    })),
  );
  return { config, plan, roots, nodes, dependencies, manifestDigests };
}
