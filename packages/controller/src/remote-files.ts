import { createHash, randomBytes } from "node:crypto";
import { constants as fs, type BigIntStats } from "node:fs";
import { link, lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { maxChunk, maxFile } from "./artifacts.ts";
import { digest, fields, id } from "./jobs.ts";
import { checkInputs, stream, verifyProjectRoot } from "./local-input.ts";
import { destination, filePath, maxComparisonBytes, type ProjectTarget } from "./project.ts";

export type RemoteFileTarget = ProjectTarget & {
  releaseId: string;
  root: "current" | "shared";
  path: string;
};
export type RemoteFileEntry = { name: string; kind: "directory" | "file"; size: number };
export type RemoteFileList = RemoteFileTarget & { exists: boolean; entries: RemoteFileEntry[] };
export type RemoteFileResult = RemoteFileTarget & { size: number; sha256: string };
export type RemoteFileProgress = {
  phase: "hash" | "download" | "upload" | "verify";
  bytes: number;
  total: number;
};
export const remoteFileMethods = [
  "files.list",
  "files.begin",
  "files.chunk",
  "files.commit",
  "files.abort",
] as const;
export type RemoteFileMethod = (typeof remoteFileMethods)[number];
export type RemoteFileRequest = <T>(
  method: RemoteFileMethod,
  params: object,
  decode: (value: unknown) => T,
) => Promise<T>;
type Progress = (event: RemoteFileProgress) => void;
type Transaction = { token: string; size: number };

const targetKeys = ["projectId", "environment", "directory", "releaseId", "root", "path"];
const sizeOK = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= maxFile;
const invalid = () => Error("Unexpected SSH Runner remote file response.");

/** A slash is always a path separator. No hidden names, traversal or invisible controls. */
export function validateRemotePath(path: string, allowRoot = false) {
  if (allowRoot && path === "") return path;
  filePath(path);
  if (
    path.length > 1024 ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(path) ||
    path.split("/").some((part) => part.startsWith(".") || part !== part.trim())
  )
    throw Error("Use a relative file path without hidden names, surrounding spaces or control characters.");
  return path;
}

export function remoteFileTarget(input: RemoteFileTarget, list = false): RemoteFileTarget {
  if (
    !fields(input, targetKeys) ||
    !digest(input.releaseId) ||
    (input.root !== "current" && input.root !== "shared")
  )
    throw Error("Choose a deployed release and a valid remote file root.");
  const { releaseId, root, path } = input;
  return { ...destination(input), releaseId, root, path: validateRemotePath(path, list) };
}

function response(
  target: RemoteFileTarget,
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    fields(value, [...targetKeys, ...keys]) && Object.entries(target).every(([key, v]) => value[key] === v)
  );
}

export function listRemoteFiles(target: RemoteFileTarget, rpc: RemoteFileRequest): Promise<RemoteFileList> {
  return rpc("files.list", target, (result) => {
    if (
      !response(target, result, ["exists", "entries"]) ||
      typeof result.exists !== "boolean" ||
      !Array.isArray(result.entries) ||
      result.entries.length > 2000 ||
      (!result.exists && result.entries.length)
    )
      throw invalid();
    const entries: RemoteFileEntry[] = [];
    const seen = new Set<string>();
    for (const item of result.entries) {
      if (!fields(item, ["name", "kind", "size"])) throw invalid();
      const { name, kind, size } = item;
      if (
        typeof name !== "string" ||
        !name ||
        name.includes("/") ||
        seen.has(name) ||
        (kind !== "file" && kind !== "directory") ||
        !sizeOK(size) ||
        (kind === "directory" && size !== 0)
      )
        throw invalid();
      validateRemotePath(target.path ? target.path + "/" + name : name);
      seen.add(name);
      entries.push({ name, kind, size });
    }
    return { ...target, exists: result.exists, entries };
  });
}

/** Abort local failures explicitly. On transport failure, closing the dedicated Runner discards staging. */
async function transaction(
  target: RemoteFileTarget,
  rpc: RemoteFileRequest,
  transfer: (tx: Transaction) => Promise<void>,
  upload?: { size: number; sha256: string },
): Promise<RemoteFileResult> {
  const tx = await rpc(
    "files.begin",
    {
      ...target,
      ...(upload ? { mode: "upload", size: upload.size, sha256: upload.sha256 } : { mode: "download" }),
    },
    (v) => {
      if (
        !response(target, v, ["token", "size"]) ||
        !id(v.token) ||
        !sizeOK(v.size) ||
        (upload && v.size !== upload.size)
      )
        throw invalid();
      return { token: v.token, size: v.size };
    },
  );
  const { token, size } = tx;
  try {
    await transfer(tx);
    return await rpc("files.commit", { token }, (v) => {
      if (
        !response(target, v, ["size", "sha256"]) ||
        v.size !== size ||
        !digest(v.sha256) ||
        (upload && v.sha256 !== upload.sha256)
      )
        throw invalid();
      return { ...target, size, sha256: v.sha256 };
    });
  } catch (error) {
    try {
      await rpc("files.abort", { token }, (v) => {
        if (!fields(v, ["aborted"]) || v.aborted !== true) throw invalid();
      });
    } catch {
      // The channel may have already closed. Preserve the original failure.
    }
    throw error;
  }
}

async function uploadFile(
  target: RemoteFileTarget,
  local: string,
  rpc: RemoteFileRequest,
  signal: AbortSignal,
  progress?: Progress,
) {
  const source = { path: local.slice(1), role: "upload" };
  const report = ({ phase, bytes, total }: RemoteFileProgress) => progress?.({ phase, bytes, total });
  const input = await stream("/", source, signal, report, undefined, true);
  const total = input.file.size;
  const result = await transaction(
    target,
    rpc,
    async ({ token }) => {
      await stream(
        "/",
        source,
        signal,
        report,
        {
          expected: input,
          send: (offset, data) =>
            rpc("files.chunk", { token, offset, data: data.toString("base64") }, (v) => {
              if (!fields(v, ["token", "offset"]) || v.token !== token || v.offset !== offset + data.length)
                throw invalid();
            }),
        },
        true,
      );
      progress?.({ phase: "verify", bytes: 0, total });
      await checkInputs("/", [input], signal);
    },
    input.file,
  );
  progress?.({ phase: "verify", bytes: total, total });
  return result;
}

async function directory(parts: string[]) {
  const flags = fs.O_DIRECTORY | fs.O_RDONLY | fs.O_NOFOLLOW;
  let parent = await open("/", flags);
  try {
    for (const part of parts) {
      const previous = parent;
      parent = await open("/proc/self/fd/" + previous.fd + "/" + part, flags);
      await previous.close();
    }
    return parent;
  } catch {
    await parent.close();
    throw Error("Choose an existing local folder without symbolic links.");
  }
}

const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;

/** Re-read the staged bytes, including empty files, before publishing the destination. */
async function verifyDownload(
  file: FileHandle,
  result: RemoteFileResult,
  signal: AbortSignal,
  progress?: Progress,
) {
  const { size, sha256 } = result;
  await file.sync();
  const before = await file.stat({ bigint: true });
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(size, maxChunk));
  let offset = 0;
  while (offset < size) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
    if (!bytesRead) throw Error("Incomplete local download.");
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
    progress?.({ phase: "verify", bytes: offset, total: size });
  }
  if (before.size !== BigInt(size) || hash.digest("hex") !== sha256)
    throw Error("Download SHA-256 mismatch.");
  return before;
}

async function downloadChunks(
  { token, size }: Transaction,
  rpc: RemoteFileRequest,
  signal: AbortSignal,
  write: (data: Buffer) => void | Promise<void>,
  progress?: Progress,
) {
  let offset = 0;
  while (offset < size) {
    signal.throwIfAborted();
    const length = Math.min(maxChunk, size - offset);
    const data = await rpc("files.chunk", { token, offset }, (v) => {
      if (
        !fields(v, ["token", "offset", "data"]) ||
        v.token !== token ||
        v.offset !== offset + length ||
        typeof v.data !== "string" ||
        v.data.length !== Math.ceil(length / 3) * 4
      )
        throw invalid();
      const data = Buffer.from(v.data, "base64");
      if (data.length !== length || data.toString("base64") !== v.data) throw invalid();
      return data;
    });
    signal.throwIfAborted();
    await write(data);
    offset += data.length;
    progress?.({ phase: "download", bytes: offset, total: size });
  }
}

/** A review reads one bounded file into memory, never into a local destination. */
export async function readCurrentText(target: RemoteFileTarget, rpc: RemoteFileRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const chunks: Buffer[] = [];
  const result = await transaction(target, rpc, async (tx) => {
    if (tx.size > maxComparisonBytes) throw Error("Text comparison is limited to 256 KiB per file.");
    await downloadChunks(tx, rpc, signal, (data) => {
      chunks.push(data);
    });
    signal.throwIfAborted();
  });
  signal.throwIfAborted();
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== result.size || createHash("sha256").update(bytes).digest("hex") !== result.sha256)
    throw Error("Download SHA-256 mismatch.");
  if (bytes.includes(0)) throw Error("Cannot compare binary files.");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

async function downloadFile(
  target: RemoteFileTarget,
  local: string,
  rpc: RemoteFileRequest,
  signal: AbortSignal,
  progress?: Progress,
) {
  const parts = local.slice(1).split("/");
  const name = parts.pop()!;
  const parent = await directory(parts);
  const prefix = "/proc/self/fd/" + parent.fd + "/";
  const temporary = prefix + ".jetanvil-" + randomBytes(16).toString("hex");
  const exists = () => Error("The local file already exists. Choose a different name.");
  try {
    if (
      await lstat(prefix + name).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      })
    )
      throw exists();
    const file = await open(temporary, fs.O_CREAT | fs.O_EXCL | fs.O_RDWR | fs.O_NOFOLLOW, 0o600);
    try {
      const result = await transaction(target, rpc, (tx) =>
        downloadChunks(tx, rpc, signal, (data) => file.writeFile(data), progress),
      );
      const verified = await verifyDownload(file, result, signal, progress);
      const current = await directory(parts);
      try {
        const staged = await lstat(temporary, { bigint: true });
        if (
          !same(verified, staged) ||
          staged.nlink !== 1n ||
          staged.ctimeNs !== verified.ctimeNs ||
          !same(await parent.stat({ bigint: true }), await current.stat({ bigint: true }))
        )
          throw Error("The local download or its destination changed during transfer.");
        signal.throwIfAborted();
        // A same-directory hard link publishes all bytes atomically and never replaces an existing path.
        await link(temporary, prefix + name).catch((error) => {
          if (error.code === "EEXIST") throw exists();
          throw error;
        });
      } finally {
        await current.close();
      }
      return result;
    } finally {
      try {
        const saved = await lstat(temporary, { bigint: true }).catch(() => undefined);
        if (saved && same(saved, await file.stat({ bigint: true }))) await unlink(temporary);
      } finally {
        await file.close();
      }
    }
  } finally {
    await parent.close();
  }
}

export function transferRemoteFile(
  mode: "download" | "upload",
  target: RemoteFileTarget,
  local: string,
  rpc: RemoteFileRequest,
  signal: AbortSignal,
  progress?: Progress,
) {
  if (
    typeof local !== "string" ||
    local
      .split("/")
      .slice(1)
      .some((p) => !p || p === "." || p === "..") ||
    /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(local)
  )
    throw Error("Choose an absolute local file path.");
  verifyProjectRoot(local);
  signal.throwIfAborted();
  return (mode === "upload" ? uploadFile : downloadFile)(target, local, rpc, signal, progress);
}
