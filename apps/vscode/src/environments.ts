import { join } from "node:path";
import type { Fit } from "@jetanvil/discovery/fit";
import type { Memento } from "vscode";
import {
  analyzeDependencies,
  lockModes,
  planPythonEnvironment,
  type DependencyAssessment,
  type EnvironmentRequest,
  type ProjectDocument,
} from "@jetanvil/core";
import { WorkspaceApt } from "./apt.ts";
import { WorkspaceJetPack } from "./jetpack.ts";
import { PythonVersions } from "./python-lock.ts";
import type { PythonEnvironmentSpec, PythonEnvironmentResult, SSHConnection } from "@jetanvil/controller";
import type { Catalog } from "./foundation.ts";
import type { EnvironmentView, ExplorerView } from "./protocol.ts";

type SourcePreferences = { scope: string; storage: Pick<Memento, "get" | "update"> };
const sourceKey = (scope: string, key: string) => "pythonSource.v1." + scope + "." + key;

export function dependencyViews(
  dependencies: DependencyAssessment[],
  project: ProjectDocument,
  catalog?: Catalog,
) {
  return dependencies.map((d) => ({
    key: d.key,
    status: d.status,
    reason: d.reason,
    requirements: d.requirements.map((r) => {
      const owner =
        catalog?.plan.members.find((m) => m.project.id === r.owner.split("/")[0])?.alias ?? project.name;
      return [owner, r.phase, r.version ?? "any", r.scope].join(" · ");
    }),
  }));
}

/** A live observation belongs to one connection and one unchanged plan. */
export class ProjectEnvironment {
  readonly key: string;
  readonly signature: string;
  readonly spec?: PythonEnvironmentSpec;
  readonly versions?: PythonVersions;
  private readonly planError?: string;
  /** What the project asks for. An existing lock keeps the mode that it was made for. */
  private readonly mode?: PythonEnvironmentSpec["mode"];
  get blocked() {
    return this.planError ?? this.versions?.view.blocked;
  }
  view: EnvironmentView;

  constructor(
    private readonly request: EnvironmentRequest,
    project: ProjectDocument,
    file: string,
    catalog?: Catalog,
  ) {
    const source = "wheelhouse";
    const { projectId, environment } = request;
    this.key = projectId + "/" + environment;
    const assessments = (catalog?.dependencies ?? analyzeDependencies([request])).filter(
      (d) => !d.requirements.length || d.requirements.some((r) => r.owner === this.key),
    );
    const { mode, requirements, blocked } = planPythonEnvironment(request, assessments);
    this.planError = blocked;
    const error =
      blocked ??
      (mode === "system" && requirements.length
        ? "System Python is managed manually. JetAnvil will not install packages into it."
        : undefined);
    if (!error && requirements.length && mode !== "system") {
      this.mode = mode;
      this.spec = { mode, source, requirements };
    }
    if (this.spec) this.versions = new PythonVersions(request, file);
    this.view = {
      mode,
      source,
      requirements,
      assessments: dependencyViews(assessments, project, catalog),
      status: error ? "blocked" : requirements.length ? "unchecked" : "empty",
      error,
    };
    this.signature = JSON.stringify([
      file,
      project.name,
      this.key,
      this.view,
      // The same plan can accept another lock.
      lockModes(request),
      request.settings.lock?.mode,
      catalog?.config.workspace.id,
      catalog?.plan.profile,
    ]);
  }

  bindLock(result?: PythonEnvironmentResult) {
    if (!this.spec || !this.versions) return;
    const { current, view } = this.versions;
    if (view.state === "locked" && current) {
      this.spec.lock = current.lock;
      this.spec.mode = current.mode;
      // Reading a lock never opts a host into PyPI. A confirmed update or
      // rollback selects the source of the environment just verified.
      if (result) this.spec.source = current.source;
    } else {
      delete this.spec.lock;
      this.spec.mode = this.mode!;
    }
    this.clearObservation();
    if (result) this.observe(result);
  }

  clearObservation() {
    const { requirements, assessments } = this.view;
    const { mode, source } = this.spec!;
    this.view = { mode, requirements, assessments, source, status: "unchecked" };
  }
  private observe(result: PythonEnvironmentResult) {
    const { status, directory, pythonVersion, fingerprint, packages, reused } = result;
    this.view = { ...this.view, status, directory, pythonVersion, fingerprint, packages, reused };
  }

  /** The input of a new lock. */
  get lockInput(): PythonEnvironmentSpec | undefined {
    return this.spec && { ...this.spec, mode: this.mode! };
  }

  get summary() {
    return this.describe(this.view.mode);
  }
  describe(mode: EnvironmentView["mode"]) {
    return [
      mode,
      this.view.source === "pypi" ? "PyPI (network)" : "~/.jetanvil/wheels (offline)",
      ...(this.versions?.current ? ["Lock " + this.versions.current.digest.slice(0, 12)] : []),
      ...this.view.requirements,
    ].join(" · ");
  }

  /** Capture source and pins independently of the live configuration. A successful
   * preview must not publish a lock or change the currently observed environment. */
  setupInput(checks: Fit["importChecks"]) {
    if (this.blocked) throw Error(this.blocked);
    if (!this.spec || this.spec.mode !== "isolated" || this.view.status === "changed")
      throw Error("Review the isolated Python environment before setup.");
    const { projectId, environment } = this.request;
    const names = new Set(this.spec.requirements.map((r) => r.split(/[<>=]/, 1)[0]!));
    const imports = (checks ?? []).filter((c) => names.has(c.name)).map((c) => c.module);
    return {
      request: { projectId, environment, ...structuredClone(this.spec) },
      imports: [...new Set(imports)].sort(),
    };
  }

  async update(
    client: Pick<SSHConnection, "inspectEnvironment" | "installEnvironment">,
    install: boolean,
    signal: AbortSignal,
    publish?: () => void,
  ) {
    if (this.blocked) throw Error(this.blocked);
    if (!this.spec) throw Error(this.view.error ?? "No managed Python requirements.");
    if (install && this.view.status === "changed")
      throw Error("Inspect the changed environment before installing.");
    signal.throwIfAborted();
    const { projectId, environment } = this.request;
    const input = { projectId, environment, ...this.spec };
    const { assessments, mode, source, requirements } = this.view;
    const base = { mode, source, requirements, assessments };
    this.view = { ...base, status: install ? "installing" : "checking" };
    publish?.();
    try {
      const result = await (install
        ? client.installEnvironment(input, signal)
        : client.inspectEnvironment(input, signal));
      signal.throwIfAborted();
      this.observe(result);
      return result;
    } catch (error) {
      this.view = signal.aborted
        ? { ...base, status: "unchecked" }
        : {
            ...base,
            status: "error",
            error: error instanceof Error ? error.message : "Python environment operation failed.",
          };
      throw error;
    }
  }
}

export class ProjectEnvironments {
  registry?: WorkspaceJetPack;
  apt?: WorkspaceApt;
  private entries = new Map<string, ProjectEnvironment>();
  private preferences?: SourcePreferences;
  private definitions?: Parameters<ProjectEnvironments["configure"]>;

  configure(
    active: ProjectDocument,
    name: string,
    file: string,
    catalog?: Catalog,
    preferences?: SourcePreferences,
    node?: boolean,
  ) {
    if (preferences?.scope !== this.preferences?.scope || preferences?.storage !== this.preferences?.storage)
      this.entries.clear();
    this.preferences = preferences;
    this.definitions = [active, name, file, catalog, undefined, node];
    this.registry = new WorkspaceJetPack(active, name, catalog);
    this.apt = new WorkspaceApt(active, name, file, catalog);
    const entries = new Map<string, ProjectEnvironment>();
    const add = (
      project: ProjectDocument,
      environment: string,
      path: string,
      settings?: EnvironmentRequest["settings"],
      starts = node,
    ) => {
      if (project.version !== 2 || !project.id) return;
      settings ??= project.environments.get(environment)?.settings;
      if (!settings) return;
      const next = new ProjectEnvironment(
        { projectId: project.id, environment, settings, node: starts },
        project,
        path,
        catalog,
      );
      const old = this.get(next.key);
      if (old?.signature === next.signature) {
        entries.set(next.key, old);
        return;
      }
      // Keep the preference out of the manifest signature. Unknown stored values
      // and workspaces without an authenticated target stay offline.
      if (
        next.spec &&
        preferences?.scope &&
        preferences.storage.get(sourceKey(preferences.scope, next.key)) === "pypi"
      ) {
        next.spec.source = "pypi";
        next.clearObservation();
      }
      entries.set(next.key, next);
    };
    if (catalog) {
      for (const m of catalog.plan.members)
        add(
          m.project,
          m.environment.name,
          join(catalog.roots.get(m.alias)!, "jetanvil.yaml"),
          m.environment.settings,
          catalog.nodes.has(m.alias),
        );
    } else add(active, name, file);
    this.entries = entries;
  }

  async loadLocks(storage: Parameters<PythonVersions["load"]>[0]) {
    for (const entry of this.entries.values()) {
      if (await entry.versions?.load(storage)) entry.bindLock();
    }
  }
  lockFor(path: string) {
    return [...this.entries.values()].find((e) => e.versions?.path === path)?.versions;
  }
  reset() {
    // Detach late replies from any operation on the old host.
    this.entries.clear();
    this.registry = undefined;
    this.apt = undefined;
    if (this.definitions) this.configure(...this.definitions);
  }

  get(key: string) {
    return this.entries.get(key);
  }

  setSource(key: string, source: EnvironmentView["source"]) {
    const old = this.get(key);
    if (!old?.spec || old.spec.source === source) return;
    old.spec.source = source;
    old.versions?.discard();
    old.clearObservation();
  }

  async rememberSource(entry: ProjectEnvironment) {
    const prefs = this.preferences;
    if (!prefs?.scope || !entry.spec || this.get(entry.key) !== entry) return;
    const key = sourceKey(prefs.scope, entry.key);
    if (prefs.storage.get(key) !== entry.spec.source) await prefs.storage.update(key, entry.spec.source);
  }

  /** The versions of an adaptation check come from PyPI. An earlier choice of the user stays. */
  async usePyPI(key: string) {
    const prefs = this.preferences;
    if (!prefs?.scope || prefs.storage.get(sourceKey(prefs.scope, key)) !== undefined) return;
    await prefs.storage.update(sourceKey(prefs.scope, key), "pypi");
    this.setSource(key, "pypi");
  }

  decorate(view: ExplorerView) {
    if (this.registry?.applicable) view.jetpack = this.registry.view;
    if (this.apt) view.apt = this.apt.view;
    for (const row of view.rows) {
      const entry = row.member && this.get(row.key);
      if (entry) row.dependencies = { ...entry.view, versions: entry.versions?.view };
    }
  }

  async inspectAll(
    client: Pick<SSHConnection, "inspectEnvironment" | "installEnvironment">,
    signal: AbortSignal,
  ) {
    for (const entry of this.entries.values()) {
      if (entry.spec && !entry.blocked) {
        // Each failed inspection is displayed on its own row. Others remain usable.
        try {
          await entry.update(client, false, signal);
        } catch {
          signal.throwIfAborted();
        }
      }
    }
  }
}
