/** What a project needs from the computer that runs it: its dependency list, the packages its code imports,
 * and its compiled parts. Everything comes from reading files. */
import { realpath } from "node:fs/promises";
import { basename, dirname, extname, join, posix } from "node:path";
import type { FileSelection } from "@jetanvil/contracts";
import { parseRequirement, type PythonRequirement } from "@jetanvil/core";
import { previewFiles, scan } from "./files.ts";
import { archiveFile } from "./index.ts";
import { inspectMetadata, type ImportedModule, type ListedLine } from "./metadata.ts";
import { nativeNeeds, type NativeNeeds } from "./native.ts";

export type ListedPackage = PythonRequirement & { path: string; line: number };
export type DependencyList = {
  /** The files that decide, for example requirements.txt. */
  files: string[];
  packages: ListedPackage[];
  /** Limits from -c files. They install nothing. */
  constraints: ListedPackage[];
  /** Entries from a folder or a Git address, which PyPI cannot serve. */
  elsewhere: { text: string; name?: string; path: string; line: number }[];
  unread: { text: string; path: string; line: number }[];
};
export type ModelFile = {
  path: string;
  format: string;
  /** A portable file next to a device-specific one. */ from?: string;
};
export type ProjectNeeds = {
  list?: DependencyList;
  imports: ImportedModule[];
  visualization?: { missing: string[] };
  native: NativeNeeds;
  models: ModelFile[];
  /** Python files that were too large or not UTF-8. */
  skipped: string[];
};

const aside = /(?:^|\/)(?:tests?|testing|docs?|examples?|samples?|benchmarks?|\.github|\.circleci)\//i;
const shallow = (a: string, b: string) =>
  a.split("/").length - b.split("/").length ||
  Number(basename(b) === "requirements.txt") - Number(basename(a) === "requirements.txt") ||
  (a < b ? -1 : 1);

/** One kind of file decides. requirements.txt comes first because people write it for exactly this purpose. */
export function dependencyList(
  listed: readonly ListedLine[],
  documents: ReadonlyMap<string, string>,
): DependencyList | undefined {
  const paths = [...documents.keys()].filter((path) => !aside.test(path)).sort(shallow);
  const named = (test: RegExp) => paths.filter((path) => test.test(basename(path)));
  const lines = new Map<string, ListedLine[]>();
  for (const item of listed)
    if (item.phase === "run") lines.set(item.path, [...(lines.get(item.path) ?? []), item]);
  const requirements = named(/^requirements[^/]*\.txt$/i).filter(
    (path) => !/dev|test|doc|lint|build|optional/i.test(basename(path)),
  );
  const projects = named(/^pyproject\.toml$/).filter((path) => /^\s*\[project\]/m.test(documents.get(path)!));
  const setups = named(/^setup\.(?:py|cfg)$/).filter(
    (path) => basename(path) === "setup.py" || lines.has(path),
  );
  const files = requirements.length ? requirements.slice(0, 1) : projects.length ? projects : setups;
  if (!files.length) return;
  const list: DependencyList = { files, packages: [], constraints: [], elsewhere: [], unread: [] };
  const seen = new Set<string>();
  const read = (path: string, into: ListedPackage[]) => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const { text, line } of lines.get(path) ?? []) {
      const value = text
        .replace(/\s*\\$/, "")
        .replace(/\s--(?:hash|config-settings|global-option)\b.*$/, "")
        .trim();
      const at = { path, line };
      const [, option, argument = ""] = /^(-[a-z]|--[a-z-]+)(?:[=\s]\s*(.+))?$/i.exec(value) ?? [];
      if (!value) continue;
      if (option) {
        const other = posix.join(dirname(path), argument);
        const include = /^(?:-r|--requirement)$/.test(option);
        if (include || /^(?:-c|--constraint)$/.test(option)) {
          if (documents.has(other)) read(other, include ? into : list.constraints);
          else list.unread.push({ text: value, ...at });
        } else if (/^(?:-e|--editable)$/.test(option) && !/^\.(?:\[.*\])?$/.test(argument))
          list.elsewhere.push({ text: argument, ...at });
        // Other options say where this computer downloads. They name no package.
        continue;
      }
      if (/^\.(?:\[.*\])?$/.test(value)) continue;
      const requirement = parseRequirement(value);
      if (requirement?.url) list.elsewhere.push({ text: requirement.url, name: requirement.name, ...at });
      else if (requirement) into.push({ ...requirement, ...at });
      else if (/^(?:\.{0,2}\/|[a-z+]+:\/\/)/i.test(value)) list.elsewhere.push({ text: value, ...at });
      else list.unread.push({ text: value, ...at });
    }
  };
  for (const path of files) read(path, list.packages);
  return list;
}

const listFiles: FileSelection = {
  groups: {
    list: { include: ["**/requirements*.txt", "**/pyproject.toml", "**/setup.py", "**/setup.cfg"] },
  },
};
const portable = [".pt", ".pth", ".onnx"];
const models = new Map([
  [".pt", "pytorch"],
  [".pth", "pytorch"],
  [".onnx", "onnx"],
  [".engine", "tensorrt"],
  [".plan", "tensorrt"],
]);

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

function visualizationSelection(callers: string[], all: Set<string>, selected: Set<string>) {
  const roots = new Set<string>();
  for (const caller of callers) {
    if (!selected.has(caller) || aside.test(caller)) continue;
    const parent = posix.dirname(caller);
    let directory = parent;
    while (true) {
      const folder = posix.join(directory, "jetanvil_viz");
      if (all.has(folder + ".py")) break;
      if (["_wire.py", "_child.py", "_session.py"].some((file) => all.has(folder + "/" + file))) {
        roots.add(folder);
        break;
      }
      // An unrelated package with the same name keeps normal import handling.
      if (all.has(folder + "/__init__.py")) break;
      if (directory === ".") {
        roots.add(posix.join(parent, "jetanvil_viz"));
        break;
      }
      directory = posix.dirname(directory);
    }
  }
  if (!roots.size) return;
  const missing = [...roots].flatMap((root) =>
    visualizationFiles.map((file) => root + "/" + file).filter((path) => !selected.has(path)),
  );
  return { missing };
}

export async function projectNeeds(folder: string, selection: FileSelection = {}): Promise<ProjectNeeds> {
  const root = await realpath(folder);
  // The list counts even if it is never deployed. The code counts only as far as it is.
  const [all, lists, { files, documents }] = await Promise.all([
    previewFiles(root),
    scan(root, listFiles, true),
    scan(root, selection, true),
  ]);
  const paths = files.selected.map((file) => file.path);
  const local = new Set(
    all.selected.flatMap(({ path }) =>
      path.endsWith(".py")
        ? // A folder can be a package without __init__.py.
          [basename(path, ".py"), ...dirname(path).split("/")].filter(
            (name) => name !== "__init__" && name !== ".",
          )
        : [],
    ),
  );
  const sources: Record<string, string> = Object.create(null);
  for (const [path, text] of [...documents, ...lists.documents])
    if (/\.(?:py|toml|cfg|txt)$/.test(path) && basename(path) !== "CMakeLists.txt") sources[path] = text;
  const empty = { listed: [], imports: [], visualization: [] as string[] };
  // Only an archive that is deployed can serve an import there.
  const archives = paths.filter((path) => archiveFile.test(path)).slice(0, 32);
  const {
    listed,
    imports,
    visualization: callers,
  } = Object.keys(sources).length
    ? await inspectMetadata(
        sources,
        [...local],
        archives.map((path) => join(root, path)),
      )
    : empty;
  const known = new Set(paths);
  const visualization = visualizationSelection(
    callers,
    new Set(all.selected.map((file) => file.path)),
    known,
  );
  const used = new Map<string, ImportedModule>();
  for (const item of imports) {
    if (!documents.has(item.path)) continue;
    if (visualization && item.module.split(".")[0] === "jetanvil_viz" && callers.includes(item.path))
      continue;
    const name = basename(item.path);
    if (aside.test(item.path) || /^(?:setup|conftest|noxfile|test_.*|.*_test)\.py$/.test(name)) continue;
    const known = used.get(item.module);
    if (!known || (known.optional && !item.optional)) used.set(item.module, item);
  }
  const list = dependencyList(listed, lists.documents);
  return {
    ...(list && { list }),
    imports: [...used.values()],
    ...(visualization && { visualization }),
    native: await nativeNeeds(root, files.selected),
    skipped: files.issues.flatMap(({ path }) => (path.endsWith(".py") && !aside.test(path) ? [path] : [])),
    models: paths.flatMap((path): ModelFile[] => {
      const format = models.get(extname(path).toLowerCase());
      if (!format) return [];
      const base = path.slice(0, -extname(path).length);
      const from =
        format === "tensorrt" ? portable.map((ext) => base + ext).find((name) => known.has(name)) : undefined;
      return [{ path, format, ...(from && { from }) }];
    }),
  };
}
