import { withPythonLock, type PythonLockInput } from "@jetanvil/core";
import { maxFile } from "./artifacts.ts";
import { digest, fields } from "./jobs.ts";
import {
  checkFilePaths,
  destination,
  filePath,
  maxComparisonBytes,
  maxManifestBytes,
  maxProjectFiles,
  releaseNodes,
  validateReleaseMetadata,
  type ProjectFile,
  type ProjectTarget,
  type ReleaseMetadata,
} from "./project.ts";
import { validatePythonEnvironmentSpec } from "./python-environment.ts";

/** Absence means compare source only. An explicit source binding records that no Python lock is needed. */
export type DeploymentBinding =
  | { kind: "source" }
  | { kind: "unlocked" }
  | {
      kind: "locked";
      lockDigest: string;
      pythonEnvironment: PythonLockInput;
      /** Original lock source, omitted when the same source supplied the installed wheels. */
      lockSource?: PythonLockInput["source"];
    };

export type ReleaseSummary = {
  releaseId: string;
  number?: number;
  metadata?: ReleaseMetadata;
  stable?: true;
  createdAt: number;
  files: number;
  bytes: number;
  kind: DeploymentBinding["kind"] | "legacy";
  lockDigest?: string;
  pythonVersion?: string;
  packageCount?: number;
};
export type ProjectHistory = ProjectTarget & {
  current: string | null;
  releases: ReleaseSummary[];
  skipped: number;
};
export type ReleaseSelection = ProjectTarget & { expectedCurrent: string; releaseId: string };
export type ReleaseDiff = { path: string; kind: "added" | "removed" | "modified" | "mode" };
type ReleaseIdentity = ProjectTarget & {
  current: string;
  releaseId: string;
};
export type ReleaseFileComparison = ReleaseIdentity & {
  path: string;
  before: string | null;
  after: string | null;
};
export type VerifiedRelease = ReleaseIdentity & {
  files: ProjectFile[];
  binding: Exclude<DeploymentBinding, { kind: "unlocked" }>;
  /** Python programs that start with the environment of this release. Missing unless it has one for ROS 2. */
  nodes?: string[];
  /** Manifest changes from current to selected. Omitted if the baseline is unavailable. */
  diff?: ReleaseDiff[];
};

export const releaseMethods = ["project.history", "project.verify", "project.rollback"] as const;
export const releaseActions = ["project.stable", "project.delete", "project.compare"] as const;
export type ReleaseMethod = (typeof releaseMethods)[number];
export type ReleaseAction = (typeof releaseActions)[number];
type SelectionMethod = Exclude<ReleaseMethod, "project.history">;
const targetKeys = ["projectId", "environment", "directory"];
const count = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

export function deploymentBinding(target: ProjectTarget, value: unknown): DeploymentBinding {
  if (fields(value, ["kind"]) && (value.kind === "source" || value.kind === "unlocked"))
    return { kind: value.kind };
  if (
    !fields(value, ["kind", "lockDigest", "pythonEnvironment", "lockSource"]) ||
    value.kind !== "locked" ||
    !digest(value.lockDigest)
  )
    throw new Error("Invalid project deployment binding.");
  const spec = validatePythonEnvironmentSpec(value.pythonEnvironment);
  if (!spec.lock) throw new Error("Expected a locked Python environment for this release.");
  const pythonEnvironment = { ...spec, lock: spec.lock };
  let lockSource: PythonLockInput["source"] | undefined;
  if ("lockSource" in value) {
    if (
      (value.lockSource !== "pypi" && value.lockSource !== "wheelhouse") ||
      value.lockSource === spec.source
    )
      throw new Error("Invalid deployment lock source.");
    lockSource = value.lockSource;
  }
  // An offline install of PyPI-locked wheels keeps its wheelhouse prefix and original lock digest.
  const lock = withPythonLock(undefined, target.projectId, target.environment, {
    ...pythonEnvironment,
    source: lockSource ?? pythonEnvironment.source,
  });
  if (lock.python?.[target.environment]?.digest !== value.lockDigest)
    throw new Error("Python lock does not match this project and environment.");
  return {
    kind: "locked",
    pythonEnvironment,
    lockDigest: value.lockDigest,
    ...(lockSource && { lockSource }),
  };
}

function sameTarget(target: ProjectTarget, value: Record<string, unknown>) {
  return (
    value.projectId === target.projectId &&
    value.environment === target.environment &&
    value.directory === target.directory
  );
}

export function historyResult(target: ProjectTarget, value: unknown): ProjectHistory {
  const invalid = () => new Error("Unexpected SSH Runner project history response.");
  if (!fields(value, [...targetKeys, "current", "releases", "skipped"]) || !sameTarget(target, value))
    throw invalid();
  const { current, releases, skipped } = value;
  if (
    (current !== null && !digest(current)) ||
    !count(skipped, 0) ||
    !Array.isArray(releases) ||
    releases.length > 50
  )
    throw invalid();
  const ids = new Set<string>();
  const numbers = new Set<number>();
  const summaries: ReleaseSummary[] = [];
  let latest = 8_640_000_000_000_000; // Largest representable JavaScript date.
  for (const item of releases) {
    if (
      !fields(item, [
        "releaseId",
        "number",
        "metadata",
        "stable",
        "createdAt",
        "files",
        "bytes",
        "kind",
        "lockDigest",
        "pythonVersion",
        "packageCount",
      ])
    )
      throw invalid();
    const { releaseId, createdAt, files, bytes, kind, lockDigest, pythonVersion, packageCount } = item;
    if (
      !digest(releaseId) ||
      ids.has(releaseId) ||
      !count(createdAt, kind === "legacy" ? 0 : 1, latest) ||
      !count(files, 1, maxProjectFiles) ||
      !count(bytes, 0, files * maxFile) ||
      (kind !== "source" && kind !== "unlocked" && kind !== "legacy" && kind !== "locked")
    )
      throw invalid();
    const summary: ReleaseSummary = { releaseId, createdAt, files, bytes, kind };
    if ("number" in item) {
      if (!count(item.number, 1) || numbers.has(item.number)) throw invalid();
      numbers.add(item.number);
      summary.number = item.number;
    }
    if ("stable" in item) {
      if (item.stable !== true) throw invalid();
      summary.stable = true;
    }
    if ("metadata" in item) summary.metadata = validateReleaseMetadata(item.metadata);
    if (kind === "locked") {
      if (
        !digest(lockDigest) ||
        typeof pythonVersion !== "string" ||
        !/^3\.\d{1,3}\.\d{1,3}$/.test(pythonVersion) ||
        !count(packageCount, 1, 512)
      )
        throw invalid();
      summaries.push({ ...summary, lockDigest, pythonVersion, packageCount });
    } else {
      if ("lockDigest" in item || "pythonVersion" in item || "packageCount" in item) throw invalid();
      summaries.push(summary);
    }
    ids.add(releaseId);
    latest = createdAt;
  }
  // A damaged current manifest may be omitted from an otherwise useful recovery list.
  if (current && !ids.has(current) && !skipped) throw invalid();
  return { ...target, current, releases: summaries, skipped };
}

export function releaseSelection(
  method: SelectionMethod | ReleaseAction,
  input: ReleaseSelection,
): ReleaseSelection {
  const extras = method === "project.stable" ? ["stable"] : method === "project.compare" ? ["path"] : [];
  if (
    !fields(input, [...targetKeys, "expectedCurrent", "releaseId", ...extras]) ||
    !digest(input.expectedCurrent) ||
    !digest(input.releaseId) ||
    (method !== "project.verify" && method !== "project.stable" && input.releaseId === input.expectedCurrent)
  )
    throw new Error("Invalid release selection. Refresh deployment history.");
  return { ...destination(input), expectedCurrent: input.expectedCurrent, releaseId: input.releaseId };
}

function actionIdentity(request: ReleaseSelection, value: unknown, extra: string[]) {
  if (
    !fields(value, [...targetKeys, "current", "releaseId", ...extra]) ||
    !sameTarget(request, value) ||
    value.releaseId !== request.releaseId ||
    value.current !== request.expectedCurrent
  )
    throw new Error("Unexpected SSH Runner release identity. Refresh deployment history.");
  const identity = {
    ...destination(request),
    current: request.expectedCurrent,
    releaseId: request.releaseId,
  };
  return { identity, result: value };
}

export function stableResult(request: ReleaseSelection & { stable: boolean }, value: unknown) {
  const { identity, result } = actionIdentity(request, value, ["stable"]);
  if (result.stable !== request.stable) throw new Error("SSH Runner did not confirm the stable marker.");
  return { ...identity, stable: request.stable };
}

export function deleteResult(request: ReleaseSelection, value: unknown) {
  const { identity, result } = actionIdentity(request, value, ["deleted"]);
  if (result.deleted !== true) throw new Error("SSH Runner did not confirm release deletion.");
  return { ...identity, deleted: true as const };
}

export function comparisonResult(
  request: ReleaseSelection & { path: string },
  value: unknown,
): ReleaseFileComparison {
  const { identity, result } = actionIdentity(request, value, ["path", "before", "after"]);
  const text = (v: unknown): v is string | null =>
    v === null ||
    (typeof v === "string" &&
      v.isWellFormed() &&
      !v.includes("\0") &&
      Buffer.byteLength(v) <= maxComparisonBytes);
  if (
    result.path !== request.path ||
    !text(result.before) ||
    !text(result.after) ||
    result.before === result.after
  )
    throw new Error("Unexpected SSH Runner release file comparison.");
  return { ...identity, path: request.path, before: result.before, after: result.after };
}

function releaseDiff(files: ProjectFile[], value: unknown): ReleaseDiff[] {
  const invalid = () => new Error("Unexpected SSH Runner release diff.");
  if (!Array.isArray(value) || value.length > 2 * maxProjectFiles) throw invalid();
  const baseline = new Set(files.map((file) => file.path));
  const diff: ReleaseDiff[] = [];
  let previous = "";
  for (const entry of value) {
    if (!fields(entry, ["path", "kind"]) || typeof entry.path !== "string") throw invalid();
    const { path, kind } = entry;
    if (
      filePath(path) <= previous ||
      (kind !== "added" && kind !== "removed" && kind !== "modified" && kind !== "mode") ||
      baseline.has(path) === (kind === "removed")
    )
      throw invalid();
    if (kind === "removed") baseline.add(path);
    if (kind === "added") baseline.delete(path);
    previous = path;
    diff.push({ path, kind });
  }
  // The source and target may replace a file with a directory, so check each tree separately.
  if (!baseline.size || baseline.size > maxProjectFiles) throw invalid();
  checkFilePaths([...baseline].sort());
  return diff;
}

export function verifiedRelease(
  method: SelectionMethod,
  request: ReleaseSelection,
  value: unknown,
): VerifiedRelease {
  const invalid = () => new Error("Unexpected SSH Runner release verification response.");
  const { expectedCurrent, releaseId, ...target } = request;
  const current = method === "project.rollback" ? releaseId : expectedCurrent;
  if (
    !fields(value, [...targetKeys, "current", "releaseId", "files", "binding", "nodes", "diff"]) ||
    !sameTarget(target, value) ||
    value.releaseId !== releaseId ||
    value.current !== current ||
    !Array.isArray(value.files) ||
    !value.files.length ||
    value.files.length > maxProjectFiles
  )
    throw invalid();
  const binding = deploymentBinding(target, value.binding);
  if (binding.kind === "unlocked") throw invalid();
  const files: ProjectFile[] = [];
  for (const file of value.files) {
    if (
      !fields(file, ["path", "size", "sha256", "executable"]) ||
      typeof file.path !== "string" ||
      !count(file.size, 0, maxFile) ||
      !digest(file.sha256) ||
      typeof file.executable !== "boolean"
    )
      throw invalid();
    files.push({
      path: filePath(file.path),
      size: file.size,
      sha256: file.sha256,
      executable: file.executable,
    });
  }
  checkFilePaths(files.map((file) => file.path));
  if (Buffer.byteLength(JSON.stringify({ ...target, files, binding })) > maxManifestBytes) throw invalid();
  const executables = new Set(files.filter((file) => file.executable).map((file) => file.path));
  const nodes = releaseNodes(value, executables.size, executables);
  const verified = { ...target, current, releaseId, files, binding, ...(nodes && { nodes }) };
  if ("diff" in value) {
    if (method !== "project.verify" || current === releaseId) throw invalid();
    return { ...verified, diff: releaseDiff(files, value.diff) };
  }
  return verified;
}
