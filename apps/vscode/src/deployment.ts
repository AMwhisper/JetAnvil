import { isDeepStrictEqual } from "node:util";
import { deployFingerprint } from "@jetanvil/core";
import {
  executeDeployment,
  type DeploymentRequest,
  type DeploymentResult,
  type EngineLog,
  type EngineResult,
  type SSHConnection,
} from "@jetanvil/controller";
import { recheckInputs, type EngineWork } from "./artifacts.ts";
import type { DeploymentOperation, DeploymentView, ViewState } from "./protocol.ts";
import { workspaceParams } from "./remote.ts";
import type { ImageInput } from "./image.ts";

type SSH = NonNullable<ViewState["ssh"]>;
type Job = NonNullable<DeploymentView["job"]>;
type Candidate = {
  work: EngineWork;
  result: EngineResult;
  host: string;
  fingerprint?: string;
  applicationSha256: string;
  hint?: string;
};
const steps: DeploymentOperation[] = ["check", "deploy", "run", "verify"];

/** A check is scoped to this exact pair, target and observation. It never
 * changes the device-wide compatibility flag or enables local rehearsal. */
export class DeploymentSession {
  private candidate?: Candidate;
  private completed: DeploymentOperation[] = [];
  private job?: Job;
  private runResult?: DeploymentResult;
  private image?: ImageInput;

  selectImage(image?: ImageInput) {
    if (!this.candidate || this.job?.status === "running") return;
    this.image = image;
    this.completed = this.completed.slice(0, 2);
    this.runResult = undefined;
    if (this.job?.operation === "run" || this.job?.operation === "verify") this.job = undefined;
  }

  clear() {
    this.candidate = undefined;
    this.image = undefined;
    this.job = this.runResult = undefined;
    this.completed = [];
  }

  bind(state: ViewState, work: EngineWork, result: EngineResult) {
    this.clear();
    const { preview, source } = state;
    if (!preview || source.kind !== "runner" || !source.sshHost) return;
    const application = work.request.files.find((file) => file.role === "application");
    if (!application) return;
    const { plan, lineage, runtimePlan } = preview;
    const value: Candidate = { work, result, host: source.sshHost, applicationSha256: application.sha256 };
    this.candidate = value;
    if (!isDeepStrictEqual(plan.configuration.model?.inputShape, [1, 3, 640, 640])) {
      value.hint = "The YOLOv8 application requires a static 1 × 3 × 640 × 640 input.";
      return;
    }
    if (
      !runtimePlan ||
      (result.mode === "native" &&
        (runtimePlan.install.length ||
          runtimePlan.capabilities.some((item) => item.fileState !== "digest-match")))
    ) {
      value.hint = "Install and verify the runtime providers, then refresh the SSH device.";
      return;
    }
    const entry = { ...plan.configuration, lineage, origins: {}, needOrigins: {} };
    value.fingerprint = deployFingerprint(
      entry,
      runtimePlan,
      result.sha256,
      application.sha256,
      source.deviceId,
    );
  }

  view(state: ViewState, ssh: SSH): DeploymentView | undefined {
    const c = this.candidate;
    if (
      !c ||
      !ssh.connected ||
      !ssh.canPrepare ||
      ssh.host !== c.host ||
      ssh.engine?.mode !== c.result.mode ||
      !ssh.artifacts ||
      ssh.workspace?.state !== "ready" ||
      state.loading ||
      state.dirty ||
      state.source.kind !== "runner" ||
      state.source.sshHost !== c.host ||
      (state.source.deviceId === "orin-sample") !== (c.result.mode === "simulation") ||
      state.preview?.report?.deviceId !== state.source.deviceId ||
      state.environment !== c.work.request.environment ||
      ssh.workspace.environment !== state.environment ||
      ssh.workspace.sha256 !== c.work.request.sha256
    )
      return;
    const { request } = c.work;
    return {
      mode: c.result.mode,
      image: this.image?.view,
      source: request.operation,
      sourceEnvironment: request.source?.environment ?? request.environment,
      applicationSha256: c.applicationSha256,
      engineSha256: c.result.sha256,
      fingerprint: c.fingerprint,
      actions: c.fingerprint ? steps.slice(0, this.completed.length + 1) : [],
      completed: [...this.completed],
      hint: c.hint,
      job: this.job,
    };
  }

  prepare(uri: string, state: ViewState, ssh: SSH, operation: DeploymentOperation) {
    const c = this.candidate;
    if (!c?.fingerprint || !this.view(state, ssh)?.actions.includes(operation)) return;
    const target = workspaceParams(uri, state, false);
    const engine = c.work.request;
    if (engine.projectKey !== target.projectKey || engine.sha256 !== target.sha256) return;
    const request: DeploymentRequest = {
      operation,
      engine,
      engineSha256: c.result.sha256,
      engineSize: c.result.size,
      fingerprint: c.fingerprint,
    };
    if (this.image && (operation === "run" || operation === "verify")) {
      request.imageSha256 = this.image.view.sha256;
      if (operation === "run") request.pixels = this.image.pixels;
    }
    if (operation === "verify") {
      if (!this.runResult?.runId || !this.runResult.resultSha256) return;
      request.runId = this.runResult.runId;
      request.resultSha256 = this.runResult.resultSha256;
    }
    return { request, candidate: c, image: this.image };
  }

  async run(
    client: SSHConnection,
    root: string,
    work: NonNullable<ReturnType<DeploymentSession["prepare"]>>,
    signal: AbortSignal,
    publish: (line?: EngineLog) => void,
  ) {
    const { request, candidate } = work;
    if (candidate !== this.candidate || work.image !== this.image) return;
    const { operation } = request;
    this.completed = steps.slice(0, steps.indexOf(operation));
    if (operation !== "verify") this.runResult = undefined;
    const job: Job = { operation, status: "running", logs: [], dropped: 0 };
    this.job = job;
    publish();
    try {
      await recheckInputs(client, root, candidate.work, signal);
      signal.throwIfAborted();
      if (this.job !== job) return;
      const result = await executeDeployment(client, request, signal, (line) => {
        if (this.job !== job) return;
        if (job.logs.length >= 200) {
          job.logs.shift();
          job.dropped++;
        }
        job.logs.push(line);
        publish(line);
      });
      if (this.job !== job) return;
      if (operation === "verify" && !isDeepStrictEqual(this.runResult?.summary, result.summary))
        throw new Error("The stored summary differs from the inference response.");
      if (operation === "run") this.runResult = result;
      this.completed.push(operation);
      job.status = "succeeded";
      job.result = result;
      return result;
    } catch (error) {
      if (this.job !== job) return;
      job.status = error instanceof Error && error.name === "AbortError" ? "canceled" : "failed";
      job.error = error instanceof Error ? error.message : "Remote deployment failed.";
      if (job.status === "failed") {
        this.completed = [];
        this.runResult = undefined;
      }
    }
  }
}
