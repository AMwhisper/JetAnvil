import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import { namesPython, programHead } from "@jetanvil/core";
import { readDocument, rosIgnoreMarkers, rosManifests, type DiscoveryIssue } from "./files.ts";
import { inspectMetadata } from "./metadata.ts";

export type RosWorkspace = {
  source: string;
  packages: {
    name: string;
    /** Package directory relative to the project root. */
    path: string;
    buildType: string;
    dependencies: string[];
    external: string[];
  }[];
};
type RosPackage = RosWorkspace["packages"][number];
type Evidence = Awaited<ReturnType<typeof inspectMetadata>>;

/** ros2 pkg create writes install_requires=["setuptools"] into every Python package. It builds the package and
 * says nothing about what the node needs. A version is the decision of a person. */
export const packageTemplate = (path: string, requirement: string, manifests: ReadonlySet<string>) =>
  basename(path) === "setup.py" &&
  /^\s*setuptools\s*$/i.test(requirement) &&
  manifests.has(posix.join(dirname(path), "package.xml"));

/** Whether runtime.entry starts a Python program, as far as the sources tell. setuptools writes the program of an
 * entry point, so there is no source with its name. Any package can also install a script as it is. */
export async function pythonEntry(
  root: string,
  sources: readonly { source: string }[],
  { packages }: RosWorkspace,
  entry = "",
) {
  const [name, program] = entry.split("/");
  const found = packages.find((item) => item.name === name);
  if (!found || !program) return false;
  const inside = found.path === "." ? "" : found.path + "/";
  for (const { source } of sources) {
    if (!source.startsWith(inside) || posix.basename(source) !== program) continue;
    const file = await open(join(root, source)).catch(() => undefined);
    if (!file) continue;
    try {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(programHead), 0, programHead, 0);
      const head = buffer.toString("latin1", 0, bytesRead);
      // The empty marker of the ament index has the name of the package, which is often that of its program.
      if (head.startsWith("#!")) return namesPython(head);
    } finally {
      await file.close();
    }
  }
  return found.buildType === "ament_python";
}

export class RosWorkspaceError extends Error {
  readonly issue: DiscoveryIssue;
  constructor(path: string, message: string) {
    super(path + " · " + message);
    this.issue = { path, message };
  }
}

function checkPath(path: string) {
  if (path === ".") return;
  if (
    typeof path !== "string" ||
    path.length > 1024 ||
    path.startsWith("~") ||
    /[:\\*?[\]{}\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(path) ||
    path.split("/").length > 64 ||
    path
      .split("/")
      .some((part) => !part || part.startsWith(".") || part.trim() !== part || Buffer.byteLength(part) > 255)
  )
    throw new RosWorkspaceError(".", "Use a safe project-relative ROS 2 source or package path.");
}

function checkSelection(source: string, paths: string[]) {
  checkPath(source);
  if (!paths.length)
    throw new RosWorkspaceError(
      source,
      "No selected ROS 2 package.xml files. Check build.source, file groups and ignore markers.",
    );
  if (paths.length > 512) throw new RosWorkspaceError(source, "Select at most 512 ROS 2 packages.");
  const folders = new Set<string>();
  for (const path of paths) {
    checkPath(path);
    const folder = dirname(path);
    if (folders.has(folder)) throw new RosWorkspaceError(path, "Duplicate ROS package manifest.");
    folders.add(folder);
  }
  for (const folder of folders) {
    let ancestor = folder;
    while (ancestor !== ".") {
      ancestor = dirname(ancestor);
      if (folders.has(ancestor))
        throw new RosWorkspaceError(
          folder,
          "Nested ROS packages are not supported. Select separate package directories.",
        );
    }
  }
}

function order(source: string, packages: Map<string, RosPackage>): RosPackage[] {
  const waiting = new Map<string, string[]>();
  const pending = new Map<string, number>();
  const ready: string[] = [];
  for (const { name, dependencies } of packages.values()) {
    if (!dependencies.length) ready.push(name);
    else pending.set(name, dependencies.length);
    for (const dependency of dependencies) {
      const consumers = waiting.get(dependency) ?? [];
      consumers.push(name);
      waiting.set(dependency, consumers);
    }
  }
  const result: RosPackage[] = [];
  while (ready.length) {
    // Break ties by package name, independent of file selection and XML declaration order.
    const name = ready.sort().shift()!;
    result.push(packages.get(name)!);
    for (const consumer of waiting.get(name) ?? []) {
      const count = pending.get(consumer)! - 1;
      if (count) pending.set(consumer, count);
      else {
        pending.delete(consumer);
        ready.push(consumer);
      }
    }
  }
  if (pending.size) {
    // Report an actual cycle, excluding unrelated packages waiting for it.
    const chain: string[] = [];
    let name = [...pending.keys()].sort()[0]!;
    while (!chain.includes(name)) {
      chain.push(name);
      name = packages.get(name)!.dependencies.find((dep) => pending.has(dep))!;
    }
    throw new RosWorkspaceError(
      source,
      "ROS dependency cycle: " + [...chain.slice(chain.indexOf(name)), name].join(" → "),
    );
  }
  return result;
}

/** Build the graph from a single, bounded metadata snapshot, without running a project tool. */
export function resolveRosWorkspace(source: string, paths: string[], evidence: Evidence): RosWorkspace {
  checkSelection(source, paths);
  const manifests = new Map(evidence.packages.map((pkg) => [pkg.path, pkg]));
  const packages = new Map<string, RosPackage>();
  const edges = new Map<string, Set<string>>();
  for (const path of paths) {
    const item = manifests.get(path);
    if (!item) throw new RosWorkspaceError(path, "Cannot safely parse this ROS 2 package.xml.");
    if (packages.has(item.name)) throw new RosWorkspaceError(path, "Duplicate ROS package " + item.name);
    packages.set(item.name, { ...item, path: dirname(path), dependencies: [], external: [] });
    edges.set(path, new Set());
  }
  const issue = evidence.rosIssues[0];
  if (issue) throw new RosWorkspaceError(issue.path, issue.message);
  for (const dep of evidence.dependencies) if (dep.kind === "ros2") edges.get(dep.source)?.add(dep.name);
  for (const [path, names] of edges) {
    const item = packages.get(manifests.get(path)!.name)!;
    for (const name of [...names].sort()) (packages.has(name) ? item.dependencies : item.external).push(name);
  }
  return { source, packages: order(source, packages) };
}

// File groups can select package.xml without selecting COLCON_IGNORE. Check marker
// presence on its ancestor chain, without reading markers or listing any directory.
async function hasMarker(directory: string) {
  if (!(await lstat(directory)).isDirectory()) throw Error("Expected a directory without links.");
  for (const name of rosIgnoreMarkers) {
    try {
      await lstat(join(directory, name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return false;
}

async function activeManifests(base: string, candidates: string[]) {
  const checked = new Map<string, boolean>();
  const active: string[] = [];
  candidate: for (const path of candidates) {
    checkPath(path);
    let directory = base;
    for (const part of path.split("/")) {
      if (!checked.has(directory)) {
        try {
          checked.set(directory, await hasMarker(directory));
        } catch {
          throw new RosWorkspaceError(path, "Expected readable ROS package directories without links.");
        }
      }
      if (checked.get(directory)) continue candidate;
      directory = join(directory, part);
    }
    active.push(path);
  }
  return active;
}

/** Read only the selected manifests. Never crawl a checkout or run colcon, setup.py or CMake. */
export async function inspectRosWorkspace(
  root: string,
  sources: readonly { source: string }[],
  source: string,
): Promise<RosWorkspace> {
  checkPath(source);
  const candidates = rosManifests(
    sources.map((file) => file.source),
    source,
  );
  const base = await realpath(root);
  if (base === "/" || base !== resolve(root))
    throw Error("Select a ROS project directory without symbolic links.");
  const paths = await activeManifests(base, candidates);
  checkSelection(source, paths);
  let remaining = 4 * 1024 * 1024;
  const documents: Record<string, string> = Object.create(null);
  for (const path of paths) {
    try {
      const text = await readDocument(base, path, Math.min(remaining, 256 * 1024));
      remaining -= Buffer.byteLength(text);
      documents[path] = text;
    } catch {
      throw new RosWorkspaceError(
        path,
        "Expected a regular UTF-8 package.xml without links (256 KiB per file, 4 MiB total).",
      );
    }
  }
  return resolveRosWorkspace(source, paths, await inspectMetadata(documents, []));
}
