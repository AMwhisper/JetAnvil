import { DebugpyControls, needsDebugpy } from "./debugpy.tsx";
import { processPhases as phases } from "../src/protocol.ts";
import type {
  ProcessAction,
  ProcessView,
  ProjectProcessView,
  ViewMessage,
  ViewState,
} from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";
import { buildBlocker } from "./project-build.tsx";

export function sessionTitle(session: ProcessView) {
  if (session.mode === "shell") return "Remote shell";
  if (session.native) return (session.native === "python" ? "Python" : "C++") + " · VS Code debugger";
  return session.mode === "debug" ? "Python debugger" : "Application";
}

export function phaseTone(session: ProcessView) {
  if (session.paused) return "warning";
  switch (session.status) {
    case "lost":
      return "failed";
    case "running":
      return "succeeded";
    case "exited":
      return session.exitCode ? "failed" : "muted";
    case "stopped":
      return "muted";
    default:
      return "running";
  }
}

function Session({ session, release }: { session?: ProcessView; release?: string }) {
  if (!session) return <span className="status muted">Idle</span>;
  const { status, pid, exitCode, releaseId, sessionId, error } = session;
  const live = status === "running" || status === "stopping";
  return (
    <>
      <div className="controls" role="status">
        <span className={"status " + phaseTone(session)}>{session.paused ? "Paused" : phases[status]}</span>
        {live && pid !== undefined && (
          <code>
            {session.native && "Adapter "}PID {pid}
          </code>
        )}
        {exitCode !== undefined && <span>Exit code {exitCode}</span>}
        {releaseId && (
          <details className="process-identity">
            <summary title={releaseId}>
              <Chevron /> Release <code>{releaseId.slice(0, 12)}</code>
            </summary>
            <div className="muted">Release ID</div>
            <code>{releaseId}</code>
            {sessionId && (
              <>
                <div className="muted">Session ID</div>
                <code>{sessionId}</code>
              </>
            )}
          </details>
        )}
      </div>
      {live && release && release !== releaseId && (
        <div className="warning">This session is using an earlier release.</div>
      )}
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

export function active(session?: ProcessView) {
  return session?.status === "running" || session?.status === "starting" || session?.status === "stopping";
}

/** The host owns the PTYs. The page never receives I/O or supplies a PID or command. */
export function ProjectProcesses({
  state,
  process,
  send,
}: {
  state: ViewState;
  process: ProjectProcessView;
  send: (message: ViewMessage) => void;
}) {
  if (!state.discovery?.allowed || !state.ssh) return null;
  const { app, shell, entry, type, blocked, nativeBlocked, debugBlocked, shellBlocked, error } = process;
  const connected = state.ssh.connected && !!state.ssh.host;
  const busy = !!state.discovery.busy;
  const delivery = state.foundation?.delivery;
  const plan = buildBlocker(delivery?.build) ? undefined : delivery?.plan;
  const release = connected && plan?.current && plan.previous ? plan.previous : undefined;
  const needsPreview =
    !release || delivery?.blocked || delivery?.error || state.ssh.error || state.discovery.error;
  const waiting = !connected
    ? "Connect via SSH to run this project."
    : state.dirty
      ? "Save jetanvil.yaml before launching a new session."
      : needsPreview
        ? "Preview changes and verify the deployed files before launching a new session."
        : undefined;
  const hasApp = active(app);
  const hasShell = active(shell);
  const request = (action: ProcessAction) => send({ type: "process", action });
  const hints = new Set<string>();
  if (waiting) hints.add(waiting);
  else {
    if (blocked && (!hasApp || app?.mode === "run")) hints.add(blocked);
    if (nativeBlocked && (!hasApp || app?.native)) hints.add(nativeBlocked);
    if (type === "python" && debugBlocked && !nativeBlocked && !app?.native) hints.add(debugBlocked);
    if (shellBlocked && !hasShell) hints.add(shellBlocked);
  }
  return (
    <section aria-labelledby="project-processes-title">
      <div className="row device-section">
        <h2 id="project-processes-title">Remote processes</h2>
        <span className="muted">
          {state.project} · {state.environment}
        </span>
      </div>
      {state.discovery.busy === "process" && (
        <div className="row">
          <span className="status running" role="status">
            Checking release and process…
          </span>
          <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
            Cancel
          </button>
        </div>
      )}
      <div className="box project-processes">
        <div className="row project-route">
          <div>
            <div className="controls">
              <strong>{app && hasApp ? sessionTitle(app) : "Application"}</strong>
              {type && <span className="muted">{type}</span>}
              {entry && <code>{entry}</code>}
            </div>
            {connected || app?.status === "lost" ? (
              <Session session={app} release={release} />
            ) : (
              <span className="muted">Offline</span>
            )}
          </div>
          {connected && (
            <div className="controls" role="group" aria-label="Application actions">
              {hasApp ? (
                <>
                  <button
                    className="secondary"
                    disabled={busy || app?.status !== "running"}
                    onClick={() => request("focus")}
                  >
                    {app?.native ? "Show Run and Debug" : "Show terminal"}
                  </button>
                  <button
                    className="secondary"
                    disabled={
                      busy ||
                      !!waiting ||
                      app?.status !== "running" ||
                      !!(app.native ? nativeBlocked : app.mode === "debug" ? debugBlocked : blocked)
                    }
                    onClick={() => request("restart")}
                  >
                    Restart
                  </button>
                  <button
                    className="stop"
                    disabled={busy || app?.status !== "running"}
                    onClick={() => request("stop")}
                  >
                    Stop
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="primary start"
                    disabled={busy || !!waiting || !entry || !!blocked}
                    onClick={() => request("start")}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4 2l9 6-9 6Z" />
                    </svg>
                    Start
                  </button>
                  <button
                    className="secondary"
                    disabled={busy || !!waiting || !entry || !!nativeBlocked || needsDebugpy(process.debugpy)}
                    onClick={() => request("native")}
                  >
                    Debug in VS Code
                  </button>
                  <button
                    className="secondary"
                    disabled={busy || !!waiting || !entry || !!debugBlocked}
                    onClick={() => request("debug")}
                  >
                    Debug with pdb
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        {connected && !waiting && !hasApp && (
          <DebugpyControls view={process.debugpy} disabled={busy || !!nativeBlocked} request={request} />
        )}
        <div className="row project-route">
          <div>
            <strong>Remote shell</strong>
            {connected || shell?.status === "lost" ? (
              <Session session={shell} release={release} />
            ) : (
              <span className="muted">Offline</span>
            )}
          </div>
          {connected && (
            <div className="controls" role="group" aria-label="Shell actions">
              <button
                className="secondary"
                disabled={busy || (hasShell ? shell?.status !== "running" : !!waiting || !!shellBlocked)}
                onClick={() => request("shell")}
              >
                {hasShell ? "Show remote terminal" : "Open remote terminal"}
              </button>
              {hasShell && (
                <button
                  className="stop"
                  disabled={busy || shell?.status !== "running"}
                  onClick={() => request("closeShell")}
                >
                  Close shell
                </button>
              )}
            </div>
          )}
        </div>
        {(hints.size > 0 || error) && (
          <div className="process-notes">
            {error && (
              <div role="alert" className="blocked">
                {error}
              </div>
            )}
            {connected &&
              needsPreview &&
              !state.dirty &&
              !delivery?.blocked &&
              !buildBlocker(delivery?.build) &&
              (!delivery?.plan || delivery.plan.current) && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => send({ type: "projectPreview" })}
                >
                  Preview changes
                </button>
              )}
            {[...hints].map((hint) => (
              <div key={hint} className="muted">
                {hint}
              </div>
            ))}
          </div>
        )}
      </div>
      {connected && (
        <div className="scope">
          {app?.mode === "debug" && app.status === "running"
            ? app.native
              ? "Select the project under Run and Debug → Call Stack. Use F10 to step and F5 to continue."
              : "Use the Python debugger in the application terminal. Enter help at the (Pdb) prompt for commands."
            : "Application output and the interactive shell open in separate VS Code terminals."}
        </div>
      )}
    </section>
  );
}
