import * as vscode from "vscode";
import type {
  RemoteProcess,
  RemoteProcessExit,
  RemoteProcessRequest,
  SSHConnection,
} from "@jetanvil/controller";
import type { ProcessView, FoundationView } from "./protocol.ts";
import type { ProjectDelivery } from "./project-delivery.ts";
import { processControls } from "./process-request.ts";
import { SessionLogs } from "./session-logs.ts";

import { NativeDebugger, NativeSession } from "./native-debug.ts";
import type { DebugSources } from "./debug-protocol.ts";

type Lane = "app" | "shell";
const keyFor = (identity: string, lane: Lane) => identity + "/" + lane;
const active = (view: ProcessView) => ["starting", "running", "stopping"].includes(view.status);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Keep terminal input, shell traffic and debugger traffic private to the native PTY. */
class ProjectTerminal implements vscode.Pseudoterminal {
  private readonly output = new vscode.EventEmitter<string>();
  readonly onDidWrite = this.output.event;
  private opened = false;
  private closed = false;
  private early = "";
  private dimensions?: vscode.TerminalDimensions;
  private terminal?: vscode.Terminal;
  private remote?: RemoteProcess;
  private readonly abort = new AbortController();
  private readonly finished = Promise.withResolvers<void>();
  readonly view: ProcessView;

  constructor(
    readonly label: string,
    request: RemoteProcessRequest,
    private readonly notify: () => void,
    private readonly logs: SessionLogs,
  ) {
    this.view = { mode: request.mode, status: "starting", releaseId: request.releaseId };
  }

  open(initial?: vscode.TerminalDimensions) {
    if (this.closed) return;
    this.opened = true;
    if (this.early) this.output.fire(this.early);
    this.early = "";
    if (initial) this.setDimensions(initial);
  }
  setDimensions(size: vscode.TerminalDimensions) {
    if (this.closed || !Number.isInteger(size.columns) || !Number.isInteger(size.rows)) return;
    this.dimensions = size;
    this.remote?.resize(Math.max(2, Math.min(1000, size.columns)), Math.max(1, Math.min(500, size.rows)));
  }
  handleInput(text: string) {
    if (this.closed) return;
    if (!active(this.view)) {
      if (/[\r\n]/.test(text)) this.dispose();
      return;
    }
    if (this.view.status !== "running") return;
    try {
      this.remote?.write(text);
    } catch (error) {
      this.write("\r\n[JetAnvil] " + message(error) + "\r\n");
    }
  }
  private write(text: string) {
    if (this.closed) return;
    if (this.opened) this.output.fire(text);
    else this.early = (this.early + text).slice(-65536);
  }
  focus() {
    this.terminal?.show();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.output.dispose();
    void this.stop();
  }
  dispose() {
    this.close();
    this.terminal?.dispose();
    this.terminal = undefined;
  }

  async start(client: SSHConnection, request: RemoteProcessRequest, signal: AbortSignal) {
    const startup = AbortSignal.any([signal, this.abort.signal]);
    try {
      startup.throwIfAborted();
      this.terminal = vscode.window.createTerminal({
        name: this.label,
        pty: this,
        isTransient: true,
        location: vscode.TerminalLocation.Panel,
      });
      // Applications can stream output while the user edits. Shells and pdb need input.
      this.terminal.show(request.mode === "run");
      const handle = await client.startProcess(
        request,
        (text) => {
          this.write(text);
          if (this.view.mode === "run" && !this.closed) this.logs.append(this.view, text);
        },
        startup,
      );
      this.remote = handle;
      this.view.sessionId = handle.sessionId;
      this.view.pid = handle.pid;
      void handle.done.then(
        (exit) => this.complete(exit),
        (e) => this.failed(e),
      );
      if (startup.aborted || this.closed || this.view.status === "stopping") {
        await handle.stop();
        return;
      }
      this.view.status = "running";
      if (this.dimensions) this.setDimensions(this.dimensions);
      this.notify();
    } catch (error) {
      if (startup.aborted) this.complete({ status: "stopped" });
      else this.failed(error);
    }
  }
  private failed(error: unknown) {
    this.complete({ status: "lost", error: message(error) });
  }
  private complete(exit: RemoteProcessExit) {
    if (!active(this.view)) return;
    this.remote = undefined;
    Object.assign(this.view, exit);
    const reason =
      exit.error ??
      (exit.status === "exited"
        ? "Exited with code " + exit.exitCode
        : exit.status === "stopped"
          ? "Stopped"
          : "Session lost");
    this.write("\r\n[JetAnvil] " + reason + ". Press Enter to close.\r\n");
    this.finished.resolve();
    this.notify();
  }
  async stop() {
    if (!active(this.view)) return;
    if (this.view.status !== "stopping") {
      this.view.status = "stopping";
      this.notify();
      if (this.remote) {
        try {
          this.complete(await this.remote.stop());
        } catch (error) {
          this.failed(error);
        }
      } else this.abort.abort();
    }
    await this.finished.promise;
  }
}

/** The lifetime of this table is one authenticated host connection. Names and aliases are display-only. */
export class ProjectSessions {
  readonly debugger = new NativeDebugger();
  private readonly sessions = new Map<string, ProjectTerminal | NativeSession>();
  readonly logs: SessionLogs;
  constructor(
    private readonly update: () => void,
    private readonly unconfirmed?: (label: string) => void,
    logsChanged?: () => void,
  ) {
    this.logs = new SessionLogs(logsChanged);
  }

  keys(): string[] {
    return [...new Set([...this.sessions.keys()].map((id) => id.slice(0, id.lastIndexOf("/"))))];
  }

  get(key: string, lane: Lane) {
    return this.sessions.get(keyFor(key, lane));
  }

  follow(key: string, sessionId: string): boolean {
    const app = this.get(key, "app");
    return !!app && this.logs.follow(key, app.view, sessionId);
  }

  decorate(view: FoundationView, delivery: ProjectDelivery, reason?: string) {
    const { key } = delivery;
    const app = this.get(key, "app")?.view;
    const shell = this.get(key, "shell")?.view;
    const process = {
      ...processControls(delivery, reason),
      error: delivery.processError,
      app: app && { ...app },
      shell: shell && { ...shell },
    };
    const members = view.members.map((m) => {
      const id = m.projectId + "/" + m.environment;
      const states: string[] = [];
      const task = this.get(id, "app")?.view;
      const sh = this.get(id, "shell")?.view;
      if (task && active(task))
        states.push(
          task.status === "running"
            ? task.mode === "debug"
              ? task.paused
                ? "Paused"
                : "Debugging"
              : "Running"
            : task.status === "starting"
              ? "Starting"
              : "Stopping",
        );
      if (sh && active(sh)) states.push("Shell");
      return { ...m, status: states.join(" · ") || undefined };
    });
    return { ...view, members, process };
  }

  async launch(
    client: SSHConnection,
    key: string,
    label: string,
    request: RemoteProcessRequest,
    signal: AbortSignal,
    pythonLock?: string,
    native?: DebugSources,
  ) {
    if (key !== request.projectId + "/" + request.environment) throw Error("Project identity changed.");
    const id = keyFor(key, request.mode === "shell" ? "shell" : "app");
    const previous = this.sessions.get(id);
    if (previous && active(previous.view)) throw Error("A session is already active.");
    previous?.dispose();
    const notify = () => {
      // Shutdown clears the table before awaiting SSH cleanup. A lost stop acknowledgement
      // still needs to reach the user after the originating terminal has been closed.
      if (session.view.status === "lost" && session.view.pid) this.unconfirmed?.(label);
      if (this.sessions.get(id) === session) {
        this.logs.lifecycle(key, session.view);
        this.update();
      }
    };
    const session = native
      ? new NativeSession(label, request, notify, this.debugger, native)
      : new ProjectTerminal(label, request, notify, this.logs);
    if (pythonLock) session.view.pythonLock = pythonLock;
    this.sessions.set(id, session);
    this.logs.lifecycle(key, session.view);
    this.update();
    await session.start(client, request, signal);
    return { ...session.view };
  }

  async manage() {
    const sessions = [...this.sessions.values()].filter((t) => active(t.view));
    if (!sessions.length) {
      void vscode.window.showInformationMessage("JetAnvil · No active remote sessions.");
      return;
    }
    const selected = await vscode.window.showQuickPick(
      sessions.map((session) => ({
        label: session.label,
        description:
          (session.view.paused ? "paused" : session.view.status) +
          " · " +
          (session.view.pid ? (session.view.native ? "Adapter PID " : "PID ") + session.view.pid : "pending"),
        detail: "Release " + session.view.releaseId,
        session,
      })),
      { title: "JetAnvil · Manage Remote Sessions" },
    );
    if (!selected) return;
    const show = selected.session.view.native ? "Show Run and Debug" : "Show Terminal";
    const action = await vscode.window.showQuickPick([show, "Stop Session"], {
      title: selected.label,
    });
    if (action === show) selected.session.focus();
    if (action === "Stop Session") await selected.session.stop();
  }

  async close() {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    this.logs.clear();
    await Promise.allSettled(all.map((session) => session.stop()));
    for (const session of all) session.dispose();
  }
}
