import { isDeepStrictEqual } from "node:util";
import type { ProjectTarget, SSHConnection, ProjectPlan, ProjectCommitHooks } from "@jetanvil/controller";
import type { PythonVersions, SetupLock } from "./python-lock.ts";
import type { PendingSetup, SetupJournal } from "./setup-journal.ts";
import { serviceRunning } from "./protocol.ts";

type Client = Pick<SSHConnection, "setupTargetId" | "verifyRelease" | "serviceStatus">;
type Scope = {
  client: Client;
  target: ProjectTarget;
  journal: Pick<SetupJournal, "read" | "create" | "claim" | "begin" | "committing" | "published" | "clear">;
  versions: Pick<PythonVersions, "checkSetup" | "saveSetup">;
  signal: AbortSignal;
  guard: () => void;
};
type LocalScope = Pick<Scope, "signal" | "guard"> & {
  target: Pick<ProjectTarget, "projectId" | "environment">;
  journal: Pick<SetupJournal, "read" | "claim" | "clear">;
};

export async function checkSetupService(
  client: Pick<Client, "serviceStatus">,
  target: ProjectTarget,
  signal: AbortSignal,
) {
  const service = await client.serviceStatus(target, signal, true);
  if (serviceRunning(service) || service.pid || service.enabled || service.revision)
    throw Error("This project has a background service. Review it and deploy separately.");
}

/** A receipt from the exact current release is required even after a successful commit reply.
 * A connection failure, a truncated history, or the old release being current proves nothing. */
async function verified(scope: Scope, pending: PendingSetup) {
  const { client, target, signal } = scope;
  checkScope(scope, pending);
  const { releaseId } = pending;
  if (!releaseId) throw Error("The expected release is unknown. Keep the pending setup for review.");
  const release = await client.verifyRelease({ ...target, releaseId, expectedCurrent: releaseId }, signal);
  checkScope(scope, pending);
  if (
    release.current !== releaseId ||
    release.releaseId !== releaseId ||
    release.projectId !== target.projectId ||
    release.environment !== target.environment ||
    release.directory !== target.directory ||
    !isDeepStrictEqual(release.binding, pending.lock.binding)
  )
    throw Error(
      "The active release or Python binding differs from the pending setup. Review deployment history.",
    );
}

function checkProject(scope: LocalScope, pending: PendingSetup) {
  const { target, signal, guard } = scope;
  signal.throwIfAborted();
  guard();
  if (pending.projectId !== target.projectId || pending.environment !== target.environment)
    throw Error("Select the original project and environment to review this pending setup.");
}

function checkScope(scope: Scope, pending: PendingSetup) {
  checkProject(scope, pending);
  const { target, client } = scope;
  if (
    !client.setupTargetId ||
    pending.target !== client.setupTargetId ||
    pending.directory !== target.directory
  )
    throw Error(
      "This setup belongs to a different device, project, environment or directory. Reconnect to the original target.",
    );
}

async function finish(scope: Scope, pending: PendingSetup) {
  const { versions, journal } = scope;
  const guard = () => checkScope(scope, pending);
  guard();
  await versions.checkSetup(pending.lock, guard);
  await verified(scope, pending);
  if (pending.phase !== "published") await journal.published(pending);
  if (!isDeepStrictEqual(await journal.read(), pending))
    throw Error("Another window changed the pending setup. Review it again.");
  checkScope(scope, pending);
  await versions.saveSetup(pending.lock, guard);
  await journal.clear(pending);
}

async function reviewed(scope: LocalScope, approved: PendingSetup) {
  checkProject(scope, approved);
  const pending = await scope.journal.read();
  if (!pending || !isDeepStrictEqual(pending, approved))
    throw Error("The pending operation changed. Review it again.");
  return pending;
}

/** Explicitly forget a reviewed local record, even if the original SSH target is gone. */
export async function discardSetup(scope: LocalScope, approved: PendingSetup): Promise<"discarded"> {
  const pending = await reviewed(scope, approved);
  const release = await scope.journal.claim(pending);
  try {
    checkProject(scope, pending);
    await scope.journal.clear(pending);
    return "discarded";
  } finally {
    await release();
  }
}

/** Recovery never runs project code, installs packages, switches releases, or stops an application. */
export async function recoverSetup(scope: Scope, approved: PendingSetup) {
  // A preparing owner still needs to claim this exact record before it can commit.
  if (approved.phase === "preparing") return discardSetup(scope, approved);
  const pending = await reviewed(scope, approved);
  const release = await scope.journal.claim(pending);
  try {
    await finish(scope, pending);
    return "recovered" as const;
  } finally {
    await release();
  }
}

export async function publishSetup(
  scope: Scope,
  action: {
    lock: SetupLock;
    plan: ProjectPlan;
    prepare: () => Promise<void>;
    sync: (hooks: ProjectCommitHooks) => Promise<ProjectPlan>;
  },
) {
  const { client, target, journal, signal, guard, versions } = scope;
  const { lock, plan } = action;
  const device = client.setupTargetId;
  guard();
  if (
    !device ||
    target.projectId !== plan.projectId ||
    target.directory !== plan.directory ||
    target.environment !== plan.environment ||
    !isDeepStrictEqual(lock.binding, plan.binding) ||
    plan.removed.length
  )
    throw Error("Preview the target, files and Python environment again.");
  await versions.checkSetup(lock, guard);
  let notSubmitted = false;
  const pending = await journal.create({ ...target, target: device, previous: plan.previous, lock });
  let release: (() => Promise<void>) | undefined;
  const committing = async () => {
    checkScope(scope, pending);
    release = await journal.claim(pending);
    await versions.checkSetup(lock, guard);
    await journal.committing(pending);
    checkScope(scope, pending);
  };
  try {
    checkScope(scope, pending);
    await action.prepare();
    checkScope(scope, pending);
    await versions.checkSetup(lock, guard);
    await checkSetupService(client, target, signal);
    checkScope(scope, pending);
    const result = await action.sync({
      foregroundOnly: true,
      notSubmitted() {
        notSubmitted = true;
      },
      async onBegin(id) {
        checkScope(scope, pending);
        await journal.begin(pending, id);
      },
      beforeCommit: committing,
    });
    if (!result.current || !result.previous) throw Error("The device did not return a current release.");
    if (plan.current && !plan.linkPending && result.previous === plan.previous && !pending.releaseId) {
      // The same verified release already exists. No remote write was sent.
      await journal.begin(pending, result.previous);
      await committing();
    }
    if (result.previous !== pending.releaseId || pending.phase !== "committing")
      throw Error("The device returned a different release. Review the pending setup.");
    await finish(scope, pending);
    return result;
  } catch (error) {
    // Never infer a failed publication from a failed RPC or a local write error.
    if (pending.phase === "preparing" || notSubmitted) await journal.clear(pending);
    throw error;
  } finally {
    await release?.();
  }
}
