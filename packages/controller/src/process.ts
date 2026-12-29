/** Each PTY belongs to a single SSH Runner. No PID or arbitrary command is accepted as input. */
import { validatePythonEnvironmentSpec, type PythonEnvironmentSpec } from "./python-environment.ts";
import { fields, id, digest } from "./jobs.ts";
import { destination, filePath, type ProjectTarget } from "./project.ts";
import { validateRemotePath } from "./remote-files.ts";

export const processMethods = ["process.start", "process.poll", "process.stop"] as const;
export type ProcessMethod = (typeof processMethods)[number];
export type ProcessRequest = <T>(
  method: ProcessMethod,
  params: object,
  decode: (value: unknown) => T,
  signal?: AbortSignal,
) => Promise<T>;

type Dimensions = { cols: number; rows: number };
export type RosRuntime = {
  distribution: string;
  overlay?: string;
  domainId?: number;
  provider?: ProjectTarget & { releaseId: string; overlay: string };
};
export type RemoteProcessRequest = ProjectTarget &
  Dimensions & {
    releaseId: string;
    mode: "run" | "debug" | "shell";
    pythonEnvironment?: PythonEnvironmentSpec;
    ros2?: RosRuntime;
    runtime?: {
      type: "python" | "binary";
      entry: string;
      args: string[];
      env: Record<string, string>;
      cwd?: string;
    };
  };
export type RemoteProcessExit = {
  status: "exited" | "stopped" | "lost";
  exitCode?: number;
  error?: string;
};
export type RemoteProcess = {
  readonly sessionId: string;
  readonly pid: number;
  readonly done: Promise<RemoteProcessExit>;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  stop(): Promise<RemoteProcessExit>;
};

function dimensions(cols: number, rows: number): Dimensions {
  if (!Number.isInteger(cols) || cols < 2 || cols > 1000 || !Number.isInteger(rows) || rows < 1 || rows > 500)
    throw new Error("Expected 2–1000 columns and 1–500 rows.");
  return { cols, rows };
}
const reserved = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "TERM",
  "PWD",
  "USER",
  "LOGNAME",
  "IFS",
  "ENV",
  "BASH_ENV",
  "VIRTUAL_ENV",
]);
const text = (value: unknown): value is string =>
  typeof value === "string" &&
  value.isWellFormed() &&
  !value.includes("\0") &&
  Buffer.byteLength(value) <= 4096;

function overlayPath(path: unknown) {
  if (typeof path !== "string" || path.startsWith("~") || /[*?[\]{}]/.test(path))
    throw new Error("Expected a relative ROS 2 install directory.");
  return validateRemotePath(path);
}

/** A provider is a separate pinned release, never a path on the SSH host. */
export function validateRosRuntime(value: unknown, target: ProjectTarget): RosRuntime {
  if (
    !fields(value, ["distribution", "domainId", "overlay", "provider"]) ||
    typeof value.distribution !== "string" ||
    !/^[a-z][a-z0-9_]{0,31}$/.test(value.distribution)
  )
    throw new Error("Invalid ROS 2 runtime or distribution.");
  const result: RosRuntime = { distribution: value.distribution };
  if ("domainId" in value) {
    const id = value.domainId;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 0 || id > 232)
      throw new Error("Expected a ROS 2 domain ID from 0 to 232.");
    result.domainId = id;
  }
  if ("overlay" in value) result.overlay = overlayPath(value.overlay);
  if ("provider" in value) {
    const item = value.provider;
    if (
      !fields(item, ["projectId", "environment", "directory", "releaseId", "overlay"]) ||
      !digest(item.releaseId) ||
      item.projectId === target.projectId
    )
      throw new Error("Choose a deployed ROS 2 overlay from another project.");
    result.provider = {
      ...destination(item as ProjectTarget),
      releaseId: item.releaseId,
      overlay: overlayPath(item.overlay),
    };
  }
  return result;
}

/** Normalize and copy before confirmation and again before opening a child connection. */
export function validateProcessRequest(input: RemoteProcessRequest): RemoteProcessRequest {
  if (
    !fields(input, [
      "projectId",
      "environment",
      "directory",
      "releaseId",
      "mode",
      "cols",
      "rows",
      "runtime",
      "pythonEnvironment",
      "ros2",
    ]) ||
    !digest(input.releaseId) ||
    !["run", "debug", "shell"].includes(input.mode)
  )
    throw new Error("Expected a release ID and a supported process mode.");
  const { mode, releaseId, runtime } = input;
  const request = {
    ...destination(input),
    releaseId,
    mode,
    ...dimensions(input.cols, input.rows),
    ...("ros2" in input && { ros2: validateRosRuntime(input.ros2, input) }),
    ...("pythonEnvironment" in input && {
      pythonEnvironment: validatePythonEnvironmentSpec(input.pythonEnvironment),
    }),
  };
  if (mode === "shell") {
    if ("runtime" in input) throw new Error("Shell sessions cannot supply launch options.");
    return request;
  }
  if (
    !fields(runtime, ["type", "entry", "args", "env", "cwd"]) ||
    (runtime.type !== "python" && runtime.type !== "binary") ||
    (mode === "debug" && runtime.type !== "python")
  )
    throw new Error("Choose a Python entry or executable. Debugging requires Python.");
  if (request.pythonEnvironment && runtime.type !== "python")
    throw new Error("Python environments require a Python entry or shell.");
  const { type, entry, args, env, cwd } = runtime;
  const argv = Array.isArray(args) && args.length <= 128 ? [...args] : undefined;
  if (!argv?.every(text)) throw new Error("Expected at most 128 arguments of up to 4096 bytes each.");
  if (Object.prototype.toString.call(env) !== "[object Object]")
    throw new Error("Invalid process environment.");
  const pairs = Object.entries(env);
  if (
    pairs.length > 64 ||
    pairs.some(
      ([name, value]) =>
        !/^[A-Z_][A-Z0-9_]{0,63}$/.test(name) ||
        reserved.has(name) ||
        /^(LD_|PYTHON)/.test(name) ||
        (request.ros2 && /^(ROS_|AMENT_|COLCON_|CMAKE_PREFIX_PATH$)/.test(name)) ||
        !text(value),
    )
  )
    throw new Error("Invalid or reserved process environment variable.");
  const result = {
    ...request,
    runtime: {
      type,
      entry: filePath(entry),
      args: argv,
      env: Object.fromEntries(pairs),
      ...(cwd === undefined ? {} : { cwd: filePath(cwd) }),
    },
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 480 * 1024)
    throw new Error("Process launch parameters exceed 480 KiB.");
  return result;
}

const maxInput = 4096;
const maxOutput = 65536;
const capacity = 1024 * 1024;

// A bounded byte queue handles UTF-8 splits, partial writes and input arriving during a poll.
// Keep the bytes until the Runner has acknowledged exactly how many entered its PTY.
class InputBuffer {
  #data?: Buffer;
  #start = 0;
  #length = 0;
  append(data: string) {
    if (!data) return;
    if (Buffer.byteLength(data) > capacity - this.#length) throw new Error("Terminal input buffer is full.");
    const bytes = Buffer.from(data);
    const store = (this.#data ??= Buffer.allocUnsafe(capacity));
    const offset = (this.#start + this.#length) % capacity;
    const copied = bytes.copy(store, offset);
    if (copied < bytes.length) bytes.copy(store, 0, copied);
    this.#length += bytes.length;
  }
  chunk() {
    if (!this.#data || !this.#length) return;
    return this.#data.subarray(this.#start, this.#start + Math.min(maxInput, this.#length));
  }
  consume(count: number) {
    this.#start = (this.#start + count) % capacity;
    this.#length -= count;
    if (!this.#length) this.#start = 0;
  }
  clear() {
    this.#data = undefined;
    this.#length = this.#start = 0;
  }
}

function response(value: unknown, sessionId: string, sent: number) {
  if (
    !fields(value, ["sessionId", "status", "accepted", "output", "exitCode"]) ||
    value.sessionId !== sessionId ||
    (value.status !== "running" && value.status !== "exited") ||
    typeof value.accepted !== "number" ||
    !Number.isInteger(value.accepted) ||
    value.accepted < 0 ||
    value.accepted > sent ||
    typeof value.output !== "string" ||
    value.output.length > Math.ceil(maxOutput / 3) * 4 ||
    (value.status === "running"
      ? "exitCode" in value
      : typeof value.exitCode !== "number" ||
        !Number.isInteger(value.exitCode) ||
        Math.abs(value.exitCode) > 255)
  )
    throw new Error("Invalid SSH Runner process update.");
  const bytes = Buffer.from(value.output, "base64");
  if (bytes.length > maxOutput || bytes.toString("base64") !== value.output)
    throw new Error("Invalid SSH Runner terminal output.");
  return {
    bytes,
    accepted: value.accepted,
    exitCode: value.status === "exited" ? (value.exitCode as number) : undefined,
  };
}

export async function startRemoteProcess(
  input: RemoteProcessRequest,
  rpc: ProcessRequest,
  onOutput: (data: string) => void,
  lifetime: AbortSignal,
  dispose: () => Promise<void>,
): Promise<RemoteProcess> {
  const { sessionId, pid } = await rpc(
    "process.start",
    input,
    (value) => {
      if (
        !fields(value, ["sessionId", "pid", "mode", "releaseId"]) ||
        !id(value.sessionId) ||
        value.mode !== input.mode ||
        value.releaseId !== input.releaseId ||
        typeof value.pid !== "number" ||
        !Number.isSafeInteger(value.pid) ||
        value.pid <= 0 ||
        value.pid > 0x7fffffff
      )
        throw new Error("Invalid SSH Runner process identity.");
      return { sessionId: value.sessionId, pid: value.pid };
    },
    lifetime,
  );

  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const pending = new InputBuffer();
  let size: Dimensions | undefined;
  let wake: (() => void) | undefined;
  let stopping = false;
  const interrupt = new AbortController();
  let deadline: NodeJS.Timeout | undefined;
  function requestStop() {
    if (stopping) return;
    stopping = true;
    wake?.();
    // Finish the in-flight poll before sending stop. Bound shutdown even on a stalled transport.
    deadline = setTimeout(() => interrupt.abort(), 5000);
  }

  async function pump(): Promise<RemoteProcessExit> {
    try {
      while (!stopping) {
        const part = pending.chunk();
        const options = { sessionId, ...size, ...(part && { input: part.toString("base64") }) };
        size = undefined;
        const start = performance.now();
        const update = await rpc(
          "process.poll",
          options,
          (value) => response(value, sessionId, part?.length ?? 0),
          interrupt.signal,
        );
        pending.consume(update.accepted);
        const output = decoder.decode(update.bytes, { stream: update.exitCode === undefined });
        if (output) onOutput(output);
        if (update.exitCode !== undefined) return { status: "exited", exitCode: update.exitCode };
        const delay = 50 - (performance.now() - start);
        if (
          !stopping &&
          !size &&
          !update.bytes.length &&
          !update.accepted &&
          delay > 0 &&
          (part || !pending.chunk())
        ) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delay);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
        }
      }
      await rpc(
        "process.stop",
        { sessionId },
        (value) => {
          if (
            !fields(value, ["sessionId", "stopped"]) ||
            value.sessionId !== sessionId ||
            value.stopped !== true
          )
            throw new Error("Remote process stop was not confirmed.");
        },
        interrupt.signal,
      );
      return { status: "stopped" };
    } catch {
      return {
        status: "lost",
        error: "Remote process session lost. Verify the process state before restarting.",
      };
    } finally {
      stopping = true;
      clearTimeout(deadline);
      lifetime.removeEventListener("abort", requestStop);
      pending.clear();
      await dispose();
    }
  }
  lifetime.addEventListener("abort", requestStop, { once: true });
  if (lifetime.aborted) requestStop();
  const done = pump();
  return Object.freeze({
    sessionId,
    pid,
    done,
    write(data: string) {
      if (stopping) return;
      pending.append(data);
      wake?.();
    },
    resize(cols: number, rows: number) {
      if (stopping) return;
      size = dimensions(cols, rows);
      wake?.();
    },
    stop() {
      requestStop();
      return done;
    },
  });
}
