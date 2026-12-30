import {
  checkJetPack,
  jetPackReleases,
  parseObservation,
  type JetPackReport,
  type Observation,
  type ProjectDocument,
} from "@jetanvil/core";
import type { AptPlan, SSHConnection } from "@jetanvil/controller";
import type { Catalog } from "./foundation.ts";
import type { JetPackView } from "./protocol.ts";

type Probe = Pick<SSHConnection, "inspect">;

/** A view belongs to one profile. A sample or previous display is never a write authorization. */
export class WorkspaceJetPack {
  readonly signature: string;
  readonly applicable: boolean;
  private readonly members;
  private readonly target;
  private readonly incomplete;
  view: JetPackView;

  constructor(project: ProjectDocument, environment: string, catalog?: Catalog) {
    this.members = catalog?.plan.members.map(({ alias, environment }) => ({ alias, environment })) ?? [
      { alias: project.name, environment: project.environments.get(environment)! },
    ];
    this.target = catalog?.plan.target;
    this.incomplete =
      catalog?.plan.issues
        .filter((issue) =>
          [
            "missing-project",
            "identity-mismatch",
            "unknown-environment",
            "upgrade-required",
            "target-conflict",
          ].includes(issue.code),
        )
        .map((issue) => issue.message) ?? [];
    this.signature = JSON.stringify([
      project.id,
      environment,
      catalog?.plan.profile,
      this.target,
      this.incomplete,
      [...(catalog?.roots ?? [])],
      this.members.map(({ alias, environment: e }) => [
        alias,
        e.name,
        e.settings.target,
        e.settings.dependencies,
        e.settings.isolation,
        e.settings.build?.location,
        e.settings.deployment?.mode,
      ]),
    ]);
    this.view = this.evaluate();
    this.applicable = this.view.status !== "not-applicable";
  }

  private evaluate(observation?: Observation, via?: JetPackView["via"]): JetPackView {
    const report = checkJetPack(this.members, observation, this.target);
    if (report.status !== "not-applicable" && this.incomplete.length) {
      return {
        ...report,
        via,
        status: "incompatible",
        candidates: [],
        diagnostics: [...this.incomplete, ...report.diagnostics],
        matrix: jetPackReleases,
      };
    }
    return { ...report, via, matrix: jetPackReleases };
  }

  /** Only this private call returns the inventory. Invalidate previous matches on a failed read. */
  private async probe(client: Probe, via: NonNullable<JetPackView["via"]>, signal: AbortSignal) {
    signal.throwIfAborted();
    this.view = this.evaluate();
    const id = via === "sample" ? "orin-sample" : "local";
    try {
      const raw = await client.inspect(id, signal);
      signal.throwIfAborted();
      const observation = parseObservation(raw, id);
      this.view = this.evaluate(observation, via);
      return observation;
    } catch (error) {
      signal.throwIfAborted();
      this.view = {
        ...this.view,
        via,
        status: "unverified",
        diagnostics: ["Device inspection failed. Refresh to retry."],
      };
      throw error;
    }
  }

  async inspect(client: Probe, via: NonNullable<JetPackView["via"]>, signal: AbortSignal) {
    await this.probe(client, via, signal);
    return this.view;
  }

  async requireMatch(client: Probe, signal: AbortSignal, additions?: AptPlan["install"]) {
    if (!this.applicable) return;
    const observation = await this.probe(client, "ssh", signal);
    if (this.view.status !== "compatible") throw Error(blockReason(this.view));
    // Veto additions that would contradict the BSP or introduce a second
    // runtime line. A prediction can never replace current package evidence.
    if (additions?.length) {
      const proposed = additions.map(({ name, version }) => ({
        packageName: name,
        packageVersion: version,
        architecture: observation.architecture,
      }));
      const after = this.evaluate({ ...observation, installed: [...observation.installed, ...proposed] });
      if (after.status !== "compatible") throw Error("APT plan rejected. " + blockReason(after));
    }
  }
}

function blockReason(report: JetPackReport) {
  const check =
    report.checks.find((c) => c.status === "incompatible") ??
    report.checks.find((c) => c.status === "unverified");
  return (
    "JetPack compatibility " +
    report.status +
    ". " +
    (check
      ? check.alias + " · " + check.name + " · " + check.message + " "
      : (report.diagnostics[0] ?? "") + " ") +
    "Review Compare Projects → Device → JetPack compatibility."
  );
}
