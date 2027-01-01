/** File-system boundary shared by the desktop extension and the offline CLI. */
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LocalSettingsV1 } from "@jetanvil/contracts";
import {
  analyzeDependencies,
  parseProjectDocument,
  parseWorkspace,
  resolveWorkspace,
  selectWorkspaceProfile,
  type ProjectDocument,
} from "@jetanvil/core";
import { readManifest } from "./import.ts";

export const manifestDigest = (text: string) => createHash("sha256").update(text).digest("hex");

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
  const dependencies = analyzeDependencies(
    plan.members.map(({ project, environment }) => ({
      projectId: project.id!,
      environment: environment.name,
      settings: environment.settings,
    })),
  );
  return { config, plan, roots, dependencies, manifestDigests };
}
