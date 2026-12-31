import { spawn } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { sshDestination, validateSSHProfile, type SSHProfile } from "./ssh.ts";

const loopback = "127.0.0.1";
const maxListeners = 8;
// A dashboard can hold separate snapshot and preview streams per viewer.
const maxConnections = 16;
const channelFailure = "Connection failed. Check the device listener and SSH forwarding policy.";
export class LocalPortBusy extends Error {}
export type ForwardedPort = {
  localPort: number;
  remotePort: number;
  connections: number;
  error?: string;
};
type Listener = {
  server: Server;
  port: ForwardedPort;
  streams: Map<Socket, () => Promise<void>>;
  cancel: AbortController;
};

function checkPort(value: number, minimum: number) {
  if (!Number.isInteger(value) || value < minimum || value > 65535)
    throw new Error("Invalid TCP port. Use a number from " + minimum + " to 65535.");
}

/** Node owns the local listener. Each accepted socket gets exactly one direct
 * SSH stdio channel, with no shell, configured forwards or separate remote
 * daemon. The parent session controls lifetime, not individual project tabs. */
export class PortForwards {
  readonly #profile: SSHProfile;
  readonly #listeners = new Map<number, Listener>();
  #closed = false;
  private readonly changed: () => void;
  readonly #route?: () => SSHProfile;
  /** The route can lead through a login that is already open. It is asked again for every connection. */
  constructor(profile: SSHProfile, changed: () => void = () => {}, route?: () => SSHProfile) {
    this.#route = route;
    this.changed = changed;
    this.#profile = validateSSHProfile(profile);
  }

  get ports(): ForwardedPort[] {
    return [...this.#listeners.values()]
      .filter((item) => item.server.listening)
      .map(({ port }) => ({ ...port }));
  }

  /** Pin this exact forward. Rebinding the same port pair cannot revive an expired grant. */
  lifetime(localPort: number, remotePort: number) {
    const item = this.#listeners.get(localPort);
    if (item?.server.listening && item.port.remotePort === remotePort) return item.cancel.signal;
  }

  /** Reserve the port by binding the real listener. A separate availability
   * check would race other workspaces and simultaneous project starts. */
  async startAvailable(remotePort: number, exclude: ReadonlySet<number> = new Set()) {
    checkPort(remotePort, 1);
    if (this.#closed) throw new Error("SSH session closed.");
    for (let port = 15000; port <= 19999; port++) {
      if (exclude.has(port) || this.#listeners.has(port)) continue;
      try {
        return await this.start(port, remotePort);
      } catch (error) {
        if (!(error instanceof LocalPortBusy)) throw error;
      }
    }
    throw new LocalPortBusy("No local port available in 15000–19999. Choose a local port.");
  }

  async start(localPort: number, remotePort: number) {
    checkPort(localPort, 1024);
    checkPort(remotePort, 1);
    if (this.#closed) throw new Error("SSH session closed.");
    if (this.#listeners.has(localPort)) throw new LocalPortBusy("This local port is already forwarded.");
    if (this.#listeners.size >= maxListeners) throw new Error("Stop a forward before adding another.");
    const server = createServer({ allowHalfOpen: true });
    const cancel = new AbortController();
    const item: Listener = {
      server,
      port: { localPort, remotePort, connections: 0 },
      streams: new Map(),
      cancel,
    };
    this.#listeners.set(localPort, item);
    server.on("connection", (socket) => this.#accept(item, socket));
    try {
      await new Promise<void>((resolve, reject) => {
        const failed = (error: NodeJS.ErrnoException) => {
          const message = "Local port unavailable. Choose another local port.";
          reject(error.code === "EADDRINUSE" ? new LocalPortBusy(message) : new Error(message));
        };
        server.once("error", failed);
        server.once("close", () => reject(new Error("Port forwarding canceled.")));
        server.listen({ host: loopback, port: localPort, exclusive: true, signal: cancel.signal }, () => {
          server.removeListener("error", failed);
          server.on("error", () => {
            if (this.#listeners.get(localPort) === item) void this.stop(localPort);
          });
          resolve();
        });
      });
      if (cancel.signal.aborted) throw new Error("Port forwarding canceled.");
      this.changed();
      return { ...item.port };
    } catch (error) {
      if (this.#listeners.get(localPort) === item) await this.stop(localPort);
      throw error;
    }
  }

  #accept(item: Listener, socket: Socket) {
    const { port, streams, cancel } = item;
    if (cancel.signal.aborted || socket.remoteAddress !== loopback || streams.size >= maxConnections) {
      socket.destroy();
      return;
    }
    const profile = this.#route?.() ?? this.#profile;
    const { HOME, SSH_AUTH_SOCK } = process.env;
    const child = spawn(
      "/usr/bin/ssh",
      ["-T", "-W", loopback + ":" + port.remotePort, ...sshDestination(profile)],
      {
        shell: false,
        cwd: "/",
        stdio: "pipe",
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK },
      },
    );
    const closed = Promise.withResolvers<void>();
    let closing = false;
    let force: NodeJS.Timeout | undefined;
    const finish = () => {
      if (!closing) {
        closing = true;
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
          force = setTimeout(() => child.kill("SIGKILL"), 1000);
          force.unref();
        }
      }
      return closed.promise;
    };
    const failed = () => {
      if (!closing && !cancel.signal.aborted) port.error = channelFailure;
      socket.destroy();
      void finish();
    };
    streams.set(socket, () => {
      socket.destroy();
      return finish();
    });
    port.connections = streams.size;
    // Only an answer proves that the service is back. A page that keeps retrying must not flip the state.
    child.stdout.once("data", () => {
      if (!port.error) return;
      delete port.error;
      this.changed();
    });
    child.stderr.resume(); // SSH diagnostics may contain private host and key details.
    child.on("error", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    child.stderr.on("error", failed);
    socket.on("error", () => socket.destroy());
    socket.on("close", finish);
    child.once("close", (code) => {
      if (force) clearTimeout(force);
      if (code !== 0 && !cancel.signal.aborted && (!closing || code !== null)) port.error = channelFailure;
      if (code !== 0) socket.destroy();
      else socket.destroySoon();
      streams.delete(socket);
      port.connections = streams.size;
      closed.resolve();
      if (!cancel.signal.aborted) this.changed();
    });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
    this.changed();
  }

  async stop(localPort: number) {
    const item = this.#listeners.get(localPort);
    if (!item) return false;
    this.#listeners.delete(localPort);
    item.cancel.abort();
    await Promise.all([...item.streams.values()].map((close) => close()));
    if (!this.#closed) this.changed();
    return true;
  }

  async close() {
    this.#closed = true;
    await Promise.all([...this.#listeners.keys()].map((local) => this.stop(local)));
  }
}
