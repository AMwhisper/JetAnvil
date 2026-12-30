import { window, type QuickPickItem } from "vscode";
import type { Catalog, Selection } from "./foundation.ts";
import type { FoundationView } from "./protocol.ts";

/** Resolve a member and its environment in one operation. Never mutate the live selection in a picker. */
export function selectTarget(
  previous: Selection,
  view: FoundationView,
  alias: string,
  environment?: string,
): Selection | undefined {
  const member = view.members.find((m) => m.alias === alias);
  if (!member?.projectId || previous.alias !== view.alias || previous.profile !== view.profile) return;
  if (environment === undefined || environment === member.environment)
    return alias === previous.alias ? undefined : { ...previous, alias };
  if (view.profile || !member.environments?.includes(environment)) return;
  const environments = new Map(previous.environments).set(member.projectId, environment);
  return { ...previous, alias, environments };
}

export async function pickProfile(view: FoundationView) {
  const choice = await window.showQuickPick(
    view.profiles.map((label) => ({
      label,
      description: label === view.profile ? "Current" : undefined,
    })),
    { title: "JetAnvil · Switch Workspace Profile", placeHolder: "Choose a profile to review" },
  );
  return choice?.label;
}

export function retainedProfileAlias(view: FoundationView, catalog: Catalog) {
  return catalog.plan.members.find((m) => m.alias === view.alias && m.project.id === view.projectId)?.alias;
}

/** Only a deliberate target choice commits the switch, even if the new profile has one member. */
export async function reviewProfile(view: FoundationView, catalog: Catalog, host?: string) {
  const { plan } = catalog;
  const retained = retainedProfileAlias(view, catalog);
  const old = new Map(view.members.map((m) => [m.alias, m]));
  const next = new Map(plan.members.map((m) => [m.alias, m]));
  const changes: QuickPickItem[] = [];
  for (const alias of new Set([...old.keys(), ...next.keys()])) {
    const before = old.get(alias);
    const after = next.get(alias);
    const replaced = before && after && before.projectId !== after.project.id;
    if (!replaced && before?.environment === after?.environment.name) continue;
    const from = before?.environment ?? "Added";
    const to = after?.environment.name ?? "Excluded";
    // The session survives the switch. Its page needs the old environment, so the forward does not.
    const forwards = view.explorer?.rows
      .find((row) => row.member && row.alias === alias && row.environment === before?.environment)
      ?.webApps?.filter((app) => app.local).length;
    const effects = [
      before?.status && before.status + " · existing session remains available in Sessions",
      forwards &&
        "Stops forwarding " + forwards + (forwards === 1 ? " Web application" : " Web applications"),
    ].filter(Boolean);
    changes.push({
      label: alias + " · " + from + " → " + to,
      description: replaced ? "Different project UUID" : undefined,
      detail: effects.join(" · ") || undefined,
      alwaysShow: true,
    });
  }
  const candidates = retained ? plan.members.filter((m) => m.alias === retained) : plan.members;
  const targets = candidates.map((m) => ({
    label: "Switch to " + plan.profile + " · " + m.alias + " / " + m.environment.name,
    description: retained ? "Keep active project" : "Set active target",
    detail: "Keep existing sessions. Preview again before deployment or launch.",
    alias: m.alias,
  }));
  const device = plan.deviceId ?? plan.device;
  const answer = await window.showQuickPick<QuickPickItem>(
    [
      { label: "Cancel" },
      ...targets,
      {
        label: host ? "SSH unchanged · " + host : "SSH offline",
        detail: "Logical target · " + (view.device ?? "Unbound") + " → " + (device ?? "Unbound"),
        alwaysShow: true,
      },
      ...changes,
    ],
    {
      title: "JetAnvil · " + view.profile + " → " + plan.profile,
      placeHolder: retained
        ? "Review the member changes before switching"
        : "The active project is no longer available. Choose a replacement or cancel.",
    },
  );
  return targets.find((item) => item === answer)?.alias;
}
