import { checkDeploymentDirectory } from "@jetanvil/core";
import { isDeepStrictEqual } from "node:util";
import { fields, digest, id } from "./jobs.ts";
import { maxFile } from "./artifacts.ts";
import {
  checkInputs,
  stream,
  verifyProjectRoot,
  type LocalInput,
  type LocalSource,
  type LocalProgress,
} from "./local-input.ts";
import type { SSHConnection } from "./ssh.ts";
import type { DeploymentBinding } from "./releases.ts";

export const maxProjectFiles = 2000;
export const maxManifestBytes = 480 * 1024;
// Match MAX_COMPARE_BYTES in the Runner for both deployment and rollback reviews.
export const maxComparisonBytes = 256 * 1024;

export type ProjectTarget = { projectId: string; environment: string; directory: string };
export type ReleaseMetadata = {
  name?: string;
  notes?: string;
  commit?: string;
  dirty?: boolean;
  /** Reason no HEAD was captured. Omitted by clients predating Git status reporting. */
  git?: "no-commits" | "not-tracked" | "unavailable";
};

/** Snapshot the user-visible details and Git provenance before asynchronous hashing. */
export function validateReleaseMetadata(value: unknown): ReleaseMetadata {
  const invalid = () =>
    new Error("Invalid deployment metadata. Check the version name, notes and Git status.");
  if (
    !fields(value, ["name", "notes", "commit", "dirty", "git"]) ||
    Object.prototype.toString.call(value) !== "[object Object]"
  )
    throw invalid();
  const metadata = { ...value };
  const text = (v: unknown, limit: number): v is string =>
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= 2 * limit &&
    [...v].length <= limit &&
    v.trim() === v &&
    !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(v);
  if (
    ("name" in metadata && !text(metadata.name, 80)) ||
    ("notes" in metadata && !text(metadata.notes, 500)) ||
    ("commit" in metadata &&
      (typeof metadata.commit !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(metadata.commit))) ||
    ("dirty" in metadata && (typeof metadata.dirty !== "boolean" || !("commit" in metadata))) ||
    ("git" in metadata &&
      ("commit" in metadata ||
        (metadata.git !== "no-commits" && metadata.git !== "not-tracked" && metadata.git !== "unavailable")))
  )
    throw invalid();
  return metadata;
}

/** A remote manifest observation never authorizes a deployment or launch. */
export type ProjectInspection = ProjectTarget & {
  releaseId: string | null;
  files: number;
  bytes: number;
  integrity: "verified" | "changed" | "missing";
  busy: boolean;
  /** Python programs that start with the environment of this release. Missing unless it has one for ROS 2. */
  nodes?: string[];
};
/** Only the destination path is sent to the Runner. */
export type ProjectSource = { source: string; path: string };
export type ProjectProgress = {
  phase: "hash" | "upload" | "verify";
  path: string;
  bytes: number;
  total: number;
  /** All files of this upload together. */
  all?: { bytes: number; total: number };
};
export type ProjectFile = { path: string; size: number; sha256: string; executable: boolean };
type Status = {
  current: boolean;
  previous: string | null;
  needed: number[];
  removed: string[];
  untracked?: true;
  /** A link can need publication even when the existing release is current. */
  linkPending?: true;
};
type ProjectSelection = ProjectTarget & {
  files: ProjectFile[];
  binding?: DeploymentBinding;
  linkName?: string;
  metadata?: ReleaseMetadata;
};
export type ProjectPlan = ProjectSelection & Status & { uploaded?: number[] };

export const projectMethods = [
  "project.status",
  "project.begin",
  "project.chunk",
  "project.commit",
  "project.abort",
] as const;
export type ProjectMethod = (typeof projectMethods)[number];
type Progress = (event: ProjectProgress) => void;
/** These callbacks run under the deployment lock. Throwing aborts the draft before publication. */
export type ProjectCommitHooks = {
  /** Recheck the foreground-only setup policy while holding the deployment lock. */
  foregroundOnly?: true;
  onBegin(releaseId: string): Promise<void>;
  beforeCommit(): Promise<void>;
  /** A local check failed before dispatch. Never use a remote error to infer this. */
  notSubmitted?(): void;
};
export type ProjectOperation = {
  root: string;
  target: ProjectTarget;
  sources: ProjectSource[];
  signal: AbortSignal;
  onProgress?: Progress;
  approved?: ProjectPlan;
  hooks?: ProjectCommitHooks;
  binding?: DeploymentBinding;
  linkName?: string;
  metadata?: ReleaseMetadata;
  /** Compare without reserving the connection. Ignored for a deployment. */
  background?: boolean;
};
export type ProjectRequest = <T>(
  method: ProjectMethod,
  params: object,
  decode: (value: unknown) => T,
  signal?: AbortSignal,
) => Promise<T>;

// A preview belongs to one connection and one local selection. A copy from
// persisted UI state, a previous connection or another clone cannot authorize a write.
const previews = new WeakMap<
  ProjectPlan,
  {
    client: SSHConnection;
    root: string;
    sources: LocalSource<string>[];
    snapshot: ProjectPlan;
  }
>();

function parts(path: string) {
  if (
    typeof path !== "string" ||
    !path ||
    path.trim() !== path ||
    !path.isWellFormed() ||
    [...path].length > 1024 ||
    /[:\\\x00-\x1f\x7f]/.test(path)
  )
    throw new Error("Invalid project path.");
  const components = path.split("/");
  if (
    components.length > 64 ||
    components.some((p) => !p || p === ".." || p === "." || Buffer.byteLength(p) > 255)
  )
    throw new Error("Invalid project path components.");
  return components;
}

export function filePath(path: string) {
  if (parts(path).some((p) => [".git", ".ssh", ".jetanvil"].includes(p.toLowerCase())))
    throw new Error("Protected project path.");
  return path;
}

export const validProjectId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function projectIdentity({
  projectId,
  environment,
}: Pick<ProjectTarget, "projectId" | "environment">) {
  if (
    !validProjectId(projectId) ||
    typeof environment !== "string" ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(environment) ||
    ["constructor", "prototype"].includes(environment)
  )
    throw new Error("Invalid project identity or deployment directory.");
  return { projectId, environment };
}

export function destination(input: ProjectTarget): ProjectTarget {
  const { projectId, environment } = projectIdentity(input);
  const { directory } = input;
  if (typeof directory !== "string") throw new Error("Invalid project identity or deployment directory.");
  checkDeploymentDirectory(directory, { projectId, environment });
  return { projectId, environment, directory };
}

export function inspection(target: ProjectTarget, value: unknown): ProjectInspection {
  const invalid = () => new Error("Unexpected SSH Runner project inspection response.");
  if (
    !fields(value, [
      "projectId",
      "environment",
      "directory",
      "releaseId",
      "files",
      "bytes",
      "integrity",
      "busy",
      "nodes",
    ])
  )
    throw invalid();
  const { projectId, environment, directory, releaseId, files, bytes, integrity, busy } = value;
  if (
    projectId !== target.projectId ||
    environment !== target.environment ||
    directory !== target.directory ||
    typeof busy !== "boolean" ||
    typeof files !== "number" ||
    !Number.isSafeInteger(files) ||
    files < 0 ||
    files > maxProjectFiles ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    bytes > files * maxFile ||
    (releaseId !== null && !digest(releaseId)) ||
    (integrity !== "verified" && integrity !== "changed" && integrity !== "missing") ||
    (integrity === "missing" ? releaseId !== null || files !== 0 : releaseId === null || files === 0)
  )
    throw invalid();
  const nodes = releaseNodes(value, integrity === "verified" ? files : 0);
  return { ...target, releaseId, files, bytes, integrity, busy, ...(nodes && { nodes }) };
}

/** The device reads them from the verified files of the release, never from the project as it is now. */
export function releaseNodes(value: Record<string, unknown>, limit: number, known?: ReadonlySet<string>) {
  if (!("nodes" in value)) return;
  const { nodes } = value;
  if (
    !Array.isArray(nodes) ||
    nodes.length > limit ||
    new Set(nodes).size !== nodes.length ||
    nodes.some((path) => typeof path !== "string" || filePath(path) !== path || (known && !known.has(path)))
  )
    throw new Error("Unexpected SSH Runner list of ROS 2 nodes.");
  return [...nodes] as string[];
}

export function selectProjectSources(sources: ProjectSource[]): LocalSource<string>[] {
  if (!Array.isArray(sources) || !sources.length || sources.length > maxProjectFiles)
    throw new Error("Select between 1 and 2,000 project files.");
  // A locale-sensitive sort would assign different upload indices on different machines.
  const ordered = sources
    .map(({ source, path }) => ({ path: filePath(source), role: filePath(path) }))
    .sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0));
  checkFilePaths(ordered.map(({ role }) => role));
  return ordered;
}

/** Both uploaded and restored manifests use the same strict destination order. */
export function checkFilePaths(paths: string[]) {
  const seen = new Set<string>();
  let previous = "";
  for (const path of paths) {
    for (const index of path.matchAll(/\//g)) {
      if (seen.has(path.slice(0, index.index))) throw new Error("A project file would shadow a directory.");
    }
    if (seen.has(path)) throw new Error("Duplicate project destination.");
    if (path < previous) throw new Error("Unsorted project destinations.");
    seen.add(path);
    previous = path;
  }
}

function status(
  method: "project.status" | "project.begin" | "project.commit",
  selection: ProjectSelection,
  value: unknown,
): Status & { token?: string; releaseId?: string } {
  const invalid = () => new Error("Unexpected SSH Runner project manifest response.");
  if (
    !fields(value, [
      "directory",
      "current",
      "previous",
      "needed",
      "removed",
      "untracked",
      "linkPending",
      "token",
      "releaseId",
    ])
  )
    throw invalid();
  const { files, linkName } = selection;
  const { directory, current, previous, needed, removed, untracked, linkPending, token, releaseId } = value;
  const starts = method === "project.begin" && (!current || linkPending === true);
  if (
    directory !== selection.directory ||
    typeof current !== "boolean" ||
    (previous !== null && !digest(previous)) ||
    !Array.isArray(needed) ||
    needed.length > files.length ||
    !Array.isArray(removed) ||
    removed.length + files.length - needed.length > maxProjectFiles ||
    (current && (previous === null || needed.length || removed.length)) ||
    (previous === null && (needed.length !== files.length || removed.length)) ||
    ("untracked" in value && (untracked !== true || current || previous === null)) ||
    ("linkPending" in value && (linkPending !== true || !linkName || method === "project.commit")) ||
    (method === "project.commit" && !current) ||
    ("releaseId" in value &&
      (!starts || !digest(releaseId) || (current ? releaseId !== previous : releaseId === previous))) ||
    (starts ? !id(token) : "token" in value)
  )
    throw invalid();
  const paths = new Set(files.map((f) => f.path));
  if (
    needed.some(
      (n, i) => !Number.isSafeInteger(n) || n < 0 || n >= files.length || (i && n <= needed[i - 1]),
    ) ||
    removed.some(
      (path, i) => typeof path !== "string" || paths.has(filePath(path)) || (i && path <= removed[i - 1]),
    )
  )
    throw invalid();
  return {
    current,
    previous,
    needed,
    removed,
    ...(untracked === true ? { untracked } : {}),
    ...(linkPending === true ? { linkPending } : {}),
    ...(starts && id(token) ? { token } : {}),
    ...(digest(releaseId) ? { releaseId } : {}),
  };
}

/** Called with exclusive access to the SSH channel for the entire operation. */
export async function transferProject(
  client: SSHConnection,
  rpc: ProjectRequest,
  operation: ProjectOperation,
): Promise<ProjectPlan> {
  const { root, signal, onProgress, approved, binding, linkName, hooks } = operation;
  signal.throwIfAborted();
  verifyProjectRoot(root);
  const target = destination(operation.target);
  const metadata = operation.metadata === undefined ? undefined : validateReleaseMetadata(operation.metadata);
  if (
    linkName !== undefined &&
    (typeof linkName !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(linkName))
  )
    throw new Error("Invalid project link name. Choose a single directory name under ~/JetAnvil.");
  const sources = selectProjectSources(operation.sources);
  const saved = approved && previews.get(approved);
  if (approved) {
    if (
      !saved ||
      saved.root !== root ||
      saved.client !== client ||
      !isDeepStrictEqual(saved.snapshot, approved) ||
      !isDeepStrictEqual(saved.snapshot.binding, binding) ||
      !isDeepStrictEqual(saved.snapshot.metadata, metadata) ||
      saved.snapshot.linkName !== linkName ||
      !isDeepStrictEqual(saved.sources, sources) ||
      !isDeepStrictEqual(destination(saved.snapshot), target)
    )
      throw new Error("Preview this project and destination again before deploying.");
    previews.delete(approved);
  }

  const inputs: LocalInput<string>[] = [];
  const files: ProjectFile[] = [];
  const all = { sent: 0, total: 0 };
  const report: LocalProgress<string> = ({ role, phase, bytes, total }) =>
    onProgress?.({
      path: role,
      phase,
      bytes,
      total,
      ...(phase === "upload" && { all: { bytes: all.sent + bytes, total: all.total } }),
    });
  for (const source of sources) {
    const input = await stream(root, source, signal, report, undefined, true);
    inputs.push(input);
    const { role: path, size, sha256 } = input.file;
    files.push({ path, size, sha256, executable: !!(input.stat.mode & 0o111n) });
    if (!size) report({ role: path, phase: "hash", bytes: 0, total: 0 });
  }
  if (saved && !isDeepStrictEqual(files, saved.snapshot.files))
    throw new Error("Local project files changed. Preview again before deploying.");
  const request = {
    ...target,
    files,
    ...(binding && { binding }),
    ...(linkName && { linkName }),
    ...(metadata && { metadata }),
  };
  if (Buffer.byteLength(JSON.stringify(request)) > maxManifestBytes)
    throw new Error("Project manifest exceeds 480 KiB. Select fewer files.");
  const verify = (done: boolean) => {
    for (const { path, size } of files)
      onProgress?.({ phase: "verify", path, bytes: done ? size : 0, total: size });
  };
  verify(false);
  await checkInputs(root, inputs, signal);
  if (!saved) {
    const result = await rpc("project.status", request, (v) => status("project.status", request, v), signal);
    verify(true);
    await checkInputs(root, inputs, signal);
    signal.throwIfAborted();
    const plan = { ...request, ...result };
    previews.set(plan, { client, root, sources, snapshot: structuredClone(plan) });
    return plan;
  }

  const { token, releaseId, ...begin } = await rpc(
    "project.begin",
    hooks?.foregroundOnly ? { ...request, foregroundOnly: true } : request,
    (v) => status("project.begin", request, v),
    signal,
  );
  const uploaded: number[] = [];
  try {
    const { current, previous, needed, removed, untracked, linkPending } = saved.snapshot;
    if (
      !isDeepStrictEqual(begin, {
        current,
        previous,
        needed,
        removed,
        ...(untracked && { untracked }),
        ...(linkPending && { linkPending }),
      })
    )
      throw new Error("Remote project changed. Preview the deployment again.");
    if (!token) {
      verify(true);
      await checkInputs(root, inputs, signal);
      signal.throwIfAborted();
      return { ...request, ...begin, uploaded };
    }
    if (hooks) {
      // Older peers can deploy without hooks. Never persist a guess for recovery.
      if (!releaseId) throw new Error("SSH Runner did not identify the pending project release.");
      signal.throwIfAborted();
      await hooks.onBegin(releaseId);
      signal.throwIfAborted();
    }
    all.total = begin.needed.reduce((sum, index) => sum + files[index]!.size, 0);
    for (const index of begin.needed) {
      const expected = inputs[index]!;
      await stream(
        root,
        expected.source,
        signal,
        report,
        {
          expected,
          send: (offset, chunk) =>
            rpc(
              "project.chunk",
              { token, index, offset, data: chunk.toString("base64") },
              (v) => {
                if (
                  !fields(v, ["index", "offset"]) ||
                  v.index !== index ||
                  v.offset !== offset + chunk.length
                )
                  throw new Error("Unexpected SSH Runner project chunk acknowledgement.");
              },
              signal,
            ),
        },
        true,
      );
      if (!expected.file.size) report({ role: expected.file.role, phase: "upload", bytes: 0, total: 0 });
      all.sent += expected.file.size;
      uploaded.push(index);
    }
    verify(false);
    await checkInputs(root, inputs, signal);
    if (hooks) {
      signal.throwIfAborted();
      try {
        await hooks.beforeCommit();
        // Persisting the pending operation can take time. Cover edits during that write too.
        await checkInputs(root, inputs, signal);
        signal.throwIfAborted();
      } catch (error) {
        hooks.notSubmitted?.();
        throw error;
      }
    }
    const result = await rpc(
      "project.commit",
      { token },
      (v) => {
        const active = status("project.commit", request, v);
        // Link-only publication must not create a release or move the current pointer.
        if (current && active.previous !== previous)
          throw new Error("SSH Runner changed the project release during a link update.");
        if (!current && active.previous === previous)
          throw new Error("SSH Runner returned the old project release.");
        if (releaseId !== undefined && active.previous !== releaseId)
          throw new Error("SSH Runner committed a different project release. Verify the active release.");
        return active;
      },
      signal,
    );
    verify(true);
    return { ...request, ...result, uploaded };
  } catch (error) {
    // A canceled local read can still cancel its staging directory. If an RPC
    // is interrupted the connection closes and Runner EOF cleanup takes over.
    if (token && client.connected) {
      await rpc("project.abort", { token }, (v) => {
        if (!fields(v, ["aborted"]) || v.aborted !== true)
          throw new Error("SSH Runner did not confirm project cleanup.");
      }).catch(() => client.close());
    }
    throw error;
  }
}

export class ProjectTransport {
  readonly #client: SSHConnection;
  readonly #root: string;

  /** Inspect one pending upload without consuming its approval or accepting paths from the UI. */
  static async comparePreview(client: SSHConnection, plan: ProjectPlan, index: number, signal: AbortSignal) {
    const saved = previews.get(plan);
    if (!saved || saved.client !== client || !isDeepStrictEqual(saved.snapshot, plan))
      throw Error("Preview changes again on this connection.");
    const { snapshot, root, sources } = saved;
    const file = snapshot.files[index];
    const source = sources[index];
    if (!snapshot.previous || snapshot.current || !snapshot.needed.includes(index) || !file || !source)
      throw Error("Select a pending upload with a current release.");
    if (file.size > maxComparisonBytes) throw Error("Text comparison is limited to 256 KiB per file.");
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    const local = await stream(root, source, signal, undefined, undefined, true, async (part) => {
      // The source may have grown since preview. Never retain more than the approved length.
      if (offset + part.length > bytes.length) throw Error("Local file changed. Preview changes again.");
      offset += part.copy(bytes, offset);
    });
    if (
      local.file.sha256 !== file.sha256 ||
      local.file.size !== file.size ||
      !!(local.stat.mode & 0o111n) !== file.executable
    )
      throw Error("Local file changed. Preview changes again.");
    if (bytes.includes(0)) throw Error("Cannot compare binary files.");
    const after = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const before = await client.readCurrentText(
      {
        ...destination(snapshot),
        root: "current",
        releaseId: snapshot.previous,
        path: file.path,
      },
      signal,
    );
    await checkInputs(root, [local], signal);
    signal.throwIfAborted();
    if (previews.get(plan) !== saved || !isDeepStrictEqual(snapshot, plan))
      throw Error("The preview changed during comparison.");
    return { path: file.path, before, after };
  }

  constructor(client: SSHConnection, root: string) {
    verifyProjectRoot(root);
    this.#client = client;
    this.#root = root;
  }
  preview(
    target: ProjectTarget,
    sources: ProjectSource[],
    signal: AbortSignal,
    onProgress?: Progress,
    binding?: DeploymentBinding,
    linkName?: string,
    metadata?: ReleaseMetadata,
    background?: boolean,
  ) {
    return this.#client.transferProject({
      root: this.#root,
      target,
      sources,
      signal,
      onProgress,
      binding,
      linkName,
      metadata,
      background,
    });
  }
  sync(
    target: ProjectTarget,
    sources: ProjectSource[],
    plan: ProjectPlan,
    signal: AbortSignal,
    onProgress?: Progress,
    binding?: DeploymentBinding,
    linkName?: string,
    metadata?: ReleaseMetadata,
    hooks?: ProjectCommitHooks,
  ) {
    if (!plan) return Promise.reject(new Error("Preview this project before deploying."));
    return this.#client.transferProject({
      root: this.#root,
      target,
      sources,
      approved: plan,
      hooks,
      signal,
      onProgress,
      binding,
      linkName,
      metadata,
    });
  }
}
