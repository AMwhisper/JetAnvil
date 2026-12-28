/** Pure offline task preview. Never schedules commands or records predicted outputs as successful. */
import type { Device, Diagnostic, Environment } from "./device.ts";
import { buildFingerprint, deployFingerprint } from "./fingerprint.ts";
import { freeze } from "./immutable.ts";
import { parseLifecycleInputs, type LifecycleInputs, type LifecycleState } from "./lifecycle-inputs.ts";
import { selectEnvironment, type Project, type ProjectEnvironment } from "./project.ts";
import type { Plan, Resolution, Resolver } from "./resolver.ts";
import { lifecycleGraph, taskNames, type TaskName, type TaskNode } from "./task-graph.ts";

export type LifecycleRequest = { environment?: string; tasks: readonly TaskName[] };
export type LifecycleContext = { resolver: Resolver; device: Device; inputs?: LifecycleInputs };
export type LifecycleDiagnostic = Diagnostic | { code: "task" | "input"; message: string };

type Decision = {
  status: "planned" | "up-to-date" | "blocked";
  reason:
    | "configure"
    | "install"
    | "installed"
    | "resolution-failed"
    | "missing-input"
    | "dependency-blocked"
    | "no-receipt"
    | "inputs-changed"
    | "output-missing"
    | "output-changed"
    | "engine-rejected"
    | "verified-output"
    | "awaiting-build"
    | "explicit-request";
  /** Absent for non-cacheable actions and when the future Engine bytes are unknown. */
  fingerprint?: string;
};
export type TaskStep = TaskNode & Decision;
export type LifecyclePlan = {
  ok: boolean;
  project: string;
  environment: string;
  requested: readonly TaskName[];
  configuration: Pick<ProjectEnvironment, "environment" | "model" | "inference">;
  steps: readonly TaskStep[];
  diagnostics: readonly LifecycleDiagnostic[];
  resolution?: Resolution;
  inputs?: Omit<LifecycleInputs, "previous">;
};

function matchingState(project: string, plan: Plan, inputs: LifecycleInputs) {
  const state = inputs.previous;
  return state &&
    state.project === project &&
    state.environment === plan.environment &&
    state.deviceId === inputs.deviceId &&
    state.source === plan.source
    ? state
    : undefined;
}

function compareOutput(
  fingerprint: string,
  previous: string | undefined,
  output: Decision["reason"] | undefined,
): Decision {
  if (!previous) return { status: "planned", reason: "no-receipt", fingerprint };
  if (previous !== fingerprint) return { status: "planned", reason: "inputs-changed", fingerprint };
  if (output) return { status: "planned", reason: output, fingerprint };
  return { status: "up-to-date", reason: "verified-output", fingerprint };
}

function artifactDecision(
  id: "build" | "deploy",
  entry: ProjectEnvironment,
  plan: Plan,
  device: Device,
  inputs: LifecycleInputs,
  previous: LifecycleState | undefined,
  rebuilding: boolean,
  diagnostics: LifecycleDiagnostic[],
): Decision {
  const { deviceId, modelSha256, applicationSha256, engineSha256, deployed } = inputs;
  const missing = (field: string): Decision => {
    diagnostics.push({ code: "input", message: id + " requires " + field });
    return { status: "blocked", reason: "missing-input" };
  };
  if (!deviceId) return missing("deviceId");
  if (id === "build") {
    if (!modelSha256) return missing("modelSha256");
    const key = buildFingerprint(entry, plan, modelSha256, deviceId);
    const receipt = previous?.build;
    return compareOutput(
      key,
      receipt?.fingerprint,
      !engineSha256
        ? "output-missing"
        : engineSha256 !== receipt?.engineSha256
          ? "output-changed"
          : device.engine && device.engine !== "compatible"
            ? "engine-rejected"
            : undefined,
    );
  }
  if (!applicationSha256) return missing("applicationSha256");
  // Never use the old output or the build recipe hash as a proxy for new Engine bytes.
  if (rebuilding) return { status: "planned", reason: "awaiting-build" };
  if (!engineSha256) return missing("engineSha256");
  const key = deployFingerprint(entry, plan, engineSha256, applicationSha256, deviceId);
  return compareOutput(
    key,
    previous?.deploy?.fingerprint,
    !deployed
      ? "output-missing"
      : deployed.engineSha256 !== engineSha256 || deployed.applicationSha256 !== applicationSha256
        ? "output-changed"
        : undefined,
  );
}

// Explicit prepare checks the whole environment. As a prerequisite it should
// never pull in a later phase (e.g. verification tools for a standalone build).
function requirements(
  environment: Environment,
  requested: TaskName[],
  order: readonly TaskNode[],
): Environment {
  if (requested.includes("prepare")) return environment;
  const phases = new Set(order.map((node) => node.id));
  // A deployment prepares a runnable app without starting it.
  if (phases.has("deploy")) phases.add("run");
  return { ...environment, needs: environment.needs.filter((need) => phases.has(need.phase)) };
}

/** Resolve the selected environment once, and visit only the requested DAG closure. */
export function planLifecycle(
  project: Project,
  request: LifecycleRequest,
  context?: LifecycleContext,
): LifecyclePlan {
  const entry = selectEnvironment(project, request.environment);
  const { environment, inference, model } = entry;
  if (!Array.isArray(request.tasks) || !request.tasks.length)
    throw new TypeError("Request at least one task");
  for (const id of request.tasks) if (!taskNames.includes(id)) throw new TypeError("Unknown task " + id);
  const requested = taskNames.filter((id) => request.tasks.includes(id));
  const steps: TaskStep[] = [];
  const diagnostics: LifecycleDiagnostic[] = [];
  const result: LifecyclePlan = {
    ok: true,
    project: project.name,
    environment: environment.name,
    requested,
    configuration: { environment, model, inference },
    steps,
    diagnostics,
  };
  function finish() {
    result.ok = diagnostics.length === 0;
    // A resolver result can share nested package metadata with its callers.
    const preview = structuredClone(result);
    freeze(preview);
    return preview;
  }

  // Capability-only projects still have configuration and dependency preparation.
  const unavailable = requested.find((id) =>
    !inference ? id !== "configure" && id !== "prepare" : id === "build" && inference.engine === "existing",
  );
  if (unavailable) {
    diagnostics.push({
      code: "task",
      message: inference
        ? "Cannot build an Engine with inference.engine=existing"
        : unavailable + " requires an inference workload",
    });
    return finish();
  }

  const order = lifecycleGraph(inference?.engine ?? "existing").order(requested);
  const inputs = order.some((node) => node.id === "build" || node.id === "deploy")
    ? parseLifecycleInputs(context?.inputs ?? {})
    : {};
  const decisions = new Map<TaskName, Decision>();
  function decide(node: TaskNode): Decision {
    if (node.dependsOn.some((id) => decisions.get(id)?.status === "blocked"))
      return { status: "blocked", reason: "dependency-blocked" };
    switch (node.id) {
      case "configure":
        return { status: "planned", reason: "configure" };
      case "prepare": {
        if (!context) throw new TypeError("Preparing an environment requires a resolver and device");
        const plan = context.resolver.resolve(requirements(environment, requested, order), context.device);
        result.resolution = plan;
        if (!plan.ok) {
          diagnostics.push(...plan.diagnostics);
          return { status: "blocked", reason: "resolution-failed" };
        }
        return plan.install.length
          ? { status: "planned", reason: "install" }
          : { status: "up-to-date", reason: "installed" };
      }
      case "build":
      case "deploy": {
        if (!context || !result.resolution?.ok) throw new Error("Missing prepare prerequisite");
        const { previous, ...observations } = inputs;
        result.inputs = observations;
        return artifactDecision(
          node.id,
          entry,
          result.resolution,
          context.device,
          inputs,
          matchingState(project.name, result.resolution, inputs),
          decisions.get("build")?.status === "planned",
          diagnostics,
        );
      }
      case "run":
      case "verify":
        return { status: "planned", reason: "explicit-request" };
    }
  }

  for (const node of order) {
    const decision = decide(node);
    decisions.set(node.id, decision);
    steps.push({ ...node, ...decision });
  }
  return finish();
}
