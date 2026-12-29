import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { rosDistributionName } from "@jetanvil/core";
import { workerCommand, sshDestination, type SSHProfile } from "./ssh.ts";

export type RosInstallRequest = { distribution: string } & (
  { action: "check" | "plan" } | { action: "install"; digest: string }
);
export type RosInstallResult = {
  distribution: string;
  architecture: string;
  status: "ready" | "missing" | "planned" | "blocked";
  managed: boolean;
  packages?: string[];
  digest?: string;
  bytes?: number;
  error?: string;
};

const hex = /^[0-9a-f]{64}$/;
const plain = (v: unknown): v is string => typeof v === "string" && /^[ -~]{1,512}$/.test(v);

export function rosInstallResult(request: RosInstallRequest, raw: unknown): RosInstallResult {
  const invalid = () => Error("Invalid ROS 2 installation report. Check the device again.");
  if (!raw || typeof raw !== "object") throw invalid();
  const { status, distribution, architecture, managed, digest, packages, bytes, error } =
    raw as RosInstallResult;
  if (
    distribution !== request.distribution ||
    typeof managed !== "boolean" ||
    !plain(architecture) ||
    !/^[a-z0-9_-]{1,32}$/.test(architecture)
  )
    throw invalid();
  const result = { status, distribution, architecture, managed };
  if (status === "blocked" && !managed && plain(error)) return { ...result, error };
  if (status === "missing" && !managed && request.action === "check") return result;
  if (status === "ready" && !managed && request.action !== "install") return result;
  if (status === "planned" ? request.action !== "plan" || managed : status !== "ready" || !managed)
    throw invalid();
  if (
    architecture !== "arm64" ||
    distribution !== "jazzy" ||
    !Array.isArray(packages) ||
    !packages.length ||
    packages.length > 512 ||
    packages.some((p) => !plain(p) || !/^[a-z0-9][a-z0-9+.-]*=[0-9][a-zA-Z0-9.:+~-]*$/.test(p)) ||
    new Set(packages.map((p) => p.split("=")[0])).size !== packages.length ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > 512 * 1024 ** 2 ||
    typeof digest !== "string" ||
    !hex.test(digest) ||
    (request.action === "install" && request.digest !== digest)
  )
    throw invalid();
  return { ...result, packages, bytes, digest };
}

/** The command contains only bundled code. User data travels in the single JSON request. */
export async function rosInstall(
  directory: string,
  profile: SSHProfile,
  request: RosInstallRequest,
  signal: AbortSignal,
  onLog: (line: string) => void,
  target: string | undefined,
): Promise<RosInstallResult> {
  if (
    !rosDistributionName.test(request.distribution) ||
    (request.action === "install" && !hex.test(request.digest))
  )
    throw Error("Invalid ROS 2 selection.");
  const source = await readFile(join(directory, "ros_install.py"), "utf8");
  signal.throwIfAborted();
  const command = workerCommand(source, target);
  const { HOME, SSH_AUTH_SOCK } = process.env;
  const child = spawn("/usr/bin/ssh", ["-T", ...sshDestination(profile), command], {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK },
    stdio: ["pipe", "pipe", "ignore"],
    cwd: directory,
  });
  const closed = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.once("close", resolve);
  });
  // EOF tells the helper to cancel downloads and remove its private staging tree.
  const active = AbortSignal.any([signal, AbortSignal.timeout(900_000)]);
  let timer: NodeJS.Timeout | undefined;
  function stop() {
    child.stdin.end();
    timer ??= setTimeout(() => child.kill("SIGKILL"), 5000);
  }
  active.addEventListener("abort", stop, { once: true });
  child.stdin.on("error", stop);
  child.stdin.write(JSON.stringify(request) + "\n");
  let result: RosInstallResult | undefined,
    pending = "",
    count = 0;
  try {
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) {
      active.throwIfAborted();
      count += Buffer.byteLength(chunk);
      if (count > 256 * 1024) throw Error("ROS 2 report exceeds 256 KiB.");
      pending += chunk;
      let end;
      while ((end = pending.indexOf("\n")) !== -1) {
        let record;
        try {
          record = JSON.parse(pending.slice(0, end));
        } catch {
          throw Error("Invalid ROS 2 package response.");
        }
        pending = pending.slice(end + 1);
        if (result) throw Error("Unexpected additional ROS 2 response.");
        if (record?.error === "SSH target changed. Reconnect to the device.") throw Error(record.error);
        if (plain(record?.log)) onLog(record.log);
        else result = rosInstallResult(request, record);
      }
    }
    const code = await closed;
    active.throwIfAborted();
    if (code !== 0 || pending || !result)
      throw Error("ROS 2 operation interrupted. Check the installation before retrying.");
    return result;
  } finally {
    active.removeEventListener("abort", stop);
    stop();
    await closed;
    clearTimeout(timer);
  }
}
