/** DAP over a dedicated SSH Runner pipe. Only the extension interprets requests and source mappings. */
import { fields, id } from "./jobs.ts";
import {
  maxDebugMessage,
  sessionStream,
  validateProcessRequest,
  type ProcessRequest,
  type RemoteProcessExit,
  type RemoteProcessRequest,
} from "./process.ts";

export const debugpyMethods = ["debugpy.inspect", "debugpy.install"] as const;
export type DebugpyStatus =
  | { status: "ready"; provider: "interpreter" | "private" }
  | { status: "missing" | "environment-missing" | "damaged"; provider: null };

export function debugpyStatus(value: unknown): DebugpyStatus {
  if (fields(value, ["status", "provider"])) {
    const { status, provider } = value;
    if (status === "ready" && (provider === "interpreter" || provider === "private"))
      return { status, provider };
    if (
      (status === "missing" || status === "environment-missing" || status === "damaged") &&
      provider === null
    )
      return { status, provider };
  }
  throw new Error("Invalid SSH Runner debugpy status.");
}

/** Use identical release, runtime and environment checks for discovery, installation and launch. */
export function validateDebugRequest(input: RemoteProcessRequest) {
  const request = validateProcessRequest(input);
  if (request.mode !== "run" || !request.runtime)
    throw new Error("Native debugging requires a run configuration.");
  if (Object.keys(request.runtime.env).some((name) => /^(DEBUGPY|PYDEVD|LLDB)/.test(name)))
    throw new Error("Reserved debugger environment variable.");
  return request;
}

type Message = Record<string, unknown>;
export type RemoteDebug = {
  readonly sessionId: string;
  readonly pid: number;
  readonly root: string;
  readonly adapter: "debugpy" | "lldb";
  readonly python?: string;
  readonly done: Promise<RemoteProcessExit>;
  send(message: Message): void;
  stop(): Promise<RemoteProcessExit>;
};

function absolute(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    value.isWellFormed() &&
    Buffer.byteLength(value) <= 4096 &&
    !/[\\\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value) &&
    value
      .slice(1)
      .split("/")
      .every((part) => part && part !== "." && part !== "..")
  );
}

function identity(value: unknown, request: RemoteProcessRequest) {
  const directory = request.directory;
  const path = directory + "/releases/" + request.releaseId + "/files";
  const adapter = request.runtime?.type === "python" ? "debugpy" : "lldb";
  if (
    !fields(value, ["sessionId", "pid", "releaseId", "root", "adapter", "python"]) ||
    !id(value.sessionId) ||
    value.releaseId !== request.releaseId ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    value.pid > 0x7fffffff ||
    !absolute(value.root) ||
    (directory.startsWith("/") ? value.root !== path : !value.root.endsWith("/" + path)) ||
    value.adapter !== adapter ||
    (adapter === "debugpy" ? !absolute(value.python) : "python" in value)
  )
    throw new Error("Invalid SSH Runner debugger identity.");
  return {
    sessionId: value.sessionId,
    pid: value.pid,
    root: value.root,
    adapter,
    ...(typeof value.python === "string" && { python: value.python }),
  } as const;
}

function message(value: unknown): Message {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid DAP message.");
  const result = value as Message;
  const { type, seq } = result;
  if (
    !Number.isSafeInteger(seq) ||
    (type !== "event" && type !== "request" && type !== "response") ||
    typeof (type === "event" ? result.event : result.command) !== "string" ||
    (type === "response" &&
      (!Number.isSafeInteger(result.request_seq) || typeof result.success !== "boolean"))
  )
    throw new Error("Invalid DAP message.");
  return result;
}

function frame(value: Message) {
  const json = JSON.stringify(message(value));
  const length = Buffer.byteLength(json);
  if (length > maxDebugMessage) throw new Error("Debug message exceeds 8 MiB.");
  return "Content-Length: " + length + "\r\n\r\n" + json;
}

function contentLength(header: Buffer) {
  let size = 0;
  for (const line of header.toString("latin1").split("\r\n")) {
    if (/^Content-Type:[ \t]*[ -~]+$/i.test(line)) continue;
    const match = /^Content-Length:[ \t]*([1-9][0-9]*)$/i.exec(line);
    if (!match || size) throw new Error("Invalid DAP header.");
    size = Number(match[1]);
  }
  if (!size || size > maxDebugMessage) throw new Error("Invalid DAP message size.");
  return size;
}

// Polls can split any byte of a header or UTF-8 body, or contain several messages.
// Only concatenate bounded header fragments. Large bodies are copied once.
function decoder(emit: (value: Message) => void) {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let header: Buffer | undefined;
  let body: Buffer | undefined;
  let received = 0;
  return (chunk: Buffer, ended: boolean) => {
    while (chunk.length) {
      if (!body) {
        if (header) chunk = Buffer.concat([header, chunk]);
        const end = chunk.indexOf("\r\n\r\n");
        if ((end < 0 ? chunk.length : end + 4) > 4096) throw new Error("DAP header exceeds 4 KiB.");
        if (end < 0) {
          header = chunk;
          break;
        }
        body = Buffer.allocUnsafe(contentLength(chunk.subarray(0, end)));
        received = 0;
        header = undefined;
        chunk = chunk.subarray(end + 4);
      }
      const count = chunk.copy(body, received);
      received += count;
      chunk = chunk.subarray(count);
      if (received === body.length) {
        emit(message(JSON.parse(utf8.decode(body))));
        body = undefined;
      }
    }
    if (ended && (header || body)) throw new Error("Incomplete DAP message.");
  };
}

export async function startRemoteDebug(
  request: RemoteProcessRequest,
  rpc: ProcessRequest,
  onMessage: (message: Message) => void,
  lifetime: AbortSignal,
  dispose: () => Promise<void>,
): Promise<RemoteDebug> {
  const session = await rpc("debug.start", request, (value) => identity(value, request), lifetime);
  const { done, stop, write } = sessionStream(
    "debug",
    session.sessionId,
    rpc,
    lifetime,
    dispose,
    decoder(onMessage),
  );
  return Object.freeze({
    ...session,
    done,
    stop,
    send(value: Message) {
      write(frame(value));
    },
  });
}
