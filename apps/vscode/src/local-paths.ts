import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { TextDocument } from "vscode";

// A save must invalidate the comparison in the same turn, before another Run
// can reuse it. A delete (or a new file) can leave only its parent on disk.
export function localPath(path: string): string {
  let candidate = path;
  while (true) {
    try {
      const real = realpathSync.native(candidate);
      return candidate === path ? real : join(real, relative(candidate, path));
    } catch (error) {
      const parent = dirname(candidate);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === candidate) return path;
      candidate = parent;
    }
  }
}

export const moved =
  "A local link changed. Copy unsaved edits elsewhere, close the affected tabs, then run Developer: Reload Window.";

export type Folders = ReadonlyMap<string, string>;

export function checkFolders(folders: Folders) {
  for (const [opened, root] of folders) if (localPath(opened) !== root) throw Error(moved);
}

/** Try the most specific approved member first, including members outside the workspace. */
export function visiblePaths(file: string, folders: Folders) {
  const paths = new Set<string>();
  for (const [opened, root] of [...folders].sort((a, b) => b[1].length - a[1].length)) {
    const part = relative(root, file);
    if (isAbsolute(part) || part === ".." || part.startsWith(".." + sep)) continue;
    const candidate = join(opened, part);
    if (localPath(candidate) === file) paths.add(candidate);
  }
  paths.add(file);
  return [...paths];
}

type Editor = Pick<TextDocument, "uri" | "isDirty">;

// Never scan every open directory on a stack trace: one unrelated tab may be
// on a disconnected mount. Use the opening path only to rule out clean tabs,
// never to approve a match or a write.
export const openedPaths = new WeakMap<Editor, string>();

export function matchingEditors<T extends Editor>(docs: readonly T[], file: string) {
  return docs.filter((doc) => {
    if (doc.uri.scheme !== "file") return false;
    const opened = openedPaths.get(doc);
    if (!doc.isDirty && opened && opened !== file) return false;
    return localPath(doc.uri.fsPath) === file;
  });
}

export function editorFor<T extends Editor>(docs: readonly T[], path: string) {
  const matches = matchingEditors(docs, localPath(path));
  const dirty = matches.filter((d) => d.isDirty);
  if (dirty.length > 1) throw duplicate(path);
  return dirty[0] ?? matches[0];
}

function duplicate(path: string) {
  return Error("Two editors have unsaved changes to " + basename(path) + ". Resolve both copies first.");
}

export function dirtyFiles(docs: readonly Editor[], paths: Iterable<string | undefined>) {
  const files = new Set<string>();
  for (const path of paths) if (path) files.add(localPath(path));
  return docs.some((d) => d.isDirty && d.uri.scheme === "file" && files.has(localPath(d.uri.fsPath)));
}

/** Inspect the entire batch before saving anything. Keep each original document and its destination. */
export function pendingSaves<T extends Editor>(
  docs: readonly T[],
  directory: string,
  workspaceFile?: string,
  opened: WeakMap<T, string> = openedPaths,
) {
  const root = localPath(directory);
  const manifest = workspaceFile && localPath(workspaceFile);
  const pending = new Map<string, T>();
  for (const doc of docs) {
    if (!doc.isDirty || doc.uri.scheme !== "file") continue;
    const file = localPath(doc.uri.fsPath);
    const before = opened.get(doc);
    if (before && before !== file && (before.startsWith(root + sep) || file.startsWith(root + sep)))
      throw Error(moved);
    if (!file.startsWith(root + sep) && file !== manifest) continue;
    if (pending.has(file)) throw duplicate(file);
    pending.set(file, doc);
  }
  return pending;
}
