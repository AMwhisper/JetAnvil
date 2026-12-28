import { changed, checkInputs, stream, verifyProjectRoot, type LocalInput } from "./local-input.ts";
import {
  artifactResult,
  ArtifactRejected,
  checkRoles,
  manifest,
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
type Input = LocalInput<ArtifactRole>;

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

function verifying(files: Artifact[], complete: boolean, progress?: Progress) {
  for (const { role, size } of files)
    progress?.({ phase: "verify", role, bytes: complete ? size : 0, total: size });
}

/** Explicit two-file selection. No recursive copy or inferred project uploads. */
export class FileTransport {
  readonly #client: SSHConnection;
  readonly #root: string;

  constructor(client: SSHConnection, root: string) {
    verifyProjectRoot(root);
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
