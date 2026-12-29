import type { ProjectBuildPlan } from "@jetanvil/core";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import type { Readable, Writable } from "node:stream";
import { maxChunk, maxFile } from "./artifacts.ts";
import { digest, fields } from "./jobs.ts";
import { stream } from "./local-input.ts";
import { filePath, maxProjectFiles } from "./project.ts";
import { workerCommand, sshDestination, validateSSHProfile, type SSHProfile } from "./ssh.ts";

const invalid = () => Error("Invalid response from the target build worker.");
const disconnected = () =>
  Error("Target build connection closed. Check SSH and the device Python installation.");
const frameLimit = 512 * 1024;

// Keep the SSH channel open while compiling. EOF is also the worker's cancellation signal.
async function send(stdin: Writable, record: object) {
  const line = JSON.stringify(record) + "\n";
  if (Buffer.byteLength(line) > frameLimit) throw Error("Target build request exceeds 512 KiB.");
  await new Promise<void>((resolve, reject) =>
    stdin.write(line, (error) => (error ? reject(disconnected()) : resolve())),
  );
}

async function* frames(stdout: Readable) {
  let pending = "";
  for await (const chunk of stdout.setEncoding("utf8")) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    if (pending.length > frameLimit) throw invalid();
    for (const line of lines) {
      if (line.length > frameLimit) throw invalid();
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        throw invalid();
      }
      if (fields(event, ["error"]) && typeof event.error === "string" && /^[ -~]{1,512}$/.test(event.error))
        throw Error(event.error);
      yield event;
    }
  }
  if (pending) throw disconnected();
}

async function upload(stdin: Writable, source: string, signal: AbortSignal) {
  const entries = await readdir(source, { recursive: true, withFileTypes: true });
  let files = 0,
    total = 0;
  for (const entry of entries) {
    signal.throwIfAborted();
    if (entry.isDirectory()) continue;
    const path = filePath(relative(source, join(entry.parentPath, entry.name)));
    const stat = await lstat(join(source, path));
    total += stat.size;
    if (!stat.isFile() || stat.nlink !== 1 || ++files > maxProjectFiles || total > maxFile)
      throw Error("Target build inputs must be regular files totaling at most 8 GiB.");
    await send(stdin, { file: path, size: stat.size, executable: !!(stat.mode & 0o111) });
    const input = await stream(source, { role: path, path }, signal, undefined, undefined, true, (chunk) =>
      send(stdin, { data: chunk.toString("base64") }),
    );
    await send(stdin, { sha256: input.file.sha256 });
  }
}

async function download(
  events: AsyncGenerator<unknown>,
  output: string,
  signal: AbortSignal,
  log: (line: string) => void,
) {
  let files = 0,
    total = 0,
    lines = 0;
  for (;;) {
    signal.throwIfAborted();
    const { value: event, done } = await events.next();
    if (done) throw disconnected();
    if (fields(event, ["done"]) && event.done === true) {
      if (!(await events.next()).done) throw invalid();
      return;
    }
    if (fields(event, ["log"]) && typeof event.log === "string" && event.log.length <= 8192) {
      if (++lines > 1001) throw invalid();
      log(event.log);
      continue;
    }
    if (
      !fields(event, ["file", "size", "executable"]) ||
      typeof event.file !== "string" ||
      typeof event.size !== "number" ||
      !Number.isSafeInteger(event.size) ||
      event.size < 0 ||
      typeof event.executable !== "boolean" ||
      ++files > maxProjectFiles ||
      (total += event.size) > maxFile
    )
      throw invalid();
    const path = join(output, filePath(event.file));
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const fd = await open(path, "wx", event.executable ? 0o700 : 0o600);
    try {
      const hash = createHash("sha256");
      let received = 0;
      while (received < event.size) {
        signal.throwIfAborted();
        const { value: chunk } = await events.next();
        if (!fields(chunk, ["data"]) || typeof chunk.data !== "string") throw invalid();
        const bytes = Buffer.from(chunk.data, "base64");
        if (
          !bytes.length ||
          bytes.length > maxChunk ||
          bytes.toString("base64") !== chunk.data ||
          (received += bytes.length) > event.size
        )
          throw invalid();
        hash.update(bytes);
        await fd.writeFile(bytes);
      }
      const { value: end } = await events.next();
      if (!fields(end, ["sha256"]) || !digest(end.sha256) || hash.digest("hex") !== end.sha256)
        throw Error("Target artifact SHA-256 mismatch. Build the project again.");
    } finally {
      await fd.close();
    }
  }
}

/** Execute a validated build plan in a disposable directory, separate from every published release. */
export async function executeTargetBuild(
  directory: string,
  profile: SSHProfile,
  plan: ProjectBuildPlan,
  work: string,
  signal: AbortSignal,
  log: (line: string) => void,
  target: string | undefined,
): Promise<string> {
  signal.throwIfAborted();
  const destination = sshDestination(validateSSHProfile(profile));
  const source = await readFile(join(directory, "target_build.py"), "utf8");
  // The login shell sees fixed extension code only. Send all plan values and files over stdin.
  const worker = workerCommand(source,target);
  const { HOME, SSH_AUTH_SOCK } = process.env;
  const child = spawn("/usr/bin/ssh", ["-T", ...destination, worker], {
    cwd: directory,
    detached: true,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK },
  });
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  // EPIPE during upload is handled in the write callback. Never print raw SSH diagnostics.
  child.stdin.on("error", () => {});
  let timer: NodeJS.Timeout | undefined;
  function stop() {
    if (timer) return;
    child.stdin.end();
    timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  }
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const events = frames(child.stdout);
    const { value: hello, done } = await events.next();
    if (done) throw disconnected();
    if (
      !fields(hello, ["ready"]) ||
      typeof hello.ready !== "string" ||
      !/^\/tmp\/jetanvil-build-[a-z0-9_]{8}$/.test(hello.ready)
    )
      throw invalid();
    log("Uploading selected build inputs to the ARM64 device.");
    await upload(child.stdin, join(work, "source"), signal);
    signal.throwIfAborted();
    await send(child.stdin, { plan });
    await download(events, join(work, "output"), signal, log);
    if ((await closed) !== 0) throw disconnected();
    return hello.ready;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    // Validation can reject a partially read reply while the worker is still sending files.
    child.stdout.destroy();
    await closed;
    clearTimeout(timer);
    signal.throwIfAborted();
  }
}
