import { isDeepStrictEqual } from "node:util";
import type { ProjectTarget, RosRuntime } from "@jetanvil/controller";
import { resolveRosProvider, type ExpandedEnvironment, type ProjectDocument } from "@jetanvil/core";
import { inspectRosWorkspace, pythonEntry } from "@jetanvil/discovery";
import { destination, projectInputs } from "@jetanvil/discovery/deployment";
import type { Catalog } from "./foundation.ts";
import type { ExplorerRow, RosView } from "./protocol.ts";

type Settings = ExpandedEnvironment["settings"];
type Provider = ProjectTarget & { overlay: string };

const distribution = (settings: Settings) => settings.target?.rosDistribution ?? "humble";
const prefix = (settings: Settings) => settings.build?.directory ?? "artifacts";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Do not infer launch permissions from a ROS import, a service edge or a candidate binding. */
function resolveProvider(
  settings: Settings,
  projectId: string,
  catalog: Catalog | undefined,
  overrides: ReadonlyMap<string, string>,
): Provider | undefined {
  const member = resolveRosProvider(settings, projectId, catalog?.plan.members ?? []);
  if (!member) return;
  const config = member.environment.settings;
  const key = member.project.id + "/" + member.environment.name;
  const {
    directory,
    environment,
    projectId: id,
  } = destination(member.project, member.environment.name, overrides.get(key));
  return { projectId: id, directory, environment, overlay: prefix(config) };
}

export async function inspectProjectRos(
  root: string,
  project: ProjectDocument,
  environment: string,
  catalog?: Catalog,
  overrides: ReadonlyMap<string, string> = new Map(),
) {
  const settings = project.environments.get(environment)!.settings;
  const adapter = project.source.version === 2 && project.source.adapters?.ros2;
  const colcon = settings.build?.system === "colcon";
  const enabled = colcon || !!settings.runtime?.ros2 || settings.runtime?.type === "ros2";
  if (!enabled && !adapter) return;
  const view: RosView = {
    enabled,
    distribution: distribution(settings),
    domainId: settings.runtime?.ros2?.domainId ?? 0,
    overlay: colcon && settings.isolation?.ros2?.mode !== "system" ? prefix(settings) : undefined,
    provider: settings.runtime?.ros2?.provider,
  };
  let node = false;
  if (colcon || (adapter && adapter.mode === "workspace")) {
    try {
      const source = (colcon && settings.build?.source) || (adapter && adapter.sourceDirectory) || "src";
      const sources = await projectInputs(root, settings);
      view.workspace = await inspectRosWorkspace(root, sources, source);
      if (settings.runtime?.type === "ros2")
        node = await pythonEntry(root, sources, view.workspace, settings.runtime.entry);
    } catch (error) {
      view.issue = message(error);
    }
  }
  return new ProjectRos(project.id!, settings, view, catalog, overrides, node);
}

/** A system distribution only changes the launch environment. Overlays and providers
 * need a separate build or another member's verified release. */
export function setupRosProblem(
  ros: RosView | undefined,
  check?: { there: string[]; lacks: Record<string, unknown[]> },
) {
  if (!ros?.enabled) return;
  if (ros.provider || ros.overlay || ros.blocked)
    return "Prepare the ROS 2 provider or overlay and run this project in separate steps.";
  if (check && (!check.there.includes(ros.distribution) || check.lacks[ros.distribution]?.length))
    return "Install the required ROS 2 " + ros.distribution + " modules first.";
}

export class ProjectRos {
  private readonly provider?: Provider;
  private readonly configError?: string;
  private observed?: RosRuntime["provider"];

  constructor(
    private readonly projectId: string,
    private readonly settings: Settings,
    readonly view: RosView,
    catalog: Catalog | undefined,
    overrides: ReadonlyMap<string, string>,
    /** runtime.entry starts a Python program, judged by the sources. Plans and checks need to know it before there
     * is a build. A start asks the program itself. */
    readonly pythonNode = false,
  ) {
    try {
      this.provider = resolveProvider(settings, projectId, catalog, overrides);
    } catch (error) {
      this.configError = message(error);
    }
    this.observe([]);
  }

  /** Match the full deployment identity. Observing a new current release never changes a running process. */
  observe(rows: ExplorerRow[]) {
    const provider = this.provider;
    this.observed = undefined;
    this.view.blocked = this.configError;
    delete this.view.releaseId;
    if (!provider) return;
    const row = rows.find(
      (row) =>
        row.member &&
        row.alias === this.view.provider &&
        row.projectId === provider.projectId &&
        row.environment === provider.environment &&
        row.directory === provider.directory,
    );
    if (!row?.releaseId || row.integrity !== "verified" || row.error) {
      this.view.blocked =
        "Deploy " +
        this.view.provider +
        " and refresh Compare Projects to verify its ROS 2 overlay before launch.";
      return;
    }
    this.observed = { ...provider, releaseId: row.releaseId };
    this.view.releaseId = row.releaseId;
  }

  /** The file in a release that runtime.entry names. */
  get program() {
    const { runtime } = this.settings;
    return runtime?.type === "ros2" && this.view.overlay
      ? this.view.overlay + "/lib/" + runtime.entry
      : undefined;
  }

  recheck(catalog: Catalog, overrides: ReadonlyMap<string, string>) {
    if (
      this.provider &&
      !isDeepStrictEqual(this.provider, resolveProvider(this.settings, this.projectId, catalog, overrides))
    )
      throw Error("The ROS 2 provider changed. Refresh the workspace before launching.");
  }

  runtime(): RosRuntime | undefined {
    if (!this.view.enabled) return;
    if (this.view.blocked) throw Error(this.view.blocked);
    const { distribution, domainId, overlay } = this.view;
    return {
      distribution,
      domainId,
      ...(overlay && { overlay }),
      ...(this.observed && { provider: { ...this.observed } }),
    };
  }

  get summary() {
    if (!this.view.enabled) return "";
    const { distribution, domainId, provider, releaseId } = this.view;
    return (
      "ROS 2 " +
      distribution +
      " · Domain " +
      domainId +
      (provider && releaseId ? " · " + provider + " @ " + releaseId.slice(0, 12) : "")
    );
  }
}
