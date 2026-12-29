import type { Dependencies } from "@jetanvil/contracts";
import { analyzeDependencies, isolationPlan, type EnvironmentRequest } from "./isolation.ts";

export type AptEnvironmentPlan = {
  requirements: { name: string; constraints: string[]; allowChanges: boolean }[];
  declarations: {
    name: string;
    owner: string;
    phase: keyof Dependencies;
    targetBuild?: boolean;
    version?: string;
    allowChanges: boolean;
  }[];
  blocked?: string;
};

/** One target package database for all selected and protected projects. Keep the
 * owners in the host UI and send the Runner only normalized native requirements. */
export function planAptEnvironment(requests: readonly EnvironmentRequest[]): AptEnvironmentPlan {
  const permissions = new Map<string, boolean>();
  for (const { projectId, environment, settings, protected: retained } of requests) {
    const owner = projectId + "/" + environment;
    const policy = isolationPlan(settings);
    const allow =
      policy.strategy === "native" &&
      policy.allowSystemChanges === true &&
      !retained &&
      settings.lock?.mode !== "frozen";
    permissions.set(owner, allow && permissions.get(owner) !== false);
  }

  const rows = analyzeDependencies(requests);
  const declarations: AptEnvironmentPlan["declarations"] = [];
  const requirements: AptEnvironmentPlan["requirements"] = [];
  let blocked: string | undefined;
  for (const row of rows) {
    const first = row.requirements[0];
    if (first?.kind !== "apt") continue;
    let allowChanges = true;
    for (const { name, owner, phase, version, scope } of row.requirements) {
      const allow = scope !== "build-host" && permissions.get(owner) === true;
      allowChanges &&= allow;
      declarations.push({
        name,
        owner,
        phase,
        ...(phase === "build" && scope !== "build-host" && { targetBuild: true }),
        ...(version !== undefined && { version }),
        allowChanges: allow,
      });
    }
    if (first.scope === "build-host") continue;
    if (!row.aptConstraints) {
      blocked ??= row.key + " · " + row.reason;
      continue;
    }
    requirements.push({ name: first.name, constraints: row.aptConstraints, allowChanges });
  }
  if (requirements.length > 128) blocked ??= "Select at most 128 APT packages on one device.";
  // Leave room in the 512 KiB SSH frame for the RPC envelope and the approval digest.
  if (JSON.stringify(requirements).length > 480 * 1024)
    blocked ??= "The combined APT requirements exceed 480 KiB. Reduce duplicate version bounds.";
  if (requirements.length) {
    const platform = rows.find((row) => row.key.startsWith("platform:") && row.status === "Blocked");
    if (platform) blocked ??= platform.key + " · " + platform.reason;
  }
  // An incomplete set must never reach the device, even if the caller missed a blocker.
  return blocked ? { declarations, requirements: [], blocked } : { declarations, requirements };
}
