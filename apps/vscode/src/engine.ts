import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { buildFingerprint } from "@jetanvil/core";
import { executeEngine, type EngineLog, type EngineResult, type SSHConnection } from "@jetanvil/controller";
import { workspaceParams } from "./remote.ts";
import { DeploymentSession } from "./deployment.ts";
import { recheckInputs, type EngineWork } from "./artifacts.ts";
import type { EngineOperation, EngineView, ViewState } from "./protocol.ts";

type SSH = NonNullable<ViewState["ssh"]>;
type Job = NonNullable<EngineView["job"]>;
type SuccessfulBuild = EngineWork & {
  host: string;
  recipe: ReturnType<typeof recipe>;
  result: EngineResult;
};

function recipe(state: ViewState) {
  const config = state.preview!.plan.configuration;
  const { engine: _policy, ...inference } = config.inference!;
  return { target: config.environment.target, model: config.model, inference };
}

function buildBlocker(state: ViewState, simulation: boolean) {
  const resolution = state.preview?.plan.resolution;
  if (!resolution?.ok) return "Preview Prepare or Build to resolve the build dependencies first.";
  const tool = resolution.capabilities.find(
    (c) => c.phase === "build" && c.capability === "tensorrt.engine.build",
  );
  if (
    !tool ||
    tool.precision !== "fp16" ||
    (tool.filePath !== "/usr/src/tensorrt/bin/trtexec" &&
      !(
        tool.filePath === "/usr/bin/trtexec" &&
        !simulation &&
        state.preview?.report?.jetson?.tool?.precisionMode === "explicit-fp16" &&
        state.preview.report.jetson.tool.sha256 === tool.fileSha256
      ))
  )
    return "This build requires the registered TensorRT FP16 tool.";
  if (!simulation && (resolution.install.length || tool.fileState !== "digest-match"))
    return "Install the missing build dependencies and refresh the SSH host. A verified trtexec is required.";
}

/** One session per SSH observation. A local reference is only a candidate:
 * the Runner rechecks the remote receipt and actual Engine before reuse. */
export class EngineSession {
  readonly deployment = new DeploymentSession();
  private readonly builds = new Map<string, SuccessfulBuild>();
  private job?: Job;

  reset() {
    this.clear();
    this.builds.clear();
  }

  clear(environment?: string) {
    this.deployment.clear();
    this.job = undefined;
    if (environment) this.builds.delete(environment);
  }

  private candidate(state: ViewState, ssh: SSH) {
    // Pick the closest successfully built ancestor, never an unrelated project.
    for (const name of state.preview!.lineage.slice(0, -1).reverse()) {
      const item = this.builds.get(name);
      if (item && item.host === ssh.host && isDeepStrictEqual(item.recipe, recipe(state))) return item;
    }
  }

  view(state: ViewState, ssh: SSH): EngineView | undefined {
    if (
      !ssh.connected ||
      !ssh.host ||
      !ssh.canPrepare ||
      !ssh.artifacts ||
      ssh.workspace?.state !== "ready" ||
      ssh.workspace.environment !== state.environment ||
      state.dirty ||
      state.loading ||
      state.source.kind !== "runner" ||
      state.source.sshHost !== ssh.host ||
      state.preview?.report?.deviceId !== state.source.deviceId
    )
      return;
    const config = state.preview.plan.configuration;
    const inference = config.inference;
    if (!inference) return;
    const simulation = state.source.deviceId === "orin-sample";
    const view: EngineView = { mode: simulation ? "simulation" : "native", actions: [], job: this.job };
    if (inference.backend !== "tensorrt" || inference.precision !== "fp16" || inference.plugins) {
      view.hint = "Remote tasks currently support TensorRT FP16 without custom plugins.";
      return view;
    }
    const ready = ssh.artifacts.plan?.current && !ssh.artifacts.error;
    if (inference.engine === "build") {
      view.hint = buildBlocker(state, simulation);
      if (!view.hint && !ready) view.hint = "Preview and sync the ONNX model and application first.";
      if (!view.hint) view.actions.push("build");
    } else {
      const candidate = this.candidate(state, ssh);
      if (candidate && candidate.request.mode === view.mode) {
        view.sourceEnvironment = candidate.request.environment;
        view.actions.push("reuse");
      }
      if (ready) view.actions.push("verify");
      if (!view.actions.length)
        view.hint = "Build in the parent environment first, or sync an existing engine to verify its digest.";
    }
    return view;
  }

  prepare(uri: string, state: ViewState, ssh: SSH, operation: EngineOperation): EngineWork | undefined {
    const view = this.view(state, ssh);
    if (!view?.actions.includes(operation) || !state.preview || state.source.kind !== "runner") return;
    const target = workspaceParams(uri, state, false);
    if (target.sha256 !== ssh.workspace?.sha256) return;
    const { mode } = view;
    if (operation === "reuse") {
      const source = this.candidate(state, ssh);
      if (!source || source.request.projectKey !== target.projectKey) return;
      const { environment, sha256, files, fingerprint } = source.request;
      return {
        request: {
          ...target,
          operation,
          mode,
          files,
          fingerprint,
          source: { environment, sha256, engineSha256: source.result.sha256 },
        },
        local: source.local,
      };
    }
    const artifacts = ssh.artifacts!;
    const files = artifacts.plan!.files;
    const { plan, lineage, runtimePlan, report } = state.preview;
    const snapshot = operation === "build" ? plan.resolution?.snapshotId : runtimePlan?.snapshotId;
    const local = {
      target,
      sources: artifacts.sources,
      ...(mode === "native" && snapshot?.startsWith("installed:") ? { profile: report } : {}),
    };
    if (operation === "build") {
      if (!plan.resolution?.ok || files[0]?.role !== "model") return;
      const entry = { ...plan.configuration, lineage, origins: {}, needOrigins: {} };
      const fingerprint = buildFingerprint(entry, plan.resolution, files[0].sha256, state.source.deviceId);
      return { request: { ...target, operation, mode, files, fingerprint }, local };
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(["engine-verify/v1", target, files]))
      .digest("hex");
    return { request: { ...target, operation, mode, files, fingerprint }, local };
  }

  async run(
    client: SSHConnection,
    root: string,
    state: ViewState,
    work: EngineWork,
    signal: AbortSignal,
    publish: (line?: EngineLog) => void,
  ) {
    const { request } = work;
    this.deployment.clear();
    const { operation, environment } = request;
    if (operation === "build") this.builds.delete(environment);
    const job: Job = { operation, status: "running", logs: [], dropped: 0 };
    this.job = job;
    publish();
    try {
      await recheckInputs(client, root, work, signal, operation === "build");
      const result = await executeEngine(client, request, signal, (line) => {
        if (this.job !== job) return;
        if (job.logs.length >= 200) {
          job.logs.shift();
          job.dropped++;
        }
        job.logs.push(line);
        publish(line);
      });
      if (this.job !== job) return;
      this.deployment.bind(state, work, result);
      job.status = "succeeded";
      job.result = result;
      if (operation === "build" && state.source.kind === "runner" && state.source.sshHost)
        this.builds.set(environment, { ...work, host: state.source.sshHost, recipe: recipe(state), result });
      return result;
    } catch (error) {
      if (this.job !== job) return;
      job.status = error instanceof Error && error.name === "AbortError" ? "canceled" : "failed";
      job.error = error instanceof Error ? error.message : "Remote task failed.";
      if (operation === "reuse" && request.source && job.status === "failed")
        this.builds.delete(request.source.environment);
    }
  }
}
