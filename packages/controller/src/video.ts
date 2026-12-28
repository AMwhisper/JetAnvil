import { setTimeout as delay } from "node:timers/promises";
import {
  decodeLive,
  validateCaptureSource,
  type CaptureSource,
  type Counters,
  type LiveFrame,
} from "./capture.ts";
import {
  deploymentJob,
  detection,
  snapshotRGB,
  uploadRGB,
  type DeploymentRequest,
  type DetectionBox,
} from "./deployment.ts";
import { cancelJob, digest, fields, id, jobUpdate, startJob, type Request } from "./jobs.ts";
import type { EngineLog } from "./engine.ts";
import type { SSHConnection } from "./ssh.ts";

export type VideoRequest = Pick<
  DeploymentRequest,
  "engine" | "engineSha256" | "engineSize" | "fingerprint" | "runId" | "resultSha256"
> & {
  operation: "run" | "verify";
  videoSha256: string;
  /** Live runs use a random 32-byte stream ID for videoSha256. Verification never reopens a source. */
  capture?: CaptureSource;
};

export type VideoTelemetry = {
  gpuPercent: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  temperatureC: number | null;
  sensor: string | null;
};

export type VideoFrame = {
  index: number;
  imageSha256: string;
  latencyMs: number;
  boxes: DetectionBox[];
  telemetry: VideoTelemetry;
  live?: LiveFrame;
};

export type VideoResult = Pick<VideoRequest, "operation" | "fingerprint" | "engineSha256" | "videoSha256"> & {
  mode: VideoRequest["engine"]["mode"];
  applicationSha256: string;
  runId: string;
  resultSha256: string;
  frames: number;
  detections: number;
  meanLatencyMs: number;
};

export function executeVideo(
  client: SSHConnection,
  request: VideoRequest,
  frames: AsyncIterable<Uint8Array> | undefined,
  signal: AbortSignal,
  onFrame?: (frame: VideoFrame) => void,
  onLog?: (log: EngineLog) => void,
  finish?: AbortSignal,
): Promise<VideoResult> {
  return client.executeVideo(request, frames, signal, onFrame, onLog, finish);
}

const maxFrames = 100000;
const maxLatencyMs = 300000;
// Never pass an echoed RTSP address into diagnostics or the UI.
const redact = (text: string) => (/rtsp:\/\//i.test(text) ? "RTSP source details withheld." : text);
type Totals = { frames: number; detections: number; latencyMs: number };

function parameters(input: VideoRequest, frames: AsyncIterable<Uint8Array> | undefined): VideoRequest {
  if (
    !fields(input, [
      "operation",
      "engine",
      "engineSize",
      "engineSha256",
      "fingerprint",
      "runId",
      "resultSha256",
      "videoSha256",
      "capture",
    ]) ||
    !digest(input.videoSha256) ||
    (input.operation !== "run" && input.operation !== "verify") ||
    ("capture" in input && input.operation !== "run") ||
    (input.operation === "run" && !("capture" in input)
      ? typeof frames?.[Symbol.asyncIterator] !== "function"
      : frames !== undefined)
  )
    throw new Error("Video run requires a frame source and video verify accepts only the receipt.");
  const { videoSha256, capture, ...deployment } = input;
  const bound = deploymentJob.parameters(deployment);
  const request = { ...bound, operation: input.operation, videoSha256 };
  return "capture" in input ? { ...request, capture: validateCaptureSource(capture) } : request;
}

function bounded(value: unknown, lower: number, upper: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && lower <= value && value <= upper;
}

function telemetry(value: unknown): VideoTelemetry {
  if (!fields(value, ["gpuPercent", "memoryUsedMiB", "memoryTotalMiB", "temperatureC", "sensor"]))
    throw new Error("Invalid video telemetry.");
  const { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor } = value;
  if (gpuPercent !== null && !bounded(gpuPercent, 0, 100)) throw new Error("Invalid video GPU utilization.");
  if (
    !(memoryUsedMiB === null && memoryTotalMiB === null) &&
    (!bounded(memoryTotalMiB, 1, 2 ** 31 - 1) ||
      !Number.isInteger(memoryTotalMiB) ||
      !bounded(memoryUsedMiB, 0, memoryTotalMiB) ||
      !Number.isInteger(memoryUsedMiB))
  )
    throw new Error("Invalid video memory telemetry.");
  if (
    !(temperatureC === null && sensor === null) &&
    (!bounded(temperatureC, -100, 250) ||
      typeof sensor !== "string" ||
      !sensor.trim() ||
      !/^[A-Za-z0-9_. -]{1,64}$/.test(sensor))
  )
    throw new Error("Invalid video temperature sensor.");
  return { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor };
}

function decodeFrame(value: unknown, index: number, expected: string | Counters): VideoFrame {
  if (
    !fields(value, ["index", "imageSha256", "latencyMs", "boxes", "telemetry", "live"]) ||
    value.index !== index ||
    !digest(value.imageSha256) ||
    (typeof expected === "string" && ("live" in value || value.imageSha256 !== expected)) ||
    !bounded(value.latencyMs, 0, maxLatencyMs) ||
    value.latencyMs === 0 ||
    !Array.isArray(value.boxes) ||
    value.boxes.length > 100
  )
    throw new Error("Unexpected video frame identity, latency or detections.");
  const frame: VideoFrame = {
    index,
    imageSha256: value.imageSha256,
    latencyMs: value.latencyMs,
    boxes: value.boxes.map((box) => detection(box, 1)),
    telemetry: telemetry(value.telemetry),
  };
  if (typeof expected !== "string") frame.live = decodeLive(value.live, frame.imageSha256, expected);
  return frame;
}

function decodeResult(value: unknown, request: VideoRequest, totals: Totals): VideoResult {
  const { operation, engineSha256, videoSha256, engine, fingerprint } = request;
  const applicationSha256 = engine.files.find((f) => f.role === "application")!.sha256;
  if (
    !fields(value, [
      "operation",
      "mode",
      "fingerprint",
      "engineSha256",
      "applicationSha256",
      "videoSha256",
      "runId",
      "resultSha256",
      "frames",
      "detections",
      "meanLatencyMs",
    ]) ||
    value.operation !== operation ||
    value.mode !== engine.mode ||
    value.fingerprint !== fingerprint ||
    value.engineSha256 !== engineSha256 ||
    value.applicationSha256 !== applicationSha256 ||
    value.videoSha256 !== videoSha256 ||
    !id(value.runId) ||
    !digest(value.resultSha256) ||
    (operation === "verify" && (request.runId !== value.runId || request.resultSha256 !== value.resultSha256))
  )
    throw new Error("Unexpected video result identity or receipt.");
  const { runId, resultSha256, frames, detections, meanLatencyMs } = value;
  if (
    !bounded(frames, 1, maxFrames) ||
    !Number.isInteger(frames) ||
    !bounded(detections, 0, frames * 100) ||
    !Number.isInteger(detections) ||
    !bounded(meanLatencyMs, 0, maxLatencyMs) ||
    meanLatencyMs === 0 ||
    (operation === "run" &&
      (frames !== totals.frames ||
        detections !== totals.detections ||
        Math.abs(meanLatencyMs - totals.latencyMs / frames) > 0.0010000001))
  )
    throw new Error("Unexpected video frame totals or mean latency.");
  return {
    operation,
    mode: engine.mode,
    fingerprint,
    engineSha256,
    applicationSha256,
    videoSha256,
    runId,
    resultSha256,
    frames,
    detections,
    meanLatencyMs,
  };
}

// Neither a stalled decoder nor an asynchronous preview encoder should keep
// the remote application open after cancellation or a disconnect.
async function frameStep<T>(step: () => T, signal: AbortSignal) {
  signal.throwIfAborted();
  const stop = Promise.withResolvers<never>();
  const abort = () => stop.reject(signal.reason);
  const timer = setTimeout(() => stop.reject(new Error("Timed out processing a video frame.")), 60000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([Promise.resolve().then(step), stop.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

async function release(iterator: AsyncIterator<Uint8Array>) {
  // return() on a generator with a pending next() may itself never settle.
  try {
    await Promise.race([iterator.return?.(), delay(500, undefined, { ref: false })]);
  } catch {
    // Preserve the original source, job or connection failure.
  }
}

export async function streamVideo(
  send: Request,
  input: VideoRequest,
  frames: AsyncIterable<Uint8Array> | undefined,
  stop: AbortSignal,
  onFrame?: (frame: VideoFrame) => void,
  onLog?: (log: EngineLog) => void,
  finish?: AbortSignal,
): Promise<VideoResult> {
  stop.throwIfAborted();
  const request = parameters(input, frames);
  const iterator = frames?.[Symbol.asyncIterator]();
  let sourceDone = false;
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(new Error("Remote video job timed out.")), 30 * 60_000);
  const signal = AbortSignal.any([stop, deadline.signal]);
  let active: string | undefined;
  // A rejected RPC discards the remote job. Only a local failure or user
  // cancellation needs an explicit cancel. Never replay a frame or a finish.
  const rpc: Request = async (method, params, decode) => {
    try {
      return await send(method, params, decode);
    } catch (error) {
      active = undefined;
      throw error;
    }
  };
  try {
    const jobId = await startJob(rpc, "video", request);
    active = jobId;
    const totals: Totals = { frames: 0, detections: 0, latencyMs: 0 };
    let nextLog = 1;
    let awaiting: string | Counters | undefined;
    const counters = { dropped: 0, reconnects: 0 };
    let finishing = request.operation === "verify";
    for (;;) {
      signal.throwIfAborted();
      const before = performance.now();
      const event = await rpc("video.poll", { jobId }, (value) => {
        const update = jobUpdate(value, jobId, nextLog, "video");
        if (update.error) update.error = redact(update.error);
        for (const line of update.logs) line.text = redact(line.text);
        if (
          (update.status === "ready" && (finishing || awaiting || totals.frames)) ||
          (update.status === "frame" && (!awaiting || finishing)) ||
          (update.status === "succeeded" && !finishing)
        )
          throw new Error("Unexpected video job transition.");
        const frame =
          update.status === "frame" ? decodeFrame(update.frame, totals.frames + 1, awaiting!) : undefined;
        const result =
          update.status === "succeeded" ? decodeResult(update.result, request, totals) : undefined;
        return { ...update, frame, result };
      });
      if (event.result || event.status === "failed" || event.status === "canceled") active = undefined;
      nextLog += event.logs.length;
      for (const log of event.logs) onLog?.(log);
      if (event.result) return event.result;
      if (event.status === "failed") throw new Error(event.error || "Remote video job failed.");
      if (event.status === "canceled") throw new DOMException("Remote video job canceled.", "AbortError");
      signal.throwIfAborted();
      if (event.status === "running") {
        const wait = 50 - (performance.now() - before);
        if (!event.logs.length && wait > 0) await delay(wait, undefined, { signal });
        continue;
      }
      if (event.frame) {
        totals.frames++;
        totals.detections += event.frame.boxes.length;
        totals.latencyMs += event.frame.latencyMs;
        awaiting = undefined;
        const { live } = event.frame;
        if (live) {
          counters.dropped = live.dropped;
          counters.reconnects = live.reconnects;
        }
        if (onFrame) await frameStep(() => onFrame(event.frame!), signal);
        signal.throwIfAborted();
      }
      // A graceful stop drains the outstanding frame before publishing its
      // receipt. Cancellation bypasses finish and discards the whole job.
      if (request.capture && (!totals.frames || (!finish?.aborted && totals.frames < maxFrames))) {
        await rpc("video.next", { jobId }, (value) => {
          if (!fields(value, ["requested"]) || value.requested !== true)
            throw new Error("Invalid live frame acknowledgement.");
        });
        awaiting = counters;
        continue;
      }
      if (iterator) {
        const next = await frameStep(() => iterator.next(), signal);
        signal.throwIfAborted();
        if (!next.done) {
          if (totals.frames >= maxFrames) throw new Error("Video exceeds 100,000 frames.");
          const frame = snapshotRGB(next.value);
          awaiting = frame.imageSha256;
          await uploadRGB(rpc, signal, frame, { jobId, index: totals.frames + 1 });
          continue;
        }
        sourceDone = true;
        if (!totals.frames) throw new Error("The video did not yield any frames.");
      }
      await rpc("video.finish", { jobId }, (value) => {
        if (!fields(value, ["finishing"]) || value.finishing !== true)
          throw new Error("Invalid video finish acknowledgement.");
      });
      finishing = true;
    }
  } finally {
    clearTimeout(timeout);
    await Promise.all([
      active ? cancelJob(send, "video", active) : undefined,
      iterator && !sourceDone ? release(iterator) : undefined,
    ]);
  }
}
