import { digest, fields } from "./jobs.ts";
import { destination, type ProjectTarget } from "./project.ts";

export const recoveryMethods = ["workspace.verify", "workspace.rollback"] as const;
export type RecoveryMethod = (typeof recoveryMethods)[number];

/** Capture deployment identities and the installed service definition digest.
 * Commands, environment variables and systemd unit names never come from a checkpoint. */
export type WorkspacePin = ProjectTarget & {
  releaseId: string;
  lockDigest: string | null;
  definition: string;
};

export type WorkspaceMember = Omit<WorkspacePin, "definition"> & {
  expected: string;
  expectedCurrent: string;
  state: "active" | "inactive" | "failed";
  definition?: string;
};

const pinFields = ["projectId", "environment", "directory", "releaseId", "lockDigest", "definition"];
const memberFields = [...pinFields, "expected", "expectedCurrent", "state"];

export function recoveryRequest(method: RecoveryMethod, input: WorkspaceMember[]) {
  const invalid = () => Error("Invalid workspace checkpoint selection. Refresh Compare Projects.");
  if (!Array.isArray(input) || input.length < 1 || input.length > 32) throw invalid();
  const members: WorkspaceMember[] = [];
  const units = new Set<string>();
  const directories = new Set<string>();
  // Either capture all currently healthy releases or verify a complete saved checkpoint.
  // Never mix old pins and fresh observations, even during read-only verification.
  const restoring = method === "workspace.rollback" || input[0]?.definition !== undefined;
  for (const item of input) {
    if (!fields(item, memberFields)) throw invalid();
    const { expected, expectedCurrent, state, releaseId, lockDigest, definition } = item;
    if (
      !digest(expected) ||
      !digest(expectedCurrent) ||
      !digest(releaseId) ||
      (lockDigest !== null && !digest(lockDigest)) ||
      (state !== "active" && state !== "inactive" && state !== "failed") ||
      (restoring
        ? !digest(definition)
        : "definition" in item || state !== "active" || expectedCurrent !== releaseId)
    )
      throw invalid();
    const target = destination(item);
    const unit = target.projectId + "/" + target.environment;
    if (units.has(unit) || directories.has(target.directory)) throw invalid();
    units.add(unit);
    directories.add(target.directory);
    members.push({
      ...target,
      expected,
      expectedCurrent,
      state,
      releaseId,
      lockDigest,
      ...(restoring && { definition }),
    });
  }
  return { members };
}

export function recoveryResult(request: { members: WorkspaceMember[] }, value: unknown): WorkspacePin[] {
  const invalid = () => Error("Unexpected SSH Runner workspace checkpoint response.");
  if (
    !fields(value, ["members"]) ||
    !Array.isArray(value.members) ||
    value.members.length !== request.members.length
  )
    throw invalid();
  const pins: WorkspacePin[] = [];
  for (const [index, member] of request.members.entries()) {
    const pin = value.members[index];
    if (
      !fields(pin, pinFields) ||
      pin.projectId !== member.projectId ||
      pin.environment !== member.environment ||
      pin.directory !== member.directory ||
      pin.releaseId !== member.releaseId ||
      pin.lockDigest !== member.lockDigest ||
      !digest(pin.definition) ||
      (member.definition !== undefined && pin.definition !== member.definition)
    )
      throw invalid();
    const { projectId, environment, directory, releaseId, lockDigest } = member;
    pins.push({ projectId, environment, directory, releaseId, lockDigest, definition: pin.definition });
  }
  return pins;
}
