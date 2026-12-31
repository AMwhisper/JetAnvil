import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type {
  RemoteProcess,
  RemoteProcessExit,
  RemoteProcessRequest,
  SSHConnection,
} from "@jetanvil/controller";
import { displayArguments, type LaunchArguments } from "./arguments.ts";
import type { ProcessView, FoundationView } from "./protocol.ts";
import type { ProjectDelivery } from "./project-delivery.ts";
import { processControls } from "./process-request.ts";
import { SessionLogs } from "./session-logs.ts";

import { NativeDebugger, NativeSession } from "./native-debug.ts";
import type { DebugSources } from "./debug-protocol.ts";

type Lane = "app" | "shell";
export type SessionRef = {
  readonly key: string;
  readonly lane: Lane;
  readonly token: string;
};
export type SessionSnapshot = SessionRef & {
  readonly label: string;
  readonly view: Readonly<ProcessView>;
  readonly launch?: LaunchArguments;
};
/** How a program ended by itself. The last line can be private, so only the extension host sees it. */
export type Ending = { key: string; seconds: number; output: string };
/** A program that fails within this many seconds never really ran. */
export const settled = 5;

const keyFor = (identity: string, lane: Lane) => identity + "/" + lane;
const active = (view: ProcessView) => ["starting", "running", "stopping"].includes(view.status);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const plain = (text: string) =>
  text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])/g, "");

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
  private startedAt = 0;
  private interrupted = false;
  private tail = "";
  readonly view: ProcessView;
  launch?: LaunchArguments;
  /** This start added its arguments to the ones used before. */
  remembered?: boolean;

  constructor(
    readonly label: string,
    request: RemoteProcessRequest,
    private readonly notify: () => void,
    private readonly logs: SessionLogs,
    private readonly ended?: (ending: Omit<Ending, "key">) => void,
  ) {
    this.view = { mode: request.mode, status: "starting", releaseId: request.releaseId };
  }

  get dashboard() {
    if (!this.closed && this.view.mode === "run" && this.view.status === "running")
      return this.remote?.dashboard;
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
    // Ctrl+C is the user's decision, whatever the exit code says afterwards.
    if (text.includes("\x03")) this.interrupted = true;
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
      const used = this.launch && displayArguments(this.launch.args);
      if (used) this.write("[JetAnvil] " + request.runtime?.entry + " " + used + "\r\n");
      const handle = await client.startProcess(
        request,
        (text) => {
          this.write(text);
          this.tail = (this.tail + text).slice(-8192);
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
      this.startedAt = Date.now();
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
    // A program can end before the start is acknowledged. That counts as no time at all.
    const seconds = this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0;
    if (exit.status === "exited" && exit.exitCode && this.ended && !this.interrupted && seconds < settled)
      this.view.failed = { seconds };
    this.notify();
    if (exit.status !== "lost") this.ended?.({ seconds, output: plain(this.tail) });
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
  private readonly sessions = new Map<
    string,
    { ref: SessionRef; session: ProjectTerminal | NativeSession }
  >();
  readonly logs: SessionLogs;
  constructor(
    private readonly update: () => void,
    private readonly unconfirmed?: (label: string) => void,
    logsChanged?: () => void,
    private readonly ended?: (ending: Ending) => void,
  ) {
    this.logs = new SessionLogs(logsChanged);
  }

  keys(): string[] {
    return [...new Set([...this.sessions.values()].map(({ ref }) => ref.key))];
  }

  get(key: string, lane: Lane) {
    return this.sessions.get(keyFor(key, lane))?.session;
  }

  dashboard(key: string, sessionId: string, pid: number) {
    const app = this.get(key, "app");
    if (app instanceof ProjectTerminal && app.view.sessionId === sessionId && app.view.pid === pid)
      return app.dashboard;
  }

  // A lost stop acknowledgement is still useful to display. It must never make
  // a retired process actionable, even when a later launch reuses its PID.
  list(): SessionSnapshot[] {
    const result: SessionSnapshot[] = [];
    for (const { ref, session } of this.sessions.values()) {
      const { label, view, launch } = session;
      if (active(view) || (view.status === "lost" && view.pid))
        result.push({ ...ref, label, view: { ...view }, ...(launch && { launch }) });
    }
    return result;
  }

  private resolve(ref: SessionRef) {
    const entry = this.sessions.get(keyFor(ref.key, ref.lane));
    if (
      entry &&
      entry.ref.key === ref.key &&
      entry.ref.lane === ref.lane &&
      entry.ref.token === ref.token &&
      active(entry.session.view)
    )
      return entry.session;
  }

  revalidate(ref: SessionRef): boolean {
    return !!this.resolve(ref);
  }

  show(ref: SessionRef): boolean {
    const session = this.resolve(ref);
    if (!session) return false;
    session.focus();
    return true;
  }

  async stop(ref: SessionRef): Promise<ProcessView | undefined> {
    const session = this.resolve(ref);
    if (!session || session.view.status === "stopping") return;
    await session.stop();
    return { ...session.view };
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
    launch?: LaunchArguments,
  ) {
    if (key !== request.projectId + "/" + request.environment) throw Error("Project identity changed.");
    const lane = request.mode === "shell" ? "shell" : "app";
    const id = keyFor(key, lane);
    const previous = this.get(key, lane);
    if (previous && active(previous.view)) throw Error("A session is already active.");
    previous?.dispose();
    const notify = () => {
      // Shutdown clears the table before awaiting SSH cleanup. A lost stop acknowledgement
      // still needs to reach the user after the originating terminal has been closed.
      if (session.view.status === "lost" && session.view.pid) this.unconfirmed?.(label);
      if (this.sessions.get(id)?.session === session) {
        this.logs.lifecycle(key, session.view);
        this.update();
      }
    };
    const session = native
      ? new NativeSession(label, request, notify, this.debugger, native)
      : new ProjectTerminal(
          label,
          request,
          notify,
          this.logs,
          // A shell or a terminal debugger ends when its user is done. That says nothing about the program.
          request.mode === "run"
            ? (ending) => {
                if (this.sessions.get(id)?.session === session) this.ended?.({ key, ...ending });
              }
            : undefined,
        );
    if (pythonLock) session.view.pythonLock = pythonLock;
    if (launch) this.describe(session, launch);
    this.sessions.set(id, { ref: { key, lane, token: randomUUID() }, session });
    this.logs.lifecycle(key, session.view);
    this.update();
    await session.start(client, request, signal);
    return { ...session.view };
  }

  /** Name the arguments of a program. Their values never leave the extension host. */
  describe(session: ProjectTerminal | NativeSession, launch: LaunchArguments) {
    const { source, preset } = launch;
    session.launch = launch;
    session.view.launch = { source, ...(preset && { preset }) };
  }

  async pick(lane?: Lane, host?: string): Promise<SessionSnapshot | undefined> {
    const sessions = this.list().filter(
      (row) => (!lane || row.lane === lane) && ["running", "starting"].includes(row.view.status),
    );
    if (!sessions.length) {
      const kind = lane === "shell" ? "project shells" : lane === "app" ? "applications" : "remote sessions";
      void vscode.window.showInformationMessage("JetAnvil · No active " + kind + ".");
      return;
    }
    const title =
      lane === "shell" ? "Select Shell" : lane === "app" ? "Select Application" : "Manage Remote Sessions";
    const selected = await vscode.window.showQuickPick(
      sessions.map((session) => {
        const { label, key, view } = session;
        const kind = view.native
          ? "Debug"
          : view.mode === "debug"
            ? "pdb"
            : view.mode === "run"
              ? "App"
              : "Shell";
        return {
          label,
          description: [
            kind,
            view.paused ? "paused" : view.status,
            view.pid ? (view.native ? "Adapter PID " : "PID ") + view.pid : "pending",
          ].join(" · "),
          detail: key + " · Release " + view.releaseId,
          session,
        };
      }),
      {
        title: ["JetAnvil", host, title].filter(Boolean).join(" · "),
        matchOnDetail: true,
      },
    );
    if (selected && this.revalidate(selected.session)) return selected.session;
  }

  async manage(host?: string) {
    const session = await this.pick(undefined, host);
    if (!session) return;
    const show = session.view.native ? "Show Run and Debug" : "Show Terminal";
    const stop = session.lane === "shell" ? "Close Shell" : "Stop Application";
    const action = await vscode.window.showQuickPick([show, stop], { title: session.label });
    if (action === show) this.show(session);
    if (action === stop) await this.stop(session);
  }

  async close() {
    const all = [...this.sessions.values()].map(({ session }) => session);
    this.sessions.clear();
    this.logs.clear();
    await Promise.allSettled(all.map((session) => session.stop()));
    for (const session of all) session.dispose();
  }
}
