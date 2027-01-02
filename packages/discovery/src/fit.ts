/** Compares what a project uses on this computer with what another computer can offer. The result says what
 * installs by itself and what a person has to do. Nothing is installed and no project file is changed. */
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { EnvironmentPatchV2, FileSelection } from "@jetanvil/contracts";
import {
  cudaRelease,
  jetPackReleases,
  markerEnvironment,
  matchesMarker,
  normalizeName,
  parseRequirement,
  parseSpecifiers,
  planPackages,
  type PackagePlan,
  type PlannedPackage,
  type PythonIndex,
  type PythonTarget,
  type WantedPackage,
} from "@jetanvil/core";
import {
  fileOwners,
  installedPackages,
  inventories,
  locateLibraries,
  packageLibraries,
  rosDistributions,
  rosModules,
  rosPackageSource,
  type DesktopPackage,
  type DesktopPython,
  type Inventory,
} from "./desktop.ts";
import type { ImportedModule } from "./metadata.ts";
import { binaryMachine, type Machine, type NativeNeeds } from "./native.ts";
import { projectNeeds, type ModelFile, type ProjectNeeds } from "./needs.ts";

export type RuntimeAnswer = {
  python: string;
  machine: string;
  glibc?: string;
  l4t?: string;
  aptUnavailable?: true;
  /** ROS 2 distributions of the device, each with its Python modules. */
  ros?: Record<string, string[]>;
  imports: { name: string; status: "ready" | "missing" | "failed"; version?: string; error?: string }[];
  packages: { name: string; installed?: string; candidate?: string }[];
};
export type Place = { path: string; line: number };
/** A package that no index serves, usually from the SDK of a camera or sensor. */
export type HandInstalled = {
  name: string;
  module: string;
  at?: Place;
  /** The version on this computer. */
  here?: string;
  /** A folder or repository that it came from. */
  origin?: string;
  /** A compiled library that it loads here. */
  library?: { file: string; machine?: Machine; owner?: string };
  status: "ready" | "missing" | "failed" | "unknown";
  there?: string;
  error?: string;
};
export type FitLibrary = {
  name: string;
  at: Place;
  required: boolean;
  /** The system package. Missing when nothing on this computer tells it. */
  package?: string;
  here?: string;
  there?: string;
  installed?: true;
  /** Used here, but no system package owns it. */
  file?: string;
  machine?: Machine;
};
/** ROS 2 is no Python package. The device brings it along, and a package of the user is built there. */
export type RosUse = {
  /** Modules and libraries of ROS 2 itself. */
  names: string[];
  at: Place;
  /** Set when the program stops without them. */
  required?: true;
  /** Distributions on this computer and on the device. */
  here: string[];
  there: string[];
  /** Packages that the user or another project wrote. */
  own: ({ name: string; folder?: string } & Place)[];
  /** For each distribution of the device, the modules that it does not have. */
  lacks: Record<string, ({ name: string } & Place)[]>;
  /** Python packages that only ROS 2 needs. */
  python: string[];
};
export type Fit = {
  visualization?: ProjectNeeds["visualization"];
  device: { python: string; machine: string; jetpack?: string; cuda?: string };
  /** The files that decide. Missing when the project has no list. */
  list?: string[];
  /** Imported and installed here, but neither listed nor brought by another package. "present" tells that the
   * device itself has it, with its version if known. */
  omitted: ({ name: string; version?: string; module: string; present?: { version?: string } } & Place)[];
  /** Imported, but the chosen Python does not have it either. "others" names the Pythons that do. */
  unknown: ({ module: string; others?: string[] } & Place)[];
  sdks: HandInstalled[];
  packages: PlannedPackage[];
  /** Required source imports with a known distribution, never a name guessed from a wheel. */
  importChecks?: { name: string; module: string }[];
  extras: PackagePlan["extras"];
  count: number;
  downloadBytes: number;
  conflict?: string;
  elsewhere: ({ text: string; name?: string } & Place)[];
  unread: ({ text: string } & Place)[];
  libraries: FitLibrary[];
  aptUnavailable?: true;
  binaries: NativeNeeds["binaries"];
  instructions: NativeNeeds["instructions"];
  models: ModelFile[];
  /** Missing when the project does not use ROS 2. */
  ros?: RosUse;
  /** Python files that were too large or not UTF-8. Their imports are unknown. */
  skipped: string[];
};

/** Import names that differ from the package. They only connect an import with a listed package. A package
 * that is not listed is never guessed. */
const aliases: Record<string, RegExp> = {
  cv2: /^opencv-/,
  PIL: /^pillow/,
  yaml: /^pyyaml$/,
  sklearn: /^scikit-learn$/,
  skimage: /^scikit-image$/,
  serial: /^pyserial$/,
  usb: /^pyusb$/,
  zmq: /^pyzmq$/,
  bs4: /^beautifulsoup4$/,
  dotenv: /^python-dotenv$/,
  dateutil: /^python-dateutil$/,
  Crypto: /^pycryptodome/,
  jwt: /^pyjwt$/,
  attr: /^attrs$/,
  google: /^(?:protobuf|google-)/,
  mpl_toolkits: /^matplotlib$/,
  onnxruntime: /^onnxruntime/,
};
const topOf = (module: string) => module.split(".", 1)[0]!;
/** What rclpy and the generated messages import. ROS 2 expects them in the system, but an environment of the
 * project does not see that. */
const rosPython = [
  { name: "pyyaml", module: "yaml" },
  { name: "numpy", module: "numpy" },
];
/** Whether an import can come from this package. */
export const covers = (name: string, module: string) =>
  name === normalizeName(topOf(module)) || !!aliases[topOf(module)]?.test(name);
const foreignMachine = (machine: Machine, device: string) =>
  device === "aarch64" ? machine !== "arm64" : device === "x86_64" ? machine !== "x86-64" : false;

export function isRosModule(module: string, known: ReadonlySet<string>) {
  return (
    known.has(topOf(module)) ||
    /^(?:rclpy|ament_|launch(?:_|$)|tf2_|rosidl_|cv_bridge)|\.(?:msg|srv|action)$/.test(module)
  );
}

/** The Jetson release, and its CUDA when packages from PyPI can use it. JetPack 6 and older need builds that
 * only NVIDIA publishes. */
export function jetsonRelease(l4t: string | undefined): {
  jetpack?: string;
  cuda?: string;
  gpu?: readonly [major: number, minor: number];
} {
  const parts = (version: string) => version.split(".").map(Number);
  const [line] = parts(l4t ?? "");
  const rank = (version: string) => parts(version).reduce((sum, part, i) => sum + part / 100 ** i, 0);
  // A release that is newer than this catalog still has the CUDA of its line.
  const release =
    l4t !== undefined &&
    jetPackReleases
      .filter(
        (item) => item.channel === "ga" && parts(item.l4t)[0] === line && rank(item.l4t) <= rank(l4t) + 1e-9,
      )
      .sort((a, b) => rank(b.l4t) - rank(a.l4t))[0];
  if (!release) return {};
  const { cuda } = release.components;
  const [major = 0, minor = 0] = parts(cuda ?? "");
  const exact = Math.abs(rank(release.l4t) - rank(l4t)) < 1e-9;
  return {
    ...(exact && { jetpack: release.jetpack }),
    ...(cuda && { cuda }),
    ...(parts(release.jetpack)[0]! >= 7 && major > 0 && { gpu: [major, minor] as const }),
  };
}

async function evidence(python: DesktopPython, name: string) {
  const { loads, built } = (await packageLibraries(python, [name]))[name] ?? { loads: [], built: [] };
  const places = ["/usr/lib", "/usr/local/lib", "/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu"];
  const files: string[] = [];
  for (const load of loads.filter((file) => !/^lib(?:c|m|dl|pthread|rt|stdc\+\+)\.so/.test(file)))
    for (const file of isAbsolute(load) ? [load] : places.map((place) => join(place, load)))
      if (
        await access(file).then(
          () => true,
          () => false,
        )
      ) {
        files.push(file);
        break;
      }
  files.push(...built);
  const file = files.find((path) => /\.so/.test(path) && !path.includes(".egg/"));
  if (!file) return;
  const machine = await binaryMachine(file);
  const owner = (await fileOwners([file])).get(file);
  return { file, ...(machine && { machine }), ...(owner && { owner }) };
}

export type FitRequest = {
  root: string;
  settings?: Pick<EnvironmentPatchV2, "runtime" | "build" | "deployment">;
  files?: FileSelection;
  /** The Python that runs the project here. Without one, only the list counts. */
  python?: DesktopPython;
  /** Other Pythons of this computer, which can hold a copy of an SDK. */
  others?: readonly { python: DesktopPython; inventory: Inventory }[];
  index: PythonIndex;
  inspect: (request: { imports: string[]; packages: string[] }) => Promise<RuntimeAnswer>;
  /** Python packages that only jetanvil.yaml names. A list file goes first. */
  declared?: readonly { name: string; version?: string }[];
  /** Known packages that a person installs, from jetanvil.yaml. */
  manual?: readonly { name: string; module: string }[];
  /** The same from an earlier check. They count only while the project still uses them. */
  seen?: readonly { name: string; module: string }[];
  /** The program also sees the packages of the device. Without any list this is always the case, because the
   * system Python runs it then. */
  shared?: boolean;
  /** colcon builds the project, so its programs see what the system of the device has. */
  workspace?: boolean;
  /** The one that runtime.entry names is a Python node. It also gets the environment of the project. */
  node?: boolean;
  /** Names that the user left out. */
  without?: ReadonlySet<string>;
  step?: (text: string) => void;
  /** Root of the file system. Tests use a folder. */
  system?: string;
};

export async function checkFit(request: FitRequest): Promise<Fit> {
  const {
    root,
    python,
    others = [],
    index,
    inspect,
    declared = [],
    manual: saved = [],
    seen = [],
    without = new Set(),
    step = () => {},
    system = "/",
  } = request;
  step("Reading the project");
  const needs: ProjectNeeds = await projectNeeds(root, request.files, request.settings);
  const known = await rosModules({ system });
  const own = needs.imports.filter((item) => !isRosModule(item.module, known));
  const nodes = needs.imports.filter((item) => !own.includes(item));
  // Without ROS 2 on this computer nobody can tell a package of ROS from one of the user.
  const written = known.size ? nodes.filter((item) => !known.has(topOf(item.module))) : [];
  const usesRos: Omit<RosUse, "at" | "here" | "there"> & { at?: Place } = {
    names: [...new Set(nodes.filter((item) => !written.includes(item)).map((item) => topOf(item.module)))],
    own: [],
    lacks: {},
    python: [],
  };
  const node = nodes.find((item) => !item.optional);
  const list = needs.list;
  const manual = [
    ...saved,
    ...seen.filter(
      ({ name, module }) =>
        !saved.some((item) => item.name === name) &&
        (own.some((item) => topOf(item.module) === topOf(module)) ||
          !!list?.packages.some((item) => item.name === name)),
    ),
  ];
  if (python) step("Reading " + python.label);
  const names = [
    ...new Set([...(list?.packages ?? []), ...declared, ...manual].map((item) => normalizeName(item.name))),
  ];
  const installed = python
    ? await installedPackages(python, own, [...names, ...(node ? rosPython.map(({ name }) => name) : [])])
    : { packages: {} as Record<string, DesktopPackage>, modules: [] };
  const found = needs.native.libraries.length
    ? await locateLibraries(needs.native.libraries, { system })
    : [];

  step("Asking the device");
  const runtime = await inspect({
    imports: [],
    packages: [...new Set(found.flatMap((item) => item.packages))].slice(0, 256),
  });
  const [major = 2, minor = 17] = (runtime.glibc ?? "").split(".").map(Number);
  const target: PythonTarget = {
    python: runtime.python,
    machine: runtime.machine,
    glibc: [major || 2, minor],
  };
  const jetson = jetsonRelease(runtime.l4t);
  const environment = markerEnvironment(target);
  const desktop = markerEnvironment({
    ...target,
    python: (python?.version ?? "3.10") + ".0",
    machine: process.arch === "arm64" ? "aarch64" : "x86_64",
  });

  // What the project lists. Limits from a -c file apply to listed packages as well.
  const owners = new Map(installed.modules.map((item) => [item.module, item]));
  const wanted = new Map<string, WantedPackage>();
  const places = new Map<string, Place>();
  const usesGpu = (name: string) => {
    const item = installed.packages[name];
    return (
      !!item &&
      runtime.machine === "aarch64" &&
      (/\+cu\d/.test(item.version) ||
        !!cudaRelease(
          item.requires.flatMap((line) => parseRequirement(line) ?? []),
          desktop,
        ) ||
        (!!python?.gpu && name === "torch"))
    );
  };
  const want = (name: string, extras: string[] = [], specifiers: WantedPackage["specifiers"] = []) => {
    const old = wanted.get(name);
    const here = installed.packages[name]?.version;
    wanted.set(name, {
      name,
      extras: [...new Set([...(old?.extras ?? []), ...extras])],
      specifiers: [...(old?.specifiers ?? []), ...specifiers],
      ...(here !== undefined && { here }),
      ...(usesGpu(name) && { gpu: true }),
    });
  };
  const hand = new Set(manual.map((item) => item.name));
  for (const item of list?.packages ?? []) {
    if (without.has(item.name) || (item.marker && !matchesMarker(item.marker, environment))) continue;
    places.set(item.name, { path: item.path, line: item.line });
    if (hand.has(item.name)) continue;
    want(item.name, item.extras, item.specifiers);
  }
  for (const { name: raw, version } of declared) {
    const name = normalizeName(raw);
    if (wanted.has(name) || places.has(name) || hand.has(name) || without.has(name)) continue;
    want(name, [], parseSpecifiers(version ?? "") ?? []);
  }
  // Without a list the system Python runs the project, and the device answers for these below.
  const alone = !list && !declared.length;
  if (node && !alone && !request.workspace)
    for (const { name } of rosPython) {
      if (wanted.has(name) || places.has(name) || hand.has(name) || without.has(name)) continue;
      want(name);
      usesRos.python.push(name);
    }
  for (const item of list?.constraints ?? [])
    if (wanted.has(item.name) && (!item.marker || matchesMarker(item.marker, environment)))
      want(item.name, [], item.specifiers);

  // Imports without a listed package
  const listed = new Set([...names, ...(list?.elsewhere ?? []).flatMap((item) => item.name ?? [])]);
  const omitted = new Map<string, Fit["omitted"][number]>();
  const unknown: Fit["unknown"] = [];
  const copied: { module: string; at: ImportedModule }[] = [];
  for (const item of python ? own : []) {
    if (item.optional) continue;
    const owner = owners.get(item.module);
    const candidates = owner?.owners ?? [];
    if (candidates.some((name) => listed.has(name)) || [...listed].some((name) => covers(name, item.module)))
      continue;
    if (manual.some((entry) => topOf(entry.module) === topOf(item.module))) continue;
    const [name] = candidates;
    if (name === undefined) {
      if (owner?.path) copied.push({ module: topOf(item.module), at: item });
      else unknown.push({ module: item.module, path: item.path, line: item.line });
    } else if (!omitted.has(name)) {
      const version = installed.packages[name]?.version;
      omitted.set(name, {
        name,
        module: item.module,
        path: item.path,
        line: item.line,
        ...(version && { version }),
      });
    }
  }

  step("Looking for versions on PyPI");
  const plan = () =>
    planPackages({ index, target, wanted: [...wanted.values()], ...(jetson.gpu && { cuda: jetson.gpu }) });
  let result = await plan();
  // A package that comes along anyway needs no entry in the list, but it should keep the version of this computer.
  const brought = [...omitted.values()].filter(({ name }) => result.all.some((item) => item.name === name));
  if (brought.length) {
    for (const { name } of brought) {
      omitted.delete(name);
      want(name);
    }
    result = await plan();
  }

  const moduleOf = (name: string) =>
    own.find((item) => owners.get(item.module)?.owners.includes(name) || covers(name, item.module))?.module;
  const foreign = [
    ...manual.map((item) => ({ name: item.name, module: item.module })),
    ...result.packages
      .filter((item) => item.foreign)
      .map(({ name }) => ({ name, module: moduleOf(name) ?? name.replaceAll("-", "_") })),
    ...copied.map(({ module }) => ({ name: normalizeName(module), module })),
    // Imported, installed here and not on PyPI. The list could not help with it.
  ].filter(
    (item, at, all) => !without.has(item.name) && all.findIndex((other) => other.name === item.name) === at,
  );
  // Not in the chosen Python and not on PyPI, but another Python of this computer has it.
  for (const item of [...unknown]) {
    const module = topOf(item.module);
    const name = normalizeName(module);
    if (!others.some((other) => other.inventory.packages[name]) || (await index.files(name))) continue;
    unknown.splice(unknown.indexOf(item), 1);
    if (!foreign.some((other) => other.name === name) && !without.has(name)) foreign.push({ name, module });
  }
  const published = await Promise.all(
    [...omitted.keys()].map(async (name) => [name, !!(await index.files(name))] as const),
  );
  for (const [name, known] of published)
    if (!known) {
      foreign.push({ name, module: omitted.get(name)!.module });
      omitted.delete(name);
    }
  // The system Python runs a project without a list, so what the device has counts.
  const shared = alone || !!request.shared || !!request.workspace;
  const forRos =
    node && (alone || request.workspace) ? rosPython.filter(({ name }) => !omitted.has(name)) : [];
  const systemLacks: RosUse["lacks"][string] = [];
  const asked = [...foreign, ...(shared ? [...omitted.values(), ...unknown] : []), ...forRos].map((item) =>
    topOf(item.module),
  );
  const answers = asked.length
    ? (await inspect({ imports: [...new Set(asked)].slice(0, 64), packages: [] })).imports
    : [];
  if (shared)
    for (const item of [...omitted.values(), ...unknown]) {
      const answer = answers.find(({ name, status }) => name === topOf(item.module) && status === "ready");
      if (!answer) continue;
      if ("name" in item) item.present = answer.version === undefined ? {} : { version: answer.version };
      else unknown.splice(unknown.indexOf(item), 1);
    }
  for (const { name, module } of forRos) {
    if (answers.some((answer) => answer.name === module && answer.status === "ready")) continue;
    const { path, line } = node!;
    if (request.workspace && !request.node) {
      systemLacks.push({ name: module, path, line });
      continue;
    }
    // The environment of the project gets it already, by its own line or along with another package.
    if (wanted.has(name) || hand.has(name) || result.all.some((item) => item.name === name)) continue;
    const version = installed.packages[name]?.version;
    omitted.set(name, { name, module, path, line, ...(version && { version }) });
    usesRos.python.push(name);
  }
  if (unknown.length && others.length) {
    const modules = [...new Set(unknown.map((item) => topOf(item.module)))];
    const lacks = await inventories(
      others.map((other) => other.python),
      modules,
    );
    for (const item of unknown) {
      const holders = others.filter((_, i) => !lacks[i]!.absent.includes(topOf(item.module)));
      if (holders.length) item.others = holders.map(({ python: { label } }) => label);
    }
  }
  const sdks = await Promise.all(
    foreign.map(async ({ name, module }): Promise<HandInstalled> => {
      const answer = answers.find((item) => item.name === topOf(module));
      const holder =
        python && installed.packages[name]
          ? python
          : others.find((item) => item.inventory.packages[name])?.python;
      const here =
        installed.packages[name]?.version ??
        others.find((item) => item.inventory.packages[name])?.inventory.packages[name];
      const origin = installed.packages[name]?.origin;
      const library = holder && (await evidence(holder, name).catch(() => undefined));
      const use = own.find((item) => topOf(item.module) === topOf(module));
      const at = use ? { path: use.path, line: use.line } : places.get(name);
      return {
        name,
        module: topOf(module),
        ...(at && { at }),
        ...(here && { here }),
        ...(origin && { origin }),
        ...(library && { library }),
        status: answer?.status ?? "unknown",
        ...(answer?.version && { there: answer.version }),
        ...(answer?.error && { error: answer.error }),
      };
    }),
  );
  const offers = new Map(runtime.packages.map((item) => [item.name, item]));
  const libraries = await Promise.all(
    needs.native.libraries.map(async (library, i): Promise<FitLibrary | undefined> => {
      const place = found[i]!;
      if (place.included) return;
      if (place.ros) {
        if (!usesRos.names.includes(library.name)) usesRos.names.push(library.name);
        usesRos.at ??= { path: library.path, line: library.line };
        if (library.required) usesRos.required = true;
        return;
      }
      const row = {
        name: library.name,
        at: { path: library.path, line: library.line },
        required: library.required,
      };
      if (place.file) {
        const machine = await binaryMachine(place.file);
        return { ...row, file: place.file, ...(machine && { machine }) };
      }
      const name =
        place.packages.find((item) => offers.get(item)?.installed ?? offers.get(item)?.candidate) ??
        place.packages[0];
      const offer = name === undefined ? undefined : offers.get(name);
      const there = offer?.installed ?? offer?.candidate;
      // A library that the project only uses when it is there, and that is not here either
      if (!name && !library.required) return;
      return {
        ...row,
        ...(name && { package: name }),
        ...(place.version && { here: place.version }),
        ...(there && { there }),
        ...(offer?.installed && { installed: true as const }),
      };
    }),
  );
  for (const item of [...nodes].sort((a, b) => Number(a.optional) - Number(b.optional))) {
    usesRos.at ??= { path: item.path, line: item.line };
    if (!item.optional) usesRos.required = true;
  }
  for (const item of written) {
    const name = topOf(item.module);
    if (item.optional || usesRos.own.some((other) => other.name === name)) continue;
    const folder = await rosPackageSource(name, root);
    usesRos.own.push({ name, path: item.path, line: item.line, ...(folder && { folder }) });
  }
  const { at } = usesRos;
  const there = runtime.ros ?? {};
  const taken = nodes.filter((item) => !item.optional && !written.includes(item));
  for (const [name, modules] of Object.entries(there)) {
    const found = new Set(modules);
    const absent = new Map<string, Place>();
    for (const { module, path, line } of taken)
      if (!found.has(topOf(module)) && !absent.has(topOf(module))) absent.set(topOf(module), { path, line });
    usesRos.lacks[name] = [
      ...[...absent].map(([module, place]) => ({ name: module, ...place })),
      ...systemLacks,
    ];
  }
  const ros: RosUse | undefined = at && {
    ...usesRos,
    at,
    here: await rosDistributions({ system }),
    there: Object.keys(there).sort(),
  };
  // Keep this evidence separate from the SDK guesses shown in Check. A distribution
  // can expose several modules, and one module may come from multiple distributions.
  const importChecks: NonNullable<Fit["importChecks"]> = [];
  const planned = result.packages.filter((item) => !item.foreign);
  for (const { name } of planned) {
    const modules = new Set(
      own
        .filter(
          (item) =>
            !item.optional && (owners.get(item.module)?.owners.includes(name) || covers(name, item.module)),
        )
        .map((item) => item.module),
    );
    for (const module of modules) importChecks.push({ name, module });
  }
  return {
    device: {
      python: runtime.python,
      machine: runtime.machine,
      ...(jetson.jetpack && { jetpack: jetson.jetpack }),
      ...(jetson.cuda && { cuda: jetson.cuda }),
    },
    ...(list && { list: list.files }),
    // An environment of the project needs all of them. Without one, the page tells what the device has.
    omitted: [...omitted.values()].filter((item) => !without.has(item.name) && (alone || !item.present)),
    unknown: unknown.filter((item) => !without.has(item.module)),
    sdks,
    packages: planned,
    ...(importChecks.length && { importChecks }),
    extras: result.extras,
    count: result.all.length,
    downloadBytes: result.downloadBytes,
    ...(result.conflict && { conflict: result.conflict }),
    elsewhere: list?.elsewhere ?? [],
    unread: list?.unread ?? [],
    libraries: libraries.filter((item) => !!item),
    ...(runtime.aptUnavailable && { aptUnavailable: true as const }),
    binaries: needs.native.binaries.filter((item) => foreignMachine(item.machine, runtime.machine)),
    instructions: runtime.machine === "aarch64" ? needs.native.instructions : [],
    models: needs.models,
    ...(ros && { ros }),
    skipped: needs.skipped,
    ...(needs.visualization && { visualization: needs.visualization }),
  };
}
