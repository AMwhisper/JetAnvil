import { isDeepStrictEqual } from "node:util";
import type { ProjectTarget, ServiceOrchestration, ServiceStatus, SSHConnection } from "@jetanvil/controller";
import { destination } from "@jetanvil/discovery/deployment";
import type { Catalog } from "./foundation.ts";
import type { ExplorerRow, OrchestrationMessage, OrchestrationView } from "./protocol.ts";
import { serviceRunning } from "./protocol.ts";
import { WorkspaceCheckpoint } from "./workspace-checkpoint.ts";
import type { BackgroundService } from "./service.ts";

type Action = Extract<OrchestrationMessage["action"], "start" | "stop">;
export type ServiceStep = {
  key: string;
  alias: string;
  target: ProjectTarget;
  plan: ServiceOrchestration;
  dependencies: string[];
};
const identity = (target: ProjectTarget) => target.projectId + "/" + target.environment;
const healthy = (status?: ServiceStatus) => status?.state === "active" && status.health?.state === "healthy";
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Bind Core's ordered aliases to the selected project's saved destination on this host.
 * Never compile a partial graph when a root is missing or a session override is active. */
export function serviceGroup(catalog?: Catalog, overrides: ReadonlyMap<string, string> = new Map()) {
  if (!catalog?.plan.services) return;
  const { plan, config, roots } = catalog;
  const steps: ServiceStep[] = [];
  const scope = [config.workspace.id, plan.profile ?? "", plan.deviceId ?? plan.device ?? ""];
  let issue: string | undefined;
  try {
    const targets = new Map<string, ProjectTarget>();
    for (const { alias, dependsOn, health } of catalog.plan.services) {
      const member = plan.members.find((m) => m.alias === alias);
      const root = roots.get(alias);
      if (!member || !root)
        throw Error("Resolve the workspace member " + alias + " before managing this group.");
      const { projectId, environment, directory } = destination(member.project, member.environment.name);
      const target = { projectId, environment, directory };
      const key = identity(target);
      if (overrides.has(key))
        throw Error("Clear the temporary deployment directory for " + alias + " first.");
      targets.set(alias, target);
      scope.push(root);
      const dependencies = dependsOn.map((name) => {
        const dependency = targets.get(name);
        if (!dependency) throw Error("Missing service dependency: " + name);
        return dependency;
      });
      steps.push({ key, alias, target, dependencies: dependsOn, plan: { dependsOn: dependencies, health } });
    }
  } catch (error) {
    steps.length = 0;
    issue = describe(error);
  }
  return new ServiceGroup(steps, scope, issue);
}

/** The installed graph can outlive its workspace. Always show the actual device policy,
 * and require an explicit stopped-service update before applying a different group. */
export function decorateInstalled(rows: ExplorerRow[]) {
  for (const row of rows) {
    const view = row.service;
    if (!view?.status?.revision) continue;
    const users = rows.filter((candidate) =>
      candidate.service?.status?.orchestration?.dependsOn.some((d) => identity(d) === row.key),
    );
    if (users.length)
      view.removeBlocked =
        "Remove dependent services first: " + users.map((r) => r.alias ?? r.name).join(", ") + ".";
    const dependencies = view.status.orchestration?.dependsOn ?? [];
    for (const dependency of dependencies) {
      const upstream = rows.find(
        (r) => r.key === identity(dependency) && r.directory === dependency.directory,
      );
      // A different profile may not expose this member. The installed launcher still checks it.
      if (upstream && !healthy(upstream.service?.status)) {
        view.startBlocked = "Waiting for a healthy dependency: " + (upstream.alias ?? upstream.name) + ".";
        break;
      }
    }
  }
}

type Member = ServiceStep & { service: BackgroundService; revision: string | null };
type Control = Pick<SSHConnection, "controlService" | "serviceStatus">;
export class ServiceGroup {
  readonly checkpoint: WorkspaceCheckpoint;
  readonly progress: Pick<OrchestrationView, "busy" | "current" | "error" | "message"> = {};
  constructor(
    readonly steps: ServiceStep[],
    private readonly scope: string[],
    private readonly issue?: string,
  ) {
    this.checkpoint = new WorkspaceCheckpoint(steps, scope);
  }

  matches(saved?: ServiceGroup) {
    return (
      !!saved &&
      !this.issue &&
      !saved.issue &&
      isDeepStrictEqual(this.scope, saved.scope) &&
      isDeepStrictEqual(this.steps, saved.steps)
    );
  }

  view(rows: ExplorerRow[]): OrchestrationView {
    let startBlocked = this.issue;
    let stopBlocked = this.issue;
    let needsStart = false;
    let needsStop = false;
    const order: string[] = [];
    if (this.issue) {
      for (const row of rows) if (row.service) row.service.installBlocked = this.issue;
    }
    for (const step of this.steps) {
      const { key, alias } = step;
      const row = rows.find((r) => r.key === key && r.member);
      if (row) order.push(key);
      if (!row?.service || row.directory !== step.target.directory) {
        startBlocked ??= "Refresh " + alias + " to check its service.";
        stopBlocked ??= startBlocked;
        continue;
      }
      const view = row.service;
      const status = view.status;
      view.plan = step.plan;
      view.dependencies = step.dependencies;
      view.mismatch = !!status?.revision && !isDeepStrictEqual(status.orchestration, step.plan);
      for (const dependency of step.dependencies) {
        const upstream = rows.find((r) => r.alias === dependency)?.service;
        if (!upstream?.status?.orchestration || upstream.mismatch) {
          view.installBlocked = "Install or update " + dependency + " first.";
          break;
        }
      }
      if (!status?.available || view.busy || status.state === "deactivating") {
        startBlocked ??=
          status?.available === false
            ? "This SSH account has no available systemd user manager."
            : "Wait for a service status from " + alias + ".";
        stopBlocked ??= "Check " + alias + " before stopping the group.";
        continue;
      }
      if (!status.revision) {
        startBlocked ??= "Install the service for " + alias + " first.";
        continue;
      }
      if (view.mismatch) {
        startBlocked ??= "Update the service for " + alias + " to match this profile.";
        stopBlocked ??= "The installed graph differs. Stop services individually.";
        continue;
      }
      if (status.state !== "inactive") needsStop = true;
      if (healthy(status)) continue;
      needsStart = true;
      if (serviceRunning(status))
        startBlocked ??= "Wait for " + alias + " to become healthy or stop it first.";
      else if (row.busy || (row.app && ["starting", "running", "stopping"].includes(row.app.status)))
        startBlocked ??= "Stop the interactive application for " + alias + " first.";
    }
    if (!needsStart) startBlocked ??= "All services are healthy.";
    if (!needsStop) stopBlocked ??= "No services to stop.";
    return { order, startBlocked, stopBlocked, ...this.checkpoint.view(rows), ...this.progress };
  }

  /** Read every installed supervisor again, including when an upstream check fails. */
  async check(
    lookup: (key: string) => BackgroundService | undefined,
    client: Control,
    signal: AbortSignal,
    guard: () => void,
    update: () => void,
  ) {
    const issues: string[] = [];
    for (const step of this.steps) {
      guard();
      this.progress.current = step.key;
      update();
      const service = lookup(step.key);
      await service?.read(client, signal);
      guard();
      const status = service?.view.status;
      if (!status?.revision || !isDeepStrictEqual(status.orchestration, step.plan))
        issues.push(step.alias + " (check installation)");
      else if (!healthy(status))
        issues.push(step.alias + " (" + (status.health?.state ?? status.state) + ")");
    }
    this.progress.message = issues.length
      ? "Not ready · " + issues.join(", ")
      : "All " + this.steps.length + " services passed their health checks.";
    return { action: "check", healthy: !issues.length };
  }

  /** Snapshot all revisions before prompting. Never widen a group from Webview inputs. */
  prepare(action: Action, rows: ExplorerRow[], lookup: (key: string) => BackgroundService | undefined) {
    const view = this.view(rows);
    if (view.busy || (action === "start" ? view.startBlocked : view.stopBlocked)) return;
    const members: Member[] = [];
    for (const step of this.steps) {
      const service = lookup(step.key);
      const status = rows.find((r) => r.key === step.key)?.service?.status;
      if (!service || !status || service.view.status?.revision !== status.revision) return;
      members.push({ ...step, service, revision: status.revision });
    }
    return action === "stop" ? members.reverse() : members;
  }

  async run(
    action: Action,
    members: Member[],
    client: Control,
    signal: AbortSignal,
    guard: () => void,
    update: () => void,
    event: (key: string, text: string) => void,
  ) {
    const progress = this.progress;
    progress.busy = action;
    progress.error = progress.message = undefined;
    const completed: string[] = [];
    let label = "Group";
    let pending: BackgroundService | undefined;
    const check = () => {
      signal.throwIfAborted();
      guard();
    };
    const observe = async (member: Member) => {
      check();
      await member.service.read(client, signal);
      check();
      const status = member.service.view.status;
      if (
        !status?.available ||
        status.revision !== member.revision ||
        (status.revision && !isDeepStrictEqual(status.orchestration, member.plan))
      )
        throw Error(member.alias + " changed or could not be checked. Refresh the group.");
      return status;
    };
    try {
      // Verify the entire selection before the first mutation. The Runner checks
      // each revision again while holding the unit lock and gates actual startup.
      for (const member of members) await observe(member);
      for (const member of members) {
        label = member.alias;
        progress.current = member.key;
        update();
        const status = await observe(member);
        if (!member.revision || (action === "stop" && status.state === "inactive")) continue;
        if (action === "start") {
          if (healthy(status)) continue;
          if (serviceRunning(status)) throw Error("The service is already starting or recovering.");
          for (const dependency of member.dependencies) {
            const upstream = members.find((s) => s.alias === dependency)!;
            if (!healthy(await observe(upstream)))
              throw Error("Dependency " + dependency + " is not healthy.");
          }
        }
        check();
        const { service, key } = member;
        service.clearLogs();
        service.view.message = service.view.error = undefined;
        pending = service;
        const result = await client.controlService(
          { ...member.target, action, expected: member.revision },
          signal,
        );
        check();
        service.view.status = result;
        pending = undefined;
        if (action === "start" ? !healthy(result) : result.state !== "inactive")
          throw Error(action === "start" ? "Service did not become healthy." : "Service has not stopped.");
        completed.push(label);
        event(key, "Service group · " + (action === "start" ? "Healthy" : "Stopped"));
      }
      for (const member of members) {
        if (!member.revision) continue;
        const status = await observe(member);
        if (action === "start" ? !healthy(status) : status.state !== "inactive")
          throw Error(member.alias + " changed during the operation. Refresh the group.");
      }
      progress.message =
        (action === "start" ? "Started" : "Stopped") +
        " " +
        completed.length +
        " of " +
        members.length +
        " services." +
        (completed.length < members.length ? " Other services were already in the requested state." : "");
      return { action, completed };
    } catch (error) {
      pending?.invalidate();
      const reason = signal.aborted ? "Operation interrupted." : describe(error);
      progress.error =
        label +
        " · " +
        reason +
        (completed.length ? " Completed: " + completed.join(", ") + "." : "") +
        " Check service status before retrying.";
      // The remote action may have reached systemd even if its reply was lost.
      // Refresh observations only. Never replay a write or undo a live prerequisite.
      for (const member of members) {
        if (signal.aborted) break;
        try {
          await observe(member);
        } catch {
          break;
        }
      }
    } finally {
      progress.busy = progress.current = undefined;
    }
  }
}
