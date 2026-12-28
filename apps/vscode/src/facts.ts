import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import type { InstalledPackage } from "@jetanvil/core";

const limit = 8 * 1024 * 1024;
const canceled = () => new DOMException("Debian comparison canceled.", "AbortError");

/** Optional libapt adapter on a local Ubuntu host. Only the fields that
 * affect Debian comparisons cross this pipe. Never persist an inventory. */
export async function localFacts(
  dist: string,
  installed: readonly InstalledPackage[],
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted) throw canceled();
  if (!isAbsolute(dist)) throw new Error("Expected an absolute extension directory.");
  const input = JSON.stringify({
    installed: installed.map(({ packageVersion, debProvides }) => ({ packageVersion, debProvides })),
  });
  if (Buffer.byteLength(input) > limit) throw new Error("Debian comparison input exceeds 8 MiB.");
  const args = [
    "-I",
    "-B",
    join(dist, "runner", "debian_facts.py"),
    join(dist, "data", "registry-v2-jetpack-6.2.1.json"),
    "--device-stdin",
    "--stdout",
  ];
  return new Promise((resolve, reject) => {
    let writeFailed = false;
    const child = execFile(
      "/usr/bin/python3",
      args,
      {
        cwd: dist,
        env: { LC_ALL: "C.UTF-8" },
        shell: false,
        timeout: 10_000,
        killSignal: "SIGKILL",
        maxBuffer: limit,
        encoding: "buffer",
        signal,
      },
      (error, stdout) => {
        if (signal.aborted) return reject(canceled());
        // Child diagnostics may include package versions or paths.
        if (error || writeFailed) {
          if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            return reject(new Error("Debian comparison output exceeds 8 MiB."));
          if (error?.killed) return reject(new Error("Debian comparison timed out."));
          return reject(
            new Error("Cannot compare Debian versions. Check python3-apt and the local inventory."),
          );
        }
        try {
          resolve(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout)));
        } catch {
          reject(new Error("Invalid Debian comparison output."));
        }
      },
    );
    // Python may fail to import apt_pkg before reading a large inventory.
    child.stdin?.on("error", () => {
      writeFailed = true;
    });
    child.stdin?.end(input);
  });
}
