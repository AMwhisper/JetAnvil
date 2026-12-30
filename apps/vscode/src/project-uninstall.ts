import type { Memento, QuickPickItem, QuickPickOptions } from "vscode";
import type { ProjectDocument } from "@jetanvil/core";
import type { ProjectUninstallPlan, ProjectUninstallRequest } from "@jetanvil/controller";
import { destination } from "@jetanvil/discovery/deployment";
import { plainLabel } from "./release-metadata.ts";

type Targets = ProjectUninstallRequest["targets"];
type Store = Pick<Memento, "get" | "update">;

// A hint only locates a possible direct root. The Runner still requires ownership evidence.
export class DirectRoots {
  private readonly key: string;
  constructor(
    private readonly store: Store,
    scope: string,
    private readonly projectId: string,
  ) {
    this.key = "directRoots.v1." + scope + "." + projectId;
  }

  async remember(environment: string, directory: string) {
    const previous = this.store.get<Targets>(this.key, []);
    if (!previous.some((t) => t.environment === environment && t.directory === directory))
      await this.store.update(this.key, [...previous, { environment, directory }]);
  }

  clear() {
    return this.store.update(this.key, undefined);
  }

  request(project: ProjectDocument, overrides: ReadonlyMap<string, string>): ProjectUninstallRequest {
    if (project.id !== this.projectId) throw Error("The selected project changed. Reopen Compare Projects.");
    const targets: Targets = [];
    const add = (environment: string, directory: string) => {
      if (!targets.some((t) => t.environment === environment && t.directory === directory))
        targets.push({ environment, directory });
    };
    // Scan every declared environment, even when a workspace profile exposes only one.
    for (const [environment, entry] of project.environments) {
      const settings = entry.settings;
      if (
        settings.deployment?.mode === "container" ||
        settings.isolation?.strategy === "container" ||
        settings.target?.mode === "container"
      )
        continue;
      if (settings.deployment?.mode !== "direct" || settings.deployment.directory)
        add(environment, destination(project, environment).directory);
      const override = overrides.get(this.projectId + "/" + environment);
      if (override) add(environment, destination(project, environment, override).directory);
    }
    for (const { environment, directory } of this.store.get<Targets>(this.key, []))
      add(environment, directory);
    return { projectId: this.projectId, targets };
  }
}

const categories = {
  deployment: "Deployment history and files",
  shared: "Shared project data",
  link: "Project shortcut",
  python: "Python environments",
  logs: "Persistent service logs",
  process: "Process data",
};

const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");

export function uninstallReview(plan: ProjectUninstallPlan, pins: Record<string, string>) {
  const rows: QuickPickItem[] = [];
  const affected = new Set<string>();
  let releases = 0,
    stable = 0,
    checkpoints = 0;
  for (const item of plan.items) {
    affected.add(item.environment);
    const details = [count(item.files, "file"), count(item.bytes, "byte")];
    if (item.kind === "deployment") {
      releases += item.releaseIds.length;
      stable += item.stableIds.length;
      details.unshift(count(item.releaseIds.length, "release"));
      if (item.current) details.push("Current " + item.current.slice(0, 12));
    }
    rows.push({
      label: item.environment + " · " + categories[item.kind],
      description: details.join(" · "),
      detail: (item.path.startsWith("/") ? "" : "~/") + plainLabel(item.path),
    });
    if (item.kind !== "deployment") continue;
    for (const id of item.stableIds)
      rows.push({
        label: item.environment + " · Delete stable release " + id.slice(0, 12),
        detail: id,
      });
    for (const id of item.releaseIds) {
      if (!pins[id]) continue;
      checkpoints++;
      rows.push({
        label: item.environment + " · Invalidate workspace rollback",
        description: "A saved checkpoint will lose this release permanently.",
        detail: id,
      });
    }
  }
  const summary = [
    count(affected.size, "environment"),
    count(releases, "release"),
    stable + " stable",
    ...(checkpoints ? [count(checkpoints, "checkpoint reference")] : []),
  ].join(" · ");
  return { rows, summary };
}

// Only native Quick Pick object identities can grant approval. Never accept paths or approval from the webview.
export async function confirmUninstall(
  plan: ProjectUninstallPlan,
  review: ReturnType<typeof uninstallReview>,
  host: string,
  project: string,
  check: (
    rows: QuickPickItem[],
    options: QuickPickOptions & { canPickMany: true },
  ) => Thenable<QuickPickItem[] | undefined>,
  pick: (rows: QuickPickItem[], options: QuickPickOptions) => Thenable<QuickPickItem | undefined>,
  valid: () => boolean,
) {
  if (plan.blockers.length || !plan.items.length || !review.rows.length || !valid()) return false;
  const title = "JetAnvil · Uninstall · " + plainLabel(host) + " · " + plainLabel(project);
  const selected = await check(review.rows, {
    title,
    canPickMany: true,
    ignoreFocusOut: true,
    matchOnDescription: true,
    matchOnDetail: true,
    placeHolder: "Check every item to continue. Back up shared data and stop external jobs first.",
  });
  if (!selected || !review.rows.every((row) => selected.includes(row)) || !valid()) return false;
  const remove = {
    label: "Permanently uninstall " + plainLabel(project),
    description: review.summary,
    detail: "All reviewed remote files will be lost. Local source and lock files stay in place.",
  };
  const answer = await pick(
    [{ label: "Cancel" }, remove, { label: "Remote project ID", description: plan.projectId }],
    { title, ignoreFocusOut: true, placeHolder: "This cannot be undone. Cancel is the default." },
  );
  return answer === remove && valid();
}
