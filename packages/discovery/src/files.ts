import { constants } from "node:fs";
import { open, readdir, lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, posix, relative } from "node:path";
import ignore from "ignore";
import type { FileSelection } from "@jetanvil/contracts";

export type DiscoveryIssue = { path: string; message: string };
export interface FilePreview {
  selected: { path: string; size: number; groups: string[] }[];
  excluded: { path: string; reason: string }[];
  issues: DiscoveryIssue[];
  totalBytes: number;
}

type Rules = { prefix: string; matcher: ignore.Ignore }[];
const generated = new Set([
  "build",
  "install",
  "log",
  "dist",
  "__pycache__",
  ".pytest_cache",
  "node_modules",
  ".venv",
  "venv",
  ".tox",
  ".mypy_cache",
  ".ruff_cache",
]);
const privatePath =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.azure|\.kube|\.docker|\.codex|\.vscode|\.idea|\.jetanvil|\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|dsa|ed25519|ecdsa)(?:\..*)?|credentials(?:\..*)?|secrets?(?:\..*)?|.*\.(?:key|pem|pfx|p12|kdbx))$/i;
const metadata =
  /^(?:.*\.py|package\.xml|pyproject\.toml|setup\.cfg|requirements[^/]*\.txt|CMakeLists\.txt|MANIFEST\.in)$/;
const portable = (path: string) =>
  path.length <= 1024 &&
  path.trim() === path &&
  !/[:\\\x00-\x1f\x7f]/.test(path) &&
  !path.split("/").some((s) => !s || s === ".." || s === ".");
const compare = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

export const rosIgnoreMarkers = ["COLCON_IGNORE", "AMENT_IGNORE", "CATKIN_IGNORE"];

/** Exclude generated subtrees and ignored packages before reading any selected XML. */
export function rosManifests(paths: readonly string[], source: string, skipped?: Set<string>) {
  const ignored = new Set(skipped);
  for (const path of paths) if (rosIgnoreMarkers.includes(basename(path))) ignored.add(dirname(path));
  return paths
    .filter((path) => {
      if (basename(path) !== "package.xml" || (source !== "." && !path.startsWith(source + "/")))
        return false;
      if (ignored.has(".")) return false;
      let prefix = "";
      for (const part of path.split("/").slice(0, -1)) {
        if (generated.has(part)) return false;
        prefix = prefix ? prefix + "/" + part : part;
        if (ignored.has(prefix)) return false;
      }
      return true;
    })
    .sort();
}

// Check the opened descriptor as well as the directory entry. Never parse an
// arbitrary file via a link, FIFO, glob expansion or project interpreter.
export async function readDocument(root: string, path: string, limit: number) {
  const file = await open(
    join(root, path),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY,
  );
  try {
    const info = await file.stat({ bigint: true });
    if (
      !info.isFile() ||
      (basename(path) === "package.xml" && info.nlink !== 1n) ||
      info.size > limit ||
      (await realpath("/proc/self/fd/" + file.fd)) !== join(root, path)
    )
      throw new Error("Unsupported file");
    const content = Buffer.alloc(Number(info.size) + 1);
    let read = 0;
    while (read < content.length) {
      const { bytesRead } = await file.read(content, read, content.length - read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== Number(info.size) || info.ctimeNs !== (await file.stat({ bigint: true })).ctimeNs)
      throw new Error("File changed");
    return new TextDecoder("utf8", { fatal: true }).decode(content.subarray(0, read));
  } finally {
    await file.close();
  }
}

function ignored(path: string, rules: Rules) {
  for (const { prefix, matcher } of rules) {
    const result = matcher.test(path.slice(prefix.length));
    if (result.ignored || result.unignored) return result.ignored;
  }
  return false;
}

export async function previewFiles(root: string, files: FileSelection = {}): Promise<FilePreview> {
  return (await scan(root, files, false)).files;
}

export async function scan(input: string, options: FileSelection, inspect: boolean) {
  const root = await realpath(input);
  if (!basename(root)) throw new Error("Select a project folder.");
  const files: FilePreview = { selected: [], excluded: [], issues: [], totalBytes: 0 };
  const documents = new Map<string, string>();
  const groups = Object.entries(options.groups ?? { source: { include: ["**/*"] } }).sort();
  const patterns = [
    ...(options.exclude ?? []),
    ...groups.flatMap(([, g]) => [...g.include, ...(g.exclude ?? [])]),
  ];
  if (patterns.length > 256 || patterns.some((p) => !portable(p) || /[{}()]/.test(p) || p.length > 256))
    throw new Error(
      "Use at most 256 relative glob patterns up to 256 characters, without braces or parentheses.",
    );
  const matched = new Set<string>();
  const matches = (path: string, list: string[] = []) =>
    list.some((pattern) => posix.matchesGlob(path, pattern));
  let visited = 0,
    remaining = 4 * 1024 * 1024;
  const targets = new Map<string, number>();
  const ignoredRos = new Set<string>();
  const links: { path: string; target: string }[] = [];
  const exclude = (path: string, reason: string) => {
    files.excluded.push({ path, reason });
  };
  function select(path: string, size: number) {
    const chosen: string[] = [];
    if (!matches(path, options.exclude)) {
      for (const [key, group] of groups) {
        if (matches(path, group.include) && !matches(path, group.exclude)) {
          chosen.push(key);
          matched.add(key);
        }
      }
    }
    if (!chosen.length) return exclude(path, "Not selected");
    files.selected.push({ path, size, groups: chosen });
    files.totalBytes += size;
    targets.set(path, size);
  }
  async function walk(prefix: string, rules: Rules, depth: number, blocked?: string) {
    if (depth > 40) throw new Error("Project nesting exceeds 40 levels.");
    const directory = posix.resolve(root, prefix);
    if ((await realpath(directory)) !== directory) throw new Error("Directory changed during discovery.");
    const entries = await readdir(directory, { withFileTypes: true });
    visited += entries.length;
    if (visited > 50000) throw new Error("Project exceeds the 50,000 entry scan limit.");
    if (prefix && !blocked && entries.some((e) => e.name === "jetanvil.yaml" || e.name === ".git"))
      return exclude(prefix, "Nested project");
    if (inspect && !blocked && entries.some((e) => rosIgnoreMarkers.includes(e.name)))
      ignoredRos.add(prefix.slice(0, -1) || ".");
    const ignoreFile = entries.find((e) => e.name === ".gitignore");
    if (ignoreFile && !blocked && options.useGitIgnore !== false) {
      if (!ignoreFile.isFile()) throw new Error("Expected a regular .gitignore file.");
      const text = await readDocument(root, prefix + ".gitignore", 65536);
      rules = [{ prefix, matcher: ignore({ ignorecase: false }).add(text) }, ...rules];
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const { name } = entry;
      const path = prefix + name;
      if (!portable(path) || privatePath.test(name)) {
        exclude(path, "Protected");
        continue;
      }
      if (entry.isDirectory()) {
        if (["node_modules", "venv", ".venv", ".tox"].includes(name)) {
          exclude(path, "Generated");
          continue;
        }
        const reason =
          blocked ??
          (generated.has(name) ? "Generated" : ignored(path + "/", rules) ? "Git ignore" : undefined);
        await walk(path + "/", rules, depth + 1, reason);
        continue;
      }
      if (blocked) {
        exclude(path, blocked);
        continue;
      }
      if (/\.(?:log|py[co])$/i.test(name)) {
        exclude(path, "Generated");
        continue;
      }
      if (
        /^jetanvil(?:\.workspace)?\.(?:yaml|lock)$/.test(name) ||
        name === "jetanvil.lock.writing" ||
        name === ".gitignore"
      ) {
        exclude(path, "Metadata");
        continue;
      }
      if (ignored(path, rules)) {
        exclude(path, "Git ignore");
        continue;
      }
      if (entry.isSymbolicLink() && options.followSymlinks) {
        const resolved = await realpath(join(root, path)).catch(() => undefined);
        if (resolved) {
          links.push({ path, target: relative(root, resolved) });
          continue;
        }
      }
      if (!entry.isFile()) {
        exclude(path, entry.isSymbolicLink() ? "Symbolic link" : "Special file");
        continue;
      }
      const info = await lstat(join(root, path));
      if (!info.isFile()) throw new Error("Project changed during discovery.");
      select(path, info.size);
    }
  }
  await walk("", [], 0);
  for (const { path, target } of links) {
    const size = targets.get(target);
    if (size === undefined) exclude(path, "Unsafe or excluded symbolic link target");
    else select(path, size);
  }
  for (const [key, group] of groups) {
    if (group.required && !matched.has(key))
      files.issues.push({ path: "files.groups." + key, message: "Required group is empty." });
  }
  files.selected.sort(compare);
  files.excluded.sort(compare);
  // Read only after selection. A marker can prune a whole ROS subtree even when
  // it sorts after another file, and an ignored package must not consume the budget.
  const manifests = inspect
    ? rosManifests(
        files.selected.map((file) => file.path),
        ".",
        ignoredRos,
      )
    : [];
  if (inspect) {
    const selected = new Set(manifests);
    for (const { path } of files.selected) {
      const name = basename(path);
      if (!metadata.test(name) || (name === "package.xml" && !selected.has(path))) continue;
      try {
        const text = await readDocument(root, path, Math.min(remaining, 256 * 1024));
        remaining -= Buffer.byteLength(text);
        documents.set(path, text);
      } catch {
        files.issues.push({ path, message: "Cannot inspect this source within UTF-8 and size limits." });
      }
    }
  }
  return { files, documents, manifests, name: basename(root) };
}
