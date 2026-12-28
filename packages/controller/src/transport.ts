import { createHash } from "node:crypto";
import { constants as fs, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  artifactResult,
  ArtifactRejected,
  checkRoles,
  manifest,
  maxChunk,
  maxFile,
  sameFiles,
  type Artifact,
  type ArtifactPlan,
  type ArtifactRole,
} from "./artifacts.ts";
import type { SSHConnection, WorkspaceParams } from "./ssh.ts";

export type ArtifactSource = { role: ArtifactRole; path: string };
export type TransferProgress = {
  phase: "hash" | "upload" | "verify";
  role: ArtifactRole;
  bytes: number;
  total: number;
};
type Progress = (event: TransferProgress) => void;
type Input = { source: ArtifactSource; file: Artifact; stat: BigIntStats };

function selected(sources: ArtifactSource[]) {
  if (!Array.isArray(sources)) throw new Error("Expected project artifact paths.");
  checkRoles(sources.map((s) => s?.role));
  return sources.map(({ role, path }) => {
    if (
      typeof path !== "string" ||
      path.length > 4096 ||
      path.trim() !== path ||
      /[:\\\x00-\x1f\x7f]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error("Use a relative project path for each artifact.");
    return { role, path };
  });
}

function changed() {
  return new Error("Local artifacts changed. Preview the files again before syncing.");
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeNs === b.ctimeNs;
}

// Walk from / via pinned Linux directory descriptors. A parent directory cannot
// be replaced by a symlink between checking its name and opening the next part.
async function localFile(root: string, source: ArtifactSource) {
  const flags = fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK | fs.O_NOCTTY;
  const parts = [...root.split("/").filter(Boolean), ...source.path.split("/")];
  const name = parts.pop()!;
  let directory: FileHandle | undefined;
  try {
    directory = await open("/", flags | fs.O_DIRECTORY);
    for (const part of parts) {
      const parent: FileHandle = directory;
      directory = await open("/proc/self/fd/" + parent.fd + "/" + part, flags | fs.O_DIRECTORY);
      await parent.close();
    }
    return await open("/proc/self/fd/" + directory.fd + "/" + name, flags);
  } catch {
    throw new Error(
      "Cannot open the local " + source.role + " artifact. Check the path, permissions and symlinks.",
    );
  } finally {
    await directory?.close();
  }
}

async function checkInputs(root: string, inputs: Input[], signal: AbortSignal) {
  for (const input of inputs) {
    signal.throwIfAborted();
    const handle = await localFile(root, input.source);
    try {
      if (!sameFile(input.stat, await handle.stat({ bigint: true }))) throw changed();
    } finally {
      await handle.close();
    }
  }
}

async function stream(
  root: string,
  source: ArtifactSource,
  signal: AbortSignal,
  progress?: Progress,
  upload?: { expected: Input; send: (offset: number, data: Buffer) => Promise<void> },
): Promise<Input> {
  signal.throwIfAborted();
  const { role } = source;
  const handle = await localFile(root, source);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n)
      throw new Error("Expected a regular " + role + " artifact without hard links.");
    if (stat.size < 1n || stat.size > maxFile)
      throw new Error("The " + role + " artifact must be between 1 byte and 8 GiB.");
    if (upload && !sameFile(upload.expected.stat, stat)) throw changed();
    const total = Number(stat.size);
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(total, maxChunk));
    let bytes = 0;
    while (bytes < total) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(total - bytes, buffer.length), bytes);
      if (!bytesRead) throw changed();
      const part = buffer.subarray(0, bytesRead);
      hash.update(part);
      if (upload) {
        if (!sameFile(stat, await handle.stat({ bigint: true }))) throw changed();
        // Await each acknowledgement before reusing the buffer or reading more.
        await upload.send(bytes, part);
      }
      bytes += bytesRead;
      progress?.({ phase: upload ? "upload" : "hash", role, bytes, total });
    }
    signal.throwIfAborted();
    const sha256 = hash.digest("hex");
    if (
      !sameFile(stat, await handle.stat({ bigint: true })) ||
      (upload && sha256 !== upload.expected.file.sha256)
    )
      throw changed();
    return { source, stat, file: { role, size: total, sha256 } };
  } finally {
    await handle.close();
  }
}

function verifying(files: Artifact[], complete: boolean, progress?: Progress) {
  for (const { role, size } of files)
    progress?.({ phase: "verify", role, bytes: complete ? size : 0, total: size });
}

/** Explicit two-file selection. No recursive copy or inferred project uploads. */
export class FileTransport {
  readonly #client: SSHConnection;
  readonly #root: string;

  constructor(client: SSHConnection, root: string) {
    if (
      process.platform !== "linux" ||
      !isAbsolute(root) ||
      root.includes("\0") ||
      root.split("/").some((part) => part === "." || part === "..")
    )
      throw new Error("Expected an absolute Linux project root.");
    this.#client = client;
    this.#root = root;
  }

  async preview(
    workspace: WorkspaceParams,
    sources: ArtifactSource[],
    signal: AbortSignal,
    onProgress?: Progress,
  ): Promise<ArtifactPlan> {
    const target = { ...workspace };
    const inputs: Input[] = [];
    for (const source of selected(sources)) inputs.push(await stream(this.#root, source, signal, onProgress));
    const files = inputs.map((input) => input.file);
    verifying(files, false, onProgress);
    const plan = await this.#client.artifactPlan("artifact.status", target, files, signal);
    await checkInputs(this.#root, inputs, signal);
    verifying(files, true, onProgress);
    signal.throwIfAborted();
    return plan;
  }

  async sync(
    workspace: WorkspaceParams,
    sources: ArtifactSource[],
    plan: ArtifactPlan,
    signal: AbortSignal,
    onProgress?: Progress,
  ): Promise<ArtifactPlan> {
    const target = { ...workspace };
    const expected = artifactResult("artifact.status", manifest(plan.files), plan);
    // Rehash even the files expected to be reused, before starting a transaction.
    const inputs: Input[] = [];
    for (const source of selected(sources)) inputs.push(await stream(this.#root, source, signal, onProgress));
    const files = inputs.map((input) => input.file);
    if (!sameFiles(files, expected.files)) throw changed();
    await checkInputs(this.#root, inputs, signal);
    const begin = await this.#client.artifactPlan("artifact.begin", target, files, signal);
    const uploaded: ArtifactRole[] = [];
    if (begin.current) {
      await checkInputs(this.#root, inputs, signal);
      return { ...begin, uploaded };
    }

    const transaction = begin.token!;
    let verified: ArtifactPlan;
    try {
      if (expected.current || begin.needed.some((role) => !expected.needed.includes(role)))
        throw new Error("Remote artifacts changed. Preview again before syncing additional files.");
      for (const input of inputs) {
        const { role } = input.file;
        if (!begin.needed.includes(role)) continue;
        await stream(this.#root, input.source, signal, onProgress, {
          expected: input,
          send: (offset, data) => this.#client.artifactChunk(transaction, role, offset, data, signal),
        });
        uploaded.push(role);
      }
      verifying(files, false, onProgress);
      await checkInputs(this.#root, inputs, signal);
      verified = await this.#client.artifactCommit(transaction, files, signal);
    } catch (error) {
      // A canceled local read must still clean up. An interrupted RPC closes
      // the channel, so the Runner's EOF cleanup takes over in that case.
      if (!(error instanceof ArtifactRejected) && this.#client.connected)
        await this.#client.artifactAbort(transaction).catch(() => this.#client.close());
      throw error;
    }
    verifying(files, true, onProgress);
    return { ...verified, uploaded };
  }
}
