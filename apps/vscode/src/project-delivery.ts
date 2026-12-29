import { dirname, join } from "node:path";
import {
  ProjectTransport,
  type ProjectPlan,
  type ProjectProgress,
  type SSHConnection,
} from "@jetanvil/controller";
import { checkDeploymentDirectory, parseLock, checkLock, type ProjectDocument } from "@jetanvil/core";
import { destination, projectInputs } from "@jetanvil/discovery/deployment";
import { readManifest } from "@jetanvil/discovery/import";
import type { ProjectEnvironment } from "./environments.ts";
import type { ProjectDeliveryView } from "./protocol.ts";

export function directoryError(value: string) {
  if (!value) return;
  try {
    checkDeploymentDirectory(value);
  } catch (e) {
    return (e as Error).message;
  }
}

export function deliverySummary(plan: ProjectPlan, host: string) {
  const bytes = plan.needed.reduce((total, index) => total + plan.files[index]!.size, 0);
  const root = (plan.directory.startsWith("/") ? "" : "~/") + plan.directory;
  return {
    description: host + " · " + root + "/current",
    detail: [
      plan.needed.length + " uploads (" + bytes + " bytes)",
      plan.files.length - plan.needed.length + " reused",
      plan.removed.length + " omitted from this release",
      ...(plan.untracked ? ["Untracked files remain in the old release only"] : []),
    ].join(" · "),
  };
}

/** Keep the approval object in the host. A Webview only receives a display copy. */
export class ProjectDelivery {
  readonly view: ProjectDeliveryView;
  private approved?: ProjectPlan;
  private verified?: ProjectPlan;
  processError?: string;
  python?: ProjectEnvironment;
  readonly settings;
  readonly root: string;
  readonly key: string;
  constructor(
    private readonly file: string,
    private readonly yaml: string,
    private readonly project: ProjectDocument,
    private readonly environment: string,
    override: string | undefined,
    lock: string,
  ) {
    this.key = project.id + "/" + environment;
    this.root = dirname(file);
    this.settings = project.environments.get(environment)!.settings;
    this.view = { directory: "", mode: "direct", override: !!override };
    try {
      const { mode, directory } = destination(project, environment, override);
      this.view.mode = mode;
      this.view.directory = directory;
      if (this.settings.lock?.mode === "frozen" && lock !== "Requirements match")
        this.view.blocked = "Frozen mode requires a matching lock. Check jetanvil.lock and refresh.";
    } catch (error) {
      this.view.blocked = (error as Error).message;
    }
  }

  lockStatus() {
    const lock = this.python?.versions?.activeDocument;
    if (!lock) return "Not created";
    try {
      checkLock(lock, this.project, this.environment);
      return "Requirements match";
    } catch {
      return this.python?.versions?.view.state === "locked"
        ? "Python locked · review other dependencies"
        : "Needs review";
    }
  }

  get pending() {
    return this.approved && !this.approved.current ? this.approved : undefined;
  }

  get release() {
    return this.verified;
  }

  /** Never restart a running project on a stale local tree or a different remote release. */
  async recheck(client: SSHConnection, signal: AbortSignal) {
    const approved = this.verified;
    if (!approved?.previous) throw Error("Verify the active release first.");
    try {
      const { target, sources } = await this.inputs(signal);
      const latest = await new ProjectTransport(client, this.root).preview(target, sources, signal);
      if (!latest.current || latest.previous !== approved.previous || approved !== this.verified)
        throw Error("The deployment changed. Preview changes again.");
    } catch (error) {
      if (this.verified === approved) this.clear("Verify the deployment again before starting.");
      throw error;
    }
  }

  clear(error?: string) {
    this.processError = undefined;
    this.verified = undefined;
    this.approved = undefined;
    delete this.view.progress;
    delete this.view.plan;
    this.view.error = error;
  }

  private async inputs(signal: AbortSignal) {
    if ((await readManifest(this.file)) !== this.yaml)
      throw Error("Project configuration changed. Save it and refresh the project.");
    if (this.settings.lock?.mode === "frozen") {
      const text = await readManifest(join(this.root, "jetanvil.lock"), 8 * 1024 * 1024);
      checkLock(parseLock(text), this.project, this.environment);
    }
    // Always rescan, including on confirmation. A newly included source must invalidate the old plan.
    signal.throwIfAborted();
    const sources = await projectInputs(this.root, this.settings);
    signal.throwIfAborted();
    const target = {
      projectId: this.project.id!,
      environment: this.environment,
      directory: this.view.directory,
    };
    return { target, sources };
  }

  async transfer(
    client: SSHConnection,
    write: boolean,
    signal: AbortSignal,
    progress: (event: ProjectProgress) => void,
  ) {
    const approved = this.pending;
    if (this.view.blocked || (write && !approved)) throw Error(this.view.blocked ?? "Preview changes again.");
    this.clear();
    const { target, sources } = await this.inputs(signal);
    const transport = new ProjectTransport(client, this.root);
    const plan = write
      ? await transport.sync(target, sources, approved!, signal, progress)
      : await transport.preview(target, sources, signal, progress);
    signal.throwIfAborted();
    if (!write) this.approved = plan;
    if (plan.current) this.verified = plan;
    this.view.plan = structuredClone(plan);
    if (write) this.view.plan.removed = approved!.removed;
    delete this.view.progress;
    return plan;
  }
}
