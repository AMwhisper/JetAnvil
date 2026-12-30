import type { LaunchArguments } from "./arguments.ts";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type {
  RemoteDebug,
  RemoteProcessExit,
  RemoteProcessRequest,
  SSHConnection,
} from "@jetanvil/controller";
import { DebugProtocol, type DebugSources } from "./debug-protocol.ts";
import type { ProcessView } from "./protocol.ts";

const type = "jetanvil";
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Only a confirmed launch gets an adapter. No SSH details or argv in debug configurations. */
export class NativeDebugger implements vscode.DebugAdapterDescriptorFactory {
  private readonly pending = new Map<string, NativeSession>();
  register() {
    return vscode.Disposable.from(
      vscode.debug.registerDebugAdapterDescriptorFactory(type, this),
      vscode.debug.registerDebugConfigurationProvider(type, {
        resolveDebugConfiguration: (_, config) => {
          if (vscode.workspace.isTrusted && config.request === "launch" && this.pending.has(config.ticket))
            return config;
          void vscode.window.showWarningMessage("Start a verified JetAnvil release with Debug in VS Code.");
          return null;
        },
      }),
    );
  }
  createDebugAdapterDescriptor(session: vscode.DebugSession) {
    const { ticket } = session.configuration;
    const adapter = this.pending.get(ticket);
    if (!vscode.workspace.isTrusted || !adapter || adapter.view.status !== "starting")
      throw Error("JetAnvil debug launch expired. Start again from Compare Projects.");
    this.pending.delete(ticket);
    return new vscode.DebugAdapterInlineImplementation(adapter);
  }
  async launch(adapter: NativeSession, root: string) {
    const ticket = randomUUID();
    this.pending.set(ticket, adapter);
    try {
      const started = await vscode.debug.startDebugging(
        vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root)),
        { type, request: "launch", name: adapter.label, ticket },
      );
      if (!started || this.pending.has(ticket)) throw Error("VS Code could not start the remote debugger.");
    } finally {
      this.pending.delete(ticket);
    }
  }
}

/** One inline adapter owns one SSH Runner. VS Code disposal, Stop, disconnect
 * and EOF converge on the same cleanup, including during the initial handshake. */
export class NativeSession implements vscode.DebugAdapter {
  private readonly output = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
  readonly onDidSendMessage = this.output.event;
  private readonly abort = new AbortController();
  private readonly finished = Promise.withResolvers<void>();
  private remote?: RemoteDebug;
  private protocol?: DebugProtocol;
  private terminated = false;
  private exited?: number;
  readonly view: ProcessView;
  launch?: LaunchArguments;
  /** This start added its arguments to the ones used before. */
  remembered?: boolean;
  constructor(
    readonly label: string,
    request: RemoteProcessRequest,
    private readonly notify: () => void,
    private readonly factory: NativeDebugger,
    private readonly sources: DebugSources,
  ) {
    this.view = {
      mode: "debug",
      native: request.runtime?.type === "python" ? "python" : "cpp",
      status: "starting",
      releaseId: request.releaseId,
    };
  }
  async start(client: SSHConnection, request: RemoteProcessRequest, signal: AbortSignal) {
    const startup = AbortSignal.any([signal, this.abort.signal]);
    try {
      startup.throwIfAborted();
      const remote = await client.startDebug(request, (message) => this.protocol?.receive(message), startup);
      this.remote = remote;
      this.view.sessionId = remote.sessionId;
      this.view.pid = remote.pid;
      void remote.done.then(
        (exit) => this.complete(exit),
        (error) => this.complete({ status: "lost", error: errorText(error) }),
      );
      if (startup.aborted || this.view.status !== "starting") {
        await remote.stop();
        return;
      }
      this.protocol = new DebugProtocol(remote, request.runtime!, this.sources, remote.send, (message) =>
        this.emit(message),
      );
      await this.factory.launch(this, this.sources.root);
      if (this.view.status === "starting") {
        this.view.status = "running";
        this.notify();
      }
    } catch (error) {
      if (!startup.aborted) this.view.error ??= errorText(error);
      if (this.remote) await this.stop();
      else this.complete({ status: "stopped" });
    }
  }
  private emit(message: Record<string, unknown>) {
    const { event, command, body } = message;
    if (event === "terminated") this.terminated = true;
    if (event === "exited") {
      const code = (body as { exitCode?: number })?.exitCode;
      if (Number.isInteger(code)) this.exited = code;
    }
    if (message.type === "response" && command === "launch" && !message.success)
      this.view.error = "Remote launch failed. See the VS Code debugger for details.";
    if (
      event === "stopped" ||
      event === "continued" ||
      (message.type === "response" &&
        message.success &&
        ["continue", "next", "stepIn", "stepOut"].includes(String(command)))
    ) {
      const paused = event === "stopped";
      if (this.view.paused !== paused) {
        this.view.paused = paused;
        if (this.view.status === "running") this.notify();
      }
    }
    this.output.fire(message);
  }
  handleMessage(message: Record<string, unknown>) {
    if (message.type === "request" && ["disconnect", "terminate"].includes(String(message.command))) {
      this.output.fire({
        seq: 0,
        type: "response",
        command: message.command,
        request_seq: message.seq,
        success: true,
      });
      void this.stop();
      return;
    }
    try {
      this.protocol?.request(message);
    } catch (error) {
      this.view.error = errorText(error);
      void this.stop();
    }
  }
  focus() {
    void vscode.commands.executeCommand("workbench.view.debug");
  }
  private complete(exit: RemoteProcessExit) {
    if (!["starting", "stopping", "running"].includes(this.view.status)) return;
    const status = exit.status !== "lost" && this.exited !== undefined ? "exited" : exit.status;
    Object.assign(this.view, { ...exit, status, paused: false, exitCode: this.exited });
    this.remote = undefined;
    this.protocol = undefined;
    this.finished.resolve();
    if (!this.terminated) {
      this.terminated = true;
      this.output.fire({ seq: 0, type: "event", event: "terminated" });
    }
    this.notify();
  }
  async stop() {
    if (this.view.status === "starting" || this.view.status === "running") {
      this.view.status = "stopping";
      this.view.paused = false;
      this.notify();
      if (!this.remote) this.abort.abort();
      else {
        try {
          this.complete(await this.remote.stop());
        } catch (error) {
          this.complete({ status: "lost", error: errorText(error) });
        }
      }
    }
    await this.finished.promise;
  }
  dispose() {
    void this.stop();
    this.output.dispose();
  }
}
