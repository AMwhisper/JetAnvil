import { setTimeout as delay } from "node:timers/promises";

export type JobLog = { sequence: number; stream: "system" | "stdout" | "stderr"; text: string };
export type JobKind = "engine" | "deployment" | "video";
export type JobMethod =
  | `${JobKind}.${"start" | "poll" | "cancel"}`
  | "deployment.frame"
  | "video.frame"
  | "video.finish"
  | "video.next";
export const jobMethods: JobMethod[] = [
  "engine.start",
  "engine.poll",
  "engine.cancel",
  "deployment.start",
  "deployment.poll",
  "deployment.cancel",
  "deployment.frame",
  "video.start",
  "video.frame",
  "video.poll",
  "video.finish",
  "video.cancel",
  "video.next",
];
type Stage = { upload: (signal: AbortSignal) => Promise<void>; abort: () => Promise<void> };
export type Job<Input extends object, Result extends object> = {
  kind: Exclude<JobKind, "video">;
  parameters: (input: Input) => Input;
  stage?: (input: Input, request: Input, rpc: Request) => Stage | undefined;
  output: (value: unknown, expected: Input) => Result;
};

export type Request = <T>(method: JobMethod, params: object, decode: (value: unknown) => T) => Promise<T>;
export const id = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
export const digest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const line = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length <= 8192 &&
  [...v].length <= 4096 &&
  !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(v);
export function fields(v: unknown, names: string[]): v is Record<string, unknown> {
  return (
    v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every((k) => names.includes(k))
  );
}

export function jobUpdate(value: unknown, jobId: string, next: number, kind: JobKind) {
  if (
    !fields(value, ["jobId", "status", "logs", "result", "error", "frame"]) ||
    value.jobId !== jobId ||
    !Array.isArray(value.logs) ||
    value.logs.length > 64 ||
    next - 1 + value.logs.length > 512 ||
    (value.status !== "running" &&
      value.status !== "failed" &&
      value.status !== "canceled" &&
      value.status !== "succeeded" &&
      !(kind === "video" && (value.status === "ready" || value.status === "frame"))) ||
    (value.status === "frame") !== Object.hasOwn(value, "frame") ||
    (value.status === "succeeded") !== Object.hasOwn(value, "result") ||
    ("error" in value && ((value.status !== "canceled" && value.status !== "failed") || !line(value.error)))
  )
    throw new Error("Invalid SSH Runner " + kind + " status.");
  const logs = value.logs.map((item, i): JobLog => {
    if (
      !fields(item, ["sequence", "stream", "text"]) ||
      item.sequence !== next + i ||
      (item.stream !== "system" && item.stream !== "stdout" && item.stream !== "stderr") ||
      !line(item.text)
    )
      throw new Error("Invalid SSH Runner " + kind + " log or sequence.");
    return { sequence: item.sequence, stream: item.stream, text: item.text };
  });
  return {
    status: value.status,
    logs,
    error: typeof value.error === "string" ? value.error : undefined,
    result: value.result,
    frame: value.frame,
  };
}

export function canceled(kind: JobKind) {
  return new DOMException("Remote " + kind + " operation canceled.", "AbortError");
}

export function startJob(rpc: Request, kind: JobKind, request: object) {
  return rpc(`${kind}.start`, request, (value) => {
    if (!fields(value, ["jobId"]) || !id(value.jobId))
      throw new Error("Invalid SSH Runner " + kind + " job ID.");
    return value.jobId;
  });
}

export async function cancelJob(rpc: Request, kind: JobKind, jobId: string) {
  const stopped = await rpc(`${kind}.cancel`, { jobId }, (value) => {
    if (!fields(value, ["canceled"]) || typeof value.canceled !== "boolean")
      throw new Error("Invalid SSH Runner " + kind + " cancellation.");
    return value.canceled;
  });
  if (!stopped)
    throw new Error(
      "Remote " + kind + " cancellation was not confirmed. Check the workspace before retrying.",
    );
}

/** Polls are short. Finish the current RPC before canceling so the channel stays usable. */
export async function runJob<Input extends object, Result extends object>(
  rpc: Request,
  { kind, parameters, stage, output }: Job<Input, Result>,
  input: Input,
  signal: AbortSignal,
  onLog?: (log: JobLog) => void,
): Promise<Result> {
  if (signal.aborted) throw canceled(kind);
  const request = parameters(input);
  const pending = stage?.(input, request, rpc);
  if (pending) {
    // Keep the lock across staging and start. Let any outstanding chunk
    // finish before cleanup, without interrupting the authenticated channel.
    try {
      await pending.upload(signal);
      if (signal.aborted) throw canceled(kind);
    } catch (error) {
      await pending.abort();
      throw error;
    }
  }
  const jobId = await startJob(rpc, kind, request);
  const deadline = performance.now() + 31 * 60_000;
  let next = 1;
  let running = true;
  try {
    while (!signal.aborted) {
      const start = performance.now();
      if (start >= deadline) throw new Error("Remote " + kind + " job timed out.");
      // A rejected poll discards the Runner's job. Do not send a second
      // operation on an unknown or already-closed job.
      running = false;
      const update = await rpc(`${kind}.poll`, { jobId }, (value) => {
        const event = jobUpdate(value, jobId, next, kind);
        return { ...event, result: event.status === "succeeded" ? output(event.result, request) : undefined };
      });
      running = update.status === "running";
      next += update.logs.length;
      for (const log of update.logs) onLog?.(log);
      if (update.result) return update.result;
      if (update.status === "failed")
        throw new Error(update.error || "Remote " + kind + " operation failed.");
      if (update.status === "canceled") throw canceled(kind);
      // Avoid a busy loop if the peer returns immediately with no events.
      const wait = 50 - (performance.now() - start);
      if (!update.logs.length && wait > 0 && !signal.aborted) await delay(wait, undefined, { signal });
    }
    throw canceled(kind);
  } finally {
    if (running) {
      await cancelJob(rpc, kind, jobId);
    }
  }
}
