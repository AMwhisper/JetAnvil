import { afterEach, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { withPythonLock } from "@jetanvil/core";
import { SetupJournal } from "../src/setup-journal.ts";

vi.mock("node:child_process", { spy: true });

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});
const projectId = "c3754b22-febc-4924-acc3-5231097a58ee";
const environment = "dev";
const pythonEnvironment = {
  mode: "isolated" as const,
  source: "wheelhouse" as const,
  requirements: ["demo>=1"],
  lock: {
    pythonVersion: "3.10.12",
    platform: "linux-x86_64",
    packages: [{ name: "demo", version: "1.0", sha256: "a".repeat(64) }],
  },
};
const target = "b".repeat(64);
const previous = "c".repeat(64);
const next = "d".repeat(64);
const binding = {
  kind: "locked" as const,
  pythonEnvironment,
  lockSource: "pypi" as const,
  lockDigest: withPythonLock(undefined, projectId, environment, { ...pythonEnvironment, source: "pypi" })
    .python!.dev!.digest,
};
const input = {
  projectId,
  environment,
  target,
  previous,
  directory: ".jetanvil/projects/" + projectId + "/dev",
  lock: { binding, original: null, candidateHash: "e".repeat(64) },
};
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "ja-setup-"));
  roots.push(root);
  const storage = join(root, "extension");
  const folder = join(root, "source");
  await mkdir(folder);
  const journal = (path = folder) => new SetupJournal(storage, join(path, "jetanvil.lock"));
  return { root, storage, folder, journal };
}

it("persists every publication boundary and never confuses two releases sharing one lock", async () => {
  const { journal } = await fixture();
  const first = journal();
  expect(await first.read()).toBeUndefined();
  const state = await first.create({ ...input, previous: null });
  expect(await journal().read()).toEqual({ ...state, phase: "preparing", releaseId: null });
  await expect(first.committing(state)).rejects.toThrow();
  await expect(first.begin(state, "transfer-token")).rejects.toThrow();
  await first.begin(state, next);
  expect(await journal().read()).toEqual({ ...state, phase: "preparing", releaseId: next });
  await expect(first.published(state)).rejects.toThrow();
  await first.committing(state);
  const restored = (await journal().read())!;
  expect(restored).toEqual({ ...state, phase: "committing", releaseId: next });
  await journal().published(restored);
  expect(await journal().read()).toEqual({ ...state, phase: "published", releaseId: next });
  await expect(first.clear(state)).rejects.toThrow();
  await journal().clear(restored);
  const another = await journal().create({ ...input, previous: next });
  expect(another.operation).not.toBe(state.operation);
  await journal().begin(another, next);
  await journal().committing(another);
  await journal().published(another);
  await expect(first.clear(restored)).rejects.toThrow();
  expect(await first.read()).toEqual(another);
});

it("serializes simultaneous writers across aliases, without blocking a different local project", async () => {
  const { root, folder, journal } = await fixture();
  const alias = join(root, "alias");
  await symlink(folder, alias);
  const one = journal(),
    two = journal(alias);
  const results = await Promise.allSettled([
    one.create(input),
    two.create({ ...input, target: "a".repeat(64) }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const a = (await one.read())!,
    b = (await two.read())!;
  expect(a).toEqual(b);
  const transitions = await Promise.allSettled([one.begin(a, next), two.begin(b, previous)]);
  expect(transitions.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect([next, previous]).toContain((await one.read())!.releaseId);
  expect(await journal(root).read()).toBeUndefined();
  await journal(root).create(input);
  await one.clear((await two.read())!);
  expect(await two.read()).toBeUndefined();
  expect(await journal(root).read()).toBeDefined();
});

it("rejects a stale claim even when the new record has identical setup inputs", async () => {
  const { journal } = await fixture();
  const first = journal();
  const previous = await first.create(input);
  await first.clear(previous);
  const current = await journal().create(input);
  await expect(first.claim(previous)).rejects.toThrow(/pending or changed/);
  const release = await journal().claim(current);
  await release();
  expect(await first.read()).toEqual(current);
});

it.skipIf(process.platform !== "linux")("fails before publishing an intent without local flock", async () => {
  const { journal, storage } = await fixture();
  vi.mocked(spawnSync).mockReturnValueOnce(spawnSync(join(storage, "missing-flock")));
  await expect(journal().create(input)).rejects.toThrow(/flock.*util-linux/);
  expect(await journal().read()).toBeUndefined();
  expect(await readdir(join(storage, "setup-v1"))).toEqual([]);
});

it.skipIf(process.platform !== "linux")("releases a setup claim when its owner is killed", async () => {
  const { journal, storage } = await fixture();
  const state = await journal().create(input);
  const base = join(storage, "setup-v1");
  const path = join(base, (await readdir(base))[0]!);
  // Keep the inherited descriptor open without a helper process surviving the owner.
  const owner = spawn("/usr/bin/flock", ["--exclusive", "--nonblock", "--no-fork", path, "/bin/cat"]);
  const exited = once(owner, "exit");
  try {
    owner.stdin.write("locked");
    const [ready] = await Promise.race([once(owner.stdout, "data"), exited]);
    expect(String(ready)).toBe("locked");
    await expect(journal().claim(state)).rejects.toThrow(/Another window/);
  } finally {
    owner.kill("SIGKILL");
    await exited;
  }
  const release = await journal().claim(state);
  await release();
  expect(await journal().read()).toEqual(state);
});

it("rejects malformed intents, foreign bindings, unexpected fields and deployment paths", async () => {
  const { journal } = await fixture();
  for (const patch of [
    { target: "another" },
    { projectId: "unknown" },
    { environment: "other" },
    { directory: "../another" },
    { previous: "untrusted" },
    { token: "transfer" },
    { lock: { ...input.lock, original: "bad" } },
    { lock: { ...input.lock, binding: { ...binding, lockSource: undefined } } },
    { lock: { ...input.lock, binding: { ...binding, lockDigest: previous } } },
  ]) {
    await expect(journal().create({ ...input, ...patch })).rejects.toThrow();
    expect(await journal().read()).toBeUndefined();
  }
});

it("fails closed on corrupted, ambiguous, non-private or substituted records", async () => {
  const { storage, root, journal } = await fixture();
  const state = await journal().create(input);
  const [file] = (await readdir(storage, { recursive: true })).filter((name) => name.endsWith(".json"));
  const path = join(storage, file!);
  const saved = await readFile(path, "utf8");
  for (const change of [saved + " ", saved.replace(previous, next), saved.replace(target, next), "{"]) {
    await writeFile(path, change);
    await expect(journal().read()).rejects.toThrow();
    await expect(journal().clear(state)).rejects.toThrow();
  }
  await writeFile(path, saved);
  await chmod(path, 0o644);
  await expect(journal().read()).rejects.toThrow();
  await chmod(path, 0o600);
  await link(path, join(root, "other"));
  await expect(journal().read()).rejects.toThrow();
  await rm(join(root, "other"));
  await rename(path, join(root, "original"));
  await symlink(join(root, "original"), path);
  await expect(journal().read()).rejects.toThrow();
  await expect(journal().create(input)).rejects.toThrow();
});
