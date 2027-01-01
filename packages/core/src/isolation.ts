/** Read-only analysis. Consistent constraints never establish that a package is installed. */
import type { EnvironmentPatchV2, PackageRequirement, Dependencies } from "@jetanvil/contracts";
import { createHash } from "node:crypto";
import { canonical } from "./registry.ts";
import { aptConstraintsCompatible, isAptPackageName, parseAptConstraints } from "./apt-version.ts";
import { canonicalL4T } from "./jetpack-version.ts";

export type EnvironmentRequest = {
  projectId: string;
  environment: string;
  settings: EnvironmentPatchV2;
  /** runtime.entry starts a Python node of ROS 2, judged by the sources of the project. */
  node?: boolean;
  /** Includes active installations from other workspaces on this device. */
  protected?: boolean;
};
type Requirement = PackageRequirement & {
  phase: keyof Dependencies;
  owner: string;
  protected: boolean;
  scope: "environment" | "device" | "build-host" | "overlay" | "container" | "private" | "system-site";
};
export type DependencyAssessment = {
  key: string;
  requirements: Requirement[];
  status: "Unresolved" | "Isolated" | "Needs review" | "Conflict" | "Blocked";
  reason: string;
  /** Only present on a well-formed APT group with compatible bounds. */
  aptConstraints?: string[];
};

export function isolationPlan(settings: EnvironmentPatchV2) {
  const { isolation, target, deployment } = settings;
  const container =
    target?.mode === "container" || isolation?.strategy === "container" || deployment?.mode === "container";
  const mode = isolation?.python?.mode;
  return {
    strategy: container ? ("container" as const) : ("native" as const),
    python: !mode || mode === "auto" ? ("isolated" as const) : mode,
    ros2: isolation?.ros2?.mode === "system" ? ("system" as const) : ("overlay" as const),
    native: isolation?.native?.mode === "private" ? ("private" as const) : ("shared" as const),
    allowSystemChanges: isolation?.system?.allowChanges ?? false,
  };
}

const pythonName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
/** setup.py of every ROS 2 package asks for them. They build the package, and a program imports none of them. */
const buildTools = new Set(["setuptools", "wheel", "pip"]);
export const needsPackages = (requirements: readonly string[]) =>
  requirements.some((item) => !buildTools.has(pythonName(item.split(/[<>=]/, 1)[0]!)));

/** The environment that a project asks for. ros2 is meant for a Python node, which needs the packages of its
 * project together with the ROS 2 of the system. Only such an environment changes how a node starts, so one that
 * was made for anything else, or by JetAnvil 0.2.58 and earlier, leaves it as it was. Registry locks record the
 * general policy above instead. */
export function pythonMode({ settings, node }: Pick<EnvironmentRequest, "settings" | "node">) {
  const mode = settings.isolation?.python?.mode ?? "auto";
  if (mode === "isolated" || mode === "system") return mode;
  const packages = (Object.values(settings.dependencies ?? {}) as PackageRequirement[][]).flat();
  const needed = needsPackages(packages.flatMap((item) => (item.kind === "python" ? item.name : [])));
  if (settings.runtime?.type === "ros2" && needed && (node || mode === "system-site")) return "ros2" as const;
  return mode === "auto" ? ("isolated" as const) : mode;
}

/** The modes of a Python lock that the project accepts. A ROS 2 project keeps a lock from before nodes had an
 * environment of their own, until somebody updates it. */
export function lockModes(request: Pick<EnvironmentRequest, "settings" | "node">) {
  const { isolation, runtime } = request.settings;
  const mode = isolation?.python?.mode ?? "auto";
  if (runtime?.type !== "ros2" || mode === "isolated" || mode === "system") return [pythonMode(request)];
  return ["ros2" as const, mode === "auto" ? ("isolated" as const) : mode];
}

function scope(
  policy: ReturnType<typeof isolationPlan>,
  python: ReturnType<typeof pythonMode>,
  kind: PackageRequirement["kind"],
): Requirement["scope"] {
  if (policy.strategy === "container") return "container";
  if (kind === "python")
    return python === "isolated" ? "environment" : python === "system" ? "device" : "system-site";
  if (kind === "ros2" && policy.ros2 === "overlay") return "overlay";
  if (kind === "library" && policy.native === "private") return "private";
  return "device";
}

// A deliberately conservative subset: numeric Python release bounds only.
// Markers, compatible releases, pre-releases and other ecosystems need their own solver.
type Bound = { parts: bigint[]; exclusive: boolean };
function compare(a: Bound, b: Bound) {
  for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
    const diff = (a.parts[i] ?? 0n) - (b.parts[i] ?? 0n);
    if (diff !== 0n) return diff < 0n ? -1 : 1;
  }
  return 0;
}
function overlap(requirements: Pick<Requirement, "kind" | "version">[]): "unknown" | "empty" | "possible" {
  let lower: Bound | undefined, upper: Bound | undefined;
  let unknown = false;
  for (const item of requirements) {
    if (!item.version) continue;
    if (item.kind !== "python") {
      unknown = true;
      continue;
    }
    for (const term of item.version.split(",")) {
      const m = /^\s*(<=|>=|==|<|>)\s*(\d+(?:\.\d+)*)\s*$/.exec(term);
      if (!m) {
        unknown = true;
        continue;
      }
      const op = m[1]!;
      const value = { parts: m[2]!.split(".").map(BigInt), exclusive: op.length === 1 };
      if (
        op[0] !== "<" &&
        (!lower || compare(lower, value) < 0 || (compare(lower, value) === 0 && value.exclusive))
      )
        lower = value;
      if (
        op[0] !== ">" &&
        (!upper || compare(upper, value) > 0 || (compare(upper, value) === 0 && value.exclusive))
      )
        upper = value;
    }
  }
  if (
    lower &&
    upper &&
    (compare(lower, upper) > 0 || (compare(lower, upper) === 0 && (lower.exclusive || upper.exclusive)))
  )
    return "empty";
  return unknown ? "unknown" : "possible";
}

/** Reuse the declaration comparator for numeric releases. pip checks other PEP 440 forms. */
export function conflictsWithPythonVersion(bounds: string, version: string) {
  return (
    overlap([
      { kind: "python", version: bounds },
      { kind: "python", version: "==" + version.split("+", 1)[0] },
    ]) === "empty"
  );
}

function assessApt(key: string, requirements: Requirement[]): DependencyAssessment {
  const row = { key, requirements };
  const review = (reason: string): DependencyAssessment => ({ ...row, status: "Needs review", reason });
  const constraints = new Set<string>();
  for (const item of requirements) {
    if (!isAptPackageName(item.name))
      return review("Invalid APT package name. Use a native package name without flags or suffixes.");
    if (item.scope === "container")
      return review("Container APT dependencies require a separate image. Host changes are unavailable.");
    const terms = parseAptConstraints(item.version);
    if (!terms)
      return review(
        "Unsupported Debian version. Use a version or comma-separated =, >=, <=, >> or << bounds.",
      );
    for (const term of terms) constraints.add(term);
    if (constraints.size > 32) return review("Select at most 32 distinct bounds per APT package.");
  }
  const aptConstraints = [...constraints].sort();
  const host = requirements[0]!.scope === "build-host";
  return aptConstraintsCompatible(aptConstraints)
    ? {
        ...row,
        status: "Unresolved",
        aptConstraints,
        reason: host
          ? "Check this build dependency on the extension host."
          : "Check installed versions and candidates on the SSH host.",
      }
    : {
        ...row,
        status: "Blocked",
        reason: host
          ? "Conflicting APT versions on the build host."
          : "Conflicting APT versions on the shared device. Review the listed projects.",
      };
}

/** Evaluate all selected and protected environments together. Do not upgrade a shared package to repair one request. */
export function analyzeDependencies(requests: readonly EnvironmentRequest[]): DependencyAssessment[] {
  const rows = new Map<string, Requirement[]>();
  const result: DependencyAssessment[] = [];
  const targets = new Map<string, Map<string, string[]>>();
  for (const request of requests) {
    const owner = request.projectId + "/" + request.environment;
    const plan = isolationPlan(request.settings);
    const python = pythonMode(request);
    for (const key of ["hardware", "architecture", "jetpack", "l4t", "channel"] as const) {
      const raw = request.settings.target?.[key];
      if (!raw) continue;
      const value = key === "l4t" ? canonicalL4T(raw) : raw;
      const byValue = targets.get(key) ?? new Map<string, string[]>();
      byValue.set(value, [...(byValue.get(value) ?? []), owner]);
      targets.set(key, byValue);
    }
    for (const phase of ["build", "deploy", "run", "verify"] as const) {
      for (const item of request.settings.dependencies?.[phase] ?? []) {
        const normalized = item.kind === "python" ? pythonName(item.name) : item.name;
        // A local build and the SSH deployment can have different package universes.
        const buildHost = item.kind === "apt" && phase === "build" && request.settings.build?.location !== "target";
        const key = (buildHost ? "build:" : "") + item.kind + ":" + normalized;
        const group = rows.get(key) ?? [];
        group.push({
          ...item,
          phase,
          owner,
          scope: buildHost ? "build-host" : scope(plan, python, item.kind),
          protected: !!request.protected,
        });
        rows.set(key, group);
      }
    }
  }
  for (const [key, values] of targets) {
    if (values.size > 1)
      result.push({
        key: "platform:" + key,
        status: "Blocked",
        requirements: [],
        reason:
          "Incompatible device targets. " +
          [...values].map(([v, ids]) => v + " (" + ids.join(", ") + ")").join(" vs "),
      });
  }
  for (const [key, requirements] of [...rows].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (requirements[0]!.kind === "apt") {
      result.push(assessApt(key, requirements));
      continue;
    }
    const overall = overlap(requirements);
    const scopes = Map.groupBy(requirements, (r) => (r.scope === "device" ? "device" : r.owner));
    const collisions = [...scopes.values()].filter((items) => overlap(items) === "empty");
    const report = (status: DependencyAssessment["status"], reason: string) =>
      result.push({ key, requirements, status, reason });
    if (collisions.length) {
      const shared = collisions.some((items) => items.some((i) => i.scope === "device" || i.protected));
      report(
        shared ? "Blocked" : "Conflict",
        shared
          ? "Shared constraints conflict. Preserve installed environments."
          : "Incompatible constraints inside one environment.",
      );
    } else if (requirements.some((x) => x.scope === "system-site")) {
      report("Needs review", "Check system packages, binary compatibility and actual import paths.");
    } else if (overall === "unknown") {
      report("Needs review", "Version comparison requires ecosystem-specific evidence.");
    } else if (overall === "empty") {
      report(
        "Isolated",
        "Disjoint Python requirements use separate environments. Package availability remains unverified.",
      );
    } else {
      report("Unresolved", "No contradiction detected. Package availability and ABI still require evidence.");
    }
  }
  return result;
}

/** Inputs are scoped to this resolution, never the entire workspace, source tree or device inventory. */
export type EnvironmentEvidence = {
  resolutionDigest: string;
  interpreter?: { identity: string; abi: string };
  sharedLibraries: Record<string, string>;
  interfaces: Record<string, string>;
  builderVersion: string;
};
export function environmentFingerprint(input: EnvironmentEvidence) {
  const { resolutionDigest, interpreter, sharedLibraries, interfaces, builderVersion } = input;
  return createHash("sha256")
    .update(
      canonical({
        recipe: "jetanvil/environment/v1",
        resolutionDigest,
        interpreter: interpreter ?? null,
        sharedLibraries,
        interfaces,
        builderVersion,
      }),
    )
    .digest("hex");
}

export interface ReleaseRevision {
  releaseId: string;
  projectId: string;
  environment: string;
  deviceId: string;
  source: "simulated" | "observed";
  environmentFingerprint: string;
  /** Identifies the verified source, configuration, resources and lock partition. */
  manifestDigest: string;
}
export interface RevisionCheck {
  active: ReleaseRevision;
  candidate: ReleaseRevision;
  runningReleaseId?: string;
  verifiedManifestDigest?: string;
  observedEnvironmentFingerprint?: string;
  sharedState: "compatible" | "conflict" | "unknown";
  data: "compatible" | "irreversible" | "unknown";
  freeBytes?: number;
  additionalBytes?: number;
}
/** Preview only. Require current evidence, including for a previously healthy fallback. */
export function planRevision(operation: "update" | "rollback", check: RevisionCheck) {
  const { candidate, active } = check;
  const blocked: string[] = [],
    review: string[] = [];
  if (
    ["projectId", "environment", "deviceId", "source"].some(
      (k) => active[k as keyof ReleaseRevision] !== candidate[k as keyof ReleaseRevision],
    )
  )
    blocked.push("Different deployment identity or evidence source");
  if (
    active.releaseId === candidate.releaseId &&
    (active.manifestDigest !== candidate.manifestDigest ||
      active.environmentFingerprint !== candidate.environmentFingerprint)
  )
    blocked.push("Release identity reused with different content");
  if (check.data === "irreversible") blocked.push("Incompatible persistent data");
  if (check.sharedState === "conflict")
    blocked.push("Shared dependencies or interfaces would change incompatibly");
  if (check.sharedState === "unknown" || check.data === "unknown")
    review.push("Recheck shared dependencies and persistent data");
  for (const [actual, expected, label] of [
    [check.verifiedManifestDigest, candidate.manifestDigest, "Release manifest"],
    [check.observedEnvironmentFingerprint, candidate.environmentFingerprint, "Environment evidence"],
  ] as const) {
    if (actual === undefined) review.push(label + " required");
    else if (actual !== expected) blocked.push(label + " changed");
  }
  if (operation === "update") {
    const { freeBytes, additionalBytes } = check;
    if (freeBytes === undefined || additionalBytes === undefined)
      review.push("Check peak storage before preparing");
    else if (
      ![freeBytes, additionalBytes].every((v) => Number.isSafeInteger(v) && v >= 0) ||
      freeBytes < additionalBytes
    )
      blocked.push("Insufficient or invalid available storage");
  }
  return {
    operation,
    status: blocked.length ? "Blocked" : review.length ? "Needs review" : "Ready",
    reasons: [...blocked, ...review],
    retain: active.releaseId,
    candidate: candidate.releaseId,
    environmentAction:
      active.environmentFingerprint === candidate.environmentFingerprint
        ? "Verify and reuse"
        : operation === "update"
          ? "Prepare alongside active"
          : "Verify retained",
    restartRequired: !!check.runningReleaseId && check.runningReleaseId !== candidate.releaseId,
  };
}
