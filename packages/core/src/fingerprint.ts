import { createHash } from "node:crypto";
import { order } from "./packages.ts";
import type { ProjectEnvironment } from "./project.ts";
import type { Plan } from "./resolver.ts";

export function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function isDeviceId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

// Only hash fixed, ordered projections. Never serialize the full plan, raw
// project object, caller-supplied object keys or the install/reuse partition.
function fingerprint(recipe: string, inputs: object) {
  return createHash("sha256").update(JSON.stringify({ recipe, inputs })).digest("hex");
}

function dependencies(entry: ProjectEnvironment, plan: Plan, task: "build" | "deploy", deviceId: string) {
  if (!isDeviceId(deviceId)) throw new TypeError("Expected a stable device ID");
  const { environment } = entry;
  if (plan.environment !== environment.name) throw new TypeError("Plan environment mismatch");
  for (const key of ["releaseRef", "platformRef", "hardwareRef", "architecture", "mode"] as const) {
    if (plan.target[key] !== environment.target[key]) throw new TypeError("Plan target mismatch: " + key);
  }
  const { releaseRef, platformRef, hardwareRef, architecture, mode } = plan.target;
  const relevant = ({ phase }: { phase: string }) => phase === task || (task === "deploy" && phase === "run");
  const providers = plan.capabilities
    .filter(relevant)
    .map((c) => ({
      phase: c.phase,
      capability: c.capability,
      precision: c.precision,
      providerId: c.providerId,
      packageName: c.packageName,
      packageVersion: c.packageVersion,
      artifactRef: c.artifactRef,
      filePath: c.filePath,
      fileSha256: c.fileSha256,
    }))
    .sort((a, b) => order(a.phase, b.phase) || order(a.capability, b.capability));

  for (const need of environment.needs.filter(relevant)) {
    if (
      !providers.some(
        (p) =>
          p.phase === need.phase &&
          p.capability === need.capability &&
          (!need.precision || p.precision === need.precision),
      )
    ) {
      throw new TypeError("Missing plan provider for " + need.phase + ":" + need.capability);
    }
  }

  // Traverse the selected hard dependencies of these providers only. The set
  // doubles as a work queue and bounds traversal through Debian package cycles.
  const actions = [...plan.install, ...plan.reuse];
  const children = new Map<string, string[]>();
  for (const row of actions) {
    for (const reason of row.reasons) {
      if (reason.kind === "provider") continue;
      const names = children.get(reason.parent) ?? [];
      names.push(row.packageName);
      children.set(reason.parent, names);
    }
  }
  const selected = new Set(providers.map((p) => p.packageName));
  for (const name of selected) {
    for (const child of children.get(name) ?? []) selected.add(child);
  }
  const packages = actions
    .filter((row) => selected.has(row.packageName))
    .map(({ packageName, packageVersion, architecture, artifactRef, packageSha256 }) => ({
      packageName,
      packageVersion,
      architecture,
      // Registry DEB references already bind the digest, even on coordinate-only reuse.
      identity: artifactRef ?? packageSha256,
    }))
    .sort((a, b) => order(a.packageName, b.packageName));
  return {
    deviceId,
    target: { releaseRef, platformRef, hardwareRef, architecture, mode },
    snapshotId: plan.snapshotId,
    providers,
    packages,
  };
}

/** Identify a target-local engine recipe, not the bytes it may produce. */
export function buildFingerprint(
  entry: ProjectEnvironment,
  plan: Plan,
  modelSha256: string,
  deviceId: string,
): string {
  if (!isSha256(modelSha256)) throw new TypeError("Expected an ONNX model SHA-256");
  const { model, inference } = entry;
  if (!model || inference?.engine !== "build") throw new TypeError("Expected an engine build environment");
  return fingerprint("jetanvil/tensorrt-build/v1", {
    dependencies: dependencies(entry, plan, "build", deviceId),
    modelSha256,
    format: model.format,
    opset: model.opset,
    inputShape: model.inputShape,
    backend: inference.backend,
    precision: inference.precision,
    plugins: inference.plugins,
  });
}

/** Deploy consumes actual engine and application bytes, never a build key. */
export function deployFingerprint(
  entry: ProjectEnvironment,
  plan: Plan,
  engineSha256: string,
  applicationSha256: string,
  deviceId: string,
): string {
  if (!isSha256(engineSha256)) throw new TypeError("Expected an engine SHA-256");
  if (!isSha256(applicationSha256)) throw new TypeError("Expected an application SHA-256");
  return fingerprint("jetanvil/deploy/v1", {
    dependencies: dependencies(entry, plan, "deploy", deviceId),
    environment: entry.environment.name,
    engineSha256,
    applicationSha256,
  });
}
