import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InputBoxOptions } from "vscode";
import { validateReleaseMetadata, type ReleaseMetadata } from "@jetanvil/controller";

const run = promisify(execFile);

// Observe staged and untracked changes under the project without refreshing the index.
export async function gitProvenance(root: string, signal: AbortSignal): Promise<ReleaseMetadata> {
  signal.throwIfAborted();
  try {
    const { stdout } = await run(
      "/usr/bin/git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.untrackedCache=false",
        "status",
        "--porcelain=v2",
        "--branch",
        "--no-ahead-behind",
        "--no-renames",
        "-z",
        "--untracked-files=normal",
        "--",
        ".",
      ],
      {
        cwd: root,
        env: {
          PATH: "/usr/bin:/bin",
          LC_ALL: "C",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
        },
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        signal,
      },
    );
    signal.throwIfAborted();
    const records = stdout.split("\0");
    if (records[0] === "# branch.oid (initial)") return { git: "no-commits" };
    const commit = records[0]?.match(/^# branch\.oid ([a-f0-9]{40}|[a-f0-9]{64})$/)?.[1];
    if (commit) return { commit, dirty: records.some((record) => record && !record.startsWith("# ")) };
  } catch (error) {
    // Keep permissions, missing Git and timeouts distinct from a successful no-repository check.
    signal.throwIfAborted();
    const { code, stderr } = error as { code?: number; stderr?: string };
    if (code === 128 && stderr?.startsWith("fatal: not a git repository (or any "))
      return { git: "not-tracked" };
  }
  return { git: "unavailable" };
}

type Draft = Pick<ReleaseMetadata, "name" | "notes">;
export async function promptReleaseDetails(
  title: string,
  previous: Draft,
  prompt: (options: InputBoxOptions) => Thenable<string | undefined>,
  stillActive: () => boolean,
): Promise<Draft | undefined> {
  const draft: Draft = {};
  for (const field of ["name", "notes"] as const) {
    const name = field === "name";
    const limit = name ? 80 : 500;
    const validateInput = (value: string) => {
      if (!value.trim()) return;
      try {
        validateReleaseMetadata({ [field]: value.trim() });
      } catch {
        return "Use a single line of up to " + limit + " characters without control characters.";
      }
    };
    const value = await prompt({
      title: "JetAnvil · " + title + (name ? " · Release name (1/2)" : " · Deployment notes (2/2)"),
      prompt:
        "Optional · Up to " +
        limit +
        " characters. Stored on the device with the next new release. Do not include secrets.",
      placeHolder: name ? "e.g. Camera-free replay" : "e.g. Verified both nodes with the same video",
      value: previous[field] ?? "",
      validateInput,
    });
    if (value === undefined || !stillActive() || validateInput(value)) return;
    if (value.trim()) draft[field] = value.trim();
  }
  return draft;
}

// VS Code interprets $(...) in Quick Pick labels and descriptions as icons.
export const plainLabel = (value: string) => value.replaceAll("$(", "\\$(");
