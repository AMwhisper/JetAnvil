/** Local, opt-in import. Previewing never writes, executes or upgrades a repository. */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { stringify } from "yaml";
import { validateWorkspaceStructure, type WorkspaceV1 } from "@jetanvil/contracts";
import { parseWorkspace, parseProjectDocument, parseProjectV2, upgradeProjectV1 } from "@jetanvil/core";
import { discoverProject, draftProject } from "./index.ts";

/** Bound reads, reject device nodes, FIFOs and symlinked manifests, even on an otherwise trusted host. */
export async function readManifest(path: string, limit = 256 * 1024): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new Error("Expected a regular configuration file within the size limit");
    const contents = Buffer.alloc(info.size + 1);
    let read = 0;
    while (read < contents.byteLength) {
      const { bytesRead } = await file.read(contents, read, contents.byteLength - read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== info.size) throw new Error("Configuration changed during import");
    return new TextDecoder("utf-8", { fatal: true }).decode(contents.subarray(0, read));
  } finally {
    await file.close();
  }
}

export async function inspectFolder(folder: string) {
  const root = await realpath(folder);
  if (!(await stat(root)).isDirectory()) throw new Error("Choose a project folder");
  const path = join(root, "jetanvil.yaml");
  const original = await readManifest(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  const parsed = original === undefined ? undefined : parseProjectDocument(original);
  const report = await discoverProject(root);
  const mode = parsed?.version === 1 ? "upgrade" : parsed ? "existing" : "create";
  const id = randomUUID();
  const text = (value: object) => stringify(value, { aliasDuplicateObjects: false });
  const yaml =
    parsed?.version === 2
      ? original!
      : text(parsed?.source.version === 1 ? upgradeProjectV1(parsed.source, id) : draftProject(report, id));
  const project = parseProjectV2(yaml);
  /** The new configuration with the file that starts the project, which only the user can choose. */
  const startWith = (start: string) => text(draftProject(report, id, start));
  return { root, path, mode, yaml, project, report, startWith } as const;
}
export type FolderPreview = Awaited<ReturnType<typeof inspectFolder>>;

/** The user reviews the exact bytes before creation. A late competing write wins. */
export async function createConfiguration(path: string, text: string) {
  const name = basename(path);
  if (name === "jetanvil.yaml") parseProjectV2(text);
  else if (name === "jetanvil.workspace.yaml") {
    parseWorkspace(text);
  } else throw Error("Unknown configuration filename");
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(text);
  } finally {
    await file.close();
  }
}

export function draftWorkspace(folder: string, projects: readonly FolderPreview[]) {
  const ids = new Set<string>();
  const members = new Map<string, WorkspaceV1["projects"][string]>();
  for (const { root, project, mode } of projects) {
    if (mode === "upgrade")
      throw Error("Review and save the v1 upgrade separately before adding this member");
    if (!project.id || ids.has(project.id))
      throw Error("Each workspace member needs a distinct persistent UUID");
    ids.add(project.id);
    let key = project.name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .slice(0, 55);
    if (!/^[a-z]/.test(key) || ["constructor", "prototype"].includes(key)) key = "app-" + key;
    let alias = key;
    for (let i = 2; members.has(alias); i++) alias = key + "-" + i;
    members.set(alias, { projectId: project.id, path: relative(folder, root) || "." });
  }
  const value = {
    version: 1,
    workspace: { id: randomUUID(), name: basename(folder) || "workspace" },
    projects: Object.fromEntries(members),
  };
  const checked = validateWorkspaceStructure(value);
  if (!checked.ok) throw Error(checked.issues.map((v) => v.path + " " + v.message).join("\n"));
  return stringify(checked.value);
}
