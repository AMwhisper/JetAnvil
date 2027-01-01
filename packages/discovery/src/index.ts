import { basename, dirname, extname, join, posix } from "node:path";
import type {
  Adapters,
  Dependencies,
  InterfaceSpec,
  ModelResource,
  PackageRequirement,
  SingleProjectV2,
} from "@jetanvil/contracts";
import { inspectMetadata } from "./metadata.ts";
import { webSuggestions, type WebAppSuggestion } from "./web.ts";
import { scan, type FilePreview } from "./files.ts";
import { packageTemplate, resolveRosWorkspace, RosWorkspaceError, type RosWorkspace } from "./ros.ts";

export { previewFiles, type FilePreview, type DiscoveryIssue } from "./files.ts";
export { inspectRosWorkspace, pythonEntry, type RosWorkspace } from "./ros.ts";
export { detectWebApps, type WebAppSuggestion } from "./web.ts";

export interface DependencyEvidence extends PackageRequirement {
  source: string;
  line: number;
  phase: keyof Dependencies;
  confidence: "declared" | "detected" | "suggested" | "historical";
}

export interface DiscoveryReport {
  name: string;
  adapters: (keyof Adapters)[];
  packages: { name: string; path: string; buildType: string }[];
  rosWorkspace?: RosWorkspace;
  models: { path: string; format: NonNullable<ModelResource["format"]> }[];
  dependencies: DependencyEvidence[];
  webApps: WebAppSuggestion[];
  /** Python files that start a program, the most likely first. */
  entries: string[];
  interfaces: (InterfaceSpec & { role: "requires" | "provides"; source: string })[];
  issues: FilePreview["issues"];
  files: FilePreview;
}

const formats = new Map<string, NonNullable<ModelResource["format"]>>([
  [".pt", "pytorch"],
  [".pth", "pytorch"],
  [".onnx", "onnx"],
  [".engine", "tensorrt"],
  [".plan", "tensorrt"],
  [".gguf", "gguf"],
  [".tflite", "tflite"],
  [".safetensors", "safetensors"],
]);

/** Archives that can hold Python packages. */
export const archiveFile = /\.(?:zip|whl|egg|pyz)$/i;
const usualNames = ["main", "app", "start", "run", "launch", "server", "cli"];
/** Tests and examples can start too, but they are not the program. */
function startFiles(paths: readonly string[]) {
  const depth = (path: string) => path.split("/").length;
  const rank = (path: string) => {
    const at = usualNames.indexOf(basename(path, ".py").toLowerCase());
    return at < 0 ? usualNames.length : at;
  };
  return paths
    .filter(
      (path) =>
        !/(?:^|\/)(?:tests?|docs?|examples?|scripts?|tools?|benchmarks?)\//i.test(path) &&
        !/^(?:setup|conftest|test_.*|.*_test)\.py$/.test(basename(path)),
    )
    .sort((a, b) => depth(a) - depth(b) || rank(a) - rank(b) || (a < b ? -1 : 1));
}

export async function discoverProject(root: string): Promise<DiscoveryReport> {
  const { files, documents, name, manifests } = await scan(root, {}, true);
  const selectedManifests = new Set(manifests);
  const report: DiscoveryReport = {
    name,
    files,
    issues: [...files.issues],
    adapters: [],
    packages: [],
    models: [],
    dependencies: [],
    webApps: [],
    interfaces: [],
    entries: [],
  };
  const adapters = new Set<keyof Adapters>();
  const local = new Set<string>();
  const sources: Record<string, string> = Object.create(null);
  const candidates = new Set(files.selected.map((f) => f.path));
  for (const { path } of files.selected) {
    const format = formats.get(extname(path).toLowerCase());
    if (format) {
      adapters.add("ai");
      report.models.push({ path, format });
    }
    if (/\.(cu|cuh)$/i.test(path)) adapters.add("cuda");
    if (selectedManifests.has(path)) adapters.add("ros2");
    if (basename(path) === "CMakeLists.txt") adapters.add("cmake");
    if (path.endsWith(".py"))
      local.add(basename(path) === "__init__.py" ? basename(dirname(path)) : basename(path, ".py"));
    if (/\.py$|^(pyproject\.toml|requirements[^/]*\.txt)$/.test(basename(path))) adapters.add("python");
    const text = documents.get(path);
    if (text === undefined) continue;
    if (basename(path) === "MANIFEST.in") {
      for (const [line, raw] of text.split("\n").entries()) {
        const file = /^\s*include\s+([a-zA-Z0-9_./-]+)\s*$/.exec(raw)?.[1];
        if (file && !candidates.has(posix.join(dirname(path), file)))
          report.issues.push({ path, message: "Missing or excluded include at line " + (line + 1) });
      }
    } else if (basename(path) === "CMakeLists.txt") {
      for (const [line, raw] of text.split("\n").entries()) {
        const found = /^\s*find_package\s*\(\s*([\w.-]+)/i.exec(raw);
        if (found) {
          report.dependencies.push({
            kind: "library",
            name: found[1]!,
            source: path,
            line: line + 1,
            confidence: "detected",
            phase: "build",
          });
          if (/^(cuda|cudatoolkit)$/i.test(found[1]!)) adapters.add("cuda");
        }
      }
    } else sources[path] = text;
  }
  if (Object.keys(sources).length) {
    try {
      const archives = report.files.selected.filter(({ path }) => archiveFile.test(path)).slice(0, 32);
      const parsed = await inspectMetadata(
        sources,
        [...local],
        archives.map(({ path }) => join(root, path)),
      );
      report.entries = startFiles(parsed.entries);
      report.dependencies.push(...parsed.dependencies);
      report.webApps = parsed.webApps;
      report.packages = parsed.packages;
      report.interfaces = parsed.interfaces;
      report.issues.push(...parsed.issues);
      // Keep partial package hints, but never suggest a build from an incomplete graph.
      if (manifests.length && parsed.packages.length === manifests.length) {
        const source = manifests.every((path) => path.startsWith("src/")) ? "src" : ".";
        try {
          report.rosWorkspace = resolveRosWorkspace(source, manifests, parsed);
        } catch (error) {
          if (!(error instanceof RosWorkspaceError)) throw error;
          report.issues.push(error.issue);
        }
      }
    } catch {
      report.issues.push({
        path: ".",
        message: "Source inspection unavailable. Check /usr/bin/python3 (3.10+) and review dependencies.",
      });
    }
  }
  report.webApps = await webSuggestions(root, files, report.webApps);
  if (report.dependencies.some((d) => d.kind === "ros2")) adapters.add("ros2");
  const packages = new Map<string, string>();
  for (const pkg of report.packages) {
    packages.set(dirname(pkg.path), pkg.name);
  }
  for (const { path } of files.selected) {
    const pkg = packages.get(dirname(dirname(path)));
    const match = /(?:^|\/)(msg|srv|action)\/(\w+)\.\1$/.exec(path);
    if (pkg && match)
      report.interfaces.push({
        role: "provides",
        kind: "ros2",
        name: [pkg, match[1], match[2]].join("."),
        source: path,
      });
  }
  // Historical binary names are hints, never dependency declarations.
  const oldAbi = new Set<string>();
  for (const { path } of files.excluded) {
    const version = /\.cpython-(\d)(\d+)-.*\.so$/.exec(path);
    if (version && !oldAbi.has(version[0]!)) {
      oldAbi.add(version[0]!);
      report.issues.push({
        path,
        message: "Excluded historical Python " + version[1] + "." + version[2] + " binary. Check target ABI.",
      });
    }
  }
  report.adapters = adapters.size ? [...adapters].sort() : ["generic"];
  return report;
}

// Generate a reviewable object only. The caller owns confirmation and writing.
export function draftProject(report: DiscoveryReport, id: string, start?: string): SingleProjectV2 {
  const adapters: Adapters = Object.fromEntries(report.adapters.map((a) => [a, {}]));
  const has = (file: string) => report.files.selected.some(({ path }) => path === file);
  if (adapters.python) {
    const packaging = has("pyproject.toml")
      ? "pyproject"
      : has("setup.py")
        ? "setuptools"
        : has("requirements.txt")
          ? "pip"
          : undefined;
    if (packaging) adapters.python.packaging = packaging;
  }
  const workspace = report.rosWorkspace
    ? report.rosWorkspace.source === "src"
    : report.packages.some((p) => p.path.startsWith("src/"));
  if (adapters.ros2)
    adapters.ros2 = workspace
      ? { mode: "workspace", sourceDirectory: "src" }
      : { mode: report.packages.length ? "workspace" : "client" };
  const project: SingleProjectV2 = {
    version: 2,
    project: { name: report.name, id },
    adapters,
    // Colcon builds src/, but projects can also ship scripts and configuration at the root.
    files: { groups: { source: { include: ["**/*"] } } },
  };
  if (report.rosWorkspace) project.build = { system: "colcon", source: report.rosWorkspace.source };
  if (start !== undefined) project.runtime = { type: "python", entry: start };
  const dependencies: Dependencies = {};
  const localPackages = new Set(report.packages.map((p) => p.name));
  const manifests = new Set(report.packages.map((p) => p.path));
  const seen = new Set<string>();
  for (const { phase, kind, name, version, confidence, source } of report.dependencies) {
    const key = JSON.stringify([phase, kind, name, version]);
    if (confidence !== "declared" || (kind === "ros2" && localPackages.has(name)) || seen.has(key)) continue;
    if (kind === "python" && packageTemplate(source, name + (version ?? ""), manifests)) continue;
    seen.add(key);
    const values = (dependencies[phase] ??= []);
    values.push({ kind, name, ...(version ? { version } : {}) });
  }
  if (Object.keys(dependencies).length) project.dependencies = dependencies;
  seen.clear();
  for (const role of ["provides", "requires"] as const) {
    let size = 0;
    for (const item of report.interfaces) {
      const { kind, name } = item;
      const key = JSON.stringify([kind, name]);
      if (item.role !== role || seen.has(key)) continue;
      seen.add(key);
      const items = ((project.interfaces ??= {})[role] ??= {});
      items["interface-" + ++size] = { kind, name };
    }
  }
  if (report.models.length)
    project.models = Object.fromEntries(report.models.map((m, i) => ["model-" + (i + 1), m]));
  return project;
}
