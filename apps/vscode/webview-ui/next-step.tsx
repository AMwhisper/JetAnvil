import { deployedLabel, type ExplorerRow, type FoundationView, type ViewState } from "../src/protocol.ts";
import { pendingFiles, projectState, type Action } from "../src/sidebar.ts";
import { DiscoveryControl } from "./device.tsx";
import type { SectionProps } from "./review-sections.tsx";
import { fileSize } from "./ui.tsx";

type Step = {
  tone: "succeeded" | "warning" | "failed" | "info" | "muted";
  title: string;
  text?: string;
  main?: [label: string, run: () => void];
  more?: [label: string, run: () => void][];
};

const files = (n: number) => n + (n === 1 ? " file" : " files");

/** One sentence about the active project and the one action that moves it on. The trees, the status bar
 * and this line all follow projectState, so they never suggest different steps. */
function nextStep(
  state: ViewState,
  view: FoundationView,
  row: ExplorerRow | undefined,
  send: SectionProps["send"],
): Step | undefined {
  if (!state.discovery?.allowed || !view.delivery) return;
  // Buttons are disabled during an operation. Keep the sentence in place instead of clearing it.
  const idle = { ...state, discovery: { ...state.discovery, busy: undefined } };
  const { status, next, detail, flags } = projectState(idle, view, row);
  const { plan, linkName } = view.delivery;
  const app = view.process?.app;
  const host = state.ssh?.host ?? "the device";
  const version = (id?: string | null) => (id ? (row ? deployedLabel(row, id) : id.slice(0, 12)) : undefined);
  const deployed = version(plan?.previous ?? row?.releaseId);
  const running = app?.status === "running" ? version(app.releaseId) : undefined;
  const act =
    (type: "projectBuild" | "projectPreview" | "projectDeploy" | "sshConnect" | "sshReconnect") => () =>
      send({ type });
  const run = (action: "start" | "restart" | "goBack" | "focus" | "native" | "installDebugpy") => () =>
    send({ type: "process", action });
  const preview: [string, () => void] = ["Preview Changes", act("projectPreview")];
  const terminal: [string, () => void] = [app?.native ? "Show Run and Debug" : "Show terminal", run("focus")];
  const debug: [string, () => void][] = flags.includes("nativeDebug")
    ? [["Debug in VS Code", run("native")]]
    : [];
  const failed = app?.status === "exited" ? app.failed : undefined;
  const failure = failed && {
    tone: "failed" as const,
    title: version(app!.releaseId) + " stopped right after the start",
  };
  const ended = failed && "Exit code " + app!.exitCode + " after " + failed.seconds.toFixed(1) + " s. ";
  const back: [string, () => void][] = failed?.back
    ? [["Go Back to " + version(failed.back) + " and Run", run("goBack")]]
    : [];
  const changes = (text = files(plan?.files.length ?? 0) + " in this release.") => {
    const waiting = pendingFiles(view);
    const title = !plan?.previous
      ? "Not deployed to " + host + " yet"
      : waiting
        ? files(waiting) + " changed since " + deployed
        : "A new version of " + deployed + " is ready";
    return { tone: "info" as const, title, text };
  };
  const deploy: [string, () => void] = ["Deploy Files", act("projectDeploy")];
  const steps: Partial<Record<Action, () => Step>> = {
    checkDevice: () => ({
      tone: view.check?.error
        ? "failed"
        : view.check?.stale
          ? "warning"
          : view.check?.recheck
            ? "info"
            : "muted",
      title: view.check?.error
        ? "The check for " + host + " could not finish"
        : view.check?.stale
          ? "The dependency list changed"
          : view.check?.recheck
            ? "Connected to " + host + " again"
            : "Not checked for " + host + " yet",
      text: detail,
      main: ["Check for Jetson", () => send({ type: "check", action: "run" })],
      more: [deploy],
    }),
    openCheck: () => ({
      tone: status === "Save packages" || status === "Set up" ? "info" : "warning",
      title:
        status === "Save packages"
          ? "Checked for " + host
          : status === "Set up"
            ? "Ready to set up on " + host
            : status + " before the first deployment",
      text: detail,
      main: row && [
        "Open Jetson Check",
        () => send({ type: "explorer", action: "select", key: row.key, section: "check" }),
      ],
      more: [deploy],
    }),
    sshReconnect: () => ({
      tone: "muted",
      title: "Not connected to " + host,
      text: "Reconnect to see what is deployed and running.",
      main: ["Reconnect to " + host, act("sshReconnect")],
      more: [["Connect another device", act("sshConnect")]],
    }),
    sshConnect: () => ({
      tone: "muted",
      title: "No device connected",
      text: "Choose a host from your SSH configuration.",
      main: ["Connect via SSH", act("sshConnect")],
    }),
    projectBuild: () => ({
      tone: status === "Rebuild" ? "failed" : "muted",
      title: status === "Rebuild" ? "The last build failed" : "Build the current sources first",
      text: detail,
      main: ["Build", act("projectBuild")],
    }),
    projectPreview: () => ({
      tone: view.delivery?.error ? "failed" : "muted",
      title: running
        ? "Running " + running + ", not compared with your files"
        : "Not compared with " + host + " yet",
      text: view.delivery?.large
        ? "This project is large, so it is compared only when you ask."
        : "Preview reads the device and writes nothing.",
      main: preview,
    }),
    projectDeploy: () => ({
      ...changes(running ? running + " keeps running until you restart it." : undefined),
      main: ["Deploy Files", act("projectDeploy")],
      more: [preview],
    }),
    deployRun: () => ({
      ...changes(ended && ended + files(pendingFiles(view)) + " changed since."),
      ...failure,
      main: ["Deploy and Run", run("start")],
      more: [["Deploy Files", act("projectDeploy")], ...back],
    }),
    goBack: () => ({
      ...failure!,
      text: ended + "The terminal shows the reason. Your files stay as they are.",
      main: back[0],
      more: [["Run Project", run("start")]],
    }),
    deployRestart: () => ({
      ...changes(running + " keeps running until the new files are verified."),
      main: ["Deploy and Restart", run("restart")],
      more: [["Deploy Files", act("projectDeploy")], terminal],
    }),
    updateProjectLink: () => ({
      tone: "info",
      title: "The project link needs an update",
      text: "~/JetAnvil/" + linkName + " will point to the deployed release.",
      main: ["Update Project Link", act("projectDeploy")],
    }),
    processStart: () => ({
      tone: "succeeded",
      title: "Ready to run " + deployed,
      text: ended ? ended + "The terminal shows the reason." : "The files on " + host + " match yours.",
      ...failure,
      main: ["Run Project", run("start")],
      more: debug,
    }),
    processRestart: () => ({
      tone: "warning",
      title: "Still running " + running + ". " + deployed + " is deployed.",
      text: "Restart to use the new files.",
      main: ["Restart on " + deployed, run("restart")],
      more: [terminal],
    }),
    processFocus: () => {
      const page = row?.webApps?.find((item) => item.local);
      const again: [string, () => void][] = flags.includes("processRestart")
        ? [["Restart", run("restart")]]
        : [];
      if (app?.paused)
        return {
          tone: "warning",
          title: "Paused at a breakpoint",
          text: row?.webApps?.length
            ? "The web page answers again after you continue the program."
            : "Continue or step in Run and Debug.",
          main: terminal,
          more: again,
        };
      return {
        tone: "succeeded",
        title: (app?.native || app?.mode === "debug" ? "Debugging " : "Running ") + running,
        text: "The files on " + host + " match yours.",
        ...(page && row
          ? {
              main: [
                "Open Web Page",
                () => send({ type: "webApp", key: row.key, id: page.id, action: "vscode" }),
              ] as [string, () => void],
              more: [...again, terminal],
            }
          : { main: terminal, more: again }),
      };
    },
    viewService: () => ({
      tone: "succeeded",
      title: "Background service · " + status,
      text: "It keeps running after you disconnect.",
      main: row && [
        "View Service",
        () => send({ type: "explorer", action: "select", key: row.key, section: "service" }),
      ],
    }),
    nativeDebug: () => ({
      tone: "succeeded",
      title: "Ready to debug " + deployed,
      text: detail,
      main: debug[0],
    }),
    installDebugpy: () => ({
      tone: "warning",
      title: "The Python debugger is missing",
      text: "Install debugpy in your account on " + host + ".",
      main: ["Install debugpy", run("installDebugpy")],
    }),
  };
  // Without SSH support on this host there is no device to connect to.
  const offer = state.ssh || (next !== "sshConnect" && next !== "sshReconnect");
  return (
    (offer && next && steps[next]?.()) || {
      tone: status === "Blocked" ? "warning" : "muted",
      title: status,
      text: detail,
    }
  );
}

const transfers = { hash: "Hashing", upload: "Uploading", verify: "Verifying" };

/** The same place shows the running operation, so progress and Cancel never move around the page. */
function CurrentOperation({ state, view, send }: Pick<SectionProps, "state" | "view" | "send">) {
  const progress = state.discovery?.busy === "project" ? view.delivery?.progress : undefined;
  // The name tells which file is on its way, the numbers how much is left in total.
  const { bytes, total } = progress?.all ?? progress ?? { bytes: 0, total: 0 };
  return (
    <section className="next-step" aria-label="Current operation">
      {progress && (
        <div className="artifact-progress">
          <div className="row" role="status">
            <span>
              {transfers[progress.phase]} <code>{progress.path}</code>
            </span>
            <span>
              {fileSize(bytes)} / {fileSize(total)}
            </span>
          </div>
          <progress
            aria-label={transfers[progress.phase] + " " + progress.path}
            value={bytes}
            max={total || 1}
          />
        </div>
      )}
      <DiscoveryControl state={state} send={send} />
    </section>
  );
}

export function NextStep({
  state,
  view,
  row,
  disabled,
  send,
  operation,
}: SectionProps & { operation?: boolean }) {
  if (operation && state.discovery?.allowed && view.delivery && state.discovery.busy)
    return <CurrentOperation state={state} view={view} send={send} />;
  const step = nextStep(state, view, row, send);
  if (!step) return null;
  const { tone, title, text, main, more = [] } = step;
  return (
    <section className="next-step" aria-label="Next step">
      <div role="status">
        <strong className={"status " + tone}>{title}</strong>
        {text && <div className="muted">{text}</div>}
      </div>
      {main && (
        <div className="controls">
          {more.map(([label, run]) => (
            <button key={label} className="secondary" disabled={disabled} onClick={run}>
              {label}
            </button>
          ))}
          <button className="primary" disabled={disabled} onClick={main[1]}>
            {main[0]}
          </button>
        </div>
      )}
    </section>
  );
}
