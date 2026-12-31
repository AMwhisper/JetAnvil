import type { DebugpyStatus, RemoteProcessRequest, SSHConnection } from "@jetanvil/controller";
import type { DebugpyView } from "./protocol.ts";

type Connection = Pick<SSHConnection, "inspectDebugpy" | "installDebugpy">;
type Source = "wheelhouse" | "pypi";

export const debugpySources = [
  {
    label: "Install debugpy from PyPI",
    description: "Download on the SSH host",
    detail: "Verify the official 1.8.20 wheel and store it under ~/.jetanvil/tools for this SSH user.",
    source: "pypi",
  },
  {
    label: "Install debugpy offline",
    description: "Use the SSH host's wheelhouse",
    detail:
      "Verify ~/.jetanvil/wheels/debugpy-1.8.20-py2.py3-none-any.whl and store it under ~/.jetanvil/tools.",
    source: "wheelhouse",
  },
] as const;

/** Background checks must not supersede another release or block normal starts. */
export class DebugpySetup {
  private pending?: AbortController;
  private observation?: { client: Connection; request: string; view: DebugpyView };
  private work: Promise<void> = Promise.resolve();

  /** Settles when no check holds the project's lock on the device, a canceled one included. */
  get idle() {
    return this.work;
  }

  clear() {
    this.pending?.abort();
    this.pending = undefined;
    this.observation = undefined;
  }

  view(client: Connection, request: RemoteProcessRequest) {
    const observation = this.observation;
    return observation?.client === client && observation.request === JSON.stringify(request)
      ? observation.view
      : undefined;
  }

  async update(
    client: Connection,
    request: RemoteProcessRequest,
    notify: () => void,
    operation?: { source?: Source; signal: AbortSignal },
  ): Promise<DebugpyStatus | undefined> {
    this.clear();
    if (request.runtime?.type !== "python" || request.mode !== "run") return;
    const pending = (this.pending = new AbortController());
    const source = operation?.source;
    const signal = operation ? AbortSignal.any([pending.signal, operation.signal]) : pending.signal;
    const observation: NonNullable<typeof this.observation> = {
      client,
      request: JSON.stringify(request),
      view: { status: source ? "installing" : "checking" },
    };
    this.observation = observation;
    notify();
    try {
      signal.throwIfAborted();
      const work = source
        ? client.installDebugpy(request, source, signal)
        : client.inspectDebugpy(request, signal);
      this.work = Promise.allSettled([this.work, work]).then(() => {});
      const result = await work;
      if (this.pending !== pending || signal.aborted) return;
      observation.view = result;
      return result;
    } catch (error) {
      if (this.pending === pending)
        observation.view = {
          status: "error",
          error: error instanceof Error ? error.message : String(error),
          retryInstall: !!source,
        };
    } finally {
      if (this.pending === pending) {
        this.pending = undefined;
        if (signal.aborted)
          observation.view = {
            status: "error",
            error: "Check debugpy again to verify its status.",
            retryInstall: false,
          };
        notify();
      }
    }
  }
}
