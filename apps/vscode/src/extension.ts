import * as vscode from "vscode";
import {
  checkFolders,
  dirtyFiles,
  editorFor,
  localPath,
  matchingEditors,
  moved,
  openedPaths,
  pendingSaves,
  visiblePaths,
  type Folders,
} from "./local-paths.ts";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  Controller,
  FileTransport,
  LocalFilesChanged,
  ProjectTransport,
  localRehearsal,
  type AptPlan,
  type ArtifactRole,
  type ProjectPlan,
  type TransferProgress,
  type Execution,
  type SSHConnection,
} from "@jetanvil/controller";
import {
  parseProject,
  parseProjectV2,
  parseWorkspace,
  parseLock,
  checkLock,
  readYaml,
  ProjectConfigError,
  taskNames,
  type TaskName,
} from "@jetanvil/core";
import { chooseSdk, sdkAdded, sdkExample } from "./visualization-picker.ts";
import { sdkRoot, applySdk } from "./visualization-sdk.ts";
import type { SdkSite } from "@jetanvil/discovery/needs";
import { DebugpySetup, debugpySources } from "./debugpy.ts";
import { DeviceMonitoring } from "./device-monitor.ts";
import { readManifest } from "@jetanvil/discovery/import";
import { manifestDigest, startsNode } from "@jetanvil/discovery/workspace";
import { WorkspaceApt } from "./apt.ts";
import { WorkspaceJetPack } from "./jetpack.ts";
import { ProjectEnvironments, type ProjectEnvironment } from "./environments.ts";
import { allowedServiceAction, serviceInstallBlock, servicePrompt } from "./service.ts";
import {
  canceling,
  deployedLabel,
  gitStatusLabel,
  knownRelease,
  manageableRelease,
  projectSections,
  releaseDeleteProtection,
  serviceRunning,
} from "./protocol.ts";
import { ReleaseDiffDocuments } from "./release-diff.ts";
import { plainLabel } from "./release-metadata.ts";
import { DirectRoots, uninstallReview, confirmUninstall } from "./project-uninstall.ts";
import { checkpointProtections } from "./workspace-checkpoint.ts";
import { serviceGroup, type ServiceGroup } from "./orchestration.ts";
import { HealthAlerts } from "./health.ts";
import { DeviceExplorer } from "./device-explorer.ts";
import { parseMessage, isDeviceId, isScenario, isSelection, isTask } from "./bridge.ts";
import { ArtifactSelection, pickedSource, transferBytes } from "./artifacts.ts";
import { DiscoveryService } from "./discovery.ts";
import { pickCapture, pickStreamFps } from "./camera.ts";
import { loadVideo } from "./video.ts";
import { loadImage } from "./image.ts";
import { EngineSession } from "./engine.ts";
import {
  ImportWizard,
  findWorkspace,
  pickWorkspace,
  loadCatalog,
  foundationView,
  type Catalog,
  type Selection,
} from "./foundation.ts";
import { PreviewClient } from "./client.ts";
import { inspectProjectRos, setupRosProblem } from "./ros-workspace.ts";
import { RosInstallation } from "./ros-install.ts";
import { WorkspaceBuilds } from "./project-build.ts";
import { ProjectDelivery, directoryError, deliveryReview, deliverySummary } from "./project-delivery.ts";
import { LoginTerminal } from "./login-terminal.ts";
import { example, findProjects, markIssue, pickProject, pickSource, same, textFile } from "./files.ts";
import { executionHint, initialView, Inputs } from "./model.ts";
import { ProjectSessions, settled, type Ending } from "./processes.ts";
import { destination } from "@jetanvil/discovery/deployment";
import {
  binaryFileRequest,
  checkBinary,
  deployedProcessRequest,
  processRequest,
  programPython,
  unseenPackages,
  waitingProblem,
} from "./process-request.ts";
import { WorkspacePanel } from "./panel.ts";
import { WebApplications } from "./web-apps.ts";
import { ArgumentHistory, formatArguments, keepArguments, type LaunchArguments } from "./arguments.ts";
import { askPresetName, editArguments } from "./arguments-editor.ts";
import { BackgroundCheck } from "./background-check.ts";
import { checkSetupEntry } from "./process-request.ts";
import { SetupJournal } from "./setup-journal.ts";
import { checkSetupService, discardSetup, publishSetup, recoverSetup } from "./setup-run.ts";
import { setupProgress, setupReview } from "./setup-review.ts";
import { DeviceCheck } from "./device-check.ts";
import { editProject } from "./project-edit.ts";
import { askReview } from "./review-box.ts";
import { argumentsIntro, deployReview, installReview, launchReview } from "./review-prompts.ts";
import { lastLine, tracebackFrames } from "./failure.ts";
import { ReleaseHistory } from "./release-history.ts";
import { RemoteFiles } from "./remote-files.ts";
import { RemoteSession, profile, endpoint, rememberedEndpoint, workspaceParams } from "./remote.ts";
import type {
  ForwardPortMessage,
  RemoteFilesMessage,
  AcknowledgeAlertMessage,
  Binding,
  CheckMessage,
  DeviceId,
  Discovery,
  ExplorerMessage,
  ExplorerRow,
  RowSessionMessage,
  ReleaseMessage,
  ServiceMessage,
  OrchestrationMessage,
  UserManagerMessage,
  AptMessage,
  RosInstallMessage,
  RegistryMessage,
  EnvironmentMessage,
  MonitorMessage,
  EngineOperation,
  DeploymentOperation,
  MediaAction,
  ProcessAction,
  LiveAction,
  Tab,
  ViewMessage,
  ViewState,
} from "./protocol.ts";
import { pickProfile, retainedProfileAlias, reviewProfile, selectTarget } from "./target-selection.ts";
import { projectState, shortcut, type SidebarNode } from "./sidebar.ts";
import { NativeViews, pickEnvironment } from "./views.ts";

const { workspace, window, commands } = vscode;
const logClock = new Intl.DateTimeFormat("en-GB", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  timeZoneName: "shortOffset",
  hourCycle: "h23",
});
const configLimit = 256 * 1024;
/** Both sides read every selected file. Above this size JetAnvil compares only when asked. */
const automaticLimit = 200 * 1024 ** 2;
/** Wait for the last of several saves. */
const saveDelay = 800;
/** Files can change outside VS Code. A start trusts a comparison only this long. */
const freshFor = 10_000;
type Probe = {
  abort: AbortController;
  kind: NonNullable<Discovery["busy"]>;
  step?: string;
  sourceChanged?: ProjectDelivery;
};
/** Every way to start the active project. They share one review and differ in the mode they start. */
type LaunchKind = "run" | "restart" | "debug" | "native";
const launches: Record<string, [kind: LaunchKind, ask?: boolean]> = {
  processStart: ["run"],
  deployRun: ["run"],
  runArguments: ["run", true],
  processRestart: ["restart"],
  deployRestart: ["restart"],
  processDebug: ["debug"],
  nativeDebug: ["native"],
  debugArguments: ["native", true],
};
const envKey = (file: vscode.Uri) => "environment:" + file.toString();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const checkFirst = "Save the project and run Check on this connection before setup.";

// Keep the default choice inert. Show each digest as a separate, searchable
// row and require an explicit choice of the named action.
async function reviewNative(title: string, { detail }: { modal: boolean; detail: string }, action: string) {
  const [warning, ...lines] = detail.split("\n").filter(Boolean);
  const option = { label: action, detail: warning };
  const answer = await window.showQuickPick(
    [{ label: "Cancel" }, option, ...lines.map((label) => ({ label, alwaysShow: true }))],
    {
      title: "JetAnvil · " + title,
      placeHolder: "Review the SSH target and input hashes. Only proceed with trusted files.",
    },
  );
  return answer === option ? action : undefined;
}

class Workspace {
  private readonly views: NativeViews;
  private readonly panel: WorkspacePanel;
  private readonly client: PreviewClient;
  private readonly diagnostics = vscode.languages.createDiagnosticCollection("jetanvil");
  private readonly output = window.createOutputChannel("JetAnvil");
  private uri?: vscode.Uri;
  private selection?: Selection;
  private workspaceCatalog?: Catalog;
  private readonly approvedRoots = new Set<string>();
  private readonly directories = new Map<string, string>();
  private readonly builds = new WorkspaceBuilds();
  private readonly rosInstallation = new RosInstallation();
  private readonly releaseDiff: ReleaseDiffDocuments;
  private delivery?: ProjectDelivery;
  /** Local source of the active Python entry. Other runtimes have no reliable source file. */
  private entry?: string;
  private folders: Folders = new Map();
  private readonly debugpy = new DebugpySetup();
  private readonly check = new BackgroundCheck((signal) => this.compareQuietly(signal));
  /** What another computer needs before it can run the active project. */
  private readonly adaptation: DeviceCheck;
  /** Open documents with changes that are not on disk. */
  private readonly unsaved = new Set<string>();
  private readonly usedArguments: ArgumentHistory;
  /** The last release of each project that did not fail right after its start. */
  private readonly worked = new Map<string, string>();
  private confirming = false;
  private starting = false;
  private readonly wizard: ImportWizard;
  private yaml?: string;
  private inputs = new Inputs();
  private revision = 0;
  /** Counts reloads of the project. A program that ends or a finished comparison raises only the revision. */
  private generation = 0;
  private reviewRequest = 0;
  private timer?: NodeJS.Timeout;
  private current?: ViewState;
  private readonly controller = new Controller();
  private pending?: Promise<Execution>;
  private reload = false;
  private rescan = false;
  private stopped = false;
  private pendingServices?: ReturnType<DeviceExplorer["pollServices"]>;
  private readonly serviceTimer: NodeJS.Timeout;
  private busy?: boolean;
  private enabled?: boolean;
  private readonly devices: DiscoveryService;
  private candidates: Discovery["devices"] = [];
  private probe?: Probe;
  private probeError?: string;
  private pendingProbe?: Promise<unknown>;
  private readonly remote: RemoteSession;
  private readonly login = new LoginTerminal(() => this.redraw());
  private readonly web: WebApplications;
  private readonly remoteFiles = new RemoteFiles();
  private forwardingBusy = false;
  private pageStates?: string;
  private forwardingError?: string;
  private readonly sessions = new ProjectSessions(
    () => {
      const state = this.current;
      if (this.stopped || !state || state.loading || state.revision !== this.revision) return;
      this.publish({ ...state, revision: this.backgroundRevision() });
    },
    (label) => {
      if (this.stopped) return;
      const warning = label + " · Could not confirm termination. Check the SSH host before restarting.";
      this.output.appendLine(warning);
      void window.showWarningMessage(warning);
    },
    () => {
      const state = this.current;
      if (state?.tab === "device" && !state.loading && state.revision === this.revision)
        this.publish(state, false);
    },
    (ending) => void this.safe(() => this.programEnded(ending)),
  );
  private readonly environments = new ProjectEnvironments();
  private readonly healthAlerts = new HealthAlerts();
  private readonly explorer = new DeviceExplorer(this.sessions);
  private readonly monitoring = new DeviceMonitoring((monitor) => {
    const state = this.current;
    const foundation = state?.foundation;
    if (
      this.stopped ||
      !workspace.isTrusted ||
      !this.panel.visible ||
      !this.remote.connected ||
      !state ||
      state.revision !== this.revision ||
      state.tab !== "device" ||
      !foundation?.explorer?.monitor
    )
      return;
    // Keep revisioned task controls and open terminal confirmations valid across ticks.
    this.current = { ...state, foundation: { ...foundation, explorer: { ...foundation.explorer, monitor } } };
    this.panel.updateMonitor(this.current, monitor);
  });
  private readonly artifacts = new ArtifactSelection();
  private readonly engines = new EngineSession();
  private lastHost?: string;
  private choosingMedia = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.releaseDiff = new ReleaseDiffDocuments(context);
    this.usedArguments = new ArgumentHistory(context.workspaceState);
    this.adaptation = new DeviceCheck(context);
    this.views = new NativeViews(context);
    this.serviceTimer = setInterval(() => void this.safe(() => this.pollServices()), 5000);
    this.wizard = new ImportWizard(context, this.output);
    this.panel = new WorkspacePanel(
      context.extensionUri,
      (m) => void this.safe(() => this.receive(m)),
      () => {
        const deployment = this.current?.ssh?.deployment;
        if (
          deployment?.video?.live &&
          deployment.job?.operation === "run" &&
          deployment.job.status === "running"
        )
          this.cancelProbe();
      },
      (visible) => {
        if (!visible) {
          this.sessions.logs.unfollow();
          this.explorer.clearServiceLogs();
        }
        const state = this.current;
        if (state?.foundation?.explorer && state.tab === "device" && state.revision === this.revision)
          this.publish(state, !visible && !!state.foundation.explorer.output);
      },
    );
    this.client = new PreviewClient(context.asAbsolutePath("dist"));
    this.devices = new DiscoveryService(context.asAbsolutePath("dist"));
    this.remote = new RemoteSession(
      context.asAbsolutePath("dist"),
      () => {
        if (!this.stopped) void this.safe(() => this.resetConnection());
      },
      () => this.updateAccess(),
      this.login,
    );
    this.web = new WebApplications(
      this.remote,
      context.workspaceState,
      () => this.redraw(),
      (key, sessionId, pid) => this.sessions.dashboard(key, sessionId, pid),
    );
    this.lastHost =
      rememberedEndpoint(context.workspaceState.get("sshHost")) ??
      rememberedEndpoint(
        workspace.getConfiguration("jetanvil.ssh").inspect<string>("defaultHost")?.globalValue,
      );
    const changes = workspace.createFileSystemWatcher("**/jetanvil.yaml");
    const manifests = workspace.createFileSystemWatcher("**/{jetanvil.workspace.yaml,jetanvil.lock}");
    context.subscriptions.push(
      this.sessions.debugger.register(),
      this.client,
      this.panel,
      this.diagnostics,
      this.output,
      changes,
      manifests,
      manifests.onDidChange((uri) => void this.safe(() => this.diskChanged(uri))),
      manifests.onDidCreate((uri) => this.changed(uri)),
      manifests.onDidDelete((uri) => this.changed(uri)),
      {
        dispose: () => {
          void this.stop();
        },
      },
      workspace.registerTextDocumentContentProvider(example.scheme, {
        provideTextDocumentContent: (uri) => {
          if (same(example, uri)) return this.exampleText();
          for (const language of ["python", "cpp"] as const)
            if (same(sdkExample(language), uri))
              return textFile(
                vscode.Uri.joinPath(this.context.extensionUri, "dist/sdk/examples", basename(uri.path)),
                configLimit,
              );
        },
      }),
      workspace.onDidOpenTextDocument((d) => {
        if (workspace.isTrusted && d.uri.scheme === "file") {
          openedPaths.set(d, localPath(d.uri.fsPath));
          if (openedPaths.get(d) === this.entry) this.entryPaths();
        }
      }),
      workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        const name = document.uri.toString();
        if (document.isDirty) this.unsaved.add(name);
        else this.unsaved.delete(name);
        const path = openedPaths.get(document) ?? document.uri.fsPath;
        if (
          contentChanges.length &&
          (document.uri.scheme !== "file" ||
            /\/jetanvil(?:\.workspace)?\.(?:yaml|lock)$/.test(path) ||
            path === this.uri?.fsPath)
        )
          this.changed(document.uri);
      }),
      workspace.onDidSaveTextDocument((d) => {
        this.unsaved.delete(d.uri.toString());
        this.saved(d.uri);
      }),
      // VS Code also closes documents that no editor shows, minutes after an edit. That must not cancel a
      // running installation. Only closing without saving brings back other content.
      workspace.onDidCloseTextDocument((d) => {
        if (this.unsaved.delete(d.uri.toString()) && !same(example, d.uri)) this.changed(d.uri);
      }),
      changes.onDidChange((uri) => void this.safe(() => this.diskChanged(uri))),
      changes.onDidCreate((uri) => (this.uri ? this.changed(uri) : void this.safe(() => this.discover()))),
      changes.onDidDelete((uri) => {
        if (this.selection) this.changed(uri);
        else if (same(this.uri, uri)) void this.safe(() => this.discover());
      }),
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("jetanvil.checkFilesAutomatically")) {
          this.planCheck();
          this.redraw();
        }
      }),
      workspace.onDidChangeWorkspaceFolders(() => void this.safe(() => this.discover())),
      workspace.onDidGrantWorkspaceTrust(() => {
        if (this.current) this.publish(this.current);
      }),
    );
    const register = (id: string, handler: (arg?: unknown, stamp?: unknown) => unknown) => {
      context.subscriptions.push(
        commands.registerCommand("jetanvil." + id, (arg?: unknown, stamp?: unknown) => {
          if (
            this.probe &&
            ![
              "addVisualizationSdk",
              "cancelProbe",
              "processList",
              "showSession",
              "stopSession",
              "closeSessionShell",
              "processStop",
              "processCloseShell",
              "selectTarget",
              "remoteTerminal",
              "stopStream",
              "showLogs",
              "device",
              "plan",
              "taskPlan",
              "configuration",
              "configurationSources",
              "dependencies",
              "openYaml",
            ].includes(id)
          )
            return;
          if (this.views.issued(arg)) {
            const node = this.views.resolve(arg, this.revision);
            if (!node) return;
            return this.safe(() => this.sidebarAction(id, node, handler));
          }
          // The editor toolbar passes its file. Never start another project after the target changes.
          if (arg instanceof vscode.Uri && (Object.hasOwn(launches, id) || id === "plan")) {
            if (arg.scheme !== "file" || localPath(arg.fsPath) !== this.entry) return;
            return this.safe(() => handler());
          }
          return this.safe(() => handler(arg, stamp));
        }),
      );
    };
    // A tree or status-bar click may arrive after the member or release changes.
    // Command Palette actions always target the current selection.
    const scoped = (id: string, handler: () => unknown) =>
      register(id, (stamp) => {
        if (stamp === undefined || stamp === String(this.revision)) return handler();
      });
    // These actions only accept an element issued by the current tree provider.
    for (const id of [
      "setActiveTarget",
      "showSession",
      "stopSession",
      "closeSessionShell",
      "viewDetails",
      "openResource",
      "openWorkspaceYaml",
      "viewHistory",
      "viewEnvironment",
      "viewLogs",
      "viewGroup",
      "viewUninstall",
      "followSession",
      "unfollowSession",
      "saveArguments",
    ])
      register(id, () => undefined);
    register("selectTarget", () => this.pickTarget());
    // The keyboard shortcut follows the status bar item. Each step keeps its own confirmation.
    register("nextStep", () => {
      const action = this.views.action;
      if (action) return commands.executeCommand(action.command, ...(action.arguments ?? []));
      const f = this.current?.foundation;
      if (f && this.delivery) this.explainLaunch(this.current!, this.delivery);
    });
    scoped("updateProjectLink", () =>
      this.delivery?.pending?.current && this.delivery.pending.linkPending
        ? this.publishFiles(true)
        : undefined,
    );
    scoped("viewService", () => this.delivery && this.inspectMember(this.delivery.key, "service"));
    scoped("checkDevice", () => this.checkDevice());
    scoped("openCheck", () => this.openCheck());
    register("importProject", async () => {
      if (this.controller.activeId) return;
      const result = await this.wizard.run();
      if (result?.workspace) return this.openGroup({ path: result.workspace });
      if (result?.project) return this.load(result.project);
    });
    register("openWorkspace", async () => {
      if (this.controller.activeId) return;
      const file = (await findWorkspace())?.fsPath ?? (await pickWorkspace());
      if (file) return this.openGroup({ path: file });
    });
    register("switchProfile", (arg) => this.switchProfile(typeof arg === "string" ? arg : undefined));
    register("selectMember", (arg, stamp) => {
      if (stamp === undefined || stamp === String(this.revision))
        return this.chooseMember(typeof arg === "string" ? arg : undefined);
    });
    scoped("openEntry", () => this.openEntry());
    register("execute", () => this.execute());
    register("cancel", () => this.cancel());
    register("showLogs", () => this.output.show(true));
    register("discover", () => this.probeDevice());
    register("inspect", (arg) =>
      arg === undefined ? this.pickDevice() : isDeviceId(arg) ? this.probeDevice(arg) : undefined,
    );
    register("cancelProbe", () => this.cancelOperation());
    register("sshConnect", () => this.connect(false));
    register("sshReconnect", () => this.connect(true));
    register("sshDisconnect", () => this.disconnect());
    scoped("remoteTerminal", () => {
      if (workspace.isTrusted && this.remote.connected) this.remote.openTerminal();
    });
    scoped("remoteFiles", () => this.explorerAction({ type: "explorer", action: "open" }, "files"));
    scoped("portForwarding", () => this.explorerAction({ type: "explorer", action: "open" }, "ports"));
    const webTarget = () => this.webReady() && this.delivery?.key;
    scoped("addVisualizationSdk", () => this.addVisualizationSdk());
    scoped("openWebApp", () => {
      const key = webTarget();
      if (key) return this.web.open(key);
    });
    scoped("addWebApp", () => {
      const key = webTarget();
      if (key) return this.web.add(key);
    });
    scoped("checkHeadless", async () => {
      if (!webTarget()) return;
      const opened = await this.explorerAction({ type: "explorer", action: "open", section: "headless" });
      if (opened && webTarget()) return this.web.inspect();
    });
    register("deviceExplorer", (arg) => {
      if (arg === undefined) return this.explorerAction({ type: "explorer", action: "open" });
      const intent = parseMessage(arg, this.current?.revision);
      if (intent?.type === "webApp") return this.webAction(intent);
      if (intent?.type === "forwardPort") return this.forwardAction(intent);
      if (intent?.type === "remoteFiles") {
        const local = (arg as { localUri?: unknown }).localUri;
        return this.remoteFileAction(intent, local instanceof vscode.Uri ? local : undefined);
      }
      if (intent?.type === "monitor") return this.monitorAction(intent);
      if (intent?.type === "acknowledgeAlert") return this.acknowledgeAlert(intent);
      if (intent?.type === "userManager") return this.userManagerAction(intent);
      if (intent?.type === "orchestrationAction") return this.groupAction(intent);
      if (intent?.type === "serviceAction") return this.serviceAction(intent);
      if (intent?.type === "releaseAction") return this.releaseAction(intent);
      if (intent?.type === "check") return this.checkAction(intent);
      if (intent?.type === "projectDiff") return this.comparePreview(intent.index);
      if (intent?.type === "projectUninstall") return this.uninstallProject(intent.key);
      if (intent?.type === "rosInstall") return this.manageRos(intent);
      if (intent?.type === "aptAction") return this.aptAction(intent);
      if (intent?.type === "registryAction") return this.registryAction(intent);
      if (intent?.type === "environmentAction") return this.environmentAction(intent);
      if (intent?.type === "rowSession") return this.rowSession(intent);
      if (intent?.type === "explorer") return this.explorerAction(intent);
    });
    register("refreshDeviceExplorer", () => this.explorerAction({ type: "explorer", action: "refresh" }));
    register("refreshDevice", () => {
      if (
        workspace.isTrusted &&
        !this.stopped &&
        !this.confirming &&
        !this.controller.activeId &&
        this.delivery &&
        this.current?.revision === this.revision &&
        !this.current.loading
      )
        return this.refreshExplorer();
    });
    scoped("projectDirectory", () => this.chooseDirectory());
    scoped("projectLinkName", () => this.chooseLinkName());
    scoped("releaseDetails", () => this.chooseReleaseDetails());
    // Legacy callers may supply options here. Ignore all caller-provided paths,
    // commands and approvals; use only the active project's build and file plan.
    for (const id of ["projectBuild", "projectPreview"])
      register(id, (stamp) => {
        if (typeof stamp !== "string" || stamp === String(this.revision))
          return id === "projectBuild" ? this.buildProject() : this.publishFiles(false);
      });
    scoped("projectDeploy", () => this.publishFiles(true));
    for (const [id, lane] of [
      ["processStop", "app"],
      ["processCloseShell", "shell"],
    ] as const)
      register(id, (stamp) => {
        if (stamp === undefined) return this.stopSession(lane);
        if (stamp === String(this.revision))
          return this.projectAction(lane === "app" ? "stop" : "closeShell");
      });
    for (const action of ["focus", "shell"] as const)
      scoped("process" + action[0]!.toUpperCase() + action.slice(1), () => this.projectAction(action));
    for (const [id, [kind, ask]] of Object.entries(launches)) scoped(id, () => this.runProject(kind, ask));
    scoped("goBack", () => this.goBack());
    for (const action of ["checkDebugpy", "installDebugpy"] as const)
      scoped(action, () => this.projectAction(action));
    scoped("runDeployed", () => this.runDeployed());
    register("processList", () => {
      if (workspace.isTrusted && this.remote.connected) return this.sessions.manage(this.remote.label);
    });
    register("workspaceStatus", () => this.workspaceAction(false));
    register("workspacePrepare", () => this.workspaceAction(true));
    register("artifactPreview", () => this.transfer(false));
    register("artifactSync", () => this.transfer(true));
    register("engineBuild", () => this.engineTask("build"));
    register("engineReuse", () => this.engineTask("reuse"));
    register("engineVerify", () => this.engineTask("verify"));
    register("checkCompatibility", () => this.deploymentTask("check"));
    register("deployApplication", () => this.deploymentTask("deploy"));
    register("chooseImage", () => this.mediaInput("image", "choose"));
    register("useSampleImage", () => this.mediaInput("image", "sample"));
    register("clearImage", () => this.mediaInput("image", "clear"));
    register("chooseVideo", () => this.mediaInput("video", "choose"));
    register("useSampleVideo", () => this.mediaInput("video", "sample"));
    register("clearVideo", () => this.mediaInput("video", "clear"));
    register("chooseLiveSource", () => this.liveInput("choose"));
    register("useSampleStream", () => this.liveInput("sample"));
    register("clearLiveSource", () => this.liveInput("clear"));
    register("setStreamFps", () => this.liveInput("fps"));
    register("stopStream", () => this.liveInput("stop"));
    register("runInference", () => this.deploymentTask("run"));
    register("verifyResult", () => this.deploymentTask("verify"));
    register("openExample", () => this.load(example, true));
    register("selectProject", async () => {
      if (this.controller.activeId) return;
      const file = await this.chosen(() => pickProject());
      if (file) return this.load(file, true);
    });
    register("openYaml", (arg) => this.openYaml(typeof arg === "string" ? arg : undefined));
    register("selectEnvironment", (arg) => this.select(typeof arg === "string" ? arg : undefined));
    register("selectSource", () => this.setSource());
    register("simulate", (arg) =>
      this.setSource(isScenario(arg) ? { kind: "simulation", scenario: arg } : undefined),
    );
    register("refresh", () => this.refresh());
    for (const tab of ["plan", "configuration", "dependencies", "device"] as const)
      register(tab, () => this.show(tab));
    // Project v1 names for the same two tabs.
    register("taskPlan", () => this.show("plan"));
    register("configurationSources", () => this.show("configuration"));
    register("preview", (arg) => this.preview(isTask(arg) ? [arg] : isSelection(arg) ? [...arg] : undefined));
    for (const task of taskNames) register(task, () => this.preview([task]));
  }

  private async sidebarAction(
    id: string,
    node: SidebarNode,
    handler: (arg?: unknown, stamp?: unknown) => unknown,
  ) {
    const { session, target, flags } = node;
    if (session) {
      if (!workspace.isTrusted || !this.remote.connected || !this.sessions.revalidate(session)) {
        if (id === "refreshDevice") return handler();
        return;
      }
      if (id === "showSession") return this.sessions.show(session);
      if (id === "stopSession" || id === "closeSessionShell") {
        if ((id === "stopSession") !== (session.lane === "app")) return;
        return this.sessions.stop(session);
      }
      const launch = Object.hasOwn(launches, id) ? launches[id] : undefined;
      if (launch && session.key === this.delivery?.key && flags?.includes(id))
        return this.runProject(...launch);
      if (id === "saveArguments" && session.key === this.delivery?.key && flags?.includes(id)) {
        const used = this.sessions.get(session.key, "app")?.launch;
        return used && this.savePreset(used.args);
      }
      if (id === "viewDetails" && flags?.includes("inspect"))
        return this.inspectMember(session.key, "project");
      if (id === "viewLogs" && flags?.includes("logs")) return this.inspectMember(session.key, "logs");
      if (id === "openWebApp" && flags?.includes(id) && this.webReady())
        return this.web.open(session.key, node.page);
      if (id === "unfollowSession" && flags?.includes("unfollow"))
        return this.explorerAction({ type: "explorer", action: "unfollow", key: session.key });
      if (id === "followSession" && flags?.includes("follow")) {
        if ((await this.inspectMember(session.key, "logs")) && this.sessions.revalidate(session))
          return this.explorerAction({ type: "explorer", action: "follow", key: session.key });
      }
      return;
    }
    if (id === "setActiveTarget" && target) {
      if (this.current?.loading || this.confirming || flags?.includes("profile")) return;
      if (target.alias) return this.chooseMember(target.alias, target.environment);
      if (target.key === this.current?.foundation?.projectId + "/" + target.environment)
        return this.select(target.environment);
      return;
    }
    if (id === "openWorkspaceYaml" && node.kind === "workspace" && this.selection && workspace.isTrusted) {
      const doc = await workspace.openTextDocument(this.editorUri(vscode.Uri.file(this.selection.path)));
      if (this.views.resolve(node, this.revision) && workspace.isTrusted)
        await window.showTextDocument(doc, { preview: false });
      return;
    }
    if (id === "openResource" && node.section === "service" && this.delivery)
      return this.inspectMember(this.delivery.key, "service");
    if (id === "openResource" && node.section)
      return this.explorerAction({ type: "explorer", action: "open" }, node.section);
    if (id === "viewGroup" && node.kind === "workspace")
      return this.explorerAction({ type: "explorer", action: "open" }, "group");
    if (id === "viewDetails" && target && flags?.includes("inspect"))
      return this.inspectMember(target.key, "project");
    if (id === "viewDetails" && node.kind === "web" && this.delivery)
      return this.inspectMember(this.delivery.key, "project");
    if (id === "openYaml" && target && flags?.includes("inactive") && target.alias) {
      const selection = this.selection;
      if (!selection || !workspace.isTrusted) return;
      const catalog = await loadCatalog(selection, this.approvedRoots);
      const member = catalog.plan.members.find((m) => m.alias === target.alias);
      if (
        !member ||
        member.project.id + "/" + member.environment.name !== target.key ||
        !this.views.resolve(node, this.revision) ||
        selection !== this.selection
      )
        return;
      const file = vscode.Uri.file(join(catalog.roots.get(member.alias)!, "jetanvil.yaml"));
      const doc = await workspace.openTextDocument(this.editorUri(file));
      if (this.views.resolve(node, this.revision) && workspace.isTrusted)
        await window.showTextDocument(doc, { preview: false });
      return;
    }
    if (target && node.kind === "project") {
      const sections = {
        remoteFiles: "files",
        viewHistory: "history",
        viewService: "service",
        viewEnvironment: "environment",
        viewLogs: "logs",
        viewUninstall: "uninstall",
      } as const;
      if (Object.hasOwn(sections, id)) {
        if (id === "viewUninstall" && target.key !== this.delivery?.key) return;
        return this.inspectMember(target.key, sections[id as keyof typeof sections]);
      }
      if (
        !flags?.includes("active") ||
        target.key !== this.current?.foundation?.projectId + "/" + this.current?.environment
      )
        return;
      if (
        !flags.includes(id) &&
        !flags.includes("next-" + id) &&
        ![
          "plan",
          "configuration",
          "dependencies",
          "openYaml",
          "releaseDetails",
          "projectDirectory",
          "projectLinkName",
        ].includes(id)
      )
        return;
    }
    return handler();
  }

  private inspectMember(key: string, section: ViewState["deviceSection"]) {
    const explorer = this.current?.foundation?.explorer;
    if (!explorer?.rows.some((r) => r.member && r.key === key)) return;
    if (section === "logs" && explorer.pinned && explorer.logKey !== key) {
      void window.showInformationMessage(
        "JetAnvil · Unpin logs in Compare Projects before switching the log source.",
      );
      return;
    }
    return this.explorerAction({ type: "explorer", action: "select", key }, section);
  }

  private async stopSession(lane: "app" | "shell") {
    const client = this.remote.client;
    if (!workspace.isTrusted || !client || this.stopped) return;
    const entries = this.sessions
      .list()
      .filter((s) => s.lane === lane && ["running", "starting"].includes(s.view.status));
    const active = this.delivery?.key;
    const inspecting =
      this.current?.tab === "device" ? this.current.foundation?.explorer?.selected : undefined;
    const ref =
      entries.length === 1 && entries[0]!.key === active && (!inspecting || inspecting === active)
        ? entries[0]
        : await this.sessions.pick(lane, this.remote.label);
    if (ref && client === this.remote.client && workspace.isTrusted && !this.stopped)
      return this.sessions.stop(ref);
  }

  private async pickTarget() {
    const state = this.current;
    const f = state?.foundation;
    if (!state || !f || state.loading || this.confirming || state.revision !== this.revision) return;
    if (this.probe) {
      void window.showInformationMessage(
        "JetAnvil · Wait for the current operation before switching targets.",
      );
      return;
    }
    if (!f.members.length) return this.select();
    const choices = f.members.flatMap((member) =>
      (f.profile ? [member.environment] : (member.environments ?? [member.environment])).map(
        (environment) => ({
          label: member.alias,
          environment,
          description: environment,
          detail: [
            member.name,
            member.status,
            member.alias === f.alias && environment === state.environment && "Active target",
          ]
            .filter(Boolean)
            .join(" · "),
        }),
      ),
    );
    const choice = await this.chosen(() =>
      window.showQuickPick(choices, {
        title: "JetAnvil · Select Active Target",
        matchOnDescription: true,
        matchOnDetail: true,
        placeHolder: [f.workspace, f.profile, state.ssh?.connected ? state.ssh.host : "Offline"]
          .filter(Boolean)
          .join(" · "),
      }),
    );
    if (!choice) return;
    if (this.probe) return this.dropped();
    return this.chooseMember(choice.label, choice.environment);
  }

  snapshot() {
    const state = this.current && structuredClone(this.current);
    // This API is visible to other extensions. Only the JetAnvil Webview
    // needs the filename and preview of the user's local media.
    const build = state?.foundation?.delivery?.build;
    if (build) {
      build.log = [];
      build.commands = [];
    }
    const explorer = state?.foundation?.explorer;
    if (explorer?.output) explorer.output = [];
    if (explorer?.files) {
      explorer.files.path = "";
      delete explorer.files.entries;
    }
    for (const row of explorer?.rows ?? []) if (row.service?.logs) row.service.logs.lines = [];
    const image = state?.ssh?.deployment?.image;
    if (image) {
      image.preview = "";
      image.name = "Selected image";
    }
    const video = state?.ssh?.deployment?.video;
    if (video) {
      video.name = video.preview.name = "Selected video";
      video.preview.preview = "";
    }
    return state;
  }
  ready() {
    return this.panel.isReady;
  }
  reviewing() {
    return this.confirming;
  }

  titles() {
    return this.views.titles();
  }

  async stop() {
    this.stopped = true;
    this.check.cancel();
    this.web.reset();
    this.debugpy.clear();
    clearInterval(this.serviceTimer);
    clearTimeout(this.timer);
    this.revision++;
    this.cancel();
    this.cancelProbe();
    await Promise.allSettled([
      this.pending,
      this.pendingProbe,
      this.pendingServices,
      this.monitoring.close(),
      this.sessions.close(),
      this.remote.close(),
      this.builds.clear(),
    ]);
  }

  async safe<T>(action: () => T): Promise<Awaited<T> | undefined> {
    try {
      return await action();
    } catch (error) {
      if (this.stopped) return;
      this.output.appendLine(message(error));
      void window.showErrorMessage("JetAnvil · " + message(error));
    }
  }

  private exampleText() {
    return textFile(vscode.Uri.joinPath(this.context.extensionUri, "dist/data/jetanvil.yaml"), configLimit);
  }

  private async openGroup(selection: Selection, review = false) {
    if (this.probe || this.controller.activeId || !workspace.isTrusted || this.confirming) return;
    const generation = this.generation;
    const before = this.current?.foundation;
    if (selection.path === this.selection?.path) checkFolders(this.folders);
    const catalog = await loadCatalog(selection, this.approvedRoots);
    if (generation !== this.generation || this.stopped) return;
    let alias = selection.alias;
    if (before && selection.path === this.selection?.path && alias) {
      if (catalog.plan.profile !== before.profile) {
        if (review || !retainedProfileAlias(before, catalog)) {
          alias = await this.chosen(() => reviewProfile(before, catalog, this.remote.label));
          if (!alias || this.probe || !workspace.isTrusted) return;
        }
      } else {
        const old = before.members.find((m) => m.alias === alias);
        const next = catalog.plan.members.find((m) => m.alias === alias);
        if (
          !old ||
          !next ||
          old.projectId !== next.project.id ||
          next.environment.name !== (selection.environments?.get(next.project.id!) ?? old.environment)
        )
          throw Error("Workspace membership changed. Reload the configuration before switching.");
      }
    }
    const selected = alias ? catalog.plan.members.find((m) => m.alias === alias) : catalog.plan.members[0];
    if (!selected) throw Error("This project is no longer in the workspace. Select a target again.");
    const root = catalog.roots.get(selected.alias)!;
    return this.load(
      vscode.Uri.file(join(root, "jetanvil.yaml")),
      false,
      { ...selection, alias: selected.alias, profile: catalog.plan.profile },
      catalog,
    );
  }

  private async switchProfile(name?: string, review = name === undefined) {
    const previous = this.selection;
    const view = this.current?.foundation;
    const generation = this.generation;
    if (!previous || !view?.profiles.length || this.confirming || this.current?.loading) return;
    const profile = name ?? (await this.chosen(() => pickProfile(view)));
    if (
      !profile ||
      generation !== this.generation ||
      previous !== this.selection ||
      profile === previous.profile ||
      !view.profiles.includes(profile)
    )
      return;
    return this.openGroup({ ...previous, profile }, review);
  }

  private async chooseMember(name?: string, environment?: string) {
    const previous = this.selection;
    const f = this.current?.foundation;
    const generation = this.generation;
    if (!previous || !f || this.current?.loading || this.confirming) return;
    const alias =
      name ??
      (await this.chosen(() =>
        window.showQuickPick(
          f.members.map((m) => m.alias),
          { title: "JetAnvil · Switch Project" },
        ),
      ));
    if (!alias || previous !== this.selection || generation !== this.generation) return;
    const next = selectTarget(previous, f, alias, environment);
    if (next) return this.openGroup(next);
  }

  async discover() {
    if (same(this.uri, example)) return;
    if (this.controller.activeId) {
      this.rescan = true;
      return;
    }
    const stamp = this.revision;
    if (workspace.isTrusted && !this.uri) {
      const file = await findWorkspace();
      if (stamp !== this.revision) return;
      if (file) return this.openGroup({ path: file.fsPath });
    }
    const files = await findProjects();
    if (stamp !== this.revision) return;
    const last = this.context.workspaceState.get<string>("project");
    const previous = last ? vscode.Uri.parse(last) : undefined;
    const file =
      files.find((uri) => same(this.uri, uri)) ?? files.find((uri) => same(previous, uri)) ?? files[0];
    if (file && same(this.uri, file)) return;
    if (file) return this.load(file);
    // Losing a standalone manifest must not silently terminate a live SSH session.
    if (this.uri && this.remote.connected) return this.refresh();
    this.invalidate();
    this.explorer.reset();
    this.environments.reset();
    void this.builds.clear();
    this.uri = undefined;
    this.selection = undefined;
    this.workspaceCatalog = undefined;
    this.current = undefined;
    this.panel.dispose();
    const closed = Promise.allSettled([this.sessions.close(), this.remote.close()]);
    void commands.executeCommand("setContext", "jetanvil.sshConnected", false);
    void commands.executeCommand("setContext", "jetanvil.canPrepareWorkspace", false);
    void commands.executeCommand("setContext", "jetanvil.artifactReady", false);
    void commands.executeCommand("setContext", "jetanvil.canSync", false);
    this.setRemoteCommands([], []);
    void commands.executeCommand("setContext", "jetanvil.hasImage", false);
    void commands.executeCommand("setContext", "jetanvil.hasVideo", false);
    void commands.executeCommand("setContext", "jetanvil.hasLive", false);
    void commands.executeCommand("setContext", "jetanvil.canStopStream", false);
    this.views.update(undefined);
    void commands.executeCommand("setContext", "jetanvil.projectV2", false);
    void commands.executeCommand("setContext", "jetanvil.canBuildProject", false);
    void commands.executeCommand("setContext", "jetanvil.projectReady", false);
    this.setControls(false, false);
    this.diagnostics.clear();
    await closed;
  }

  private async load(file: vscode.Uri, showLegacyPlan = false, selection?: Selection, catalog?: Catalog) {
    if (this.controller.activeId || this.probe || this.confirming || this.stopped) return;
    const demo = same(file, example);
    // Members of one workspace can share the authenticated session, never the approved file plan.
    const sameGroup = selection && selection.path === this.selection?.path;
    const replacing =
      this.uri && !sameGroup && (!same(this.uri, file) || selection?.path !== this.selection?.path);
    if (replacing && this.remote.connected && !(await this.confirmClose("Replace workspace"))) return;
    this.invalidate();
    if (replacing) {
      this.views.update(undefined);
      void this.builds.clear();
      this.explorer.reset();
      this.environments.reset();
      void this.sessions.close();
      void this.remote.close();
    }
    this.remote.resetWorkspace();
    this.engines.reset();
    this.diagnostics.clear();
    const folders = new Map(catalog?.folders);
    if (workspace.isTrusted && file.scheme === "file") {
      const root = dirname(file.fsPath);
      const real = localPath(root);
      folders.set(root, real);
      // Only translate the folder chosen by the user. The transport still
      // checks every component below it, including the final file.
      if (real !== root) file = vscode.Uri.file(join(real, basename(file.fsPath)));
      for (const doc of workspace.textDocuments) {
        if (doc.uri.scheme === "file" && !openedPaths.has(doc))
          openedPaths.set(doc, localPath(doc.uri.fsPath));
      }
    }
    this.folders = folders;
    this.uri = file;
    this.selection = selection;
    this.workspaceCatalog = catalog;
    this.yaml = undefined;
    this.current = undefined;
    if (!this.remote.connected) this.candidates = [];
    this.probeError = undefined;
    this.inputs = new Inputs();
    if (demo) this.inputs.set("", { kind: "simulation", scenario: "after-release" });
    else void this.context.workspaceState.update("project", file.toString());
    const plan = await this.refresh(demo ? ["deploy"] : ["configure"], undefined, "plan", catalog);
    if (showLegacyPlan && plan && this.uri === file) this.panel.show();
    return plan;
  }

  private invalidate() {
    clearTimeout(this.timer);
    this.check.cancel();
    this.remoteFiles.clear();
    this.explorer.leave();
    this.monitoring.bind(this.remote.client, false);
    this.delivery = undefined;
    this.entry = undefined;
    this.views.setEntry();
    this.debugpy.clear();
    this.artifacts.clear();
    this.engines.clear();
    this.cancelProbe();
    this.client.cancel();
    this.generation++;
    return ++this.revision;
  }

  private setControls(busy: boolean, enabled: boolean) {
    if (busy !== this.busy) void commands.executeCommand("setContext", "jetanvil.busy", busy);
    if (enabled !== this.enabled) void commands.executeCommand("setContext", "jetanvil.canExecute", enabled);
    this.busy = busy;
    this.enabled = enabled;
  }

  private setRemoteCommands(actions: EngineOperation[], deployment: DeploymentOperation[]) {
    for (const op of ["build", "reuse", "verify"] as const)
      void commands.executeCommand(
        "setContext",
        "jetanvil.engine" + op[0]!.toUpperCase() + op.slice(1),
        actions.includes(op),
      );
    for (const [op, id] of [
      ["check", "checkCompatibility"],
      ["deploy", "deployApplication"],
      ["run", "runInference"],
      ["verify", "verifyResult"],
    ] as const)
      void commands.executeCommand("setContext", "jetanvil." + id, deployment.includes(op));
  }

  private publish(state: ViewState, updateTree = true, focusDiagnostics = false) {
    if (this.stopped) return;
    const hint = this.probe
      ? "Waiting for the device operation."
      : executionHint(state, workspace.isTrusted, same(this.uri, example));
    const canExecute = !hint && !this.controller.activeId && !this.reload && !this.rescan;
    const discovery = {
      devices: this.candidates,
      allowed: workspace.isTrusted,
      busy: this.probe?.kind,
      // The last request still has to finish, which can take seconds on a slow route.
      step: this.probe?.abort.signal.aborted ? canceling : this.probe?.step,
      error: this.probeError,
    };
    const ssh = this.remote.view(state, workspace.isTrusted, this.lastHost);
    const demo = same(this.uri, example);
    if (demo || this.uri?.scheme === "file") {
      ssh.artifacts = this.artifacts.view(state, ssh, demo);
      ssh.engine = this.engines.view(state, ssh);
      ssh.deployment = this.engines.deployment.view(state, ssh);
    }
    this.explorer.group?.checkpoint.bind(this.remote.checkpointScope, this.context.workspaceState);
    const observed =
      state.foundation && this.delivery && workspace.isTrusted
        ? this.explorer.view(ssh.connected, this.candidates.find((d) => d.id === "local")?.architecture)
        : undefined;
    if (this.delivery) {
      this.delivery.python = this.environments.get(this.delivery.key);
      this.delivery.ros?.observe(observed?.rows ?? []);
    }
    const foundation: ViewState["foundation"] =
      state.foundation && this.delivery && workspace.isTrusted
        ? this.sessions.decorate(
            state.foundation,
            this.delivery,
            state.dirty ? "Save jetanvil.yaml first." : undefined,
          )
        : state.foundation && { ...state.foundation, explorer: undefined };
    if (foundation && this.delivery && observed) {
      // Whoever deployed here before knows what the device needs.
      if (ssh.connected && ssh.host && this.delivery.view.plan?.previous) this.adaptation.settle(ssh.host);
      foundation.check = this.adaptation.state(ssh.host, ssh.connected && this.differs);
      if (this.delivery.setupRecovery && !state.dirty) {
        (foundation.check ??= {}).recovery = this.delivery.setupRecovery;
      } else if (foundation.check && ssh.host && this.remote.client && !state.dirty) {
        if (foundation.check.view && this.delivery.settings.runtime?.type === "python") {
          const ready = this.setupReady(this.delivery, ssh.host, this.remote.client);
          if (typeof ready === "string") {
            foundation.check.setupBlocked = ready;
            // Once something is deployed, the usual steps stay first and the check does not stand in the way.
            const deployed =
              this.delivery.view.plan?.previous || observed.rows.find((item) => item.active)?.releaseId;
            if (ready === checkFirst && !deployed && this.adaptation.outdated(ssh.host, this.remote.client))
              foundation.check.recheck = true;
          } else foundation.check.setup = true;
        }
      }
      const app = foundation.process;
      if (app?.type === "python" && !app.nativeBlocked && this.remote.client)
        app.debugpy = this.debugpy.view(this.remote.client, processRequest(this.delivery, "native"));
      foundation.explorer = observed;
      if (focusDiagnostics) foundation.explorer.focusDiagnostics = state.revision;
      const explorer = foundation.explorer;
      if (explorer.rows.some((r) => r.history?.releases.length)) {
        const pins = checkpointProtections(this.context.workspaceState);
        for (const { history } of explorer.rows) {
          if (!history) continue;
          history.deleteBlocked = {};
          for (const { releaseId } of history.releases)
            if (pins[releaseId]) history.deleteBlocked[releaseId] = pins[releaseId];
        }
      }
      const { key, release } = this.delivery;
      if (release?.previous) this.remoteFiles.remember(key, release.previous, release.files);
      explorer.files = this.remoteFiles.view(
        this.remote.client,
        explorer.rows.find((r) => r.key === explorer.selected),
      );
      // Retire listeners for stopped or replaced sessions before publishing the port list.
      this.web.decorate(explorer);
      // Pages are rows in Sessions. A forward can fail or recover without any other event.
      const pages = JSON.stringify(
        explorer.rows.map(({ key, webApps }) => [
          key,
          webApps?.map((app) => [app.id, app.local, !!app.error]),
        ]),
      );
      updateTree ||= pages !== this.pageStates;
      this.pageStates = pages;
      if (ssh.connected && this.remote.forwards)
        explorer.forwarding = {
          ports: this.remote.forwards.ports,
          busy: this.forwardingBusy,
          error: this.forwardingError,
        };
      this.environments.decorate(foundation.explorer);
      explorer.rosInstall = this.rosInstallation.view(
        this.delivery,
        this.remote.client,
        foundation.alias ?? state.project,
      );
      this.decorateHealth(
        foundation.explorer.rows,
        !state.loading && !this.probe && !this.confirming && state.revision === this.revision,
      );
      const row = foundation.explorer.rows.find((r) => r.active);
      const serviceBusy = serviceRunning(row?.service?.status);
      if (row?.service) {
        row.service.defaultRestart =
          this.delivery.settings.runtime?.restart === "never" ? "no" : "on-failure";
        row.service.installBlocked ??= serviceInstallBlock(row, this.delivery);
        if (row.service.removeBlocked && row.service.status?.orchestration && !row.service.plan)
          row.service.installBlocked ??= row.service.removeBlocked;
      }
      const conflict = "Stop the background service before launching an interactive application.";
      if (serviceBusy && foundation.process) {
        foundation.process.blocked = conflict;
        foundation.process.debugBlocked = conflict;
        foundation.process.nativeBlocked = conflict;
      }
      if (row?.history) {
        const runtime = this.delivery.settings.runtime;
        row.history.launchBlocked =
          this.delivery.view.blocked ??
          this.delivery.ros?.view.blocked ??
          (serviceBusy
            ? conflict
            : row.busy
              ? "This project is running in another session."
              : !runtime?.entry || !["python", "binary", "ros2"].includes(runtime.type ?? "")
                ? "Set a Python, binary or ROS 2 runtime in jetanvil.yaml."
                : row.app &&
                    (["starting", "stopping"].includes(row.app.status) ||
                      (row.app.status === "running" && row.app.mode !== "run"))
                  ? "Finish the active session before starting a deployed version."
                  : undefined);
      }
    }
    const monitor = this.monitoring.bind(
      workspace.isTrusted ? this.remote.client : undefined,
      !!foundation?.explorer && state.tab === "device" && !state.loading && this.panel.visible,
    );
    if (foundation?.explorer && monitor) foundation.explorer.monitor = monitor;
    this.current = { ...state, foundation, canExecute, executionHint: hint, discovery, ssh };
    if (updateTree) {
      this.setRemoteCommands(ssh.engine?.actions ?? [], ssh.deployment?.actions ?? []);
      void commands.executeCommand("setContext", "jetanvil.hasImage", !!ssh.deployment?.image);
      const video = ssh.deployment?.video;
      const job = ssh.deployment?.job;
      void commands.executeCommand("setContext", "jetanvil.hasVideo", !!video && !video.live);
      void commands.executeCommand("setContext", "jetanvil.hasLive", !!video?.live);
      void commands.executeCommand(
        "setContext",
        "jetanvil.canStopStream",
        !!video?.live &&
          !video.live.stopping &&
          !!video.frame &&
          job?.operation === "run" &&
          job.status === "running",
      );
      void commands.executeCommand("setContext", "jetanvil.sshConnected", ssh.connected);
      void commands.executeCommand("setContext", "jetanvil.projectV2", !!this.delivery);
      void commands.executeCommand(
        "setContext",
        "jetanvil.canBuildProject",
        !!this.delivery?.build?.plan && !state.loading && !state.dirty,
      );
      void commands.executeCommand(
        "setContext",
        "jetanvil.projectReady",
        !!(ssh.connected && this.delivery?.pending && !state.loading && !state.dirty),
      );
      void commands.executeCommand("setContext", "jetanvil.artifactReady", !!ssh.artifacts);
      void commands.executeCommand(
        "setContext",
        "jetanvil.canSync",
        ssh.artifacts?.plan?.current === false && !ssh.artifacts.error,
      );
      void commands.executeCommand(
        "setContext",
        "jetanvil.canPrepareWorkspace",
        !!ssh.canPrepare && !this.probe,
      );
    }
    this.setControls(!!this.controller.activeId || !!this.probe, canExecute);
    if (updateTree) this.views.update(this.current, this.sessions.list());
    this.panel.update(this.current);
  }

  private cancel(id = this.controller.activeId) {
    return !!id && this.controller.cancel(id);
  }

  private cancelProbe() {
    if (!this.probe || this.probe.abort.signal.aborted) return false;
    this.probe.abort.abort();
    return true;
  }

  /** The same for a click, which needs an answer on the screen at once. */
  private cancelOperation() {
    const canceled = this.cancelProbe();
    if (canceled) this.redraw();
    return canceled;
  }

  private async pickDevice() {
    if (!this.candidates.length) await this.probeDevice();
    if (!this.candidates.length || this.controller.activeId || this.probe) return;
    const choice = await this.chosen(() =>
      window.showQuickPick(
        this.candidates.map(({ id, label, architecture }) => ({
          id,
          label,
          description: architecture,
          detail:
            id === "local"
              ? this.remote.connected
                ? "Read-only inspection of the connected SSH host"
                : "Read-only inspection of this VS Code workspace host"
              : "Simulated Jetson inventory and file digests",
        })),
        { title: "JetAnvil · Inspect Device" },
      ),
    );
    if (choice) return this.probeDevice(choice.id);
  }

  /** One operation at a time. Never apply a late response after the project,
   * connection, or environment changes. No mutating RPC is retried. */
  private async deviceOperation<T>(
    kind: NonNullable<Discovery["busy"]>,
    perform: (signal: AbortSignal) => Promise<T>,
    focus = true,
  ): Promise<{ result: T; revision: number } | undefined> {
    if (this.stopped || this.probe || this.controller.activeId) return;
    const state = this.current;
    if (!state || state.loading || state.revision !== this.revision || !state.environment) return;
    const revision = ++this.revision;
    const abort = new AbortController();
    const probe: Probe = { abort, kind };
    this.probe = probe;
    this.probeError = undefined;
    // This operation is what the user asked for. A comparison in the background gives way to it.
    const dropped = this.check.cancel();
    void commands.executeCommand("setContext", "jetanvil.probing", true);
    // Project v2 operations report through native views, Output and terminals.
    if (focus && !state.foundation) this.panel.show();
    this.publish({ ...state, tab: focus && !state.foundation ? "device" : state.tab, revision });
    try {
      if (this.pendingServices) await this.pendingServices;
      // A folder listing holds the project's shared lock. A deployment would find the project busy.
      await this.remoteFiles.idle;
      await this.check.idle;
      // So does the look at the debugger after every deployment. A plain start shares that lock.
      if (kind !== "process") await this.debugpy.idle;
      abort.signal.throwIfAborted();
      const work = perform(abort.signal);
      this.pendingProbe = work;
      const result = await work;
      if (!abort.signal.aborted && revision === this.revision) return { result, revision };
    } catch (error) {
      if (revision !== this.revision || this.stopped) return;
      // A start that deploys first changes its kind on the way.
      const { kind } = probe;
      const issue = abort.signal.aborted
        ? kind === "build"
          ? "Project build canceled."
          : kind === "apt"
            ? "APT operation interrupted. Recheck system packages before retrying."
            : kind === "check"
              ? "Check canceled. Nothing was changed."
              : kind === "environment"
                ? "Python environment action canceled."
                : kind === "process"
                  ? "Process action interrupted. Check the session status."
                  : kind === "project"
                    ? "Transfer interrupted. The active release may have changed. Reconnect if needed and preview again."
                    : kind === "artifacts"
                      ? "Transfer canceled. Preview changes again."
                      : kind === "video"
                        ? "Video selection canceled."
                        : kind === "image"
                          ? "Image selection canceled."
                          : "Device probe canceled."
        : message(error);
      if (kind === "connect" || kind === "workspace") this.remote.error = issue;
      else if (kind === "explorer")
        this.explorer.error = abort.signal.aborted
          ? "Device action canceled. Refresh to check the current release."
          : issue;
      else if (kind === "build" && this.delivery) {
        this.delivery.clear();
        await this.delivery.build?.fail(issue);
      } else if (kind === "project" && this.delivery) {
        this.explorer.invalidate(this.delivery.key);
        this.delivery.clear(issue);
      } else if (kind === "process" && this.delivery) this.delivery.processError = issue;
      else if (kind === "artifacts") this.artifacts.result = { error: issue };
      else this.probeError = issue;
      this.output.appendLine(issue);
      if (
        state.foundation &&
        !abort.signal.aborted &&
        ["project", "build", "connect", "process"].includes(kind)
      )
        void window
          .showErrorMessage("JetAnvil · " + state.project + " · " + issue, "Show Output")
          .then((choice) => {
            if (choice && !this.stopped) this.output.show(true);
          });
    } finally {
      if (this.probe?.abort === abort) {
        // A save can race a comparison refresh or the creation of a new plan.
        // Let the operation finish, then discard approval for that target only.
        const changed = this.probe.sourceChanged;
        if (changed && changed === this.delivery && changed.view.plan) {
          changed.clear("Source files changed. Preview changes again.");
          this.debugpy.clear();
        }
        this.probe = undefined;
        this.pendingProbe = undefined;
        if (!this.stopped) {
          void commands.executeCommand("setContext", "jetanvil.probing", false);
          if (dropped || changed) this.planCheck(changed ? saveDelay : 0);
          if (this.current) this.publish(this.current);
        }
      }
    }
  }

  private async resetConnection() {
    this.web.reset();
    this.rosInstallation.clear();
    void this.builds.disconnect();
    this.debugpy.clear();
    this.releaseDiff.clear();
    this.delivery?.clearDetails();
    this.remoteFiles.clear();
    this.forwardingError = undefined;
    if (
      this.probe &&
      ["environment", "apt", "rosInstall", "process", "explorer", "service", "files"].includes(
        this.probe.kind,
      )
    )
      this.cancelProbe();
    this.monitoring.bind(undefined, false);
    this.explorer.reset();
    this.environments.reset();
    void this.sessions.close();
    this.worked.clear();
    this.delivery?.clear();
    this.planCheck();
    this.engines.reset();
    this.candidates = [];
    this.probeError = undefined;
    this.remote.resetWorkspace();
    if (this.current && (this.current.source.kind !== "runner" || !this.current.source.sshHost)) {
      // A local rehearsal or imported preview can outlive an idle SSH connection.
      this.publish(this.current);
      return;
    }
    this.inputs = new Inputs();
    if (this.uri && this.current) return this.refresh(["configure"], this.current.environment, "device");
  }

  private async connect(reuse: boolean) {
    const state = this.current;
    if (
      !workspace.isTrusted ||
      this.probe ||
      this.controller.activeId ||
      this.remote.connected ||
      this.stopped
    )
      return;
    if (!state) return this.discoverIfNeeded();
    if (state.loading || !state.environment || this.revision !== state.revision) return;
    // Never let workspace settings redirect an SSH connection or choose a local config.
    const sshSettings = workspace.getConfiguration("jetanvil.ssh");
    const config = sshSettings.inspect<string>("configFile")?.globalValue;
    const jumpHosts = sshSettings.inspect("jumpHosts")?.globalValue;
    const input =
      reuse && this.lastHost
        ? this.lastHost
        : await this.chosen(() =>
            window.showInputBox({
              title: "JetAnvil · Connect via SSH",
              prompt: "Use a known host with an SSH key or agent. The bundled Runner runs in memory.",
              placeHolder: "OpenSSH alias or user@host:port",
              value: this.lastHost,
              ignoreFocusOut: true,
              validateInput: (value) => {
                try {
                  profile(value, config, jumpHosts);
                  return undefined;
                } catch (error) {
                  return message(error);
                }
              },
            }),
          );
    if (!input || !workspace.isTrusted) return;
    const settings = profile(input, config, jumpHosts);
    this.remote.error = undefined;
    this.forwardingError = undefined;
    this.candidates = [];
    const reply = await this.deviceOperation("connect", (signal) => this.remote.connect(settings, signal));
    if (!reply || reply.revision !== this.revision || !this.remote.connected) return;
    this.lastHost = endpoint(settings);
    void this.context.workspaceState.update("sshHost", this.lastHost);
    this.candidates = reply.result;
    this.inputs = new Inputs();
    await this.refresh(["configure"], state.environment, state.foundation ? state.tab : "device");
    if (this.current?.foundation?.explorer && this.current.tab === "device") await this.refreshExplorer();
    return structuredClone(this.candidates);
  }

  /** Programs, breakpoints and port forwards change on their own. They make old clicks stale, but must
   * not cancel a review that is open or discard the result of a running operation. Both check the
   * project, connection and release again themselves. */
  private backgroundRevision() {
    return this.probe || this.confirming ? this.revision : ++this.revision;
  }

  /** Ask the user, then make sure that the answer still fits. What ends in the background meanwhile does not
   * matter. A project that was read again does, and then the answer must not vanish without a word. */
  private async chosen<T>(question: () => Thenable<T | undefined>): Promise<T | undefined> {
    const { generation } = this;
    const answer = await question();
    if (answer === undefined || this.stopped) return;
    return generation === this.generation ? answer : this.dropped();
  }

  /** A confirmed action must never end in silence. */
  private dropped(): undefined {
    if (this.stopped) return;
    const text =
      "Nothing was done because the project or connection changed during the review. Choose the action again.";
    this.output.appendLine(text);
    void window.showWarningMessage("JetAnvil · " + text);
  }

  private connectionEffects() {
    return [
      ...this.sessions
        .list()
        .map((s) => s.label + " · " + (s.view.status === "lost" ? "termination unconfirmed" : s.view.status)),
      ...(this.login.active ? ["SSH login terminal"] : []),
      ...(this.remote.forwards?.ports.map((p) => "Forward " + p.localPort + " → " + p.remotePort) ?? []),
    ];
  }

  private async confirmClose(reason: string) {
    const client = this.remote.client;
    const revision = this.revision;
    const affected = this.connectionEffects();
    if (!affected.length) return true;
    this.confirming = true;
    try {
      const accept = {
        label: reason,
        detail: "User services remain managed by systemd. Temporary user sessions may expire.",
      };
      const choice = await window.showQuickPick<vscode.QuickPickItem>(
        [
          { label: "Cancel", detail: "Keep this connection and all sessions." },
          accept,
          { label: "Affected sessions and port forwards", kind: vscode.QuickPickItemKind.Separator },
          ...affected.map((label) => ({ label, alwaysShow: true })),
        ],
        {
          title: "JetAnvil · " + reason + " · " + this.remote.label,
          placeHolder: "Review the connections that will close",
        },
      );
      if (choice !== accept) return false;
      // Fewer sessions than reviewed is fine. Anything new needs another look.
      if (
        !this.stopped &&
        !this.probe &&
        !this.controller.activeId &&
        client === this.remote.client &&
        revision === this.revision &&
        this.connectionEffects().every((label) => affected.includes(label))
      )
        return true;
      this.dropped();
      return false;
    } finally {
      this.confirming = false;
    }
  }

  private async disconnect() {
    if (this.probe || this.confirming || this.controller.activeId || !this.remote.connected || this.stopped)
      return;
    if (!(await this.confirmClose("Disconnect SSH"))) return;
    const closed = Promise.allSettled([this.sessions.close(), this.remote.close()]);
    await this.resetConnection();
    await closed;
    return true;
  }

  private async chooseLinkName() {
    const delivery = this.delivery;
    if (!workspace.isTrusted || !delivery || this.probe || this.stopped || this.confirming) return;
    const current = () =>
      delivery === this.delivery && !this.probe && !this.stopped && !this.confirming && workspace.isTrusted;
    if ((await delivery.chooseLinkName((options) => window.showInputBox(options), current)) && current())
      return this.refresh();
  }

  private async chooseReleaseDetails(): Promise<boolean | undefined> {
    const delivery = this.delivery;
    const revision = this.revision;
    const client = this.remote.client;
    const current = () =>
      workspace.isTrusted &&
      !this.stopped &&
      !this.probe &&
      !this.controller.activeId &&
      this.delivery === delivery &&
      client === this.remote.client &&
      this.current?.revision === revision &&
      revision === this.revision &&
      !this.current.loading &&
      !this.current.dirty;
    if (!delivery || this.confirming || !current()) return;
    const review = !!delivery.pending && !delivery.pending.current;
    this.confirming = true;
    try {
      if (!(await delivery.chooseReleaseDetails((options) => window.showInputBox(options), current)))
        return current() ? undefined : this.dropped();
      if (!current()) return this.dropped();
    } finally {
      this.confirming = false;
    }
    this.publish({ ...this.current!, revision: ++this.revision });
    if (review) return !!(await this.publishFiles(false));
    void window.showInformationMessage(
      "JetAnvil · Release details set for the next new deployment. Select Preview Changes to review.",
    );
    return true;
  }

  private async chooseDirectory() {
    const delivery = this.delivery;
    if (!workspace.isTrusted || !delivery || this.probe || this.stopped) return;
    const value = await window.showInputBox({
      title: "JetAnvil · Set Project Deployment Directory",
      prompt:
        "Dedicated SSH directory for this project and environment only. Leave empty to restore YAML settings.",
      value: this.directories.get(delivery.key) ?? "",
      placeHolder: "apps/dashboard or /srv/jetson/dashboard",
      validateInput: directoryError,
    });
    if (value === undefined) return;
    if (this.probe || delivery !== this.delivery || !workspace.isTrusted) return this.dropped();
    if (
      value &&
      value !== delivery.view.directory &&
      this.explorer.service(delivery.key)?.view.status?.revision
    ) {
      await window.showWarningMessage(
        "Stop, disable and remove the installed service before changing its deployment directory.",
      );
      return;
    }
    if (value && value === delivery.view.directory) return;
    if (value) this.directories.set(delivery.key, value);
    else this.directories.delete(delivery.key);
    return this.refresh();
  }

  private async checkMember(delivery: ProjectDelivery, selection?: Selection) {
    checkFolders(this.folders);
    const unsaved = pendingSaves(workspace.textDocuments, delivery.root, selection?.path).size;
    if (unsaved) throw Error("Save project files and workspace settings before continuing.");
    // Recheck the selected member even when its manifest is outside a watched VS Code root.
    if (selection) {
      const catalog = await loadCatalog(selection, this.approvedRoots);
      const member = catalog.plan.members.find((m) => m.alias === selection.alias);
      if (
        !member ||
        member.project.id !== this.current?.foundation?.projectId ||
        member.environment.name !== this.current?.environment ||
        catalog.roots.get(member.alias) !== delivery.root
      )
        throw Error("Workspace membership changed. Reopen the workspace before continuing.");
      if (delivery.ros?.view.provider) {
        const saved = await loadCatalog(selection, this.approvedRoots, true);
        delivery.ros.recheck(saved, this.directories);
      }
    }
  }

  private monitorAction(intent: MonitorMessage) {
    const state = this.current;
    if (
      this.stopped ||
      !workspace.isTrusted ||
      !this.panel.visible ||
      !this.remote.connected ||
      state?.tab !== "device" ||
      state.revision !== this.revision ||
      !state.foundation?.explorer?.monitor
    )
      return;
    return this.monitoring.control(intent);
  }

  private async userManagerAction({ action }: UserManagerMessage) {
    const state = this.current;
    const client = this.remote.client;
    const host = this.remote.label;
    const manager = this.explorer.manager;
    const ready = () =>
      workspace.isTrusted &&
      !this.stopped &&
      client?.connected &&
      this.remote.client === client &&
      this.explorer.manager === manager &&
      !this.confirming &&
      !this.probe &&
      !this.controller.activeId &&
      state?.revision === this.revision &&
      this.current?.tab === "device" &&
      this.panel.visible;
    if (!client || !host || !state?.foundation?.explorer || state.loading || !ready()) return;
    if (action === "refresh") {
      await this.refreshExplorer();
      return this.current?.foundation?.explorer?.userManager;
    }
    if (!manager?.token || manager.change !== action) return;
    const expected = manager.token;
    const option = {
      label: action === "start" ? "Start temporary user manager" : "End temporary user session",
      description: "root · " + host,
      detail:
        action === "start"
          ? "Dedicated devices only. Services stop automatically after 25 minutes, even after disconnecting."
          : "Only the temporary manager created by JetAnvil can be stopped. Active services block this action.",
    };
    this.confirming = true;
    try {
      const answer = await window.showQuickPick([option, { label: "Cancel" }], {
        title: "JetAnvil · SSH user session",
        placeHolder:
          "This affects the root account on this host. PAM, lingering and autostart stay unchanged.",
      });
      if (answer !== option) return;
    } finally {
      this.confirming = false;
    }
    if (!ready()) return this.dropped();
    const result = await this.deviceOperation(
      "explorer",
      async (signal) => {
        this.explorer.manager = undefined;
        this.explorer.group?.checkpoint.discard();
        try {
          await client.controlUserManager({ action, expected }, signal);
        } finally {
          if (client.connected && !signal.aborted && this.remote.client === client)
            await this.explorer.inspect(client, signal);
        }
      },
      false,
    );
    if (result) return this.current?.foundation?.explorer?.userManager;
  }

  private async refreshExplorer() {
    const client = this.remote.client;
    if (!client || !this.remote.connected) return;
    await this.deviceOperation(
      "explorer",
      async (signal) => {
        await this.explorer.inspect(client, signal);
        if (this.remote.client === client) {
          const registry = this.environments.registry;
          if (registry?.applicable && !this.current?.dirty)
            await registry.inspect(client, "ssh", signal).catch(() => signal.throwIfAborted());
          if (client !== this.remote.client) return;
          // Workspace members may be outside the VS Code file watchers.
          await this.environments.loadLocks(this.context.workspaceState);
          signal.throwIfAborted();
          await this.environments.inspectAll(client, signal);
          // Report APT errors on their own panel. Keep other device tools available.
          if (client === this.remote.client && !signal.aborted && !this.current?.dirty)
            await this.environments.apt
              ?.inspect(client, signal, () => this.publish(this.current!, false))
              .catch(() => signal.throwIfAborted());
        }
        const delivery = this.delivery;
        const plan = delivery?.release ?? delivery?.pending;
        if (client !== this.remote.client || !delivery || !plan) return;
        const row = this.explorer.view(true).rows.find((r) => r.key === delivery.key);
        if (
          !row ||
          row.error ||
          row.directory !== plan.directory ||
          (row.releaseId ?? null) !== plan.previous ||
          (plan.current && row.integrity !== "verified")
        ) {
          delivery.clear("Could not confirm the release baseline. Preview changes again.");
          this.planCheck();
        }
      },
      false,
    );
  }

  private async validateEnvironment(
    entry: ProjectEnvironment,
    signal: AbortSignal,
    deployment?: ExplorerRow,
    lockDigest?: string,
  ) {
    const file = this.uri?.fsPath;
    const environment = this.current?.environment;
    if (!file || !environment) throw Error("Refresh the project first.");
    const selection = this.selection;
    const catalog = selection && (await loadCatalog(selection, this.approvedRoots, true));
    const manifests = new Set([file, selection?.path, entry.versions?.path]);
    for (const root of catalog?.roots.values() ?? []) manifests.add(join(root, "jetanvil.yaml"));
    if (dirtyFiles(workspace.textDocuments, manifests))
      throw Error("Save project and workspace manifests before managing dependencies.");
    const saved = new ProjectEnvironments();
    const active = parseProjectV2(await readManifest(file));
    const settings = active.environments.get(environment)?.settings;
    const node = !catalog && !!settings && (await startsNode(dirname(file), settings));
    saved.configure(active, environment, file, catalog, undefined, node);
    if (deployment) {
      const member = catalog?.plan.members.find((m) => m.alias === deployment.alias);
      const project = catalog ? member?.project : active;
      if (
        !project ||
        project.id !== deployment.projectId ||
        (member?.environment.name ?? environment) !== deployment.environment ||
        destination(project, deployment.environment, this.directories.get(entry.key)).directory !==
          deployment.directory
      )
        throw Error("Deployment settings changed. Refresh Compare Projects.");
      if (project.environments.get(deployment.environment)?.settings.lock?.mode === "frozen") {
        const root = member ? catalog!.roots.get(member.alias)! : dirname(file);
        const path = join(root, "jetanvil.lock");
        if (dirtyFiles(workspace.textDocuments, [path])) throw Error("Save jetanvil.lock first.");
        const lock = parseLock(await readManifest(path, 8 * 1024 * 1024));
        checkLock(lock, project, deployment.environment);
        if (lockDigest !== entry.versions?.current?.digest)
          throw Error("Frozen mode requires the deployed Python lock to match the local lock.");
      }
    }
    if ((!deployment || entry.versions?.view.frozen) && entry.versions && !(await entry.versions.unchanged()))
      throw Error("jetanvil.lock changed. Refresh the workspace before continuing.");
    signal.throwIfAborted();
    if (
      !workspace.isTrusted ||
      this.stopped ||
      this.environments.get(entry.key) !== entry ||
      saved.get(entry.key)?.signature !== entry.signature
    )
      throw Error("The Python environment plan changed. Refresh the workspace and review dependencies.");
  }

  private async versionAction(
    entry: ProjectEnvironment,
    intent: Extract<EnvironmentMessage, { action: "resolve" | "discard" | "apply" | "rollback" }>,
    label: string,
  ) {
    const versions = entry.versions;
    const input = entry.lockInput;
    const state = this.current!;
    const client = this.remote.client;
    if (!client || !versions?.mutable || !input) return;
    if (versions.view.proposal && (intent.action === "resolve" || intent.action === "rollback")) return;
    const { action, key } = intent;
    if (action === "discard" || action === "rollback") {
      if (action === "discard") versions.discard();
      else if (intent.action !== "rollback" || !versions.rollback(intent.digest)) return;
      this.publish({ ...state, revision: ++this.revision });
      return true;
    }

    const { current, proposal } = versions.view;
    const applying = intent.action === "apply";
    if (applying && (!proposal || proposal.target.digest !== intent.digest)) return;
    const rollback = applying && proposal?.kind === "rollback";
    const target = applying ? proposal?.target : undefined;
    const option = {
      label: !applying
        ? "Resolve Python packages"
        : rollback
          ? "Roll back environment"
          : "Install and save jetanvil.lock",
      description: [this.remote.label, label].join(" · "),
      detail: target
        ? [
            target.source === "pypi" ? "PyPI" : "Offline wheels",
            target.platform,
            "Python " + target.pythonVersion,
            "Lock " + target.digest.slice(0, 12),
            ...(current && current.mode !== target.mode ? [current.mode + " → " + target.mode] : []),
            target.packages.length + " wheels",
            ...proposal!.changes.map(
              (c) =>
                c.name +
                " " +
                (c.from ?? "new") +
                " → " +
                (c.to ?? "removed") +
                (c.repacked ? " (new SHA-256)" : ""),
            ),
          ].join(" · ")
        : entry.describe(input.mode),
    };
    this.confirming = true;
    try {
      const answer = await window.showQuickPick([option, { label: "Cancel" }], {
        title: "JetAnvil · " + option.description,
        placeHolder: !applying
          ? "Resolve trusted wheels in a temporary directory on the SSH host? This will not change the lock."
          : rollback
            ? "Verify the previous environment and restore its lock for new sessions? Running processes keep their interpreter."
            : "Install trusted wheels in a separate environment and write the local lock? Running processes will not restart.",
      });
      if (answer !== option) return;
    } finally {
      this.confirming = false;
    }
    const guard = () => {
      if (
        this.stopped ||
        !workspace.isTrusted ||
        this.remote.client !== client ||
        this.environments.get(key) !== entry ||
        this.current?.foundation?.explorer?.selected !== key ||
        this.current.tab !== "device" ||
        dirtyFiles(workspace.textDocuments, [versions.path])
      )
        throw Error("Project or SSH session changed. Review the lock again.");
    };
    if (state.revision !== this.revision || this.probe) return this.dropped();
    guard();
    const reply = await this.deviceOperation(
      "environment",
      async (signal) => {
        versions.view.busy = !applying ? "resolving" : rollback ? "restoring" : "applying";
        versions.view.message = versions.view.error = undefined;
        this.publish(this.current!, false);
        const validate = () => this.validateEnvironment(entry, signal);
        try {
          if (intent.action === "apply") {
            const result = await versions.apply(client, intent.digest, signal, validate, guard);
            entry.bindLock(result);
            if (client === this.remote.client && this.environments.get(key) === entry) {
              this.sessions.logs.event(
                key,
                (rollback ? "Restored Python lock " : "Applied Python lock ") + intent.digest.slice(0, 12),
              );
              if (this.delivery?.key === key && this.current?.foundation) {
                this.current.foundation.lock = this.delivery.lockStatus();
                this.delivery.clear("Python lock changed. Preview changes to publish a new version.");
              }
              await this.rememberPythonSource(entry);
            }
            return result;
          }
          await validate();
          guard();
          await versions.resolve(client, input, signal);
          await validate();
          guard();
          return versions.view.proposal ?? true;
        } catch (error) {
          if (!applying) versions.discard();
          versions.view.error = signal.aborted
            ? "Lock operation canceled. Check the environment before retrying."
            : message(error);
          if (client === this.remote.client && this.environments.get(key) === entry)
            this.sessions.logs.event(
              key,
              signal.aborted ? "Python lock operation canceled." : "Python lock operation failed.",
            );
          return;
        } finally {
          versions.view.busy = undefined;
        }
      },
      false,
    );
    return reply?.result;
  }

  /** Re-read every active manifest, including members outside the editor's file watchers. */
  private async validateRequirements(signal: AbortSignal, apt?: WorkspaceApt) {
    const registry = this.environments.registry;
    const file = this.uri?.fsPath;
    const environment = this.current?.environment;
    if (!file || !environment) throw Error("Refresh the project first.");
    const selection = this.selection;
    const catalog = selection && (await loadCatalog(selection, this.approvedRoots, true));
    const project = parseProjectV2(await readManifest(file));
    const paths = new Set([file, selection?.path]);
    for (const root of catalog?.roots.values() ?? []) paths.add(join(root, "jetanvil.yaml"));
    if (dirtyFiles(workspace.textDocuments, paths))
      throw Error("Save all project and workspace manifests before checking dependencies.");
    signal.throwIfAborted();
    if (
      !workspace.isTrusted ||
      this.stopped ||
      !registry ||
      registry !== this.environments.registry ||
      registry.signature !== new WorkspaceJetPack(project, environment, catalog).signature
    )
      throw Error("Workspace requirements changed. Refresh and review JetPack compatibility.");
    if (
      apt &&
      (apt !== this.environments.apt ||
        apt.signature !== new WorkspaceApt(project, environment, file, catalog).signature)
    )
      throw Error("Workspace APT requirements changed. Refresh and review system packages.");
  }

  private async registryAction({ action }: RegistryMessage) {
    const state = this.current;
    const registry = this.environments.registry;
    const client = this.remote.client;
    if (
      !workspace.isTrusted ||
      !registry?.applicable ||
      state?.tab !== "device" ||
      !state.foundation?.explorer ||
      state.dirty ||
      this.confirming ||
      (action === "ssh") !== !!client
    )
      return;
    const reply = await this.deviceOperation(
      "explorer",
      async (signal) => {
        await this.validateRequirements(signal);
        if (registry !== this.environments.registry || client !== this.remote.client)
          throw Error("Device changed. Refresh Compare Projects.");
        this.explorer.error = undefined;
        if (action === "ssh") return registry.inspect(client!, action, signal);
        return this.devices.checkHost(registry, action, workspace.isTrusted, signal);
      },
      false,
    );
    return reply?.result?.status;
  }

  /** Always probe the authenticated host again. A previous check may be a local preview or a sample. */
  private async requireTarget(signal: AbortSignal, apt?: WorkspaceApt, additions?: AptPlan["install"]) {
    const registry = this.environments.registry;
    const client = this.remote.client;
    if (!registry || !client) throw Error("Refresh the project and SSH connection.");
    if (!registry.applicable && !apt && !this.selection) return;
    await registry.requireMatch(client, signal, additions);
    await this.validateRequirements(signal, apt);
    if (registry !== this.environments.registry || client !== this.remote.client)
      throw Error("Device changed. Check JetPack compatibility again.");
  }

  /** Always require a new, host-owned approval for the full set, including transitive packages. */
  private async approveApt(apt: WorkspaceApt, digest: string, signal: AbortSignal) {
    const client = this.remote.client;
    const host = this.remote.label;
    if (!client || !host || !client.connected) throw Error("Connect to the SSH host first.");
    const plan = apt.review(client, digest);
    const option = {
      label: "Install missing packages",
      description: host + " · " + plan.architecture,
      detail:
        plan.install.length + " new system packages for this workspace. Package scripts can run as root.",
    };
    const entries = plan.install.map((p) => ({
      label: p.name,
      description: p.version,
      detail:
        apt.declarations
          .filter((d) => d.name === p.name && (d.phase !== "build" || d.targetBuild))
          .map((d) => d.owner)
          .join(", ") || "Dependency added by APT",
    }));
    this.confirming = true;
    try {
      const answer = await window.showQuickPick([{ label: "Cancel" }, option, ...entries], {
        title: "JetAnvil · APT on " + host + " · " + digest.slice(0, 12),
        placeHolder: "Review all versions below. Install on this device using its configured repositories?",
      });
      if (answer !== option) return;
    } finally {
      this.confirming = false;
    }
    await this.requireTarget(signal, apt, plan.install);
    if (client !== this.remote.client || !client.connected) throw Error("SSH connection changed.");
    const result = await apt.install(client, digest, signal, () => this.publish(this.current!, false));
    if (client !== this.remote.client || apt !== this.environments.apt)
      throw Error("Recheck APT on the selected host.");
    const line =
      "APT · " + host + " · Verified " + plan.install.map((p) => p.name + "=" + p.version).join(", ");
    this.output.appendLine(line);
    for (const key of new Set(
      apt.definition.declarations.filter((d) => d.phase !== "build" || d.targetBuild).map((d) => d.owner),
    ))
      this.sessions.logs.event(key, line);
    return result;
  }

  private async manageRos(intent: RosInstallMessage) {
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    if (
      !workspace.isTrusted ||
      !state?.foundation?.explorer?.rosInstall ||
      state.tab !== "device" ||
      state.dirty ||
      !client?.connected ||
      !host ||
      !delivery?.ros ||
      this.confirming
    )
      return;

    const reply = await this.deviceOperation(
      "rosInstall",
      async (signal) => {
        const validate = async () => {
          await delivery.savedProject();
          await this.validateRequirements(signal);
          if (delivery !== this.delivery || client !== this.remote.client || !workspace.isTrusted)
            throw Error("Device or project changed. Preview ROS 2 again.");
        };
        await validate();
        if (intent.action === "install") {
          const plan = this.rosInstallation.review(delivery, client, intent.digest);
          const option = {
            label: "Install ROS 2 " + plan.distribution,
            description: host + " · " + plan.architecture,
            detail:
              plan.packages!.length +
              " signed packages · /opt/ros/" +
              plan.distribution +
              " · " +
              intent.digest.slice(0, 12),
          };
          this.confirming = true;
          try {
            const choice = await window.showQuickPick(
              [{ label: "Cancel" }, option, ...plan.packages!.map((label) => ({ label }))],
              {
                title: "JetAnvil · Install a shared ROS 2 environment on " + host + "?",
                placeHolder:
                  "Review the versions below. Requires root. Existing installations will be preserved.",
              },
            );
            if (choice !== option) return;
          } finally {
            this.confirming = false;
          }
          await validate();
          await this.requireTarget(signal);
        }
        const result = await this.rosInstallation.run(delivery, client, intent, signal, (line) => {
          if (line) this.output.appendLine("ROS 2 · " + host + " · " + line);
          if (this.current) this.publish(this.current, false);
        });
        this.output.appendLine("ROS 2 · " + host + " · " + (result.error ?? result.status));
        return result;
      },
      false,
    );
    return reply?.result;
  }

  private async aptAction(intent: AptMessage) {
    const state = this.current;
    const apt = this.environments.apt;
    const client = this.remote.client;
    if (
      !workspace.isTrusted ||
      !state?.foundation?.explorer ||
      state.tab !== "device" ||
      state.dirty ||
      !client?.connected ||
      !apt ||
      this.confirming ||
      !apt.definition.requirements.length ||
      apt.definition.blocked
    )
      return;
    const reply = await this.deviceOperation(
      "apt",
      async (signal) => {
        await this.validateRequirements(signal, apt);
        if (client !== this.remote.client) throw Error("SSH connection changed.");
        if (intent.action === "install") return this.approveApt(apt, intent.digest, signal);
        return apt.inspect(client, signal, () => this.publish(this.current!, false));
      },
      false,
    );
    return reply?.result;
  }

  /** Check declared deployment/runtime prerequisites before writes or stopping an existing process. */
  private async prepareTarget(
    key: string,
    phase: "build" | "deploy" | "run",
    signal: AbortSignal,
    readOnly = false,
  ) {
    const apt = this.environments.apt;
    await this.requireTarget(signal, apt?.affects(key, phase) ? apt : undefined);
    if (!apt?.affects(key, phase)) return;
    const client = this.remote.client;
    if (!client?.connected) throw Error("Connect to the SSH host first.");
    const plan = await apt.inspect(client, signal, () => this.publish(this.current!, false));
    signal.throwIfAborted();
    if (client !== this.remote.client || apt !== this.environments.apt)
      throw Error("Recheck system packages.");
    this.publish(this.current!, false);
    const { error, status } = apt.view;
    if (!plan || status === "blocked")
      throw Error(
        (error ?? "Workspace APT requirements conflict.") +
          " Check Compare Projects → Device → System packages.",
      );
    if (status === "ready") return;
    // Do not install unrelated packages when this member's phase is already satisfied.
    const needed = apt.definition.declarations.filter((d) => d.owner === key && d.phase === phase);
    if (needed.every((d) => plan.packages.some((p) => p.name === d.name && p.status === "installed"))) return;
    if (readOnly) throw Error("Install system packages separately in Compare Projects before setup.");
    if (!(await this.approveApt(apt, plan.digest, signal)))
      throw Error("System package installation canceled. Review System packages in Compare Projects.");
  }

  private async rememberPythonSource(entry: ProjectEnvironment) {
    try {
      await this.environments.rememberSource(entry);
    } catch {
      void window.showWarningMessage(
        "JetAnvil could not save the Python package source. Check the selection after reconnecting.",
      );
    }
  }

  private async environmentAction(intent: EnvironmentMessage) {
    const state = this.current;
    const view = state?.foundation?.explorer;
    const client = this.remote.client;
    const { key, action } = intent;
    const row = view?.rows.find((r) => r.key === key);
    const entry = this.environments.get(key);
    if (
      !workspace.isTrusted ||
      !client ||
      !this.remote.connected ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      !state ||
      state.loading ||
      state.dirty ||
      state.revision !== this.revision ||
      state.tab !== "device" ||
      view?.selected !== key ||
      !row?.member ||
      !entry?.spec
    )
      return;
    if (action === "source") {
      if (entry.versions?.view.state === "invalid" || entry.versions?.view.proposal) return;
      const changed = entry.spec.source !== intent.source;
      this.environments.setSource(key, intent.source);
      if (changed && entry.versions?.current && this.delivery?.key === key) {
        this.delivery.clear("Package source changed. Preview changes to verify the selected environment.");
        this.planCheck();
      }
      this.publish({ ...state, revision: ++this.revision });
      await this.rememberPythonSource(entry);
      return true;
    }
    if (
      intent.action === "resolve" ||
      intent.action === "discard" ||
      intent.action === "rollback" ||
      intent.action === "apply"
    )
      return this.versionAction(entry, intent, [row.alias ?? row.name, row.environment].join(" · "));
    if (entry.blocked || entry.versions?.view.proposal) return;
    const install = action === "install" && entry.view.status !== "ready";
    if (install) {
      if (entry.view.status === "changed") return;
      const option = {
        label: "Install dependencies",
        description: [this.remote.label, row.alias ?? row.name, row.environment].join(" · "),
        detail: entry.summary,
      };
      this.confirming = true;
      try {
        const answer = await window.showQuickPick([option, { label: "Cancel" }], {
          title: "JetAnvil · " + option.description,
          placeHolder: "Only install packages you trust. Their code can run as the SSH user.",
        });
        if (answer !== option) return;
      } finally {
        this.confirming = false;
      }
      if (
        state.revision !== this.revision ||
        this.remote.client !== client ||
        !workspace.isTrusted ||
        this.stopped ||
        this.probe ||
        this.environments.get(key) !== entry
      )
        return this.dropped();
    }
    const reply = await this.deviceOperation(
      "environment",
      async (signal) => {
        if (install) await this.validateEnvironment(entry, signal);
        if (this.remote.client !== client) throw Error("SSH connection changed.");
        try {
          const result = await entry.update(client, install, signal, () =>
            this.publish(this.current!, false),
          );
          if (client !== this.remote.client || this.environments.get(key) !== entry) return;
          this.sessions.logs.event(
            key,
            "Python environment · " + result.status + (result.reused ? " · reused" : ""),
          );
          return result;
        } catch (error) {
          if (client === this.remote.client && this.environments.get(key) === entry)
            this.sessions.logs.event(
              key,
              signal.aborted ? "Python environment canceled." : "Python environment action failed.",
            );
          throw error;
        }
      },
      false,
    );
    if (reply?.result?.status === "ready" && this.delivery?.key === key && this.delivery.release)
      void this.debugpyAction(false);
    return reply?.result;
  }

  private get healthNotifications() {
    return (
      workspace.getConfiguration("jetanvil.health").inspect<boolean>("notifications")?.globalValue ?? true
    );
  }

  private acknowledgeAlert({ key, id }: AcknowledgeAlertMessage) {
    const state = this.current;
    const view = state?.foundation?.explorer;
    if (
      !workspace.isTrusted ||
      !this.remote.connected ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state?.tab !== "device" ||
      state.loading ||
      state.revision !== this.revision ||
      view?.selected !== key ||
      view.rows.find((r) => r.key === key)?.service?.diagnostics?.alert?.id !== id ||
      !this.healthAlerts.acknowledge(key, id)
    )
      return;
    this.publish({ ...state, revision: ++this.revision });
    return true;
  }

  private decorateHealth(rows: ExplorerRow[], settled: boolean) {
    const client = this.remote.client;
    const notices = this.healthAlerts.decorate(rows, client, settled);
    for (const { key, revision, title, severity } of notices) {
      const row = rows.find((r) => r.key === key)!;
      const message = [
        "JetAnvil",
        this.remote.label,
        row.alias ?? row.projectId,
        row.environment,
        title,
      ].join(" · ");
      this.output.appendLine(message);
      if (!this.healthNotifications) continue;
      void this.safe(async () => {
        const action = "Open diagnostics";
        const selected = await (severity === "error"
          ? window.showErrorMessage(message, action)
          : severity === "warning"
            ? window.showWarningMessage(message, action)
            : window.showInformationMessage(message, action));
        // A notification can outlive the connection or the installed release.
        if (
          selected === action &&
          client === this.remote.client &&
          this.explorer.service(key)?.view.status?.revision === revision &&
          (await this.explorerAction({ type: "explorer", action: "select", key, section: "service" })) &&
          client === this.remote.client &&
          this.current?.tab === "device" &&
          this.current.foundation?.explorer?.selected === key
        )
          this.publish(this.current, false, true);
      });
    }
  }

  private async pollServices() {
    const client = this.remote.client;
    const canPoll = () =>
      !!client &&
      workspace.isTrusted &&
      !this.stopped &&
      !this.probe &&
      !this.confirming &&
      !this.controller.activeId &&
      ((this.panel.visible && this.current?.tab === "device") || this.healthNotifications) &&
      this.current?.revision === this.revision &&
      !this.current.loading &&
      !!this.current.foundation?.explorer &&
      this.remote.client === client &&
      client.connected;
    if (!client || !canPoll() || this.pendingServices) return;
    const background = !this.panel.visible || this.current?.tab !== "device";
    const pending = this.explorer.pollServices(client, canPoll, background);
    this.pendingServices = pending;
    try {
      const update = await pending;
      if (!update || !canPoll()) return;
      if (update === "changed") this.publish({ ...this.current!, revision: ++this.revision });
      else this.publish(this.current!, false);
    } finally {
      this.pendingServices = undefined;
    }
  }

  private async checkSavedGroup(group?: ServiceGroup) {
    const selection = this.selection;
    if (!selection && !group) return;
    if (selection) {
      const catalog = await loadCatalog(selection, this.approvedRoots, true);
      const saved = serviceGroup(catalog, this.directories);
      if (!saved && !group) return;
      const manifests = new Set([
        selection.path,
        ...[...catalog.roots.values()].map((p) => join(p, "jetanvil.yaml")),
      ]);
      if (dirtyFiles(workspace.textDocuments, manifests))
        throw Error("Save the workspace and project manifests before changing service orchestration.");
      if (group?.matches(saved)) return;
    }
    throw Error(
      "The service graph or deployment directories changed. Reopen the workspace before continuing.",
    );
  }

  private async workspaceRelease(
    action: Exclude<OrchestrationMessage["action"], "start" | "stop">,
    group: ServiceGroup,
    rows: ExplorerRow[],
    ready: () => boolean,
    live: () => boolean,
  ) {
    const client = this.remote.client;
    const host = this.remote.label;
    const { progress, checkpoint, steps } = group;
    if (!client || !host || !steps.length || progress.busy) return;
    const selection = action === "check" ? undefined : checkpoint.prepare(rows, action);
    if (action !== "check" && !selection) return;
    if (action === "checkpoint" || action === "rollback") {
      const restore = action === "rollback";
      const option = {
        label: restore ? "Roll back workspace" : "Save healthy checkpoint",
        description: host + " · " + (this.current?.foundation?.profile ?? "Workspace"),
        detail: steps
          .map(({ alias }, i) => {
            const pin = selection![i]!;
            return (
              alias +
              " · " +
              (restore ? pin.expectedCurrent.slice(0, 12) + " → " : "") +
              pin.releaseId.slice(0, 12)
            );
          })
          .join("  /  "),
      };
      this.confirming = true;
      try {
        const answer = await window.showQuickPick([option, { label: "Cancel" }], {
          title: "JetAnvil · Workspace orchestration",
          placeHolder: restore
            ? "Interrupt all listed services, restore their releases and Python locks, then start and check every member?"
            : "Save this healthy set in this VS Code workspace? This replaces the previous checkpoint for this profile and host.",
        });
        if (answer !== option) return;
      } finally {
        this.confirming = false;
      }
    }
    if (!ready()) return this.dropped();
    const reply = await this.deviceOperation(
      "service",
      async (signal) => {
        const guard = () => {
          signal.throwIfAborted();
          if (!live() || this.probe?.abort.signal !== signal)
            throw Error("Workspace or SSH connection changed. Refresh Compare Projects.");
        };
        const update = () => this.publish(this.current!, false);
        const event = (text: string) => {
          for (const { key } of steps) this.sessions.logs.event(key, text);
        };
        progress.busy = action;
        progress.message = progress.error = undefined;
        let dispatched = false;
        try {
          if (action !== "check") checkpoint.discard();
          update();
          await this.checkSavedGroup(group);
          guard();
          if (action === "check")
            return await group.check((key) => this.explorer.service(key), client, signal, guard, update);
          const members = selection!;
          if (action !== "checkpoint") await this.requireTarget(signal);
          for (const [index, step] of steps.entries()) {
            const entry = this.environments.get(step.key);
            const row = rows.find((r) => r.key === step.key);
            if (!entry || !row) throw Error("Refresh the workspace before managing releases.");
            await this.validateEnvironment(entry, signal, row, members[index]!.lockDigest ?? undefined);
            guard();
          }
          await this.checkSavedGroup(group);
          guard();
          if (action === "rollback") {
            this.delivery?.clear();
            this.remoteFiles.clear();
            this.explorer.clearServiceLogs();
            dispatched = true;
            await client.rollbackWorkspace(members, signal);
            guard();
            progress.message = "Restored all workspace releases. All services passed their health checks.";
            event("Workspace rollback · Healthy");
          } else {
            const pins = await client.verifyWorkspace(members, signal);
            guard();
            if (action === "checkpoint") {
              await checkpoint.save(pins);
              guard();
              progress.message = "Saved a healthy workspace checkpoint.";
              event("Workspace checkpoint saved");
            } else {
              checkpoint.approve(members);
            }
          }
          return { action, completed: steps.map(({ alias }) => alias) };
        } catch (error) {
          checkpoint.discard();
          progress.error = signal.aborted
            ? "Operation interrupted. Check all service and release versions before retrying."
            : message(error);
          this.output.appendLine("Workspace · " + progress.error);
          if (dispatched) event("Workspace rollback · " + progress.error);
        } finally {
          // A lost reply can follow a successful switch. Never replay a write
          // or reuse the per-project launch and rollback approvals from before it.
          if (dispatched && this.explorer.group === group) {
            for (const { key } of steps) {
              this.explorer.invalidate(key, "Workspace versions require verification");
              this.explorer.service(key)?.invalidate();
            }
            if (live() && !signal.aborted) {
              try {
                await this.explorer.inspect(client, signal);
              } catch {
                progress.error = (progress.error ?? "") + " Refresh to verify all deployed versions.";
              }
            }
          }
          progress.busy = progress.current = undefined;
        }
      },
      false,
    );
    return reply?.result;
  }

  private async groupAction({ action }: OrchestrationMessage) {
    const state = this.current;
    const view = state?.foundation?.explorer;
    const client = this.remote.client;
    const host = this.remote.label;
    const group = this.explorer.group;
    if (!state || !view?.orchestration || !group || !host || !client || state.dirty || state.loading) return;
    const live = () =>
      workspace.isTrusted &&
      !this.stopped &&
      this.remote.client === client &&
      client.connected &&
      this.explorer.group === group &&
      this.current?.tab === "device";
    const ready = () =>
      live() &&
      !this.probe &&
      !this.confirming &&
      !this.controller.activeId &&
      this.revision === state.revision;
    if (!ready()) return;
    if (this.pendingServices) await this.pendingServices;
    if (!ready()) return;
    if (action !== "start" && action !== "stop")
      return this.workspaceRelease(action, group, view.rows, ready, live);
    const members = group.prepare(action, view.rows, (key) => this.explorer.service(key));
    if (!members) return;
    const option = {
      label: action === "start" ? "Start group" : "Stop group",
      description: host + " · " + (state.foundation?.profile ?? "Workspace"),
      detail: members
        .map(
          (s) =>
            s.alias +
            "/" +
            s.target.environment +
            " (" +
            (s.service.view.status?.releaseId?.slice(0, 12) ?? "not installed") +
            ")",
        )
        .join(" → "),
    };
    this.confirming = true;
    try {
      const answer = await window.showQuickPick([option, { label: "Cancel" }], {
        title: "JetAnvil · Workspace orchestration",
        placeHolder:
          action === "start"
            ? "Start pinned releases in order? Healthy services stay running. A failed check stops further starts."
            : "Stop installed services in reverse order? Autostart settings stay unchanged.",
      });
      if (answer !== option) return;
    } finally {
      this.confirming = false;
    }
    if (!ready()) return this.dropped();
    const result = await this.deviceOperation(
      "service",
      async (signal) => {
        const guard = () => {
          signal.throwIfAborted();
          if (
            !live() ||
            this.probe?.abort.signal !== signal ||
            members.some((m) => this.explorer.service(m.key) !== m.service)
          )
            throw Error("The workspace or SSH connection changed.");
        };
        try {
          await this.checkSavedGroup(group);
          if (action === "start") await this.requireTarget(signal);
          guard();
        } catch (error) {
          group.progress.message = undefined;
          group.progress.error = message(error);
          return;
        }
        group.checkpoint.discard();
        return group.run(
          action,
          members,
          client,
          signal,
          guard,
          () => this.publish(this.current!, false),
          (key, text) => this.sessions.logs.event(key, text),
        );
      },
      false,
    );
    return result?.result;
  }

  private async serviceAction(intent: ServiceMessage) {
    const state = this.current;
    const view = state?.foundation?.explorer;
    const { key, action } = intent;
    const row = view?.rows.find((r) => r.key === key);
    const delivery = this.delivery;
    const entry = this.environments.get(key);
    const client = this.remote.client;
    const host = this.remote.label;
    const service = this.explorer.service(key);
    if (
      !state ||
      !view ||
      !workspace.isTrusted ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state.loading ||
      state.tab !== "device" ||
      state.revision !== this.revision ||
      !delivery ||
      !entry ||
      !client ||
      !client.connected ||
      !host ||
      !row ||
      view.selected !== key ||
      !allowedServiceAction(intent, row, !!state.dirty)
    )
      return;
    if (!service) {
      if (action === "refresh") await this.refreshExplorer();
      return;
    }
    if (action === "clearLogs") {
      service.clearLogs();
      this.publish({ ...state, revision: ++this.revision });
      return true;
    }
    if (action === "logs" && !this.panel.visible) return;
    const observed = row.service?.status;
    const providerRelease = delivery.ros?.view.releaseId;
    const live = () =>
      (action !== "install" || delivery.ros?.view.releaseId === providerRelease) &&
      workspace.isTrusted &&
      !this.stopped &&
      client === this.remote.client &&
      client.connected &&
      this.delivery === delivery &&
      this.explorer.service(key) === service &&
      this.environments.get(key) === entry &&
      this.current?.foundation?.explorer?.selected === key &&
      this.current.tab === "device" &&
      (action !== "logs" || this.panel.visible);
    // Serialize approval with an in-flight status poll. Never let a late observation
    // substitute a new installation for the one the user actually reviewed.
    if (this.pendingServices) await this.pendingServices;
    if (
      !live() ||
      this.revision !== state.revision ||
      this.probe ||
      this.confirming ||
      (action !== "refresh" && (!observed || observed.revision !== service.view.status?.revision))
    )
      return;
    if (action !== "refresh" && observed) {
      const prompt = servicePrompt(intent, observed, delivery, row.service, row.nodes)!;
      const option = {
        label: prompt.label,
        description: host + " · " + observed.unit,
        detail:
          prompt.detail ?? [observed.releaseId?.slice(0, 12), row.directory].filter(Boolean).join(" · "),
      };
      const cancel = { label: "Cancel" };
      this.confirming = true;
      try {
        const answer = await window.showQuickPick(action === "linger" ? [cancel, option] : [option, cancel], {
          title: "JetAnvil · " + (row.alias ?? row.name) + " · " + row.environment,
          placeHolder: prompt.warning,
        });
        if (answer !== option) return;
      } finally {
        this.confirming = false;
      }
    }
    if (
      !live() ||
      this.revision !== state.revision ||
      this.probe ||
      observed?.revision !== service.view.status?.revision
    )
      return this.dropped();
    const result = await this.deviceOperation(
      "service",
      async (signal) => {
        const guard = () => {
          signal.throwIfAborted();
          if (!live()) throw Error("The SSH connection or selected project changed. Refresh the service.");
        };
        const history = this.explorer.history(key);
        const validate = async () => {
          await this.checkSavedGroup(this.explorer.group);
          await this.checkMember(delivery, this.selection);
          await delivery.checkSaved();
          const lock = row.history?.releases.find((r) => r.releaseId === row.releaseId)?.lockDigest;
          await this.validateEnvironment(entry, signal, row, lock);
        };
        service.view.busy = action;
        this.publish(this.current!, false);
        try {
          if (action === "install") {
            await validate();
            await this.prepareTarget(key, "run", signal);
            guard();
          } else if (action === "start" || action === "restart" || action === "enable") {
            await this.requireTarget(signal);
            guard();
          }
          const reply = await service.perform(
            client,
            intent,
            signal,
            guard,
            history && { history, delivery, validate, plan: row.service?.plan },
          );
          guard();
          if (action !== "logs" && action !== "refresh") {
            this.sessions.logs.event(key, "Service · " + action + " · " + service.view.status?.state);
            if (action === "linger") this.explorer.accountLinger();
          }
          return reply;
        } catch (error) {
          service.clearLogs();
          if (action !== "logs") service.invalidate();
          service.view.error = signal.aborted
            ? "Action interrupted. Refresh the service before retrying."
            : message(error);
          this.output.appendLine(service.view.error);
        } finally {
          service.view.busy = undefined;
        }
      },
      false,
    );
    return structuredClone(result?.result);
  }

  private async uninstallProject(key: string) {
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const scope = this.remote.checkpointScope;
    const host = this.remote.label;
    const selection = this.selection;
    const row = state?.foundation?.explorer?.rows.find((r) => r.key === key);
    if (
      !state ||
      !this.accessAvailable(state.revision) ||
      !delivery ||
      !client ||
      !host ||
      !scope ||
      !row?.active ||
      !row.member ||
      !row.directory ||
      delivery.key !== key
    )
      return;
    const { projectId } = row;
    const project = row.alias ?? row.name;
    const store = this.context.workspaceState;
    const roots = new DirectRoots(store, scope, projectId);
    const valid = () => {
      const explorer = this.current?.foundation?.explorer;
      return (
        !this.stopped &&
        workspace.isTrusted &&
        !this.current?.dirty &&
        this.current?.tab === "device" &&
        this.remote.client === client &&
        this.remote.checkpointScope === scope &&
        this.delivery === delivery &&
        this.selection === selection &&
        explorer?.selected === key &&
        explorer.rows.some((r) => r.key === key && r.member && r.active && r.directory === row.directory)
      );
    };
    const request = async (signal: AbortSignal) => {
      await this.checkMember(delivery, selection);
      const config = await delivery.savedProject();
      signal.throwIfAborted();
      if (!valid()) throw Error("The selected project or device changed. Review the uninstall again.");
      for (const id of this.sessions.keys()) {
        if (!id.startsWith(projectId + "/")) continue;
        for (const lane of ["app", "shell"] as const) {
          const session = this.sessions.get(id, lane);
          if (session && ["starting", "running", "stopping"].includes(session.view.status))
            throw Error(
              "Stop running applications, debuggers and project shells in every environment first.",
            );
        }
      }
      return roots.request(config, this.directories);
    };
    if (!valid()) return;
    const preview = await this.deviceOperation(
      "explorer",
      async (signal) => {
        this.explorer.error = undefined;
        const input = await request(signal);
        const plan = await client.previewProjectUninstall(input, signal);
        return { input, plan };
      },
      false,
    );
    if (!preview || !this.accessAvailable(preview.revision) || !valid()) return;
    const { input, plan } = preview.result;
    const review = () => uninstallReview(plan, checkpointProtections(store));
    const reviewed = review();
    const tag = [host, project, projectId].join(" · ");
    this.output.appendLine("Remote uninstall preview · " + tag + " · " + reviewed.summary);
    for (const item of reviewed.rows)
      this.output.appendLine("  " + [item.label, item.description, item.detail].filter(Boolean).join(" · "));
    for (const item of plan.items) {
      if (item.kind !== "deployment") continue;
      for (const id of item.releaseIds)
        this.output.appendLine("  " + item.environment + " · " + item.path + " · Release " + id);
    }
    if (plan.blockers.length) {
      this.explorer.error = "Uninstall blocked. " + plan.blockers.join(" ");
      this.output.appendLine(this.explorer.error);
      this.publish(this.current!);
      void window.showWarningMessage("JetAnvil · " + this.explorer.error);
      return;
    }
    if (!plan.items.length) {
      void window.showInformationMessage("JetAnvil · No remote project data found for " + tag);
      return;
    }
    this.confirming = true;
    try {
      const approved = await confirmUninstall(
        plan,
        reviewed,
        host,
        project,
        (items, options) => window.showQuickPick(items, options),
        (items, options) => window.showQuickPick(items, options),
        () => valid() && this.revision === preview.revision,
      );
      if (!approved) return;
    } finally {
      this.confirming = false;
    }
    if (!valid() || !this.accessAvailable(preview.revision)) return this.dropped();
    const reply = await this.deviceOperation(
      "explorer",
      async (signal) => {
        const next = await request(signal);
        if (!isDeepStrictEqual(input, next) || !isDeepStrictEqual(reviewed, review()))
          throw Error("Project destinations or workspace checkpoints changed. Review the uninstall again.");
        // A lost reply can mean the remote filesystem already changed. Never reuse an earlier approval.
        delivery.clear();
        delivery.clearDetails();
        this.explorer.group?.checkpoint.discard();
        this.remoteFiles.clear();
        this.debugpy.clear();
        for (const member of this.current?.foundation?.explorer?.rows ?? []) {
          if (member.projectId !== projectId) continue;
          const entry = this.environments.get(member.key);
          entry?.versions?.discard();
          if (entry?.spec) entry.clearObservation();
          this.explorer.invalidate(member.key, "Remote uninstall requested · Refresh to verify");
        }
        await client.uninstallProject(plan, signal);
        await this.web.forget(projectId);
        try {
          await roots.clear();
        } catch {
          this.output.appendLine("Could not clear local directory hints.");
        }
        return true;
      },
      false,
    );
    if (!reply?.result) return;
    if (host) await this.adaptation.forget(projectId, host);
    this.output.appendLine("Uninstalled · " + tag + " · " + reviewed.summary);
    void window.showInformationMessage(
      "JetAnvil · Uninstalled " + project + " from " + host + ". Local files were preserved.",
    );
    if (valid()) await this.refreshExplorer();
    return true;
  }

  private async releaseAction(intent: ReleaseMessage) {
    const { action, key } = intent;
    const state = this.current;
    const explorer = state?.foundation?.explorer;
    const row = explorer?.rows.find((r) => r.key === key);
    const delivery = this.delivery;
    const entry = this.environments.get(key);
    const client = this.remote.client;
    const host = this.remote.label;
    if (
      !workspace.isTrusted ||
      this.stopped ||
      this.confirming ||
      this.probe ||
      this.controller.activeId ||
      !state?.foundation ||
      state.loading ||
      state.tab !== "device" ||
      state.revision !== this.revision ||
      !delivery ||
      !entry ||
      !client ||
      !host ||
      !this.remote.connected ||
      !row?.member ||
      !row.directory ||
      explorer?.selected !== key
    )
      return;
    if (action === "history") {
      await this.refreshExplorer();
      return true;
    }
    if (action === "details") {
      if (row.active && key === delivery.key && !row.history?.preview && !row.busy)
        return this.chooseReleaseDetails();
      return;
    }
    const history = this.explorer.history(key);
    if (!history || history.target.directory !== row.directory) return;
    const { releaseId } = intent;
    if (action === "discard") {
      if (history.view.preview?.releaseId !== releaseId) return;
      history.discard();
      this.publish({ ...state, revision: ++this.revision });
      return true;
    }
    if (action === "compare" || action === "markStable" || action === "unmarkStable" || action === "delete")
      return this.manageRelease(row, action, releaseId, action === "compare" ? intent.index : undefined);
    const release = history.select(action, releaseId);
    if (!release || state.dirty) return;
    const session = this.sessions.get(key, "app");
    const restart = session?.view.status === "running";
    const launch = action === "launch";
    if (launch && (!row.active || key !== delivery.key || row.history?.launchBlocked)) return;
    const selection = this.selection;
    const providerRelease = delivery.ros?.view.releaseId;
    const live = () =>
      (!launch || delivery.ros?.view.releaseId === providerRelease) &&
      workspace.isTrusted &&
      !this.stopped &&
      this.remote.client === client &&
      this.delivery === delivery &&
      this.explorer.history(key) === history &&
      this.environments.get(key) === entry &&
      this.current?.foundation?.explorer?.selected === key;
    const apps = launch ? this.web.onRun(key) : [];
    if (action !== "verify") {
      const name = row.alias ?? row.name;
      const version =
        history.label(releaseId) + (release.metadata?.name ? " · " + plainLabel(release.metadata.name) : "");
      const option = launch
        ? {
            label: restart ? "Restart deployed" : "Start deployed",
            description: "Release " + version,
            detail: [
              "Runs " + delivery.settings.runtime!.entry + " with your saved local settings.",
              restart && "Ends the running program first.",
              apps.length && "Forwards " + apps.map((app) => app.name).join(", ") + ".",
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {
            label: "Roll back deployment",
            description: history.label(history.view.current!) + " → " + version,
            detail: "Running programs and the files on this computer stay as they are.",
          };
      const details = [
        { label: "Folder", description: (row.directory.startsWith("/") ? "" : "~/") + row.directory },
        { label: "Release ID", description: releaseId },
        {
          label: "Python",
          description: release.lockDigest ? "Lock " + release.lockDigest.slice(0, 12) : "Source only",
          ...(launch &&
            release.lockDigest &&
            delivery.ros?.program && {
              detail: row.nodes?.includes(delivery.ros.program)
                ? "This release starts its node with these packages."
                : "This release starts the program without these packages.",
            }),
        },
        ...(launch && delivery.ros?.summary ? [{ label: "ROS 2", description: delivery.ros.summary }] : []),
      ];
      this.confirming = true;
      try {
        if (
          (await window.showQuickPick([option, { label: "Cancel" }, ...details], {
            title: (launch ? (restart ? "Restart " : "Run ") : "Roll back ") + name + " on " + host,
            placeHolder: launch
              ? restart
                ? "Stop this application after verification and run the deployed version?"
                : "Run this trusted release with the saved local runtime settings?"
              : "Switch the remote release? Running processes, local files and the local lock stay unchanged.",
          })) !== option
        )
          return;
      } finally {
        this.confirming = false;
      }
    }
    if (
      !live() ||
      state.revision !== this.revision ||
      this.probe ||
      history.select(action, releaseId) !== release
    )
      return this.dropped();

    const reply = await this.deviceOperation(
      "explorer",
      async (signal) => {
        const guard = () => {
          signal.throwIfAborted();
          if (!live()) throw Error("The workspace or SSH session changed. Refresh Compare Projects.");
        };
        let switching = false;
        this.explorer.error = undefined;
        history.view.busy = action;
        this.publish(this.current!, false);
        try {
          await this.validateEnvironment(entry, signal, row, release.lockDigest);
          if (row.active) await delivery.checkSaved();
          guard();
          switching = action === "rollback";
          if (switching && row.active) delivery.clear();
          const result = await history.verify(client, action, releaseId, signal);
          guard();
          if (action === "verify") return true;
          if (action === "rollback") {
            this.explorer.activated(key, history, result);
            return true;
          }
          const request = deployedProcessRequest(delivery, result);
          await this.checkMember(delivery, selection);
          await this.prepareTarget(key, "run", signal);
          await checkBinary(client, request, signal);
          await delivery.checkSaved();
          guard();
          if (session !== this.sessions.get(key, "app")) throw Error("The active session changed.");
          if (restart) {
            if (session.view.status !== "running")
              throw Error("The original application is no longer running.");
            await session.stop();
            guard();
            if (this.sessions.get(key, "app")?.view.status !== "stopped")
              throw Error("Stop could not be confirmed. Inspect the SSH host first.");
          }
          const label = ["JetAnvil", row.alias ?? state.project, row.environment, "run", host].join(" · ");
          return await this.sessions.launch(
            client,
            key,
            label,
            request,
            signal,
            request.pythonEnvironment && release.lockDigest,
            undefined,
            keepArguments(delivery.settings.runtime),
          );
        } catch (error) {
          history.discard();
          history.view.error = signal.aborted
            ? "Action interrupted. Refresh to check the current release."
            : message(error);
          // The device may have switched even if the acknowledgement was lost.
          if (switching && this.explorer.history(key) === history) this.explorer.invalidate(key);
          else this.sessions.logs.event(key, "Deployment action interrupted or rejected · Refresh to verify");
          throw error;
        } finally {
          history.view.busy = undefined;
        }
      },
      false,
    );
    const launched = reply?.result;
    if (
      apps.length &&
      typeof launched === "object" &&
      launched?.status === "running" &&
      launched.sessionId &&
      client === this.remote.client
    )
      await this.web.launched(key, launched.sessionId, apps);
    return reply?.result;
  }

  private async manageRelease(
    row: ExplorerRow,
    action: "compare" | "markStable" | "unmarkStable" | "delete",
    releaseId: string,
    index?: number,
  ) {
    const { key } = row;
    const revision = this.revision;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    const history = this.explorer.history(key);
    const expectedCurrent = history?.view.current;
    const release = history?.view.releases.find((r) => r.releaseId === releaseId);
    if (
      !history ||
      !client ||
      !host ||
      !expectedCurrent ||
      !release ||
      !manageableRelease(release) ||
      history.view.busy
    )
      return;
    const selection = { ...history.target, expectedCurrent, releaseId };
    const comparison =
      action === "compare" && index !== undefined ? history.compare(releaseId, index) : undefined;
    const label = history.label(releaseId);
    const project = (row.alias ?? row.name) + " · " + row.environment;
    const valid = () => {
      const explorer = this.current?.foundation?.explorer;
      const selected = explorer?.rows.find((r) => r.key === key);
      if (
        !workspace.isTrusted ||
        this.stopped ||
        this.current?.dirty ||
        !selected?.member ||
        explorer?.selected !== key ||
        this.remote.client !== client ||
        this.delivery !== delivery ||
        this.explorer.history(key) !== history ||
        history.view.current !== expectedCurrent ||
        !history.view.releases.includes(release) ||
        selected.directory !== history.target.directory
      )
        return false;
      if (action === "compare")
        return !!comparison && history.compare(releaseId, index!)?.path === comparison.path;
      if (history.view.preview) return false;
      if (action === "delete")
        return (
          !releaseDeleteProtection(selected, release) &&
          !checkpointProtections(this.context.workspaceState)[releaseId]
        );
      return (action === "markStable") !== !!release.stable;
    };
    if (!valid()) return;
    if (action !== "compare") {
      const removing = action === "delete";
      const option = {
        label:
          (removing ? "Permanently delete " : action === "markStable" ? "Mark stable " : "Unmark stable ") +
          label,
        description:
          (release.metadata?.name ? plainLabel(release.metadata.name) + " · " : "") +
          release.files +
          " files · " +
          release.bytes +
          " bytes",
        detail: removing
          ? "Cannot be undone. Check external processes and other workspaces first. Shared files and Python environments stay."
          : action === "markStable"
            ? "Protect this release from deletion on this device."
            : "Remove deletion protection from this release.",
      };
      const cancel = { label: "Cancel" };
      this.confirming = true;
      try {
        const answer = await window.showQuickPick(
          [
            ...(removing ? [cancel, option] : [option, cancel]),
            { label: "Release ID", description: releaseId },
            { label: "Directory", description: history.target.directory },
          ],
          {
            title: "JetAnvil · " + host + " · " + project,
            placeHolder: removing
              ? "Delete only this retained deployment? Cancel is the default."
              : "Review this release before changing its stable mark.",
          },
        );
        if (answer !== option) return;
      } finally {
        this.confirming = false;
      }
    }
    if (!this.accessAvailable(revision) || !valid()) return action === "compare" ? undefined : this.dropped();
    const reply = await this.deviceOperation(
      "explorer",
      async (signal) => {
        if (!valid()) return;
        this.explorer.error = undefined;
        history.view.busy = action;
        history.view.error = history.view.message = undefined;
        this.publish(this.current!, false);
        try {
          if (comparison) {
            const result = await client.compareReleaseFile(comparison, signal);
            signal.throwIfAborted();
            if (!valid()) return;
            await this.releaseDiff.open(
              result,
              project + " · " + history.label(expectedCurrent) + " → " + label,
            );
          } else {
            if (action === "delete") await client.deleteRelease(selection, signal);
            else await client.setReleaseStable({ ...selection, stable: action === "markStable" }, signal);
            signal.throwIfAborted();
            const event =
              label +
              (action === "delete"
                ? " deleted."
                : action === "markStable"
                  ? " marked stable."
                  : " no longer marked stable.");
            this.sessions.logs.event(key, event);
            await history.read(client, signal);
            if (history.view.current !== expectedCurrent && !history.view.error)
              this.explorer.invalidate(key);
            else history.view.message = event;
          }
          return true;
        } catch (error) {
          if (!comparison) history.discard();
          history.view.error = signal.aborted
            ? "Action interrupted. Refresh deployment history."
            : message(error);
          throw error;
        } finally {
          history.view.busy = undefined;
        }
      },
      false,
    );
    return reply?.result;
  }

  private accessAvailable(revision: number) {
    const state = this.current;
    return (
      workspace.isTrusted &&
      !this.stopped &&
      !this.controller.activeId &&
      !this.probe &&
      !this.confirming &&
      this.remote.connected &&
      state?.tab === "device" &&
      !!state.foundation?.explorer &&
      !state.loading &&
      state.revision === revision &&
      revision === this.revision
    );
  }

  /** Refresh the page and the trees after a change outside the project, such as a closed terminal. */
  private redraw() {
    const state = this.current;
    if (state && !this.stopped && !state.loading && state.revision === this.revision) this.publish(state);
  }

  private updateAccess() {
    const state = this.current;
    if (state && state.revision === this.revision && !state.loading && !this.stopped)
      this.publish(
        state,
        state.foundation?.explorer?.forwarding?.ports.length !== this.remote.forwards?.ports.length,
      );
  }

  /** A native command may supply a file URI, never a Webview message. Both
   * paths require the same confirmation of direction, local file and device. */
  private async remoteFileAction(intent: RemoteFilesMessage, localUri?: vscode.Uri) {
    const state = this.current;
    const client = this.remote.client;
    const explorer = state?.foundation?.explorer;
    const { key, action } = intent;
    const row = explorer?.rows.find((r) => r.key === key);
    if (
      !state ||
      !client ||
      !row?.member ||
      !row.releaseId ||
      !row.directory ||
      explorer?.selected !== key ||
      !this.accessAvailable(state.revision)
    )
      return;
    const live = () =>
      this.accessAvailable(state.revision) &&
      client === this.remote.client &&
      this.current?.foundation?.explorer?.selected === key;
    let request;
    if (intent.action === "list") request = this.remoteFiles.prepare(client, row, intent);
    else {
      const files = explorer.files;
      if (
        !files?.entries ||
        files.key !== key ||
        files.busy ||
        (intent.action === "upload"
          ? files.root !== "shared"
          : !files.entries.some((e) => e.kind === "file" && e.name === intent.name))
      )
        return;
      if (this.pendingServices) await this.pendingServices;
      if (!live()) return;
      this.confirming = true;
      try {
        const upload = intent.action === "upload";
        const uri =
          localUri ??
          (intent.action === "upload"
            ? (
                await window.showOpenDialog({
                  title: "JetAnvil · Upload to shared files",
                  canSelectFiles: true,
                  canSelectFolders: false,
                  canSelectMany: false,
                  openLabel: "Select file",
                })
              )?.[0]
            : await window.showSaveDialog({
                title: "JetAnvil · Download a new file",
                saveLabel: "Select destination",
                defaultUri: vscode.Uri.file(join(homedir(), intent.name)),
              }));
        if (!uri) return;
        if (!workspace.isTrusted || client !== this.remote.client || state.revision !== this.revision)
          return this.dropped();
        if (
          uri.scheme !== "file" ||
          uri.authority ||
          uri.query ||
          uri.fragment ||
          !isAbsolute(uri.fsPath) ||
          /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(uri.fsPath)
        )
          throw Error("Choose a local file on the extension host.");
        request = this.remoteFiles.prepare(client, row, intent, uri.fsPath);
        if (!request) return;
        const remote = [row.directory, request.target.root, request.target.path].join("/");
        const choice = {
          label: upload ? "Upload file" : "Download file",
          description: this.remote.label,
          detail: upload ? uri.fsPath + " → " + remote : remote + " → " + uri.fsPath,
        };
        if (
          (await window.showQuickPick([choice, { label: "Cancel" }], {
            title: ["JetAnvil", row.alias ?? row.name, row.environment, row.releaseId.slice(0, 12)].join(
              " · ",
            ),
            placeHolder: "Confirm this transfer. Existing files will not be replaced.",
          })) !== choice
        )
          return;
      } finally {
        this.confirming = false;
      }
    }
    if (!request) return;
    if (!live()) return intent.action === "list" ? undefined : this.dropped();
    const transfer = request;
    if (intent.action === "list") {
      const listed = this.remoteFiles.browse(client, row, transfer);
      if (!listed) return this.remoteFiles.read(client, key, transfer, () => this.updateAccess());
      this.updateAccess();
      return listed;
    }
    const reply = await this.deviceOperation(
      "files",
      (signal) => this.remoteFiles.perform(client, key, transfer, signal, () => this.updateAccess()),
      false,
    );
    return reply?.result;
  }

  private webReady() {
    return (
      workspace.isTrusted &&
      this.remote.connected &&
      !this.confirming &&
      !this.probe &&
      this.current?.revision === this.revision &&
      !this.current.loading &&
      !this.current.dirty
    );
  }

  private webAction(intent: Extract<ViewMessage, { type: "webApp" }>) {
    const state = this.current;
    if (!state || !this.accessAvailable(state.revision) || state.dirty) return;
    if (intent.action !== "headless" && state.foundation?.explorer?.selected !== intent.key) return;
    return this.web.execute(intent);
  }

  private async forwardAction(intent: ForwardPortMessage) {
    const state = this.current;
    const forwards = this.remote.forwards;
    if (!state || !forwards || this.forwardingBusy || !this.accessAvailable(state.revision)) return;
    const { localPort } = intent;
    const has = forwards.ports.some((port) => port.localPort === localPort);
    if (intent.action === "start" ? has || forwards.ports.length >= 8 : !has) return;
    if (intent.action === "start") {
      const target =
        "127.0.0.1:" + localPort + " → " + this.remote.label + " · 127.0.0.1:" + intent.remotePort;
      const choice = {
        label: "Start forwarding",
        description: target,
        detail: "Local processes can use this port until you stop forwarding or disconnect.",
      };
      this.confirming = true;
      try {
        if (
          (await window.showQuickPick([choice, { label: "Cancel" }], {
            title: "JetAnvil · Port forwarding",
            placeHolder: "Allow access from this extension host to the device over SSH?",
          })) !== choice
        )
          return;
      } finally {
        this.confirming = false;
      }
      if (!this.accessAvailable(state.revision) || forwards !== this.remote.forwards) return this.dropped();
    }
    this.forwardingBusy = true;
    this.forwardingError = undefined;
    this.updateAccess();
    try {
      if (intent.action === "stop") return await forwards.stop(localPort);
      return await forwards.start(localPort, intent.remotePort);
    } catch (error) {
      if (forwards === this.remote.forwards) this.forwardingError = message(error);
    } finally {
      this.forwardingBusy = false;
      if (forwards === this.remote.forwards && !this.stopped && this.current?.revision === this.revision)
        this.publish({ ...this.current, revision: this.backgroundRevision() });
    }
  }

  /** Resolve a comparison row against the same host-owned session as the Sessions tree. */
  private async rowSession({ key, lane, action }: RowSessionMessage) {
    const state = this.current;
    if (
      !workspace.isTrusted ||
      !this.remote.connected ||
      this.stopped ||
      this.confirming ||
      this.probe ||
      this.controller.activeId ||
      state?.tab !== "device" ||
      state.loading ||
      state.revision !== this.revision
    )
      return;
    const shown = state.foundation?.explorer?.rows.find((row) => row.key === key)?.[lane];
    if (!shown?.sessionId || shown.status !== "running") return;
    const session = this.sessions.list().find((s) => s.key === key && s.lane === lane);
    if (
      !session ||
      session.view.sessionId !== shown.sessionId ||
      session.view.releaseId !== shown.releaseId ||
      session.view.status !== "running"
    )
      return;
    if (action === "show") return this.sessions.show(session);
    if (await this.sessions.stop(session)) return true;
  }

  private async explorerAction(intent: ExplorerMessage, section?: ViewState["deviceSection"]) {
    const state = this.current;
    const view = state?.foundation?.explorer;
    if (
      !workspace.isTrusted ||
      !state ||
      !view ||
      !this.delivery ||
      this.stopped ||
      state.loading ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state.revision !== this.revision
    )
      return;
    const { action } = intent;
    if (action === "open" || action === "refresh" || action === "select") {
      const entering = state.tab !== "device";
      section ??= "section" in intent ? intent.section : undefined;
      // Never transfer an uninstall review or a host tool to another project.
      if (action === "select" && !section) {
        const row = view.rows.find((r) => r.key === intent.key);
        const prior = projectSections.find((s) => s === state.deviceSection);
        section =
          !entering &&
          prior &&
          prior !== "uninstall" &&
          (row?.member || prior === "logs") &&
          (prior !== "environment" || row?.dependencies)
            ? prior
            : "project";
      }
      if (action === "refresh" && !entering) section = state.deviceSection;
      if (action === "select" && !this.explorer.select(intent.key)) return;
      if (action === "open" && section === "files") this.explorer.select();
      if (state.deviceSection === "logs" && section !== "logs") this.sessions.logs.unfollow();
      if (state.deviceSection === "service" && section !== "service") this.explorer.clearServiceLogs();
      const revision = ++this.revision;
      this.panel.show();
      this.publish({
        ...state,
        tab: "device",
        revision,
        deviceSection: section,
        deviceSectionRequest: state.deviceSectionRequest,
      });
      // The adaptation check compares no releases, so it does not wait for them.
      if ((entering && section !== "check") || action === "refresh" || (action === "open" && !section)) {
        const refresh = this.refreshExplorer();
        const stamp = this.revision;
        await refresh;
        if (this.revision !== stamp) return;
      }
      if (section && action !== "refresh" && this.current?.tab === "device")
        this.publish({ ...this.current, deviceSection: section, deviceSectionRequest: revision }, false);
      return true;
    }
    if (state.tab !== "device") return;
    if (action === "back") {
      this.show("plan");
      return true;
    }
    if (!("key" in intent)) return;
    const key = intent.key;
    const row = view.rows.find((r) => r.key === key);
    const logAction = action === "pin" || action === "follow" || action === "unfollow";
    if (!row || key !== (logAction ? view.logKey : view.selected)) return;
    if (action === "project") {
      if (!row.member) return;
      if (row.active) this.show("plan");
      else if (row.alias) await this.chooseMember(row.alias, row.environment);
      return true;
    }
    if (!this.remote.connected) return;
    if (action === "native" || action === "installDebugpy" || action === "checkDebugpy") {
      if (row.active && row.member && key === this.delivery.key) return this.projectAction(action);
      return;
    }
    if (action === "pin") this.explorer.togglePin();
    else if (action === "unfollow") this.sessions.logs.unfollow();
    else if (action === "follow") {
      const app = row.app;
      if (!this.panel.visible || app?.mode !== "run" || app.status !== "running" || !app.sessionId) return;
      this.confirming = true;
      try {
        const answer = await window.showQuickPick(["Follow Output", "Cancel"], {
          title: ["JetAnvil", this.remote.label, row.name, row.environment, "PID " + app.pid].join(" · "),
          placeHolder:
            "Future application output can include sensitive text and terminal echo. Follow only a trusted application.",
        });
        if (
          answer !== "Follow Output" ||
          this.stopped ||
          !workspace.isTrusted ||
          !this.panel.visible ||
          state.revision !== this.revision ||
          this.current?.tab !== "device" ||
          this.current.foundation?.explorer?.logKey !== key ||
          !this.remote.connected ||
          !this.sessions.follow(key, app.sessionId)
        )
          return;
      } finally {
        this.confirming = false;
      }
    } else {
      return this.rowSession({
        type: "rowSession",
        key,
        lane: action === "shell" || action === "closeShell" ? "shell" : "app",
        action: action === "stop" || action === "closeShell" ? "stop" : "show",
      });
    }
    this.publish({ ...state, revision: ++this.revision });
    return true;
  }

  private readonly notifyDebugpy = () => {
    const state = this.current;
    if (!this.stopped && state && !state.loading && state.revision === this.revision) this.publish(state);
  };

  private async debugpyAction(install: boolean) {
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    if (
      !workspace.isTrusted ||
      this.stopped ||
      this.confirming ||
      this.probe ||
      !host ||
      !client ||
      !state?.foundation ||
      state.loading ||
      state.dirty ||
      state.revision !== this.revision ||
      !delivery?.release ||
      delivery.settings.runtime?.type !== "python" ||
      state.foundation.process?.nativeBlocked
    ) {
      if (install && workspace.isTrusted)
        void window.showWarningMessage(
          "JetAnvil · Select a Python project and verify its release with Preview changes first.",
        );
      return;
    }
    const request = processRequest(delivery, "native");
    const selection = this.selection;
    if (!install) return this.debugpy.update(client, request, this.notifyDebugpy);
    const before = this.debugpy.view(client, request);
    if (before?.status === "ready") {
      void window.showInformationMessage("JetAnvil · debugpy is already available on " + host + ".");
      return before;
    }
    if (before?.status === "installing") return;
    const current = () =>
      !this.stopped &&
      workspace.isTrusted &&
      this.remote.client === client &&
      this.delivery === delivery &&
      delivery.release?.previous === request.releaseId;
    let choice;
    this.confirming = true;
    try {
      choice = await window.showQuickPick([...debugpySources, { label: "Cancel" }], {
        title: ["JetAnvil", host, state.project, state.environment, "Install debugpy 1.8.20?"].join(" · "),
        placeHolder:
          "Select a source for this SSH account. System Python and project environments stay unchanged.",
      });
    } finally {
      this.confirming = false;
    }
    if (!choice || !("source" in choice)) return;
    if (!current() || this.probe || this.revision !== state.revision) return this.dropped();
    const { source } = choice;
    const reply = await this.deviceOperation(
      "process",
      async (signal) => {
        await this.checkMember(delivery, selection);
        await delivery.recheck(client, signal);
        signal.throwIfAborted();
        if (!current() || JSON.stringify(request) !== JSON.stringify(processRequest(delivery, "native")))
          throw Error("The Python environment changed. Preview changes again.");
        const result = await this.debugpy.update(client, request, this.notifyDebugpy, { source, signal });
        if (current() && result?.status === "ready") {
          delivery.processError = undefined;
          const previous = this.sessions.get(delivery.key, "app")?.view;
          if (
            previous?.native === "python" &&
            previous.status === "stopped" &&
            previous.error?.includes("debugpy")
          )
            delete previous.error;
          this.output.appendLine([host, state.project, "debugpy ready", result.provider].join(" · "));
          void window.showInformationMessage(
            "JetAnvil · debugpy is ready on " + host + ". Select Debug in VS Code.",
          );
        }
        return result;
      },
      false,
    );
    return reply?.result;
  }

  /** The short name in every tree, prompt and log line. The YAML project name can differ from it. */
  private get targetName() {
    return this.current?.foundation?.alias ?? this.current?.project ?? "Project";
  }

  private versionLabel(key: string) {
    const row = this.current?.foundation?.explorer?.rows.find((r) => r.key === key);
    return (id: string) => (row ? deployedLabel(row, id) : id.slice(0, 12));
  }

  /** Offer the same next step as Projects. Each step keeps its own review and confirmation. */
  private explainLaunch(state: ViewState, delivery: ProjectDelivery) {
    const foundation = state.foundation!;
    const row = foundation.explorer?.rows.find((r) => r.active);
    const step = projectState(state, foundation, row);
    const { status, detail } = step;
    // A shell needs the deployed files only. Do not suggest a start in its place.
    const next = step.next === "deployRun" || step.next === "deployRestart" ? "projectDeploy" : step.next;
    const problem = (!state.dirty && delivery.view.blocked) || (next ? undefined : (detail ?? status));
    if (problem || !next) {
      void window.showWarningMessage("JetAnvil · " + problem);
      return;
    }
    const reason =
      next === "projectBuild"
        ? "Build the current sources first."
        : next === "sshConnect" || next === "sshReconnect"
          ? "Connect to the device first."
          : next === "projectDeploy"
            ? "Deployment changes need review."
            : "Verify the active release first.";
    const { title, command } = shortcut(next);
    void window
      .showInformationMessage("JetAnvil · " + this.targetName + " · " + reason, title)
      .then((choice) => {
        // The command checks the project again, so a comparison that ended meanwhile changes nothing here.
        if (choice && delivery === this.delivery) void commands.executeCommand(command);
      });
  }

  /** Start the release already on the device. Show its history first so the version is visible. */
  private async runDeployed() {
    const key = this.delivery?.key;
    if (!key || !this.remote.connected || !(await this.inspectMember(key, "history"))) return;
    if (!this.explorer.history(key)) await this.refreshExplorer();
    const history = this.explorer.history(key);
    const row = this.current?.foundation?.explorer?.rows.find((r) => r.key === key);
    const releaseId = row?.history?.current;
    const problem =
      row?.error ??
      row?.history?.error ??
      row?.history?.launchBlocked ??
      (!releaseId
        ? "No deployed release to run. Preview changes and deploy first."
        : history?.select("launch", releaseId)
          ? undefined
          : "This release has no Python lock. Use Run Project with the current environment.");
    if (problem) {
      void window.showWarningMessage("JetAnvil · " + problem);
      return;
    }
    return this.releaseAction({ type: "releaseAction", action: "launch", key, releaseId: releaseId! });
  }

  private async projectAction(action: ProcessAction) {
    if (action === "start") return this.runProject("run");
    if (action === "goBack") return this.goBack();
    if (action === "debug" || action === "native" || action === "restart") return this.runProject(action);
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      !delivery ||
      this.probe ||
      this.stopped ||
      this.confirming ||
      state.loading ||
      state.revision !== this.revision
    )
      return;
    if (!client || !host) {
      if (action === "shell") this.explainLaunch(state, delivery);
      return;
    }
    if (action === "checkDebugpy" || action === "installDebugpy")
      return this.debugpyAction(action === "installDebugpy");
    const session = this.sessions.get(
      delivery.key,
      action === "stop" || action === "focus" ? "app" : "shell",
    );
    if (action === "stop" || action === "closeShell") {
      await session?.stop();
      return session ? { ...session.view } : undefined;
    }
    if (action === "focus" || session?.view.status === "running") {
      session?.focus();
      return;
    }
    if (session && ["starting", "stopping"].includes(session.view.status)) return;
    if (state.dirty || !delivery.release) {
      this.explainLaunch(state, delivery);
      return;
    }
    const request = processRequest(delivery, "shell", { host, project: state.project });
    const review = launchReview({
      mode: "shell",
      restart: false,
      name: this.targetName,
      host,
      request,
      label: this.versionLabel(delivery.key),
      link: delivery.view.linkName,
      pages: [],
      ros: delivery.ros?.summary,
      python: request.pythonEnvironment && delivery.python?.summary,
    });
    // A shell starts inside the project's environment, so its packages have to be there first.
    if (request.pythonEnvironment && !(await this.preparePython(delivery, client, host))) return;
    const act = await this.ask({
      ...review,
      icon: "terminal",
      placeholder: "Only proceed with a trusted release and host. Disconnecting ends this session.",
    });
    if (act !== "start") return;
    if (
      delivery !== this.delivery ||
      this.remote.client !== client ||
      !workspace.isTrusted ||
      this.stopped ||
      this.probe ||
      delivery.release?.previous !== request.releaseId
    )
      return this.dropped();
    return this.launchSession({ delivery, client, host, mode: "shell", request });
  }

  /** Hold every other prompt and background change back while one review is open. */
  private async ask(options: Parameters<typeof askReview>[0]) {
    this.confirming = true;
    try {
      return await askReview(options);
    } finally {
      this.confirming = false;
    }
  }

  /** VS Code saves open files before it starts a program. The device receives the saved files, so do the
   * same here and follow the same setting. */
  private async saveSources(delivery: ProjectDelivery) {
    const folders = this.folders;
    const check = () => {
      if (delivery !== this.delivery || !workspace.isTrusted) throw Error(moved);
      checkFolders(folders);
      return pendingSaves(workspace.textDocuments, delivery.root);
    };
    const unsaved = check();
    if (!unsaved.size) return true;
    if (workspace.getConfiguration("debug").get<string>("saveBeforeStart") === "none") {
      void window.showWarningMessage(
        "JetAnvil · Save " + [...unsaved.keys()].map((path) => basename(path)).join(", ") + " first.",
      );
      return false;
    }
    for (const [file, document] of unsaved) {
      check();
      if (document.isClosed || localPath(document.uri.fsPath) !== file) throw Error(moved);
      if (await document.save()) continue;
      // False also means that an earlier save is still on its way, perhaps with a formatter.
      for (let i = 0; document.isDirty && i < 50; i++) await wait(100);
      if (document.isDirty) throw Error("Could not save " + basename(document.uri.fsPath) + ".");
    }
    if (check().size) throw Error("The source changed while saving. Review your changes and try again.");
    return true;
  }

  /** A second click while the first one still compares files must not start the same thing twice. */
  private async runProject(kind: LaunchKind, edit = false) {
    if (this.starting) return;
    this.starting = true;
    try {
      return await this.reviewStart(kind, edit);
    } finally {
      this.starting = false;
    }
  }

  /** One review covers the changed files, the running program and the start. The first deployment and
   * package installations keep their own reviews, because they do more than replace a known program. */
  private async reviewStart(requested: LaunchKind, edit: boolean) {
    // A saved jetanvil.yaml is still being read. Wait for it instead of ignoring the key or click.
    for (let i = 0; this.current?.loading && !this.stopped && i < 50; i++) await wait(100);
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    const ready = () =>
      workspace.isTrusted &&
      !this.stopped &&
      !this.probe &&
      !this.confirming &&
      !this.controller.activeId &&
      delivery === this.delivery &&
      client === this.remote.client &&
      !!this.current?.foundation &&
      !this.current.loading &&
      this.current.revision === this.revision;
    if (!delivery || !ready()) return;
    const build = delivery.view.build;
    if (
      !client ||
      !host ||
      this.current!.dirty ||
      delivery.view.blocked ||
      (build && build.status !== "built")
    ) {
      this.explainLaunch(this.current!, delivery);
      return;
    }
    if (serviceRunning(this.explorer.service(delivery.key)?.view.status)) {
      void window.showWarningMessage("JetAnvil · Stop the background service in Compare Projects first.");
      return;
    }
    const session = this.sessions.get(delivery.key, "app");
    if (session && ["starting", "stopping"].includes(session.view.status)) return;
    const running = session?.view.status === "running" ? session : undefined;
    // The program can end just before the click on Restart. Starting it is what remains of that wish.
    const kind = requested === "restart" && !running ? "run" : requested;
    if (!(await this.saveSources(delivery))) return;

    // A start always shows the files as they are now, however they were changed.
    if (
      this.check.active ||
      (!delivery.release && !delivery.pending) ||
      (!delivery.view.large && Date.now() - delivery.comparedAt > freshFor)
    ) {
      delivery.view.checking = true;
      this.redraw();
      await this.check.run();
      // A save in the meantime asked for another comparison. Only the last one counts.
      while (ready() && this.check.active) await this.check.run();
      if (!ready()) return this.dropped();
      if (delivery.view.large && !delivery.release && !delivery.pending) await this.publishFiles(false);
    }
    if (!ready()) return this.dropped();
    if (!delivery.release && !delivery.pending) {
      void window.showErrorMessage(
        "JetAnvil · " + this.targetName + " · " + (delivery.view.error ?? "Could not compare the files."),
      );
      return;
    }
    if (delivery.pending && !delivery.pending.current && !delivery.pending.previous) {
      await this.publishFiles(true, "Step 1 of 2. ");
      if (!delivery.release) return;
      if (!ready()) return this.dropped();
    }
    const { settings } = delivery;
    const waiting = delivery.pending?.current === false ? delivery.pending : undefined;
    const mode = kind === "restart" ? (running!.view.native ? "native" : running!.view.mode) : kind;
    // A restart, and a start after one that failed at once, go on with the same arguments.
    const used = running || session?.view.failed ? session?.launch : undefined;
    let launch = keepArguments(settings.runtime, used);
    let without = false;
    const request = () => {
      if (!waiting) return processRequest(delivery, mode, undefined, launch.args, without);
      const problem = waitingProblem(delivery, mode, launch.args);
      if (problem) throw Error(problem);
      const { entry, env = {} } = settings.runtime!;
      const runtime = { type: "binary" as const, entry: entry!, args: [...launch.args], env };
      return { directory: waiting.directory, releaseId: waiting.previous!, runtime };
    };
    // Find out what cannot run before anything is installed.
    const { releaseId } = request();
    let python = programPython(delivery);
    // A locked release can only be deployed together with its environment.
    const optional = settings.runtime?.type === "ros2" && waiting?.binding?.kind !== "locked";
    const prepared = python && (await this.preparePython(delivery, client, host, !!running, optional));
    if (python && !prepared) return;
    without = prepared === "without";
    if (without) python = undefined;
    if (mode === "native" && settings.runtime?.type === "python" && !waiting) {
      const tool = this.debugpy.view(client, processRequest(delivery, "native"));
      if (tool?.status === "missing" || tool?.status === "damaged") return this.debugpyAction(true);
    }
    const stamp = this.revision;
    const unchanged = () =>
      ready() &&
      stamp === this.revision &&
      (waiting ? delivery.pending === waiting : delivery.release?.previous === releaseId) &&
      (!running || running.view.status === "running");
    if (!unchanged()) return this.dropped();

    const name = this.targetName;
    const apps = this.web.onRun(delivery.key);
    // The debugger can take the place of a normal run. Everything else restarts what runs now.
    const restart = !!running && mode === (running.view.native ? "native" : running.view.mode);
    const active = running?.launch?.args;
    const editor = () => {
      const common = { launch, host, runtime: settings.runtime, running: active };
      const recent = this.usedArguments.list(delivery.key);
      if (!edit)
        return editArguments({
          ...common,
          recent,
          title: "Arguments for this run",
          prompt: "Enter returns to the review. Escape keeps the earlier arguments.",
          verb: "Use",
        });
      const intro = argumentsIntro({
        name,
        host,
        debug: mode !== "run",
        restart,
        ends: !!running && !restart,
        waiting,
      });
      return editArguments({ ...common, recent, ...intro });
    };
    const decide = async () => {
      for (let editing = edit; ; editing = true) {
        const answer = editing ? await editor() : undefined;
        if (answer) launch = "save" in answer ? answer.save : answer.launch;
        if (answer && "save" in answer) return "save";
        if (edit) return answer && "start";
        const review = launchReview({
          mode,
          restart,
          name,
          host,
          request: request(),
          from: running?.view.releaseId,
          label: this.versionLabel(delivery.key),
          link: delivery.view.linkName,
          pages: apps,
          ros: delivery.ros?.summary,
          python: python?.spec && python.summary,
          unseen: without ? "You chose the system Python for this start." : unseenPackages(delivery),
          waiting,
          launch,
          running: active,
        });
        const act = await askReview({
          ...review,
          details: [...review.details, ...(waiting ? deliveryReview(waiting) : [])],
          icon: mode !== "run" ? "debug-alt" : restart ? "debug-restart" : undefined,
          placeholder:
            mode === "native"
              ? "Debugging can evaluate code as the SSH user. Only proceed with code you trust."
              : "Nothing is sent or stopped before you press Enter. Only run code you trust.",
        });
        if (act !== "arguments") return act;
      }
    };
    let act: Awaited<ReturnType<typeof decide>>;
    // One review from the first question to the last. Background changes must not cancel it in between.
    this.confirming = true;
    try {
      act = await decide();
    } finally {
      this.confirming = false;
    }
    if (!act) return;
    if (act === "save") return this.savePreset(launch.args);
    if (!unchanged()) return this.dropped();
    if (act === "changes") {
      this.show("plan");
      return;
    }
    if (act === "compare") return this.comparePreview(waiting!.needed[0]!, true);
    if (act === "deployOnly") return this.transferFiles(delivery, client, host, true);
    return this.launchSession({
      delivery,
      client,
      host,
      mode,
      request: waiting ? undefined : processRequest(delivery, mode, undefined, launch.args, without),
      without,
      launch,
      running,
      waiting,
      apps,
    });
  }

  private async savePreset(args: readonly string[]) {
    const delivery = this.delivery;
    const environment = this.current?.environment;
    const uri = this.uri;
    if (!workspace.isTrusted || !delivery || !environment || !uri || this.confirming || this.probe) return;
    const presets = Object.keys(delivery.settings.runtime?.presets ?? {});
    this.confirming = true;
    let name;
    try {
      name = await askPresetName(args, presets);
    } finally {
      this.confirming = false;
    }
    if (!name) return;
    const current = () => delivery === this.delivery && !this.stopped && !this.probe;
    if (!current()) return this.dropped();
    const project = await delivery.savedProject();
    const target = { file: uri.fsPath, project, env: environment };
    if (
      !(await editProject(target, ["runtime", "presets", name], [...args], {
        current,
        unsaved: "Save jetanvil.yaml before adding a preset.",
      }))
    )
      return this.dropped();
    // The running program now has a named preset. After a failed start, the preset takes the place of the
    // arguments that did not work.
    const used = this.sessions.get(delivery.key, "app");
    if (used?.launch && (used.view.failed || formatArguments(used.launch.args) === formatArguments(args)))
      this.sessions.describe(used, { args, source: "preset", preset: name });
    void window
      .showInformationMessage(
        "JetAnvil · Saved " + name + " in jetanvil.yaml. Choose it in Run with Arguments.",
        "Open YAML",
      )
      .then((choice) => choice && !this.stopped && commands.executeCommand("jetanvil.openYaml"));
    return true;
  }

  /** Look first and ask only when packages are missing. Returns false when the start cannot go on. */
  private async preparePython(
    delivery: ProjectDelivery,
    client: SSHConnection,
    host: string,
    running = false,
    optional = false,
  ) {
    const python = delivery.python;
    if (!python?.spec || python.view.status === "ready") return true;
    if (python.blocked) throw Error(python.blocked);
    const update = (install: boolean) =>
      this.deviceOperation(
        "environment",
        async (signal) => {
          this.step(install ? "Installing Python packages" : "Checking Python packages");
          await this.validateEnvironment(python, signal);
          return python.update(client, install, signal, () => this.publish(this.current!, false));
        },
        false,
      );
    const found = await update(false);
    if (!found) {
      if (python.view.error) throw Error(python.view.error);
      return false;
    }
    if (found.result.status === "ready") return true;
    if (python.view.status === "changed")
      throw Error("Review the changed Python environment in Compare Projects.");
    const review = installReview({
      name: this.targetName,
      host,
      packages: python.view.requirements,
      source: python.view.source === "pypi" ? "PyPI" : "~/.jetanvil/wheels on the device",
      running,
      optional,
    });
    const act = await this.ask({
      ...review,
      icon: "package",
      placeholder: "Package code can run as the SSH user. Only install packages you trust.",
    });
    if (act !== "start" && act !== "without") return false;
    if (delivery !== this.delivery || client !== this.remote.client || this.probe || !workspace.isTrusted) {
      this.dropped();
      return false;
    }
    if (act === "without") return act;
    const installed = await update(true);
    if (installed?.result.status === "ready") return true;
    if (python.view.error) throw Error(python.view.error);
    return false;
  }

  /** A failure right after the start is about the change just made. Say why and offer the way back. */
  private async programEnded({ key, seconds, output }: Ending) {
    const session = this.sessions.get(key, "app");
    if (!session || this.stopped) return;
    const { view, launch } = session;
    if (!view.failed) {
      if (seconds >= settled || view.exitCode === 0) this.worked.set(key, view.releaseId);
      return;
    }
    // Arguments that never worked are not worth offering again. The next start still shows them.
    if (session.remembered && launch) await this.usedArguments.forget(key, launch.args);
    const delivery = this.delivery?.key === key ? this.delivery : undefined;
    const row = this.explorer.view(true).rows.find((r) => r.key === key);
    const back = delivery && (await this.lastWorking(key, view.releaseId).catch(() => undefined));
    let source: { file: string; line: number } | undefined;
    for (const { path, line } of delivery ? tracebackFrames(output, view.releaseId) : []) {
      const file = await delivery!.localFile(path).catch(() => undefined);
      if (file && (source = { file, line })) break;
    }
    // Another start may have replaced it meanwhile. Then nobody needs this message.
    if (this.stopped || session !== this.sessions.get(key, "app")) return;
    if (back) view.failed.back = back;
    this.redraw();
    const line = lastLine(output);
    const name = row?.alias ?? row?.name ?? this.targetName;
    const goBack = back && "Go Back to " + this.versionLabel(key)(back) + " and Run";
    const edit = !back && delivery && launch && launch.source !== "default" ? "Edit Arguments" : undefined;
    const show = source ? "Show Line " + source.line : "Show Terminal";
    const choice = await window.showErrorMessage(
      `JetAnvil · ${name} stopped ${seconds.toFixed(1)} s after the start, exit code ${view.exitCode}.` +
        (line ? " " + line : ""),
      ...[goBack, edit, show].filter((label) => label !== undefined),
    );
    if (!choice || this.stopped || session !== this.sessions.get(key, "app")) return;
    if (choice === show) {
      if (!source) return session.focus();
      const document = await workspace.openTextDocument(this.editorUri(vscode.Uri.file(source.file)));
      const position = new vscode.Position(Math.min(source.line, document.lineCount) - 1, 0);
      const selection = new vscode.Range(position, position);
      await window.showTextDocument(document, { preview: false, selection });
      return;
    }
    if (delivery !== this.delivery) return this.dropped();
    if (choice === goBack) await this.goBack();
    else await this.runProject("run", true);
  }

  /** Only a release that worked in this connection, is still there and can be restored counts. */
  private async lastWorking(key: string, failed: string) {
    const releaseId = this.worked.get(key);
    const client = this.remote.client;
    const row = this.explorer.view(true).rows.find((r) => r.key === key);
    if (!releaseId || releaseId === failed || !client || !row?.directory) return;
    const { projectId, environment, directory } = row;
    const history = new ReleaseHistory({ projectId, environment, directory });
    await history.read(client, AbortSignal.timeout(15_000));
    const { current, releases } = history.view;
    const release = releases.find((item) => item.releaseId === releaseId);
    const { settings, python } = this.delivery!;
    if (
      current !== failed ||
      !release ||
      !["locked", "source"].includes(release.kind) ||
      (settings.lock?.mode === "frozen" && release.lockDigest !== python?.versions?.current?.digest)
    )
      return;
    return releaseId;
  }

  /** The button names the release, so clicking it is the approval. Local files stay as they are. */
  private async goBack() {
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    const session = delivery && this.sessions.get(delivery.key, "app");
    const releaseId = session?.view.failed?.back;
    const row = state?.foundation?.explorer?.rows.find((r) => r.active);
    if (
      !workspace.isTrusted ||
      !delivery ||
      !client ||
      !host ||
      !releaseId ||
      !row?.directory ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state!.loading ||
      state!.dirty ||
      state!.revision !== this.revision
    )
      return;
    const { key } = delivery;
    const { projectId, environment, directory } = row;
    const selection = this.selection;
    const launch = session!.launch;
    const version = this.versionLabel(key)(releaseId);
    const apps = this.web.onRun(key);
    const reply = await this.deviceOperation(
      "process",
      async (signal) => {
        const guard = () => {
          signal.throwIfAborted();
          if (delivery !== this.delivery || client !== this.remote.client || !workspace.isTrusted)
            throw Error("The workspace or SSH session changed. Refresh Compare Projects.");
        };
        this.step("Verifying " + version);
        await this.checkMember(delivery, selection);
        const history = new ReleaseHistory({ projectId, environment, directory });
        await history.read(client, signal);
        if (history.view.error) throw Error(history.view.error);
        await history.verify(client, "verify", releaseId, signal);
        guard();
        try {
          delivery.clear();
          const release = await history.verify(client, "rollback", releaseId, signal);
          this.explorer.activated(key, undefined, release);
          const request = deployedProcessRequest(delivery, release, false, launch?.args);
          await this.prepareTarget(key, "run", signal);
          await checkBinary(client, request, signal);
          guard();
          this.step("Starting " + version);
          const label = ["JetAnvil", this.targetName, environment, "run", host].join(" · ");
          return await this.sessions.launch(
            client,
            key,
            label,
            request,
            signal,
            request.pythonEnvironment && release.binding.kind === "locked"
              ? release.binding.lockDigest
              : undefined,
            undefined,
            launch,
          );
        } catch (error) {
          // The device may have switched even if the acknowledgement was lost.
          this.explorer.invalidate(key);
          throw error;
        }
      },
      false,
    );
    if (this.planCheck()) this.redraw();
    const started = reply?.result;
    if (apps.length && started?.status === "running" && started.sessionId && client === this.remote.client)
      await this.web.launched(key, started.sessionId, apps);
    return started;
  }

  /** Name the current step in the status bar and on the page. */
  private step(text?: string, kind?: NonNullable<Discovery["busy"]>) {
    if (!this.probe || !this.current) return;
    this.probe.step = text;
    if (kind) this.probe.kind = kind;
    this.publish(this.current);
  }

  /** Runs an approved start. New files are uploaded and verified before the running program is stopped. */
  private async launchSession({
    delivery,
    client,
    host,
    mode,
    request: known,
    without,
    launch,
    running,
    waiting,
    setupGuard,
    apps = [],
  }: {
    delivery: ProjectDelivery;
    client: SSHConnection;
    host: string;
    mode: "run" | "debug" | "native" | "shell";
    /** Missing while files wait, because their release does not exist yet. */
    request?: ReturnType<typeof processRequest>;
    /** A ROS 2 node that the user starts with the system Python. */
    without?: boolean;
    launch?: LaunchArguments;
    running?: ReturnType<ProjectSessions["get"]>;
    waiting?: ProjectPlan;
    setupGuard?: (signal: AbortSignal) => Promise<void>;
    apps?: ReturnType<WebApplications["onRun"]>;
  }) {
    const state = this.current!;
    const selection = this.selection;
    const native = mode === "native";
    const shell = mode === "shell";
    const kind = delivery.settings.runtime?.type;
    const environment = shell ? delivery.python : without ? undefined : programPython(delivery);
    const python = environment?.spec ? environment : undefined;
    const version = this.versionLabel(delivery.key);
    const label = [
      "JetAnvil",
      this.targetName,
      state.environment,
      native ? (kind === "python" ? "Python" : "C++") : mode,
      host,
    ].join(" · ");
    const old = running && { session: running, version: version(running.view.releaseId) };
    let canceled: AbortSignal | undefined;
    delivery.processError = undefined;
    if (waiting) this.debugpy.clear();
    const reply = await this.deviceOperation(
      waiting ? "project" : "process",
      async (signal) => {
        canceled = signal;
        await this.checkMember(delivery, selection);
        const prepared = async () => {
          if (!python) return;
          await this.validateEnvironment(python, signal);
          if (this.remote.client !== client) throw Error("SSH connection changed.");
          const result = await python.update(client, false, signal, () => this.publish(this.current!, false));
          if (this.remote.client !== client || this.environments.get(delivery.key) !== python)
            throw Error("SSH connection changed.");
          if (result.status !== "ready")
            throw Error("Python environment is no longer ready. Review dependencies in Compare Projects.");
          this.sessions.logs.event(delivery.key, "Python environment · ready");
        };
        let sources;
        if (waiting) {
          try {
            await prepared();
            await this.moveFiles(delivery, client, host, { write: true, linkOnly: false }, selection, signal);
          } catch (error) {
            // The old program was not touched. Say so, because the upload failed and not the program.
            if (signal.aborted || old?.session.view.status !== "running") throw error;
            throw Error(message(error) + " " + old.version + " is still running.");
          }
          this.step(old ? "Restarting" : "Starting", "process");
          // The transfer has just verified this release. Later edits belong to the next one, except for a
          // debugger, whose breakpoints need the same lines on both sides.
          if (native) sources = await delivery.recheck(client, signal);
          await this.prepareTarget(delivery.key, "run", signal);
        } else {
          if (!python) sources = await delivery.recheck(client, signal);
          if (!shell) await this.prepareTarget(delivery.key, "run", signal, !!setupGuard);
          signal.throwIfAborted();
          if (python) {
            await prepared();
            // Hashing can be slow on removable storage. Check the release and membership again before
            // stopping a live process.
            await this.checkMember(delivery, selection);
            await this.validateEnvironment(python, signal);
            sources = await delivery.recheck(client, signal);
          }
        }
        signal.throwIfAborted();
        const request = known ?? processRequest(delivery, mode, undefined, launch?.args, without);
        if (native && !sources) throw Error("Verify the debug sources again.");
        try {
          await checkBinary(client, request, signal);
          if (request.runtime?.type === "binary") delete delivery.view.libraryWarning;
        } catch (error) {
          if (!signal.aborted && old?.session.view.status === "running")
            throw Error(message(error) + " " + old.version + " is still running.");
          throw error;
        }
        // A newly prepared venv can differ from the interpreter observed at preview.
        // Detect missing tools before stopping a live debug session on restart.
        if (native && request.runtime?.type === "python") {
          const status = await this.debugpy.update(
            client,
            processRequest(delivery, "native"),
            this.notifyDebugpy,
            {
              signal,
            },
          );
          signal.throwIfAborted();
          if (!status && running)
            throw Error("Could not verify debugpy. The original program is still running.");
          if (status && status.status !== "ready") {
            void window.showWarningMessage(
              "JetAnvil · Select Install debugpy on the active Projects row before debugging.",
            );
            return;
          }
        }
        signal.throwIfAborted();
        if (setupGuard) {
          await setupGuard(signal);
          signal.throwIfAborted();
        }
        if (running) {
          this.step("Stopping " + old!.version);
          if (running.view.status !== "running") throw Error("The original process is no longer running.");
          await running.stop();
          if (this.sessions.get(delivery.key, "app")?.view.status !== "stopped")
            throw Error("Stop could not be confirmed. Inspect the SSH host first.");
        }
        signal.throwIfAborted();
        if (
          !workspace.isTrusted ||
          delivery !== this.delivery ||
          client !== this.remote.client ||
          this.stopped
        )
          throw Error("Session changed. Verify the release again.");
        this.step("Starting " + this.versionLabel(delivery.key)(request.releaseId));
        const started = await this.sessions.launch(
          client,
          delivery.key,
          label,
          request,
          signal,
          python ? (python.versions?.current?.digest ?? "unlocked") : undefined,
          native && sources
            ? {
                ...sources,
                editorPath: this.debugPath(this.folders),
                compiledSourceRoot:
                  delivery.settings.debug?.sourceMap?.buildRoot ?? sources.compiledSourceRoot,
              }
            : undefined,
          launch,
        );
        this.output.appendLine(
          label +
            " · " +
            started.status +
            (started.pid ? (native ? " · Adapter PID " : " · PID ") + started.pid : ""),
        );
        if (native && started.error) void window.showErrorMessage("JetAnvil · " + started.error);
        return started;
      },
      false,
    );
    if (canceled?.aborted && this.remote.client === client && waiting)
      void window.showInformationMessage(
        "JetAnvil · Canceled. " +
          (old?.session.view.status === "running"
            ? this.targetName + " still runs " + old.version + "."
            : this.targetName + " was not started."),
      );
    // A failed transfer or a changed file leaves nothing to compare with. Read the device again.
    if (this.planCheck()) this.redraw();
    const launched = reply?.result;
    const started = this.sessions.get(delivery.key, "app");
    if (launch && launched?.pid && started && !started.view.failed) {
      started.remembered = !this.usedArguments.knows(delivery.key, launch.args);
      await this.usedArguments.remember(delivery.key, launch);
    }
    if (
      apps.length &&
      typeof launched === "object" &&
      launched?.status === "running" &&
      launched.sessionId &&
      client === this.remote.client
    )
      await this.web.launched(delivery.key, launched.sessionId, apps);
    return reply?.result;
  }

  /** Open the page of the adaptation check without starting anything. */
  private openCheck() {
    this.adaptation.show();
    return this.delivery && this.inspectMember(this.delivery.key, "check");
  }

  /** Find out what the connected device needs for the active project. It reads this computer, the device and
   * PyPI. Nothing is installed, uploaded or written. */
  private async checkDevice(ask = false) {
    const state = this.current;
    const { client } = this.remote;
    const { delivery } = this;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      !delivery ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state.loading ||
      state.revision !== this.revision
    )
      return;
    if (!client || state.dirty) {
      void window.showWarningMessage(
        "JetAnvil · " + (client ? "Save jetanvil.yaml first." : "Connect via SSH first."),
      );
      return;
    }
    const host = state.ssh?.host;
    this.confirming = true;
    let python;
    try {
      python = await this.chosen(() => this.adaptation.choosePython(ask));
    } finally {
      this.confirming = false;
    }
    if (python === undefined || !host) return;
    if (delivery !== this.delivery || client !== this.remote.client) return this.dropped();
    await this.openCheck();
    const done = await this.deviceOperation(
      "check",
      async (signal) => {
        await this.adaptation.run(client, host, python, signal, (text) => this.step(text));
        return true;
      },
      false,
    );
    return done?.result;
  }

  private setupJournal(delivery: ProjectDelivery) {
    const lock = delivery.python?.versions;
    if (!lock) throw Error("Review this project's Python dependencies first.");
    return new SetupJournal(this.context.globalStorageUri.fsPath, lock.path);
  }

  private async pendingSetup(delivery: ProjectDelivery) {
    if (!delivery.python?.versions || !this.context.globalStorageUri) return;
    try {
      const record = await this.setupJournal(delivery).read();
      delivery.setupRecovery = record
        ? "Pending setup · " +
          record.environment +
          " · " +
          (record.phase === "preparing" ? "Not submitted" : "Verify the release and lock before continuing")
        : undefined;
    } catch (error) {
      delivery.setupRecovery = message(error);
    }
  }

  private setupReady(delivery: ProjectDelivery, host: string, client: SSHConnection) {
    const python = delivery.python;
    const runtime = delivery.settings.runtime;
    if (!client.setupTargetId) return "Reconnect to a device with a compatible Runner.";
    if (delivery.view.blocked || delivery.setupRecovery)
      return delivery.view.blocked || delivery.setupRecovery!;
    if (runtime?.type !== "python" || !runtime.entry) return "Save a Python entry in jetanvil.yaml.";
    if (runtime.terminal === false || (runtime.restart && runtime.restart !== "never"))
      return "Use Service for background runs and automatic restarts.";
    if (runtime.ros2 && !delivery.ros?.view.enabled) return "Check the ROS 2 runtime before setup.";
    if (delivery.build?.plan?.location === "target") return "Build on the device and deploy separately.";
    if (delivery.build && delivery.build.view.status !== "built") return "Build this project first.";
    if (!python?.versions || python.spec?.mode !== "isolated")
      return "Set Up and Run needs an isolated Python environment with saved dependencies.";
    if (python.blocked) return python.blocked;
    if (python.view.status === "changed") return "Review the changed Python environment first.";
    const fit = this.adaptation.setupFit(host, client);
    if (!fit) return checkFirst;
    return setupRosProblem(delivery.ros?.view, fit.ros) ?? fit;
  }

  /** The page can request a review. The only executable plan is built here from saved project data. */
  private async setupAndRun(delivery: ProjectDelivery, recover: boolean) {
    const { client, label: host } = this.remote;
    const python = delivery.python;
    const versions = python?.versions;
    if (!python || !versions || this.starting || this.controller.activeId) return;
    const selection = this.selection;
    const journal = this.setupJournal(delivery);
    const target = delivery.setupTarget;
    const name = this.targetName;
    this.starting = true;
    try {
      const reply = await this.deviceOperation(
        "project",
        async (signal) => {
          const revision = this.revision;
          const guard = () => {
            signal.throwIfAborted();
            if (
              !workspace.isTrusted ||
              this.stopped ||
              this.revision !== revision ||
              this.current?.dirty ||
              this.probe?.sourceChanged ||
              delivery !== this.delivery ||
              client !== this.remote.client ||
              this.environments.get(delivery.key) !== python ||
              !isDeepStrictEqual(delivery.setupTarget, target) ||
              pendingSaves(workspace.textDocuments, delivery.root, selection?.path).size
            )
              throw Error("The project or SSH connection changed. Save your work and review setup again.");
          };
          const local = { target, journal, signal, guard };
          guard();
          await this.checkMember(delivery, selection);
          await delivery.checkSaved();
          const pending = await journal.read();
          if (recover) {
            if (!pending) return;
            const before = pending.phase === "preparing";
            const option = before ? "Clear Pending Setup" : "Verify and Finish";
            const discard = "Discard Record…";
            const sameTarget =
              pending.target === client?.setupTargetId && pending.directory === target.directory;
            const details = [
              pending.directory,
              "Previous release " + (pending.previous?.slice(0, 12) ?? "none"),
              "Expected release " + (pending.releaseId?.slice(0, 12) ?? "not assigned"),
              "Python lock " + pending.lock.binding.lockDigest.slice(0, 12),
            ];
            const choice = await window.showWarningMessage(
              "JetAnvil · Review Pending Setup · " +
                name +
                " · " +
                pending.environment +
                (client && host ? " on " + host : " · Offline"),
              {
                modal: true,
                detail: [
                  ...details,
                  before
                    ? "No commit was sent. Clearing this record prevents another window from completing this setup."
                    : sameTarget
                      ? "Verify the current release and Python binding before finishing the original lock update. If they differ, review deployment history."
                      : "The SSH destination or deployment folder differs. Reconnect to the original target to finish setup.",
                  "This does not start a program, install packages or switch releases.",
                ].join("\n"),
              },
              ...(before ? [option] : sameTarget ? [option, discard] : [discard]),
            );
            if (!choice) return;
            if (choice === discard) {
              const confirmed = await window.showWarningMessage(
                "JetAnvil · Discard the local setup record for " + name + " · " + pending.environment + "?",
                {
                  modal: true,
                  detail: [
                    ...details,
                    "The device may already be running a different release. Wait for other windows to finish, then compare deployment history with jetanvil.lock.",
                    "Only the local recovery record will be removed. The device and lock file will not change.",
                  ].join("\n"),
                },
                "Discard Record",
              );
              if (confirmed !== "Discard Record") return;
            } else if (choice !== option) return;
            await this.checkMember(delivery, selection);
            await delivery.checkSaved();
            if (!before && choice !== discard && !sameTarget) return;
            const result =
              choice === discard || before || !client
                ? await discardSetup(local, pending)
                : await recoverSetup({ ...local, versions, client }, pending);
            if (result === "recovered") python.bindLock();
            delivery.clear();
            this.explorer.invalidate(delivery.key);
            void window.showInformationMessage(
              result === "recovered"
                ? "JetAnvil · Release verified and lock reconciled. Run when ready."
                : before
                  ? "JetAnvil · Cleared the unsubmitted setup. The lock is unchanged."
                  : "JetAnvil · Discarded the local setup record. Compare the release and lock before running.",
            );
            return;
          }
          if (pending) throw Error("Review Pending Setup in Check before continuing.");
          if (!host || !client?.setupTargetId) throw Error("Reconnect and run Check before setup.");
          const scope = { ...local, client, versions };
          const inspected = this.adaptation.state(host, false)?.view;
          if (!inspected?.saved || inspected.items.some((item) => !item.done && !item.id.startsWith("sdk:")))
            throw Error("Save the project and finish the open checks before setup.");
          const runtime = delivery.settings.runtime;
          const fit = this.setupReady(delivery, host, client);
          if (typeof fit === "string") throw Error(fit);
          if (!runtime?.entry) throw Error("Save the Python project and run Check again.");
          const ros2 = delivery.ros?.runtime();
          const checkRos = async (signal: AbortSignal) => {
            if (!ros2) return;
            const { ros } = await client.inspectRuntime({ imports: [], packages: [] }, signal);
            if (!Object.hasOwn(ros, ros2.distribution) || !isDeepStrictEqual(ros2, delivery.ros?.runtime()))
              throw Error("Verify the system ROS 2 " + ros2.distribution + " runtime before setup.");
          };
          const input = python.setupInput(fit.importChecks);
          const session = this.sessions.get(delivery.key, "app");
          if (session && ["lost", "starting", "stopping"].includes(session.view.status))
            throw Error("Review the existing session before starting setup.");
          const running = session?.view.status === "running" ? session : undefined;
          const previous = running && {
            id: running.view.sessionId,
            pid: running.view.pid,
            release: running.view.releaseId,
          };
          let launch = keepArguments(runtime, running || session?.view.failed ? session?.launch : undefined);
          const apps = this.web.onRun(delivery.key);
          const sameSession = () => {
            if (
              this.sessions.get(delivery.key, "app") !== session ||
              (running &&
                (running.view.status !== "running" ||
                  previous?.id !== running.view.sessionId ||
                  previous?.pid !== running.view.pid ||
                  previous?.release !== running.view.releaseId)) ||
              !isDeepStrictEqual(apps, this.web.onRun(delivery.key))
            )
              throw Error("The current session or Web applications changed. Review setup again.");
          };
          const beforeWrite = () => {
            guard();
            sameSession();
            if (
              fit !== this.setupReady(delivery, host, client) ||
              !isDeepStrictEqual(input, python.setupInput(fit.importChecks))
            )
              throw Error("Dependencies or their source changed. Run Check again.");
          };
          const check = async () => {
            beforeWrite();
            await this.checkMember(delivery, selection);
            await this.validateEnvironment(python, signal);
            await checkRos(signal);
            await this.prepareTarget(delivery.key, "deploy", signal, true);
            await this.prepareTarget(delivery.key, "run", signal, true);
            await checkSetupService(client, target, signal);
            beforeWrite();
          };
          this.step("Checking target and Python requirements");
          await check();
          const setup = await client.previewPythonSetup(input.request, input.imports, signal);
          if (setup.target.python !== fit.device.python || setup.target.machine !== fit.device.machine)
            throw Error("The device Python platform changed. Run Check again.");
          const lock = versions.setupLock(setup.request);
          this.step("Comparing local and deployed files");
          const files = await delivery.setupFiles(
            client,
            lock.binding,
            signal,
            (event) => {
              if (event.phase === "upload") this.step("Uploading " + event.path);
            },
            this.architecture,
          );
          const { plan } = files;
          this.confirming = true;
          try {
            for (;;) {
              beforeWrite();
              checkSetupEntry(delivery, plan, launch.args);
              const choice = await askReview(
                setupReview({
                  name,
                  host,
                  plan,
                  setup,
                  fit,
                  entry: runtime.entry,
                  launch,
                  env: runtime.env,
                  cwd: runtime.cwd,
                  pages: apps,
                  ros2,
                  running: running?.view,
                  originalLock: versions.current?.digest,
                }),
              );
              if (choice === "start") break;
              if (choice !== "arguments") return;
              // Saving a preset edits the manifest. This approval only covers this run.
              const answer = await editArguments({
                launch,
                host,
                runtime,
                running: running?.launch?.args,
                recent: this.usedArguments.list(delivery.key),
                title: "Arguments for this run",
                verb: "Use",
                allowSave: false,
                prompt: "Enter returns to setup. Escape keeps the earlier arguments.",
              });
              if (answer && "launch" in answer) launch = answer.launch;
            }
          } finally {
            this.confirming = false;
          }
          await check();
          await files.check();
          beforeWrite();
          let environmentReady = false;
          const result = await publishSetup(
            { ...scope, guard: beforeWrite },
            {
              lock,
              plan,
              sync: files.sync,
              prepare: async () => {
                const installed = await client.installPythonSetup(
                  setup,
                  (event) => {
                    const text = setupProgress(event, setup);
                    this.step(text);
                    this.output.appendLine("JetAnvil · " + name + " · " + text);
                  },
                  signal,
                );
                if (installed.status !== "ready")
                  throw Error("The isolated Python environment is not ready.");
                environmentReady = true;
                await check();
                this.step("Verifying and deploying project files");
              },
            },
          ).catch((error: unknown) => {
            if (!environmentReady) throw error;
            throw Error(
              message(error) + " The Python environment was prepared. Setup will check it for reuse.",
            );
          });
          python.bindLock();
          this.debugpy.clear();
          delivery.clear();
          if (!plan.current) delivery.clearDetails();
          this.explorer.record(
            result,
            !plan.current ? true : plan.linkPending ? "link" : false,
            false,
            delivery.nodes,
          );
          if (this.current?.foundation) this.current.foundation.lock = delivery.lockStatus();
          guard();
          await this.moveFiles(delivery, client, host, { write: false, linkOnly: false }, selection, signal);
          if (
            !delivery.release ||
            delivery.release.previous !== result.previous ||
            !isDeepStrictEqual(delivery.release.binding, lock.binding)
          )
            throw Error(
              "The saved project no longer matches the published release. Review deployment history.",
            );
          guard();
          sameSession();
          return { launch, running, apps, sameSession, checkRos, id: result.previous };
        },
        false,
      );
      const next = reply?.result;
      if (next?.id && host && client && delivery === this.delivery && client === this.remote.client) {
        const verify = async (signal: AbortSignal) => {
          next.sameSession();
          await next.checkRos(signal);
          await checkSetupService(client, target, signal);
          next.sameSession();
          if (
            delivery !== this.delivery ||
            client !== this.remote.client ||
            this.current?.dirty ||
            delivery.release?.previous !== next.id ||
            this.probe?.sourceChanged ||
            !(await versions.unchanged())
          )
            throw Error("Review the published release before starting.");
          next.sameSession();
        };
        const launched = await this.launchSession({
          delivery,
          client,
          host,
          mode: "run",
          launch: next.launch,
          running: next.running,
          apps: next.apps,
          setupGuard: verify,
        });
        if (!launched && !this.stopped && this.delivery === delivery && this.remote.client === client)
          void window
            .showWarningMessage(
              "JetAnvil · The release was deployed but startup was not confirmed. Review history to restore a previous release.",
              "Review History",
            )
            .then((answer) => {
              if (answer && !this.stopped && delivery === this.delivery)
                void this.inspectMember(delivery.key, "history");
            });
      }
    } finally {
      this.starting = false;
      if (!this.stopped && this.delivery === delivery) {
        await this.pendingSetup(delivery);
        if (delivery.setupRecovery)
          this.output.appendLine("JetAnvil · " + delivery.setupRecovery + ". Review Pending Setup in Check.");
        this.planCheck();
        this.redraw();
      }
    }
  }

  private async addVisualizationSdk(site?: SdkSite) {
    const { current: state, delivery, selection, revision } = this;
    if (!workspace.isTrusted) throw Error("Trust this workspace before adding SDK files.");
    if (!state?.foundation || !delivery)
      throw Error("Select a Project v2 environment to add the visualization SDK.");
    const ready = () =>
      !this.stopped &&
      workspace.isTrusted &&
      !this.probe &&
      !this.starting &&
      !this.controller.activeId &&
      this.delivery === delivery &&
      this.selection === selection &&
      !this.current?.loading &&
      this.revision === revision &&
      this.current?.revision === revision;
    if (this.confirming || !ready())
      throw Error("Wait for the current operation to finish before adding SDK files.");
    let root = delivery.root;
    const guard = () => {
      if (!ready() || this.current?.dirty) return false;
      checkFolders(this.folders);
      return !pendingSaves(workspace.textDocuments, delivery.root, selection?.path).size;
    };
    const check = async () => {
      await this.checkMember(delivery, selection);
      await delivery.savedProject();
      if (root !== (await sdkRoot(delivery.root)) || !guard())
        throw Error("Project or selection changed. Save files and try again.");
    };
    this.confirming = true;
    let touched: string | undefined;
    try {
      root = await sdkRoot(delivery.root);
      await check();
      const chosen = await chooseSdk(
        this.context.extensionPath,
        state.project,
        root,
        delivery.settings,
        guard,
        site,
      );
      if (!chosen) return;
      await check();
      const { plan, setup, count, first } = chosen;
      if (count) touched = join(delivery.root, plan.parent, "jetanvil_viz", plan.files[0]!.path);
      const created = await applySdk(plan, guard);
      if (guard()) await sdkAdded(plan, created.length, first, setup);
    } finally {
      this.confirming = false;
      // Writes made with fs, including an interrupted copy, need a fresh file preview.
      if (touched && !this.stopped && this.delivery === delivery) {
        this.adaptation.touched(touched);
        await delivery.build?.resetTarget();
        if (this.delivery === delivery) await this.refresh();
      }
    }
  }

  private async checkAction(intent: CheckMessage) {
    const { action } = intent;
    if (action === "run" || action === "python") return this.checkDevice(action === "python");
    const state = this.current;
    const { delivery } = this;
    const host = state?.ssh?.host;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      !delivery ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      state.loading ||
      state.revision !== this.revision
    )
      return;
    if (action === "addVisualizationSdk" || action === "fileSelection" || action === "openSetup") {
      const item = state.foundation.check?.view?.items.find((x) => x.id === intent.item);
      if (!host || !item?.actions?.some((a) => a.action === action)) return;
      const site = this.adaptation.sdkSite(host, item.id);
      if (!site) return;
      if (action === "openSetup") {
        if (!site.setup) return;
        const root = await sdkRoot(delivery.root);
        const path = join(root, site.setup);
        if (
          !path.startsWith(root + "/") ||
          (await sdkRoot(path)) !== path ||
          delivery !== this.delivery ||
          !workspace.isTrusted
        )
          throw Error("The package changed. Check again before opening setup.py.");
        await window.showTextDocument(this.editorUri(vscode.Uri.file(path)), {
          viewColumn: vscode.ViewColumn.Beside,
          preview: true,
        });
        return;
      }
      return action === "fileSelection" ? this.show("configuration") : this.addVisualizationSdk(site);
    }
    if (action === "recoverSetup") return this.setupAndRun(delivery, true);
    if (!host) return;
    if (action === "setup") return this.setupAndRun(delivery, false);
    if (action === "terminal") return this.remote.connected ? this.remote.openTerminal() : undefined;
    if (action === "environment") return this.inspectMember(delivery.key, "environment");
    this.confirming = true;
    let again;
    try {
      if (action === "saveProject" && state.foundation.check?.view?.packages.length)
        await this.environments.usePyPI(delivery.key);
      again = await this.adaptation.act(intent, host, () => !this.stopped && delivery === this.delivery);
    } finally {
      this.confirming = false;
      if (this.current && !this.current.loading && this.current.revision === this.revision)
        this.publish({ ...this.current, revision: ++this.revision });
    }
    return again && this.remote.connected ? this.checkDevice() : true;
  }

  private async buildProject() {
    const state = this.current;
    const delivery = this.delivery;
    const build = delivery?.build;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      !delivery ||
      !build?.plan ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      this.controller.activeId ||
      state.loading ||
      state.dirty ||
      state.revision !== this.revision
    )
      return;

    const selection = this.selection;
    const target = build.plan.location === "target" ? this.remote.client : undefined;
    if (build.plan.location === "target" && !target) {
      void window.showWarningMessage("Connect to the ARM64 SSH device before building.");
      return;
    }
    const host = target ? this.remote.label + " · Linux/arm64" : build.view.host;
    const tag = [state.project, state.environment, build.plan.system].join(" · ");
    const option = {
      label: "Build Project",
      description: host + " · " + delivery.root,
      detail: build.plan.commands.map(({ argv }) => JSON.stringify(argv)).join(" → "),
    };
    this.confirming = true;
    try {
      const answer = await window.showQuickPick([option, { label: "Cancel" }], {
        title: "JetAnvil · Build " + tag + "?",
        placeHolder: target
          ? "Upload selected files and run build scripts as the SSH user? Only build trusted code."
          : "Build scripts run with your account permissions on the extension host. Only build trusted code.",
      });
      if (answer !== option) return;
    } finally {
      this.confirming = false;
    }
    if (delivery !== this.delivery || state.revision !== this.revision || !workspace.isTrusted)
      return this.dropped();
    this.output.show(true);
    const reply = await this.deviceOperation("build", async (signal) => {
      await this.checkMember(delivery, selection);
      signal.throwIfAborted();
      if (target) {
        if (target !== this.remote.client) throw Error("The SSH build device changed.");
        await this.prepareTarget(delivery.key, "build", signal);
      }
      this.output.appendLine(tag + " · Building on " + host);
      let last = 0;
      await delivery.runBuild(
        signal,
        (line) => {
          if (signal.aborted || delivery !== this.delivery || !this.current) return;
          this.output.appendLine(line);
          if (Date.now() - last < 100) return;
          last = Date.now();
          this.publish(this.current, false);
        },
        target,
      );
      if (target && target !== this.remote.client) throw Error("The SSH build device changed.");
      await this.checkMember(delivery, selection);
      signal.throwIfAborted();
      this.output.appendLine(
        tag + " · Built " + build.view.artifacts!.length + " files · " + build.view.fingerprint,
      );
      return build.view.fingerprint;
    });
    if (reply && this.planCheck()) this.redraw();
    if (reply?.revision === this.revision) return reply.result;
  }

  /** From Release Review, or from a start review that shows a single changed file. */
  private async comparePreview(index: number, review = false) {
    const state = this.current;
    const delivery = this.delivery;
    const plan = delivery?.pending;
    const client = this.remote.client;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      (!review && (state.tab === "device" || !this.panel.visible)) ||
      !delivery ||
      !client ||
      !this.remote.connected ||
      this.confirming ||
      state.dirty ||
      !plan?.previous ||
      plan.current ||
      !plan.needed.includes(index)
    )
      return;
    const selection = this.selection;
    const title = [this.remote.label, state.project, state.environment, "current → preview"].join(" · ");
    const reply = await this.deviceOperation(
      "files",
      async (signal) => {
        try {
          await this.checkMember(delivery, selection);
          await delivery.checkSaved();
          const comparison = await ProjectTransport.comparePreview(client, plan, index, signal);
          signal.throwIfAborted();
          if (
            this.probe?.sourceChanged ||
            !workspace.isTrusted ||
            this.remote.client !== client ||
            this.delivery !== delivery ||
            delivery.pending !== plan ||
            this.current?.dirty ||
            (!review && (!this.panel.visible || this.current?.tab === "device"))
          )
            return;
          await this.releaseDiff.open(comparison, title, "preview");
          return true;
        } catch (error) {
          signal.throwIfAborted();
          // An added, binary or oversized file can still be reviewed by its manifest.
          void window.showWarningMessage(
            "JetAnvil · Could not compare. " +
              message(error) +
              " Both versions must be UTF-8 text up to 256 KiB.",
          );
        }
      },
      false,
    );
    return reply?.result;
  }

  private async publishFiles(write: boolean, step = "") {
    const state = this.current;
    const delivery = this.delivery;
    const client = this.remote.client;
    const host = this.remote.label;
    const uri = this.uri;
    if (
      !workspace.isTrusted ||
      !state?.foundation ||
      !uri ||
      !delivery ||
      this.stopped ||
      this.probe ||
      this.confirming ||
      state.loading ||
      state.dirty ||
      state.revision !== this.revision
    )
      return;
    if (!client || !host || delivery.view.blocked) {
      void window.showWarningMessage("JetAnvil · " + (delivery.view.blocked ?? "Connect via SSH first."));
      return;
    }
    const plan = delivery.pending;
    const linkOnly = !!(plan?.current && plan.linkPending);
    let editDetails = false;
    if (write) {
      if (!plan) return;
      this.confirming = true;
      try {
        const review = deployReview(plan, {
          name: this.targetName,
          host,
          label: this.versionLabel(delivery.key),
        });
        const option = linkOnly
          ? { label: "Update Project Link", ...deliverySummary(plan, host) }
          : review.option;
        const details = {
          label: "Set release details…",
          description: "Edit name and notes, then preview again",
        };
        const answer = await window.showQuickPick(
          [
            option,
            ...(linkOnly ? [] : [details]),
            { label: "Cancel" },
            ...(linkOnly ? [] : review.details),
            ...deliveryReview(plan),
          ],
          {
            title: linkOnly ? "Update the project link of " + this.targetName + " on " + host : review.title,
            matchOnDescription: true,
            placeHolder: linkOnly
              ? "Only the link will change. The current release and running processes stay in place."
              : step + "Nothing is written to the device until you confirm.",
          },
        );
        editDetails = answer === details;
        if (answer !== option && !editDetails) return;
      } finally {
        this.confirming = false;
      }
    }
    if (
      delivery !== this.delivery ||
      client !== this.remote.client ||
      this.revision !== state.revision ||
      this.stopped ||
      this.probe ||
      !workspace.isTrusted ||
      plan !== delivery.pending
    )
      return this.dropped();
    if (editDetails) return this.chooseReleaseDetails();
    this.output.show(true);
    return this.transferFiles(delivery, client, host, write, linkOnly);
  }

  /** Compare or run an approved deployment. Its caller owns the review. */
  private async transferFiles(
    delivery: ProjectDelivery,
    client: SSHConnection,
    host: string,
    write: boolean,
    linkOnly = false,
  ) {
    const selection = this.selection;
    this.debugpy.clear();
    const reply = await this.deviceOperation("project", (signal) =>
      this.moveFiles(delivery, client, host, { write, linkOnly, fileCheck: true }, selection, signal),
    );
    if (write && !reply && this.planCheck()) this.redraw();
    if (reply?.revision === this.revision) {
      if (reply.result.current && delivery.settings.runtime?.type === "python")
        void this.debugpyAction(false);
      return structuredClone(reply.result);
    }
  }

  private async moveFiles(
    delivery: ProjectDelivery,
    client: SSHConnection,
    host: string,
    { write, linkOnly, fileCheck }: { write: boolean; linkOnly: boolean; fileCheck?: boolean },
    selection: Selection | undefined,
    signal: AbortSignal,
  ) {
    const tag = [this.targetName, this.current?.environment, host].join(" · ");
    this.output.appendLine(
      tag +
        (write
          ? linkOnly
            ? " · Updating project link"
            : " · Deploying files"
          : " · Checking local and remote files"),
    );
    await this.checkMember(delivery, selection);
    if (write && !linkOnly) await this.prepareTarget(delivery.key, "deploy", signal);
    signal.throwIfAborted();
    let last = 0,
      lastTree = 0;
    const result = await delivery.transfer(
      client,
      write,
      signal,
      (progress) => {
        const now = Date.now();
        if (now - last < 100 || signal.aborted || !this.current || delivery !== this.delivery) return;
        last = now;
        delivery.view.progress = progress;
        const updateTree = now - lastTree >= 350;
        if (updateTree) lastTree = now;
        this.publish(this.current, updateTree);
      },
      this.architecture,
    );
    if (client !== this.remote.client || delivery !== this.delivery)
      throw Error("SSH session changed. Preview changes again.");
    const scope = this.remote.checkpointScope;
    if (scope && result.current && delivery.view.mode === "direct") {
      const roots = new DirectRoots(this.context.workspaceState, scope, result.projectId);
      try {
        await roots.remember(result.environment, result.directory);
      } catch {
        this.output.appendLine("Could not remember the direct deployment directory in workspace settings.");
      }
      signal.throwIfAborted();
      if (client !== this.remote.client || delivery !== this.delivery)
        throw Error("SSH session changed. Preview changes again.");
    }
    this.explorer.record(result, write && linkOnly ? "link" : write, false, delivery.nodes);
    if (write && !linkOnly) await this.explorer.label(client, delivery.key, signal);
    else await this.nameRelease(client, delivery.key, result, signal);
    if (!write && (!result.current || result.linkPending)) {
      for (const row of deliveryReview(result))
        this.output.appendLine("  " + row.label + " · " + row.description);
    }
    this.output.appendLine(
      [
        tag,
        write ? (linkOnly ? "Project link updated" : "Published") : result.current ? "Up to date" : "Preview",
        ...(result.current && !result.linkPending ? ["~/JetAnvil/" + result.linkName] : []),
        result.directory + "/current",
        result.files.length + " files",
        ...(!write && result.current && !result.linkPending
          ? ["Local " + gitStatusLabel(result.metadata, "preview"), "Release history unchanged"]
          : []),
        ...(!write && (!result.current || result.linkPending)
          ? [
              deliverySummary(result, host).detail,
              result.current
                ? "Select Update Project Link to review and confirm."
                : "Select Deploy Files to review and confirm.",
            ]
          : [(result.uploaded ?? result.needed).length + " uploads"]),
      ].join(" · "),
    );
    if (fileCheck && result.current && !linkOnly && delivery.release === result) {
      // A static advisory must not turn a successful file operation into a failed deployment.
      try {
        const request = binaryFileRequest(delivery);
        const warning = request && (await client.checkLibraries(request, "files", signal));
        if (
          warning &&
          !signal.aborted &&
          delivery.release === result &&
          client === this.remote.client &&
          delivery === this.delivery
        ) {
          delivery.view.libraryWarning = warning;
          this.output.appendLine(tag + " · " + warning);
          if (write)
            void window
              .showWarningMessage("JetAnvil · " + this.targetName + " · " + warning, "Show Output")
              .then((choice) => {
                if (choice && !this.stopped) this.output.show(true);
              });
        }
      } catch {
        signal.throwIfAborted();
        this.output.appendLine(tag + " · Native library check unavailable.");
      }
    }
    return result;
  }

  private async workspaceAction(write: boolean, focus = true) {
    const state = this.current;
    if (
      !workspace.isTrusted ||
      !state ||
      !this.uri ||
      !this.remote.connected ||
      this.probe ||
      state.source.kind !== "runner" ||
      !state.source.sshHost ||
      !state.preview?.report ||
      state.revision !== this.revision ||
      state.dirty ||
      state.loading ||
      this.controller.activeId
    )
      return;
    if (
      write &&
      (!this.remote.view(state, true).canPrepare ||
        workspace.textDocuments.some((d) => same(this.uri, d.uri) && d.isDirty))
    )
      return;
    const uri = this.uri.toString();
    this.artifacts.clear();
    this.engines.clear(write ? state.environment : undefined);
    const reply = await this.deviceOperation(
      "workspace",
      (signal) => this.remote.workspace(uri, state, write, signal),
      focus,
    );
    if (!reply || reply.revision !== this.revision) return;
    return structuredClone(reply.result);
  }

  private async chooseArtifact(role: ArtifactRole) {
    const state = this.current;
    const file = this.uri;
    const list = state?.ssh?.artifacts;
    if (
      !workspace.isTrusted ||
      this.probe ||
      !state ||
      !list ||
      list.sample ||
      file?.scheme !== "file" ||
      !list.sources.some((source) => source.role === role)
    )
      return;
    const [selected] =
      (await this.chosen(() =>
        window.showOpenDialog({
          title:
            "JetAnvil · Select " +
            { model: "ONNX model", engine: "TensorRT engine", application: "application" }[role],
          defaultUri: vscode.Uri.joinPath(file, ".."),
          canSelectMany: false,
          canSelectFolders: false,
          filters:
            role === "model"
              ? { ONNX: ["onnx"] }
              : role === "engine"
                ? { TensorRT: ["engine", "plan", "trt"] }
                : undefined,
        }),
      )) ?? [];
    if (!selected || !workspace.isTrusted || this.probe) return;
    if (selected.scheme !== "file") throw new Error("Choose a file on the workspace host.");
    checkFolders(this.folders);
    const root = dirname(file.fsPath);
    const opened = visiblePaths(root, this.folders).find((dir) => selected.fsPath.startsWith(dir + "/"));
    this.artifacts.set(state.environment, pickedSource(opened ?? root, selected.fsPath, role));
    this.engines.clear(state.environment);
    this.publish({ ...this.current!, revision: ++this.revision });
  }

  /** Preview and sync each use a fresh local read. Neither accepts paths, remote
   * identity, configuration or a previous plan from the Webview or command API. */
  private async transfer(write: boolean) {
    const state = this.current;
    const file = this.uri;
    const client = this.remote.client;
    if (
      !workspace.isTrusted ||
      !state ||
      !file ||
      !client ||
      this.probe ||
      this.controller.activeId ||
      this.stopped ||
      state.revision !== this.revision ||
      !state.ssh?.artifacts ||
      workspace.textDocuments.some((d) => same(file, d.uri) && d.isDirty)
    )
      return;
    const ssh = this.remote.view(state, true);
    const selection = this.artifacts.view(state, ssh, same(file, example));
    if (!selection || (!selection.sample && file.scheme !== "file")) return;
    const target = workspaceParams(file.toString(), state, false);
    if (ssh.workspace?.sha256 !== target.sha256) return;
    const { sources, sample, plan } = selection;
    if (write && (!plan || plan.current || selection.error)) return;
    this.artifacts.clear();
    this.engines.clear(write ? state.environment : undefined);
    const validation = this.artifacts.view(state, ssh, sample);
    if (validation?.error) {
      this.publish(state);
      return;
    }
    checkFolders(this.folders);
    const root = sample ? this.context.asAbsolutePath("dist/demo") : dirname(file.fsPath);
    const transport = new FileTransport(client, root);
    this.remote.error = undefined;
    if (write) this.artifacts.result = { plan };
    const reply = await this.deviceOperation("artifacts", async (signal) => {
      const progress = (progress: TransferProgress) => {
        if (signal.aborted || !this.current || this.remote.client !== client) return;
        this.artifacts.result = { ...this.artifacts.result, progress };
        this.publish(this.current, false);
      };
      const result =
        write && plan
          ? await transport.sync(target, sources, plan, signal, progress)
          : await transport.preview(target, sources, signal, progress);
      signal.throwIfAborted();
      if (this.remote.client !== client) throw new Error("SSH connection changed. Preview changes again.");
      this.artifacts.result = { plan: result };
      if (!result.current) this.engines.clear(state.environment);
      const roles = write ? (result.uploaded ?? []) : result.needed;
      this.output.appendLine(
        [
          state.environment,
          sample ? "Demo files" : "Project files",
          write ? "Sync verified" : "Artifact preview",
          roles.length + " files",
          transferBytes(result, roles) + " bytes",
        ].join(" · "),
      );
      return result;
    });
    if (reply && this.revision === reply.revision) return structuredClone(reply.result);
  }

  private remoteTaskContext() {
    const state = this.current;
    const file = this.uri;
    const client = this.remote.client;
    if (
      !workspace.isTrusted ||
      !state ||
      !file ||
      !client ||
      this.probe ||
      this.controller.activeId ||
      this.stopped ||
      state.revision !== this.revision ||
      workspace.textDocuments.some((d) => same(file, d.uri) && d.isDirty)
    )
      return;
    const demo = same(file, example);
    if (!demo && file.scheme !== "file") return;
    const ssh = this.remote.view(state, true);
    ssh.artifacts = this.artifacts.view(state, ssh, demo);
    ssh.engine = this.engines.view(state, ssh);
    checkFolders(this.folders);
    const root = demo ? this.context.asAbsolutePath("dist/demo") : dirname(file.fsPath);
    return { state, file, client, root, ssh };
  }

  private async liveInput(action: LiveAction) {
    const session = this.engines.deployment;
    if (action === "stop") {
      if (!this.current || this.probe?.kind !== "deployment" || !session.stopLive()) return;
      this.publish(this.current);
      return true;
    }
    const context = this.remoteTaskContext();
    const deployment = context?.state.ssh?.deployment;
    if (!context || !context.ssh.host || !deployment?.actions.includes("check") || this.choosingMedia) return;
    const live = deployment.video?.live;
    if ((action === "clear" || action === "fps") && !live) return;
    this.choosingMedia = true;
    try {
      const fps = live?.fps ?? 10;
      const selected = action === "choose" ? await pickCapture(context.ssh.host, fps) : undefined;
      const limit = action === "fps" ? await pickStreamFps(fps) : undefined;
      if ((action === "choose" && !selected) || (action === "fps" && (!limit || limit === fps))) return;
      if (this.revision !== context.state.revision || this.remoteTaskContext()?.client !== context.client)
        return this.dropped();
      if (limit) session.changeFps(limit);
      else session.selectLive(action === "sample" ? { kind: "sample", fps } : selected);
      this.panel.show();
      this.publish({ ...this.current!, tab: "device", revision: ++this.revision });
      return this.current?.ssh?.deployment?.video?.sha256;
    } finally {
      this.choosingMedia = false;
    }
  }

  private async mediaInput(kind: "image" | "video", action: MediaAction) {
    const context = this.remoteTaskContext();
    if (!context || this.choosingMedia || !context.state.ssh?.deployment?.actions.includes("check")) return;
    const { state, client } = context;
    if (
      action === "clear" &&
      (!context.state.ssh.deployment[kind] || context.state.ssh.deployment.video?.live)
    )
      return;
    const video = kind === "video";
    this.choosingMedia = true;
    const current = () =>
      !this.stopped &&
      !this.probe &&
      !this.controller.activeId &&
      workspace.isTrusted &&
      this.revision === state.revision &&
      this.remote.client === client;
    try {
      if (action !== "clear") {
        const sample = action === "sample";
        let path = this.context.asAbsolutePath(video ? "dist/data/coffee-pan.mp4" : "dist/data/coffee.png");
        if (!sample) {
          const [selected] =
            (await window.showOpenDialog({
              title: video ? "JetAnvil · Choose Inference Video" : "JetAnvil · Choose Inference Image",
              openLabel: "Preview " + kind,
              canSelectMany: false,
              canSelectFolders: false,
              canSelectFiles: true,
              filters: video
                ? { "Video files": ["mp4", "m4v", "mov", "mkv", "webm", "avi"] }
                : { "JPEG and PNG": ["jpg", "jpeg", "png"] },
            })) ?? [];
          if (!selected) return;
          if (!current()) return this.dropped();
          if (selected.scheme !== "file") throw new Error("Choose a file on the workspace host.");
          path = selected.fsPath;
        }
        const response = await this.deviceOperation(kind, async (signal) => {
          if (video) {
            const clip = await loadVideo(path, sample, signal);
            signal.throwIfAborted();
            if (!workspace.isTrusted || this.remote.client !== client || this.stopped) return;
            this.engines.deployment.selectVideo(clip);
            return clip.view.sha256;
          }
          const image = await loadImage(path, this.context.asAbsolutePath("dist"), sample, signal);
          signal.throwIfAborted();
          if (!workspace.isTrusted || this.remote.client !== client || this.stopped) return;
          this.engines.deployment.selectImage(image);
          return image.view.sha256;
        });
        return response?.result;
      }
      if (!current()) return;
      if (video) this.engines.deployment.selectVideo();
      else this.engines.deployment.selectImage();
      this.panel.show();
      this.publish({ ...this.current!, tab: "device", revision: ++this.revision });
    } finally {
      this.choosingMedia = false;
    }
  }

  private async deploymentTask(operation: DeploymentOperation) {
    const context = this.remoteTaskContext();
    if (!context || this.choosingMedia || !context.state.ssh?.deployment?.actions.includes(operation)) return;
    const { state, file, client, root, ssh } = context;
    const deployment = this.engines.deployment;
    const work = deployment.prepare(file.toString(), state, ssh, operation);
    if (!work) return;
    const { engine, engineSha256 } = work.request;
    const native = engine.mode === "native";
    const image = operation === "run" ? work.image : undefined;
    const video = operation === "run" ? work.video : undefined;
    const live = video?.view.live;
    const media = video ?? image;
    if ((native && (operation === "check" || operation === "run")) || (media && !media.sample)) {
      const action = live
        ? "Start Stream"
        : !native
          ? "Send and Simulate"
          : operation === "check"
            ? "Check Compatibility"
            : "Run Inference";
      const app = work.candidate.work.local.sources.find((f) => f.role === "application")!;
      const review = native && !video ? reviewNative : window.showWarningMessage;
      const confirmation = await review(
        native
          ? "Execute " + app.path + " on " + ssh.host + "?"
          : live
            ? "Start " + live.label + " on " + ssh.host + " for simulation?"
            : "Send this " + (video ? "video" : "image") + " to " + ssh.host + " for simulation?",
        {
          modal: true,
          detail:
            (native
              ? "This runs the uploaded application with your SSH account permissions. Only proceed if you trust the application and engine."
              : video
                ? "Simulation uses sample detections on the SSH host."
                : "The SSH host will receive the image pixels. Simulation uses fixed sample detections.") +
            (live
              ? "\n\nOpen " +
                live.label +
                " on " +
                ssh.host +
                " at up to " +
                live.fps +
                " FPS. Live previews return to this window over SSH. The source may reconnect automatically." +
                (live.kind === "rtsp"
                  ? " The camera link uses unencrypted RTSP. Use only a trusted network."
                  : "")
              : video
                ? "\n\nSend every decoded frame as 640 × 640 RGB pixels from " +
                  video.view.name +
                  ". Audio and the original file stay on the workspace host.\nVideo SHA-256: " +
                  video.view.sha256
                : "") +
            (image
              ? "\n\nSend 640 × 640 RGB pixels from " +
                image.view.name +
                "\nImage SHA-256: " +
                image.view.sha256
              : "") +
            "\n\nEnvironment: " +
            state.environment +
            "\nSource: " +
            (engine.source?.environment ?? engine.environment) +
            "\nApplication SHA-256: " +
            work.candidate.applicationSha256 +
            "\nEngine SHA-256: " +
            engineSha256,
        },
        action,
      );
      if (
        confirmation !== action ||
        !workspace.isTrusted ||
        this.revision !== state.revision ||
        this.remote.client !== client ||
        workspace.textDocuments.some((d) => same(file, d.uri) && d.isDirty)
      )
        return;
    }
    const tag = [state.environment, engine.mode, operation].join(" · ");
    this.output.appendLine(tag + " · Checking deployment inputs");
    const reply = await this.deviceOperation("deployment", async (signal) => {
      const result = await deployment.run(client, root, work, signal, (line, progress) => {
        if (this.stopped || !this.current || this.remote.client !== client) return;
        if (line) this.output.appendLine(tag + " [" + line.sequence + " " + line.stream + "] " + line.text);
        this.publish(this.current, !line && !progress);
      });
      const job = deployment.view(state, ssh)?.job;
      if (job && !this.stopped && this.remote.client === client)
        this.output.appendLine(
          tag +
            " · " +
            job.status +
            " · " +
            (result ? (result.resultSha256 ?? result.fingerprint) : (job.error ?? "")),
        );
      return result;
    });
    if (reply?.revision === this.revision) return structuredClone(reply.result);
  }

  private async engineTask(operation: EngineOperation) {
    const context = this.remoteTaskContext();
    if (!context || !context.state.ssh?.engine?.actions.includes(operation)) return;
    const { state, file, client, root, ssh } = context;
    const work = this.engines.prepare(file.toString(), state, ssh, operation);
    if (!work) return;
    if (operation === "build" && work.request.mode === "native") {
      const explicit = state.preview?.report?.jetson?.tool?.precisionMode === "explicit-fp16";
      const confirmation = await reviewNative(
        "Build a TensorRT FP16 engine on " + ssh.host + "?",
        {
          modal: true,
          detail:
            "Only build trusted ONNX files. JetAnvil runs trtexec on the SSH host with inference disabled." +
            (explicit ? "\nTensorRT 11 · Check explicit FP16 layers and FP32 I/O before building." : "") +
            "\n\nEnvironment: " +
            state.environment +
            "\nONNX SHA-256: " +
            work.request.files[0]!.sha256,
        },
        "Build Engine",
      );
      if (confirmation !== "Build Engine") return;
      if (this.revision !== state.revision || this.remote.client !== client) return this.dropped();
    }
    if (
      !workspace.isTrusted ||
      this.revision !== state.revision ||
      this.remote.client !== client ||
      workspace.textDocuments.some((d) => same(file, d.uri) && d.isDirty)
    )
      return;
    const tag = [state.environment, work.request.mode, operation].join(" · ");
    this.output.appendLine(tag + " · Checking synchronized inputs");
    const reply = await this.deviceOperation("engine", async (signal) => {
      const result = await this.engines.run(client, root, state, work, signal, (line) => {
        if (this.stopped || !this.current || this.remote.client !== client) return;
        if (line) this.output.appendLine(tag + " [" + line.sequence + " " + line.stream + "] " + line.text);
        this.publish(this.current, !line);
      });
      if (!this.stopped && this.current && this.remote.client === client) {
        const job = this.engines.view(state, ssh)?.job;
        if (job?.status === "failed" && operation !== "reuse") this.artifacts.clear();
        if (job)
          this.output.appendLine(
            tag +
              " · " +
              job.status +
              " · " +
              (result ? result.sha256 + " · " + result.size + " bytes" : (job.error ?? "")),
          );
      }
      return result;
    });
    if (reply && reply.revision === this.revision) return structuredClone(reply.result);
  }

  private async probeDevice(id?: DeviceId) {
    if (this.stopped || this.probe || this.controller.activeId) return;
    const state = this.current;
    if (!state) return this.discoverIfNeeded();
    if (id && !this.candidates.some((d) => d.id === id)) return;
    const client = this.remote.client;
    if (!id) {
      this.candidates = [];
      const reply = await this.deviceOperation("discover", (signal) =>
        this.devices.discover(workspace.isTrusted, signal, client),
      );
      if (!reply || reply.revision !== this.revision) return;
      this.candidates = client ? this.remote.labels(reply.result) : reply.result;
      this.publish(this.current!);
      return structuredClone(this.candidates);
    }
    const reply = await this.deviceOperation("inspect", (signal) =>
      this.devices.inspect(id, workspace.isTrusted, signal, client),
    );
    if (!reply || reply.revision !== this.revision || client !== this.remote.client) return;
    this.engines.reset();
    this.inputs.set(
      state.environment,
      client ? { ...reply.result, sshHost: this.remote.label } : reply.result,
    );
    this.remote.resetWorkspace();
    return this.refresh(["prepare"], state.environment, "device");
  }

  private async execute() {
    const state = this.current;
    if (
      this.controller.activeId ||
      this.stopped ||
      this.pending ||
      !state?.canExecute ||
      state.revision !== this.revision ||
      !this.yaml ||
      !state.preview?.plan.ok ||
      executionHint(state, workspace.isTrusted, same(this.uri, example))
    )
      return;

    // Invalidate stale clicks and pin this exact YAML + plan until cleanup.
    const driver = localRehearsal(this.context.asAbsolutePath("dist/rehearsal.cjs"), this.yaml);
    const revision = ++this.revision;
    this.panel.show();
    try {
      this.pending = this.controller.execute(state.preview.plan, driver, (execution, line) => {
        if (this.stopped || revision !== this.revision) return;
        const tag = [execution.id.slice(0, 8), line.sequence, line.task ?? "controller", line.stream].join(
          " ",
        );
        this.output.appendLine(logClock.format(new Date(line.timestamp)) + " [" + tag + "] " + line.text);
        const current =
          line.sequence === 1 ? { ...state, revision, tab: "execution" as const } : this.current!;
        this.publish({ ...current, execution }, line.stream === "system");
      });
      return await this.pending;
    } finally {
      this.pending = undefined;
      if (!this.stopped) {
        const reload = this.reload;
        const rescan = this.rescan;
        this.reload = this.rescan = false;
        if (rescan) await this.discover();
        if (
          this.uri &&
          revision === this.revision &&
          (reload || rescan || this.current?.revision !== revision)
        )
          await this.refresh();
      }
    }
  }

  private async diskChanged(uri: vscode.Uri) {
    // The watcher can echo a save well after a new check has started. Only
    // suppress disk notifications, never editor changes, saves or discards.
    const path = uri.scheme === "file" ? localPath(uri.fsPath) : uri.fsPath;
    const known = () =>
      same(this.uri, uri)
        ? this.yaml !== undefined && manifestDigest(this.yaml)
        : this.workspaceCatalog?.manifestDigests.get(path);
    if (uri.scheme === "file" && known()) {
      const saved = await readManifest(uri.fsPath, configLimit).catch(() => undefined);
      if (this.stopped) return;
      const state = this.current;
      if (state && !state.dirty && !state.issues && saved !== undefined && manifestDigest(saved) === known())
        return;
    }
    // Some workspaces deliver create followed by a delayed change for the same
    // manifest. Do not invalidate a member switch that already read that file.
    if (this.selection && localPath(this.selection.path) === path && this.workspaceCatalog) {
      const saved = await readManifest(uri.fsPath)
        .then(parseWorkspace)
        .catch(() => undefined);
      if (this.stopped || !this.selection || localPath(this.selection.path) !== path) return;
      if (saved && isDeepStrictEqual(saved, this.workspaceCatalog?.config)) return;
    }
    this.changed(uri);
  }

  private saved(uri: vscode.Uri) {
    const path = uri.scheme === "file" ? localPath(uri.fsPath) : uri.fsPath;
    if (uri.scheme === "file") this.adaptation.touched(path);
    this.changed(uri);
    const delivery = this.delivery;
    const state = this.current;
    if (
      !delivery ||
      !state?.foundation ||
      state.loading ||
      uri.scheme !== "file" ||
      !path.startsWith(delivery.root + "/") ||
      path === join(delivery.root, "jetanvil.lock") ||
      delivery.covers(path)
    )
      return;
    if (this.probe) {
      if (delivery.view.plan || this.probe.kind === "project") this.probe.sourceChanged = delivery;
      return;
    }
    // A new source file can enter the selection too. Invalidate only the active
    // member's approval and keep running processes pinned to their releases.
    const known = !!delivery.view.plan;
    if (known) {
      delivery.clear();
      this.debugpy.clear();
    }
    if (this.planCheck(saveDelay) || known) this.publish({ ...state, revision: ++this.revision });
  }

  /** Compare the active project soon, unless the user turned that off. It only reads, so nothing asks. */
  private planCheck(delay = 0) {
    const delivery = this.delivery;
    if (!delivery) return false;
    // This takes a moment and only reads the project. The comparison with the device takes longer.
    if (workspace.isTrusted && this.remote.connected && this.differs)
      void this.adaptation.prescan().then(
        () => delivery === this.delivery && this.redraw(),
        () => {},
      );
    const { view } = delivery;
    const wanted =
      !this.stopped &&
      workspace.isTrusted &&
      this.remote.connected &&
      !view.blocked &&
      !view.plan &&
      (!view.build || view.build.status === "built") &&
      workspace.getConfiguration("jetanvil").get<boolean>("checkFilesAutomatically", true);
    if (wanted) {
      view.checking = true;
      this.check.schedule(delay);
    } else {
      delete view.checking;
      this.check.cancel();
    }
    return wanted;
  }

  /** The comparison behind the automatic check. It takes no exclusive slot, so every click still works. */
  private async compareQuietly(signal: AbortSignal) {
    const delivery = this.delivery;
    const client = this.remote.client;
    const live = () =>
      !signal.aborted && !this.stopped && delivery === this.delivery && client === this.remote.client;
    if (!delivery || !client) return;
    try {
      // A review or an operation owns the project now.
      while (this.confirming || this.probe) await wait(100, undefined, { signal });
      await this.remoteFiles.idle;
      if (!live()) return;
      if (await delivery.exceeds(automaticLimit)) {
        if (live()) delivery.view.large = true;
        return;
      }
      if (!live()) return;
      delete delivery.view.large;
      const read = async (left: number): Promise<ProjectPlan> => {
        try {
          return await delivery.transfer(client, false, signal, () => {}, this.architecture, true);
        } catch (error) {
          // A file can be written while it is read, long before VS Code reports the save. Other tools
          // report nothing at all.
          if (!live() || !left || !(error instanceof LocalFilesChanged)) throw error;
          await wait(300, undefined, { signal });
          return read(left - 1);
        }
      };
      const plan = await read(4);
      if (!live()) return;
      this.explorer.record(plan, false, true, delivery.nodes);
      await this.nameRelease(client, delivery.key, plan, signal);
    } catch (error) {
      if (!live()) return;
      delivery.clear(message(error));
      this.output.appendLine([this.targetName, "Automatic check", message(error)].join(" · "));
    } finally {
      if (live()) {
        delete delivery.view.checking;
        const state = this.current;
        if (state && !state.loading && state.revision === this.revision)
          this.publish({ ...state, revision: this.backgroundRevision() });
        // The debugger of this release needs one look, not one after every comparison.
        const { process } = this.current?.foundation ?? {};
        if (delivery.release && process?.type === "python" && !process.debugpy)
          void this.safe(() => this.debugpyAction(false));
      }
    }
  }

  /** After a new connection the number of the deployed release is unknown. Read it once. */
  private async nameRelease(client: SSHConnection, key: string, plan: ProjectPlan, signal: AbortSignal) {
    const row = this.explorer.view(true).rows.find((r) => r.key === key);
    if (plan.previous && !knownRelease(row, plan.previous)) await this.explorer.label(client, key, signal);
  }

  private get architecture() {
    return this.candidates.find((device) => device.id === "local")?.architecture;
  }
  /** Packages and compiled files of this computer do not fit the processor of the device. */
  private get differs() {
    return this.architecture === "arm64" && process.arch !== "arm64";
  }

  private changed(uri: vscode.Uri) {
    const path = uri.scheme === "file" ? localPath(uri.fsPath) : uri.fsPath;
    const lock = this.environments.lockFor(path);
    if (lock && this.current?.foundation) {
      if (lock.writing) return;
      // Atomic replacements can produce a create and a change event after commit.
      // Ignore an identical snapshot without invalidating an approved release.
      const check = async () => {
        if (await lock.unchanged().catch(() => false)) return;
        if (this.environments.lockFor(lock.path) === lock && !lock.writing) this.manifestChanged();
      };
      void this.safe(check);
      return;
    }
    if (!same(this.uri, uri)) {
      const groupChange =
        this.selection && (localPath(this.selection.path) === path || path.endsWith("/jetanvil.yaml"));
      const lockChange =
        this.current?.foundation && this.uri && path === join(dirname(this.uri.fsPath), "jetanvil.lock");
      if (!groupChange && !lockChange) return;
    }
    this.manifestChanged();
  }

  private manifestChanged() {
    this.workspaceCatalog = undefined;
    if (this.controller.activeId) {
      this.reload = true;
      return;
    }
    const revision = this.invalidate();
    if (this.current) this.publish({ ...this.current, revision, loading: true, preview: undefined });
    this.timer = setTimeout(() => void this.safe(() => this.refresh()), 150);
  }

  private async refresh(
    tasks = this.current?.requested ?? ["configure"],
    name = this.current?.environment,
    tab: Tab = this.current?.tab ?? "plan",
    catalog?: Catalog,
  ) {
    if (this.controller.activeId) return;
    const file = this.uri;
    if (!file) return this.discoverIfNeeded();
    const revision = this.invalidate();
    let dirty = false;
    let state: ViewState | undefined;
    try {
      checkFolders(this.folders);
      const document =
        file.scheme === "file" && workspace.isTrusted
          ? editorFor(workspace.textDocuments, file.fsPath)
          : workspace.textDocuments.find((d) => same(file, d.uri));
      dirty = !!document?.isDirty;
      const yaml = document?.isDirty
        ? document.getText()
        : await (same(file, example) ? this.exampleText() : textFile(file, configLimit));
      if (revision !== this.revision) return;
      if (this.yaml !== yaml) {
        this.engines.reset();
        this.inputs.invalidateImports();
        this.artifacts.clear(true);
      }
      this.yaml = yaml;
      const input = readYaml(yaml).value;
      if (
        this.selection ||
        (input && typeof input === "object" && "version" in input && input.version === 2)
      ) {
        const project = parseProjectV2(yaml);
        const selection = this.selection;
        if (selection && !catalog) catalog = await loadCatalog(selection, this.approvedRoots);
        if (revision !== this.revision) return;
        const chosen = catalog?.plan.members.find((m) => m.alias === selection?.alias);
        this.workspaceCatalog = catalog;
        if (
          selection &&
          (!chosen ||
            chosen.project.id !== project.id ||
            join(catalog!.roots.get(chosen.alias)!, "jetanvil.yaml") !== file.fsPath)
        )
          throw Error("Project membership changed. Reopen the workspace to review the updated selection.");
        const last = name || this.context.workspaceState.get<string>(envKey(file));
        const env =
          chosen?.environment.name ??
          (last && project.environments.has(last) ? last : project.defaultEnvironment);
        if (selection && catalog && selection.profile !== catalog.plan.profile)
          this.selection = { ...selection, profile: catalog.plan.profile };
        const local = workspace.isTrusted && file.scheme === "file";
        const ros = local
          ? await inspectProjectRos(dirname(file.fsPath), project, env, catalog, this.directories)
          : undefined;
        const foundation = await foundationView(file, project, env, catalog, ros?.pythonNode);
        if (revision !== this.revision) return;
        if (local) {
          this.delivery = new ProjectDelivery(
            file.fsPath,
            yaml,
            project,
            env,
            this.directories.get(project.id + "/" + env),
            foundation.lock,
            this.builds,
            ros,
            this.context.workspaceState,
          );
          foundation.delivery = this.delivery.view;
          this.explorer.configure(project, env, catalog, this.directories);
          this.adaptation.configure({
            key: this.delivery.key,
            name: foundation.alias ?? project.name,
            root: this.delivery.root,
            file: file.fsPath,
            project,
            env,
            settings: this.delivery.settings,
            ...(ros?.pythonNode && { node: true as const }),
          });
          this.web.configure(project, env, file.fsPath, catalog);
          const scope = this.remote.checkpointScope;
          this.environments.configure(
            project,
            env,
            file.fsPath,
            catalog,
            scope ? { scope, storage: this.context.workspaceState } : undefined,
            ros?.pythonNode,
          );
          await this.environments.loadLocks(this.context.workspaceState);
          if (revision !== this.revision) return;
          this.delivery.python = this.environments.get(this.delivery.key);
          await this.pendingSetup(this.delivery);
          if (revision !== this.revision) return;
          if (this.delivery.python?.versions?.view.state === "locked")
            foundation.lock = this.delivery.lockStatus();
        }
        this.diagnostics.clear();
        if (!dirty) this.planCheck();
        this.publish({
          revision,
          project: project.name,
          environment: env,
          environments: [...project.environments.keys()],
          source: { kind: "none" },
          available: [],
          requested: [],
          tab,
          dirty,
          loading: false,
          foundation,
          // Saving the result of the check changes jetanvil.yaml. The page stays where it is.
          ...(tab === "device" &&
            this.current?.tab === tab &&
            this.current.deviceSection === "check" && { deviceSection: "check" as const }),
        });
        void this.mapEntry();
        return;
      }
      const project = parseProject(yaml);
      const selected =
        name || (!same(file, example) ? this.context.workspaceState.get<string>(envKey(file)) : undefined);
      state = initialView(project, selected, this.inputs, tasks, revision, dirty, tab);
      this.diagnostics.clear();
      this.publish(state);
      const preview = await this.client.request({
        id: revision,
        yaml,
        environment: state.environment,
        tasks: state.requested,
        binding: this.inputs.get(state.environment),
      });
      if (revision !== this.revision || !preview) return;
      this.publish({ ...state, tab: this.current?.tab ?? tab, loading: false, preview });
      const { plan } = preview;
      if (state.source.kind === "runner" && state.source.sshHost && !state.dirty && this.remote.connected) {
        await this.workspaceAction(false, false);
      }
      this.output.appendLine(
        [
          plan.project,
          plan.environment,
          plan.requested.join(" + "),
          plan.ok ? "Preview ready" : "Blocked",
        ].join(" · "),
      );
      for (const d of plan.diagnostics) this.output.appendLine(d.code + " · " + d.message);
      return plan;
    } catch (error) {
      if (revision !== this.revision) return;
      this.output.appendLine(message(error));
      if (state) {
        this.publish({ ...state, loading: false, error: message(error) });
        return;
      }
      const issues =
        error instanceof ProjectConfigError
          ? error.issues
          : [{ code: "read", path: "", message: message(error) }];
      this.diagnostics.set(
        error instanceof ProjectConfigError ? this.editorUri(file) : file,
        issues.map(markIssue),
      );
      this.publish({
        revision,
        dirty,
        tab,
        issues,
        loading: false,
        source: { kind: "none" },
        project: "jetanvil.yaml",
        environment: "",
        environments: [],
        available: [],
        requested: [],
      });
    }
  }

  private async discoverIfNeeded() {
    void window
      .showInformationMessage(
        "JetAnvil · Select a project or open the built-in example.",
        "Select Project",
        "Open Example",
      )
      .then((choice) => {
        if (choice)
          void commands.executeCommand(
            choice === "Select Project" ? "jetanvil.selectProject" : "jetanvil.openExample",
          );
      });
  }

  private show(tab: Tab) {
    if (!this.current) return this.discoverIfNeeded();
    if (this.current.foundation?.explorer) {
      if (tab === "device") return this.explorerAction({ type: "explorer", action: "open" });
      this.explorer.leave();
    }
    this.panel.show();
    this.publish({
      ...this.current,
      tab,
      deviceSection: undefined,
      deviceSectionRequest: undefined,
      ...(this.current.foundation && { reviewRequest: ++this.reviewRequest }),
    });
    return this.current.preview?.plan;
  }

  private async select(name?: string) {
    if (this.controller.activeId || this.probe || this.confirming || this.stopped) return;
    const state = this.current;
    if (!state || !this.uri) return this.discoverIfNeeded();
    if (state.foundation && name === state.environment) return;
    if (state.foundation?.profile) return this.switchProfile().then(() => undefined);
    if (name && state.revision !== this.revision) return;
    const selected = name ?? (await this.chosen(() => pickEnvironment(state)));
    if (
      !selected ||
      this.probe ||
      this.confirming ||
      this.stopped ||
      this.controller.activeId ||
      (state.foundation && selected === state.environment)
    )
      return;
    if (!state.environments.includes(selected)) throw new Error("Unknown environment " + selected);
    if (this.selection && state.foundation) {
      const environments = new Map(this.selection.environments).set(state.foundation.projectId, selected);
      this.selection = { ...this.selection, environments };
    } else if (!same(this.uri, example)) void this.context.workspaceState.update(envKey(this.uri), selected);
    const result = await this.refresh(state.requested, selected);
    if (result && state.requested.includes("build") && !result.requested.includes("build"))
      void window.showInformationMessage(
        "Build is unavailable in this environment. Showing Configure instead.",
      );
    return result;
  }

  private async setSource(binding?: Binding, tasks?: TaskName[]) {
    if (this.controller.activeId) return;
    const state = this.current;
    if (!state) return this.discoverIfNeeded();
    if (state.foundation || !state.environment) return this.show("configuration");
    const { environment } = state;
    const choice = binding ?? (await this.chosen(() => pickSource(this.inputs.get(environment))));
    if (!choice) return;
    this.engines.reset();
    this.inputs.set(state.environment, choice);
    const defaultTask =
      choice.kind === "simulation" && state.available.includes("deploy") ? "deploy" : "prepare";
    const requested: TaskName[] = tasks ?? (state.source.kind === "none" ? [defaultTask] : state.requested);
    this.panel.show();
    return this.refresh(requested, state.environment, "plan");
  }

  private async preview(tasks?: TaskName[]) {
    if (this.controller.activeId) return;
    const state = this.current;
    if (!state) return this.discoverIfNeeded();
    if (state.foundation || !state.environment) return this.show("configuration");
    if (!tasks) {
      const choices = state.available.map((id) => ({
        label: id[0]!.toUpperCase() + id.slice(1),
        tasks: [id],
      }));
      if (state.available.includes("run") && state.available.includes("verify"))
        choices.push({ label: "Run + Verify", tasks: ["run", "verify"] });
      const choice = await this.chosen(() =>
        window.showQuickPick(choices, { title: "JetAnvil · Select Task to Preview" }),
      );
      if (!choice) return;
      tasks = choice.tasks;
    }
    if (!tasks.every((id) => state.available.includes(id))) {
      void window
        .showWarningMessage(
          "Task unavailable. Environments that reuse an engine cannot build one.",
          "Switch Environment",
        )
        .then((choice) => {
          if (choice) void commands.executeCommand("jetanvil.selectEnvironment");
        });
      return;
    }
    if (state.source.kind === "none" && tasks.some((t) => t !== "configure"))
      return this.setSource(undefined, tasks);
    this.panel.show();
    return this.refresh(tasks, state.environment, "plan");
  }

  /** The scanner skips nested projects, so a selected source starts at most one member. */
  private async mapEntry() {
    const delivery = this.delivery;
    const path = await delivery?.localEntry().catch(() => undefined);
    if (!path || delivery !== this.delivery || this.stopped) return;
    if (localPath(path) !== path) return;
    this.entry = path;
    this.entryPaths();
  }

  private entryPaths() {
    if (!this.entry) return;
    const paths = new Set(visiblePaths(this.entry, this.folders));
    for (const doc of matchingEditors(workspace.textDocuments, this.entry)) paths.add(doc.uri.fsPath);
    this.views.setEntry([...paths]);
  }

  private editorUri(uri: vscode.Uri) {
    if (uri.scheme !== "file" || !workspace.isTrusted) return uri;
    checkFolders(this.folders);
    return (
      editorFor(workspace.textDocuments, uri.fsPath)?.uri ??
      vscode.Uri.file(visiblePaths(localPath(uri.fsPath), this.folders)[0]!)
    );
  }

  private debugPath(folders: Folders) {
    // A debugger can outlive the active project selection.
    return (file: string) =>
      matchingEditors(workspace.textDocuments, file)[0]?.uri.fsPath ?? visiblePaths(file, folders)[0]!;
  }

  private async openEntry() {
    const delivery = this.delivery;
    const revision = this.revision;
    if (!workspace.isTrusted || !delivery || this.current?.loading) return;
    const path = await delivery.localEntry();
    if (this.revision !== revision || this.delivery !== delivery) return;
    if (localPath(path) !== path) throw Error(moved);
    const document = await workspace.openTextDocument(this.editorUri(vscode.Uri.file(path)));
    if (this.revision === revision && this.delivery === delivery && workspace.isTrusted)
      await window.showTextDocument(document, { preview: false });
  }

  private async openYaml(path?: string) {
    const file = this.uri;
    if (!file) return this.discoverIfNeeded();
    const revision = this.revision;
    const field = this.current?.preview?.fields.find((f) => f.path === path);
    if (path && !field?.line) return;
    const doc = await workspace.openTextDocument(this.editorUri(file));
    if (revision !== this.revision) return;
    const position = field?.line ? new vscode.Position(field.line - 1, (field.column ?? 1) - 1) : undefined;
    await window.showTextDocument(doc, {
      preview: false,
      selection: position ? new vscode.Range(position, position) : undefined,
    });
  }

  private receive(m: ViewMessage): unknown {
    if (this.current?.revision !== this.revision) return;
    if (m.type === "monitor") return this.monitorAction(m);
    if (m.type === "liveInput" && !this.current.foundation) return this.liveInput(m.action);
    if (this.probe && !["tab", "cancelProbe", "showLogs"].includes(m.type)) return;
    if (m.type === "remoteFiles") return this.remoteFileAction(m);
    if (m.type === "webApp") return this.webAction(m);
    if (m.type === "forwardPort") return this.forwardAction(m);
    if (m.type === "acknowledgeAlert") return this.acknowledgeAlert(m);
    if (m.type === "userManager") return this.userManagerAction(m);
    if (m.type === "orchestrationAction") return this.groupAction(m);
    if (m.type === "serviceAction") return this.serviceAction(m);
    if (m.type === "releaseAction") return this.releaseAction(m);
    if (m.type === "check") return this.checkAction(m);
    if (m.type === "projectDiff") return this.comparePreview(m.index);
    if (m.type === "projectUninstall") return this.uninstallProject(m.key);
    if (m.type === "rosInstall") return this.manageRos(m);
    if (m.type === "aptAction") return this.aptAction(m);
    if (m.type === "registryAction") return this.registryAction(m);
    if (m.type === "environmentAction") return this.environmentAction(m);
    if (m.type === "explorer") return this.explorerAction(m);
    if (m.type === "rowSession") return this.rowSession(m);
    if (m.type === "selectTarget") return this.pickTarget();
    if (m.type === "releaseDetails" && this.current.foundation && this.current.tab !== "device")
      return this.chooseReleaseDetails();
    if (m.type === "process") return this.projectAction(m.action);
    if (m.type === "member") return this.chooseMember(m.name);
    if (m.type === "profile") return this.switchProfile(m.name, true);
    if (
      this.current.foundation &&
      ![
        "tab",
        "environment",
        "refresh",
        "openYaml",
        "projectDirectory",
        "projectLinkName",
        "projectBuild",
        "projectPreview",
        "projectDeploy",
        "sshConnect",
        "sshReconnect",
        "sshDisconnect",
        "cancelProbe",
        "showLogs",
      ].includes(m.type)
    )
      return;
    switch (m.type) {
      case "projectDirectory":
        return this.chooseDirectory();
      case "projectLinkName":
        return this.chooseLinkName();
      case "projectBuild":
        return this.buildProject();
      case "projectPreview":
        return this.publishFiles(false);
      case "projectDeploy":
        return this.publishFiles(true);
      case "sshConnect":
        return this.connect(false);
      case "sshReconnect":
        return this.connect(true);
      case "sshDisconnect":
        return this.disconnect();
      case "workspaceStatus":
        return this.workspaceAction(false);
      case "workspacePrepare":
        return this.workspaceAction(true);
      case "artifactSelect":
        return this.chooseArtifact(m.role);
      case "artifactPreview":
        return this.transfer(false);
      case "artifactSync":
        return this.transfer(true);
      case "videoInput":
        return this.mediaInput("video", m.action);
      case "imageInput":
        return this.mediaInput("image", m.action);
      case "deploymentTask":
        return this.deploymentTask(m.operation);
      case "engineTask":
        return this.engineTask(m.operation);
      case "discover":
        return this.probeDevice();
      case "inspect":
        return this.probeDevice(m.deviceId);
      case "cancelProbe":
        return this.cancelOperation();
      case "execute":
        return this.execute();
      case "cancel":
        return this.cancel(m.id);
      case "showLogs":
        return this.output.show(true);
      case "environment":
        if (m.name && !this.current?.environments.includes(m.name)) return;
        return this.select(m.name);
      case "source":
        return this.setSource();
      case "scenario":
        return this.setSource({ kind: "simulation", scenario: m.scenario });
      case "tasks":
        return this.preview(m.tasks);
      case "refresh":
        return this.refresh();
      case "openYaml":
        if (m.revision === this.revision) return this.openYaml(m.path);
        break;
      case "tab":
        if (this.current.foundation?.explorer) return this.show(m.tab);
        if (this.current) this.publish({ ...this.current, tab: m.tab });
        break;
    }
  }
}

let activeWorkspace: Workspace | undefined;
export async function activate(context: vscode.ExtensionContext) {
  const host = new Workspace(context);
  activeWorkspace = host;
  await host.safe(() => host.discover());
  return {
    getState: () => host.snapshot(),
    isPanelReady: () => host.ready(),
    isReviewOpen: () => host.reviewing(),
    getViewTitles: () => host.titles(),
  };
}

export async function deactivate() {
  await activeWorkspace?.stop();
  activeWorkspace = undefined;
}
