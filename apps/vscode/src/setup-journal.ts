import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkDeploymentDirectory } from "@jetanvil/core";
import { deploymentBinding, type ProjectTarget } from "@jetanvil/controller";
import { readManifest } from "@jetanvil/discovery/import";
import type { SetupLock } from "./python-lock.ts";

type SetupIntent = ProjectTarget & { target: string; previous: string | null; lock: SetupLock };
export type PendingSetup = SetupIntent & {
  operation: string;
  phase: "preparing" | "committing" | "published";
  releaseId: string | null;
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const digest = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const uuid = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const invalid = () => Error("Cannot verify the pending setup. Review the local setup journal.");
const conflict = () => Error("Another setup is pending or changed. Review this project before continuing.");
const limit = 512 * 1024;

function validate(state: PendingSetup) {
  const { operation, target, projectId, environment, directory, previous, lock, phase, releaseId } = state;
  if (
    !uuid(operation) ||
    !digest(target) ||
    !uuid(projectId) ||
    typeof environment !== "string" ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(environment) ||
    ["constructor", "prototype"].includes(environment) ||
    (previous !== null && !digest(previous)) ||
    !["preparing", "committing", "published"].includes(phase) ||
    !(digest(releaseId) || (releaseId === null && phase === "preparing")) ||
    !lock ||
    (lock.original !== null && !digest(lock.original)) ||
    !digest(lock.candidateHash)
  )
    throw invalid();
  checkDeploymentDirectory(directory, { projectId, environment });
  const binding = deploymentBinding({ projectId, environment, directory }, lock.binding);
  if (
    binding.kind !== "locked" ||
    binding.pythonEnvironment.mode !== "isolated" ||
    !isDeepStrictEqual(state, {
      operation,
      target,
      projectId,
      environment,
      directory,
      previous,
      phase,
      releaseId,
      lock: { original: lock.original, candidateHash: lock.candidateHash, binding },
    })
  )
    throw invalid();
}

async function syncDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function privateDirectory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid?.()) throw invalid();
}

// The child and extension host share one open file description. The kernel drops
// its lock when the host closes the descriptor or exits, even on an abrupt crash.
async function holdDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (process.platform === "linux") {
      const { status } = spawnSync("/usr/bin/flock", ["--exclusive", "--nonblock", "3"], {
        stdio: ["ignore", "ignore", "ignore", handle.fd],
        timeout: 2000,
      });
      if (status === 1)
        throw Error("Another window is finishing setup. Wait for it to finish and review again.");
      if (status !== 0)
        throw Error(
          "Cannot lock the local setup journal. Check /usr/bin/flock (util-linux) and filesystem locking support.",
        );
    }
    return () => handle.close();
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** One durable intent per physical project, shared by all workspaces on this host.
 * The payload never changes. The file name records phase + release ID and binds both to the
 * payload and project. Renaming that exact file advances the operation atomically. A stale
 * window cannot update or remove a newer operation, even between reading and writing. */
export class SetupJournal {
  private readonly base: string;
  private readonly path: string;
  constructor(storage: string, lockPath: string) {
    this.base = join(storage, "setup-v1");
    this.path = join(this.base, hash(join(realpathSync(dirname(lockPath)), basename(lockPath))));
  }

  private record(state: PendingSetup) {
    validate(state);
    const { phase, releaseId, ...intent } = state;
    const text = JSON.stringify(intent);
    if (Buffer.byteLength(text) > limit) throw invalid();
    const stage = phase + "." + (releaseId ?? "none");
    const name = stage + "." + hash(basename(this.path) + stage + text) + ".json";
    return { text, name };
  }

  async read(): Promise<PendingSetup | undefined> {
    let entries: string[];
    try {
      await privateDirectory(this.base);
      await privateDirectory(this.path);
      entries = await readdir(this.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (!entries.length) return;
    const name = entries[0]!;
    const [phase, release] = name.split(".");
    const file = join(this.path, name);
    const info = await lstat(file);
    if (
      entries.length !== 1 ||
      !info.isFile() ||
      info.nlink !== 1 ||
      info.mode & 0o077 ||
      info.uid !== process.getuid?.()
    )
      throw invalid();
    const text = await readManifest(file, limit);
    try {
      const state: PendingSetup = {
        ...JSON.parse(text),
        phase,
        releaseId: release === "none" ? null : release,
      };
      const expected = this.record(state);
      if (name !== expected.name || text !== expected.text || info.size !== Buffer.byteLength(text))
        throw invalid();
      return state;
    } catch {
      // Never surface fragments of malformed local state in a notification.
      throw invalid();
    }
  }

  async create(input: SetupIntent): Promise<PendingSetup> {
    const state: PendingSetup = {
      ...structuredClone(input),
      operation: randomUUID(),
      phase: "preparing",
      releaseId: null,
    };
    const { name, text } = this.record(state);
    const created = await mkdir(this.base, { mode: 0o700, recursive: true });
    await privateDirectory(this.base);
    if (created) await syncDirectory(dirname(this.base));
    if (await this.read()) throw conflict();
    // Publish a nonempty directory. A concurrent nonempty destination cannot be replaced.
    const temp = await mkdtemp(join(this.base, ".new-"));
    let moved = false;
    try {
      // Exercise locking before publishing the intent or installing anything.
      const release = await holdDirectory(temp);
      await release();
      const file = await open(join(temp, name), "wx", 0o600);
      try {
        await file.writeFile(text);
        await file.sync();
      } finally {
        await file.close();
      }
      await syncDirectory(temp);
      await rename(temp, this.path);
      moved = true;
      await syncDirectory(this.base);
      return state;
    } catch (error) {
      if (["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw conflict();
      throw error;
    } finally {
      if (!moved) {
        await unlink(join(temp, name)).catch(() => {});
        await rmdir(temp).catch(() => {});
      }
    }
  }

  async claim(state: PendingSetup) {
    const release = await holdDirectory(this.path);
    try {
      // An empty journal directory may have been replaced by a new operation.
      if (!isDeepStrictEqual(await this.read(), state)) throw conflict();
      return release;
    } catch (error) {
      await release();
      throw error;
    }
  }

  private async advance(state: PendingSetup, next?: PendingSetup) {
    const before = join(this.path, this.record(state).name);
    if (!isDeepStrictEqual(await this.read(), state)) throw conflict();
    if (next) {
      await rename(before, join(this.path, this.record(next).name));
      Object.assign(state, next);
    } else await unlink(before);
    await syncDirectory(this.path);
  }
  async begin(state: PendingSetup, releaseId: string) {
    if (state.phase !== "preparing" || state.releaseId !== null || !digest(releaseId)) throw conflict();
    await this.advance(state, { ...state, releaseId });
  }
  async committing(state: PendingSetup) {
    if (state.phase !== "preparing" || !state.releaseId) throw conflict();
    await this.advance(state, { ...state, phase: "committing" });
  }
  async published(state: PendingSetup) {
    if (state.phase !== "committing") throw conflict();
    await this.advance(state, { ...state, phase: "published" });
  }
  async clear(state: PendingSetup) {
    await this.advance(state);
  }
}
