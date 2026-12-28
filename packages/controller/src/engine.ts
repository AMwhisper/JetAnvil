import { setTimeout as delay } from "node:timers/promises";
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
export type EngineLog = { sequence: number; stream: "system" | "stdout" | "stderr"; text: string };

export const engineMethods = ["engine.start", "engine.poll", "engine.cancel"] as const;
type Request = <T>(
  method: (typeof engineMethods)[number],
  params: object,
  decode: (value: unknown) => T,
) => Promise<T>;
const digest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const environment = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(v);
const line = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= 8192 &&
  [...v].length <= 4096 &&
  !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(v);
function fields(v: unknown, names: string[]): v is Record<string, unknown> {
  return (
    v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every((k) => names.includes(k))
  );
}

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
    typeof value.projectKey !== "string" ||
    !/^[0-9a-f]{32}$/.test(value.projectKey) ||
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

function poll(value: unknown, jobId: string, request: EngineRequest, next: number) {
  if (
    !fields(value, ["jobId", "status", "logs", "result", "error"]) ||
    value.jobId !== jobId ||
    !Array.isArray(value.logs) ||
    value.logs.length > 64 ||
    next - 1 + value.logs.length > 512 ||
    (value.status !== "running" &&
      value.status !== "failed" &&
      value.status !== "canceled" &&
      value.status !== "succeeded") ||
    (value.status === "succeeded") !== Object.hasOwn(value, "result") ||
    ("error" in value && (value.status === "succeeded" || value.status === "running" || !line(value.error)))
  )
    throw new Error("Invalid SSH Runner engine status.");
  const logs = value.logs.map((item, i): EngineLog => {
    if (
      !fields(item, ["sequence", "stream", "text"]) ||
      item.sequence !== next + i ||
      (item.stream !== "system" && item.stream !== "stdout" && item.stream !== "stderr") ||
      !line(item.text)
    )
      throw new Error("Invalid SSH Runner engine log or sequence.");
    return { sequence: item.sequence, stream: item.stream, text: item.text };
  });
  return {
    status: value.status,
    logs,
    error: typeof value.error === "string" ? value.error : undefined,
    result: value.status === "succeeded" ? output(value.result, request) : undefined,
  };
}

function canceled() {
  return new DOMException("Remote engine operation canceled.", "AbortError");
}

/** Polls are short. Finish the current RPC before canceling so the channel stays usable. */
export async function runJob(
  rpc: Request,
  input: EngineRequest,
  signal: AbortSignal,
  onLog?: (log: EngineLog) => void,
): Promise<EngineResult> {
  if (signal.aborted) throw canceled();
  const request = parameters(input);
  const jobId = await rpc("engine.start", request, (value) => {
    if (!fields(value, ["jobId"]) || typeof value.jobId !== "string" || !/^[0-9a-f]{32}$/.test(value.jobId))
      throw new Error("Invalid SSH Runner engine job ID.");
    return value.jobId;
  });
  const deadline = performance.now() + 31 * 60_000;
  let next = 1;
  let running = true;
  try {
    while (!signal.aborted) {
      const start = performance.now();
      if (start >= deadline) throw new Error("Remote engine job timed out.");
      // A rejected poll discards the Runner's job. Do not send a second
      // operation on an unknown or already-closed job.
      running = false;
      const update = await rpc("engine.poll", { jobId }, (value) => poll(value, jobId, request, next));
      running = update.status === "running";
      next += update.logs.length;
      for (const log of update.logs) onLog?.(log);
      if (update.result) return update.result;
      if (update.status === "failed") throw new Error(update.error || "Remote engine operation failed.");
      if (update.status === "canceled") throw canceled();
      // Avoid a busy loop if the peer returns immediately with no events.
      const wait = 50 - (performance.now() - start);
      if (!update.logs.length && wait > 0 && !signal.aborted) await delay(wait, undefined, { signal });
    }
    throw canceled();
  } finally {
    if (running) {
      const stopped = await rpc("engine.cancel", { jobId }, (value) => {
        if (!fields(value, ["canceled"]) || typeof value.canceled !== "boolean")
          throw new Error("Invalid SSH Runner engine cancellation.");
        return value.canceled;
      });
      if (!stopped)
        throw new Error("Engine cancellation was not confirmed. Check the workspace before retrying.");
    }
  }
}

export function executeEngine(
  client: SSHConnection,
  request: EngineRequest,
  signal: AbortSignal,
  onLog?: (log: EngineLog) => void,
): Promise<EngineResult> {
  return client.executeEngine(request, signal, onLog);
}
