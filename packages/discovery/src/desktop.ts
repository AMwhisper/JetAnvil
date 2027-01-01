/** What this computer has installed: Python environments with their packages, and the system packages behind
 * CMake libraries. Files are read. No environment is activated and none of its code runs. */
import { execFile, spawn } from "node:child_process";
import { access, readFile, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { ImportedModule } from "./metadata.ts";
import type { CMakeLibrary } from "./native.ts";

export type DesktopPython = {
  /** The folder of the environment. */
  id: string;
  label: string;
  kind: "conda" | "venv" | "pyenv" | "system";
  /** For example 3.10. */
  version: string;
  sites: string[];
  /** conda keeps the CUDA build of PyTorch in a package of its own. */
  gpu?: true;
};
export type DesktopPackage = {
  version: string;
  requires: string[];
  /** Set when it came from a folder or a repository instead of an index. */
  origin?: string;
  home?: string;
};
export type ModuleOwner = {
  module: string;
  /** Normalized package names. Empty when nothing installed provides the module. */
  owners: string[];
  /** The module exists, but no package claims it. */
  path?: string;
};
type Places = { home?: string; system?: string };

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const text = (path: string) => readFile(path, "utf8").catch(() => "");
const list = (path: string) => readdir(path).catch((): string[] => []);
const minorOf = (names: readonly string[]) =>
  names
    .flatMap((name) => /^python(3\.\d+)$/.exec(name)?.[1] ?? [])
    .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
    .at(-1);

function systemSites(system: string, version: string) {
  return [
    join(system, "usr/local/lib/python" + version, "dist-packages"),
    join(system, "usr/lib/python3/dist-packages"),
    join(system, "usr/lib/python" + version, "dist-packages"),
  ];
}

async function describe(prefix: string, project: string, { home, system }: Required<Places>) {
  const entries = new Set(await list(prefix));
  const version = minorOf(await list(join(prefix, "lib")));
  if (!version || !entries.has("bin")) return;
  const user = join(home, ".local/lib/python" + version, "site-packages");
  const site = join(prefix, "lib/python" + version, "site-packages");
  const python: DesktopPython = {
    id: prefix,
    label: basename(prefix),
    kind: "pyenv",
    version,
    sites: [site, user],
  };
  if (entries.has("conda-meta")) {
    python.kind = "conda";
    if (entries.has("condabin")) python.label = "base";
    if ((await list(join(prefix, "conda-meta"))).some((name) => /^pytorch-(?:cuda-|[^-]+-.*cuda)/.test(name)))
      python.gpu = true;
  } else if (entries.has("pyvenv.cfg")) {
    python.kind = "venv";
    const inside = relative(project, prefix);
    if (!inside.startsWith("..")) python.label = inside;
    const shared = /^\s*include-system-site-packages\s*=\s*true/im.test(
      await text(join(prefix, "pyvenv.cfg")),
    );
    python.sites = shared ? [site, ...systemSites(system, version), user] : [site];
  } else if (!prefix.includes("/.pyenv/")) return;
  return python;
}

/** Environments that could run the project, the most likely first. */
export async function findPythons(
  project: string,
  { preferred, home = homedir(), system = "/" }: Places & { preferred?: string } = {},
): Promise<DesktopPython[]> {
  const prefixes: string[] = [];
  // The link in bin/ belongs to the environment. Its target is the Python that created it.
  if (preferred && /\/bin\/python[\d.]*$/.test(preferred)) prefixes.push(dirname(dirname(preferred)));
  for (const name of [".venv", "venv", "env"]) prefixes.push(join(project, name));
  const bases = ["miniconda3", "anaconda3", "miniforge3", "mambaforge", "micromamba"].flatMap((name) => [
    join(home, name),
    join(system, "opt", name),
  ]);
  const listed = (await text(join(home, ".conda/environments.txt")))
    .split("\n")
    .filter((line) => line.startsWith("/"));
  for (const base of [...listed, ...bases, join(system, "opt/conda")]) {
    prefixes.push(base);
    for (const name of await list(join(base, "envs"))) prefixes.push(join(base, "envs", name));
  }
  for (const folder of [join(home, ".virtualenvs"), join(home, ".pyenv/versions")])
    for (const name of await list(folder)) prefixes.push(join(folder, name));
  const seen = new Set<string>();
  const result: DesktopPython[] = [];
  for (const prefix of prefixes) {
    const real = await realpath(prefix).catch(() => undefined);
    if (!real || seen.has(real) || result.length >= 40) continue;
    seen.add(real);
    const python = await describe(real, project, { home, system });
    if (python) result.push(python);
  }
  const target = await realpath(join(system, "usr/bin/python3")).catch(() => "");
  const version = /python(3\.\d+)$/.exec(target)?.[1];
  if (version) {
    const sites = [
      ...systemSites(system, version),
      join(home, ".local/lib/python" + version, "site-packages"),
    ];
    const python: DesktopPython = {
      id: join(system, "usr"),
      label: "System Python",
      kind: "system",
      version,
      sites,
    };
    if (preferred === join(system, "usr/bin/python3")) result.unshift(python);
    else result.push(python);
  }
  return result;
}

// Runs in the isolated system interpreter. It reads package records and never imports a package.
const reader = String.raw`
import json, os, re, resource, sys, zipfile
from importlib import metadata
resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
data = json.load(sys.stdin)

def read(path, limit=65536):
    try:
        with open(path, encoding="utf-8", errors="replace") as stream:
            return stream.read(limit)
    except OSError:
        return ""

def folders(sites):
    found = []
    def add(path):
        if path not in found and (os.path.isdir(path) or path.endswith(".egg") and zipfile.is_zipfile(path)):
            found.append(path)
    for site in sites:
        add(site)
        for name in sorted(os.listdir(site)) if os.path.isdir(site) else []:
            if name.endswith(".pth"):
                for line in read(os.path.join(site, name)).splitlines():
                    if line.strip() and not line.startswith(("#", "import ", "import\t")):
                        add(os.path.normpath(os.path.join(site, line.strip())))
            elif name.endswith(".egg"):
                add(os.path.join(site, name))
    return found

def normal(name):
    return re.sub(r"[-_.]+", "-", name).lower()

def inventory(paths):
    found = {}
    for path in paths:
        for dist in metadata.distributions(path=[path]):
            folder = os.path.basename(str(getattr(dist, "_path", "")))
            parts = re.fullmatch(r"(.+?)-([^-]+)(?:-py[\d.]+)?\.(?:dist-info|egg-info)", folder)
            try:
                name, version = parts.groups() if parts else (dist.metadata["Name"], dist.version)
            except Exception:
                continue
            if name and version:
                found.setdefault(normal(name), (dist, version))
    return found

def records(dist):
    text = dist.read_text("RECORD")
    if text:
        return [line.split(",", 1)[0].strip('"') for line in text.splitlines()]
    text = dist.read_text("installed-files.txt") or ""
    return [os.path.normpath(line.strip()).removeprefix("../") for line in text.splitlines()]

def first(path):
    return re.sub(r"\.(?:py|so|cpython-.*|abi3\.so)$", "", path.split("/", 1)[0])

def tops(path):
    try:
        names = os.listdir(path) if os.path.isdir(path) else zipfile.ZipFile(path).namelist()
    except (OSError, zipfile.BadZipFile):
        names = []
    return {first(name) for name in names}

def sources(path, top):
    """Python files and compiled modules of one package, also from a zipped egg."""
    if os.path.isdir(path):
        for folder, _, files in os.walk(os.path.join(path, top)):
            for file in sorted(files)[:500]:
                full = os.path.join(folder, file)
                yield full, read(full, 1 << 20) if file.endswith(".py") else ""
        return
    try:
        with zipfile.ZipFile(path) as archive:
            for item in archive.infolist()[:2000]:
                if item.filename.startswith(top + "/"):
                    small = item.filename.endswith(".py") and item.file_size <= 1 << 20
                    yield path + "/" + item.filename, archive.read(item).decode(errors="replace") if small else ""
    except (OSError, zipfile.BadZipFile):
        return

out = {}
if "environments" in data:
    out = []
    for sites in data["environments"]:
        paths = folders(sites)
        present = set().union(*map(tops, paths)) if paths else set()
        out.append(dict(packages={name: version for name, (_, version) in inventory(paths).items()},
                        absent=[name for name in data["modules"] if name not in present]))
else:
    paths = folders(data["sites"])
    packages = inventory(paths)
    if "libraries" in data:
        # Names of shared libraries that a wrapper loads itself, and compiled modules inside the package.
        for name in data["libraries"]:
            texts, built = set(), []
            dist = packages[name][0] if name in packages else None
            for top in (dist.read_text("top_level.txt") or "").split() if dist else [name.replace("-", "_")]:
                for path in paths:
                    for file, text in sources(path, top):
                        texts.update(re.findall(r"""["']([^"'\s]*\.so(?:\.\d+)*)["']""", text))
                        if re.search(r"\.so(?:\.\d+)*$", file):
                            built.append(file)
            out[name] = dict(loads=sorted(texts)[:20], built=built[:20])
    else:
        owners = {}
        for name, (dist, _) in packages.items():
            text = dist.read_text("top_level.txt")
            for top in text.split() if text else {first(p) for p in records(dist) if not p.startswith(("..", "/"))}:
                owners.setdefault(top, []).append(name)
        modules = []
        for item in data["modules"]:
            module = item["module"]
            top = module.split(".")[0]
            names = owners.get(top, [])
            if len(names) > 1:
                # Several packages can share a namespace such as google. The deeper path tells them apart.
                inner = module.replace(".", "/")
                wanted = tuple(p + end for p in [inner + "/" + n for n in item["names"]] or [inner] for end in ("/", ".py", "."))
                deep = [n for n in names if any(p.startswith(wanted) for p in records(packages[n][0]))]
                if not deep:
                    deep = [n for n in names if any(p.startswith((inner + "/", inner + ".")) for p in records(packages[n][0]))]
                names = deep or names
            row = dict(module=module, owners=names)
            if not names:
                for path in paths:
                    for place in (os.path.join(path, top), os.path.join(path, top + ".py")):
                        if os.path.exists(place):
                            row.setdefault("path", place)
            modules.append(row)
        wanted = set(data["names"]) | {n for row in modules for n in row["owners"]}
        details = {}
        for name in wanted & packages.keys():
            dist, version = packages[name]
            row = dict(version=version, requires=[str(r) for r in dist.requires or []])
            try:
                origin = json.loads(dist.read_text("direct_url.json") or "{}")
                if origin.get("url") and "archive_info" not in origin:
                    row["origin"] = str(origin["url"])
            except ValueError:
                pass
            for key, value in dist.metadata.items():
                link = value.split(",", 1)[-1].strip() if key == "Project-URL" else value
                if key in ("Home-page", "Project-URL") and link.startswith("https://"):
                    row.setdefault("home", link)
            details[name] = row
        out = dict(packages=details, modules=modules)
print(json.dumps(out))
`;

function readPackages<T>(input: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", "-B", "-S", "-c", reader], {
      cwd: "/",
      env: { LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 30_000,
    });
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.setEncoding("utf8").on("data", (part: string) => {
      output += part;
      if (output.length > 16 * 1024 * 1024) child.kill();
    });
    child.on("close", (code) => {
      if (code !== 0)
        return reject(Error("Could not read the installed Python packages. Check /usr/bin/python3 (3.10+)."));
      try {
        resolve(JSON.parse(output) as T);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export type Inventory = {
  /** Normalized names with versions. */
  packages: Record<string, string>;
  /** Asked modules that the environment does not have. */
  absent: string[];
};
/** Names and versions only, to tell which environment fits the project. */
export const inventories = (pythons: readonly DesktopPython[], modules: readonly string[]) =>
  readPackages<Inventory[]>({ environments: pythons.map((python) => python.sites), modules });

/** Python modules of the ROS 2 distributions on this computer. pip never installs them. */
export async function rosModules({ system = "/" }: Places = {}) {
  const modules = new Set<string>();
  for (const name of await list(join(system, "opt/ros")))
    for (const [inner, site] of [
      ["lib", "site-packages"],
      ["local/lib", "dist-packages"],
    ] as const) {
      const lib = join(system, "opt/ros", name, inner);
      const version = minorOf(await list(lib));
      if (!version) continue;
      for (const entry of await list(join(lib, "python" + version, site)))
        if (!/\.(?:dist|egg)-info$|\.pth$/.test(entry)) modules.add(entry.replace(/\.py$/, ""));
    }
  return modules;
}

/** ROS 2 distributions of this computer. */
export async function rosDistributions({ system = "/" }: Places = {}) {
  const folder = join(system, "opt/ros");
  const names = (await list(folder)).filter((name) => /^[a-z]{1,32}$/.test(name)).sort();
  const complete = await Promise.all(names.map((name) => exists(join(folder, name, "setup.bash"))));
  return names.filter((_, i) => complete[i]);
}

/** The source of a ROS 2 package, when it lies in the project or in a folder next to it. */
export async function rosPackageSource(name: string, root: string) {
  const near = (await list(dirname(root))).slice(0, 500).map((entry) => join(dirname(root), entry));
  const folders = [root, ...near.filter((path) => path !== root)].flatMap((path) =>
    ["src/" + name, name].map((inner) => join(path, inner)),
  );
  const named = async (folder: string) =>
    /<name>\s*([\w-]+)\s*<\/name>/.exec(await text(join(folder, "package.xml")))?.[1] === name;
  // A folder next to the project can be a slow network drive. The answer is only a hint, so do not wait for it.
  const found = await Promise.race([
    Promise.all(folders.map(named)),
    new Promise<boolean[]>((resolve) => setTimeout(resolve, 2000, []).unref()),
  ]);
  return folders[found.indexOf(true)];
}

/** The packages behind the imports, and details of these and all named packages. */
export const installedPackages = (
  python: DesktopPython,
  imports: readonly ImportedModule[],
  names: readonly string[],
) =>
  readPackages<{ packages: Record<string, DesktopPackage>; modules: ModuleOwner[] }>({
    sites: python.sites,
    names,
    modules: imports.map(({ module, names }) => ({ module, names })),
  });

/** Shared libraries that a package loads by name, and compiled modules inside it. */
export const packageLibraries = (python: DesktopPython, names: readonly string[]) =>
  readPackages<Record<string, { loads: string[]; built: string[] }>>({
    sites: python.sites,
    libraries: names,
  });

/** Known development packages when a CMake module has no local package owner. */
const cmakeModules: Record<string, string> = {
  ALSA: "libasound2-dev",
  BZip2: "libbz2-dev",
  CURL: "libcurl4-openssl-dev",
  FFTW: "libfftw3-dev",
  Freetype: "libfreetype-dev",
  GLUT: "freeglut3-dev",
  JPEG: "libjpeg-dev",
  jsoncpp: "libjsoncpp-dev",
  LAPACK: "liblapack-dev",
  BLAS: "libblas-dev",
  LibLZMA: "liblzma-dev",
  LibXml2: "libxml2-dev",
  OpenGL: "libgl-dev",
  OpenSSL: "libssl-dev",
  PNG: "libpng-dev",
  PkgConfig: "pkg-config",
  Protobuf: "libprotobuf-dev",
  Python3: "python3-dev",
  SQLite3: "libsqlite3-dev",
  TIFF: "libtiff-dev",
  X11: "libx11-dev",
  ZLIB: "zlib1g-dev",
};
/** Part of the compiler or of CUDA, which the device brings along. */
const included = new Set([
  "Threads",
  "OpenMP",
  "CUDA",
  "CUDAToolkit",
  "Git",
  "Doxygen",
  "PythonInterp",
  "Python3",
]);

export type SystemLibrary = {
  /** Names to ask the device for, the most exact first. */
  packages: string[];
  version?: string;
  /** Found here, but no system package owns it. */
  file?: string;
  /** Part of a ROS 2 distribution, for example humble. */
  ros?: string;
  included?: true;
};
type Run = (command: string, args: readonly string[]) => Promise<string>;
const run: Run = (command, args) =>
  new Promise((resolve) => {
    const options = {
      env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
    };
    // dpkg-query ends with status 1 when only some of the files are known.
    execFile(command, args, options, (_, stdout) => resolve(stdout));
  });

/** Which system packages own these files. */
export async function fileOwners(files: readonly string[], query: Run = run) {
  const owners = new Map<string, string>();
  if (!files.length) return owners;
  for (const line of (await query("dpkg-query", ["-S", ...files])).split("\n")) {
    const [, name, file] =
      /^([a-z0-9][a-z0-9+.-]*)(?::[a-z0-9-]+)?(?:, [^:]+(?::[a-z0-9-]+)?)*: (\/.*)$/.exec(line) ?? [];
    if (name && file && !owners.has(file)) owners.set(file, name);
  }
  return owners;
}

export async function locateLibraries(
  libraries: readonly CMakeLibrary[],
  { system = "/", query = run, arch = process.arch }: { system?: string; query?: Run; arch?: string } = {},
): Promise<SystemLibrary[]> {
  const triplet = (arch === "arm64" ? "aarch64" : "x86_64") + "-linux-gnu";
  const distributions = await list(join(system, "opt/ros"));
  const prefixes = [...distributions.map((name) => "opt/ros/" + name), "usr/local", "usr"].map((path) =>
    join(system, path),
  );
  const folders = new Map<string, Promise<string[]>>();
  const entries = (path: string) => {
    const known = folders.get(path) ?? list(path);
    folders.set(path, known);
    return known;
  };
  const find = async ({ name, kind }: CMakeLibrary) => {
    for (const prefix of prefixes) {
      if (kind === "library") {
        for (const folder of ["lib/" + triplet, "lib"]) {
          const path = join(prefix, folder, "lib" + name + ".so");
          if (await exists(path)) return path;
        }
        continue;
      }
      if (kind === "pkgconfig") {
        for (const folder of ["lib/" + triplet, "lib", "share"]) {
          const path = join(prefix, folder, "pkgconfig", name + ".pc");
          if (await exists(path)) return path;
        }
        continue;
      }
      const lower = name.toLowerCase();
      for (const folder of [
        "lib/" + triplet + "/cmake",
        "lib/cmake",
        "share/cmake",
        "lib/" + triplet,
        "lib",
        "share",
      ])
        for (const entry of await entries(join(prefix, folder))) {
          if (!entry.toLowerCase().startsWith(lower)) continue;
          for (const inner of ["", "cmake", "CMake"])
            for (const file of [name + "Config.cmake", lower + "-config.cmake"]) {
              const path = join(prefix, folder, entry, inner, file);
              if (await exists(path)) return path;
            }
        }
    }
  };
  const files = await Promise.all(libraries.map(find));
  const owners = await fileOwners([...new Set(files.flatMap((file) => file ?? []))], query);
  // libboost1.74-dev has another name on the next Ubuntu, but libboost-dev stays.
  const general = (name: string) => name.replace(/\d[\d.]*(?=(?:-[a-z]+)*-dev$)/, "").replace(/--+/g, "-");
  const names = new Set(
    [...owners.values(), ...Object.values(cmakeModules)].flatMap((name) => [name, general(name)]),
  );
  const versions = new Map(
    (await query("dpkg-query", ["-W", "-f", "${db:Status-Abbrev}\t${Package}\t${Version}\n", ...names]))
      .split("\n")
      .flatMap((line) => {
        const [state, name, version] = line.split("\t");
        return state?.startsWith("ii") && name && version ? [[name, version] as const] : [];
      }),
  );
  return libraries.map((library, index): SystemLibrary => {
    const file = files[index];
    const owner = file ? owners.get(file) : cmakeModules[library.name];
    if (library.kind === "package" && included.has(library.name)) return { packages: [], included: true };
    const ros = /^\/opt\/ros\/([a-z]+)\//.exec(file ? "/" + relative(system, file) : "")?.[1];
    if (ros) return { packages: owner ? [owner] : [], ros };
    if (!owner) return { packages: [], ...(file && { file }) };
    const version = versions.get(owner);
    const other = general(owner);
    return {
      packages: other !== owner && versions.has(other) ? [owner, other] : [owner],
      ...(version && { version }),
    };
  });
}
