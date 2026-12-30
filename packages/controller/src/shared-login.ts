import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { controlPath, sshDestination, type SSHProfile } from "./ssh.ts";

/** Waits for its input to end. The login then closes with this process, even after a crash. */
const hold = "cat";

/** One more login to the connected device. Terminals, pages and debuggers open inside it in one round trip
 * instead of authenticating again. OpenSSH falls back to a login of its own whenever this one is missing,
 * full or closed, so nothing depends on it. */
export class SharedLogin {
  #child?: ChildProcess;
  #directory?: string;
  #path?: string;
  #ready = false;
  #timer?: NodeJS.Timeout;
  readonly #closed = Promise.withResolvers<void>();

  constructor(profile: SSHProfile) {
    try {
      // Only this account may reach the socket. The runtime directory also keeps its path short.
      const runtime = process.env.XDG_RUNTIME_DIR;
      const base = runtime && existsSync(runtime) ? runtime : tmpdir();
      this.#directory = mkdtempSync(join(base, "jetanvil-"));
      const path = join(this.#directory, "s");
      if (!controlPath(path)) throw Error("Unsuitable path for a control socket.");
      this.#path = path;
      const { HOME, SSH_AUTH_SOCK } = process.env;
      const child = spawn(
        "/usr/bin/ssh",
        // The first value of an option wins, so these come before the defaults.
        ["-T", "-o", "ControlMaster=yes", "-o", "ControlPath=" + path, ...sshDestination(profile), hold],
        {
          cwd: "/",
          shell: false,
          stdio: ["pipe", "ignore", "ignore"],
          env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK },
        },
      );
      this.#child = child;
      child.on("error", () => this.#end());
      child.once("close", () => this.#end());
      child.stdin?.on("error", () => {});
      this.#watch(path);
    } catch {
      this.#end();
    }
  }

  /** The socket appears after authentication, never before. */
  #watch(path: string) {
    this.#timer = setInterval(() => {
      if (!existsSync(path)) return;
      this.#ready = true;
      clearInterval(this.#timer);
    }, 50);
    this.#timer.unref?.();
  }

  #end() {
    this.#ready = false;
    clearInterval(this.#timer);
    this.#child = undefined;
    if (this.#directory) rmSync(this.#directory, { recursive: true, force: true });
    this.#directory = undefined;
    this.#closed.resolve();
  }

  /** The control socket while the login can be used. */
  get path() {
    return this.#ready ? this.#path : undefined;
  }

  /** Call this after the channels inside have ended. A login that does not end by itself is stopped. */
  async close() {
    this.#ready = false;
    const child = this.#child;
    if (!child) return;
    child.stdin?.end();
    const force = setTimeout(() => child.kill("SIGKILL"), 1000);
    await this.#closed.promise;
    clearTimeout(force);
  }
}
