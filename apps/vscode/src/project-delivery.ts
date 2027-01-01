import { isDeepStrictEqual } from "node:util";
import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { InputBoxOptions, Memento } from "vscode";
import {
  ProjectTransport,
  type ProjectCommitHooks,
  type ProjectPlan,
  type DeploymentBinding,
  type ProjectProgress,
  type ReleaseMetadata,
  type SSHConnection,
} from "@jetanvil/controller";
import { checkDeploymentDirectory, parseLock, checkLock, type ProjectDocument } from "@jetanvil/core";
import { binaryMachine, destination, projectInputs } from "@jetanvil/discovery/deployment";
import { readManifest } from "@jetanvil/discovery/import";
import type { ProjectRos } from "./ros-workspace.ts";
import { WorkspaceBuilds, type ProjectBuild } from "./project-build.ts";
import type { ProjectEnvironment } from "./environments.ts";
import { gitProvenance, plainLabel, promptReleaseDetails } from "./release-metadata.ts";
import { gitStatusLabel, type ProjectDeliveryView } from "./protocol.ts";

export function directoryError(value: string) {
  if (!value) return;
  try {
    checkDeploymentDirectory(value);
  } catch (e) {
    return (e as Error).message;
  }
}

export function linkNameError(value: string) {
  if (value && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value))
    return "Use 1–64 ASCII letters, digits, dots, underscores or hyphens. Start with a letter or digit.";
}

// Send only the folder name, never its parents. Additional environments get distinct names.
export function defaultLinkName(root: string, project: ProjectDocument, environment: string) {
  const base =
    [basename(root), project.name].find((value) => value && !linkNameError(value)) ??
    "project-" + project.id!.slice(0, 8);
  if (environment === project.defaultEnvironment) return base;
  const suffix = "-" + environment;
  return suffix.length < 64 ? base.slice(0, 64 - suffix.length) + suffix : environment;
}

export function deliverySummary(plan: ProjectPlan, host: string) {
  const bytes = plan.needed.reduce((total, index) => total + plan.files[index]!.size, 0);
  const root = (plan.directory.startsWith("/") ? "" : "~/") + plan.directory;
  return {
    description: host + " · " + root + "/current",
    detail: [
      ...(!plan.current && plan.metadata?.name ? [plainLabel(plan.metadata.name)] : []),
      gitStatusLabel(plan.metadata, "preview"),
      ...(plan.linkName ? ["~/JetAnvil/" + plan.linkName] : []),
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
                : "Unlocked Python · Rollback unavailable",
          ]
        : []),
      ...(plan.untracked ? ["Untracked files remain in the old release only"] : []),
    ].join(" · "),
  };
}

/** Descriptive Quick Pick rows cannot grant approval. Keep omissions visible even for lock-only releases. */
export function deliveryReview(plan: ProjectPlan) {
  const metadata = !plan.current ? plan.metadata : undefined;
  return [
    ...(metadata?.name ? [{ label: "Release name", description: plainLabel(metadata.name) }] : []),
    ...(metadata?.notes ? [{ label: "Deployment notes", description: plainLabel(metadata.notes) }] : []),
    ...(plan.metadata
      ? [
          {
            label: plan.metadata.commit ? "Git commit" : "Git status",
            description: plan.metadata.commit
              ? plan.metadata.commit + (plan.metadata.dirty ? " · Uncommitted changes" : "")
              : gitStatusLabel(plan.metadata, "preview"),
            detail: plan.current
              ? "Local preview only. The published release keeps its original Git status."
              : undefined,
          },
        ]
      : []),
    ...(plan.linkPending
      ? [
          {
            label: "Update project link",
            description: "~/JetAnvil/" + plan.linkName,
            detail: "Follows the current release. Replaces the previous managed link for this deployment.",
          },
        ]
      : []),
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
  private draft: Pick<ReleaseMetadata, "name" | "notes"> = {};
  processError?: string;
  setupRecovery?: string;
  /** When the plan was read. An older one can miss files that changed outside VS Code. */
  comparedAt = 0;
  private readFrom = 0;
  python?: ProjectEnvironment;
  readonly build?: ProjectBuild;
  readonly settings;
  readonly root: string;
  readonly key: string;
  private readonly defaultLinkName: string;
  private readonly linkKey: string;
  constructor(
    private readonly file: string,
    private readonly yaml: string,
    private readonly project: ProjectDocument,
    private readonly environment: string,
    override: string | undefined,
    lock: string,
    builds = new WorkspaceBuilds(),
    readonly ros?: ProjectRos,
    private readonly preferences?: Memento,
  ) {
    this.key = project.id + "/" + environment;
    this.root = dirname(file);
    this.linkKey = "projectLinkName:" + this.key;
    const linkOverride = preferences?.get(this.linkKey);
    this.defaultLinkName = defaultLinkName(this.root, project, environment);
    this.settings = project.environments.get(environment)!.settings;
    this.build = builds.select(this.root, this.key, yaml, this.settings, ros?.view);
    this.view = {
      directory: "",
      linkName:
        typeof linkOverride === "string" && linkOverride && !linkNameError(linkOverride)
          ? linkOverride
          : this.defaultLinkName,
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

  /** A prompt only records the local preference. A fresh preview must authorize the remote write. */
  async chooseLinkName(
    prompt: (options: InputBoxOptions) => Thenable<string | undefined>,
    stillActive: () => boolean,
  ) {
    if (!this.preferences) return false;
    const value = await prompt({
      title: "JetAnvil · Project Link Name · " + this.project.name + " · " + this.environment,
      prompt:
        "Name under ~/JetAnvil/. Leave empty to restore " +
        this.defaultLinkName +
        ". Preview and confirm to apply on the device.",
      value: this.view.linkName,
      placeHolder: this.defaultLinkName,
      validateInput: linkNameError,
    });
    if (value === undefined || linkNameError(value) || !stillActive()) return false;
    const name = value && value !== this.defaultLinkName ? value : undefined;
    if (name === this.preferences.get(this.linkKey)) return false;
    this.clear();
    await this.preferences.update(this.linkKey, name);
    return true;
  }

  async chooseReleaseDetails(
    prompt: (options: InputBoxOptions) => Thenable<string | undefined>,
    stillActive: () => boolean,
  ) {
    const draft = await promptReleaseDetails(
      this.project.name + " · " + this.environment,
      this.draft,
      prompt,
      stillActive,
    );
    if (!draft || !stillActive()) return false;
    this.draft = draft;
    if (!this.approved?.current) {
      this.approved = undefined;
      if (!this.verified) delete this.view.plan;
    }
    return true;
  }

  clearDetails() {
    this.draft = {};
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
    return this.approved && (!this.approved.current || this.approved.linkPending) ? this.approved : undefined;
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

  /** Map a deployed path back to its source on this computer. */
  async localFile(path: string) {
    const entry = (await projectInputs(this.root, this.settings)).find((file) => file.path === path);
    return entry && join(this.root, entry.source);
  }

  /** Never restart a running project on a stale local tree or a different remote release. */
  async recheck(client: SSHConnection, signal: AbortSignal) {
    const approved = this.verified;
    if (!approved?.previous) throw Error("Verify the active release first.");
    try {
      const { target, sources, root, debugSources } = await this.inputs(signal, client);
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

  /** Python programs of the current files that start with the environment of the project, as a verified release
   * reports its own. */
  get nodes() {
    return this.python?.view.mode === "ros2" ? this.build?.scripts : undefined;
  }

  clear(error?: string) {
    this.processError = undefined;
    this.verified = undefined;
    this.approved = undefined;
    delete this.view.progress;
    delete this.view.plan;
    delete this.view.libraryWarning;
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

  async savedProject() {
    await this.checkConfig();
    return this.project;
  }

  async runBuild(signal: AbortSignal, onLog: (line: string) => void, target?: SSHConnection) {
    if (!this.build?.plan) throw Error("Select a supported build system in jetanvil.yaml.");
    this.clear();
    await this.checkConfig();
    const sources = await projectInputs(this.root, this.settings);
    signal.throwIfAborted();
    await this.build.run(sources, signal, onLog, target);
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

  private async inputs(signal: AbortSignal, client: SSHConnection, architecture?: string) {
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
    const built = await this.build?.verified(sources, signal, architecture, client);
    const runtime = this.settings.runtime;
    if (!built && runtime?.type === "binary" && (architecture === "amd64" || architecture === "arm64")) {
      const entry = sources.find((item) => item.path === runtime.entry);
      const machine = entry && (await binaryMachine(join(this.root, entry.source), { noFollow: true }));
      if (machine && (architecture === "amd64" ? machine.startsWith("arm") : machine.startsWith("x86")))
        throw Error(
          "The binary entry is " +
            machine +
            ", but this SSH host is " +
            architecture +
            ". Rebuild with a matching toolchain or set build.location to target.",
        );
    }
    return {
      target,
      sources: built?.sources ?? sources,
      root: built?.root ?? this.root,
      debugSources: { root: this.root, files: sources, compiledSourceRoot: built?.compiledSourceRoot },
    };
  }

  /** VS Code reports a save after the file was written. The plan can cover that version already, and then the
   * report changes nothing. File times lag a few milliseconds behind the clock. */
  covers(file: string) {
    try {
      return !!this.view.plan && statSync(file).mtimeMs + 20 < this.readFrom;
    } catch {
      return false;
    }
  }

  /** Both sides read every selected file, so a large selection is compared only on request. */
  async exceeds(limit: number) {
    let total = 0;
    for (const { source } of await projectInputs(this.root, this.settings))
      if ((total += (await stat(join(this.root, source))).size) > limit) return true;
    return false;
  }

  get setupTarget() {
    return { projectId: this.project.id!, environment: this.environment, directory: this.view.directory };
  }

  /** Keep the candidate binding separate from the current lock and ordinary Deploy approvals. */
  async setupFiles(
    client: SSHConnection,
    binding: Extract<DeploymentBinding, { kind: "locked" }>,
    signal: AbortSignal,
    progress: (event: ProjectProgress) => void,
    architecture?: string,
  ) {
    if (this.view.blocked || this.build?.plan?.location === "target")
      throw Error(this.view.blocked ?? "Build on the device separately before deploying.");
    const { root, sources, target } = await this.inputs(signal, client, architecture);
    const link = this.view.linkName;
    const transport = new ProjectTransport(client, root);
    const details = async () => ({ ...this.draft, ...(await gitProvenance(this.root, signal)) });
    const metadata = await details();
    const preview = () => transport.preview(target, sources, signal, progress, binding, link, metadata);
    const plan = await preview();
    if (plan.removed.length)
      throw Error("This deployment removes files. Review the changes and deploy separately.");
    const changed = () => Error("The deployment changed. Preview setup again.");
    const local = async () => {
      const now = await this.inputs(signal, client, architecture);
      if (
        link !== this.view.linkName ||
        root !== now.root ||
        !isDeepStrictEqual(now.target, target) ||
        !isDeepStrictEqual(sources, now.sources) ||
        !isDeepStrictEqual(metadata, await details())
      )
        throw changed();
    };
    return {
      plan,
      async check() {
        await local();
        if (!isDeepStrictEqual(plan, await preview())) throw changed();
      },
      async sync(hooks: ProjectCommitHooks) {
        await local();
        return transport.sync(target, sources, plan, signal, progress, binding, link, metadata, {
          ...hooks,
          async beforeCommit() {
            await local();
            await hooks.beforeCommit();
          },
        });
      },
    };
  }

  async transfer(
    client: SSHConnection,
    write: boolean,
    signal: AbortSignal,
    progress: (event: ProjectProgress) => void,
    architecture?: string,
    background?: boolean,
  ) {
    const approved = this.pending;
    if (this.view.blocked || (write && !approved)) throw Error(this.view.blocked ?? "Preview changes again.");
    const started = Date.now();
    this.clear();
    const { target, sources, root } = await this.inputs(signal, client, architecture);
    const binding = await this.deploymentBinding();
    const metadata =
      write && approved?.current
        ? approved.metadata
        : { ...this.draft, ...(await gitProvenance(this.root, signal)) };
    const transport = new ProjectTransport(client, root);
    const plan = write
      ? await transport.sync(
          target,
          sources,
          approved!,
          signal,
          progress,
          binding,
          this.view.linkName,
          metadata,
        )
      : await transport.preview(
          target,
          sources,
          signal,
          progress,
          binding,
          this.view.linkName,
          metadata,
          background,
        );
    signal.throwIfAborted();
    this.comparedAt = Date.now();
    this.readFrom = started;
    if (write && !approved?.current) this.clearDetails();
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
    if (write && approved?.current && approved.linkPending) this.view.plan.linkUpdated = true;
    if (write) this.view.plan.removed = approved!.removed;
    delete this.view.progress;
    return plan;
  }
}
