import { createHash } from "node:crypto";
import { types } from "node:util";
import { engineJob, type EngineRequest, type EngineLog } from "./engine.ts";
import { maxFile, maxChunk } from "./artifacts.ts";
import { digest, fields, id, type Job, type Request } from "./jobs.ts";
import type { SSHConnection } from "./ssh.ts";

export type DeploymentRequest = {
  operation: "check" | "deploy" | "run" | "verify";
  engine: EngineRequest;
  engineSha256: string;
  engineSize: number;
  fingerprint: string;
  runId?: string;
  resultSha256?: string;
  imageSha256?: string;
  /** Local RGB bytes for image runs. Never included in deployment.start. */
  pixels?: Uint8Array;
};

export type DetectionBox = {
  classId: number;
  score: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type InferenceSummary = {
  frames: 1;
  detections: number;
  maxScore: number;
  latencyMs: number;
  imageSha256?: string;
  boxes?: DetectionBox[];
  timingsMs?: number[];
};

export type DeploymentResult = Pick<DeploymentRequest, "operation" | "fingerprint" | "engineSha256"> & {
  mode: EngineRequest["mode"];
  applicationSha256: string;
  compatible: true;
  cached: boolean;
  runId?: string;
  resultSha256?: string;
  summary?: InferenceSummary;
};

function parameters(value: DeploymentRequest): DeploymentRequest {
  if (
    !fields(value, [
      "operation",
      "engine",
      "engineSha256",
      "engineSize",
      "fingerprint",
      "runId",
      "resultSha256",
      "imageSha256",
      "pixels",
    ]) ||
    (value.operation !== "check" &&
      value.operation !== "deploy" &&
      value.operation !== "run" &&
      value.operation !== "verify") ||
    !digest(value.engineSha256) ||
    !digest(value.fingerprint) ||
    !Number.isSafeInteger(value.engineSize) ||
    value.engineSize < 1 ||
    value.engineSize > maxFile
  )
    throw new Error("Invalid deployment request.");
  const { operation, engineSha256, engineSize, fingerprint } = value;
  const engine = engineJob.parameters(value.engine);
  const external = engine.operation === "verify" ? engine.files[1] : undefined;
  if (
    (external && (external.sha256 !== engineSha256 || external.size !== engineSize)) ||
    (engine.source && engine.source.engineSha256 !== engineSha256)
  )
    throw new Error("Deployment does not match the selected engine.");
  const request: DeploymentRequest = { operation, engine, engineSha256, engineSize, fingerprint };
  if ("imageSha256" in value) {
    if (!digest(value.imageSha256) || (operation !== "run" && operation !== "verify"))
      throw new Error("Only run and verify accept an image SHA-256 digest.");
    request.imageSha256 = value.imageSha256;
  }
  if ("pixels" in value && !(operation === "run" && request.imageSha256))
    throw new Error("Only an image run accepts RGB pixels.");
  if (operation === "verify") {
    if (!id(value.runId) || !digest(value.resultSha256))
      throw new Error("Verification requires a run ID and result digest.");
    return { ...request, runId: value.runId, resultSha256: value.resultSha256 };
  }
  if ("runId" in value || "resultSha256" in value)
    throw new Error("Only verification accepts a run ID and result digest.");
  return request;
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

export function detection(box: unknown, maxScore: number): DetectionBox {
  if (
    !fields(box, ["classId", "score", "x1", "y1", "x2", "y2"]) ||
    !inRange(box.classId, 79) ||
    !Number.isInteger(box.classId) ||
    !inRange(box.score, maxScore) ||
    !inRange(box.x1, 640) ||
    !inRange(box.y1, 640) ||
    !inRange(box.x2, 640) ||
    !inRange(box.y2, 640) ||
    box.x2 <= box.x1 ||
    box.y2 <= box.y1
  )
    throw new Error("Invalid SSH Runner detection box.");
  const { classId, score, x1, y1, x2, y2 } = box;
  return { classId, score, x1, y1, x2, y2 };
}

function summary(value: unknown, imageSha256?: string): InferenceSummary {
  const keys = ["frames", "detections", "maxScore", "latencyMs"];
  if (imageSha256) keys.push("imageSha256", "boxes", "timingsMs");
  if (
    !fields(value, keys) ||
    value.frames !== 1 ||
    !inRange(value.detections, 8400) ||
    !Number.isInteger(value.detections) ||
    !inRange(value.maxScore, 1) ||
    !inRange(value.latencyMs, 300000)
  )
    throw new Error("Invalid SSH Runner inference summary.");
  const { frames, detections, maxScore, latencyMs } = value;
  const base: InferenceSummary = { frames, detections, maxScore, latencyMs };
  if (!imageSha256) return base;
  const { boxes, timingsMs } = value;
  if (
    value.imageSha256 !== imageSha256 ||
    detections > 100 ||
    !Array.isArray(boxes) ||
    boxes.length !== detections ||
    !Array.isArray(timingsMs) ||
    timingsMs.length !== 5 ||
    !timingsMs.every((t) => inRange(t, 300000) && t > 0) ||
    Math.abs(timingsMs.reduce((sum, t) => sum + t, 0) / 5 - latencyMs) > 0.0010000001
  )
    throw new Error("Unexpected SSH Runner image digest, box count or timings.");
  return {
    ...base,
    imageSha256,
    boxes: boxes.map((box) => detection(box, maxScore)),
    timingsMs: [...timingsMs],
  };
}

function output(value: unknown, request: DeploymentRequest): DeploymentResult {
  const { operation, engineSha256, fingerprint, engine } = request;
  const application = engine.files.find((file) => file.role === "application")!;
  if (
    !fields(value, [
      "operation",
      "mode",
      "fingerprint",
      "engineSha256",
      "applicationSha256",
      "compatible",
      "cached",
      "runId",
      "resultSha256",
      "summary",
    ]) ||
    value.operation !== operation ||
    value.mode !== engine.mode ||
    value.fingerprint !== fingerprint ||
    value.engineSha256 !== engineSha256 ||
    value.applicationSha256 !== application.sha256 ||
    value.compatible !== true ||
    typeof value.cached !== "boolean"
  )
    throw new Error("Unexpected SSH Runner deployment identity or compatibility.");
  const result: DeploymentResult = {
    operation,
    mode: engine.mode,
    fingerprint,
    engineSha256,
    applicationSha256: application.sha256,
    compatible: true,
    cached: value.cached,
  };
  if (operation === "run" || operation === "verify") {
    if (
      !id(value.runId) ||
      !digest(value.resultSha256) ||
      (operation === "verify" &&
        (value.runId !== request.runId || value.resultSha256 !== request.resultSha256))
    )
      throw new Error("Unexpected SSH Runner run ID or result digest.");
    return {
      ...result,
      runId: value.runId,
      resultSha256: value.resultSha256,
      summary: summary(value.summary, request.imageSha256),
    };
  }
  if ("runId" in value || "resultSha256" in value || "summary" in value)
    throw new Error("Unexpected inference result on a deployment operation.");
  return result;
}

/** Copy one frame before hashing. Neither changing input buffers nor subsequent
 * decoder reads may change the bytes acknowledged by the remote process. */
export function snapshotRGB(pixels: unknown) {
  if (!types.isUint8Array(pixels) || pixels.byteLength !== 640 * 640 * 3)
    throw new Error("Expected a 640 × 640 RGB frame.");
  const rgb = Buffer.from(pixels);
  return { rgb, imageSha256: createHash("sha256").update(rgb).digest("hex") };
}

export async function uploadRGB(
  rpc: Request,
  signal: AbortSignal,
  { rgb, imageSha256 }: ReturnType<typeof snapshotRGB>,
  video?: { jobId: string; index: number },
) {
  const fieldsExpected = video ? ["jobId", "index", "imageSha256", "offset"] : ["imageSha256", "offset"];
  for (let offset = 0; offset < rgb.length; offset += maxChunk) {
    signal.throwIfAborted();
    const end = Math.min(offset + maxChunk, rgb.length);
    const data = rgb.toString("base64", offset, end);
    await rpc(
      video ? "video.frame" : "deployment.frame",
      { ...video, imageSha256, offset, data },
      (value) => {
        if (
          !fields(value, fieldsExpected) ||
          value.imageSha256 !== imageSha256 ||
          value.offset !== end ||
          (video && (value.jobId !== video.jobId || value.index !== video.index))
        )
          throw new Error("Unexpected SSH Runner image digest or offset.");
      },
    );
  }
}

export const deploymentJob: Job<DeploymentRequest, DeploymentResult> = {
  kind: "deployment",
  parameters,
  output,
  stage(input, request, rpc) {
    const { imageSha256 } = request;
    if (request.operation !== "run" || !imageSha256) return;
    const frame = snapshotRGB(input.pixels);
    if (frame.imageSha256 !== imageSha256) throw new Error("RGB frame does not match its SHA-256 digest.");
    return {
      upload: (signal) => uploadRGB(rpc, signal, frame),
      abort() {
        return rpc("deployment.frame", { abort: true }, (value) => {
          if (!fields(value, ["aborted"]) || value.aborted !== true)
            throw new Error("SSH Runner did not confirm image cleanup.");
        });
      },
    };
  },
};

export function executeDeployment(
  client: SSHConnection,
  request: DeploymentRequest,
  signal: AbortSignal,
  onLog?: (log: EngineLog) => void,
): Promise<DeploymentResult> {
  return client.executeDeployment(request, signal, onLog);
}
