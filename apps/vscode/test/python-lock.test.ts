import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProjectV2, parseLock, withPythonLock, type EnvironmentRequest } from "@jetanvil/core";
import type { PythonEnvironmentRequest, PythonEnvironmentResult } from "@jetanvil/controller";
import { ProjectDelivery } from "../src/project-delivery.ts";
import { ProjectEnvironments } from "../src/environments.ts";
import { PythonVersions } from "../src/python-lock.ts";
import { parseMessage } from "../src/bridge.ts";

const roots: string[] = [];
const projectId = "c3754b22-febc-4924-acc3-5231097a58ee";
const environment = "dev";
const request: EnvironmentRequest = {
  projectId,
  environment,
  settings: { dependencies: { run: [{ kind: "python", name: "demo", version: ">=1" }] } },
};
const spec = { mode: "isolated", source: "wheelhouse", requirements: ["demo>=1"] } as const;
const wheel = (version: string, hash = "a") => ({
  pythonVersion: "3.10.12",
  platform: "linux-x86_64",
  packages: [{ name: "demo", version, sha256: hash.repeat(64) }],
});
const setup = (version = "1.0") => ({
  ...spec,
  projectId,
  environment,
  requirements: ["demo>=1"],
  lock: wheel(version),
});
const program = (mode = "auto", type = "ros2") =>
  parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id: projectId, name: "node" },
      environment,
      runtime: { type, entry: type === "ros2" ? "node/run" : "run.py" },
      isolation: { python: { mode } },
      dependencies: request.settings.dependencies,
    }),
  );
const locked = (mode: "isolated" | "system-site" | "ros2") =>
  JSON.stringify(
    withPythonLock(undefined, projectId, environment, {
      ...spec,
      mode,
      requirements: ["demo>=1"],
      lock: wheel("1.0"),
    }),
  );
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "ja-lock-"));
  roots.push(dir);
  const path = join(dir, "jetanvil.lock");
  const stored = new Map<string, unknown>();
  const storage = {
    get: (key: string) => stored.get(key),
    update: async (key: string, value: unknown) => {
      stored.set(key, structuredClone(value));
    },
  } as Parameters<PythonVersions["load"]>[0];
  const fresh = async (input = request) => {
    const item = new PythonVersions(input, join(dir, "jetanvil.yaml"));
    await item.load(storage);
    return item;
  };
  const observe = async (r: PythonEnvironmentRequest): Promise<PythonEnvironmentResult> => ({
    projectId,
    environment,
    pythonVersion: r.lock!.pythonVersion,
    directory: "/tmp/venv",
    status: "ready",
    fingerprint: "b".repeat(64),
    reused: false,
    packages: r.lock!.packages,
  });
  let lock = wheel("1.0");
  const client = {
    installEnvironment: vi.fn(observe),
    inspectEnvironment: vi.fn(observe),
    resolveEnvironment: vi.fn(async (_r: PythonEnvironmentRequest) => ({ projectId, environment, lock })),
  };
  const versions = await fresh();
  const signal = new AbortController().signal;
  const preview = async (version: string, hash = "a") => {
    lock = wheel(version, hash);
    await versions.resolve(client, { ...spec, requirements: [...spec.requirements] }, signal);
    return versions.view.proposal?.target.digest;
  };
  const guard = vi.fn();
  const apply = (digest: string, check = async () => {}) =>
    versions.apply(client, digest, signal, check, guard);
  return { versions, path, preview, apply, client, stored, storage, fresh, signal, guard };
}

it("previews before writing and only changes the chosen Python partition", async () => {
  const { versions, path, preview, apply, client, fresh } = await fixture();
  const first = (await preview("1.0"))!;
  expect(versions.view.proposal?.kind).toBe("lock");
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(apply("0".repeat(64))).rejects.toThrow(/preview/);
  expect(client.installEnvironment).not.toHaveBeenCalled();
  await apply(first);
  expect((await fresh()).current?.digest).toBe(first);
  const text = await readFile(path, "utf8");
  expect(parseLock(text).python?.dev?.lock.packages[0].version).toBe("1.0");
  expect(await preview("1.0")).toBeUndefined();
  expect(versions.view.message).toMatch(/up to date/);
  const second = (await preview("1.0", "b"))!;
  expect(second).not.toEqual(first);
  expect(versions.view.proposal?.changes[0]?.repacked).toBe(true);
  await apply(second);
  const reopened = await fresh();
  expect(reopened.rollback(first)).toBe(true);
  expect(reopened.view.proposal?.kind).toBe("rollback");
  await reopened.apply(
    client,
    first,
    new AbortController().signal,
    async () => {},
    () => {},
  );
  expect(await readFile(path, "utf8")).toBe(text);
  expect(client.inspectEnvironment).toHaveBeenCalledTimes(1);
  expect(client.installEnvironment).toHaveBeenCalledTimes(2);
  expect(reopened.view.history.map((h) => h.digest)).toEqual([second]);
});
it("keeps the closed environment of an earlier ROS 2 lock until an update makes one for the node", async () => {
  const { path, client, storage, signal } = await fixture();
  await writeFile(path, locked("isolated"));
  const environments = new ProjectEnvironments();
  const file = join(path, "..", "jetanvil.yaml");
  environments.configure(program(), environment, file, undefined, undefined, true);
  await environments.loadLocks(storage);
  const entry = environments.get(projectId + "/" + environment)!;
  const versions = entry.versions!;
  expect([versions.view.state, entry.view.mode, entry.spec?.mode]).toEqual([
    "locked",
    "isolated",
    "isolated",
  ]);
  await entry.update(client, false, signal);
  expect(client.inspectEnvironment.mock.calls[0]![0].mode).toBe("isolated");
  // Only the update asks for the mode of the project as it is now.
  expect([entry.summary, entry.describe(entry.lockInput!.mode)].map((text) => text.split(" · ")[0])).toEqual([
    "isolated",
    "ros2",
  ]);
  await versions.resolve(client, entry.lockInput!, signal);
  expect(client.resolveEnvironment.mock.calls[0]![0].mode).toBe("ros2");
  expect(versions.view.proposal).toMatchObject({
    kind: "update",
    target: { mode: "ros2" },
    changes: [],
  });
  const digest = versions.view.proposal!.target.digest;
  entry.bindLock(
    await versions.apply(
      client,
      digest,
      signal,
      async () => {},
      () => {},
    ),
  );
  expect([entry.view.mode, entry.view.status, entry.spec?.mode]).toEqual(["ros2", "ready", "ros2"]);
  expect(versions.view.history).toHaveLength(1);
  await rm(path);
  await environments.loadLocks(storage);
  expect([versions.view.state, entry.spec?.mode]).toEqual(["unlocked", "ros2"]);
});
it("judges an unchanged lock by the current declaration, as a reopened project does", async () => {
  const { path, storage } = await fixture();
  const file = join(path, "..", "jetanvil.yaml");
  const declared = ["auto", "system-site", "isolated"].flatMap((mode) =>
    (["node", "native", "script"] as const).map((kind) => ({ mode, kind })),
  );
  const open = async (window: ProjectEnvironments, { mode, kind }: (typeof declared)[number]) => {
    const project = program(mode, kind === "script" ? "python" : "ros2");
    window.configure(project, environment, file, undefined, undefined, kind === "node");
    await window.loadLocks(storage);
    const entry = window.get(projectId + "/" + environment)!;
    return [entry.versions!.view.state, entry.blocked ?? "", entry.view.mode, entry.spec!.mode];
  };
  for (const mode of ["isolated", "system-site", "ros2"] as const) {
    await writeFile(path, locked(mode));
    for (const before of declared)
      for (const after of declared) {
        const window = new ProjectEnvironments();
        await open(window, before);
        const label = [mode, before.mode, before.kind, after.mode, after.kind].join(" ");
        expect(await open(window, after), label).toEqual(await open(new ProjectEnvironments(), after));
      }
  }
});
it("never deploys with a lock that the edited jetanvil.yaml no longer accepts", async () => {
  const { path, storage, signal } = await fixture();
  const file = join(path, "..", "jetanvil.yaml");
  await writeFile(join(path, "..", "run.py"), "print(1)");
  const transferProject = vi.fn(async ({ binding }) => ({
    current: true,
    binding,
    files: [],
    previous: "a".repeat(64),
  }));
  const remote = { transferProject } as unknown as import("@jetanvil/controller").SSHConnection;
  for (const [mode, fits, edited] of [
    ["isolated", "auto", "system-site"],
    ["system-site", "system-site", "auto"],
  ] as const) {
    await writeFile(path, locked(mode));
    const window = new ProjectEnvironments();
    const preview = async (declared: string) => {
      const project = program(declared);
      const yaml = JSON.stringify(project.source);
      await writeFile(file, yaml);
      window.configure(project, environment, file, undefined, undefined, true);
      await window.loadLocks(storage);
      const delivery = new ProjectDelivery(file, yaml, project, environment, undefined, "Requirements match");
      delivery.python = window.get(delivery.key);
      await delivery.transfer(remote, false, signal, vi.fn());
      return delivery.view.plan?.version?.kind;
    };
    transferProject.mockClear();
    expect(await preview(fits)).toBe("locked");
    await expect(preview(edited)).rejects.toThrow(/no longer matches/);
    expect(transferProject).toHaveBeenCalledTimes(1);
    // The file of the lock never changed, so taking the edit back is enough.
    expect(await preview(fits)).toBe("locked");
  }
});
it("keeps the current lock if the target is damaged or an installation fails", async () => {
  const { versions, path, preview, apply, client } = await fixture();
  const first = (await preview("1"))!;
  await apply(first);
  const second = (await preview("2"))!;
  client.installEnvironment.mockRejectedValueOnce(Error("Missing wheel"));
  await expect(apply(second)).rejects.toThrow("Missing wheel");
  expect(parseLock(await readFile(path, "utf8")).python!.dev!.digest).toBe(first);
  await apply(second);
  expect(versions.rollback(first)).toBe(true);
  client.inspectEnvironment.mockImplementationOnce(async (r) => ({
    projectId,
    environment,
    pythonVersion: r.lock!.pythonVersion,
    directory: "/tmp/bad",
    status: "changed",
    packages: [],
    reused: false,
    fingerprint: "d".repeat(64),
  }));
  await expect(apply(first)).rejects.toThrow(/missing or changed/);
  expect(parseLock(await readFile(path, "utf8")).python!.dev!.digest).toBe(second);
});
it("guards against stale approvals, competing local writers and a replaced manifest", async () => {
  const { path, preview, apply, versions, guard } = await fixture();
  const first = (await preview("1"))!;
  await writeFile(path + ".writing", "other");
  await expect(apply(first)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(path + ".writing", "utf8")).toBe("other");
  await rm(path + ".writing");
  guard
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw Error("Session lost");
    });
  await expect(apply(first)).rejects.toThrow(/Session lost/);
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(path + ".writing")).rejects.toMatchObject({ code: "ENOENT" });
  await apply(first);
  const second = (await preview("2"))!;
  let checks = 0;
  await expect(
    apply(second, async () => {
      if (++checks === 2) await writeFile(path, "other");
    }),
  ).rejects.toThrow(/changed/);
  expect(await readFile(path, "utf8")).toBe("other");
  expect(await versions.unchanged()).toBe(false);
});
it("does not follow a symlink or silently replace a corrupt or foreign lock", async () => {
  const { path, fresh } = await fixture();
  const foreign = withPythonLock(undefined, "fe3c4000-9dde-4772-9ec4-d54c794bc240", environment, {
    ...spec,
    requirements: ["demo>=1"],
    lock: wheel("1"),
  });
  await writeFile(path, JSON.stringify(foreign));
  expect((await fresh()).view.state).toBe("invalid");
  await writeFile(path, "{");
  expect((await fresh()).mutable).toBe(false);
  await rm(path);
  await symlink(path + ".absent", path);
  expect((await fresh()).view.state).toBe("invalid");
});
it("requires matching frozen pins, refuses edits and ignores stale or forged history", async () => {
  const { preview, apply, fresh, stored, client, signal } = await fixture();
  const frozen = { ...request, settings: { ...request.settings, lock: { mode: "frozen" as const } } };
  expect((await fresh(frozen)).view.blocked).toMatch(/Frozen/);
  await apply((await preview("1"))!);
  await apply((await preview("2"))!);
  const readOnly = await fresh(frozen);
  expect(readOnly.view.state).toBe("locked");
  expect(readOnly.mutable).toBe(false);
  await expect(readOnly.resolve(client, { ...spec, requirements: ["demo>=1"] }, signal)).rejects.toThrow(
    /read-only/,
  );
  const stale = await fresh({
    ...request,
    settings: { dependencies: { run: [{ kind: "python", name: "demo", version: "==3" }] } },
  });
  expect(stale.view.state).toBe("stale");
  expect(stale.view.history).toEqual([]);
  const [entry] = [...stored.values()][0] as { digest: string }[];
  entry!.digest = "e".repeat(64);
  expect((await fresh()).view.history).toEqual([]);
});
it("limits local history to five previous locks", async () => {
  const { preview, apply, fresh } = await fixture();
  for (let i = 1; i <= 7; i++) await apply((await preview(String(i)))!);
  expect((await fresh()).view.history.map((h) => h.label)).toEqual([
    "demo 6",
    "demo 5",
    "demo 4",
    "demo 3",
    "demo 2",
  ]);
});

it("prepares an exact setup binding without publishing it and recovers an interrupted first write", async () => {
  const { versions, path, guard, fresh, stored } = await fixture();
  const lock = versions.setupLock(setup());
  expect(lock.original).toBeNull();
  expect(versions.current).toBeUndefined();
  expect(await versions.checkSetup(lock, guard)).toBe("pending");
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  const reopened = await fresh();
  await reopened.saveSetup(structuredClone(lock), guard);
  expect(reopened.current?.digest).toBe(lock.binding.lockDigest);
  const text = await readFile(path, "utf8");
  expect(createHash("sha256").update(text).digest("hex")).toBe(lock.candidateHash);
  expect(await versions.checkSetup(lock, guard)).toBe("current");
  await versions.saveSetup(lock, guard);
  expect(await readFile(path, "utf8")).toBe(text);
  expect(versions.current?.digest).toBe(lock.binding.lockDigest);
  expect(stored.size).toBe(0);
});

it("keeps other environments and records one prior lock even after repeated recovery", async () => {
  const { path, guard, fresh } = await fixture();
  const base = withPythonLock(undefined, projectId, "release", {
    ...spec,
    requirements: ["demo>=1"],
    lock: wheel("3.0"),
  });
  await writeFile(path, JSON.stringify(base));
  const versions = await fresh();
  const first = versions.setupLock(setup());
  await versions.saveSetup(first, guard);
  const second = versions.setupLock(setup("2.0"));
  expect(second.original).toBe(first.candidateHash);
  await (await fresh()).saveSetup(second, guard);
  const reopened = await fresh();
  await reopened.saveSetup(second, guard);
  expect(reopened.view.history.map((p) => p.digest)).toEqual([first.binding.lockDigest]);
  expect(reopened.activeDocument?.python?.release).toEqual(base.python?.release);
  expect(reopened.current?.digest).toBe(second.binding.lockDigest);
});

it("refuses unsaved changes, concurrent edits and forged setup candidates without writing", async () => {
  const { versions, guard, path } = await fixture();
  expect(() => versions.setupLock({ ...setup(), environment: "other" })).toThrow();
  const first = versions.setupLock(setup());
  await expect(versions.saveSetup({ ...first, candidateHash: "f".repeat(64) }, guard)).rejects.toThrow(
    /pending/,
  );
  const dirty = vi
    .fn()
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw Error("Unsaved lock");
    });
  await expect(versions.saveSetup(first, dirty)).rejects.toThrow("Unsaved lock");
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  await versions.saveSetup(first, guard);
  const text = await readFile(path, "utf8");
  const next = versions.setupLock(setup("2"));
  const changedPartition = withPythonLock(parseLock(text), projectId, "release", {
    ...spec,
    requirements: ["demo>=1"],
    lock: wheel("1"),
  });
  for (const other of [text + " ", "\ufeff" + text, JSON.stringify(changedPartition)]) {
    await writeFile(path, other);
    await expect(versions.saveSetup(next, guard)).rejects.toThrow(/jetanvil.lock/);
    expect(await readFile(path, "utf8")).toBe(other);
  }
});

it("keeps the original source and formatting for frozen wheels installed from another source", async () => {
  const { path, fresh, guard, versions } = await fixture();
  const frozen = { ...request, settings: { ...request.settings, lock: { mode: "frozen" as const } } };
  const pending = versions.setupLock(setup());
  const missing = await fresh(frozen);
  expect(() => missing.setupLock(setup())).toThrow(/Frozen/);
  await expect(missing.saveSetup(pending, guard)).rejects.toThrow();
  const old = withPythonLock(undefined, projectId, environment, {
    ...spec,
    source: "pypi",
    requirements: ["demo>=1"],
    lock: wheel("1.0"),
  });
  const text = JSON.stringify(old) + "\n\n";
  await writeFile(path, text);
  const locked = await fresh(frozen);
  const same = locked.setupLock(setup());
  expect(same.binding).toMatchObject({
    lockDigest: old.python!.dev!.digest,
    lockSource: "pypi",
    pythonEnvironment: { source: "wheelhouse" },
  });
  expect(same.candidateHash).toBe(same.original);
  expect(() => locked.setupLock(setup("2.0"))).toThrow(/Frozen/);
  await locked.saveSetup(same, guard);
  expect(await readFile(path, "utf8")).toBe(text);
});
it("allows only a revisioned opaque digest, never pins, local paths or commands, in apply requests", () => {
  const key = projectId + "/dev",
    digest = "b".repeat(64);
  const raw = {
    type: "environmentAction",
    action: "apply",
    key,
    revision: 17,
    digest,
    lock: wheel("1"),
    path: "/etc",
    command: "ignored",
  };
  expect(parseMessage(raw, 17)).toEqual({ type: raw.type, action: "apply", key, digest });
  expect(parseMessage({ ...raw, digest: "invalid" }, 17)).toBeUndefined();
  expect(parseMessage({ ...raw, action: "rollback" }, 16)).toBeUndefined();
});
it("binds frozen launches to the verified lock and requires explicit network selection", async () => {
  const { path, storage, client, signal } = await fixture();
  const env = new ProjectEnvironments();
  const key = projectId + "/" + environment;
  const project = parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id: projectId, name: "example" },
      environment,
      dependencies: request.settings.dependencies,
      lock: { mode: "frozen" },
    }),
  );
  const preferences = { scope: "test-host", storage };
  env.configure(project, environment, join(path, "..", "jetanvil.yaml"), undefined, preferences);
  await env.loadLocks(storage);
  const entry = env.get(key)!;
  await expect(entry.update(client, true, signal)).rejects.toThrow(/Frozen/);
  expect(client.installEnvironment).not.toHaveBeenCalled();
  const doc = withPythonLock(undefined, projectId, environment, {
    ...spec,
    source: "pypi",
    requirements: ["demo>=1"],
    lock: wheel("2.0"),
  });
  await writeFile(path, JSON.stringify(doc));
  await env.loadLocks(storage);
  expect(entry.blocked).toBeUndefined();
  expect(entry.versions?.mutable).toBe(false);
  await entry.update(client, true, signal);
  expect(client.installEnvironment.mock.calls[0]![0]).toMatchObject({
    source: "wheelhouse",
    lock: wheel("2.0"),
  });
  const manifest = join(path, "..", "jetanvil.yaml");
  const yaml = JSON.stringify(project.source);
  await writeFile(manifest, yaml);
  await writeFile(join(path, "..", "app.py"), "print(1)");
  const delivery = new ProjectDelivery(manifest, yaml, project, environment, undefined, "Requirements match");
  delivery.python = entry;
  const transferProject = vi
    .fn()
    .mockImplementation(({ binding }) => ({ current: true, binding, files: [], previous: "a".repeat(64) }));
  const remote = { transferProject } as unknown as import("@jetanvil/controller").SSHConnection;
  await delivery.transfer(remote, false, signal, vi.fn());
  expect(transferProject.mock.calls[0]![0].binding).toMatchObject({
    kind: "locked",
    lockSource: "pypi",
    lockDigest: entry.versions?.current?.digest,
    pythonEnvironment: { source: "wheelhouse", lock: wheel("2.0") },
  });
  expect(delivery.view.plan?.version?.kind).toBe("locked");
  expect(delivery.view.plan).not.toHaveProperty("binding");
  env.setSource(key, "pypi");
  await env.rememberSource(entry);
  env.reset();
  env.configure(project, environment, manifest, undefined, preferences);
  await env.loadLocks(storage);
  const restored = env.get(key)!;
  expect(restored.spec).toMatchObject({ source: "pypi", lock: wheel("2.0") });
  expect(restored.versions?.mutable).toBe(false);
  await writeFile(path, "{}");
  await env.loadLocks(storage);
  await expect(restored.update(client, true, signal)).rejects.toThrow(/Cannot verify/);
  expect(client.installEnvironment).toHaveBeenCalledTimes(1);
});
