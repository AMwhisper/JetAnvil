import { createHash } from "node:crypto";
import { digest, fields } from "./jobs.ts";
import { projectIdentity } from "./project.ts";

export type PythonPackageLock = {
  pythonVersion: string;
  platform: string;
  packages: { name: string; version: string; sha256: string }[];
};
export type PythonEnvironmentResolution = { projectId: string; environment: string; lock: PythonPackageLock };
export type PythonEnvironmentSpec = {
  /** ros2 is for the Python nodes of a ROS 2 project. Nothing else starts with it. */
  mode: "isolated" | "system-site" | "ros2";
  source: "wheelhouse" | "pypi";
  requirements: string[];
  lock?: PythonPackageLock;
};
export type PythonEnvironmentRequest = PythonEnvironmentSpec & { projectId: string; environment: string };
export type PythonEnvironmentResult = {
  projectId: string;
  environment: string;
  fingerprint: string;
  directory: string;
  pythonVersion: string;
  status: "ready" | "missing" | "changed";
  packages: { name: string; version: string }[];
  reused: boolean;
};

const specFields = ["mode", "source", "requirements", "lock"];
const packageName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pythonRelease = /^3\.\d{1,3}\.\d{1,3}$/;
// Accept only canonical names with optional comma-separated numeric bounds, never pip flags or URLs.
const requirement =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:(?:<=|>=|==|<|>)[0-9]+(?:\.[0-9]+)*(?:,(?:<=|>=|==|<|>)[0-9]+(?:\.[0-9]+)*)*)?$/;

export function validatePythonEnvironmentSpec(input: unknown): PythonEnvironmentSpec {
  if (!fields(input, specFields)) throw new Error("Invalid Python environment settings.");
  const { mode, source, requirements } = input;
  if (mode !== "isolated" && mode !== "system-site" && mode !== "ros2")
    throw new Error("Invalid Python environment mode.");
  if (source !== "wheelhouse" && source !== "pypi") throw new Error("Invalid Python package source.");
  if (!Array.isArray(requirements) || !requirements.length || requirements.length > 128)
    throw new Error("Expected 1–128 Python requirements.");
  const copy = [...requirements];
  if (!copy.every((item) => typeof item === "string" && item.length <= 256 && requirement.test(item)))
    throw new Error("Expected canonical Python package names with optional numeric version constraints.");
  return {
    mode,
    source,
    requirements: copy,
    ...("lock" in input && { lock: validatePythonPackageLock(input.lock, copy) }),
  };
}

/** Only exact, ordered wheel inventories may be used for a new prefix. */
export function validatePythonPackageLock(
  input: unknown,
  requirements: readonly string[],
): PythonPackageLock {
  const invalid = () => new Error("Invalid Python dependency lock.");
  if (!fields(input, ["pythonVersion", "platform", "packages"])) throw invalid();
  const { pythonVersion, platform, packages } = input;
  if (
    typeof pythonVersion !== "string" ||
    !pythonRelease.test(pythonVersion) ||
    typeof platform !== "string" ||
    !/^linux-[a-z0-9][a-z0-9._-]{0,63}$/.test(platform) ||
    !Array.isArray(packages) ||
    !packages.length ||
    packages.length > 512
  )
    throw invalid();
  const copy = [];
  const direct = new Set(requirements.map((item) => item.split(/[<>=]/, 1)[0]!));
  let previous = "";
  for (const pkg of packages) {
    if (!fields(pkg, ["name", "version", "sha256"])) throw invalid();
    const { name, version, sha256 } = pkg;
    if (
      typeof name !== "string" ||
      name.length > 256 ||
      !packageName.test(name) ||
      name <= previous ||
      typeof version !== "string" ||
      !/^[0-9][A-Za-z0-9!+_.-]{0,127}$/.test(version) ||
      !digest(sha256)
    )
      throw invalid();
    copy.push({ name, version, sha256 });
    previous = name;
    direct.delete(name);
  }
  if (direct.size) throw invalid();
  return { pythonVersion, platform, packages: copy };
}

export function environmentRequest(input: PythonEnvironmentRequest): PythonEnvironmentRequest {
  if (!fields(input, ["projectId", "environment", ...specFields]))
    throw new Error("Invalid Python environment request.");
  const { projectId, environment, ...spec } = input;
  return { ...projectIdentity({ projectId, environment }), ...validatePythonEnvironmentSpec(spec) };
}

export function environmentResolution(
  request: PythonEnvironmentRequest,
  value: unknown,
): PythonEnvironmentResolution {
  const { projectId, environment, requirements } = request;
  if (
    !fields(value, ["projectId", "environment", "lock"]) ||
    value.projectId !== projectId ||
    value.environment !== environment
  )
    throw new Error("Unexpected SSH Runner Python resolution response.");
  return { projectId, environment, lock: validatePythonPackageLock(value.lock, requirements) };
}

// Match the Runner's canonical JSON (sorted keys, unique ASCII requirements).
function environmentFingerprint(request: PythonEnvironmentRequest, pythonVersion: string) {
  const { projectId, environment, mode, source, requirements, lock } = request;
  const data = {
    environment,
    ...(lock && {
      lock: {
        packages: lock.packages.map(({ name, sha256, version }) => ({ name, sha256, version })),
        platform: lock.platform,
        pythonVersion: lock.pythonVersion,
      },
    }),
    mode,
    projectId,
    pythonVersion,
    requirements: [...new Set(requirements)].sort(),
    source,
    version: 1,
  };
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export function environmentResult(
  request: PythonEnvironmentRequest,
  value: unknown,
  method: "environment.inspect" | "environment.install",
): PythonEnvironmentResult {
  const invalid = () => new Error("Unexpected SSH Runner Python environment response.");
  if (
    !fields(value, [
      "projectId",
      "environment",
      "fingerprint",
      "directory",
      "pythonVersion",
      "status",
      "packages",
      "reused",
    ])
  )
    throw invalid();
  const { projectId, environment, fingerprint, directory, pythonVersion, status, packages, reused } = value;
  if (
    projectId !== request.projectId ||
    environment !== request.environment ||
    typeof pythonVersion !== "string" ||
    !pythonRelease.test(pythonVersion) ||
    (request.lock && request.lock.pythonVersion !== pythonVersion) ||
    !digest(fingerprint) ||
    fingerprint !== environmentFingerprint(request, pythonVersion) ||
    typeof directory !== "string" ||
    Buffer.byteLength(directory) > 4096 ||
    !directory.startsWith("/") ||
    /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(directory) ||
    directory
      .slice(1)
      .split("/")
      .some((part) => !part || part === "." || part === "..") ||
    !directory.endsWith(["", ".jetanvil", "environments", projectId, environment, fingerprint].join("/")) ||
    (status !== "ready" && status !== "missing" && status !== "changed") ||
    typeof reused !== "boolean" ||
    (method === "environment.install" ? status !== "ready" : reused) ||
    !Array.isArray(packages) ||
    packages.length > 2048 ||
    (status !== "ready" && packages.length !== 0)
  )
    throw invalid();
  const installed = new Map<string, string>();
  const snapshot = [];
  for (const pkg of packages) {
    if (!fields(pkg, ["name", "version"])) throw invalid();
    const { name, version } = pkg;
    if (
      typeof name !== "string" ||
      name.length > 256 ||
      !packageName.test(name) ||
      installed.has(name) ||
      typeof version !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9!+_.-]{0,127}$/.test(version)
    )
      throw invalid();
    installed.set(name, version);
    snapshot.push({ name, version });
  }
  if (status === "ready" && request.requirements.some((item) => !installed.has(item.split(/[<>=]/, 1)[0]!)))
    throw invalid();
  if (
    status === "ready" &&
    request.lock &&
    (installed.size !== request.lock.packages.length ||
      request.lock.packages.some(({ name, version }) => installed.get(name) !== version))
  )
    throw invalid();
  return {
    projectId,
    environment,
    fingerprint,
    directory,
    pythonVersion,
    status,
    packages: snapshot,
    reused,
  };
}
