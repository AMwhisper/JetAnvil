import { digest, fields, id, type Job, type JobLog } from "./jobs.ts";
import { manifest, maxFile, type Artifact } from "./artifacts.ts";
import type { SSHConnection, WorkspaceParams } from "./ssh.ts";

export type EngineRequest = Omit<WorkspaceParams, "config"> & {
  mode: "native" | "simulation";
  operation: "build" | "reuse" | "verify";
  fingerprint: string;
  files: Artifact[];
  source?: { environment: string; sha256: string; engineSha256: string };
};
export type EngineResult = Pick<EngineRequest, "operation" | "mode" | "fingerprint"> & {
  sha256: string;
  size: number;
  path: string;
  cached: boolean;
};
export type EngineLog = JobLog;

const environment = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(v);

/** Snapshot only the selected workspace, immutable identities and reviewed input manifest. */
function parameters(value: EngineRequest): EngineRequest {
  if (
    !fields(value, [
      "projectKey",
      "environment",
      "sha256",
      "operation",
      "mode",
      "fingerprint",
      "files",
      "source",
    ]) ||
    !id(value.projectKey) ||
    !environment(value.environment) ||
    !digest(value.sha256) ||
    !digest(value.fingerprint) ||
    (value.mode !== "native" && value.mode !== "simulation") ||
    (value.operation !== "build" && value.operation !== "reuse" && value.operation !== "verify")
  )
    throw new Error("Invalid engine request.");
  const { projectKey, sha256, mode, operation, fingerprint, source } = value;
  const files = manifest(value.files);
  if (
    (operation === "verify") !== (files[1]!.role === "engine") ||
    !value.files.every((item) => fields(item, ["role", "size", "sha256"])) ||
    (files[0]!.sha256 === files[1]!.sha256 && files[0]!.size !== files[1]!.size)
  )
    throw new Error("Invalid engine input manifest.");
  const request = { projectKey, environment: value.environment, sha256, mode, operation, fingerprint, files };
  if (operation !== "reuse") {
    if (source !== undefined) throw new Error("Only engine reuse accepts a source environment.");
    return request;
  }
  if (
    !fields(source, ["environment", "sha256", "engineSha256"]) ||
    !environment(source.environment) ||
    source.environment === value.environment ||
    !digest(source.sha256) ||
    !digest(source.engineSha256)
  )
    throw new Error("Invalid engine source environment or digest.");
  return {
    ...request,
    source: { environment: source.environment, sha256: source.sha256, engineSha256: source.engineSha256 },
  };
}

function output(value: unknown, expected: EngineRequest): EngineResult {
  const { operation, mode, fingerprint } = expected;
  const external = operation === "verify" ? expected.files[1] : undefined;
  if (
    !fields(value, ["operation", "mode", "fingerprint", "sha256", "size", "path", "cached"]) ||
    value.operation !== operation ||
    value.mode !== mode ||
    value.fingerprint !== fingerprint ||
    !digest(value.sha256) ||
    typeof value.size !== "number" ||
    !Number.isSafeInteger(value.size) ||
    value.size < 1 ||
    value.size > maxFile ||
    typeof value.cached !== "boolean" ||
    value.path !== (external ? "inputs/objects/" + value.sha256 : "build/" + value.sha256 + ".engine") ||
    (external && (value.sha256 !== external.sha256 || value.size !== external.size)) ||
    (expected.source && value.sha256 !== expected.source.engineSha256)
  )
    throw new Error("Unexpected SSH Runner engine identity, size, path or digest.");
  return {
    operation,
    mode,
    fingerprint,
    sha256: value.sha256,
    size: value.size,
    path: value.path,
    cached: value.cached,
  };
}

export const engineJob: Job<EngineRequest, EngineResult> = { kind: "engine", parameters, output };

export function executeEngine(
  client: SSHConnection,
  request: EngineRequest,
  signal: AbortSignal,
  onLog?: (log: EngineLog) => void,
): Promise<EngineResult> {
  return client.executeEngine(request, signal, onLog);
}
