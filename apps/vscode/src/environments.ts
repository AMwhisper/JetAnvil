import { join } from "node:path";
import {
  analyzeDependencies,
  planPythonEnvironment,
  type DependencyAssessment,
  type EnvironmentRequest,
  type ProjectDocument,
} from "@jetanvil/core";
import type { PythonEnvironmentSpec, SSHConnection } from "@jetanvil/controller";
import type { Catalog } from "./foundation.ts";
import type { EnvironmentView, ExplorerView } from "./protocol.ts";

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

/** A choice of package source lives only for the current host and unchanged plan. */
export class ProjectEnvironment {
  readonly key: string;
  readonly signature: string;
  readonly spec?: PythonEnvironmentSpec;
  readonly blocked?: string;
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
    this.blocked = blocked;
    const error =
      blocked ??
      (mode === "system" && requirements.length
        ? "System Python is managed manually. JetAnvil will not install packages into it."
        : undefined);
    if (!error && requirements.length && mode !== "system") this.spec = { mode, source, requirements };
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
      catalog?.config.workspace.id,
      catalog?.plan.profile,
    ]);
  }

  get summary() {
    return [
      this.view.mode,
      this.view.source === "pypi" ? "PyPI (network)" : "~/.jetanvil/wheels (offline)",
      ...this.view.requirements,
    ].join(" · ");
  }

  async update(
    client: Pick<SSHConnection, "inspectEnvironment" | "installEnvironment">,
    install: boolean,
    signal: AbortSignal,
    publish?: () => void,
  ) {
    if (!this.spec) throw Error(this.view.error ?? "No managed Python requirements.");
    if (install && this.view.status === "changed")
      throw Error("Inspect the changed environment before installing.");
    signal.throwIfAborted();
    const { projectId, environment } = this.request;
    const input = { projectId, environment, ...this.spec };
    const { assessments } = this.view;
    const base = { ...this.spec, assessments };
    this.view = { ...base, status: install ? "installing" : "checking" };
    publish?.();
    try {
      const result = await (install
        ? client.installEnvironment(input, signal)
        : client.inspectEnvironment(input, signal));
      signal.throwIfAborted();
      const { status, directory, pythonVersion, fingerprint, packages, reused } = result;
      this.view = { ...base, status, directory, pythonVersion, fingerprint, packages, reused };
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
  private entries = new Map<string, ProjectEnvironment>();
  private definitions?: [ProjectDocument, string, string, Catalog | undefined];

  configure(active: ProjectDocument, name: string, file: string, catalog?: Catalog) {
    this.definitions = [active, name, file, catalog];
    const entries = new Map<string, ProjectEnvironment>();
    const add = (
      project: ProjectDocument,
      environment: string,
      path: string,
      settings?: EnvironmentRequest["settings"],
    ) => {
      if (project.version !== 2 || !project.id) return;
      settings ??= project.environments.get(environment)?.settings;
      if (!settings) return;
      const next = new ProjectEnvironment(
        { projectId: project.id, environment, settings },
        project,
        path,
        catalog,
      );
      const old = this.get(next.key);
      entries.set(next.key, old?.signature === next.signature ? old : next);
    };
    if (catalog) {
      for (const m of catalog.plan.members)
        add(
          m.project,
          m.environment.name,
          join(catalog.roots.get(m.alias)!, "jetanvil.yaml"),
          m.environment.settings,
        );
    } else add(active, name, file);
    this.entries = entries;
  }

  reset() {
    this.entries.clear();
    if (this.definitions) this.configure(...this.definitions);
  }

  get(key: string) {
    return this.entries.get(key);
  }

  setSource(key: string, source: EnvironmentView["source"]) {
    const old = this.get(key);
    if (!old?.spec || old.spec.source === source) return;
    old.spec.source = source;
    old.view = { ...old.spec, assessments: old.view.assessments, status: "unchecked" };
  }

  decorate(view: ExplorerView) {
    for (const row of view.rows) if (row.member) row.dependencies = this.get(row.key)?.view;
  }

  async inspectAll(
    client: Pick<SSHConnection, "inspectEnvironment" | "installEnvironment">,
    signal: AbortSignal,
  ) {
    for (const entry of this.entries.values()) {
      if (entry.spec) {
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
