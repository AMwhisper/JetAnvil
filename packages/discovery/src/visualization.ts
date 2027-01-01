/** Shared source lists for deployment checks and offline copies. Never execute the project's build scripts. */
import type { EnvironmentPatchV2 } from "@jetanvil/contracts";
import { posix } from "node:path";

export const visualizationFiles = [
  "__init__.py",
  "__main__.py",
  "_access.py",
  "_child.py",
  "_controls.py",
  "_preview.py",
  "_session.py",
  "_tickets.py",
  "_wire.py",
  "index.html",
  "parameters.js",
  "view.css",
  "view.js",
] as const;
export const cppVisualizationFiles = [
  "CMakeLists.txt",
  "include/jetanvil_viz/viz.hpp",
  "include/jetanvil_viz/opencv.hpp",
  "src/assets.generated.hpp",
  "src/controls.hpp",
  "src/controls.cpp",
  "src/dashboard.hpp",
  "src/fields.hpp",
  "src/fields.cpp",
  "src/http.cpp",
  "src/invitations.cpp",
  "src/jpeg.cpp",
  "src/preview.hpp",
  "src/preview.cpp",
  "src/server.cpp",
  "src/session.cpp",
  "src/stream_id.hpp",
] as const;
export const sdkSources = { python: visualizationFiles, cpp: cppVisualizationFiles };
export type SdkLanguage = keyof typeof sdkSources;
export type SdkSite = {
  language: SdkLanguage;
  root: string;
  scope: "local" | "deployment";
  setup?: string;
  reviewSetup?: boolean;
  otherCopy?: string;
  absent: string[];
  excluded: string[];
};
export type VisualizationCheck = { missing: string[]; sites?: SdkSite[] };
export type VisualizationSettings = Pick<EnvironmentPatchV2, "runtime" | "build" | "deployment">;

// Recognize only literal, project-relative source directories. Ignore comments and strings in other commands.
function cmakeSource(text: string) {
  return text.replace(/#?\[(=*)\[[\s\S]*?(?:\]\1\]|$)|#[^\n]*|"(?:[^"\\]|\\.)*"/g, (part) =>
    part.startsWith('"') ? part.replace(/\n/g, " ") : " ",
  );
}

// A ROS 2 workspace can have several independent CMake projects under src/.
export function cmakeApplications(documents: ReadonlyMap<string, string>, aside: RegExp) {
  const paths: string[] = [];
  for (const [path, text] of documents) {
    if (
      posix.basename(path) !== "CMakeLists.txt" ||
      aside.test(path) ||
      path.split("/").includes("jetanvil_viz")
    )
      continue;
    if (
      /^[ \t]*(?:add_executable|ament_auto_add_executable|rclcpp_components_register_nodes?)\s*\(/im.test(
        cmakeSource(text),
      )
    )
      paths.push(path);
  }
  return paths;
}

export function cmakeDashboards(path: string, text: string) {
  const roots = new Set<string>();
  const source = cmakeSource(text);
  for (const match of source.matchAll(
    /^[ \t]*add_subdirectory\s*\(\s*(?:"([^"]+)"|([^\s()"]+))(?=[\s)])/gim,
  )) {
    const name = (match[1] ?? match[2]!).replace(/^\$\{CMAKE_CURRENT_SOURCE_DIR\}\//, "");
    if (name.startsWith("/") || name.split("/").includes("..") || /[$;\\<>\x00-\x1f]/.test(name)) continue;
    if (posix.basename(name) === "jetanvil_viz")
      roots.add(posix.join(posix.dirname(path), name).replace(/\/$/, ""));
  }
  return roots;
}

function pythonSite(caller: string, known: Set<string>, settings: VisualizationSettings) {
  const { runtime, build } = settings;
  const entry = runtime?.type === "python" && runtime.entry ? posix.dirname(runtime.entry) : undefined;
  // Direct Python launch puts the entry's directory on sys.path, even for imports inside helper modules.
  const parent = entry ?? posix.dirname(caller);
  // A colcon-installed Python package must declare the SDK by setup.py, even when an old copy
  // remains next to a node. Running that node as a plain script still uses the direct entry above.
  if (entry === undefined) {
    for (let dir = parent; ; dir = posix.dirname(dir)) {
      const setup = posix.join(dir, "setup.py");
      if (
        known.has(setup) &&
        (known.has(posix.join(dir, "package.xml")) || build?.system === "colcon" || runtime?.type === "ros2")
      )
        return { root: posix.join(dir, "jetanvil_viz"), setup };
      if (dir === ".") break;
    }
  }
  let dir = parent;
  while (true) {
    const root = posix.join(dir, "jetanvil_viz");
    if (known.has(root + ".py")) return;
    if (["_wire.py", "_child.py", "_session.py"].some((file) => known.has(root + "/" + file)))
      return { root };
    if (known.has(root + "/__init__.py")) return;
    if (dir === "." || entry !== undefined) return { root: posix.join(parent, "jetanvil_viz") };
    dir = posix.dirname(dir);
  }
}

export function visualizationSelection(
  callers: string[],
  all: Set<string>,
  selected: Set<string>,
  documents: ReadonlyMap<string, string>,
  settings: VisualizationSettings,
  aside: RegExp,
): VisualizationCheck | undefined {
  const sites = new Map<string, SdkSite>();
  const copies = callers.length
    ? Array.from(all)
        .filter((path) => path.endsWith("jetanvil_viz/_session.py"))
        .map((path) => posix.dirname(path))
        .filter(
          (dir) =>
            posix.basename(dir) === "jetanvil_viz" && visualizationFiles.every((f) => all.has(dir + "/" + f)),
        )
    : [];
  const add = (language: SdkLanguage, root: string, local: boolean, setup?: string) => {
    const key = language + "/" + root;
    if (sites.has(key)) return;
    const absent: string[] = [],
      excluded: string[] = [];
    for (const file of sdkSources[language]) {
      const path = root + "/" + file;
      if (!all.has(path) && !selected.has(path)) absent.push(path);
      else if (!local && !selected.has(path)) excluded.push(path);
    }
    const packaging = setup ? (documents.get(setup) ?? "").replace(/#.*/g, "") : "";
    const otherCopy = language === "python" && absent.length && copies.find((other) => other !== root);
    sites.set(key, {
      language,
      root,
      scope: local ? "local" : "deployment",
      ...(setup && { setup }),
      ...(setup &&
        (!/\bjetanvil_viz\b/.test(packaging) || !/\bpackage_data\b/.test(packaging)) && {
          reviewSetup: true,
        }),
      ...(otherCopy && { otherCopy }),
      absent,
      excluded,
    });
  };
  for (const caller of callers) {
    if (!selected.has(caller) || aside.test(caller)) continue;
    const site = pythonSite(caller, all, settings);
    if (site) add("python", site.root, false, site.setup);
  }
  // JetAnvil runs both local and remote builds from a fresh copy of the selected inputs.
  const local = !settings.build?.system || settings.build.system === "none";
  const source = settings.build?.source ?? ".";
  for (const [path, text] of documents) {
    if (posix.basename(path) !== "CMakeLists.txt" || aside.test(path)) continue;
    if (source !== "." && !path.startsWith(source + "/")) continue;
    for (const root of cmakeDashboards(path, text)) add("cpp", root, local);
  }
  if (!sites.size) return;
  const list = [...sites.values()];
  return { sites: list, missing: list.flatMap((site) => [...site.absent, ...site.excluded]) };
}
