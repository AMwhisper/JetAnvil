/** Offline release compatibility is distinct from provider, ABI and file verification. */
import type { DeviceSlot, TargetV2 } from "@jetanvil/contracts";
import catalog from "../../../data/snapshots/jetpack.json" with { type: "json" };
import { compareDebianVersions, isDebianVersion, parseAptConstraints } from "./apt-version.ts";
import { freeze } from "./immutable.ts";
import { isolationPlan } from "./isolation.ts";
import { canonicalL4T } from "./jetpack-version.ts";
import { orinNanoModule, releaseEvidence, type Observation } from "./observation.ts";
import type { ExpandedEnvironment } from "./project-document.ts";

type Component = "cuda" | "tensorrt" | "cudnn";
type Dependency = Component | "jetpack" | "l4t";
type Status = "compatible" | "incompatible" | "unverified" | "offline";
type Member = { alias: string; environment: ExpandedEnvironment };
export interface JetPackRelease {
  jetpack: string;
  channel: "ga" | "dp";
  l4t: string;
  hardware: string[];
  ubuntu: string;
  components: Partial<Record<Component, string>>;
  source: string;
}

export interface JetPackCheck {
  alias: string;
  environment: string;
  phase: "target" | "build" | "deploy" | "run" | "verify";
  name: string;
  required: string;
  status: Status;
  stock?: string;
  observed?: string;
  message: string;
}

export interface JetPackReport {
  status: Status | "not-applicable";
  candidates: JetPackRelease[];
  checks: JetPackCheck[];
  diagnostics: string[];
  device?: {
    source: "simulated" | "observed";
    capturedAt: string;
    architecture: string;
    jetson?: Observation["jetson"];
    model?: string;
    os?: string;
    hardware?: string;
    jetpack?: string;
    l4t?: string;
    inferred: boolean;
    nominalMemoryMiB?: number;
    memoryMiB?: number;
    release?: JetPackRelease;
  };
}

// Imported at build time. This is deliberately not a set of Resolver offers.
export const jetPackReleases: readonly JetPackRelease[] = catalog.releases as JetPackRelease[];
freeze(jetPackReleases);
const ubuntu = (os?: string) => /^Ubuntu (\d+\.\d+)\b/i.exec(os ?? "")?.[1];

function inspect(raw: Observation, diagnostics: string[]) {
  const module = orinNanoModule(raw);
  const hardware = module?.hardwareRef.slice("hw:nvidia:".length);
  const { core, l4t, meta, explicit, conflict, bspConflict } = releaseEvidence(raw);
  const matches = jetPackReleases.filter((r) => r.l4t === l4t);
  const platform = matches.length === 1 ? matches[0] : undefined;
  const errors: string[] = [];
  const unknown: string[] = [];
  if (raw.architecture !== "arm64") errors.push("JetPack requires arm64. Found " + raw.architecture + ".");
  if (raw.mode !== "native") errors.push("Inspect the native Jetson host outside the container.");
  if (!module) unknown.push("The device tree does not identify an Orin Nano module.");
  if (conflict) errors.push("The reported JetPack version disagrees with nvidia-jetpack.");
  if (bspConflict) errors.push("The L4T release file disagrees with nvidia-l4t-core.");
  if (!core) unknown.push("The installed nvidia-l4t-core version is unavailable.");
  if (raw.inventory !== "complete") unknown.push("The installed package inventory is incomplete.");
  const packages = new Set<string>();
  for (const { packageName, architecture } of raw.installed) {
    if (packages.has(packageName) || (architecture !== raw.architecture && architecture !== "all")) {
      errors.push("The package inventory contains duplicate names or a foreign architecture.");
      break;
    }
    packages.add(packageName);
  }
  if (!platform) unknown.push("No unique Registry release for L4T " + (l4t ?? "unknown") + ".");
  if (platform && explicit && platform.jetpack !== explicit)
    errors.push("JetPack " + explicit + " and L4T " + l4t + " are not a stock Registry pair.");
  if (platform && hardware && !platform.hardware.includes(hardware))
    errors.push("The Registry does not list this module for the observed BSP.");
  const release = errors.length || !hardware ? undefined : platform;
  const observedUbuntu = ubuntu(raw.os);
  if (release && observedUbuntu && observedUbuntu !== release.ubuntu)
    unknown.push(
      "Observed Ubuntu " + observedUbuntu + " differs from the stock " + release.ubuntu + " release.",
    );
  const inferred = !!release && !explicit;
  diagnostics.push(...errors, ...unknown);
  if (inferred) diagnostics.push("JetPack inferred from L4T. This does not confirm SDK installation.");
  const device: NonNullable<JetPackReport["device"]> = {
    source: raw.deviceId === "local" ? "observed" : "simulated",
    capturedAt: raw.capturedAt,
    architecture: raw.architecture,
    ...(raw.jetson && { jetson: raw.jetson }),
    model: raw.model,
    os: raw.os,
    hardware,
    jetpack: explicit ?? release?.jetpack,
    l4t,
    inferred,
    memoryMiB: raw.memoryMiB,
    nominalMemoryMiB: module?.nominalMemoryMiB,
    release,
  };
  const status: Status = errors.length ? "incompatible" : unknown.length ? "unverified" : "compatible";
  return { device, status, versions: errors.length ? {} : runtimeVersions(raw, core, meta) };
}

// A toolkit meta-package, driver or development header does not establish that
// a runtime is installed. Multiple runtime lines do not identify the active one.
function runtimeVersions(raw: Observation, l4t?: string, jetpack?: string) {
  const values: Partial<Record<Dependency, string | undefined>> = { jetpack, l4t };
  const patterns: Record<Component, RegExp> = {
    cuda: /^cuda-cudart-(\d+)-(\d+)$/,
    tensorrt: /^libnvinfer(\d+)$/,
    cudnn: /^libcudnn(\d+)(?:-cuda-\d+)?$/,
  };
  for (const name of ["cuda", "tensorrt", "cudnn"] as const) {
    const evidence = new Set<string>();
    for (const pkg of raw.installed) {
      const match = patterns[name].exec(pkg.packageName);
      if (!match || pkg.architecture !== "arm64") continue;
      const line = /^(?:\d+:)?(\d+)\.(\d+)(?:[.+-]|$)/.exec(pkg.packageVersion);
      if (!line || line[1] !== match[1] || (match[2] && line[2] !== match[2])) {
        evidence.clear();
        break;
      }
      evidence.add(line[1] + "." + line[2]);
    }
    if (evidence.size === 1) values[name] = [...evidence][0];
  }
  return values;
}

function matchesTarget(row: JetPackRelease, target: TargetV2) {
  return (
    (!target.hardware || row.hardware.includes(target.hardware)) &&
    (!target.jetpack || row.jetpack === target.jetpack) &&
    (!target.l4t || row.l4t === canonicalL4T(target.l4t)) &&
    (!target.architecture || target.architecture === "arm64") &&
    (!target.os || target.os.toLowerCase() === "ubuntu") &&
    (!target.osVersion || row.ubuntu === target.osVersion) &&
    target.mode !== "container" &&
    row.channel === (target.channel ?? "ga")
  );
}

function label(t: TargetV2) {
  return [
    t.hardware,
    t.jetpack && "JetPack " + t.jetpack,
    (t.channel ?? "ga").toUpperCase(),
    t.l4t && "L4T " + t.l4t,
    t.architecture ?? "arm64",
    t.mode,
    t.os,
    t.osVersion,
    t.minMemoryMiB && "≥ " + t.minMemoryMiB + " MiB",
  ]
    .filter(Boolean)
    .join(" · ");
}

function targetCheck(
  target: TargetV2,
  device?: JetPackReport["device"],
): Pick<JetPackCheck, "status" | "message"> {
  if (!jetPackReleases.some((row) => matchesTarget(row, target)))
    return { status: "incompatible", message: "No stock release matches this target." };
  if (!device) return { status: "offline", message: "Check the selected SSH device." };
  if (
    device.architecture !== "arm64" ||
    (device.release && !matchesTarget(device.release, target)) ||
    (target.hardware && device.hardware && target.hardware !== device.hardware) ||
    (target.jetpack && device.jetpack && target.jetpack !== device.jetpack) ||
    (target.l4t && device.l4t && canonicalL4T(target.l4t) !== device.l4t)
  )
    return { status: "incompatible", message: "Device identity differs from the requested target." };
  if (!device.release) return { status: "unverified", message: "No confirmed device release." };
  if (target.minMemoryMiB) {
    const memory = device.nominalMemoryMiB ?? device.memoryMiB;
    if (memory === undefined) return { status: "unverified", message: "Unknown device memory." };
    if (memory < target.minMemoryMiB)
      return { status: "incompatible", message: "Device has " + memory + " MiB." };
  }
  if (target.os || target.osVersion) {
    const version = ubuntu(device.os);
    if (!version) return { status: "unverified", message: "Could not confirm Ubuntu release." };
    if (target.osVersion && version !== target.osVersion)
      return { status: "incompatible", message: "Found Ubuntu " + version + "." };
  }
  return { status: "compatible", message: "Device matches the selected release." };
}

// The catalog records major.minor compute lines, not exact Debian builds. Do
// not fill missing patch numbers with zero or accept arbitrary version syntax.
function predicate(name: Dependency, version?: string) {
  const clauses = parseAptConstraints(version);
  if (!clauses) return;
  const terms: { op: string; bound: string }[] = [];
  for (const clause of clauses) {
    const match = /^(<=|>=|<<|>>|=)(\d+(?:\.\d+){0,2})$/.exec(clause);
    if (!match || (name !== "jetpack" && name !== "l4t" && match[2]!.split(".").length > 2)) return;
    terms.push({ op: match[1]!, bound: name === "l4t" ? canonicalL4T(match[2]!) : match[2]! });
  }
  return (value: string) =>
    isDebianVersion(value) &&
    terms.every(({ op, bound }) => {
      const cmp = compareDebianVersions(value, bound);
      switch (op) {
        case "=":
          return cmp === 0;
        case "<=":
          return cmp <= 0;
        case ">=":
          return cmp >= 0;
        case "<<":
          return cmp < 0;
        case ">>":
          return cmp > 0;
        default:
          return false;
      }
    });
}

function requirements({ alias, environment }: Member) {
  const settings = environment.settings;
  const policy = isolationPlan(settings);
  const rows = [];
  for (const phase of ["build", "deploy", "run", "verify"] as const) {
    if (phase === "build" && settings.build?.location !== "target") continue;
    for (const item of settings.dependencies?.[phase] ?? []) {
      if (item.kind !== "sdk" && item.kind !== "library") continue;
      const name = item.name.trim().toLowerCase();
      if (name !== "cuda" && name !== "cudnn" && name !== "tensorrt" && name !== "l4t" && name !== "jetpack")
        continue;
      const isolated =
        policy.strategy === "container" || (item.kind === "library" && policy.native === "private");
      const component: Dependency = name;
      rows.push({
        alias,
        environment: environment.name,
        phase,
        name: component,
        required: item.version ?? "any",
        test: isolated ? undefined : predicate(component, item.version),
        isolated,
      });
    }
  }
  return rows;
}

function stockFor(release: JetPackRelease, name: Dependency) {
  return name === "jetpack" || name === "l4t" ? release[name] : release.components[name];
}

/** Target and SDK requirements are conjunctive, including those of non-selected
 * siblings in the active profile. Stock candidates never imply installation. */
export function checkJetPack(
  members: readonly Member[],
  observation?: Observation,
  target?: DeviceSlot["target"],
): JetPackReport {
  const dependencies = members.flatMap(requirements);
  const channel =
    target?.channel ??
    members.find((m) => m.environment.settings.target?.channel)?.environment.settings.target?.channel ??
    "ga";
  const targets = members.map(({ alias, environment }) => {
    const settings = environment.settings;
    const local = settings.target;
    const required: TargetV2 = { ...target, ...local, channel: local?.channel ?? channel };
    if (isolationPlan(settings).strategy === "container") required.mode = "container";
    if (target?.minMemoryMiB)
      required.minMemoryMiB = Math.max(required.minMemoryMiB ?? 0, target.minMemoryMiB);
    return { alias, environment: environment.name, required };
  });
  const declared = targets.map((t) => t.required);
  if (target) declared.push({ ...target, channel });
  const jetson =
    declared.some((t) => t.jetpack || t.l4t || t.hardware?.startsWith("jetson-")) ||
    dependencies.some((d) => d.name === "jetpack" || d.name === "l4t");
  if (!jetson && (!dependencies.length || declared.every((t) => t.architecture === "amd64")))
    return { status: "not-applicable", candidates: [], checks: [], diagnostics: [] };

  const diagnostics: string[] = [];
  const probe = observation && inspect(observation, diagnostics);
  const device = probe?.device;
  const checks: JetPackCheck[] = targets.map(({ alias, environment, required }) => {
    const result = targetCheck(required, device);
    if (probe && probe.status !== "compatible" && result.status !== "incompatible") {
      result.status = probe.status;
      result.message = diagnostics[0]!;
    }
    return { alias, environment, phase: "target", name: "target", required: label(required), ...result };
  });
  // One release can support different modules, but one device cannot be two modules.
  const hardware = new Set(declared.map((t) => t.hardware).filter(Boolean));
  const releases =
    hardware.size > 1 ? [] : jetPackReleases.filter((row) => declared.every((t) => matchesTarget(row, t)));
  let candidates = releases;
  for (const { test, isolated, ...item } of dependencies) {
    const { name } = item;
    const observed = isolated ? undefined : probe?.versions[name];
    const lines = new Set(releases.map((row) => stockFor(row, name)));
    const stock = device?.release
      ? stockFor(device.release, name)
      : lines.size === 1
        ? [...lines][0]
        : undefined;
    const row: JetPackCheck = { ...item, stock, observed, status: "unverified", message: "" };
    checks.push(row);
    if (!test) {
      row.message = isolated
        ? "Private runtime cannot be checked against host packages."
        : "Unsupported version syntax or precision.";
      continue;
    }
    const supported = (release: JetPackRelease) => {
      const line = stockFor(release, name);
      return line !== undefined && test(line);
    };
    candidates = candidates.filter(supported);
    if (observed) {
      row.status = test(observed) ? "compatible" : "incompatible";
      row.message =
        row.status === "incompatible"
          ? "Observed version is outside the requested range."
          : stock && stock !== observed
            ? "Observed version matches but differs from stock."
            : "Installed package version matches.";
    } else if (releases.length && !releases.some(supported)) {
      row.status = "incompatible";
      row.message = "No selected stock release satisfies this requirement.";
    } else if (!probe) {
      row.status = "offline";
      row.message = "Check installed packages on the device.";
    } else row.message = "Missing or ambiguous runtime package evidence.";
  }
  const statuses = new Set(checks.map((c) => c.status));
  if (probe) statuses.add(probe.status);
  if (!candidates.length) {
    diagnostics.push("No stock JetPack release satisfies the shared target and dependency constraints.");
    // JetPack supports independently upgraded compute stacks. Accept a
    // non-stock match only with installed evidence for every requirement.
    if (!releases.length || !probe || statuses.has("unverified")) statuses.add("incompatible");
  }
  const status = statuses.has("incompatible")
    ? "incompatible"
    : statuses.has("unverified")
      ? "unverified"
      : probe
        ? "compatible"
        : "offline";
  return { status, candidates, checks, diagnostics, device };
}
