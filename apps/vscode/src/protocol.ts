import type { LaunchArguments } from "./arguments.ts";
import type {
  AptPlan,
  RosInstallResult,
  HeadlessDiagnostics,
  WebProbeResult,
  ArtifactPlan,
  ArtifactRole,
  ArtifactSource,
  Execution,
  EngineLog,
  EngineRequest,
  EngineResult,
  DeploymentRequest,
  DeploymentResult,
  CaptureSource,
  DeviceSample,
  DebugpyStatus,
  ReleaseDiff,
  ReleaseMetadata,
  ReleaseSummary,
  ServiceStatus,
  ManagerStatus,
  ServiceOrchestration,
  ServiceControl,
  VideoFrame,
  VideoResult,
  TransferProgress,
} from "@jetanvil/controller";
import type { RosWorkspace } from "@jetanvil/discovery";
import type { Explanation, LifecyclePlan, TaskName, ProjectIssue, Device } from "@jetanvil/core";
import type { DeviceReport, JetPackRelease, JetPackReport, Plan } from "@jetanvil/core";
export type { DeviceReport, ReleaseSummary, ServiceStatus };

/** A local preview cannot supply missing provenance for an older release. */
export function gitStatusLabel(metadata: ReleaseMetadata | undefined, context: "history" | "preview") {
  if (metadata?.commit)
    return "Git · " + metadata.commit.slice(0, 12) + (metadata.dirty ? " · Uncommitted changes" : "");
  if (metadata?.git === "no-commits") return "Git · No commits yet";
  if (metadata?.git === "unavailable") return "Git · Status unavailable";
  return context === "history" ? "Git · Not tracked at deployment" : "Git · Not tracked";
}

export type DeviceId = "local" | "orin-sample";
export type EngineOperation = EngineRequest["operation"];
export type EngineView = {
  mode: EngineRequest["mode"];
  actions: EngineOperation[];
  sourceEnvironment?: string;
  hint?: string;
  job?: {
    operation: EngineOperation;
    status: "running" | "succeeded" | "failed" | "canceled";
    logs: EngineLog[];
    dropped: number;
    result?: EngineResult;
    error?: string;
  };
};
export type DeploymentOperation = DeploymentRequest["operation"];
export type ImageView = {
  name: string;
  width: number;
  height: number;
  sha256: string;
  preview: string;
  left: number;
  top: number;
  scaledWidth: number;
  scaledHeight: number;
};
export type MediaAction = "choose" | "sample" | "clear";
export type VideoPoint = { fps: number | null; latencyMs: number; telemetry: VideoFrame["telemetry"] };
export type LiveAction = MediaAction | "fps" | "stop";
export type LiveView = {
  kind: CaptureSource["kind"];
  label: string;
  fps: number;
  dropped: number;
  reconnects: number;
  ageMs: number | null;
  stopping: boolean;
  reconnecting: boolean;
};
export type VideoView = {
  live?: LiveView;
  name: string;
  sha256: string;
  sourceFps: number | null;
  durationMs: number | null;
  frameCount: number | null;
  preview: ImageView;
  frame?: Omit<VideoFrame, "live">;
  timeMs: number;
  fps: number | null;
  history: VideoPoint[];
  result?: VideoResult;
};
export type DeploymentView = {
  image?: ImageView;
  video?: VideoView;
  mode: EngineRequest["mode"];
  actions: DeploymentOperation[];
  hint?: string;
  source?: EngineOperation;
  sourceEnvironment?: string;
  applicationSha256?: string;
  engineSha256?: string;
  fingerprint?: string;
  completed: DeploymentOperation[];
  job?: {
    operation: DeploymentOperation;
    status: "running" | "succeeded" | "failed" | "canceled";
    logs: EngineLog[];
    dropped: number;
    result?: DeploymentResult;
    error?: string;
  };
};
export type ArtifactView = {
  sample: boolean;
  sources: ArtifactSource[];
  plan?: ArtifactPlan;
  progress?: TransferProgress;
  error?: string;
};
/** Shown between a click on Cancel and the end of the operation. */
export const canceling = "Canceling";
export type Discovery = {
  busy?:
    | "discover"
    | "check"
    | "inspect"
    | "connect"
    | "workspace"
    | "artifacts"
    | "project"
    | "build"
    | "process"
    | "explorer"
    | "service"
    | "files"
    | "environment"
    | "apt"
    | "rosInstall"
    | "engine"
    | "deployment"
    | "image"
    | "video";
  /** The current step of an operation that has several. */
  step?: string;
  devices: { id: DeviceId; label: string; architecture: string; model?: string }[];
  error?: string;
  allowed: boolean;
};

export type Scenario = "first" | "after-release" | "repeat" | "model-changed";
export type Source =
  | { kind: "none" }
  | { kind: "simulation"; scenario: Scenario }
  | { kind: "imported"; label: string }
  | { kind: "runner"; deviceId: DeviceId; sshHost?: string };
export type Binding =
  | Exclude<Source, { kind: "imported" | "runner" }>
  | { kind: "runner"; deviceId: DeviceId; sshHost?: string; observation: unknown; facts?: unknown }
  | {
      kind: "imported";
      label: string;
      device: unknown;
      inputs?: unknown;
      facts?: unknown;
    };
export type Tab = "plan" | "dependencies" | "configuration" | "execution" | "device";
export type Field = { path: string; value: string; origin?: string; line?: number; column?: number };
export type Preview = {
  plan: LifecyclePlan;
  /** Dependency evidence for checking one Engine. Never implies compatibility. */
  runtimePlan?: Plan;
  report?: DeviceReport;
  explanations: Record<string, Explanation>;
  fields: Field[];
  lineage: readonly string[];
  device?: { source: Device["source"]; engine?: Device["engine"]; deviceId?: string };
};
export type PreviewRequest = {
  id: number;
  yaml: string;
  environment: string;
  tasks: TaskName[];
  binding: Binding;
};
export type PreviewReply = { id: number; result: Preview } | { id: number; error: string };

export type ProjectBuildView = {
  system: string;
  location: string;
  host: string;
  source: string;
  directory: string;
  commands: string[][];
  outputs?: string[];
  status: "ready" | "building" | "built" | "failed";
  error?: string;
  artifacts?: { path: string; size: number; sha256: string }[];
  fingerprint?: string;
  log: string[];
};

export type RosView = {
  enabled: boolean;
  distribution: string;
  domainId: number;
  workspace?: RosWorkspace;
  issue?: string;
  overlay?: string;
  provider?: string;
  releaseId?: string;
  blocked?: string;
};

export type ProjectDeliveryView = {
  libraryWarning?: string;
  linkName?: string;
  ros?: RosView;
  build?: ProjectBuildView;
  directory: string;
  mode: "managed" | "direct";
  override: boolean;
  blocked?: string;
  error?: string;
  /** A comparison runs in the background after a save, a switch or a connection. */
  checking?: true;
  /** Too large to compare without being asked. */
  large?: true;
  progress?: {
    phase: "hash" | "upload" | "verify";
    path: string;
    bytes: number;
    total: number;
    /** All files of an upload together. */
    all?: { bytes: number; total: number };
  };
  plan?: {
    metadata?: ReleaseMetadata;
    linkPending?: true;
    linkUpdated?: true;
    version?: { kind: "source" | "unlocked" | "locked"; lockDigest?: string; packages?: number };
    current: boolean;
    files: { path: string; size: number; sha256: string; executable: boolean }[];
    needed: number[];
    removed: string[];
    untracked?: true;
    uploaded?: number[];
    previous: string | null;
  };
};
export const processActions = [
  "goBack",
  "start",
  "debug",
  "native",
  "checkDebugpy",
  "installDebugpy",
  "restart",
  "stop",
  "focus",
  "shell",
  "closeShell",
] as const;
export type ProcessAction = (typeof processActions)[number];
/** Everything the page of the adaptation check can ask for. An item names what it is about. */
export const checkActions = [
  "openSetup",
  "addVisualizationSdk",
  "fileSelection",
  "run",
  "setup",
  "recoverSetup",
  "python",
  "list",
  "saveList",
  "openList",
  "project",
  "saveProject",
  "discard",
  "leaveOut",
  "restore",
  "page",
  "address",
  "terminal",
  "open",
  "environment",
  "rosGuide",
] as const;
export type CheckAction = (typeof checkActions)[number];
export type CheckMessage = { type: "check"; action: CheckAction; item?: string; index?: number };
type CheckButton = { action: CheckAction; label: string };
export type CheckItemView = {
  id: string;
  tone: "ok" | "info" | "warning" | "error" | "muted";
  /** Needs nothing any more. */
  done?: boolean;
  title: string;
  text?: string;
  rows?: { name: string; at?: string; note?: string }[];
  /** What a person does outside of JetAnvil, in this order. */
  steps?: { text: string; actions: CheckButton[] }[];
  /** The answer of the device to the last attempt. */
  tried?: string;
  actions?: CheckButton[];
};
type CheckRow = {
  name: string;
  here?: string;
  there?: string;
  tone: CheckItemView["tone"];
  state: string;
  why?: string;
};
/** Compares the project on this computer with the connected device. It only reads. */
export type CheckView = {
  host: string;
  facts: string[];
  /** The Python of this computer that the versions come from. */
  python?: string;
  list?: string;
  items: CheckItemView[];
  packages: CheckRow[];
  /** Packages that the device has by itself. The program runs with them as long as it has no list. */
  present?: CheckRow[];
  libraries: (CheckRow & { package: string })[];
  /** Python files whose imports could not be read. */
  skipped?: string[];
  download?: { count: number; size: string };
  /** A file that the user looks at before it is written. */
  draft?: "list" | "project";
  /** jetanvil.yaml already says everything that the result needs. */
  saved: boolean;
};
export type CheckState = {
  /** The host can preview a combined setup for this active project. Plans stay in the host. */
  setup?: true;
  /** Why this result needs the separate setup steps or another check. */
  setupBlocked?: string;
  /** Only the connection is new. Another check makes the combined setup possible again. */
  recheck?: true;
  /** Review an earlier publication before starting another one, even after a reload. */
  recovery?: string;
  view?: CheckView;
  running?: true;
  error?: string;
  /** The dependency list or other project files changed after the check. */
  stale?: true;
  /** This project has parts that can differ on the connected device, and it was never deployed there. */
  suggested?: true;
  /** Grows whenever the user asks for the page, so that it returns to its next step. */
  shown?: number;
};
export type ProcessView = {
  /** Which arguments it uses. Their values can be private, so they stay in the extension host. */
  launch?: Pick<LaunchArguments, "source" | "preset">;
  /** It ended with an error right after the start. "back" is the last release that did work. */
  failed?: { seconds: number; back?: string };
  native?: "python" | "cpp";
  paused?: boolean;
  pythonLock?: string;
  mode: "run" | "debug" | "shell";
  status: "starting" | "running" | "stopping" | "stopped" | "exited" | "lost";
  releaseId: string;
  pid?: number;
  sessionId?: string;
  exitCode?: number;
  error?: string;
};
export type DebugpyView =
  | DebugpyStatus
  | { status: "checking" | "installing" }
  | { status: "error"; error: string; retryInstall: boolean };
export type ProjectProcessView = {
  debugpy?: DebugpyView;
  entry?: string;
  type?: string;
  blocked?: string;
  debugBlocked?: string;
  nativeBlocked?: string;
  shellBlocked?: string;
  /** Only while files wait for deployment. The reasons, if any, why they could not run afterwards. */
  waiting?: { blocked?: string; debugBlocked?: string; nativeBlocked?: string };
  app?: ProcessView;
  shell?: ProcessView;
  error?: string;
};
export const processPhases = {
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  stopped: "Stopped",
  exited: "Exited",
  lost: "Connection lost",
} satisfies Record<ProcessView["status"], string>;

export type PythonVersionView = {
  digest: string;
  mode: "isolated" | "system-site" | "ros2";
  platform: string;
  pythonVersion: string;
  source: "wheelhouse" | "pypi";
  packages: { name: string; version: string; sha256: string }[];
};
export type VersionsView = {
  state: "invalid" | "stale" | "unlocked" | "locked";
  frozen: boolean;
  current?: PythonVersionView;
  history: { digest: string; label: string }[];
  proposal?: {
    kind: "lock" | "update" | "rollback";
    target: PythonVersionView;
    changes: { name: string; from?: string; to?: string; repacked?: boolean }[];
  };
  busy?: "resolving" | "applying" | "restoring";
  error?: string;
  message?: string;
  blocked?: string;
};
export type EnvironmentView = {
  versions?: VersionsView;
  requirements: string[];
  mode: "isolated" | "system-site" | "ros2" | "system";
  source: "wheelhouse" | "pypi";
  status:
    "empty" | "unchecked" | "checking" | "installing" | "missing" | "ready" | "changed" | "blocked" | "error";
  assessments: FoundationView["dependencies"];
  error?: string;
  directory?: string;
  pythonVersion?: string;
  fingerprint?: string;
  packages?: { name: string; version: string }[];
  reused?: boolean;
};
export type EnvironmentMessage =
  | { type: "environmentAction"; action: "resolve" | "discard"; key: string }
  | { type: "environmentAction"; action: "apply" | "rollback"; key: string; digest: string }
  | { type: "environmentAction"; action: "check" | "install"; key: string }
  | { type: "environmentAction"; action: "source"; source: EnvironmentView["source"]; key: string };
export type ReleaseHistoryView = {
  current: string | null;
  releases: ReleaseSummary[];
  skipped: number;
  error?: string;
  message?: string;
  busy?: "verify" | "rollback" | "launch" | "history" | "markStable" | "unmarkStable" | "delete" | "compare";
  deleteBlocked?: Record<string, string>;
  preview?: {
    diff?: ReleaseDiff[];
    releaseId: string;
    packages: { name: string; version: string }[];
    paths: string[];
    source: "wheelhouse" | "pypi" | undefined;
  };
  launchBlocked?: string;
};
export type ReleaseMessage =
  | { type: "releaseAction"; action: "history"; key: string }
  | { type: "releaseAction"; action: "details"; key: string }
  | { type: "releaseAction"; action: "compare"; key: string; releaseId: string; index: number }
  | {
      type: "releaseAction";
      action: "verify" | "rollback" | "discard" | "launch" | "markStable" | "unmarkStable" | "delete";
      key: string;
      releaseId: string;
    };
export function releaseLabel(id: string, release?: ReleaseSummary) {
  return release?.number ? "#" + String(release.number).padStart(3, "0") : id.slice(0, 12);
}

export function knownRelease(row: ExplorerRow | undefined, id: string) {
  return (row?.history?.releases ?? row?.labels)?.find((r) => r.releaseId === id);
}

export function deployedLabel(row: ExplorerRow, id: string) {
  const item = knownRelease(row, id);
  return releaseLabel(id, item) + (item?.metadata?.name ? " · " + item.metadata.name : "");
}

// New, numbered deployments can be protected or retired even without a reproducible Python lock.
export function manageableRelease(release: ReleaseSummary) {
  return (
    release.kind === "locked" ||
    release.kind === "source" ||
    (release.kind === "unlocked" && !!release.number)
  );
}

/** Shared by the Compare Projects controls and the host before requesting deletion. */
export function releaseDeleteProtection(row: ExplorerRow, release: ReleaseSummary): string | undefined {
  const { releaseId } = release;
  if (!row.history?.current) return "No current deployment";
  if (releaseId === row.history.current) return "Current deployment";
  if (!manageableRelease(release)) return "Read-only release";
  if (release.stable) return "Unmark stable before deleting";
  const inUse = (session?: ProcessView) =>
    session?.releaseId === releaseId && ["starting", "running", "stopping"].includes(session.status);
  if (inUse(row.app)) return "In use by the application";
  if (inUse(row.shell)) return "In use by the terminal";
  if (row.service?.status?.releaseId === releaseId) return "Pinned by the background service";
  if (row.busy) return "Another session holds the application lock";
  return row.history.deleteBlocked?.[releaseId];
}

export const serviceRunning = (status?: ServiceStatus) =>
  !!status && ["active", "activating", "deactivating"].includes(status.state);

export const serviceStates = {
  unavailable: ["Unavailable", "muted"],
  absent: ["Not installed", "muted"],
  inactive: ["Stopped", "muted"],
  activating: ["Starting", "running"],
  active: ["Running", "succeeded"],
  deactivating: ["Stopping", "running"],
  failed: ["Failed", "failed"],
} as const;

// Keep the native Projects tree and Compare Projects in sync.
export function serviceBadge(row: ExplorerRow) {
  const status = row.service?.status;
  if (!row.member || !status?.revision || (row.busy && !serviceRunning(status))) return;
  if (row.app && ["starting", "running", "stopping"].includes(row.app.status)) return;
  if (status.health && status.health.state !== "stopped") {
    const health = status.health.state;
    const tone =
      health === "healthy"
        ? "succeeded"
        : health === "unhealthy"
          ? "failed"
          : health === "starting"
            ? "running"
            : "warning";
    return { label: "Service " + health, tone };
  }
  const [label, tone] = serviceStates[status.state];
  return { label: "Service " + label.toLowerCase(), tone };
}

export type UserManagerMessage = { type: "userManager"; action: "start" | "stop" | "refresh" };
export type UserManagerView = Omit<ManagerStatus, "token"> & { expiresAt?: number };
export type ServiceMessage =
  | { type: "serviceAction"; key: string; action: "install"; restart: "no" | "on-failure"; releaseId: string }
  | {
      type: "serviceAction";
      key: string;
      action: ServiceControl["action"] | "refresh" | "logs" | "clearLogs";
    };
export const orchestrationActions = [
  "start",
  "stop",
  "check",
  "checkpoint",
  "previewRollback",
  "rollback",
] as const;
export type OrchestrationMessage = {
  type: "orchestrationAction";
  action: (typeof orchestrationActions)[number];
};
export type CheckpointView = {
  createdAt: number;
  members: { key: string; releaseId: string; lockDigest: string | null }[];
};
export type OrchestrationView = {
  order: string[];
  busy?: OrchestrationMessage["action"];
  current?: string;
  startBlocked?: string;
  stopBlocked?: string;
  checkpoint?: CheckpointView;
  checkpointBlocked?: string;
  rollbackBlocked?: string;
  preview?: boolean;
  error?: string;
  message?: string;
};
export type DiagnosticEventView = {
  id: string;
  at: number;
  state: string;
  title: string;
  detail: string;
  hint: string;
  failures: number;
  severity: "info" | "warning" | "error";
};
export type ServiceAlertView = {
  id: string;
  at: number;
  title: string;
  detail: string;
  hint: string;
  severity: "warning" | "error";
  acknowledged: boolean;
};
export type AcknowledgeAlertMessage = { type: "acknowledgeAlert"; key: string; id: string };
export type ServiceView = {
  temporary?: boolean;
  diagnostics?: { events: DiagnosticEventView[]; alert?: ServiceAlertView };
  plan?: ServiceOrchestration;
  dependencies?: string[];
  mismatch?: boolean;
  removeBlocked?: string;
  startBlocked?: string;
  status?: ServiceStatus;
  busy?: ServiceMessage["action"];
  error?: string;
  message?: string;
  installBlocked?: string;
  defaultRestart?: "no" | "on-failure";
  logs?: { lines: string[]; truncated: boolean };
};
export type WebApplicationView = {
  id: string;
  name: string;
  devicePort: number;
  path: string;
  protocol: "http" | "https";
  routes: string[];
  description?: string;
  preferred?: number;
  local?: number;
  localOnly: boolean;
  onRun: boolean;
  status?: WebProbeResult;
  busy?: boolean;
  error?: string;
};
export type HeadlessView = { result?: HeadlessDiagnostics; busy?: boolean; error?: string };
export const webActions = ["check", "start", "stop", "browser", "vscode", "copy", "port", "remove"] as const;
export type WebApplicationMessage =
  | { type: "webApp"; action: "headless" }
  | { type: "webApp"; key: string; action: "add" }
  | { type: "webApp"; key: string; id: string; action: (typeof webActions)[number] };
export type ExplorerRow = {
  webApps?: WebApplicationView[];
  service?: ServiceView;
  history?: ReleaseHistoryView;
  /** Numbers and names of releases seen before the history expired. Display only, never an approval. */
  labels?: ReleaseSummary[];
  dependencies?: EnvironmentView;
  key: string;
  projectId: string;
  alias?: string;
  name: string;
  environment: string;
  directory?: string;
  target?: string;
  active: boolean;
  member: boolean;
  app?: ProcessView;
  shell?: ProcessView;
  releaseId?: string;
  integrity?: "verified" | "changed" | "missing";
  files?: number;
  bytes?: number;
  /** Python programs that start with the environment of this release. Missing when it has none for nodes. */
  nodes?: readonly string[];
  checkedAt?: string;
  busy?: boolean;
  error?: string;
};
export type MonitorSample = DeviceSample & { at: number };
export type MonitorInterval = 1 | 2 | 5;
export type MonitorView = {
  status: "connecting" | "live" | "paused" | "error";
  interval: MonitorInterval;
  samples: MonitorSample[];
  error?: string;
};
export type MonitorMessage =
  | { type: "monitor"; action: "pause" | "resume" }
  | { type: "monitor"; action: "interval"; interval: MonitorInterval };
export type RemoteFileEntryView = { name: string; kind: "file" | "directory"; size: number };
export type RemoteFilesView = {
  key: string;
  root: "current" | "shared";
  path: string;
  entries?: RemoteFileEntryView[];
  exists?: boolean;
  busy?: "list" | "upload" | "download";
  progress?: { done: number; total: number };
  message?: string;
  error?: string;
};
export type RemoteFilesMessage = {
  type: "remoteFiles";
  key: string;
} & (
  | { action: "list"; root: "current" | "shared"; path: string }
  | { action: "upload" }
  | { action: "download"; name: string }
);
export type ForwardingView = {
  ports: { localPort: number; remotePort: number; connections: number; error?: string }[];
  error?: string;
  busy?: boolean;
};
export type ForwardPortMessage =
  | { type: "forwardPort"; action: "start"; localPort: number; remotePort: number }
  | { type: "forwardPort"; action: "stop"; localPort: number };
export type RosInstallMessage =
  | { type: "rosInstall"; action: "check" | "plan" }
  | { type: "rosInstall"; action: "install"; digest: string };
export type RosInstallView = {
  distribution: string;
  member: string;
  blocked?: string;
  result?: RosInstallResult;
  progress?: string;
  error?: string;
};
export type AptMessage =
  { type: "aptAction"; action: "check" } | { type: "aptAction"; action: "install"; digest: string };
export type AptView = {
  declarations: {
    name: string;
    owner: string;
    phase: string;
    targetBuild?: boolean;
    version?: string;
    allowChanges: boolean;
  }[];
  status: "empty" | "unchecked" | "checking" | "installing" | "error" | AptPlan["status"];
  plan?: AptPlan;
  error?: string;
  installBlocked?: string;
  installed?: { name: string; version: string }[];
};
export type RegistryMessage = { type: "registryAction"; action: "sample" | "local" | "ssh" };
export type JetPackView = JetPackReport & {
  via?: RegistryMessage["action"];
  matrix: readonly JetPackRelease[];
};
export type ExplorerView = {
  userManager?: UserManagerView;
  jetpack?: JetPackView;
  apt?: AptView;
  rosInstall?: RosInstallView;
  files?: RemoteFilesView;
  forwarding?: ForwardingView;
  headless?: HeadlessView;
  focusDiagnostics?: number;
  orchestration?: OrchestrationView;
  monitor?: MonitorView;
  rows: ExplorerRow[];
  selected: string;
  logKey: string;
  pinned: boolean;
  events: string[];
  output?: string[];
  outputLines?: number;
  architecture?: string;
  error?: string;
};
export const explorerActions = [
  "select",
  "project",
  "native",
  "checkDebugpy",
  "installDebugpy",
  "focus",
  "shell",
  "stop",
  "closeShell",
  "pin",
  "follow",
  "unfollow",
] as const;
// Navigation is read-only. A destination never carries a command or an approval.
export const projectSections = [
  "project",
  "check",
  "history",
  "environment",
  "files",
  "logs",
  "service",
  "uninstall",
] as const;
export const deviceSections = [
  "monitor",
  "headless",
  "jetpack",
  "packages",
  "ros",
  "ports",
  "manager",
  "group",
] as const;
export type ProjectSection = (typeof projectSections)[number];
export type DeviceSection = (typeof deviceSections)[number];
export type ExplorerMessage =
  | { type: "explorer"; action: "open"; section?: DeviceSection }
  | { type: "explorer"; action: "back" | "refresh" }
  | { type: "explorer"; action: "select"; key: string; section?: ProjectSection }
  | { type: "explorer"; action: Exclude<(typeof explorerActions)[number], "select">; key: string };
export type RowSessionMessage = {
  type: "rowSession";
  key: string;
  lane: "app" | "shell";
  action: "show" | "stop";
};
export type FoundationView = {
  explorer?: ExplorerView;
  process?: ProjectProcessView;
  delivery?: ProjectDeliveryView;
  check?: CheckState;
  projectId: string;
  workspace?: string;
  profile?: string;
  profiles: string[];
  device?: string;
  alias?: string;
  members: {
    alias: string;
    name: string;
    environment: string;
    environments?: string[];
    /** Profile bindings are informative. Only the workspace resolver may apply one. */
    profilesByEnvironment?: Record<string, string[]>;
    projectId?: string;
    status?: string;
  }[];
  adapters: string[];
  bindings: { consumer: string; provider?: string; status: string; candidates: string[] }[];
  pending: string[];
  /** Facts about an ordinary project that need no action. */
  notes?: string[];
  dependencies: { key: string; status: string; reason: string; requirements: string[] }[];
  isolation: string[];
  lock: string;
  files?: {
    selected: { path: string; size: number; groups: string[] }[];
    excluded: { path: string; reason: string }[];
    totalBytes: number;
    count: number;
    excludedCount: number;
  };
};
export type ViewState = {
  foundation?: FoundationView;
  deviceSection?: ProjectSection | DeviceSection;
  reviewRequest?: number;
  /** A sidebar request stays stable across monitor, file and service updates. */
  deviceSectionRequest?: number;
  revision: number;
  project: string;
  environment: string;
  environments: string[];
  environmentDetails?: Record<string, string>;
  available: TaskName[];
  requested: TaskName[];
  source: Source;
  discovery?: Discovery;
  ssh?: {
    connected: boolean;
    host?: string;
    error?: string;
    /** The full login terminal of this connection is open. */
    terminal?: boolean;
    workspace?: {
      path: string;
      environment: string;
      state: "missing" | "stale" | "ready";
      sha256?: string;
      changed: boolean;
    };
    workspaceHint?: string;
    canPrepare?: boolean;
    artifacts?: ArtifactView;
    engine?: EngineView;
    deployment?: DeploymentView;
  };
  tab: Tab;
  dirty: boolean;
  loading: boolean;
  error?: string;
  issues?: readonly ProjectIssue[];
  preview?: Preview;
  execution?: Execution;
  canExecute?: boolean;
  executionHint?: string;
};
export type HostMessage =
  | { type: "monitor"; revision: number; monitor: MonitorView }
  | { type: "state"; state: ViewState }
  | {
      type: "progress";
      state: Pick<ViewState, "revision" | "execution" | "canExecute" | "executionHint" | "ssh">;
    };
export type ViewMessage =
  | { type: "selectTarget" | "releaseDetails" }
  | CheckMessage
  | RowSessionMessage
  | { type: "projectUninstall"; key: string }
  | RemoteFilesMessage
  | ForwardPortMessage
  | WebApplicationMessage
  | ServiceMessage
  | UserManagerMessage
  | OrchestrationMessage
  | AcknowledgeAlertMessage
  | ReleaseMessage
  | RegistryMessage
  | AptMessage
  | RosInstallMessage
  | EnvironmentMessage
  | MonitorMessage
  | ExplorerMessage
  | { type: "ready" }
  | { type: "member" | "profile"; name: string }
  | { type: "execute" }
  | { type: "cancel"; id: string }
  | { type: "showLogs" }
  | { type: "environment"; name?: string }
  | { type: "discover" }
  | { type: "inspect"; deviceId: DeviceId }
  | { type: "cancelProbe" }
  | { type: "sshConnect" }
  | { type: "sshReconnect" }
  | { type: "sshDisconnect" }
  | { type: "process"; action: ProcessAction }
  | { type: "projectDirectory" | "projectLinkName" | "projectBuild" | "projectPreview" | "projectDeploy" }
  | { type: "projectDiff"; index: number }
  | { type: "workspaceStatus" }
  | { type: "workspacePrepare" }
  | { type: "artifactSelect"; role: ArtifactRole }
  | { type: "artifactPreview" }
  | { type: "artifactSync" }
  | { type: "engineTask"; operation: EngineOperation }
  | { type: "deploymentTask"; operation: DeploymentOperation }
  | { type: "imageInput"; action: MediaAction }
  | { type: "liveInput"; action: LiveAction }
  | { type: "videoInput"; action: MediaAction }
  | { type: "source" }
  | { type: "scenario"; scenario: Scenario }
  | { type: "tasks"; tasks: TaskName[] }
  | { type: "tab"; tab: Tab }
  | { type: "refresh" }
  | { type: "openYaml"; path?: string; revision: number };

export const scenarioLabels: Record<Scenario, string> = {
  first: "First deployment",
  "after-release": "Release packages installed",
  repeat: "Repeat deployment",
  "model-changed": "Model changed",
};
