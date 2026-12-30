import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  PortForwards,
  SSHConnection,
  validateSSHProfile,
  type SSHProfile,
  type RemoteWorkspace,
  type WorkspaceParams,
} from "@jetanvil/controller";
import type { ViewState } from "./protocol.ts";
import type { LoginTerminal } from "./login-terminal.ts";

export function profile(text: string, configFile?: string, jumpHosts?: unknown): SSHProfile {
  const parts = text.trim().split(":");
  const host = parts[0]!;
  if (parts.length > 2 || (parts.length === 2 && !/^[0-9]{1,5}$/.test(parts[1]!)))
    throw new Error("Enter an OpenSSH alias or [user@]host[:port].");
  const target = validateSSHProfile({
    host,
    ...(parts.length === 2 ? { port: Number(parts[1]) } : {}),
    ...(configFile ? { configFile } : {}),
  });
  const key = endpoint(target);
  if (jumpHosts === undefined) return target;
  if (!jumpHosts || typeof jumpHosts !== "object" || Array.isArray(jumpHosts))
    throw Error("Check jetanvil.ssh.jumpHosts in User Settings.");
  if (!Object.hasOwn(jumpHosts, key)) return target;
  const jumpHost = (jumpHosts as Record<string, unknown>)[key];
  if (typeof jumpHost !== "string" || jumpHost === key)
    throw Error("Select a different jump host in User Settings.");
  return validateSSHProfile({ ...target, jumpHost });
}
export function endpoint(p: SSHProfile) {
  return p.host + (p.port ? ":" + p.port : "");
}

/** Only a validated endpoint may be used as an input default or shown in the Webview. */
export function rememberedEndpoint(value: unknown) {
  if (typeof value !== "string") return;
  try {
    return endpoint(profile(value));
  } catch {
    return undefined;
  }
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** A URI is only used locally for namespacing. Send neither the user's path,
 * raw YAML, comments, package inventory, nor any generated engine. */
export function workspaceParams(uri: string, state: ViewState, write: boolean): WorkspaceParams {
  const { preview, environment, project, source } = state;
  if (
    !uri ||
    !preview ||
    source.kind !== "runner" ||
    !source.sshHost ||
    project !== preview.plan.project ||
    environment !== preview.plan.environment ||
    preview.report?.deviceId !== source.deviceId
  )
    throw new Error("Inspect the SSH device before opening its workspace.");
  const projectKey = digest(JSON.stringify([uri, project, source.deviceId])).slice(0, 32);
  const config =
    JSON.stringify({ version: 1, project, environment, configuration: preview.plan.configuration }, null, 2) +
    "\n";
  return { projectKey, environment, sha256: digest(config), ...(write ? { config } : {}) };
}

export class RemoteSession {
  private connection?: SSHConnection;
  forwards?: PortForwards;
  private host?: string;
  private scope?: string;
  get checkpointScope() {
    return this.connected ? this.scope : undefined;
  }
  private remote?: RemoteWorkspace;
  error?: string;

  constructor(
    private readonly dist: string,
    private readonly lost: () => void,
    private readonly portsChanged?: () => void,
    private readonly login?: Pick<LoginTerminal, "open" | "close" | "active">,
  ) {}

  get client() {
    return this.connection?.connected ? this.connection : undefined;
  }
  get label() {
    return this.host;
  }
  get connected() {
    return !!this.client;
  }

  openTerminal() {
    const client = this.client;
    if (client && this.host) this.login?.open(client.route, this.host);
  }

  async connect(input: SSHProfile, signal: AbortSignal) {
    const settings = validateSSHProfile(input);
    await this.close();
    signal.throwIfAborted();
    this.host = endpoint(settings);
    this.scope = digest(JSON.stringify([this.host, settings.configFile ?? "", settings.jumpHost ?? ""]));
    const client = new SSHConnection(join(this.dist, "runner"), settings, (reason) => {
      if (this.connection !== client) return;
      this.connection = undefined;
      this.host = undefined;
      this.login?.close();
      this.remote = undefined;
      void this.forwards?.close();
      this.forwards = undefined;
      this.error = reason + " Check the workspace after reconnecting. No operation was retried.";
      this.lost();
    });
    this.connection = client;
    try {
      await client.connect(signal);
      const devices = await client.discover(signal);
      signal.throwIfAborted();
      if (this.connection !== client || !client.connected)
        throw new Error("Connection closed during discovery.");
      // The next terminals and pages open inside this login. Nothing waits for it.
      client.shareLogin();
      this.forwards = new PortForwards(settings, this.portsChanged, () => client.route);
      return this.labels(devices);
    } catch (error) {
      if (this.connection === client) await this.close();
      throw error;
    }
  }

  labels(devices: NonNullable<ViewState["discovery"]>["devices"]) {
    return devices.map((d) => ({ ...d, label: d.id === "local" ? "SSH host" : "Orin Nano 8GB sample" }));
  }

  async close() {
    const connection = this.connection;
    this.connection = undefined;
    this.host = undefined;
    this.login?.close();
    this.remote = undefined;
    this.error = undefined;
    const forwards = this.forwards;
    this.forwards = undefined;
    await Promise.all([connection?.close(), forwards?.close()]);
  }

  resetWorkspace() {
    this.remote = undefined;
  }

  view(state: ViewState, trusted: boolean, lastHost?: string): NonNullable<ViewState["ssh"]> {
    const connected = this.connected;
    const base = {
      connected,
      host: trusted ? (this.host ?? lastHost) : undefined,
      error: this.error,
      terminal: connected && !!this.login?.active,
    };
    const { source, preview, environment } = state;
    if (
      !connected ||
      !trusted ||
      !preview ||
      state.loading ||
      source.kind !== "runner" ||
      source.sshHost !== this.host ||
      preview.report?.deviceId !== source.deviceId
    )
      return base;
    const workspace = this.remote?.environment === environment ? this.remote : undefined;
    const match = preview.report.environments.find((e) => e.name === environment);
    const workspaceHint = state.dirty
      ? "Save jetanvil.yaml before preparing the remote workspace."
      : !match?.matched && !match?.stagingOnly
        ? "Resolve the device match issues before preparing this environment."
        : !workspace
          ? "Check the remote workspace status before preparing it."
          : undefined;
    return { ...base, workspace, workspaceHint, canPrepare: !workspaceHint };
  }

  async workspace(uri: string, state: ViewState, write: boolean, signal: AbortSignal) {
    const client = this.client;
    if (!client || state.source.kind !== "runner" || state.source.sshHost !== this.host)
      throw new Error("Connect to the inspected SSH host first.");
    this.error = undefined;
    const params = workspaceParams(uri, state, write);
    this.remote = undefined;
    const result = await client.workspace(write ? "workspace.prepare" : "workspace.status", params, signal);
    signal.throwIfAborted();
    if (client !== this.client) throw new Error("SSH session changed. Inspect the device again.");
    this.remote = result;
    return result;
  }
}
