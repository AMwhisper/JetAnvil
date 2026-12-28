import type { Device } from "./device.ts";
import { isDeviceId, isSha256 } from "./fingerprint.ts";

/** Receipts describe completed work only. A preview is never a receipt. */
type Success = { status: "succeeded"; fingerprint: string };
export type LifecycleState = {
  version: 1;
  project: string;
  environment: string;
  deviceId: string;
  source: Device["source"];
  build?: Success & { engineSha256: string };
  deploy?: Success;
};

/** Current observations are deliberately separate from the last successful operations. */
export type LifecycleInputs = {
  deviceId?: string;
  modelSha256?: string;
  applicationSha256?: string;
  /** The build output still in the workspace, or the supplied release Engine. */
  engineSha256?: string;
  /** Both files currently at the deployment destination. */
  deployed?: { engineSha256: string; applicationSha256: string };
  previous?: LifecycleState;
};

function fields(input: unknown, path: string, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError("Expected object at " + path);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new TypeError("Unknown lifecycle field " + path + "/" + key);
  }
  return input as Record<string, unknown>;
}

function digest(input: unknown, path: string) {
  if (!isSha256(input)) throw new TypeError("Expected lower-case SHA-256 at " + path);
}

/** Validate decoded JSON before letting it influence incremental decisions. */
export function parseLifecycleInputs(value: unknown): LifecycleInputs {
  const hashes = ["modelSha256", "engineSha256", "applicationSha256"];
  const input = fields(value, "", ["deviceId", ...hashes, "deployed", "previous"]);
  if (input.deviceId !== undefined && !isDeviceId(input.deviceId)) throw new TypeError("Invalid deviceId");
  for (const name of hashes) if (input[name] !== undefined) digest(input[name], "/" + name);
  if (input.deployed !== undefined) {
    const files = fields(input.deployed, "/deployed", ["engineSha256", "applicationSha256"]);
    digest(files.engineSha256, "/deployed/engineSha256");
    digest(files.applicationSha256, "/deployed/applicationSha256");
  }
  if (input.previous !== undefined) {
    const state = fields(input.previous, "/previous", [
      "version",
      "project",
      "environment",
      "deviceId",
      "source",
      "build",
      "deploy",
    ]);
    if (
      state.version !== 1 ||
      !isDeviceId(state.deviceId) ||
      typeof state.project !== "string" ||
      !state.project.trim() ||
      typeof state.environment !== "string" ||
      !state.environment.trim() ||
      (state.source !== "simulated" && state.source !== "observed")
    ) {
      throw new TypeError("Invalid lifecycle state version or scope at /previous");
    }
    for (const name of ["build", "deploy"]) {
      if (state[name] === undefined) continue;
      const path = "/previous/" + name;
      const keys = ["status", "fingerprint"];
      if (name === "build") keys.push("engineSha256");
      const receipt = fields(state[name], path, keys);
      if (receipt.status !== "succeeded") throw new TypeError("Expected successful receipt at " + path);
      digest(receipt.fingerprint, path + "/fingerprint");
      if (name === "build") digest(receipt.engineSha256, path + "/engineSha256");
    }
  }
  return value as LifecycleInputs;
}
