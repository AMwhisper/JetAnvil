import { spawn, type ChildProcessByStdio } from "node:child_process";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";

export interface Command {
  executable: string;
  args: readonly string[];
  cwd: string;
  /** Complete environment of the process. Defaults to empty. */
  env?: Readonly<Record<string, string>>;
  timeoutMs?: number;
}

export type Stream = "stdout" | "stderr";
export interface CommandResult {
  status: "succeeded" | "failed" | "canceled" | "timed-out";
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
}

type LogHandler = (stream: Stream, text: string) => void;

export interface Executor {
  run(command: Command, onLine: LogHandler, signal?: AbortSignal): Promise<CommandResult>;
}

const maxLineLength = 16_384;
const terminateGraceMs = 400;

// Readable's UTF-8 decoder retains incomplete multi-byte sequences across chunks.
// Handle both CR progress updates and CRLF split across two writes.
function lines(input: Readable, emit: (line: string) => void) {
  let pending = "";
  let endedWithCR = false;
  input.setEncoding("utf8");
  input.on("data", (chunk: string) => {
    const text = endedWithCR && chunk.startsWith("\n") ? chunk.slice(1) : chunk;
    endedWithCR = chunk.endsWith("\r");
    const parts = text.split(/\r\n|\r|\n/);
    for (let i = 0; i < parts.length; i++) {
      pending += parts[i]!;
      while (pending.length > maxLineLength) {
        const cut = /[\uD800-\uDBFF]/.test(pending[maxLineLength - 1]!) ? maxLineLength - 1 : maxLineLength;
        emit(pending.slice(0, cut));
        pending = pending.slice(cut);
      }
      if (i < parts.length - 1) {
        emit(pending);
        pending = "";
      }
    }
  });
  input.once("end", () => {
    if (pending) emit(pending);
  });
}

const failed = (error: string): CommandResult => ({ status: "failed", exitCode: null, signal: null, error });
const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Run a single foreground command on the host, with a private process group on POSIX. */
export class LocalExecutor implements Executor {
  async run(command: Command, onLine: LogHandler, signal?: AbortSignal): Promise<CommandResult> {
    if (signal?.aborted) return { status: "canceled", exitCode: null, signal: null };
    const { executable, args, cwd, env = {}, timeoutMs } = command;
    if (
      typeof executable !== "string" ||
      !isAbsolute(executable) ||
      typeof cwd !== "string" ||
      !isAbsolute(cwd)
    )
      return failed("Expected an absolute executable and working directory");
    if (
      timeoutMs !== undefined &&
      (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    )
      return failed("Invalid command timeout");
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string"))
      return failed("Expected a string argument vector");
    if (
      !env ||
      typeof env !== "object" ||
      Array.isArray(env) ||
      Object.entries(env).some(([key, value]) => !key || key.includes("=") || typeof value !== "string")
    )
      return failed("Invalid command environment");

    const grouped = process.platform !== "win32";
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(executable, args, {
        cwd,
        env: { ...env },
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        detached: grouped,
      });
    } catch (error) {
      return failed(describe(error));
    }
    return new Promise((resolve) => {
      let timeout: NodeJS.Timeout | undefined;
      let escalation: NodeJS.Timeout | undefined;
      let stopped: Pick<CommandResult, "status" | "error"> | undefined;

      function send(kind: NodeJS.Signals) {
        if (!child.pid) return;
        try {
          if (grouped) process.kill(-child.pid, kind);
          else child.kill(kind);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH")
            stopped ??= { status: "failed", error: describe(error) };
        }
      }

      function shutdown() {
        if (escalation || !child.pid) return;
        send("SIGTERM");
        escalation = setTimeout(() => {
          send("SIGKILL");
          // A descendant may still hold the output pipes after the leader exits.
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, terminateGraceMs);
      }
      function stop(status: "failed" | "canceled" | "timed-out", error?: string) {
        if (stopped) return;
        stopped = error === undefined ? { status } : { status, error };
        shutdown();
      }
      const abort = () => stop("canceled");
      const failure = (error: unknown) => stop("failed", describe(error));
      child.on("error", failure);
      for (const stream of ["stdout", "stderr"] as const) {
        // Node may fail to allocate a pipe when the host is out of descriptors.
        if (!child[stream]) continue;
        child[stream].on("error", failure);
        lines(child[stream], (text) => {
          if (stopped) return;
          try {
            onLine(stream, text);
          } catch (error) {
            failure(error);
          }
        });
      }
      // Ordinary grandchildren must not outlive the foreground task. Wait for
      // close to collect both streams, even when the leader has already exited.
      if (grouped) child.once("exit", shutdown);
      child.once("close", (code, exitSignal) => {
        signal?.removeEventListener("abort", abort);
        clearTimeout(timeout);
        clearTimeout(escalation);
        if (grouped && escalation) send("SIGKILL");
        resolve({
          ...(stopped ?? { status: code === 0 ? "succeeded" : "failed" }),
          exitCode: code !== null && code >= 0 ? code : null,
          signal: exitSignal,
        });
      });
      if (timeoutMs !== undefined)
        timeout = setTimeout(() => stop("timed-out", "Command timed out"), timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}
