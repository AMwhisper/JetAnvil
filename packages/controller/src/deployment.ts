import { engineJob, type EngineRequest, type EngineLog } from "./engine.ts";
import { maxFile } from "./artifacts.ts";
import { digest, fields, id, type Job } from "./jobs.ts";
import type { SSHConnection } from "./ssh.ts";

export type DeploymentRequest = {
  operation: "check" | "deploy" | "run" | "verify";
  engine: EngineRequest;
  engineSha256: string;
  engineSize: number;
  fingerprint: string;
  runId?: string;
  resultSha256?: string;
};

export type InferenceSummary = {
  frames: 1;
  detections: number;
  maxScore: number;
  latencyMs: number;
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
  const request = { operation, engine, engineSha256, engineSize, fingerprint };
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

function summary(value: unknown): InferenceSummary {
  if (
    !fields(value, ["frames", "detections", "maxScore", "latencyMs"]) ||
    value.frames !== 1 ||
    !inRange(value.detections, 8400) ||
    !Number.isInteger(value.detections) ||
    !inRange(value.maxScore, 1) ||
    !inRange(value.latencyMs, 300000)
  )
    throw new Error("Invalid SSH Runner inference summary.");
  const { frames, detections, maxScore, latencyMs } = value;
  return { frames, detections, maxScore, latencyMs };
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
      summary: summary(value.summary),
    };
  }
  if ("runId" in value || "resultSha256" in value || "summary" in value)
    throw new Error("Unexpected inference result on a deployment operation.");
  return result;
}

export const deploymentJob: Job<DeploymentRequest, DeploymentResult> = {
  kind: "deployment",
  parameters,
  output,
};

export function executeDeployment(
  client: SSHConnection,
  request: DeploymentRequest,
  signal: AbortSignal,
  onLog?: (log: EngineLog) => void,
): Promise<DeploymentResult> {
  return client.executeDeployment(request, signal, onLog);
}
