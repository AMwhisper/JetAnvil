import { createHash } from "node:crypto";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseLock,
  checkPythonLock,
  withPythonLock,
  type PythonLockEntry,
  type PythonLockInput,
  type EnvironmentRequest,
  type LockV1,
} from "@jetanvil/core";
import type { PythonEnvironmentSpec, SSHConnection } from "@jetanvil/controller";
import { readManifest } from "@jetanvil/discovery/import";
import type { PythonVersionView, VersionsView } from "./protocol.ts";

type Channel = Pick<SSHConnection, "resolveEnvironment" | "inspectEnvironment" | "installEnvironment">;
type History = Pick<import("vscode").Memento, "get" | "update">;
const limit = 8 * 1024 * 1024;
async function readLock(path: string) {
  try {
    return await readManifest(path, limit);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Cooperating writers share an exclusive staging file. Compare the exact input
// again after the slow SSH operation and before replacing the local lock.
async function replace(path: string, before: string | undefined, after: string, guard: () => void) {
  const staging = path + ".writing";
  const handle = await open(staging, "wx", 0o600);
  let moved = false;
  try {
    if (before !== undefined) {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.nlink !== 1) throw Error("Expected a private regular jetanvil.lock file.");
      await handle.chmod(stat.mode & 0o777);
    }
    await handle.writeFile(after);
    await handle.sync();
    if ((await readLock(path)) !== before) throw Error("jetanvil.lock changed. Refresh the project.");
    guard();
    if (before === undefined) await link(staging, path);
    else {
      await rename(staging, path);
      moved = true;
    }
  } finally {
    await handle.close();
    if (!moved)
      await unlink(staging).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
  }
}
function display(entry: PythonLockEntry): PythonVersionView {
  const { digest, source, lock } = entry;
  return { digest, source, ...lock };
}
function diff(before: PythonLockEntry | undefined, after: PythonLockEntry) {
  const old = new Map(before?.lock.packages.map((p) => [p.name, p]));
  const next = new Map(after.lock.packages.map((p) => [p.name, p]));
  const changes: NonNullable<VersionsView["proposal"]>["changes"] = [];
  for (const name of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(name),
      b = next.get(name);
    if (a?.version !== b?.version || a?.sha256 !== b?.sha256)
      changes.push({ name, from: a?.version, to: b?.version, repacked: a?.version === b?.version });
  }
  return changes;
}

/** Active pins are portable. Previous choices are private to this VS Code workspace.
 * Neither a Webview nor a workspace file can select a network source or a device path. */
export class PythonVersions {
  readonly path: string;
  readonly view: VersionsView;
  private original?: string;
  private document?: LockV1;
  private history: PythonLockEntry[] = [];
  private candidate?: LockV1;
  private readonly key: string;
  private storage?: History;
  private loaded = false;
  writing = false;
  constructor(
    private readonly request: EnvironmentRequest,
    file: string,
  ) {
    this.path = join(dirname(file), "jetanvil.lock");
    this.key =
      "pythonHistory:" +
      createHash("sha256")
        .update(JSON.stringify([this.path, request.projectId, request.environment]))
        .digest("hex");
    this.view = { state: "unlocked", frozen: request.settings.lock?.mode === "frozen", history: [] };
  }

  get activeDocument() {
    return this.document;
  }
  get current() {
    return this.document?.python?.[this.request.environment];
  }
  get mutable() {
    return this.loaded && !this.view.frozen && this.view.state !== "invalid";
  }

  private restoreHistory() {
    this.history = [];
    const items = this.storage?.get<unknown>(this.key);
    if (this.current && Array.isArray(items))
      for (const item of items.slice(0, 5)) {
        try {
          // Treat storage as untrusted. Rebuild the digest with this project's identity.
          const { digest, ...input } = item as PythonLockEntry;
          if (digest === this.current.digest) continue;
          const doc = withPythonLock(undefined, this.request.projectId, this.request.environment, input);
          const prior = checkPythonLock(doc, this.request);
          if (prior.digest === digest) this.history.push(prior);
        } catch {
          /* Old constraints and invalid snapshots are not rollback targets. */
        }
      }
    this.view.history = this.history.map((prior) => {
      const changes = this.current && diff(this.current, prior);
      const label =
        changes
          ?.slice(0, 3)
          .map((c) => (c.to ? c.name + " " + c.to : "Remove " + c.name))
          .join(", ") || prior.lock.platform;
      return { digest: prior.digest, label };
    });
  }

  /** Returns true when observations and approvals no longer describe the on-disk file. */
  async load(storage: History) {
    this.storage = storage;
    let text: string | undefined;
    try {
      text = await readLock(this.path);
      if (this.loaded && text === this.original && this.view.state !== "invalid") return false;
      const doc = text === undefined ? undefined : parseLock(text);
      if (doc && doc.projectId !== this.request.projectId) throw Error("Lock project identity mismatch.");
      this.document = doc;
      this.view.current = this.current && display(this.current);
      this.view.state = "unlocked";
      this.view.blocked = undefined;
      if (this.current) {
        try {
          checkPythonLock(doc!, this.request);
          this.view.state = "locked";
        } catch {
          this.view.state = "stale";
          this.view.blocked =
            "The Python lock no longer matches the project. Review the requirements and update the lock.";
        }
      }
      if (this.view.frozen && this.view.state !== "locked")
        this.view.blocked = "Frozen mode requires matching Python pins in jetanvil.lock.";
    } catch {
      this.document = undefined;
      this.view.current = undefined;
      this.view.state = "invalid";
      this.view.blocked = "Cannot verify jetanvil.lock. Review its identity, integrity and permissions.";
    }
    this.discard();
    this.original = text;
    this.loaded = true;
    this.restoreHistory();
    return true;
  }

  async unchanged() {
    return this.loaded && this.view.state !== "invalid" && (await readLock(this.path)) === this.original;
  }
  discard() {
    this.view.error = undefined;
    this.view.message = undefined;
    this.view.proposal = undefined;
    this.candidate = undefined;
  }
  private prepare(input: PythonLockInput, rollback = false) {
    if (!this.mutable) throw Error("This Python lock is read-only.");
    const { projectId, environment } = this.request;
    const doc = withPythonLock(this.document, projectId, environment, input);
    const next = checkPythonLock(doc, this.request);
    if (next.digest === this.current?.digest) {
      this.view.message = "Already up to date. No changes to jetanvil.lock.";
      return;
    }
    this.candidate = doc;
    this.view.proposal = {
      kind: rollback ? "rollback" : this.current ? "update" : "lock",
      target: display(next),
      changes: diff(this.current, next),
    };
  }
  async resolve(client: Channel, spec: PythonEnvironmentSpec, signal: AbortSignal) {
    if (!this.mutable) throw Error("This Python lock is read-only.");
    this.discard();
    const { projectId, environment } = this.request;
    const { mode, source, requirements } = spec;
    const { lock } = await client.resolveEnvironment(
      { projectId, environment, mode, source, requirements },
      signal,
    );
    signal.throwIfAborted();
    this.prepare({ mode, source, requirements, lock });
  }
  rollback(digest: string) {
    const prior = this.history.find((p) => p.digest === digest);
    if (!this.mutable || !prior) return false;
    this.discard();
    const { mode, source, requirements, lock } = prior;
    this.prepare({ mode, source, requirements, lock }, true);
    return true;
  }
  async apply(
    client: Channel,
    digest: string,
    signal: AbortSignal,
    validate: () => Promise<void>,
    guard: () => void,
  ) {
    const { projectId, environment } = this.request;
    const candidate = this.candidate;
    const proposal = this.view.proposal;
    if (!this.mutable || !candidate || !proposal || digest !== proposal.target.digest)
      throw Error("Review the lock preview again.");
    const target = checkPythonLock(candidate, this.request);
    const { mode, source, requirements, lock } = target;
    const request = { projectId, environment, mode, source, requirements, lock };
    const text = JSON.stringify(candidate, null, 2) + "\n";
    if (Buffer.byteLength(text) > limit) throw Error("Lock exceeds 8 MiB.");
    const rollback = proposal.kind === "rollback";
    await validate();
    guard();
    const result = await (rollback
      ? client.inspectEnvironment(request, signal)
      : client.installEnvironment(request, signal));
    signal.throwIfAborted();
    if (result.status !== "ready")
      throw Error("Previous environment is missing or changed. The current lock is unchanged.");
    if (this.current) {
      const prior = [this.current, ...this.history.filter((p) => p.digest !== this.current!.digest)].slice(
        0,
        5,
      );
      await this.storage!.update(this.key, prior);
    }
    await validate();
    const verify = () => {
      signal.throwIfAborted();
      guard();
      if (candidate !== this.candidate) throw Error("Lock preview changed.");
    };
    verify();
    this.writing = true;
    try {
      await replace(this.path, this.original, text, verify);
      this.original = text;
      this.document = candidate;
      this.view.state = "locked";
      this.view.current = display(target);
      this.view.blocked = undefined;
      this.discard();
      this.restoreHistory();
      this.view.message = rollback
        ? "Previous lock restored for new sessions."
        : "Verified environment saved to jetanvil.lock.";
      return result;
    } finally {
      this.writing = false;
    }
  }
}
