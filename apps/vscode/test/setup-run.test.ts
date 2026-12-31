import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseLock, withPythonLock, type PythonLockInput } from "@jetanvil/core";
import type {
  ProjectCommitHooks,
  ProjectPlan,
  ReleaseSelection,
  ServiceStatus,
  VerifiedRelease,
} from "@jetanvil/controller";
import { PythonVersions } from "../src/python-lock.ts";
import { SetupJournal } from "../src/setup-journal.ts";
import { discardSetup, publishSetup, recoverSetup } from "../src/setup-run.ts";

const projectId = "c3754b22-febc-4924-acc3-5231097a58ee";
const environment = "dev";
const target = { projectId, environment, directory: "apps/demo" };
const device = "d".repeat(64);
const old = "a".repeat(64);
const next = "b".repeat(64);
const other = "c".repeat(64);
const spec: PythonLockInput = {
  mode: "isolated",
  source: "wheelhouse",
  requirements: ["demo>=1"],
  lock: {
    pythonVersion: "3.10.12",
    platform: "linux-aarch64",
    packages: [{ name: "demo", version: "1.0", sha256: "1".repeat(64) }],
  },
};
const original = JSON.stringify(withPythonLock(undefined, projectId, "other", spec));

/** Keep the real lock file and durable phase transitions. Only the remote operations are simulated. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ja-setup-run-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "jetanvil.lock");
  await writeFile(path, original);
  const contents = () => readFile(path, "utf8");
  const open = async () => {
    const versions = new PythonVersions(
      {
        projectId,
        environment,
        settings: { dependencies: { run: [{ kind: "python", name: "demo", version: ">=1" }] } },
      },
      join(root, "jetanvil.yaml"),
    );
    await versions.load({ get: vi.fn(), update: vi.fn() });
    return { versions, journal: new SetupJournal(root, path) };
  };
  const { versions, journal } = await open();
  const lock = versions.setupLock({ ...spec, projectId, environment });
  const plan: ProjectPlan = {
    ...target,
    current: false,
    previous: old,
    binding: lock.binding,
    needed: [0],
    removed: [],
    files: [{ path: "main.py", sha256: "2".repeat(64), size: 9, executable: false }],
  };
  const receipt: VerifiedRelease = {
    ...target,
    releaseId: next,
    current: next,
    binding: lock.binding,
    files: plan.files,
  };
  const service: ServiceStatus = {
    ...target,
    available: true,
    linger: false,
    unit: "demo.service",
    revision: null,
    releaseId: null,
    lockDigest: null,
    state: "absent",
    enabled: false,
    restart: "no",
    pid: null,
    restarts: 0,
    startedAt: null,
  };
  const control = new AbortController();
  const client = {
    setupTargetId: device,
    verifyRelease: vi.fn(async (_selection: ReleaseSelection) => receipt),
    serviceStatus: vi.fn(async () => service),
  };
  const scope = {
    client,
    target,
    signal: control.signal,
    guard: () => control.signal.throwIfAborted(),
    journal,
    versions,
  };
  const prepare = vi.fn(async () => {
    expect(await journal.read()).toMatchObject({
      phase: "preparing",
      previous: plan.previous,
      releaseId: null,
    });
  });
  const uploaded = vi.fn(async () => {});
  const commit = vi.fn(async () => {
    expect(await journal.read()).toMatchObject({ phase: "committing", releaseId: receipt.releaseId });
    expect(await contents()).toBe(original);
  });
  const sync = vi.fn(async (hooks: ProjectCommitHooks) => {
    expect(client.serviceStatus).toHaveBeenLastCalledWith(target, control.signal, true);
    expect(hooks.foregroundOnly).toBe(true);
    if (!plan.current || plan.linkPending) {
      await hooks.onBegin(receipt.releaseId);
      expect(await journal.read()).toMatchObject({ phase: "preparing", releaseId: receipt.releaseId });
      await uploaded();
      await hooks.beforeCommit();
      await commit();
    }
    return { ...plan, current: true, previous: receipt.releaseId, needed: [] };
  });
  const run = () => publishSetup(scope, { plan, lock, prepare, sync });
  const recover = async () => {
    const reopened = { ...scope, ...(await open()) };
    return recoverSetup(reopened, (await reopened.journal.read())!);
  };
  return {
    run,
    open,
    recover,
    scope,
    client,
    journal,
    prepare,
    sync,
    uploaded,
    commit,
    control,
    plan,
    receipt,
    lock,
    path,
    contents,
    service,
  };
}

it.each(["first", "update", "unchanged", "link"])(
  "checks the exact %s release before writing the lock",
  async (kind) => {
    const { run, plan, receipt, client, commit, lock, journal, contents } = await fixture();
    if (kind === "first") plan.previous = null;
    if (kind === "unchanged" || kind === "link") {
      Object.assign(plan, { current: true, needed: [] });
      if (kind === "link") plan.linkPending = true;
      receipt.current = receipt.releaseId = old;
    }
    const result = await run();
    expect(result.previous).toBe(receipt.releaseId);
    expect(commit).toHaveBeenCalledTimes(kind === "unchanged" ? 0 : 1);
    expect(client.verifyRelease).toHaveBeenCalledWith(
      { ...target, expectedCurrent: receipt.releaseId, releaseId: receipt.releaseId },
      expect.any(AbortSignal),
    );
    const doc = parseLock(await contents());
    expect(doc.python?.dev?.digest).toBe(lock.binding.lockDigest);
    expect(doc.python?.other).toEqual(parseLock(original).python?.other);
    expect(await journal.read()).toBeUndefined();
  },
);

it.each(["prepare", "cancel", "disconnect", "journal", "beforeCommit"])(
  "clears only undispatched setup work on %s failure",
  async (fault) => {
    const { run, control, prepare, journal, commit, uploaded, client, contents } = await fixture();
    const failure = Error(fault);
    if (fault === "prepare") prepare.mockRejectedValueOnce(failure);
    if (fault === "cancel") uploaded.mockImplementationOnce(async () => control.abort(failure));
    if (fault === "disconnect") uploaded.mockRejectedValueOnce(failure);
    if (fault === "journal") vi.spyOn(journal, "begin").mockRejectedValueOnce(failure);
    if (fault === "beforeCommit") vi.spyOn(journal, "committing").mockRejectedValueOnce(failure);
    await expect(run()).rejects.toBe(failure);
    expect(await journal.read()).toBeUndefined();
    expect(await contents()).toBe(original);
    expect(commit).not.toHaveBeenCalled();
    expect(client.verifyRelease).not.toHaveBeenCalled();
  },
);

it.each(["approval", "upload", "write"])("keeps a competing lock edit during %s", async (stage) => {
  const { run, prepare, uploaded, commit, path, journal, client, receipt, contents } = await fixture();
  const edit = () => writeFile(path, original + "\n");
  if (stage === "approval") await edit();
  if (stage === "upload") uploaded.mockImplementationOnce(edit);
  if (stage === "write")
    client.verifyRelease.mockImplementationOnce(async () => {
      await edit();
      return receipt;
    });
  await expect(run()).rejects.toThrow(/lock changed/);
  expect(prepare).toHaveBeenCalledTimes(stage === "approval" ? 0 : 1);
  expect(commit).toHaveBeenCalledTimes(stage === "write" ? 1 : 0);
  expect(await contents()).toBe(original + "\n");
  expect((await journal.read())?.phase).toBe(stage === "write" ? "published" : undefined);
});

it.each([{ state: "activating" }, { enabled: true }, { pid: 42 }, { revision: old }])(
  "refuses a service that claimed the deployment during preparation %#",
  async (claimed) => {
    const { run, service, prepare, sync, journal, contents } = await fixture();
    prepare.mockImplementationOnce(async () => {
      Object.assign(service, claimed);
    });
    await expect(run()).rejects.toThrow(/background service/);
    expect(sync).not.toHaveBeenCalled();
    expect(await journal.read()).toBeUndefined();
    expect(await contents()).toBe(original);
  },
);

it("recovers a lost commit acknowledgement without replaying deployment", async () => {
  const { run, recover, commit, contents, lock, journal, prepare, sync } = await fixture();
  commit.mockRejectedValueOnce(Error("lost reply"));
  await expect(run()).rejects.toThrow("lost reply");
  expect(await contents()).toBe(original);
  expect(await journal.read()).toMatchObject({ phase: "committing", releaseId: next });
  await expect(recover()).resolves.toBe("recovered");
  expect(parseLock(await contents()).python?.dev?.digest).toBe(lock.binding.lockDigest);
  expect(await journal.read()).toBeUndefined();
  for (const operation of [prepare, sync, commit]) expect(operation).toHaveBeenCalledOnce();
});

it.each(["rollback", "same lock", "binding", "directory", "device", "verify error"])(
  "retains unresolved setup when the recovery evidence differs (%s)",
  async (fault) => {
    const { run, recover, commit, contents, journal, receipt, client } = await fixture();
    commit.mockRejectedValueOnce(Error("lost reply"));
    await expect(run()).rejects.toThrow("lost reply");
    const pending = await journal.read();
    if (fault === "rollback") receipt.current = old;
    if (fault === "same lock") receipt.current = receipt.releaseId = other;
    if (fault === "binding") receipt.binding = { kind: "source" };
    if (fault === "directory") receipt.directory = "apps/different";
    if (fault === "device") client.setupTargetId = other;
    if (fault === "verify error") client.verifyRelease.mockRejectedValueOnce(Error("unavailable"));
    await expect(recover()).rejects.toThrow();
    expect(client.verifyRelease).toHaveBeenCalledTimes(fault === "device" ? 0 : 1);
    expect(await journal.read()).toEqual(pending);
    expect(await contents()).toBe(original);
    expect(commit).toHaveBeenCalledOnce();
  },
);

it("does not rewrite a saved candidate when cleanup failed before restart", async () => {
  const { run, recover, journal, path, commit, client } = await fixture();
  vi.spyOn(journal, "clear").mockRejectedValueOnce(Error("interrupted"));
  await expect(run()).rejects.toThrow("interrupted");
  expect((await journal.read())?.phase).toBe("published");
  const before = await stat(path);
  await expect(recover()).resolves.toBe("recovered");
  expect((await stat(path)).ino).toBe(before.ino);
  expect(await journal.read()).toBeUndefined();
  expect(client.verifyRelease).toHaveBeenCalledTimes(2);
  expect(commit).toHaveBeenCalledOnce();
});

it("only discards the matching preparation, even when a draft ID was recorded", async () => {
  const { scope, journal, lock, client, contents } = await fixture();
  const intent = { ...target, target: device, previous: old, lock };
  const a = await journal.create(intent);
  await journal.begin(a, next);
  client.setupTargetId = other;
  await expect(recoverSetup(scope, a)).resolves.toBe("discarded");
  const b = await journal.create(intent);
  await expect(recoverSetup(scope, a)).rejects.toThrow(/changed/);
  expect(await journal.read()).toEqual(b);
  expect(client.verifyRelease).not.toHaveBeenCalled();
  expect(await contents()).toBe(original);
});

it.each(["preparing", "committing", "published"])(
  "explicitly discards only the reviewed %s record without the original SSH connection or lock",
  async (phase) => {
    const { scope, journal, lock, contents, path, client, open } = await fixture();
    const pending = await journal.create({ ...target, target: device, previous: old, lock });
    await journal.begin(pending, next);
    if (phase !== "preparing") await journal.committing(pending);
    if (phase === "published") await journal.published(pending);
    const local = { target, journal: (await open()).journal, guard: scope.guard, signal: scope.signal };
    const edited = original + "\n";
    await writeFile(path, edited);
    client.setupTargetId = other;
    for (const changed of [{ projectId: "wrong" }, { environment: "other" }]) {
      await expect(discardSetup({ ...local, target: { ...target, ...changed } }, pending)).rejects.toThrow(
        /original project and environment/,
      );
    }
    await expect(discardSetup(local, { ...pending, previous: other })).rejects.toThrow(/changed/);
    expect(await journal.read()).toEqual(pending);
    await expect(discardSetup(local, pending)).resolves.toBe("discarded");
    expect(await journal.read()).toBeUndefined();
    expect(await contents()).toBe(edited);
    expect(client.verifyRelease).not.toHaveBeenCalled();
    expect(client.serviceStatus).not.toHaveBeenCalled();
  },
);

it("keeps the record if the local selection changes while claiming it", async () => {
  const { scope, journal, lock, control } = await fixture();
  const pending = await journal.create({ ...target, target: device, previous: old, lock });
  const claim = journal.claim.bind(journal);
  vi.spyOn(journal, "claim").mockImplementationOnce(async (state) => {
    const release = await claim(state);
    control.abort(Error("Selection changed"));
    return release;
  });
  await expect(discardSetup(scope, pending)).rejects.toThrow(/Selection changed/);
  expect(await journal.read()).toEqual(pending);
});

it.each(["committing", "published"])(
  "reconciles %s after a reboot with a fresh connection to the same target",
  async (phase) => {
    const { scope, journal, lock, contents, open, receipt, commit } = await fixture();
    const pending = await journal.create({ ...target, target: device, previous: old, lock });
    await journal.begin(pending, next);
    await journal.committing(pending);
    if (phase === "published") await journal.published(pending);
    const client = { ...scope.client, verifyRelease: vi.fn(async () => receipt) };
    const restarted = { ...scope, ...(await open()), client };
    await expect(recoverSetup(restarted, pending)).resolves.toBe("recovered");
    expect(client.verifyRelease).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(parseLock(await contents()).python?.dev?.digest).toBe(lock.binding.lockDigest);
    expect(await journal.read()).toBeUndefined();
  },
);

it("keeps a record when the device switches during verification", async () => {
  const { scope, journal, lock, contents, client, receipt } = await fixture();
  const pending = await journal.create({ ...target, target: device, previous: old, lock });
  await journal.begin(pending, next);
  await journal.committing(pending);
  client.verifyRelease.mockImplementationOnce(async () => {
    client.setupTargetId = other;
    return receipt;
  });
  await expect(recoverSetup(scope, pending)).rejects.toThrow(/different device/);
  expect(await contents()).toBe(original);
  expect(await journal.read()).toEqual(pending);
});

it("requires an explicit discard to retry after an unconfirmed commit and missing remote release", async () => {
  const { scope, journal, run, client, commit, prepare, contents, lock, recover } = await fixture();
  commit.mockRejectedValueOnce(Error("lost reply"));
  await expect(run()).rejects.toThrow("lost reply");
  const pending = (await journal.read())!;
  client.verifyRelease.mockRejectedValueOnce(Error("No current release"));
  await expect(recover()).rejects.toThrow(/No current release/);
  await expect(run()).rejects.toThrow(/pending/);
  expect(prepare).toHaveBeenCalledOnce();
  expect(await journal.read()).toEqual(pending);
  await expect(discardSetup(scope, pending)).resolves.toBe("discarded");
  expect(await contents()).toBe(original);
  expect(commit).toHaveBeenCalledOnce();
  await run();
  expect(commit).toHaveBeenCalledTimes(2);
  expect(await journal.read()).toBeUndefined();
  expect(parseLock(await contents()).python?.dev?.digest).toBe(lock.binding.lockDigest);
});

it.skipIf(process.platform !== "linux")(
  "prevents another window from discarding or recovering during commit and local lock publication",
  async () => {
    const { scope, journal, open, run, commit, contents, lock } = await fixture();
    const second = { ...scope, ...(await open()) };
    const blocked = async (phase: string) => {
      const pending = (await second.journal.read())!;
      expect(pending.phase).toBe(phase);
      await expect(discardSetup(second, pending)).rejects.toThrow(/Another window/);
      await expect(recoverSetup(second, pending)).rejects.toThrow(/Another window/);
      expect(await journal.read()).toEqual(pending);
    };
    commit.mockImplementationOnce(() => blocked("committing"));
    const save = scope.versions.saveSetup.bind(scope.versions);
    vi.spyOn(scope.versions, "saveSetup").mockImplementationOnce(async (...args) => {
      await blocked("published");
      return save(...args);
    });
    await run();
    expect(await journal.read()).toBeUndefined();
    expect(parseLock(await contents()).python?.dev?.digest).toBe(lock.binding.lockDigest);
    expect(commit).toHaveBeenCalledOnce();
  },
);

it.each(["cancelled", "deletion", "wrong target", "binding"])(
  "does not prepare a project with an invalid approval (%s)",
  async (fault) => {
    const { run, plan, control, prepare, journal, contents } = await fixture();
    if (fault === "cancelled") control.abort();
    if (fault === "deletion") plan.removed.push("old.py");
    if (fault === "wrong target") plan.directory = "apps/another";
    if (fault === "binding") plan.binding = { kind: "source" };
    await expect(run()).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
    expect(await journal.read()).toBeUndefined();
    expect(await contents()).toBe(original);
  },
);

it("cannot commit after another window clears an abandoned draft", async () => {
  const { run, recover, uploaded, commit, journal, contents } = await fixture();
  uploaded.mockImplementationOnce(async () => {
    expect(await recover()).toBe("discarded");
  });
  await expect(run()).rejects.toThrow(/pending or changed/);
  expect(commit).not.toHaveBeenCalled();
  expect(await journal.read()).toBeUndefined();
  expect(await contents()).toBe(original);
});

it("requires fresh remote evidence even after an acknowledged commit", async () => {
  const { run, commit, client, receipt, lock, journal, path, contents, recover } = await fixture();
  client.verifyRelease.mockResolvedValueOnce({ ...receipt, current: other, releaseId: other });
  await expect(run()).rejects.toThrow(/active release/);
  expect(commit).toHaveBeenCalledOnce();
  expect(await contents()).toBe(original);
  const pending = await journal.read();
  expect(pending).toMatchObject({ phase: "committing", releaseId: next, lock });
  await writeFile(path, original + "\n");
  await expect(recover()).rejects.toThrow(/lock changed/);
  expect(await contents()).toBe(original + "\n");
  expect(await journal.read()).toEqual(pending);
});

it("retains the expected ID when the commit reply identifies a different release", async () => {
  const { run, sync, plan, journal, contents, client } = await fixture();
  sync.mockImplementationOnce(async (hooks) => {
    await hooks.onBegin(next);
    await hooks.beforeCommit();
    return { ...plan, current: true, previous: other, needed: [] };
  });
  await expect(run()).rejects.toThrow(/different release/);
  expect(await journal.read()).toMatchObject({ phase: "committing", releaseId: next });
  expect(client.verifyRelease).not.toHaveBeenCalled();
  expect(await contents()).toBe(original);
});

it("removes the pending record on a proven local rejection after persisting the intent to commit", async () => {
  const { run, sync, contents, journal, receipt, client } = await fixture();
  sync.mockImplementationOnce(async (hooks) => {
    await hooks.onBegin(receipt.releaseId);
    await hooks.beforeCommit();
    hooks.notSubmitted!();
    throw Error("Changed local inputs");
  });
  await expect(run()).rejects.toThrow("Changed local inputs");
  expect(await journal.read()).toBeUndefined();
  expect(await contents()).toBe(original);
  expect(client.verifyRelease).not.toHaveBeenCalled();
});
