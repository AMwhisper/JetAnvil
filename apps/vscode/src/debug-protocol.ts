import { localPath } from "./local-paths.ts";
import { isAbsolute, join, posix } from "node:path";
import type { ProjectSource, RemoteDebug, RemoteProcessRequest } from "@jetanvil/controller";

export type DebugSources = {
  root: string;
  files: ProjectSource[];
  compiledSourceRoot?: string;
  editorPath?: (file: string) => string;
};
type Message = Record<string, unknown>;
type Target = Pick<RemoteDebug, "adapter" | "root" | "python">;
const record = (value: unknown): value is Message =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function launch(target: Target, run: NonNullable<RemoteProcessRequest["runtime"]>) {
  const common = {
    request: "launch",
    type: target.adapter,
    program: posix.join(target.root, run.entry),
    cwd: posix.join(target.root, run.cwd ?? ""),
    args: run.args,
    stopOnEntry: false,
  };
  // The adapter inherits the Runner's verified ROS/Python environment. Never take launch
  // paths, environment variables or LLDB commands from launch.json or the webview.
  return target.adapter === "debugpy"
    ? {
        ...common,
        python: [target.python],
        console: "internalConsole",
        redirectOutput: true,
        justMyCode: false,
        subProcess: false,
      }
    : { ...common, disableASLR: false, initCommands: ["settings set target.disable-aslr false"] };
}

const allowed = new Set([
  "configurationDone",
  "setBreakpoints",
  "setFunctionBreakpoints",
  "setExceptionBreakpoints",
  "setInstructionBreakpoints",
  "dataBreakpointInfo",
  "setDataBreakpoints",
  "breakpointLocations",
  "threads",
  "stackTrace",
  "scopes",
  "variables",
  "evaluate",
  "setVariable",
  "setExpression",
  "continue",
  "next",
  "stepIn",
  "stepOut",
  "stepInTargets",
  "pause",
  "gotoTargets",
  "goto",
  "exceptionInfo",
  "modules",
  "loadedSources",
  "completions",
  "disassemble",
  "readMemory",
  "cancel",
]);

/** One mapping per approved launch. VS Code sends workspace breakpoints to every adapter. */
export class DebugProtocol {
  private readonly toTarget = new Map<string, string>();
  private readonly toLocal = new Map<string, string>();
  private launched = false;
  private initialized = false;
  constructor(
    private readonly target: Target,
    private readonly run: NonNullable<RemoteProcessRequest["runtime"]>,
    private readonly sources: DebugSources,
    private readonly send: (value: Message) => void,
    private readonly emit: (value: Message) => void,
  ) {
    const root = localPath(sources.root);
    for (const { source, path } of sources.files) {
      const local = join(root, source);
      const deployed = posix.join(target.root, path);
      const compiled = sources.compiledSourceRoot ? posix.join(sources.compiledSourceRoot, source) : local;
      const remote = target.adapter === "debugpy" ? deployed : compiled;
      if (!this.toTarget.has(local) || path === run.entry) this.toTarget.set(local, remote);
      this.toLocal.set(remote, local);
      this.toLocal.set(deployed, local);
    }
  }

  request(message: Message) {
    const { type, seq, command } = message;
    if (type !== "request" || typeof command !== "string") return;
    const args = record(message.arguments) ? message.arguments : {};
    const reply = (success: boolean, extra: Message = {}) =>
      this.emit({ type: "response", seq: 0, request_seq: seq, command, success, ...extra });
    const forward = (params: Message) => this.send({ type, seq, command, arguments: params });
    if (command === "initialize" && !this.initialized) {
      this.initialized = true;
      return forward({
        ...args,
        adapterID: this.target.adapter,
        pathFormat: "path",
        supportsRunInTerminalRequest: false,
        supportsStartDebuggingRequest: false,
      });
    }
    if (command === "launch" && this.initialized && !this.launched) {
      this.launched = true;
      return forward(launch(this.target, this.run));
    }
    if (!allowed.has(command) || !this.launched)
      return reply(false, { message: "Use Debug in VS Code to launch a verified release." });
    if (record(args.source) || command === "setBreakpoints" || command === "breakpointLocations") {
      const source = record(args.source) ? args.source : {};
      const path =
        typeof source.path === "string" &&
        isAbsolute(source.path) &&
        this.toTarget.get(localPath(source.path));
      if (!path) {
        const points = Array.isArray(args.breakpoints) ? args.breakpoints : [];
        return reply(true, {
          body: {
            breakpoints: points.map(() => ({
              verified: false,
              message: "This source is outside this project's selected files.",
            })),
          },
        });
      }
      return forward({ ...args, source: { path, name: posix.basename(path) } });
    }
    forward(args);
  }

  receive(message: Message) {
    if (message.type === "request") {
      // A remote adapter must never dispatch a reverse request on the workstation.
      this.send({
        seq: 0,
        type: "response",
        request_seq: message.seq,
        command: message.command,
        success: false,
        message: "Client-side execution is disabled.",
      });
      return;
    }
    if (!this.initialized) return;
    if (message.type === "event" && message.event === "terminated") delete message.body;
    const body = message.body;
    if (record(body)) {
      if (message.type === "response" && message.command === "initialize") {
        Object.assign(body, {
          supportsRestartRequest: false,
          supportsTerminateRequest: false,
          supportsWriteMemoryRequest: false,
          supportsTerminateThreadsRequest: false,
        });
      }
      if (message.event === "output" && body.category === "telemetry") return;
      // Only selected, exact source paths may be opened on the client. Avoid prefix or
      // basename matches that confuse projects with identically named files.
      const map = (source: unknown) => {
        if (!record(source)) return;
        const local = typeof source.path === "string" && this.toLocal.get(source.path);
        if (local && localPath(local) === local) source.path = this.sources.editorPath?.(local) ?? local;
        else delete source.path;
        delete source.sourceReference;
        delete source.adapterData;
        delete source.sources;
      };
      map(body.source);
      if (record(body.breakpoint)) map(body.breakpoint.source);
      if (Array.isArray(body.sources)) body.sources.forEach(map);
      for (const key of ["stackFrames", "breakpoints", "scopes", "instructions"]) {
        const items = body[key];
        if (Array.isArray(items))
          for (const item of items) if (record(item)) map(item.source ?? item.location);
      }
    }
    this.emit(message);
  }
}
