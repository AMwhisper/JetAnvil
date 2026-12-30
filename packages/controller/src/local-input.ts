import { createHash } from "node:crypto";
import { constants as fs, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { maxChunk, maxFile } from "./artifacts.ts";

export type LocalSource<R extends string> = { role: R; path: string };
export type LocalInput<R extends string> = {
  source: LocalSource<R>;
  file: { role: R; size: number; sha256: string };
  stat: BigIntStats;
};
type Upload<R extends string> = {
  expected: LocalInput<R>;
  send: (offset: number, data: Buffer) => Promise<void>;
};
export type LocalProgress<R extends string> = (event: {
  phase: "hash" | "upload";
  role: R;
  bytes: number;
  total: number;
}) => void;

export function verifyProjectRoot(root: string) {
  if (
    process.platform !== "linux" ||
    !isAbsolute(root) ||
    root.includes("\0") ||
    root.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error("Expected an absolute Linux project root.");
}

/** A file was written while it was read. Reading it again soon is likely to work. */
export class LocalFilesChanged extends Error {}

export function changed() {
  return new LocalFilesChanged("Local artifacts changed. Preview the files again before syncing.");
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeNs === b.ctimeNs;
}

// Walk from / via pinned Linux directory descriptors. A parent directory cannot
// be replaced by a symlink between checking its name and opening the next part.
async function localFile(root: string, source: LocalSource<string>) {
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

export async function checkInputs(root: string, inputs: LocalInput<string>[], signal: AbortSignal) {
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

export async function stream<R extends string>(
  root: string,
  source: LocalSource<R>,
  signal: AbortSignal,
  progress?: LocalProgress<R>,
  upload?: Upload<R>,
  allowEmpty = false,
  // Local builds copy the same checked bytes they hash without reopening a pathname.
  capture?: (chunk: Buffer) => Promise<void>,
): Promise<LocalInput<R>> {
  signal.throwIfAborted();
  const { role } = source;
  const handle = await localFile(root, source);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n)
      throw new Error("Expected a regular " + role + " artifact without hard links.");
    if (stat.size > maxFile || (!allowEmpty && stat.size < 1n))
      throw new Error(
        allowEmpty
          ? "A project file exceeds 8 GiB."
          : "The " + role + " artifact must be between 1 byte and 8 GiB.",
      );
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
      if (capture) await capture(part);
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
