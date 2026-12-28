import { isDeepStrictEqual } from "node:util";
import { deployFingerprint } from "@jetanvil/core";
import {
  executeDeployment,
  executeVideo,
  type CaptureSource,
  type DeploymentRequest,
  type DeploymentResult,
  type EngineLog,
  type EngineResult,
  type SSHConnection,
} from "@jetanvil/controller";
import { recheckInputs, type EngineWork } from "./artifacts.ts";
import type { DeploymentOperation, DeploymentView, VideoView, ImageView, ViewState } from "./protocol.ts";
import { workspaceParams } from "./remote.ts";
import { videoFrames, type VideoInput } from "./video.ts";
import { liveInput, liveFrame, type LiveInput } from "./live.ts";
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

  private video?: VideoInput | LiveInput;
  private finish?: AbortController;
  private videoView?: VideoView;

  selectImage(image?: ImageInput) {
    this.selectInput(image);
  }

  selectVideo(video?: VideoInput) {
    this.selectInput(undefined, video);
  }

  selectLive(source?: CaptureSource) {
    this.selectInput(undefined, source && liveInput(source));
  }

  changeFps(fps: number) {
    if (this.video && "capture" in this.video && this.video.capture.fps !== fps)
      this.selectLive({ ...this.video.capture, fps });
  }

  stopLive() {
    const view = this.videoView;
    if (
      !this.finish ||
      this.finish.signal.aborted ||
      !view?.live ||
      !view.frame ||
      this.job?.status !== "running"
    )
      return false;
    this.videoView = { ...view, live: { ...view.live, stopping: true } };
    this.finish.abort();
    return true;
  }

  private selectInput(image?: ImageInput, video?: VideoInput | LiveInput) {
    if (!this.candidate || this.job?.status === "running") return;
    this.image = image;
    this.video = video;
    this.videoView = video?.view;
    this.completed = this.completed.slice(0, 2);
    this.runResult = undefined;
    if (this.job?.operation === "run" || this.job?.operation === "verify") this.job = undefined;
  }

  clear() {
    this.candidate = undefined;
    this.image = undefined;
    this.video = this.videoView = undefined;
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
      video: this.videoView,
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
      const receipt = this.video ? this.videoView?.result : this.runResult;
      if (!receipt?.runId || !receipt.resultSha256) return;
      request.runId = receipt.runId;
      request.resultSha256 = receipt.resultSha256;
    }
    return { request, candidate: c, image: this.image, video: this.video };
  }

  async run(
    client: SSHConnection,
    root: string,
    work: NonNullable<ReturnType<DeploymentSession["prepare"]>>,
    signal: AbortSignal,
    publish: (line?: EngineLog, progress?: boolean) => void,
  ) {
    const { request, candidate } = work;
    if (candidate !== this.candidate || work.image !== this.image || work.video !== this.video) return;
    const { operation } = request;
    this.completed = steps.slice(0, steps.indexOf(operation));
    if (operation !== "verify") {
      this.runResult = undefined;
      this.videoView = work.video?.view;
    }
    const job: Job = { operation, status: "running", logs: [], dropped: 0 };
    this.job = job;
    publish();
    try {
      await recheckInputs(client, root, candidate.work, signal);
      signal.throwIfAborted();
      if (this.job !== job) return;
      const onLog = (line: EngineLog) => {
        if (this.job !== job) return;
        const view = this.videoView;
        if (view?.live && line.stream === "system" && line.text.startsWith("Live capture reconnecting"))
          this.videoView = { ...view, live: { ...view.live, reconnecting: true } };
        if (job.logs.length >= 200) {
          job.logs.shift();
          job.dropped++;
        }
        job.logs.push(line);
        publish(line);
      };
      if (work.video && (operation === "run" || operation === "verify")) {
        const video = work.video;
        const previous = this.videoView?.result;
        let pending: ImageView | undefined;
        const timestamps: number[] = [];
        const started = performance.now();
        const decoder = new AbortController();
        const live = operation === "run" && "capture" in video ? video.capture : undefined;
        const finish = live ? new AbortController() : undefined;
        this.finish = finish;
        const frames =
          operation === "run" && "path" in video
            ? videoFrames(video, AbortSignal.any([signal, decoder.signal]), (preview) => {
                pending = preview;
              })
            : undefined;
        const result = await executeVideo(
          client,
          { ...request, operation, videoSha256: video.view.sha256, ...(live && { capture: live }) },
          frames,
          signal,
          async (event) => {
            if (this.job !== job) return;
            const rendered = live ? await liveFrame(video.view, event) : { frame: event, preview: pending };
            if (this.job !== job) return;
            signal.throwIfAborted();
            const { frame, preview } = rendered;
            if (!preview || preview.sha256 !== frame.imageSha256)
              throw new Error("Frame and preview do not match.");
            pending = undefined;
            const now = performance.now();
            timestamps.push(now);
            if (timestamps.length > 10) timestamps.shift();
            const elapsed = now - timestamps[0]!;
            const fps = elapsed > 0 ? ((timestamps.length - 1) * 1000) / elapsed : null;
            const { latencyMs, telemetry } = frame;
            const history = [...(this.videoView?.history ?? []).slice(-39), { fps, latencyMs, telemetry }];
            const stream =
              "live" in rendered ? { ...rendered.live, stopping: !!finish?.signal.aborted } : undefined;
            this.videoView = {
              ...video.view,
              preview,
              frame,
              fps,
              history,
              live: stream,
              timeMs: live
                ? now - started
                : video.view.sourceFps
                  ? ((frame.index - 1) * 1000) / video.view.sourceFps
                  : 0,
            };
            publish(undefined, !live || frame.index !== 1);
          },
          onLog,
          finish?.signal,
        ).finally(() => {
          decoder.abort();
          if (this.finish === finish) this.finish = undefined;
        });
        if (this.job !== job) return;
        if (operation === "verify" && !isDeepStrictEqual({ ...previous, operation }, result))
          throw new Error("Stored video results differ from the completed run.");
        const current = this.videoView!;
        this.videoView = {
          ...current,
          result,
          live: current.live && { ...current.live, stopping: false, reconnecting: false },
        };
        this.completed.push(operation);
        job.status = "succeeded";
        return result;
      }
      const result = await executeDeployment(client, request, signal, onLog);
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
      if (this.videoView?.live) this.videoView = this.video?.view;
      if (job.status === "failed") {
        this.completed = [];
        this.runResult = undefined;
        this.videoView = this.video?.view;
      }
    }
  }
}
