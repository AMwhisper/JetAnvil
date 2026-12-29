import type { AptPlan, SSHConnection } from "@jetanvil/controller";
import { planAptEnvironment, type EnvironmentRequest, type ProjectDocument } from "@jetanvil/core";
import type { Catalog } from "./foundation.ts";
import type { AptView } from "./protocol.ts";

type Channel = Pick<SSHConnection, "inspectApt" | "installApt">;
type Phase = "build" | "deploy" | "run";

/** Device-wide, never keyed just by the selected row. Only this host retains owner identities. */
export class WorkspaceApt {
  readonly signature: string;
  readonly definition;
  readonly declarations: AptView["declarations"];
  private readonly architecture?: string;
  private checkedOn?: Channel;
  view: AptView;

  constructor(project: ProjectDocument, name: string, file: string, catalog?: Catalog) {
    const members = catalog?.plan.members ?? [
      { alias: project.name, project, environment: project.environments.get(name)! },
    ];
    const aliases = new Map<string, string>();
    const requests: EnvironmentRequest[] = [];
    for (const member of members) {
      const { project, environment, alias } = member;
      if (project.version !== 2 || !project.id) continue;
      aliases.set(project.id + "/" + environment.name, alias + " · " + environment.name);
      requests.push({ projectId: project.id, environment: environment.name, settings: environment.settings });
    }
    const definition = planAptEnvironment(requests);
    // Never plan a write against a partial workspace, even if the active member loaded correctly.
    const incomplete =
      members.length !== requests.length ||
      catalog?.plan.issues.some((i) =>
        [
          "missing-project",
          "upgrade-required",
          "identity-mismatch",
          "unknown-environment",
          "target-conflict",
        ].includes(i.code),
      ) ||
      (catalog && members.length !== catalog.roots.size);
    if (definition.declarations.length && incomplete)
      definition.blocked = "Resolve missing or incompatible workspace members before checking APT.";
    this.definition = definition;
    this.architecture =
      catalog?.plan.target?.architecture ??
      requests.find((r) => r.settings.target?.architecture)?.settings.target?.architecture;
    this.declarations = definition.declarations.map((d) => ({
      ...d,
      owner: aliases.get(d.owner) ?? d.owner,
    }));
    this.signature = JSON.stringify([
      file,
      name,
      project.id,
      catalog?.config,
      catalog?.plan.profile,
      [...(catalog?.roots ?? [])],
      [...aliases],
      definition,
      this.architecture,
    ]);
    this.view = this.initial();
  }

  private initial(): AptView {
    const { blocked, requirements } = this.definition;
    return {
      declarations: this.declarations,
      status: blocked ? "blocked" : requirements.length ? "unchecked" : "empty",
      error: blocked,
    };
  }

  affects(key: string, phase: Phase) {
    return this.definition.declarations.some((d) => d.owner === key && d.phase === phase && (phase !== "build" || d.targetBuild === true));
  }

  private restriction(plan: AptPlan) {
    if (plan.status !== "missing") return;
    const missing = new Set(plan.packages.filter((p) => p.status === "missing").map((p) => p.name));
    const denied = this.declarations.filter(
      (d) => (d.phase !== "build" || d.targetBuild) && !d.allowChanges && missing.has(d.name),
    );
    if (denied.length)
      return (
        "Read-only requirements · " +
        [...new Set(denied.map((d) => d.owner + " · " + d.name))].join(", ") +
        ". Review isolation.system.allowChanges and frozen locks."
      );
  }

  async inspect(client: Channel, signal: AbortSignal, notify: () => void) {
    if (this.definition.blocked || !this.definition.requirements.length) return;
    this.checkedOn = undefined;
    this.view = { ...this.initial(), status: "checking" };
    notify();
    try {
      const plan = await client.inspectApt({ requirements: this.definition.requirements }, signal);
      signal.throwIfAborted();
      this.checkedOn = client;
      if (this.architecture && this.architecture !== plan.architecture) {
        const reason =
          "Device architecture " +
          plan.architecture +
          " does not match the project target " +
          this.architecture +
          ". Check the SSH host.";
        this.view = {
          declarations: this.declarations,
          status: "blocked",
          error: reason,
          plan: { ...plan, status: "blocked", install: [], reason },
        };
        return this.view.plan;
      }
      this.view = {
        declarations: this.declarations,
        status: plan.status,
        plan,
        error: plan.reason,
        installBlocked: this.restriction(plan),
      };
      return plan;
    } catch (error) {
      this.view = signal.aborted
        ? this.initial()
        : { declarations: this.declarations, status: "error", error: (error as Error).message };
      throw error;
    }
  }

  review(client: Channel, digest: string) {
    const { status, plan, installBlocked } = this.view;
    if (
      !plan ||
      status !== "missing" ||
      client !== this.checkedOn ||
      plan.digest !== digest ||
      installBlocked
    )
      throw Error(installBlocked ?? "Check the APT plan again before installing.");
    return plan;
  }

  async install(client: Channel, digest: string, signal: AbortSignal, notify: () => void) {
    signal.throwIfAborted();
    const approved = this.review(client, digest);
    this.checkedOn = undefined;
    this.view = { ...this.view, status: "installing" };
    notify();
    try {
      const plan = await client.installApt({ requirements: this.definition.requirements, digest }, signal);
      signal.throwIfAborted();
      if (plan.status !== "ready") throw Error("APT could not verify all installed packages.");
      this.view = { declarations: this.declarations, status: plan.status, plan, installed: approved.install };
      return plan;
    } catch (error) {
      const reason = signal.aborted ? "Connection or operation interrupted." : (error as Error).message;
      this.view = {
        declarations: this.declarations,
        status: "error",
        error: reason + " Check system packages before retrying.",
      };
      throw error;
    }
  }
}
