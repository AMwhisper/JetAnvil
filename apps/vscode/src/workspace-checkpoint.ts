import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Memento } from "vscode";
import type { WorkspaceMember, WorkspacePin } from "@jetanvil/controller";
import type { ExplorerRow, OrchestrationView } from "./protocol.ts";
import type { ServiceStep } from "./orchestration.ts";

type Store = Pick<Memento, "get" | "update">;
type Saved = { createdAt: number; members: WorkspacePin[] };
const digest = (id: unknown) => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);
const checkpointPrefix = "workspaceCheckpoint.v1.";
type Selection = { members: WorkspaceMember[] } | { blocked: string };

/** Protect inactive profiles too. The release digest already includes the target and nonce. */
export function checkpointProtections(store: Pick<Memento, "keys" | "get">) {
  const blocked: Record<string, string> = {};
  for (const key of store.keys()) {
    if (!key.startsWith(checkpointPrefix)) continue;
    const saved = store.get<Saved>(key);
    if (!Array.isArray(saved?.members)) continue;
    for (const pin of saved.members)
      if (digest(pin?.releaseId)) blocked[pin.releaseId] = "Saved workspace checkpoint";
  }
  return blocked;
}

/** Only the last explicitly saved healthy set persists. Approval to switch it is
 * ephemeral, tied to the connection and the exact observed release/unit pairs. */
export class WorkspaceCheckpoint {
  private saved?: Saved;
  private approval?: WorkspaceMember[];
  private storage?: { key: string; store: Store };
  constructor(
    private readonly steps: ServiceStep[],
    private readonly scope: string[],
  ) {}

  bind(host: string | undefined, store: Store) {
    if (!host || !this.steps.length) {
      this.reset();
      return;
    }
    const key =
      checkpointPrefix +
      createHash("sha256")
        .update(JSON.stringify([host, this.scope, this.steps]))
        .digest("hex");
    if (this.storage?.key === key) return;
    this.reset();
    this.storage = { key, store };
    const value = store.get<Saved>(key);
    if (
      value &&
      Number.isSafeInteger(value.createdAt) &&
      value.createdAt > 0 &&
      value.createdAt <= 8640000000000000 &&
      Array.isArray(value.members) &&
      value.members.length === this.steps.length &&
      this.steps.every(({ target }, i) => {
        const pin = value.members[i];
        return (
          pin &&
          pin.projectId === target.projectId &&
          pin.environment === target.environment &&
          pin.directory === target.directory &&
          digest(pin.releaseId) &&
          digest(pin.definition) &&
          (pin.lockDigest === null || digest(pin.lockDigest))
        );
      })
    )
      this.saved = value;
  }

  reset() {
    this.storage = undefined;
    this.saved = undefined;
    this.discard();
  }

  discard() {
    this.approval = undefined;
  }

  async save(pins: WorkspacePin[]) {
    const storage = this.storage;
    if (!storage) throw Error("The workspace or SSH host changed.");
    const value = { createdAt: Date.now(), members: pins };
    this.discard();
    await storage.store.update(storage.key, value);
    if (this.storage === storage) this.saved = value;
  }

  private select(rows: ExplorerRow[], restore: boolean): Selection {
    if (!this.storage || !this.steps.length) return { blocked: "Refresh the workspace and connect via SSH." };
    if (this.steps.length > 32) return { blocked: "Workspace checkpoints support up to 32 services." };
    if (restore && !this.saved) return { blocked: "Save a healthy checkpoint first." };
    const members: WorkspaceMember[] = [];
    let changed = false;
    for (const [index, { key, target, alias, plan }] of this.steps.entries()) {
      const row = rows.find((r) => r.member && r.key === key && r.directory === target.directory);
      const service = row?.service;
      const status = service?.status;
      if (status?.available === false)
        return { blocked: "This SSH account has no available systemd user manager." };
      if (
        !row ||
        !status?.revision ||
        !status.releaseId ||
        !status.available ||
        service?.busy ||
        !isDeepStrictEqual(status.orchestration, plan)
      )
        return { blocked: "Install or update the service for " + alias + " and refresh." };
      if (row.error || row.integrity !== "verified" || !row.releaseId)
        return { blocked: "Verify the current deployment of " + alias + " first." };
      if (row.busy || (row.app && ["running", "starting", "stopping"].includes(row.app.status)))
        return { blocked: "Resolve the application lock for " + alias + " first." };
      const state = status.state;
      if (state !== "active" && state !== "inactive" && state !== "failed")
        return { blocked: "Wait for " + alias + " to finish changing state." };
      if (
        !restore &&
        (state !== "active" || status.health?.state !== "healthy" || row.releaseId !== status.releaseId)
      )
        return { blocked: "Start the current release of " + alias + " and wait for a healthy check." };
      const pin = restore ? this.saved!.members[index]! : undefined;
      if (pin && (pin.releaseId !== row.releaseId || pin.releaseId !== status.releaseId)) changed = true;
      members.push({
        ...target,
        state,
        expected: status.revision,
        expectedCurrent: row.releaseId,
        releaseId: pin?.releaseId ?? row.releaseId,
        lockDigest: pin ? pin.lockDigest : status.lockDigest,
        ...(pin && { definition: pin.definition }),
      });
    }
    if (restore && !changed)
      return { blocked: "Deployments and service versions already match this checkpoint." };
    return { members };
  }

  prepare(rows: ExplorerRow[], action: "checkpoint" | "previewRollback" | "rollback") {
    const selection = this.select(rows, action !== "checkpoint");
    if ("blocked" in selection) return;
    if (action === "rollback" && !isDeepStrictEqual(selection.members, this.approval)) return;
    return selection.members;
  }

  approve(members: WorkspaceMember[]) {
    this.approval = structuredClone(members);
  }

  view(rows: ExplorerRow[]): Partial<OrchestrationView> {
    const capture = this.select(rows, false);
    const restore = this.select(rows, true);
    if ("blocked" in restore || !isDeepStrictEqual(this.approval, restore.members)) this.discard();
    return {
      checkpoint: this.saved && {
        createdAt: this.saved.createdAt,
        members: this.saved.members.map(({ releaseId, lockDigest }, i) => ({
          key: this.steps[i]!.key,
          releaseId,
          lockDigest,
        })),
      },
      checkpointBlocked: "blocked" in capture ? capture.blocked : undefined,
      rollbackBlocked: "blocked" in restore ? restore.blocked : undefined,
      preview: !!this.approval,
    };
  }
}
