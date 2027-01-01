import { PyPI } from "./pypi.ts";
import {
  planSetup,
  setupImports,
  setupTarget,
  fetchResult,
  importFailure,
  type PythonSetupPlan,
  type PythonSetupProgress,
} from "./python-setup.ts";
import { deviceRuntime, type DeviceRuntime, type DeviceRuntimeRequest } from "./device-runtime.ts";
import { headlessDiagnostics, webProbeRequest, webProbeResult, type WebProbeRequest } from "./web-probe.ts";
import { rosInstall, type RosInstallRequest } from "./ros-install.ts";
import type { ProjectBuildPlan } from "@jetanvil/core";
import { executeTargetBuild } from "./target-build.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { deflateSync } from "node:zlib";
import {
  artifactMethods,
  artifactResult,
  ArtifactRejected,
  manifest,
  maxChunk,
  maxFile,
  token,
  type Artifact,
  type ArtifactRole,
} from "./artifacts.ts";
import {
  destination,
  filePath,
  inspection,
  projectMethods,
  transferProject,
  type ProjectMethod,
  type ProjectOperation,
  type ProjectTarget,
  type ProjectInspection,
} from "./project.ts";
import {
  remoteFileMethods,
  remoteFileTarget,
  listRemoteFiles,
  readCurrentText,
  transferRemoteFile,
  type RemoteFileMethod,
  type RemoteFileTarget,
  type RemoteFileProgress,
  type RemoteFileRequest,
} from "./remote-files.ts";
import {
  comparisonResult,
  deleteResult,
  deploymentBinding,
  historyResult,
  releaseActions,
  releaseMethods,
  releaseSelection,
  stableResult,
  verifiedRelease,
  type ProjectHistory,
  type ReleaseAction,
  type ReleaseMethod,
  type ReleaseSelection,
} from "./releases.ts";
import {
  uninstallMethods,
  uninstallPreview,
  uninstallRequest,
  uninstallResult,
  type ProjectUninstallMethod,
  type ProjectUninstallPlan,
  type ProjectUninstallRequest,
  type ProjectUninstallResult,
} from "./project-uninstall.ts";
import {
  recoveryMethods,
  recoveryRequest,
  recoveryResult,
  type RecoveryMethod,
  type WorkspaceMember,
} from "./workspace-recovery.ts";
import {
  debugMethods,
  processMethods,
  startRemoteProcess,
  libraryIssue,
  validateProcessRequest,
  type ProcessMethod,
  type ProcessRequest,
  type RemoteProcessRequest,
  type RemoteProcess,
} from "./process.ts";
import {
  debugpyMethods,
  debugpyStatus,
  startRemoteDebug,
  validateDebugRequest,
  type DebugpyStatus,
  type RemoteDebug,
} from "./debug.ts";
import {
  serviceMethods,
  serviceTarget,
  serviceControl,
  serviceInstall,
  serviceSelection,
  serviceStatusResult,
  serviceLogsResult,
  type ServiceMethod,
  type ServiceInstall,
  type ServiceControl,
  type ServiceSelection,
} from "./services.ts";
import { managerMethods, managerControl, managerStatus, type ManagerControl } from "./user-manager.ts";
import {
  environmentRequest,
  environmentResolution,
  environmentResult,
  type PythonEnvironmentRequest,
} from "./python-environment.ts";
import { deviceSample, type DeviceMonitor } from "./telemetry.ts";
import {
  aptRequest,
  aptResult,
  type AptApproval,
  type AptMethod,
  type AptRequest,
  type AptInstall,
} from "./apt.ts";
import type { DeviceCandidate } from "./runner.ts";
import { engineJob, type EngineRequest } from "./engine.ts";
import { deploymentJob, type DeploymentRequest } from "./deployment.ts";
import {
  fields,
  runJob,
  jobMethods,
  type JobKind,
  type JobLog,
  type JobMethod,
  type Request,
} from "./jobs.ts";
import { streamVideo, type VideoFrame, type VideoRequest } from "./video.ts";
import { SharedLogin } from "./shared-login.ts";

export type SSHProfile = {
  host: string;
  port?: number;
  configFile?: string;
  jumpHost?: string;
  /** The socket of an existing login to the same host. Only SharedLogin creates it. */
  controlPath?: string;
};
export type WorkspaceParams = { projectKey: string; environment: string; sha256: string; config?: string };
export type RemoteWorkspace = {
  path: string;
  environment: string;
  state: "missing" | "stale" | "ready";
  sha256?: string;
  changed: boolean;
};

type WorkspaceMethod = "workspace.status" | "workspace.prepare";
type EnvironmentMethod = "environment.inspect" | "environment.install" | "environment.resolve";
type DebugpyMethod = (typeof debugpyMethods)[number];
type Method =
  | WorkspaceMethod
  | RecoveryMethod
  | EnvironmentMethod
  | "environment.prepare"
  | AptMethod
  | ProjectMethod
  | RemoteFileMethod
  | ReleaseMethod
  | ReleaseAction
  | ProjectUninstallMethod
  | ServiceMethod
  | (typeof managerMethods)[number]
  | ProcessMethod
  | DebugpyMethod
  | "initialize"
  | "device.discover"
  | "device.inspect"
  | "device.sample"
  | "device.headless"
  | "device.runtime"
  | "web.probe"
  | "project.inspect"
  | "project.libraries"
  | (typeof artifactMethods)[number]
  | JobMethod;
const required = [
  "device.discover",
  "device.inspect",
  "workspace.status",
  "workspace.prepare",
  ...artifactMethods,
  ...jobMethods,
];
const outgoingLimit = 512 * 1024;
const incomingLimit = 8 * 1024 * 1024;
const rpcReasons: Record<number, string> = {
  [-32004]: "Remote workspace is inaccessible or unsafe. Check its ownership and permissions.",
  [-32005]:
    "Remote artifact verification or storage failed. Check workspace status and storage, then preview again.",
  [-32006]: "Remote filesystem needs hard links and /proc/self/fd for artifact staging.",
  [-32007]: "Remote engine job rejected. Check the workspace, artifacts and engine source.",
  [-32008]: "TensorRT trtexec is unavailable on the remote device. Check the native installation.",
  [-32009]: "Remote deployment rejected. Check the active workspace, engine and application.",
  [-32010]: "Unsupported native application or runtime. Check the Jetson target and application interface.",
  [-32011]: "Remote image upload rejected. Check the RGB frame and its SHA-256 digest.",
  [-32012]: "Remote video request rejected. Check the deployment, input and video run.",
  [-32013]: "Unsafe deployment directory or ownership conflict. Choose a dedicated project directory.",
  [-32014]:
    "Remote project verification or storage failed. The active release is uncertain. Check permissions and free space, then preview again before retrying.",
  [-32015]:
    "Remote project is busy or changed. Refresh deployment history or preview again before deploying.",
  [-32016]: "Remote release is missing or has changed. Preview the project again before starting.",
  [-32017]: "A remote process is already running for this project and environment.",
  [-32018]: "Remote process rejected. Check the runtime entry, PTY and launch settings.",
  [-32019]:
    "Cannot verify the remote release or read its application lock. Check permissions and /proc/locks.",
  [-32020]: "Python environment support is unavailable. Check python3-venv and pip on the device.",
  [-32021]:
    "Python dependency installation failed. Check package versions, wheel availability, locked hashes and storage.",
  [-32022]: "Python environment is missing or has changed. Check the installation and directory permissions.",
  [-32023]: "Python environment is busy. Wait for installation to finish and check running sessions.",
  [-32024]:
    "Python lock requires a different interpreter version or platform. Check the selected lock and SSH host.",
  [-32071]: "Not enough free space to prepare the Python environment.",
  [-32072]: "A Python import check failed or timed out. Review the environment before starting.",
  [-32074]: "The service requires compatible native libraries on the device.",
  [-32073]: "This project has a background service. Review it and deploy separately.",
  [-32025]: "Remote release is missing, modified or ineligible for rollback. Refresh deployment history.",
  [-32026]: "The systemd user manager is unavailable. Check the SSH account and user bus.",
  [-32027]:
    "The service changed or belongs to another deployment. Check the original deployment directory and refresh.",
  [-32028]: "The service is busy or cannot perform this action in its current state. Refresh its status.",
  [-32029]: "The systemd service operation failed. Check the service status and logs.",
  [-32030]: "Service logs are unavailable. Check the service installation and log directory.",
  [-32031]:
    "Could not enable lingering for the SSH account. Ask the host administrator to review the user manager policy.",
  [-32032]:
    "Service dependency is unavailable, invalid or cyclic. Verify the installed services and refresh.",
  [-32033]: "Remove dependent services before removing this service or its health checks.",
  [-32061]: "Cannot change the temporary user manager. Refresh the session and check active services.",
  [-32034]: "Remote file unavailable, unsafe or changed.",
  [-32035]: "This file already exists. Choose a different name.",
  [-32036]: "Invalid or incomplete transfer, or digest mismatch.",
  [-32037]: "Directory exceeds 2000 entries.",
  [-32040]: "ROS 2 distribution unavailable. Check the device installation under /opt/ros.",
  [-32041]: "ROS 2 overlay missing or invalid. Deploy a merged install with an ament package index.",
  [-32042]: "ROS 2 provider release unavailable or changed. Verify the provider deployment.",
  [-32050]: "APT is unavailable. Check the package tools and indexes on the SSH host.",
  [-32051]: "APT plan changed or is blocked. Check all projects and review the plan again.",
  [-32052]: "APT installation requires root or non-interactive sudo permission on the SSH host.",
  [-32053]: "APT installation or verification failed. Inspect the host before retrying.",
  [-32054]: "APT is busy. Wait for other package operations to finish and check again.",
  [-32055]: "debugpy is unavailable. Check or install debugpy in Remote processes.",
  [-32056]: "LLVM debugger unavailable. Install lldb-dap or lldb-vscode on the SSH host.",
  [-32057]: "The debug adapter could not start or its channel was interrupted.",
  [-32058]:
    "Workspace preflight failed. No changes were made. Check service definitions, releases and Python locks.",
  [-32059]: "Workspace rollback failed. The previous deployments and service states were restored.",
  [-32060]:
    "Workspace recovery is unconfirmed. Inspect each release and service before taking further action.",
  [-32062]:
    "Missing or invalid offline wheel. Check ~/.jetanvil/wheels/debugpy-1.8.20-py2.py3-none-any.whl on the SSH host.",
  [-32063]:
    "Could not download or verify debugpy from PyPI. Check the SSH host network or use an offline wheel.",
  [-32064]:
    "Could not store, verify or load private debugpy. Check the SSH home directory and Python interpreter.",
  [-32065]:
    "Project link unavailable. Check ~/JetAnvil permissions or choose another name in Release Settings → Set Project Link Name. Existing files are never overwritten.",
  [-32066]:
    "Release protected or deployment metadata conflict. Refresh deployment history and check the current release, stable markers and installed services.",
  [-32067]: "Text comparison unavailable. Choose a changed UTF-8 text file up to 256 KiB per version.",
  [-32068]: "Project uninstall blocked. Check active sessions, installed services and directory ownership.",
  [-32069]: "The remote project changed. Preview the uninstall again.",
  [-32070]:
    "Project uninstall was incomplete. Check the device for .uninstall- staging directories before retrying.",
};
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const label = (v: unknown): v is string =>
  typeof v === "string" && !!v.trim() && v.length <= 512 && !/[\x00-\x1f\x7f]/.test(v);
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

const sshHost = (host: unknown): host is string =>
  label(host) && /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(host);

/** OpenSSH adds 17 characters while it creates the socket, and the system allows 107 in total. */
export const controlPath = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 85 && /^\/[A-Za-z0-9_./-]+$/.test(value);

export function validateSSHProfile(input: unknown): SSHProfile {
  if (
    !object(input) ||
    Object.keys(input).some((k) => !["host", "port", "configFile", "jumpHost", "controlPath"].includes(k))
  )
    throw new Error("Invalid SSH profile.");
  const { host, port, configFile, jumpHost } = input;
  if (input.controlPath !== undefined && !controlPath(input.controlPath))
    throw new Error("Invalid SSH control socket.");
  if (!sshHost(host)) throw new Error("Use a simple SSH alias, hostname, IPv4 address or user@host.");
  if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535))
    throw new Error("SSH port must be between 1 and 65535.");
  if (
    configFile !== undefined &&
    (typeof configFile !== "string" || !isAbsolute(configFile) || /[\x00-\x1f\x7f]/.test(configFile))
  )
    throw new Error("Use an absolute path to a trusted OpenSSH config file.");
  if (jumpHost !== undefined) {
    if (!sshHost(jumpHost) || /(?:^|@)none$/i.test(jumpHost))
      throw new Error(
        "Use a single SSH jump host alias, hostname, IPv4 address or user@host without a port.",
      );
    // OpenSSH interpolates -F into its implicit proxy shell command for -J.
    // Direct connections pass the path as an argv element and can still use spaces.
    if (configFile !== undefined && !/^[a-zA-Z0-9_./+-]+$/.test(configFile))
      throw new Error("Jump hosts require an SSH config path without spaces or shell metacharacters.");
  }
  return {
    host,
    ...(jumpHost === undefined ? {} : { jumpHost }),
    ...(port === undefined ? {} : { port }),
    ...(configFile === undefined ? {} : { configFile }),
    ...(input.controlPath === undefined ? {} : { controlPath: input.controlPath }),
  };
}

const sshOptions = [
  "BatchMode=yes",
  "PreferredAuthentications=publickey",
  "PasswordAuthentication=no",
  "KbdInteractiveAuthentication=no",
  "StrictHostKeyChecking=yes",
  "NoHostAuthenticationForLocalhost=no",
  "VerifyHostKeyDNS=no",
  "UpdateHostKeys=no",
  "ForwardAgent=no",
  "ForwardX11=no",
  "Tunnel=no",
  "ClearAllForwardings=yes",
  "AddKeysToAgent=no",
  "PermitLocalCommand=no",
  "ProxyCommand=none",
  "RemoteCommand=none",
  "EscapeChar=none",
  "StdinNull=no",
  "ControlMaster=no",
  "ControlPath=none",
  "ControlPersist=no",
  "ForkAfterAuthentication=no",
  "ConnectTimeout=10",
  "ConnectionAttempts=1",
  "ServerAliveInterval=15",
  "ServerAliveCountMax=2",
  "LogLevel=ERROR",
];

/** Runner and forwarded streams must use the same validated, explicitly selected route. */
export function sshDestination(profile: SSHProfile) {
  return [
    // OpenSSH refuses -J after ProxyCommand. Keep the default block for implicit config proxies.
    ...(profile.jumpHost ? ["-J", profile.jumpHost] : []),
    // The first value of an option wins. Without the socket OpenSSH logs in by itself.
    ...(profile.controlPath ? ["-o", "ControlPath=" + profile.controlPath] : []),
    ...sshOptions.flatMap((option) => ["-o", option]),
    ...(profile.configFile ? ["-F", profile.configFile] : []),
    ...(profile.port ? ["-p", String(profile.port)] : []),
    "--",
    profile.host,
  ];
}

function frame(value: unknown) {
  const line = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(line) > outgoingLimit) throw new Error("SSH Runner request exceeds 512 KiB.");
  return line;
}

/** Detect a redirected SSH alias or a reboot before a worker can receive sources or install files. */
export function workerCommand(source: string, target: string | undefined) {
  if (!digest(target)) throw Error("Cannot verify the SSH worker target. Reconnect to the device.");
  const preamble = `import os, hashlib
from pathlib import Path
root = os.stat("/")
identity = Path("/proc/sys/kernel/random/boot_id").read_bytes()
identity += f":{os.geteuid()}:{root.st_dev}:{root.st_ino}".encode()
if hashlib.sha256(identity).hexdigest() != "${target}":
    print('{"error":"SSH target changed. Reconnect to the device."}', flush=True)
    raise SystemExit(1)
`;
  return "/usr/bin/python3 -I -B -S -u -c '" + (preamble + source).replaceAll("'", "'\"'\"'") + "'";
}

function launch(directory: string, profile: SSHProfile) {
  if (process.platform !== "linux") throw new Error("SSH connections require a Linux workspace host.");
  const read = (name: string) => readFileSync(join(directory, name), "utf8");
  let source: string, bundle: string;
  try {
    source = read("bootstrap.py");
    const program = frame({
      runner: read("runner.py"),
      catalog: JSON.parse(read("catalog.json")),
      sample: JSON.parse(read("orin-sample.json")),
    });
    // Every terminal and debugger sends this again. On a slow route its size decides how soon they open.
    bundle = deflateSync(program).toString("base64") + "\n";
  } catch {
    throw new Error("Cannot load the bundled SSH Runner. Check the extension installation.");
  }
  // OpenSSH sends one fixed command to the remote login shell. User values,
  // project contents and RPC parameters never appear in that command.
  const command = "/usr/bin/python3 -I -B -S -u -c '" + source.replaceAll("'", "'\"'\"'") + "'";
  const args = ["-T", ...sshDestination(profile), command];
  const { HOME, SSH_AUTH_SOCK } = process.env;
  const child = spawn("/usr/bin/ssh", args, {
    cwd: directory,
    detached: true,
    shell: false,
    stdio: "pipe",
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C.UTF-8", HOME, SSH_AUTH_SOCK },
  });
  return { child, bundle };
}

// Do not forward raw SSH or Python stderr. It can reveal local paths and identities.
function disconnectReason(stderr: string, code: number | null) {
  if (/host key verification failed|host identification has changed|no .* host key is known/i.test(stderr))
    return "SSH host key verification failed. Verify the host fingerprint and known_hosts entry.";
  if (
    /permission denied|authentication failed|too many authentication failures|no supported authentication/i.test(
      stderr,
    )
  )
    return "SSH public key authentication failed. Check the user, key and SSH agent.";
  if (/could not resolve hostname/i.test(stderr))
    return "Cannot resolve the SSH host. Check the hostname or SSH alias.";
  if (/timed out/i.test(stderr)) return "SSH connection timed out.";
  if (/connection refused|no route to host|network is unreachable/i.test(stderr))
    return "SSH host is unreachable. Check the address, port and SSH service.";
  if (/configuration file|bad configuration option|bad owner or permissions/i.test(stderr))
    return "Cannot read the SSH configuration. Check the file and its permissions.";
  if (code === 127 || /python3|traceback|invalid jetanvil runner bundle/i.test(stderr))
    return "Remote Runner failed to start. Check /usr/bin/python3 (Python 3.10 or newer).";
  return "SSH connection closed unexpectedly.";
}

function handshake(value: unknown) {
  if (!object(value) || value.protocolVersion !== 1 || !label(value.runnerVersion))
    throw new Error("Incompatible SSH Runner handshake. Expected protocol version 1.");
  const methods = value.capabilities;
  if (
    !Array.isArray(methods) ||
    !methods.every(label) ||
    !required.every((method) => methods.includes(method))
  )
    throw new Error(
      "SSH Runner lacks required device, workspace, artifact, engine, deployment or video methods.",
    );
  return {
    workerTarget: digest(value.workerTarget) ? value.workerTarget : undefined,
    projects: projectMethods.every((method) => methods.includes(method)),
    files: remoteFileMethods.every((method) => methods.includes(method)),
    manager: managerMethods.every((method) => methods.includes(method)),
    services: serviceMethods.every((method) => methods.includes(method)),
    recovery: recoveryMethods.every((method) => methods.includes(method)),
    uninstall: uninstallMethods.every((method) => methods.includes(method)),
    releases: new Set([...releaseMethods, ...releaseActions].filter((method) => methods.includes(method))),
    inspection: methods.includes("project.inspect"),
    libraries: methods.includes("project.libraries"),
    monitoring: methods.includes("device.sample"),
    web: methods.includes("web.probe") && methods.includes("device.headless"),
    runtime: methods.includes("device.runtime"),
    environments: methods.includes("environment.inspect") && methods.includes("environment.install"),
    apt: methods.includes("apt.inspect") && methods.includes("apt.install"),
    setup: methods.includes("environment.prepare"),
    pythonLocks: methods.includes("environment.resolve"),
    processes: processMethods.every((method) => methods.includes(method)),
    dashboard: methods.includes("process.dashboard"),
    debug: debugMethods.every((method) => methods.includes(method)),
    debugpy: new Set(debugpyMethods.filter((method) => methods.includes(method))),
  };
}

function candidates(value: unknown): DeviceCandidate[] {
  if (!object(value) || !Array.isArray(value.devices) || value.devices.length > 2)
    throw new Error("Invalid SSH Runner device list.");
  const devices: DeviceCandidate[] = [];
  for (const item of value.devices) {
    if (!object(item)) throw new Error("Invalid SSH Runner device.");
    const { id, label: name, architecture, model } = item;
    if (
      (id !== "local" && id !== "orin-sample") ||
      devices.some((d) => d.id === id) ||
      !label(name) ||
      !label(architecture) ||
      (model !== undefined && !label(model))
    )
      throw new Error("Invalid SSH Runner device.");
    devices.push({ id, label: name, architecture, ...(model === undefined ? {} : { model }) });
  }
  if (!devices.some((d) => d.id === "local")) throw new Error("SSH Runner omitted the remote host.");
  return devices;
}

function workspaceParams(method: WorkspaceMethod, params: WorkspaceParams) {
  if (!object(params) || !["workspace.status", "workspace.prepare"].includes(method))
    throw new Error("Invalid remote workspace request.");
  const { projectKey, environment, sha256, config } = params;
  if (
    typeof projectKey !== "string" ||
    !/^[a-f0-9]{32}$/.test(projectKey) ||
    typeof environment !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(environment) ||
    !digest(sha256)
  )
    throw new Error("Invalid remote workspace identity or digest.");
  if (method === "workspace.status") {
    if (config !== undefined) throw new Error("Workspace status cannot send configuration contents.");
    return { projectKey, environment, sha256 };
  }
  if (
    typeof config !== "string" ||
    !config.length ||
    createHash("sha256").update(config).digest("hex") !== sha256
  )
    throw new Error("Workspace configuration does not match its SHA-256 digest.");
  return { projectKey, environment, sha256, config };
}

function workspaceResult(
  method: WorkspaceMethod,
  request: WorkspaceParams,
  result: unknown,
): RemoteWorkspace {
  if (!object(result)) throw new Error("Invalid SSH Runner workspace result.");
  const { path, environment, state, sha256, changed } = result;
  if (
    environment !== request.environment ||
    path !== "~/.jetanvil/workspaces/" + request.projectKey + "/" + environment ||
    (state !== "ready" && state !== "stale" && state !== "missing") ||
    typeof changed !== "boolean" ||
    (sha256 !== undefined && !digest(sha256)) ||
    (method === "workspace.prepare" ? state !== "ready" : changed) ||
    (state === "ready" && sha256 !== request.sha256) ||
    (state === "missing" && sha256 !== undefined)
  )
    throw new Error("Unexpected SSH Runner workspace identity, state or digest.");
  return { path, environment, state, changed, ...(sha256 === undefined ? {} : { sha256 }) };
}

type Pending = {
  method: Method;
  id: number;
  line: string;
  accept: (result: unknown) => void;
  reject: (reason: Error) => void;
  cleanup: () => void;
};

/** A write may have committed by the time its SSH channel closes. Never replay blindly. */
function interruptedWrite(method: Method | undefined, job: JobKind | "project" | undefined) {
  if (method === "files.commit")
    return "File transfer state is unknown. Check the destination before retrying.";
  if (method === "session.control")
    return "SSH user session state is unknown. Refresh Compare Projects before retrying.";
  if (method === "service.install" || method === "service.control")
    return "Remote service state is unknown. Refresh the service status before retrying.";
  if (method === "environment.prepare")
    return "Python setup was interrupted. Preview again to recheck completed downloads and the environment.";
  if (method === "environment.install")
    return "Remote Python environment state is unknown. Inspect it before retrying.";
  if (method === "debugpy.install")
    return "Remote debugpy installation state is unknown. Check debugpy before retrying.";
  if (method === "apt.install") return "Remote APT state is unknown. Inspect the host before retrying.";
  if (method === "workspace.rollback")
    return "Workspace rollback state is unknown. Inspect all releases and services before retrying.";
  if (method === "project.uninstall")
    return "Project uninstall state is unknown. Inspect the device and preview again before retrying.";
  if (method === "project.rollback")
    return "Active release is unknown. Refresh deployment history before retrying.";
  if (method === "project.stable" || method === "project.delete")
    return "Release update status is unknown. Refresh deployment history before retrying.";
  if (job && (job !== "project" || method === "project.commit"))
    return "Remote " + job + " state is unknown. Check the workspace before retrying.";
  if (method === "workspace.prepare" || method === "artifact.commit" || method === "project.commit")
    return "Remote workspace state is unknown. Check its status before retrying.";
}

function canceled() {
  return new DOMException("SSH operation canceled.", "AbortError");
}

/** One authenticated channel, ordered requests and no implicit reconnection.
 * Interrupted requests must either drain their reply or close the channel. */
export class SSHConnection {
  readonly #directory: string;
  readonly #profile: SSHProfile;
  readonly #onClose?: (reason: string) => void;
  readonly #closed = Promise.withResolvers<void>();
  readonly #disconnected = new AbortController();
  #state: "new" | "connecting" | "open" | "closing" | "closed" = "new";
  #child?: ChildProcessWithoutNullStreams;
  #stderr = "";
  #error?: Error;
  #forceTimer?: NodeJS.Timeout;
  #next = 1;
  #queue: Pending[] = [];
  #active?: Pending;
  #chunks: Buffer[] = [];
  #bytes = 0;
  #job?: JobKind | "project";
  #projects = false;
  #files = false;
  #releases = new Set<ReleaseMethod | ReleaseAction>();
  #manager = false;
  #services = false;
  #recovery = false;
  #uninstall = false;
  #uninstallPlans = new WeakMap<
    ProjectUninstallPlan,
    { request: ProjectUninstallRequest; snapshot: ProjectUninstallPlan }
  >();
  #inspection = false;
  #libraries = false;
  #monitoring = false;
  #web = false;
  #runtime = false;
  #environments = false;
  #apt = false;
  #aptApproval?: AptApproval;
  #setup = false;
  readonly #setupPlans = new WeakMap<PythonSetupPlan, PythonSetupPlan>();
  #pythonLocks = false;
  #monitor?: DeviceMonitor;
  #processes = false;
  #dashboard = false;
  #debug = false;
  #debugpy = new Set<DebugpyMethod>();
  #graceful = false;
  readonly #sessions = new Map<string, () => Promise<void>>();
  #login?: SharedLogin;

  constructor(runnerDirectory: string, profile: SSHProfile, onClose?: (message: string) => void) {
    if (!isAbsolute(runnerDirectory) || runnerDirectory.includes("\0"))
      throw new Error("Expected an absolute path to the bundled Runner.");
    this.#directory = runnerDirectory;
    this.#profile = validateSSHProfile(profile);
    this.#onClose = onClose;
  }

  get connected() {
    return this.#state === "open" && !this.#error;
  }

  /** Scope recovery to the same SSH destination, even after a reboot. This alone is not
   * evidence of publication. Require the exact release and binding on that login too.
   * Live auxiliary connections still have to match the primary worker's current boot. */
  get setupTargetId(): string | undefined {
    if (!this.connected || !this.#workerTarget) return;
    const { host, port, configFile, jumpHost } = this.#profile;
    return createHash("sha256")
      .update(JSON.stringify([host, port, configFile, jumpHost]))
      .digest("hex");
  }

  /** Give terminals, pages and debuggers one login of their own. Deployments and file transfers never share
   * it, because a large upload would hold up every key press. */
  shareLogin() {
    if (this.connected) this.#login ??= new SharedLogin(this.#profile);
  }

  /** The way to this device for one more small channel. */
  get route(): SSHProfile {
    const socket = this.#login?.path;
    return socket ? { ...this.#profile, controlPath: socket } : this.#profile;
  }

  async connect(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw canceled();
    if (this.#state !== "new") throw new Error("This SSH connection has already been used.");
    const { child, bundle } = launch(this.#directory, this.#profile);
    this.#child = child;
    this.#state = "connecting";
    child.on("error", () => this.#fail(new Error("Cannot start OpenSSH. Check /usr/bin/ssh.")));
    child.once("close", (code) => this.#finish(code));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-8192);
    });
    child.stdout.on("data", (chunk: Buffer) => this.#read(chunk));
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.on("error", () => this.#fail(new Error(disconnectReason(this.#stderr, child.exitCode))));
    child.stdin.write(bundle);
    const capabilities = await this.#request("initialize", { protocolVersion: 1 }, handshake, signal);
    this.#workerTarget = capabilities.workerTarget;
    this.#projects = capabilities.projects;
    this.#files = capabilities.files;
    this.#manager = capabilities.manager;
    this.#services = capabilities.services;
    this.#recovery = capabilities.recovery;
    this.#uninstall = capabilities.uninstall;
    this.#releases = capabilities.releases;
    this.#inspection = capabilities.inspection;
    this.#libraries = capabilities.libraries;
    this.#monitoring = capabilities.monitoring;
    this.#web = capabilities.web;
    this.#runtime = capabilities.runtime;
    this.#environments = capabilities.environments;
    this.#apt = capabilities.apt;
    this.#setup = capabilities.setup;
    this.#pythonLocks = capabilities.pythonLocks;
    this.#processes = capabilities.projects && capabilities.processes;
    this.#dashboard = capabilities.dashboard;
    this.#debug = capabilities.projects && capabilities.debug;
    this.#debugpy = capabilities.debugpy;
    if (this.#error || child.exitCode !== null)
      throw this.#error ?? new Error("SSH Runner closed during initialization.");
    this.#state = "open";
  }

  async discover(signal?: AbortSignal): Promise<DeviceCandidate[]> {
    return this.#request("device.discover", {}, candidates, signal);
  }

  async inspect(deviceId: string, signal?: AbortSignal): Promise<unknown> {
    if (deviceId !== "local" && deviceId !== "orin-sample") throw new Error("Unknown SSH Runner device.");
    return this.#request(
      "device.inspect",
      { deviceId },
      (result) => {
        if (!object(result) || result.deviceId !== deviceId)
          throw new Error("SSH Runner returned the wrong device.");
        return result;
      },
      signal,
    );
  }

  async inspectHeadless(signal?: AbortSignal) {
    if (!this.#web) throw Error("SSH Runner lacks headless diagnostics.");
    const result = await this.#request("device.headless", {}, headlessDiagnostics, signal);
    if (signal?.aborted) throw canceled();
    return result;
  }

  /** What a program finds on this device. An import can take seconds, so a separate channel keeps the
   * connection free and lets the caller stop waiting. */
  async inspectRuntime(input: DeviceRuntimeRequest, signal?: AbortSignal) {
    if (!this.#runtime) throw Error("SSH Runner lacks the runtime query.");
    if (!input.imports.length) {
      const result = await this.#request("device.runtime", input, (value) => deviceRuntime(value, input));
      if (signal?.aborted) throw canceled();
      return result;
    }
    const { channel, lifetime, dispose } = this.#session("device-runtime", signal);
    try {
      await channel.connect(lifetime);
      return await channel.#request(
        "device.runtime",
        input,
        (value) => deviceRuntime(value, input),
        lifetime,
      );
    } finally {
      await dispose();
    }
  }

  async probeWebApp(input: WebProbeRequest, signal?: AbortSignal) {
    if (!this.#web) throw Error("SSH Runner lacks Web application probes.");
    const params = webProbeRequest(input);
    const result = await this.#request("web.probe", params, (value) => webProbeResult(value, params), signal);
    if (signal?.aborted) throw canceled();
    return result;
  }

  /** Keep the CPU counter baseline on a dedicated Runner across samples. The
   * control channel stays free for deployments, and aborting a sensor read
   * can never interrupt a terminal or cancel a project transaction. */
  async openMonitor(signal?: AbortSignal): Promise<DeviceMonitor> {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#monitoring) throw new Error("SSH Runner lacks device monitoring support.");
    if (signal?.aborted) throw canceled();
    if (this.#monitor) throw new Error("A device monitor is already active.");

    const lifetime = new AbortController();
    const channel = new SSHConnection(this.#directory, this.route, () => void close());
    let pending = false;
    let closing: Promise<void> | undefined;
    const close = () => {
      if (!closing) {
        signal?.removeEventListener("abort", close);
        lifetime.abort();
        closing = channel.close().finally(() => {
          this.#monitor = undefined;
        });
      }
      return closing;
    };
    const monitor: DeviceMonitor = {
      close,
      sample: async () => {
        if (closing) throw new Error("Device monitor is closed.");
        if (pending) throw new Error("A device sample is already in progress.");
        pending = true;
        try {
          const value = await channel.#request("device.sample", {}, deviceSample, lifetime.signal);
          if (lifetime.signal.aborted) throw canceled();
          return value;
        } catch (error) {
          await close();
          throw error;
        } finally {
          pending = false;
        }
      },
    };
    this.#monitor = monitor;
    signal?.addEventListener("abort", close, { once: true });
    try {
      await channel.connect(lifetime.signal);
      if (lifetime.signal.aborted) throw canceled();
      if (!channel.#monitoring) throw new Error("Dedicated SSH Runner lacks device monitoring support.");
      return monitor;
    } catch (error) {
      await close();
      throw error;
    }
  }

  async workspace(
    method: WorkspaceMethod,
    params: WorkspaceParams,
    signal?: AbortSignal,
  ): Promise<RemoteWorkspace> {
    const request = workspaceParams(method, params);
    return this.#request(method, request, (value) => workspaceResult(method, request, value), signal);
  }

  async artifactPlan(
    method: "artifact.status" | "artifact.begin",
    workspace: WorkspaceParams,
    files: Artifact[],
    signal?: AbortSignal,
  ) {
    if (method !== "artifact.status" && method !== "artifact.begin")
      throw new Error("Invalid artifact operation.");
    const request = { ...workspaceParams("workspace.status", workspace), files: manifest(files) };
    return this.#request(method, request, (value) => artifactResult(method, request.files, value), signal);
  }

  async artifactChunk(
    transaction: string,
    role: ArtifactRole,
    offset: number,
    chunk: Buffer,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      !["model", "application", "engine"].includes(role) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Buffer.isBuffer(chunk) ||
      !chunk.length ||
      chunk.length > maxChunk ||
      offset + chunk.length > maxFile
    )
      throw new Error("Invalid artifact chunk.");
    const end = offset + chunk.length;
    const request = { token: token(transaction), role, offset, data: chunk.toString("base64") };
    return this.#request(
      "artifact.chunk",
      request,
      (value) => {
        if (!object(value) || value.role !== role || value.offset !== end)
          throw new Error("Unexpected SSH Runner artifact offset or role.");
      },
      signal,
    );
  }

  async artifactCommit(transaction: string, files: Artifact[], signal?: AbortSignal) {
    const expected = manifest(files);
    return this.#request(
      "artifact.commit",
      { token: token(transaction) },
      (value) => artifactResult("artifact.commit", expected, value),
      signal,
    );
  }

  async artifactAbort(transaction: string): Promise<void> {
    return this.#request("artifact.abort", { token: token(transaction) }, (value) => {
      if (!object(value) || value.aborted !== true)
        throw new Error("SSH Runner did not confirm artifact cleanup.");
    });
  }

  async checkLibraries(input: RemoteProcessRequest, check: "files" | "launch", signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.#libraries) return;
    const request = validateProcessRequest(input);
    if (request.mode !== "run" || request.runtime?.type !== "binary" || !["files", "launch"].includes(check))
      throw Error("Select a deployed binary entry.");
    const issue = await this.#request(
      "project.libraries",
      { request, check },
      (data) => libraryIssue(data, check),
      signal,
    );
    signal?.throwIfAborted();
    return issue;
  }

  async inspectProject(input: ProjectTarget, signal?: AbortSignal): Promise<ProjectInspection> {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#inspection) throw new Error("SSH Runner lacks project inspection support.");
    if (this.#job) throw new Error("Another SSH operation is in progress.");
    if (!fields(input, ["projectId", "environment", "directory"])) throw new Error("Invalid project target.");
    const target = destination(input);
    const result = await this.#request(
      "project.inspect",
      target,
      (value) => inspection(target, value),
      signal,
    );
    if (signal?.aborted) throw canceled();
    return result;
  }

  async listFiles(input: RemoteFileTarget, signal?: AbortSignal) {
    const target = remoteFileTarget(input, true);
    return this.#fileSession(target, signal, (rpc) => listRemoteFiles(target, rpc));
  }

  async readCurrentText(input: RemoteFileTarget, signal: AbortSignal): Promise<string> {
    const target = remoteFileTarget(input);
    if (target.root !== "current") throw Error("Only files in the current release can be compared.");
    const text = await this.#fileSession(target, signal, (rpc, lifetime) =>
      readCurrentText(target, rpc, lifetime),
    );
    signal.throwIfAborted();
    return text;
  }

  async downloadFile(
    input: RemoteFileTarget,
    localPath: string,
    signal?: AbortSignal,
    onProgress?: (progress: RemoteFileProgress) => void,
  ) {
    const target = remoteFileTarget(input);
    return this.#fileSession(
      target,
      signal,
      (rpc, lifetime) => transferRemoteFile("download", target, localPath, rpc, lifetime, onProgress),
      this.#profile,
    );
  }

  async uploadFile(
    input: RemoteFileTarget,
    localPath: string,
    signal?: AbortSignal,
    onProgress?: (progress: RemoteFileProgress) => void,
  ) {
    const target = remoteFileTarget(input);
    if (target.root !== "shared") throw Error("The current release is read-only. Upload to shared.");
    return this.#fileSession(
      target,
      signal,
      (rpc, lifetime) => transferRemoteFile("upload", target, localPath, rpc, lifetime, onProgress),
      this.#profile,
    );
  }

  async #fileSession<T>(
    target: RemoteFileTarget,
    signal: AbortSignal | undefined,
    run: (rpc: RemoteFileRequest, lifetime: AbortSignal) => Promise<T>,
    profile?: SSHProfile,
  ) {
    if (signal?.aborted) throw canceled();
    if (!this.connected) throw Error("Connect to the SSH host first.");
    if (!this.#files) throw Error("SSH Runner lacks remote file support.");
    const scope = [target.projectId, target.environment, "files"].join("/");
    const { channel, lifetime, dispose } = this.#session(scope, signal, profile);
    try {
      await channel.connect(lifetime);
      if (!channel.#files) throw Error("Dedicated SSH Runner lacks remote file support.");
      // An interrupted chunk closes this channel only. Let EOF clean up remote staging.
      channel.#graceful = true;
      return await run(
        (method, params, decode) =>
          channel.#request(method, params, decode, method === "files.abort" ? undefined : lifetime),
        lifetime,
      );
    } finally {
      await dispose();
    }
  }

  async userManagerStatus(signal?: AbortSignal) {
    if (!this.#manager) return;
    const result = await this.#request("session.status", {}, managerStatus, signal);
    if (signal?.aborted) throw canceled();
    return result;
  }

  async controlUserManager(input: ManagerControl, signal?: AbortSignal) {
    if (signal?.aborted) throw canceled();
    if (!this.connected || !this.#manager) throw Error("SSH user session controls are unavailable.");
    const request = managerControl(input);
    const { channel, lifetime, dispose } = this.#session("user-manager", signal);
    try {
      await channel.connect(lifetime);
      if (!channel.#manager) throw Error("SSH user session controls are unavailable.");
      return await channel.#request("session.control", request, managerStatus, lifetime);
    } finally {
      await dispose();
    }
  }

  #requireServices() {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#services) throw new Error("SSH Runner lacks background service support.");
  }

  async serviceStatus(input: ProjectTarget, signal?: AbortSignal, foregroundOnly = false) {
    this.#requireServices();
    const target = serviceTarget(input);
    const result = await this.#request(
      "service.status",
      foregroundOnly ? { ...target, foregroundOnly: true } : target,
      (value) => serviceStatusResult(target, value),
      signal,
    );
    if (signal?.aborted) throw canceled();
    return result;
  }

  async installService(input: ServiceInstall, signal?: AbortSignal) {
    const request = serviceInstall(input);
    return this.#service("service.install", request, signal, (value) => serviceStatusResult(request, value));
  }

  async controlService(input: ServiceControl, signal?: AbortSignal) {
    const request = serviceControl(input);
    return this.#service("service.control", request, signal, (value) => serviceStatusResult(request, value));
  }

  async serviceLogs(input: ServiceSelection, signal?: AbortSignal) {
    const request = serviceSelection(input);
    return this.#service("service.logs", request, signal, (value) => serviceLogsResult(request, value));
  }

  // Service lifetime belongs to systemd. Closing this channel only ends the management request.
  async #service<T>(
    method: Exclude<ServiceMethod, "service.status">,
    request: ServiceInstall | ServiceControl | ServiceSelection,
    signal: AbortSignal | undefined,
    decode: (value: unknown) => T,
  ): Promise<T> {
    if (signal?.aborted) throw canceled();
    this.#requireServices();
    const scope = [request.projectId, request.environment, "service"].join("/");
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      channel.#requireServices();
      return await channel.#request(method, request, decode, lifetime);
    } finally {
      await dispose();
    }
  }

  verifyWorkspace(members: WorkspaceMember[], signal?: AbortSignal) {
    return this.#workspaceRecovery("workspace.verify", members, signal);
  }

  rollbackWorkspace(members: WorkspaceMember[], signal?: AbortSignal) {
    return this.#workspaceRecovery("workspace.rollback", members, signal);
  }

  #requireRecovery() {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#recovery) throw new Error("SSH Runner lacks workspace checkpoint support.");
  }

  async #workspaceRecovery(method: RecoveryMethod, members: WorkspaceMember[], signal?: AbortSignal) {
    if (signal?.aborted) throw canceled();
    this.#requireRecovery();
    const request = recoveryRequest(method, members);
    // The transaction spans several services. Serialize it per SSH connection and
    // leave terminals and monitoring on their existing, independent channels.
    const { channel, lifetime, dispose } = this.#session("workspace-recovery", signal);
    try {
      await channel.connect(lifetime);
      channel.#requireRecovery();
      return await channel.#request(method, request, (value) => recoveryResult(request, value), lifetime);
    } finally {
      await dispose();
    }
  }

  async previewProjectUninstall(
    input: ProjectUninstallRequest,
    signal?: AbortSignal,
  ): Promise<ProjectUninstallPlan> {
    // Only the latest review on this connection may authorize removal.
    this.#uninstallPlans = new WeakMap();
    const plans = this.#uninstallPlans;
    const request = uninstallRequest(input);
    const plan = await this.#projectUninstall(
      "project.uninstallPreview",
      request,
      (value) => uninstallPreview(request, value),
      signal,
    );
    if (plan.items.length && !plan.blockers.length)
      plans.set(plan, { request, snapshot: structuredClone(plan) });
    return plan;
  }

  async uninstallProject(plan: ProjectUninstallPlan, signal?: AbortSignal): Promise<ProjectUninstallResult> {
    const approval = this.#uninstallPlans.get(plan);
    this.#uninstallPlans.delete(plan);
    if (!approval || !isDeepStrictEqual(approval.snapshot, plan))
      throw Error("Preview this project uninstall again before removing files.");
    // A Webview never supplies paths for deletion. Send only the original discovery
    // request and the digest the Runner will revalidate under its project locks.
    const request = { ...approval.request, digest: approval.snapshot.digest };
    return this.#projectUninstall(
      "project.uninstall",
      request,
      (value) => uninstallResult(request.projectId, request.digest, value),
      signal,
    );
  }

  #requireUninstall() {
    if (!this.connected) throw Error("Connect to the SSH host first.");
    if (!this.#uninstall) throw Error("SSH Runner lacks project uninstall support.");
  }

  async #projectUninstall<T>(
    method: ProjectUninstallMethod,
    request: ProjectUninstallRequest & { digest?: string },
    decode: (value: unknown) => T,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) throw canceled();
    this.#requireUninstall();
    const { channel, lifetime, dispose } = this.#session("project-uninstall", signal);
    try {
      await channel.connect(lifetime);
      channel.#requireUninstall();
      return await channel.#request(method, request, decode, lifetime);
    } finally {
      await dispose();
    }
  }

  #requireReleases(method?: ReleaseAction | ReleaseMethod) {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#projects || !releaseMethods.every((base) => this.#releases.has(base)))
      throw new Error("SSH Runner lacks deployment versioning support.");
    if (method && !this.#releases.has(method))
      throw new Error("SSH Runner lacks support for " + method + ".");
  }

  async projectHistory(input: ProjectTarget, signal?: AbortSignal): Promise<ProjectHistory> {
    this.#requireReleases();
    if (this.#job) throw new Error("Another SSH operation is in progress.");
    if (!fields(input, ["projectId", "environment", "directory"])) throw new Error("Invalid project target.");
    const target = destination(input);
    const result = await this.#request(
      "project.history",
      target,
      (value) => historyResult(target, value),
      signal,
    );
    if (signal?.aborted) throw canceled();
    return result;
  }

  async verifyRelease(input: ReleaseSelection, signal?: AbortSignal) {
    const request = releaseSelection("project.verify", input);
    return this.#release(
      "project.verify",
      request,
      (value) => verifiedRelease("project.verify", request, value),
      signal,
    );
  }

  async rollbackRelease(input: ReleaseSelection, signal?: AbortSignal) {
    const request = releaseSelection("project.rollback", input);
    return this.#release(
      "project.rollback",
      request,
      (value) => verifiedRelease("project.rollback", request, value),
      signal,
    );
  }

  async setReleaseStable(input: ReleaseSelection & { stable: boolean }, signal?: AbortSignal) {
    const request = { ...releaseSelection("project.stable", input), stable: input.stable };
    if (typeof request.stable !== "boolean") throw new Error("Expected a boolean stable marker.");
    return this.#release("project.stable", request, (value) => stableResult(request, value), signal);
  }

  async deleteRelease(input: ReleaseSelection, signal?: AbortSignal) {
    const request = releaseSelection("project.delete", input);
    return this.#release("project.delete", request, (value) => deleteResult(request, value), signal);
  }

  async compareReleaseFile(input: ReleaseSelection & { path: string }, signal?: AbortSignal) {
    const request = { ...releaseSelection("project.compare", input), path: filePath(input.path) };
    return this.#release("project.compare", request, (value) => comparisonResult(request, value), signal);
  }

  /** Rehashing an entire release may take minutes. Cancellation must not tear down other PTYs. */
  async #release<T>(
    method: "project.verify" | "project.rollback" | ReleaseAction,
    request: ReleaseSelection,
    decode: (value: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw canceled();
    this.#requireReleases(method);
    const scope = [request.projectId, request.environment, "release"].join("/");
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      channel.#requireReleases(method);
      if (this.#workerTarget && channel.#workerTarget !== this.#workerTarget)
        throw new Error(
          "The release connection reached a different SSH target. Reconnect and review the deployment.",
        );
      return await channel.#request(method, request, decode, lifetime);
    } finally {
      await dispose();
    }
  }

  async transferProject(operation: ProjectOperation) {
    // Older v1 peers still support artifact transfers, never a project transaction.
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#projects) throw new Error("SSH Runner lacks multi-file project deployment support.");
    if (operation.binding !== undefined) this.#requireReleases();
    // The first Runner accepting numbered deployment metadata advertises project.stable.
    if (operation.metadata !== undefined) this.#requireReleases("project.stable");
    const work = {
      ...operation,
      binding:
        operation.binding === undefined ? undefined : deploymentBinding(operation.target, operation.binding),
      signal: AbortSignal.any([operation.signal, this.#disconnected.signal]),
    };
    // One read-only request in the background. It waits its turn like any other request instead of
    // reserving the channel, and a caller that gave up only discards the reply.
    if (operation.background && !operation.approved)
      return transferProject(this, (method, params, decode) => this.#request(method, params, decode), work);
    return this.#locked("project", () =>
      transferProject(
        this,
        (method, params, decode, signal) => this.#request(method, params, decode, signal),
        work,
      ),
    );
  }

  #requireEnvironments(locked: boolean) {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#environments) throw new Error("SSH Runner lacks Python environment support.");
    if (locked && !this.#pythonLocks) throw new Error("SSH Runner lacks Python dependency lock support.");
  }

  /** Plans belong to this connection and are consumed once. No page can supply its own URLs or locks. */
  async previewPythonSetup(
    input: PythonEnvironmentRequest,
    imports: readonly string[],
    signal?: AbortSignal,
  ) {
    const request = environmentRequest(input);
    const checks = setupImports(imports);
    if (request.mode !== "isolated") throw Error("Set Up and Run needs an isolated Python environment.");
    const plan = await this.#setupChannel(
      request,
      signal,
      async (channel, lifetime, runtime): Promise<PythonSetupPlan> => {
        const target = setupTarget(runtime);
        if (request.lock) {
          channel.#requireEnvironments(true);
          const state = await channel.#request(
            "environment.inspect",
            request,
            (value) => environmentResult(request, value, "environment.inspect"),
            lifetime,
          );
          lifetime.throwIfAborted();
          if (state.status === "changed")
            throw Error("The locked environment has changed. Review the environment first.");
          if (state.status === "ready") {
            if (
              request.lock.platform !== "linux-" + target.machine ||
              request.lock.pythonVersion !== target.python
            )
              throw Error("The environment lock does not match this device.");
            return {
              request: { ...request, lock: request.lock },
              target,
              imports: checks,
              wheels: [],
              freeBytes: runtime.freeBytes,
              downloadBytes: 0,
              expandedBytes: 0,
            };
          }
        }
        return planSetup(request, checks, runtime, new PyPI(lifetime), () =>
          channel.#request("environment.prepare", { action: "preview", request }, (v) => v, lifetime),
        );
      },
    );
    if (signal?.aborted || !this.connected) throw canceled();
    this.#setupPlans.set(plan, structuredClone(plan));
    return plan;
  }

  async installPythonSetup(
    plan: PythonSetupPlan,
    progress: (event: PythonSetupProgress) => void,
    signal?: AbortSignal,
  ) {
    const approved = this.#setupPlans.get(plan);
    this.#setupPlans.delete(plan);
    if (!approved || !isDeepStrictEqual(approved, plan))
      throw Error("The Python setup plan changed. Preview it again.");
    const { request, imports, target } = approved;
    // A yanked flag belongs to the local approval UI, not the Runner's cache identity.
    const wheels = approved.wheels.map(({ yanked: _, ...file }) => file);
    return this.#setupChannel(request, signal, async (channel, lifetime, runtime) => {
      if (!isDeepStrictEqual(setupTarget(runtime), target))
        throw Error("The target Python platform changed. Preview again.");
      const total = wheels.length;
      let expandedBytes = 0;
      for (const [index, wheel] of wheels.entries()) {
        const name = wheel.name;
        progress({ phase: "fetch", index, total, name });
        const receipt = await channel.#request(
          "environment.prepare",
          { action: "fetch", request, wheels, index },
          (value) => fetchResult(value, index, wheel),
          lifetime,
        );
        expandedBytes += receipt.expandedBytes;
        if (!Number.isSafeInteger(expandedBytes) || expandedBytes > receipt.freeBytes)
          throw Error("Not enough free space to expand the wheels on the device.");
        progress({ phase: "verified", index, total, name, ...receipt });
      }
      if (approved.expandedBytes !== undefined && expandedBytes !== approved.expandedBytes)
        throw Error("The expanded size changed. Preview the environment again.");
      progress({ phase: "install", total, expandedBytes, imports: [...imports] });
      const result = await channel.#request(
        "environment.prepare",
        { action: "install", request, wheels, imports },
        (value) => environmentResult(request, value, "environment.install"),
        lifetime,
      );
      if (!total && !result.reused) throw Error("Expected the verified environment on the device.");
      return result;
    });
  }

  async #setupChannel<T>(
    request: PythonEnvironmentRequest,
    signal: AbortSignal | undefined,
    work: (channel: SSHConnection, lifetime: AbortSignal, runtime: DeviceRuntime) => Promise<T>,
  ) {
    if (signal?.aborted) throw canceled();
    if (!this.connected || !this.#setup || !this.#workerTarget)
      throw Error(
        "SSH Runner cannot verify Python setup on this device. Use the separate environment steps.",
      );
    const scope = [request.projectId, request.environment, "environment.prepare"].join("/");
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      if (!channel.#setup || !channel.#runtime || channel.#workerTarget !== this.#workerTarget)
        throw Error("Cannot confirm the same SSH device for Python setup.");
      channel.#graceful = true;
      // This worker owns no interactive sessions. Cancel even the initial platform query promptly.
      const probe = { imports: [], packages: [] };
      const runtime = await channel.#request(
        "device.runtime",
        probe,
        (value) => deviceRuntime(value, probe),
        lifetime,
      );
      return await work(channel, lifetime, runtime);
    } finally {
      await dispose();
    }
  }

  inspectEnvironment(input: PythonEnvironmentRequest, signal?: AbortSignal) {
    return this.#environment("environment.inspect", input, signal, (request, value) =>
      environmentResult(request, value, "environment.inspect"),
    );
  }

  installEnvironment(input: PythonEnvironmentRequest, signal?: AbortSignal) {
    return this.#environment("environment.install", input, signal, (request, value) =>
      environmentResult(request, value, "environment.install"),
    );
  }

  resolveEnvironment(input: PythonEnvironmentRequest, signal?: AbortSignal) {
    return this.#environment("environment.resolve", input, signal, environmentResolution);
  }

  /** Use independent channels for pip and cancellable checks. Interrupting
   * either must leave the parent connection and its active PTYs running. */
  async #environment<T>(
    method: EnvironmentMethod,
    input: PythonEnvironmentRequest,
    signal: AbortSignal | undefined,
    parse: (request: PythonEnvironmentRequest, value: unknown) => T,
  ): Promise<T> {
    if (signal?.aborted) throw canceled();
    const request = environmentRequest(input);
    if (method === "environment.resolve" && request.lock)
      throw new Error("Resolve Python dependencies from requirements without an existing lock.");
    const locked = method === "environment.resolve" || !!request.lock;
    this.#requireEnvironments(locked);
    const decode = (value: unknown) => parse(request, value);
    if (method === "environment.inspect" && !signal) return this.#request(method, request, decode);

    const scope = [request.projectId, request.environment, method].join("/");
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      channel.#requireEnvironments(locked);
      // Both resolution and installation own a pip subprocess.
      channel.#graceful = method !== "environment.inspect";
      return await channel.#request(method, request, decode, lifetime);
    } catch (error) {
      // pip knows this limit only as one more bound, so its failure would not mention it.
      const failed = error instanceof Error && error.message === rpcReasons[-32021];
      if (!failed || request.mode !== "ros2" || request.lock) throw error;
      throw new Error(
        error.message +
          " A ROS 2 environment does not go beyond the NumPy major version of the system. Give numpy a version in jetanvil.yaml to use a newer one.",
      );
    } finally {
      await dispose();
    }
  }

  inspectApt(input: AptRequest, signal?: AbortSignal) {
    return this.#packages("apt.inspect", input, signal);
  }

  installApt(input: AptInstall, signal?: AbortSignal) {
    return this.#packages("apt.install", input, signal);
  }

  #requireApt() {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (!this.#apt) throw new Error("SSH Runner lacks APT package management support.");
  }

  /** APT is shared by the whole device. Reserve one independent channel per
   * operation and consume the last review even on failed or canceled attempts. */
  async #packages(method: AptMethod, input: AptRequest | AptInstall, signal?: AbortSignal) {
    this.#requireApt();
    if (this.#sessions.has("apt")) throw new Error("An APT operation is already in progress.");
    const previous = this.#aptApproval;
    this.#aptApproval = undefined;
    if (signal?.aborted) throw canceled();
    const request = aptRequest(method, input, previous);
    const { channel, lifetime, dispose } = this.#session("apt", signal);
    try {
      await channel.connect(lifetime);
      channel.#requireApt();
      const plan = await channel.#request(
        method,
        request,
        (value) => aptResult(request, value, method === "apt.install" ? previous : undefined),
        lifetime,
      );
      if (plan.status === "missing")
        this.#aptApproval = { requirements: request.requirements, plan: structuredClone(plan) };
      return plan;
    } finally {
      await dispose();
    }
  }

  #session(scope: string, signal?: AbortSignal, profile = this.route) {
    if (this.#sessions.has(scope))
      throw new Error("A session is already active for this project and environment.");
    const channel = new SSHConnection(this.#directory, profile);
    const controller = new AbortController();
    const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const disposed = Promise.withResolvers<void>();
    this.#sessions.set(scope, () => {
      controller.abort();
      return disposed.promise;
    });
    const dispose = async () => {
      await channel.close();
      this.#sessions.delete(scope);
      disposed.resolve();
    };
    return { channel, lifetime, dispose };
  }

  /** Never multiplex live terminal traffic with deployment transactions. Each session
   * inherits this exact OpenSSH profile and shuts down when its parent disconnects. */
  async startProcess(
    input: RemoteProcessRequest,
    onOutput: (data: string) => void,
    signal?: AbortSignal,
  ): Promise<RemoteProcess> {
    if (typeof onOutput !== "function") throw new Error("Expected a terminal output handler.");
    return this.#interactive(input, "process", signal, (request, rpc, lifetime, dispose, dashboard) =>
      startRemoteProcess(request, rpc, onOutput, lifetime, dispose, dashboard),
    );
  }

  /** A native debug adapter occupies the same project slot as a running app or terminal PDB. */
  async startDebug(
    input: RemoteProcessRequest,
    onMessage: (message: Record<string, unknown>) => void,
    signal?: AbortSignal,
  ): Promise<RemoteDebug> {
    if (typeof onMessage !== "function") throw new Error("Expected a debug message handler.");
    return this.#interactive(input, "debug", signal, (request, rpc, lifetime, dispose) =>
      startRemoteDebug(request, rpc, onMessage, lifetime, dispose),
    );
  }

  inspectDebugpy(input: RemoteProcessRequest, signal?: AbortSignal): Promise<DebugpyStatus> {
    return this.#debugpyRequest(input, undefined, signal);
  }

  async installDebugpy(
    input: RemoteProcessRequest,
    source: "wheelhouse" | "pypi",
    signal?: AbortSignal,
  ): Promise<DebugpyStatus> {
    if (source !== "wheelhouse" && source !== "pypi")
      throw new Error("Choose the offline wheel or PyPI for debugpy.");
    return this.#debugpyRequest(input, source, signal);
  }

  async #debugpyRequest(
    input: RemoteProcessRequest,
    source: "wheelhouse" | "pypi" | undefined,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) throw canceled();
    const method = source ? "debugpy.install" : "debugpy.inspect";
    const request = validateDebugRequest(input);
    if (request.runtime?.type !== "python") throw new Error("debugpy requires a Python entry.");
    const requireSupport = (channel: SSHConnection) => {
      if (!channel.connected) throw new Error("Connect to the SSH host first.");
      if (!channel.#debug || !channel.#debugpy.has(method))
        throw new Error("SSH Runner lacks " + method + " support.");
      if (request.pythonEnvironment) channel.#requireEnvironments(!!request.pythonEnvironment.lock);
    };
    requireSupport(this);
    // A fresh preview may replace a canceled probe before its channel has closed.
    // Installations share one tool cache per SSH user and must not overlap.
    const scope = source ? method : method + "/" + randomUUID();
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      requireSupport(channel);
      channel.#graceful = true;
      const params = source ? { ...request, source } : request;
      return await channel.#request(method, params, debugpyStatus, lifetime);
    } finally {
      await dispose();
    }
  }

  async #interactive<T>(
    input: RemoteProcessRequest,
    kind: "process" | "debug",
    signal: AbortSignal | undefined,
    start: (
      request: RemoteProcessRequest,
      rpc: ProcessRequest,
      lifetime: AbortSignal,
      dispose: () => Promise<void>,
      dashboard: boolean,
    ) => Promise<T>,
  ) {
    const requireSupport = (channel: SSHConnection) => {
      if (kind === "debug" && !channel.#debug) throw new Error("SSH Runner lacks native debugger support.");
      if (kind === "process" && !channel.#processes)
        throw new Error("SSH Runner lacks process management support.");
    };
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    requireSupport(this);
    if (signal?.aborted) throw canceled();
    const request = kind === "debug" ? validateDebugRequest(input) : validateProcessRequest(input);
    if (request.pythonEnvironment) this.#requireEnvironments(!!request.pythonEnvironment.lock);
    const scope = [request.projectId, request.environment, request.mode === "shell" ? "shell" : "app"].join(
      "/",
    );
    const { channel, lifetime, dispose } = this.#session(scope, signal);
    try {
      await channel.connect(lifetime);
      requireSupport(channel);
      if (request.pythonEnvironment) channel.#requireEnvironments(!!request.pythonEnvironment.lock);
      channel.#graceful = true;
      return await start(
        request,
        (method, params, decode, abort) => channel.#request(method, params, decode, abort),
        lifetime,
        dispose,
        this.#dashboard &&
          channel.#dashboard &&
          !!this.#workerTarget &&
          this.#workerTarget === channel.#workerTarget,
      );
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  #stopSessions() {
    const pending = [...this.#sessions.values()].map((stop) => stop());
    if (this.#monitor) pending.push(this.#monitor.close());
    return Promise.all(pending);
  }

  #workerTarget?: string;
  #rosApproval?: { distribution: string; digest: string };
  async manageRos(request: RosInstallRequest, signal: AbortSignal, log: (line: string) => void) {
    if (!this.connected) throw Error("Connect to the SSH device first.");
    const approved = this.#rosApproval;
    this.#rosApproval = undefined;
    if (
      request.action === "install" &&
      (!approved || approved.distribution !== request.distribution || approved.digest !== request.digest)
    )
      throw Error("Review this ROS 2 installation on the connected device first.");
    const active = AbortSignal.any([signal, this.#disconnected.signal]);
    const result = await rosInstall(this.#directory, this.#profile, request, active, log, this.#workerTarget);
    active.throwIfAborted();
    if (request.action === "plan" && result.status === "planned" && result.digest)
      this.#rosApproval = { distribution: result.distribution, digest: result.digest };
    return result;
  }

  async executeTargetBuild(
    plan: ProjectBuildPlan,
    work: string,
    signal: AbortSignal,
    log: (line: string) => void,
  ) {
    if (!this.connected || plan.location !== "target") throw Error("Connect to the SSH build device.");
    const active = AbortSignal.any([signal, this.#disconnected.signal]);
    const remote = await executeTargetBuild(
      this.#directory,
      this.#profile,
      plan,
      work,
      active,
      log,
      this.#workerTarget,
    );
    active.throwIfAborted();
    return remote;
  }

  executeEngine(input: EngineRequest, signal: AbortSignal, onLog?: (log: JobLog) => void) {
    return this.#exclusive("engine", (rpc) => runJob(rpc, engineJob, input, signal, onLog));
  }

  executeDeployment(input: DeploymentRequest, signal: AbortSignal, onLog?: (log: JobLog) => void) {
    return this.#exclusive("deployment", (rpc) => runJob(rpc, deploymentJob, input, signal, onLog));
  }

  executeVideo(
    input: VideoRequest,
    frames: AsyncIterable<Uint8Array> | undefined,
    signal: AbortSignal,
    onFrame?: (frame: VideoFrame) => void,
    onLog?: (log: JobLog) => void,
    finish?: AbortSignal,
  ) {
    return this.#exclusive("video", (rpc) =>
      streamVideo(
        rpc,
        input,
        frames,
        AbortSignal.any([signal, this.#disconnected.signal]),
        onFrame,
        onLog,
        finish,
      ),
    );
  }

  async #exclusive<Result>(kind: JobKind, run: (rpc: Request) => Promise<Result>): Promise<Result> {
    return this.#locked(kind, () => run((method, params, decode) => this.#request(method, params, decode)));
  }

  async #locked<Result>(kind: JobKind | "project", run: () => Promise<Result>): Promise<Result> {
    if (!this.connected) throw new Error("Connect to the SSH host first.");
    if (this.#job || this.#active || this.#queue.length)
      throw new Error("Another SSH operation is in progress.");
    this.#job = kind;
    try {
      return await run();
    } finally {
      this.#job = undefined;
    }
  }

  async close(): Promise<void> {
    this.#disconnected.abort(new Error("SSH connection closed."));
    if (this.#state === "new" || this.#state === "closed") {
      this.#state = "closed";
      await this.#stopSessions();
      await this.#login?.close();
      return;
    }
    if (this.#state !== "closing") {
      this.#state = "closing";
      this.#error ??= new Error("SSH connection closed.");
      this.#forceTimer = setTimeout(() => this.#kill(), this.#graceful ? 2000 : 500);
      this.#child?.stdin.end();
    }
    await Promise.all([this.#closed.promise, this.#stopSessions()]);
    await this.#login?.close();
  }

  #request<T>(
    method: Method,
    params: object,
    decode: (value: unknown) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw canceled();
    if (this.#job && !method.startsWith(this.#job + "."))
      throw new Error("A remote " + this.#job + " job is in progress.");
    if (this.#job && this.#error) throw this.#error;
    if (method !== "initialize" && !this.connected) throw new Error("Connect to the SSH host first.");
    const id = this.#next++;
    const line = frame({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (this.#active === entry) {
          // The Runner owns these transactions, including recovery after a failed start.
          // Once dispatched, drain the reply even when the caller cancels.
          if (method === "apt.install" || method === "workspace.rollback" || method === "project.uninstall")
            return;
          // Dropping the parent would stop unrelated PTYs. Drain one reply so
          // transferProject can abort staging with its token, or confirm a commit
          // that was already sent. Keep the normal timeout and response checks.
          if (
            method === "project.inspect" ||
            method === "project.libraries" ||
            method === "project.history" ||
            method === "service.status" ||
            method === "session.status" ||
            method === "device.headless" ||
            method === "web.probe" ||
            (this.#sessions.size && method.startsWith("project."))
          )
            return;
          // Nothing else runs, so a transfer that hangs may still cost the login. One that answers soon,
          // such as an upload block, must not.
          if (this.#job === "project") {
            const timer = setTimeout(() => this.#active === entry && this.#fail(canceled()), 5000);
            const done = entry.cleanup;
            entry.cleanup = () => {
              clearTimeout(timer);
              done();
            };
            return;
          }
          return this.#fail(canceled());
        }
        const index = this.#queue.indexOf(entry);
        if (index < 0) return;
        this.#queue.splice(index, 1);
        entry.cleanup();
        reject(canceled());
      };
      const entry: Pending = {
        method,
        id,
        line,
        accept: (value) => resolve(decode(value)),
        reject,
        cleanup: () => signal?.removeEventListener("abort", abort),
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.#queue.push(entry);
      this.#pump();
    });
  }

  #pump() {
    if (this.#active || this.#error || !this.#queue.length) return;
    const entry = (this.#active = this.#queue.shift()!);
    // Let the Runner finish package triggers, service recovery or project removal.
    if (
      entry.method === "apt.install" ||
      entry.method === "workspace.rollback" ||
      entry.method === "project.uninstall"
    ) {
      this.#child!.stdin.write(entry.line);
      return;
    }
    const timer = setTimeout(
      () => this.#fail(new Error("SSH Runner request timed out.")),
      entry.method === "initialize"
        ? 30000
        : // Rehashing a deployment on a Jetson SD card may take minutes.
          [
              "artifact.status",
              "apt.inspect",
              "artifact.begin",
              "artifact.commit",
              "project.status",
              "project.inspect",
              "project.libraries",
              ...releaseMethods,
              ...releaseActions,
              "project.uninstallPreview",
              "workspace.verify",
              "session.control",
              "service.install",
              "service.control",
              "project.begin",
              "project.commit",
              "files.begin",
              "files.commit",
              "process.start",
              "debug.start",
              ...debugpyMethods,
            ].includes(entry.method)
          ? 15 * 60_000
          : entry.method.startsWith("environment.")
            ? // The Runner stops by itself after 30 or 5 minutes. Leave it time to answer.
              entry.method === "environment.inspect"
              ? 330_000
              : 1_830_000
            : entry.method === "device.sample"
              ? 8_000
              : 60_000,
    );
    const off = entry.cleanup;
    entry.cleanup = () => {
      clearTimeout(timer);
      off();
    };
    this.#child!.stdin.write(entry.line);
  }

  #read(chunk: Buffer) {
    if (this.#error) return;
    const active = this.#active;
    const end = chunk.indexOf(10);
    if (!active || (end >= 0 && end !== chunk.length - 1))
      return this.#fail(new Error("Unexpected SSH Runner output."));
    this.#bytes += chunk.length;
    if (this.#bytes > incomingLimit) return this.#fail(new Error("SSH Runner response exceeds 8 MiB."));
    this.#chunks.push(chunk);
    if (end < 0) return;
    let message: unknown;
    try {
      message = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(this.#chunks, this.#bytes)),
      );
    } catch {
      return this.#fail(new Error("Invalid UTF-8 JSON from SSH Runner."));
    }
    this.#chunks = [];
    this.#bytes = 0;
    if (
      !object(message) ||
      message.jsonrpc !== "2.0" ||
      message.id !== active.id ||
      Object.hasOwn(message, "result") === Object.hasOwn(message, "error")
    )
      return this.#fail(new Error("Unexpected SSH Runner response envelope or request ID."));
    if ("error" in message) {
      const error = message.error;
      if (
        !object(error) ||
        typeof error.code !== "number" ||
        !Number.isSafeInteger(error.code) ||
        typeof error.message !== "string"
      )
        return this.#fail(new Error("Invalid SSH Runner error."));
      let diagnostic: string | undefined;
      if (active.method === "environment.prepare" && error.code === -32072)
        diagnostic = importFailure(JSON.parse(active.line).params.imports ?? [], error.data);
      if (
        error.code === -32074 &&
        ["service.install", "service.control", "workspace.rollback"].includes(active.method)
      ) {
        try {
          diagnostic = libraryIssue(error.data, "launch");
        } catch {
          // An invalid report must not expose a remote error or interrupt the request queue.
        }
      }
      const reason =
        diagnostic ??
        rpcReasons[error.code] ??
        "SSH Runner rejected the request (RPC error " + error.code + ").";
      if (
        active.method === "initialize" ||
        active.method === "artifact.abort" ||
        active.method === "project.abort" ||
        active.method === "files.abort" ||
        active.method === "engine.cancel" ||
        active.method === "video.cancel" ||
        active.method === "deployment.cancel"
      )
        return this.#fail(new Error(reason));
      active.reject(active.method.startsWith("artifact.") ? new ArtifactRejected(reason) : new Error(reason));
    } else {
      try {
        active.accept(message.result);
      } catch (error) {
        return this.#fail(error instanceof Error ? error : new Error("Invalid SSH Runner response."));
      }
    }
    active.cleanup();
    this.#active = undefined;
    this.#pump();
  }

  #kill() {
    const child = this.#child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
    child?.stdin.destroy();
    child?.stdout.destroy();
    child?.stderr.destroy();
  }

  #fail(error: Error) {
    if (this.#error || this.#state === "closed") return;
    this.#error = error;
    // Deliver EOF first so the Runner can reap a PTY or a pip process even on cancellation.
    if (this.#graceful) {
      void this.close();
      return;
    }
    this.#kill();
  }

  #finish(code: number | null) {
    const notify = this.#state === "open";
    this.#state = "closed";
    clearTimeout(this.#forceTimer);
    let error = this.#error ?? new Error(disconnectReason(this.#stderr, code));
    const warning = interruptedWrite(this.#active?.method, this.#job);
    if (warning) {
      const uncertain = new Error(error.message + " " + warning);
      uncertain.name = error.name;
      error = uncertain;
    }
    this.#error = error;
    this.#disconnected.abort(error);
    void this.#stopSessions().then(() => this.#login?.close());
    for (const entry of [this.#active, ...this.#queue]) {
      entry?.cleanup();
      entry?.reject(error);
    }
    this.#active = undefined;
    this.#queue = [];
    this.#chunks = [];
    this.#stderr = "";
    this.#closed.resolve();
    if (notify) this.#onClose?.(error.message);
  }
}
