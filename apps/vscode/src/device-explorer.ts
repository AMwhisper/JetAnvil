import { serviceGroup, decorateInstalled, type ServiceGroup } from "./orchestration.ts";
import { BackgroundService } from "./service.ts";
import { serviceRunning } from "./protocol.ts";
import { ReleaseHistory } from "./release-history.ts";
import { destination } from "@jetanvil/discovery/deployment";
import type { ProjectDocument } from "@jetanvil/core";
import type {
  ManagerStatus,
  ProjectPlan,
  ReleaseSummary,
  SSHConnection,
  VerifiedRelease,
} from "@jetanvil/controller";
import type { Catalog } from "./foundation.ts";
import type { ProjectSessions } from "./processes.ts";
import type { ExplorerRow, ExplorerView } from "./protocol.ts";

type Observation = Pick<
  ExplorerRow,
  "releaseId" | "integrity" | "files" | "bytes" | "nodes" | "checkedAt" | "busy" | "error"
>;
type Project = Pick<
  ExplorerRow,
  "key" | "projectId" | "name" | "alias" | "environment" | "directory" | "target" | "member" | "active"
> & {
  history?: ReleaseHistory;
  labels?: ReleaseSummary[];
  service?: BackgroundService;
  issue?: string;
  observed?: Observation;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const now = () => new Date().toISOString();
const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s");

/** One authenticated host and one workspace. Inspection never grants deployment or launch approval. */
export class DeviceExplorer {
  group?: ServiceGroup;
  manager?: ManagerStatus;
  private expiresAt?: number;
  private projects = new Map<string, Project>();
  private selected = "";
  private pin?: string;
  error?: string;
  constructor(private readonly sessions: ProjectSessions) {}

  configure(
    active: ProjectDocument,
    environment: string,
    catalog: Catalog | undefined,
    overrides: ReadonlyMap<string, string>,
  ) {
    const entries = new Map<string, Project>();
    const activeKey = active.id + "/" + environment;
    const add = (project: ProjectDocument, env: string, alias?: string) => {
      if (!project.id || project.version !== 2) return;
      const key = project.id + "/" + env;
      const target = project.environments.get(env)?.settings.target;
      const item: Project = {
        key,
        projectId: project.id,
        name: project.name,
        alias,
        environment: env,
        active: key === activeKey,
        member: true,
        target:
          [target?.hardware, target?.jetpack && "JetPack " + target.jetpack, target?.architecture]
            .filter(Boolean)
            .join(" · ") || undefined,
      };
      try {
        item.directory = destination(project, env, overrides.get(key)).directory;
        const prior = this.projects.get(key);
        if (prior?.directory === item.directory) {
          item.observed = prior.observed;
          item.labels = prior.labels;
          item.service = prior.service;
          item.service?.clearLogs();
        }
      } catch (error) {
        item.issue = message(error);
      }
      entries.set(key, item);
    };
    if (catalog) {
      for (const m of catalog.plan.members) add(m.project, m.environment.name, m.alias);
    } else add(active, environment);
    // A profile can hide a live process. Retain control of that exact session, never
    // manufacture a workspace member or a new launch target from its display label.
    for (const key of this.sessions.keys()) {
      const old = this.projects.get(key);
      if (!entries.has(key) && old)
        entries.set(key, { ...old, active: false, member: false, history: undefined, service: undefined });
    }
    this.group = serviceGroup(catalog, overrides);
    this.projects = entries;
    this.error = undefined;
    if (!entries.has(this.selected)) this.selected = activeKey;
    if (this.pin && !entries.has(this.pin)) this.pin = undefined;
  }

  reset() {
    this.manager = undefined;
    this.leave();
    if (this.group) {
      this.group.checkpoint.reset();
      this.group.progress.error = this.group.progress.message = undefined;
    }
    this.error = undefined;
    this.projects = new Map(
      [...this.projects]
        .filter(([, p]) => p.member)
        .map(([key, p]) => [
          key,
          { ...p, observed: undefined, history: undefined, labels: undefined, service: undefined },
        ]),
    );
    this.selected = this.activeKey();
  }

  private activeKey() {
    return [...this.projects.values()].find((p) => p.active)?.key ?? "";
  }

  clearServiceLogs() {
    for (const project of this.projects.values()) project.service?.clearLogs();
  }

  leave() {
    this.group?.checkpoint.discard();
    this.clearServiceLogs();
    this.pin = undefined;
    this.sessions.logs.unfollow();
  }

  select(key = this.activeKey()) {
    if (!this.projects.has(key)) return false;
    if (this.selected !== key) this.clearServiceLogs();
    if (this.selected !== key && !this.pin) this.sessions.logs.unfollow();
    this.selected = key;
    return true;
  }

  togglePin() {
    if (this.pin && this.pin !== this.selected) this.sessions.logs.unfollow();
    this.pin = this.pin ? undefined : this.selected;
  }

  /** Publish new observations only if the entire read still belongs to this connection. */
  async inspect(client: SSHConnection, signal: AbortSignal) {
    this.group?.checkpoint.discard();
    this.error = undefined;
    const scope = this.projects;
    const manager = await client.userManagerStatus?.(signal);
    const observedAt = Date.now();
    const results = new Map<Project, Observation>();
    const histories = new Map<Project, ReleaseHistory>();
    const services = new Map<Project, BackgroundService>();
    for (const project of scope.values()) {
      const { projectId, environment, directory, key } = project;
      if (!directory) continue;
      signal.throwIfAborted();
      if (scope !== this.projects) return;
      if (project.member) {
        const history = new ReleaseHistory({ projectId, environment, directory });
        await history.read(client, signal);
        histories.set(project, history);
        const service = new BackgroundService({ projectId, environment, directory });
        await service.read(client, signal);
        services.set(project, service);
      }
      const app = this.sessions.get(key, "app");
      const local = app && ["starting", "running", "stopping"].includes(app.view.status);
      try {
        const result = await client.inspectProject({ projectId, environment, directory }, signal);
        results.set(project, {
          releaseId: result.releaseId ?? undefined,
          files: result.files,
          bytes: result.bytes,
          integrity: result.integrity,
          nodes: result.nodes,
          checkedAt: now(),
          // An observed lock held by our own process must not become an external
          // owner when that terminal later exits.
          busy: result.busy && !local && !serviceRunning(services.get(project)?.view.status),
        });
      } catch (error) {
        signal.throwIfAborted();
        if (!client.connected) throw error;
        results.set(project, { error: message(error), checkedAt: now() });
      }
    }
    signal.throwIfAborted();
    if (scope !== this.projects || !client.connected) return;
    this.manager = manager;
    this.expiresAt =
      manager?.remainingSeconds == null ? undefined : observedAt + manager.remainingSeconds * 1000;
    for (const [project, observed] of results) {
      const before = project.observed;
      project.observed = observed;
      project.history = histories.get(project);
      if (project.history && !project.history.view.error) project.labels = project.history.view.releases;
      project.service = services.get(project);
      if (
        project.history &&
        !observed.error &&
        project.history.view.current !== (observed.releaseId ?? null) &&
        !project.history.view.error
      ) {
        project.history = undefined;
        observed.error = "The deployment changed during inspection. Refresh Compare Projects.";
      }
      if (
        before &&
        observed.releaseId === before.releaseId &&
        observed.integrity === before.integrity &&
        observed.error === before.error
      )
        continue;
      const status = observed.error
        ? "Release check failed"
        : observed.integrity === "missing"
          ? "No active release"
          : "Release " + observed.releaseId!.slice(0, 12) + " · " + observed.integrity;
      this.sessions.logs.event(project.key, status);
    }
  }

  accountLinger() {
    for (const project of this.projects.values()) {
      const status = project.service?.view.status;
      if (status?.available) status.linger = true;
    }
  }

  service(key: string) {
    return this.projects.get(key)?.service;
  }

  /** Background notifications only need known supervised units. No log or release queries. */
  async pollServices(client: SSHConnection, keepReading: () => boolean, background = false) {
    const scope = this.projects;
    const signal = new AbortController().signal;
    let changed = false;
    let sampled = false;
    for (const project of scope.values()) {
      const service = project.service;
      if (
        !project.member ||
        !service?.shouldPoll ||
        service.view.busy ||
        (background && !service.watchHealth)
      )
        continue;
      if (scope !== this.projects || !keepReading()) break;
      const before = service.view.status;
      if (await service.read(client, signal)) {
        if (scope !== this.projects || service !== project.service) break;
        const status = service.view.status;
        changed = true;
        if (
          status &&
          (before?.state !== status.state ||
            before?.pid !== status.pid ||
            before?.health?.state !== status.health?.state)
        )
          this.sessions.logs.event(
            project.key,
            "Service · " +
              (status.health?.state ?? status.state) +
              (status.pid ? " · PID " + status.pid : ""),
          );
      }
      if (before?.health?.checkedAt !== service.view.status?.health?.checkedAt) sampled = true;
    }
    if (scope !== this.projects) return;
    return changed ? "changed" : sampled ? "sampled" : undefined;
  }

  history(key: string) {
    return this.projects.get(key)?.history;
  }

  /** A return to the last working release reads its own history. Any page history is out of date then. */
  activated(key: string, history: ReleaseHistory | undefined, result: VerifiedRelease) {
    const project = this.projects.get(key);
    if (!project || (history && project.history !== history)) return;
    if (!history) project.history = undefined;
    project.observed = {
      releaseId: result.current,
      integrity: "verified",
      files: result.files.length,
      bytes: result.files.reduce((sum, file) => sum + file.size, 0),
      nodes: result.nodes,
      checkedAt: now(),
      busy: project.observed?.busy,
    };
    this.sessions.logs.event(key, "Restored deployment " + result.current.slice(0, 12));
  }

  /** A quiet comparison ran in the background. It leaves no line in the activity log and must not blank an
   * open page, so what is known about a release that is still current stays. */
  record(plan: ProjectPlan, write: boolean | "link", quiet = false, nodes?: readonly string[]) {
    const key = plan.projectId + "/" + plan.environment;
    const project = this.projects.get(key);
    if (!project || project.directory !== plan.directory) return;
    if (!quiet || project.history?.view.current !== plan.previous) project.history = undefined;
    if (plan.current && plan.previous) {
      project.observed = {
        releaseId: plan.previous,
        files: plan.files.length,
        bytes: plan.files.reduce((sum, f) => sum + f.size, 0),
        integrity: "verified",
        nodes,
        checkedAt: now(),
        busy: project.observed?.busy,
      };
      if (quiet) return;
      this.sessions.logs.event(
        key,
        (write === "link"
          ? "Updated ~/JetAnvil/" + plan.linkName + " · "
          : write
            ? "Deployed "
            : "Verified ") +
          plan.previous.slice(0, 12) +
          " · " +
          count(plan.files.length, "file"),
      );
    } else {
      // A local file difference alone cannot diagnose remote integrity.
      if (!quiet || project.observed?.releaseId !== plan.previous) project.observed = undefined;
      if (quiet) return;
      this.sessions.logs.event(
        key,
        "Deployment preview · " +
          count(plan.needed.length, "upload") +
          " · " +
          count(plan.removed.length, "removal"),
      );
    }
  }

  /** Read the number of a release just published. Its ID stays as the label if this check fails. */
  async label(client: SSHConnection, key: string, signal: AbortSignal) {
    const project = this.projects.get(key);
    if (!project?.directory) return;
    const { projectId, environment, directory } = project;
    const history = new ReleaseHistory({ projectId, environment, directory });
    await history.read(client, signal).catch(() => {});
    if (history.view.releases.length) project.labels = history.view.releases;
  }

  invalidate(key: string, reason = "Deployment interrupted or rejected · Refresh to verify") {
    const project = this.projects.get(key);
    if (project) {
      project.observed = undefined;
      project.history = undefined;
    }
    this.sessions.logs.event(key, reason);
  }

  view(connected: boolean, architecture?: string): ExplorerView {
    const rows: ExplorerRow[] = [];
    for (const { issue, observed, history, labels, service, ...project } of this.projects.values()) {
      const row: ExplorerRow = { ...project, ...(connected && observed) };
      if (issue) row.error = issue;
      if (connected) {
        if (service) {
          row.service = { ...service.view };
          if (this.manager?.state === "temporary") row.service.temporary = true;
          if (this.selected !== row.key) delete row.service.logs;
        }
        if (history) row.history = { ...history.view };
        else if (labels) row.labels = labels;
        const app = this.sessions.get(row.key, "app")?.view;
        const shell = this.sessions.get(row.key, "shell")?.view;
        if (app) row.app = { ...app };
        if (shell) row.shell = { ...shell };
      }
      rows.push(row);
    }
    if (connected) decorateInstalled(rows);
    const logKey = this.pin ?? this.selected;
    const { token: _token, ...manager } = this.manager ?? {};
    const logs = connected ? this.sessions.logs.read(logKey) : { events: [] };
    return {
      rows,
      userManager:
        connected && this.manager
          ? ({ ...manager, expiresAt: this.expiresAt } as ExplorerView["userManager"])
          : undefined,
      orchestration: connected ? this.group?.view(rows) : undefined,
      selected: this.selected,
      logKey,
      pinned: !!this.pin,
      architecture: connected ? architecture : undefined,
      error: this.error,
      ...logs,
      outputLines: logs.output?.length,
    };
  }
}
