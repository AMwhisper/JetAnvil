/** Finds the packages that another computer would install. Only published file names and metadata are read,
 * so the answer needs no download, no installation and no Python. */
import {
  compareVersions,
  fileVersion,
  fitsTarget,
  isPrerelease,
  markerEnvironment,
  matchesMarker,
  parseRequirement,
  parseSpecifiers,
  parseVersion,
  publicVersion,
  satisfies,
  type PythonRequirement,
  type PythonTarget,
  type PythonVersion,
  type Specifier,
} from "./python-release.ts";

export type PythonFile = {
  filename: string;
  url: string;
  size?: number;
  requiresPython?: string;
  yanked?: boolean;
};
export interface PythonIndex {
  /** Published files of one project. Undefined when the index does not know the name. */
  files(name: string): Promise<readonly PythonFile[] | undefined>;
  /** The Requires-Dist lines of one wheel. */
  requires(file: PythonFile): Promise<readonly string[]>;
}
type Release = { version: PythonVersion; wheel?: PythonFile; source: boolean; yanked: boolean };

/** Newest first. A release without a wheel exists, but not ready-made for this target. */
export function targetReleases(files: readonly PythonFile[], target: PythonTarget): Release[] {
  const python = parseVersion(target.python)!;
  const releases = new Map<string, Release>();
  for (const file of files) {
    const version = fileVersion(file.filename);
    if (!version) continue;
    const { text: _, ...parts } = version;
    const key = JSON.stringify({ ...parts, release: version.release.join(".").replace(/(?:\.0)+$/, "") });
    const release = releases.get(key) ?? { version, source: false, yanked: true };
    releases.set(key, release);
    if (!file.yanked) release.yanked = false;
    const bounds = parseSpecifiers(file.requiresPython ?? "");
    if (bounds && !satisfies(python, bounds)) continue;
    if (!file.filename.endsWith(".whl")) release.source = true;
    else if (!release.wheel && fitsTarget(file.filename, target)) release.wheel = file;
  }
  return [...releases.values()].sort((a, b) => compareVersions(b.version, a.version));
}

const text = (specifiers: readonly Specifier[]) =>
  specifiers.map((s) => s.op + s.version.text + (s.prefix ? ".*" : "")).join(",");

/** Reads every project and file at most once, also when several questions run at the same time. */
class Source {
  readonly environment: Record<string, string>;
  readonly #index: PythonIndex;
  readonly #target: PythonTarget;
  readonly #releases = new Map<string, Promise<Release[] | undefined>>();
  readonly #requires = new Map<PythonFile, Promise<PythonRequirement[]>>();

  constructor(index: PythonIndex, target: PythonTarget) {
    this.#index = index;
    this.#target = target;
    this.environment = markerEnvironment(target);
  }
  releases(name: string) {
    let result = this.#releases.get(name);
    if (!result) {
      result = this.#index.files(name).then((files) => files && targetReleases(files, this.#target));
      result.catch(() => {});
      this.#releases.set(name, result);
    }
    return result;
  }
  requires(file: PythonFile) {
    let result = this.#requires.get(file);
    if (!result) {
      result = this.#index
        .requires(file)
        .then((lines) => lines.flatMap((line) => parseRequirement(line) ?? []));
      result.catch(() => {});
      this.#requires.set(file, result);
    }
    return result;
  }
}

type Root = Pick<PythonRequirement, "name" | "extras" | "specifiers"> & { prefer?: PythonVersion };
type Need = { by: string; specifiers: readonly Specifier[] };
type Choice = { version: PythonVersion; file: PythonFile; requires: PythonRequirement[] };
type Failure = { text: string };
const top = "the project";

/** Depth-first search that returns straight to the decision that caused a conflict. */
async function solve(source: Source, roots: readonly Root[]) {
  const needs = new Map<string, Need[]>();
  const chosen = new Map<string, Choice>();
  const prefer = new Map(roots.map((root) => [root.name, root.prefer]));
  let budget = 1500;
  let failure: Failure | undefined;

  const candidates = async (name: string) => {
    const list = needs.get(name)!;
    const releases = await source.releases(name);
    const bounds = list.flatMap((need) => need.specifiers);
    const exact = bounds.some((s) => s.op === "==" && !s.prefix);
    const usable = (releases ?? []).filter(
      (r) => r.wheel && (exact || !r.yanked) && satisfies(r.version, bounds),
    );
    const early = bounds.some((s) => isPrerelease(s.version)) || usable.every((r) => isPrerelease(r.version));
    const first = prefer.get(name);
    return usable
      .filter((r) => early || !isPrerelease(r.version))
      .sort((a, b) =>
        first ? Number(!compareVersions(b.version, first)) - Number(!compareVersions(a.version, first)) : 0,
      );
  };
  const need = (requirement: Pick<Root, "name" | "extras" | "specifiers">, by: string, log: string[]) => {
    const add = (key: string, specifiers: readonly Specifier[]) => {
      const list = needs.get(key);
      if (list) list.push({ by, specifiers });
      else needs.set(key, [{ by, specifiers }]);
      log.push(key);
      return !list;
    };
    const { name } = requirement;
    if (add(name, requirement.specifiers))
      // Ask for the likely answer now, while other packages are still being decided.
      void candidates(name)
        .then(([first]) => first && source.requires(first.wheel!))
        .catch(() => {});
    for (const extra of requirement.extras) add(name + "[" + extra + "]", []);
  };
  const next = () => {
    let first: string | undefined;
    for (const [key, list] of needs) {
      if (chosen.has(key)) continue;
      const base = key.split("[", 1)[0]!;
      if (base !== key && !chosen.has(base)) continue;
      if (base !== key || list.some((n) => n.specifiers.some((s) => s.op === "==" && !s.prefix))) return key;
      first ??= key;
    }
    return first;
  };
  const visit = async (): Promise<true | Set<string>> => {
    const key = next();
    if (!key) return true;
    const [name, extra] = key.split(/[[\]]/) as [string, string | undefined];
    const blame = new Set(needs.get(key)!.map((n) => n.by));
    const base = extra === undefined ? undefined : chosen.get(name)!;
    if (base) blame.add(name);
    const options = base ? [{ version: base.version, wheel: base.file }] : await candidates(name);
    if (!options.length)
      failure ??= {
        text:
          (await source.releases(name)) === undefined
            ? name + " is not on PyPI. It is needed by " + [...blame].join(" and ") + "."
            : "No version of " +
              name +
              " for this device fits " +
              needs
                .get(key)!
                .map((n) => n.by + (n.specifiers.length ? " (" + text(n.specifiers) + ")" : ""))
                .join(" and ") +
              ".",
      };
    for (const { version, wheel } of options) {
      if (--budget < 0) throw Error("Too many combinations of package versions.");
      const all = await source.requires(wheel!);
      const requires = all.filter(({ marker }) =>
        !marker
          ? extra === undefined
          : matchesMarker(marker, source.environment, extra ?? "") &&
            // What the package needs anyway is already part of the package itself.
            (extra === undefined || !matchesMarker(marker, source.environment)),
      );
      const clash = requires.find((r) => {
        const other = chosen.get(r.name);
        return other && !satisfies(other.version, r.specifiers);
      });
      if (clash) {
        const other = chosen.get(clash.name)!;
        failure ??= {
          text: `${name} ${version.text} needs ${clash.name} ${text(clash.specifiers)}, not ${other.version.text}.`,
        };
        blame.add(clash.name);
        continue;
      }
      const log: string[] = [];
      chosen.set(key, { version, file: wheel!, requires });
      for (const requirement of requires) need(requirement, name, log);
      const result = await visit();
      if (result === true) return true;
      chosen.delete(key);
      for (const added of log.reverse()) {
        const list = needs.get(added)!;
        list.pop();
        if (!list.length) needs.delete(added);
      }
      // Another version of this package cannot help when it had no part in the conflict.
      if (!result.has(key) && !result.has(name)) return result;
      for (const item of result) if (item !== key && item !== name) blame.add(item);
    }
    return blame;
  };
  for (const root of roots) need(root, top, []);
  return (await visit()) === true ? { chosen } : { failure: failure!.text };
}

/** The CUDA release that a package brings along. Empty when it does not say which one. */
export function cudaRelease(requirements: readonly PythonRequirement[], environment: Record<string, string>) {
  let found: number[] | undefined;
  for (const { name, marker, specifiers } of requirements) {
    if (marker && !matchesMarker(marker, environment)) continue;
    if (name === "cuda-toolkit") return specifiers[0]?.version.release.slice(0, 2) ?? [];
    const suffix = /^nvidia-.*-cu(\d\d)$/.exec(name);
    if (suffix) return [Number(suffix[1])];
    if (/^(?:nvidia-(?:cublas|cudnn|cusparse|cusolver|nccl)|cuda-bindings)$/.test(name)) found ??= [];
  }
  return found;
}

export type WantedPackage = Pick<PythonRequirement, "name" | "extras" | "specifiers"> & {
  /** The version that works on this computer. */
  here?: string;
  /** The copy on this computer uses an NVIDIA GPU. */
  gpu?: boolean;
};
export type PlanReason =
  | { kind: "gpu"; version: string }
  /** The device would use the CPU, because nothing newer brings a matching CUDA. */
  | { kind: "cpu" }
  | { kind: "source"; version: string }
  | { kind: "platform"; version: string }
  | { kind: "unpublished"; version: string }
  | { kind: "needs"; name: string; version: string };
export type PlannedPackage = {
  name: string;
  here?: string;
  /** Missing when nothing on PyPI can be used. */
  there?: string;
  why?: PlanReason;
  /** The index does not know this package, or only another one with the same name. */
  foreign?: boolean;
};
export type PackagePlan = {
  packages: PlannedPackage[];
  /** Everything that would be installed, with the packages that others need. */
  all: { name: string; version: string }[];
  /** Packages behind extras such as uvicorn[standard]. */
  extras: { name: string; version: string }[];
  downloadBytes: number;
  conflict?: string;
};

const equal = (a: PythonVersion, b: PythonVersion) => !compareVersions(publicVersion(a), publicVersion(b));
const major = (version: PythonVersion) => version.release[0]!;

function choose(
  releases: Release[],
  wanted: WantedPackage,
): { release?: Release; why?: PlanReason; foreign?: true } {
  const { specifiers } = wanted;
  const exact = specifiers.find((s) => s.op === "==" && !s.prefix);
  const here = wanted.here === undefined ? undefined : parseVersion(wanted.here);
  const wish = exact?.version ?? (here && satisfies(here, specifiers) ? here : undefined);
  const bounds = specifiers.filter((s) => s !== exact);
  const usable = releases.filter(
    (r) => r.wheel && !r.yanked && !isPrerelease(r.version) && satisfies(r.version, bounds),
  );
  if (!wish) return { release: usable[0] };
  const found = releases.find((r) => equal(r.version, wish));
  if (found?.wheel) return { release: found };
  const version = publicVersion(wish).text;
  if (!found && !isPrerelease(wish)) {
    // conda calls OpenCV 4.10.0 what PyPI calls 4.10.0.84. Nothing close means another package of this name.
    const near = [wish.release.length, 2].flatMap((length) =>
      releases.filter((r) =>
        wish.release.slice(0, length).every((part, i) => part === (r.version.release[i] ?? 0)),
      ),
    );
    if (!near.length) return { foreign: true };
    const release = near.find((r) => r.wheel && !r.yanked && !isPrerelease(r.version));
    if (release) return { release, why: { kind: "unpublished", version } };
  }
  // Stay in the same major version if possible, then take the smallest step.
  const newer = usable.filter((r) => compareVersions(r.version, wish) > 0);
  const step = Math.min(...newer.map((r) => major(r.version)));
  return {
    release: newer.find((r) => major(r.version) === step) ?? usable[0],
    why: { kind: found?.source ? "source" : "platform", version },
  };
}

export async function planPackages({
  index,
  target,
  wanted,
  cuda,
}: {
  index: PythonIndex;
  target: PythonTarget;
  wanted: readonly WantedPackage[];
  /** CUDA of the device, when packages from PyPI can use its GPU. */
  cuda?: readonly [major: number, minor: number];
}): Promise<PackagePlan> {
  const source = new Source(index, target);
  const picks = await Promise.all(
    wanted.map(async (item) => {
      const releases = await source.releases(item.name);
      if (!releases) return { item, foreign: true as const };
      const pick = choose(releases, item);
      const { release } = pick;
      if (!item.gpu || !release?.wheel) return { item, ...pick };
      const suits = async (candidate: Release) => {
        const parts = cudaRelease(await source.requires(candidate.wheel!), source.environment);
        return !!parts && !!cuda && (parts[0] ?? cuda[0]) === cuda[0] && (parts[1] ?? 0) <= cuda[1];
      };
      if (await suits(release)) return { item, ...pick };
      const newer = releases.filter(
        (r) =>
          r.wheel && !r.yanked && !isPrerelease(r.version) && compareVersions(r.version, release.version) > 0,
      );
      for (const candidate of cuda ? newer.slice(0, 12) : [])
        if (await suits(candidate))
          return { item, release: candidate, why: { kind: "gpu" as const, version: release.version.text } };
      return { item, release, why: { kind: "cpu" as const } };
    }),
  );
  const usable = picks.flatMap(({ item, release, why }) => (release?.wheel ? [{ item, release, why }] : []));
  // A package that had to change leads, so that the others follow it and not the other way round.
  usable.sort((a, b) => Number(!!b.why && b.why.kind !== "cpu") - Number(!!a.why && a.why.kind !== "cpu"));
  const roots = (loose: boolean) =>
    usable.map(({ item, release, why }): Root => {
      const pinned = item.specifiers.some((s) => s.op === "==" && !s.prefix);
      const kept = satisfies(release.version, item.specifiers);
      const hold: Specifier[] = [{ op: "==", version: release.version, prefix: false }];
      return {
        name: item.name,
        extras: item.extras,
        prefer: release.version,
        specifiers: why && why.kind !== "cpu" ? hold : pinned && loose ? [] : kept ? item.specifiers : hold,
      };
    });
  let result = await solve(source, roots(false));
  if (!result.chosen) {
    const second = await solve(source, roots(true));
    if (second.chosen) result = second;
  }
  const { chosen } = result;
  const packages = await Promise.all(
    picks.map(async ({ item, release, why, foreign }): Promise<PlannedPackage> => {
      const row = { name: item.name, ...(item.here !== undefined && { here: item.here }) };
      if (foreign) return { ...row, foreign };
      const there = chosen?.get(item.name)?.version ?? release?.version;
      if (!there) return { ...row, ...(why && { why }) };
      if (!release || equal(there, release.version))
        return { ...row, there: there.text, ...(why && { why }) };
      // Name the package that ruled the first choice out.
      const own = (await source.requires(release.wheel!)).find((r) => {
        const other = chosen!.get(r.name);
        return (
          other &&
          (!r.marker || matchesMarker(r.marker, source.environment)) &&
          !satisfies(other.version, r.specifiers)
        );
      });
      const by =
        own?.name ??
        [...chosen!].find(([, c]) =>
          c.requires.some((r) => r.name === item.name && !satisfies(release.version, r.specifiers)),
        )?.[0];
      const other = by && chosen!.get(by);
      return {
        ...row,
        there: there.text,
        ...(other && { why: { kind: "needs", name: by.split("[", 1)[0]!, version: other.version.text } }),
      };
    }),
  );
  const direct = new Set(wanted.map((item) => item.name));
  const plain = [...(chosen ?? [])].filter(([key]) => !key.includes("["));
  const behind = new Set(
    [...(chosen ?? [])].flatMap(([key, c]) =>
      key.includes("[") && direct.has(key.split("[", 1)[0]!) ? c.requires.map((r) => r.name) : [],
    ),
  );
  const list = plain.map(([name, { version }]) => ({ name, version: version.text }));
  return {
    packages,
    all: list,
    extras: list.filter(({ name }) => behind.has(name) && !direct.has(name)),
    downloadBytes: plain.reduce((sum, [, { file }]) => sum + (file.size ?? 0), 0),
    ...(result.failure && { conflict: result.failure }),
  };
}
