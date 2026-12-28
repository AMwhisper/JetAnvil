import { spawn } from "node:child_process";
import { dirname, isAbsolute } from "node:path";

export type DeviceCandidate = {
  id: "local" | "orin-sample";
  label: string;
  architecture: string;
  model?: string;
};

type Method = "device.discover" | "device.inspect";
const maxFrame = 8 * 1024 * 1024;
const deadlineMs = 30_000;
const protocolVersion = 1;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value);
}

function candidates(result: unknown): DeviceCandidate[] {
  if (!object(result) || !Array.isArray(result.devices) || result.devices.length > 2)
    throw new Error("Invalid Runner device list.");
  const devices: DeviceCandidate[] = [];
  for (const value of result.devices) {
    if (
      !object(value) ||
      (value.id !== "local" && value.id !== "orin-sample") ||
      devices.some((device) => device.id === value.id) ||
      !label(value.label) ||
      !label(value.architecture) ||
      (value.model !== undefined && !label(value.model))
    )
      throw new Error("Invalid Runner device description.");
    const { id, label: name, architecture, model } = value;
    devices.push({ id, label: name, architecture, ...(model === undefined ? {} : { model }) });
  }
  if (!devices.some((device) => device.id === "local")) throw new Error("Runner omitted the local host.");
  return devices;
}

function reply(frame: Buffer, id: number): unknown {
  let message: unknown;
  try {
    message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame));
  } catch {
    throw new Error("Invalid UTF-8 JSON from Runner.");
  }
  if (
    !object(message) ||
    message.jsonrpc !== "2.0" ||
    message.id !== id ||
    Object.hasOwn(message, "result") === Object.hasOwn(message, "error")
  )
    throw new Error("Unexpected Runner response envelope or request ID.");
  if ("error" in message) {
    const error = message.error;
    if (!object(error) || !Number.isSafeInteger(error.code) || typeof error.message !== "string")
      throw new Error("Invalid Runner error response.");
    // Diagnostics may include private paths or device metadata. Keep them off the UI.
    throw new Error("Runner rejected the request (RPC error " + error.code + ").");
  }
  return message.result;
}

function initialize(result: unknown, method: Method) {
  if (!object(result) || result.protocolVersion !== protocolVersion || !label(result.runnerVersion))
    throw new Error("Incompatible Runner handshake. Expected protocol version 1.");
  if (
    !Array.isArray(result.capabilities) ||
    !result.capabilities.every(label) ||
    !result.capabilities.includes(method)
  )
    throw new Error("Runner does not advertise " + method + ".");
}

function canceled() {
  return new DOMException("Device probe canceled.", "AbortError");
}

/** Each operation owns one local subprocess and one ordered, duplex RPC session.
 * A dropped connection never triggers a retry or a fallback to simulated data. */
export class RunnerClient {
  readonly #script: string;

  constructor(absoluteScriptPath: string) {
    if (!isAbsolute(absoluteScriptPath) || absoluteScriptPath.includes("\0"))
      throw new Error("Expected an absolute Runner script path.");
    this.#script = absoluteScriptPath;
  }

  async discover(signal?: AbortSignal): Promise<DeviceCandidate[]> {
    return candidates(await this.#request("device.discover", {}, signal));
  }

  async inspect(deviceId: string, signal?: AbortSignal): Promise<unknown> {
    if (deviceId !== "local" && deviceId !== "orin-sample") throw new Error("Unknown Runner device.");
    const result = await this.#request("device.inspect", { deviceId }, signal);
    if (!object(result) || result.deviceId !== deviceId) throw new Error("Runner returned the wrong device.");
    return result;
  }

  async #request(
    method: Method,
    params: { deviceId?: DeviceCandidate["id"] },
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) throw canceled();
    if (process.platform !== "linux") throw new Error("Local device discovery requires a Linux host.");
    const child = spawn("/usr/bin/python3", ["-I", "-B", "-S", this.#script], {
      cwd: dirname(this.#script),
      env: { LC_ALL: "C.UTF-8", LANG: "C.UTF-8" },
      shell: false,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });

    return new Promise((resolve, reject) => {
      let failure: Error | undefined;
      let response: unknown;
      let expected = 1;
      let frame: Buffer[] = [];
      let size = 0;
      const abort = () => fail(canceled());
      const timer = setTimeout(() => fail(new Error("Runner timed out after 30 seconds.")), deadlineMs);

      function fail(error: Error) {
        if (failure) return;
        failure = error;
        // The read-only Runner has no writes to finish. Stop the whole group,
        // including any outstanding dpkg query, before releasing this request.
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
        child.stdin?.destroy();
        child.stdout?.destroy();
      }

      child.once("close", (code, termination) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (failure) return reject(failure);
        if (code !== 0)
          return reject(new Error("Runner exited unexpectedly (" + (termination ?? code) + ")."));
        if (expected !== 3 || size) return reject(new Error("Incomplete Runner response."));
        resolve(response);
      });
      child.on("error", () =>
        fail(new Error("Cannot start Runner. Check /usr/bin/python3 and the extension installation.")),
      );
      const pipeError = () => fail(new Error("Runner connection closed unexpectedly."));
      child.stdin?.on("error", pipeError);
      child.stdout?.on("error", pipeError);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) return abort();

      // Only one reply can be outstanding. Reject unsolicited bytes after its
      // newline. Accumulate bytes before UTF-8 decoding to support split codepoints.
      child.stdout?.on("data", (chunk: Buffer) => {
        if (failure) return;
        const end = chunk.indexOf(10);
        if (expected > 2 || (end >= 0 && end !== chunk.length - 1))
          return fail(new Error("Unexpected extra Runner output."));
        size += chunk.length;
        if (size > maxFrame) return fail(new Error("Runner response exceeds 8 MiB."));
        frame.push(chunk);
        if (end < 0) return;
        try {
          const result = reply(Buffer.concat(frame, size), expected++);
          frame = [];
          size = 0;
          if (expected === 2) {
            initialize(result, method);
            child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }) + "\n");
          } else response = result;
        } catch (error) {
          fail(error instanceof Error ? error : new Error("Invalid Runner response."));
        }
      });
      child.stdin?.write(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion } }) + "\n",
      );
    });
  }
}
