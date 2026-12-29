import { createHash } from "node:crypto";
import { digest, fields } from "./jobs.ts";
import { projectIdentity } from "./project.ts";

export type PythonEnvironmentSpec = {
  mode: "isolated" | "system-site";
  source: "wheelhouse" | "pypi";
  requirements: string[];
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

const specFields = ["mode", "source", "requirements"];
const packageName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Accept only canonical names with optional comma-separated numeric bounds, never pip flags or URLs.
const requirement =
  /^[a-z0-9]+(?:-[a-z0-9]+)*(?:(?:<=|>=|==|<|>)[0-9]+(?:\.[0-9]+)*(?:,(?:<=|>=|==|<|>)[0-9]+(?:\.[0-9]+)*)*)?$/;

export function validatePythonEnvironmentSpec(input: unknown): PythonEnvironmentSpec {
  if (!fields(input, specFields)) throw new Error("Invalid Python environment settings.");
  const { mode, source, requirements } = input;
  if (mode !== "isolated" && mode !== "system-site") throw new Error("Invalid Python environment mode.");
  if (source !== "wheelhouse" && source !== "pypi") throw new Error("Invalid Python package source.");
  if (!Array.isArray(requirements) || !requirements.length || requirements.length > 128)
    throw new Error("Expected 1–128 Python requirements.");
  const copy = [...requirements];
  if (!copy.every((item) => typeof item === "string" && item.length <= 256 && requirement.test(item)))
    throw new Error("Expected canonical Python package names with optional numeric version constraints.");
  return { mode, source, requirements: copy };
}

export function environmentRequest(input: PythonEnvironmentRequest): PythonEnvironmentRequest {
  if (!fields(input, ["projectId", "environment", ...specFields]))
    throw new Error("Invalid Python environment request.");
  const { mode, source, requirements } = input;
  return { ...projectIdentity(input), ...validatePythonEnvironmentSpec({ mode, source, requirements }) };
}

// Match the Runner's canonical JSON (sorted keys, unique ASCII requirements).
function environmentFingerprint(request: PythonEnvironmentRequest, pythonVersion: string) {
  const { projectId, environment, mode, source, requirements } = request;
  const data = {
    environment,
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
    !/^3\.\d{1,3}\.\d{1,3}$/.test(pythonVersion) ||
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
  const installed = new Set<string>();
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
    installed.add(name);
    snapshot.push({ name, version });
  }
  if (status === "ready" && request.requirements.some((item) => !installed.has(item.split(/[<>=]/, 1)[0]!)))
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
