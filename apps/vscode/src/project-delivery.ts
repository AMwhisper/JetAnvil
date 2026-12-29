import { dirname, join } from "node:path";
import {
  ProjectTransport,
  type ProjectPlan,
  type DeploymentBinding,
  type ProjectProgress,
  type SSHConnection,
} from "@jetanvil/controller";
import { checkDeploymentDirectory, parseLock, checkLock, type ProjectDocument } from "@jetanvil/core";
import { destination, projectInputs } from "@jetanvil/discovery/deployment";
import { readManifest } from "@jetanvil/discovery/import";
import type { ProjectRos } from "./ros-workspace.ts";
import { WorkspaceBuilds, type ProjectBuild } from "./project-build.ts";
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
      ...(plan.binding
        ? [
            plan.binding.kind === "locked"
              ? "Python lock " +
                plan.binding.lockDigest.slice(0, 12) +
                " · " +
                (plan.binding.pythonEnvironment.source === "pypi" ? "PyPI" : "Offline wheels")
              : plan.binding.kind === "source"
                ? "Source only"
                : "Unlocked Python · View only in history",
          ]
        : []),
      ...(plan.untracked ? ["Untracked files remain in the old release only"] : []),
    ].join(" · "),
  };
}

/** Descriptive Quick Pick rows cannot grant approval. Keep omissions visible even for lock-only releases. */
export function deliveryReview(plan: ProjectPlan) {
  return [
    ...(plan.untracked
      ? [{ label: "Untracked files", description: "Remain in the previous release only" }]
      : []),
    ...plan.removed.map((path) => ({ label: "Omit", description: path })),
    ...plan.needed.map((index) => {
      const file = plan.files[index]!;
      return {
        label: "Upload",
        description: file.path,
        detail: file.size + " bytes · SHA-256 " + file.sha256,
      };
    }),
  ];
}

/** Keep the approval object in the host. A Webview only receives a display copy. */
export class ProjectDelivery {
  readonly view: ProjectDeliveryView;
  private approved?: ProjectPlan;
  private verified?: ProjectPlan;
  processError?: string;
  python?: ProjectEnvironment;
  readonly build?: ProjectBuild;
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
    builds = new WorkspaceBuilds(),
    readonly ros?: ProjectRos,
  ) {
    this.key = project.id + "/" + environment;
    this.root = dirname(file);
    this.settings = project.environments.get(environment)!.settings;
    this.build = builds.select(this.root, this.key, yaml, this.settings, ros?.view);
    this.view = {
      directory: "",
      mode: "direct",
      override: !!override,
      build: this.build?.view,
      ros: ros?.view,
    };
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

  // Resolve through the deployment selection, including flattened layouts and
  // approved symlinks. A runtime entry alone never authorizes an arbitrary path.
  async localEntry() {
    const runtime = this.settings.runtime;
    if (runtime?.type !== "python" || !runtime.entry)
      throw Error("Select a Python project with a runtime entry.");
    const inputs = await projectInputs(this.root, this.settings);
    const entry = inputs.find((file) => file.path === runtime.entry);
    if (!entry)
      throw Error(
        "The Python entry is not in the local deployment selection. Check runtime.entry and file groups.",
      );
    return join(this.root, entry.source);
  }

  /** Never restart a running project on a stale local tree or a different remote release. */
  async recheck(client: SSHConnection, signal: AbortSignal) {
    const approved = this.verified;
    if (!approved?.previous) throw Error("Verify the active release first.");
    try {
      const { target, sources, root, debugSources } = await this.inputs(signal);
      const binding = await this.deploymentBinding();
      const latest = await new ProjectTransport(client, root).preview(
        target,
        sources,
        signal,
        undefined,
        binding,
      );
      if (!latest.current || latest.previous !== approved.previous || approved !== this.verified)
        throw Error("The deployment changed. Preview changes again.");
      return debugSources;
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

  private async deploymentBinding(): Promise<DeploymentBinding> {
    const declared = Object.values(this.settings.dependencies ?? {})
      .flat()
      .some((item) => item.kind === "python");
    if (!declared) return { kind: "source" };
    const versions = this.python?.versions;
    if (!versions) return { kind: "unlocked" };
    if (this.python?.blocked) throw Error(this.python.blocked);
    if (!(await versions.unchanged())) throw Error("jetanvil.lock changed. Refresh before deploying.");
    if (!versions.current) return { kind: "unlocked" };
    // The same locked wheels may be installed offline. The partition digest
    // covers the resolution source, while the venv fingerprint uses the actual source.
    const { digest, source: lockSource, ...input } = versions.current;
    const source = this.python!.spec!.source;
    return {
      kind: "locked",
      lockDigest: digest,
      pythonEnvironment: { ...input, source },
      ...(source !== lockSource && { lockSource }),
    };
  }

  private async checkConfig() {
    if ((await readManifest(this.file)) !== this.yaml)
      throw Error("Project configuration changed. Save it and refresh the project.");
  }

  async runBuild(signal: AbortSignal, onLog: (line: string) => void) {
    if (!this.build?.plan) throw Error("Select a supported build system in jetanvil.yaml.");
    this.clear();
    await this.checkConfig();
    const sources = await projectInputs(this.root, this.settings);
    signal.throwIfAborted();
    await this.build.run(sources, signal, onLog);
    await this.checkConfig();
  }

  async checkSaved() {
    if (this.view.blocked) throw Error(this.view.blocked);
    await this.checkConfig();
    if (this.settings.lock?.mode === "frozen") {
      const text = await readManifest(join(this.root, "jetanvil.lock"), 8 * 1024 * 1024);
      checkLock(parseLock(text), this.project, this.environment);
    }
  }

  private async inputs(signal: AbortSignal, architecture?: string) {
    await this.checkSaved();
    // Always rescan, including on confirmation. A newly included source must invalidate the old plan.
    signal.throwIfAborted();
    const sources = await projectInputs(this.root, this.settings);
    signal.throwIfAborted();
    const target = {
      projectId: this.project.id!,
      environment: this.environment,
      directory: this.view.directory,
    };
    const built = await this.build?.verified(sources, signal, architecture);
    return {
      target,
      sources: built?.sources ?? sources,
      root: built?.root ?? this.root,
      debugSources: { root: this.root, files: sources, compiledSourceRoot: built?.compiledSourceRoot },
    };
  }

  async transfer(
    client: SSHConnection,
    write: boolean,
    signal: AbortSignal,
    progress: (event: ProjectProgress) => void,
    architecture?: string,
  ) {
    const approved = this.pending;
    if (this.view.blocked || (write && !approved)) throw Error(this.view.blocked ?? "Preview changes again.");
    this.clear();
    const { target, sources, root } = await this.inputs(signal, architecture);
    const binding = await this.deploymentBinding();
    const transport = new ProjectTransport(client, root);
    const plan = write
      ? await transport.sync(target, sources, approved!, signal, progress, binding)
      : await transport.preview(target, sources, signal, progress, binding);
    signal.throwIfAborted();
    if (!write) this.approved = plan;
    if (plan.current) this.verified = plan;
    const { binding: _private, ...display } = plan;
    const version =
      binding.kind === "locked"
        ? {
            kind: binding.kind,
            lockDigest: binding.lockDigest,
            packages: binding.pythonEnvironment.lock.packages.length,
          }
        : { kind: binding.kind };
    this.view.plan = { ...structuredClone(display), version };
    if (write) this.view.plan.removed = approved!.removed;
    delete this.view.progress;
    return plan;
  }
}
