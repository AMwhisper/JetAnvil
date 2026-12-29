import { DebugpyControls, needsDebugpy } from "./debugpy.tsx";
import { useLayoutEffect, useRef } from "react";
import type { ExplorerRow, ExplorerView, ProcessView, ViewMessage, ViewState } from "../src/protocol.ts";
import { DiscoveryControl } from "./device.tsx";
import { ServiceAlerts } from "./diagnostics.tsx";
import { RosInstallation } from "./ros-install.tsx";
import { SystemPackages } from "./apt.tsx";
import { JetPackCompatibility } from "./jetpack.tsx";
import { PythonEnvironment } from "./environment.tsx";
import { PortForwarding } from "./forwarding.tsx";
import { LocalTime } from "./local-time.tsx";
import { DeviceMonitor } from "./monitor.tsx";
import { UserManager } from "./user-manager.tsx";
import { ServiceGroup } from "./orchestration.tsx";
import { deployedLabel, processPhases as phases, serviceBadge, serviceRunning } from "../src/protocol.ts";
import { active, phaseTone, sessionTitle } from "./project-process.tsx";
import { BackgroundService } from "./services.tsx";
import { RemoteFiles } from "./remote-files.tsx";
import { ReleaseHistory } from "./release-history.tsx";
import { Chevron, fileSize } from "./ui.tsx";

type Send = (message: ViewMessage) => void;
type PanelProps = { disabled: boolean; send: Send };

function application(row: ExplorerRow) {
  const { app } = row;
  const service = serviceBadge(row);
  if (service) return service;
  if (row.busy && !active(app)) return { tone: "warning", label: "In use elsewhere" };
  if (!app)
    return row.busy === false ? { tone: "muted", label: "Idle" } : { tone: "muted", label: "Unknown" };
  const label =
    app.status === "running" && app.mode === "debug"
      ? app.paused
        ? "Paused"
        : "Debugging"
      : phases[app.status];
  return { tone: phaseTone(app), label };
}

function Status({ row }: { row: ExplorerRow }) {
  const { tone, label } = application(row);
  return <span className={"status " + tone}>{label}</span>;
}

function projectName(row: ExplorerRow) {
  return row.alias && row.alias.toLowerCase() !== row.name.toLowerCase()
    ? row.name + " · " + row.alias
    : row.name;
}

function releaseLabel(row: ExplorerRow) {
  if (row.error) return "Check failed";
  if (row.integrity === "missing") return "Not deployed";
  if (!row.releaseId) return "Not checked";
  return deployedLabel(row, row.releaseId);
}

function ProjectList({
  explorer,
  connected,
  disabled,
  send,
}: PanelProps & {
  explorer: ExplorerView;
  connected: boolean;
}) {
  return (
    <aside className="explorer-list" aria-label="Workspace projects">
      <div className="row explorer-caption">
        Projects <span>{explorer.rows.length}</span>
      </div>
      {explorer.rows.map((row) => (
        <button
          key={row.key}
          disabled={disabled}
          aria-pressed={row.key === explorer.selected}
          title={projectName(row) + " · " + row.environment + " · " + row.projectId}
          onClick={() => send({ type: "explorer", action: "select", key: row.key })}
        >
          <strong>{projectName(row)}</strong>
          <span className="muted">
            {row.environment}
            {row.active ? " · Target" : !row.member && " · Session only"}
            {connected &&
              active(row.app) &&
              row.member &&
              row.service?.status?.revision &&
              " · Service installed"}
            {connected && active(row.shell) && " · Shell"}
          </span>
          {connected && (
            <span className="row explorer-list-state">
              <Status row={row} />
              <code className={row.error ? "failed" : row.integrity === "changed" ? "warning" : "muted"}>
                {releaseLabel(row)}
              </code>
            </span>
          )}
        </button>
      ))}
    </aside>
  );
}

function Session({ session, row, disabled, send }: PanelProps & { session: ProcessView; row: ExplorerRow }) {
  const shell = session.mode === "shell";
  const name = sessionTitle(session);
  const canAct = !disabled && session.status === "running";
  return (
    <div className="explorer-session">
      <div className="row">
        <div className="controls">
          <strong>{name}</strong>
          {session.pid && active(session) && (
            <code>
              {session.native && "Adapter "}PID {session.pid}
            </code>
          )}
          {session.exitCode !== undefined && <span>Exit code {session.exitCode}</span>}
          {shell && <span className="muted">{phases[session.status]}</span>}
        </div>
        {active(session) && (
          <div className="controls" role="group" aria-label={name + " actions"}>
            <button
              className="secondary discover"
              disabled={!canAct}
              onClick={() => send({ type: "explorer", action: shell ? "shell" : "focus", key: row.key })}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <rect x="1" y="2" width="14" height="12" rx="1.5" />
                <path d="m4 5 3 3-3 3m4 0h4" />
              </svg>
              {shell ? "Show shell" : session.native ? "Show Run and Debug" : "Show terminal"}
            </button>
            <button
              className="stop"
              disabled={!canAct}
              onClick={() => send({ type: "explorer", action: shell ? "closeShell" : "stop", key: row.key })}
            >
              {shell ? "Close shell" : "Stop"}
            </button>
          </div>
        )}
      </div>
      <details>
        <summary>
          <Chevron /> Session <code>{session.sessionId?.slice(0, 8) ?? "pending"}</code> · Release{" "}
          <code>{deployedLabel(row, session.releaseId)}</code>
        </summary>
        {session.sessionId && (
          <div>
            Session ID <code>{session.sessionId}</code>
          </div>
        )}
        <div>
          Release ID <code>{session.releaseId}</code>
        </div>
        {session.pythonLock && (
          <div>
            Session Python lock <code>{session.pythonLock}</code>
          </div>
        )}
      </details>
      {active(session) && row.releaseId && session.releaseId !== row.releaseId && (
        <div className="warning">This session uses a different release from the current deployment.</div>
      )}
      {session.error && (
        <div className="blocked" role="alert">
          {session.error}
        </div>
      )}
    </div>
  );
}

function Deployment({
  row,
  rows,
  files,
  connected,
  state,
  disabled,
  send,
}: PanelProps & {
  row: ExplorerRow;
  rows: ExplorerRow[];
  files?: ExplorerView["files"];
  connected: boolean;
  state: ViewState;
}) {
  const process = state.foundation?.process;
  const waiting = state.dirty || !state.foundation?.delivery?.plan?.current || row.integrity !== "verified";
  const directory = row.directory && (row.directory.startsWith("/") ? "" : "~/") + row.directory;
  return (
    <section className="explorer-deployment" aria-label="Selected project" id="device-project" tabIndex={-1}>
      <div className="row">
        <div className="controls">
          <h2>{projectName(row)}</h2>
          <span className="badge planned">{row.environment}</span>
          {connected && <Status row={row} />}
        </div>
        {row.member && (
          <button
            className="secondary"
            disabled={disabled}
            title={
              row.active
                ? "Open the active project overview"
                : "Set this project and environment as the active target"
            }
            onClick={() => send({ type: "explorer", action: "project", key: row.key })}
          >
            Open project
          </button>
        )}
      </div>
      {!row.member && <p className="muted">This session belongs to another environment or profile.</p>}
      {connected && (
        <>
          <dl className="explorer-fields">
            <div>
              <dt>Deployed release</dt>
              <dd>
                <code>{releaseLabel(row)}</code>
              </dd>
            </div>
            <div>
              <dt>Integrity</dt>
              <dd className={row.error ? "failed" : row.integrity === "verified" ? "succeeded" : "warning"}>
                {row.error
                  ? "Unavailable"
                  : row.integrity === "verified"
                    ? "Verified"
                    : row.integrity === "changed"
                      ? "Changed"
                      : "—"}
              </dd>
            </div>
            <div>
              <dt>Manifest</dt>
              <dd>
                {row.releaseId && row.files !== undefined && row.bytes !== undefined
                  ? row.files + (row.files === 1 ? " file" : " files") + " · " + fileSize(row.bytes)
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Last checked</dt>
              <dd>{row.checkedAt ? <LocalTime value={row.checkedAt} format="clock" /> : "—"}</dd>
            </div>
          </dl>
          {row.active &&
            row.member &&
            process &&
            !active(row.app) &&
            !serviceRunning(row.service?.status) && (
              <>
                <div className="controls">
                  <button
                    className="secondary"
                    disabled={
                      disabled ||
                      row.busy ||
                      waiting ||
                      !!process.nativeBlocked ||
                      needsDebugpy(process.debugpy)
                    }
                    onClick={() => send({ type: "explorer", action: "native", key: row.key })}
                  >
                    Debug in VS Code
                  </button>
                  <span className="muted">
                    {waiting
                      ? "Open project and preview changes before debugging."
                      : (process.nativeBlocked ??
                        (process.type === "python" ? "Python · debugpy" : "C++ · LLDB"))}
                  </span>
                </div>
                {!waiting && (
                  <DebugpyControls
                    view={process.debugpy}
                    disabled={disabled || row.busy || !!process.nativeBlocked}
                    request={(action) => send({ type: "explorer", action, key: row.key })}
                  />
                )}
              </>
            )}
          {row.error && (
            <div className="blocked" role="alert">
              {row.error}
            </div>
          )}
          {row.integrity === "changed" && (
            <p className="warning">
              The remote files differ from the release manifest. Review changes before launching.
            </p>
          )}
          {row.busy && !active(row.app) && !serviceRunning(row.service?.status) && (
            <p className="warning">
              Another session holds this application lock. Manage it from its original connection.
            </p>
          )}
          {row.member &&
            !row.app &&
            !row.shell &&
            !row.busy &&
            !row.error &&
            !row.service?.status?.revision && (
              <p className="muted">Open the project to preview changes, deploy files or launch a session.</p>
            )}
        </>
      )}
      {directory && (
        <div className="explorer-path">
          <span className="muted">Release path</span> <code>{directory}/current</code>
        </div>
      )}
      <details>
        <summary>
          <Chevron /> Project and release IDs
        </summary>
        <div>
          Project ID <code>{row.projectId}</code>
        </div>
        {connected && row.releaseId && (
          <div>
            Release ID <code>{row.releaseId}</code>
          </div>
        )}
      </details>
      {row.target && <div className="explorer-target muted">Configured target · {row.target}</div>}
      {connected && row.member && directory && (
        <>
          {row.releaseId && (
            <RemoteFiles
              key={row.releaseId}
              projectKey={row.key}
              directory={directory}
              files={files}
              disabled={disabled}
              send={send}
            />
          )}
          <BackgroundService row={row} rows={rows} disabled={disabled} dirty={state.dirty} send={send} />
          <ReleaseHistory row={row} disabled={disabled} dirty={state.dirty} send={send} />
        </>
      )}
      <PythonEnvironment row={row} state={state} connected={connected} send={send} />
      {connected && row.app && <Session row={row} session={row.app} disabled={disabled} send={send} />}
      {connected && row.shell && <Session row={row} session={row.shell} disabled={disabled} send={send} />}
      {connected && row.active && row.member && directory && (
        <div
          className="row project-uninstall"
          role="group"
          aria-labelledby="project-uninstall-scope"
          id="device-uninstall"
          tabIndex={-1}
        >
          <span id="project-uninstall-scope" className="muted">
            Review all environments and project data on this device. Local files stay in place.
          </span>
          <button
            className="stop"
            aria-describedby="project-uninstall-scope"
            disabled={disabled || state.dirty}
            onClick={() => send({ type: "projectUninstall", key: row.key })}
          >
            Uninstall remote project…
          </button>
        </div>
      )}
    </section>
  );
}

// Preserve a reader's scroll position until they return to the end of the log.
function LogTail({ lines, label }: { lines: string[]; label: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <div
      ref={viewport}
      className="explorer-lines"
      tabIndex={0}
      role="log"
      aria-label={label}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
      }}
    >
      {lines.map((text, i) => {
        const dated = label === "Project events" && text.slice(23, 27) === "Z · ";
        return (
          <div key={i}>
            {dated && (
              <>
                <LocalTime value={text.slice(0, 24)} format="clock" />{" "}
              </>
            )}
            <span>{dated ? text.slice(27) : text}</span>
          </div>
        );
      })}
    </div>
  );
}

function Logs({
  explorer,
  source,
  disabled,
  send,
}: PanelProps & { explorer: ExplorerView; source: ExplorerRow }) {
  const { events, output, pinned } = explorer;
  const canFollow = source.app?.status === "running" && source.app.mode === "run";
  const following = canFollow && !!output;
  return (
    <section className="explorer-logs" aria-label="Project logs" id="device-logs" tabIndex={-1}>
      <div className="row">
        <h3 className="controls">
          <svg aria-hidden="true" viewBox="0 0 16 16">
            <path d="M2 3.5h12m-12 4h12M2 11.5h6m3 2 3-2-3-2" />
          </svg>
          Project logs
          <span className="muted">Local time</span>
        </h3>
        <div className="controls">
          <button
            className="follow"
            aria-pressed={pinned}
            disabled={disabled}
            onClick={() => send({ type: "explorer", action: "pin", key: source.key })}
            title="Keep this project's logs visible while inspecting another project"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="M9 2l5 5m-4-4L6 6H3l7 7v-3l3-4M6 10l-4 4" />
            </svg>
            {pinned ? "Unpin logs" : "Pin logs"}
          </button>
          {canFollow && (
            <button
              className="secondary"
              disabled={disabled}
              onClick={() =>
                send({ type: "explorer", action: following ? "unfollow" : "follow", key: source.key })
              }
            >
              {following ? "Stop following" : "Follow output"}
            </button>
          )}
        </div>
      </div>
      <div className="controls explorer-source">
        <span className={pinned ? "planned" : "muted"}>{pinned ? "Pinned to" : "Source"}</span>
        <strong>{projectName(source)}</strong>
        <span className="muted">{source.environment}</span>
        {active(source.app) && source.app?.pid && (
          <code>
            {source.app.native && "Adapter "}PID {source.app.pid}
          </code>
        )}
      </div>
      {events.length ? (
        <LogTail lines={events} label="Project events" />
      ) : (
        <p className="muted">No events for this project on this connection.</p>
      )}
      {following && (
        <>
          <h4>Application output</h4>
          {output.length ? (
            <LogTail key={source.app?.sessionId} lines={output} label="Application output" />
          ) : (
            <p className="muted">Waiting for new application output…</p>
          )}
        </>
      )}
    </section>
  );
}

function sectionHint(
  section: ViewState["deviceSection"],
  connected: boolean,
  selected: ExplorerRow | undefined,
  explorer: ExplorerView,
) {
  if (!section) return;
  if (section === "project") return selected ? undefined : "Select a project to inspect.";
  if (section === "jetpack")
    return explorer.jetpack ? undefined : "No JetPack compatibility report for this target.";
  if (section === "packages")
    return explorer.apt ? undefined : "No system packages declared for this target.";
  if (section === "environment")
    return selected?.dependencies ? undefined : "No Python environment for the selected project.";
  if (!connected)
    return section === "files"
      ? "Connect via SSH to browse remote files."
      : section === "ports"
        ? "Connect via SSH to use port forwarding."
        : "Connect via SSH to inspect this device section.";
  if (section === "ports")
    return explorer.forwarding ? undefined : "Reconnect via SSH to enable port forwarding.";
  if (section === "monitor")
    return explorer.monitor ? undefined : "Refresh Device Explorer to check monitoring.";
  if (section === "manager")
    return explorer.userManager ? undefined : "Refresh Device Explorer to check the SSH user session.";
  if (section === "group")
    return explorer.orchestration ? undefined : "Select a workspace profile with a service group.";
  if (section === "ros") return explorer.rosInstall ? undefined : "No ROS 2 installation for this target.";
  if (section === "logs")
    return explorer.rows.some((row) => row.key === explorer.logKey)
      ? undefined
      : "Select a project to view logs.";
  if (section !== "files") {
    if (!selected?.member) return "Select a workspace project to inspect its deployment.";
    if (!selected.directory) return "Set a deployment directory for this project.";
    if (section === "uninstall" && !selected.active) return "Set this project as the active target first.";
    return;
  }
  if (!selected?.member) return "Select a workspace project to browse remote files.";
  if (!selected.directory) return "Set a deployment directory for this project to browse remote files.";
  if (!selected.releaseId)
    return selected.integrity === "missing"
      ? "Deploy this project before browsing remote files."
      : "Refresh Device Explorer to check the deployed release before browsing remote files.";
}

export function DeviceExplorer({
  state,
  explorer,
  send,
}: {
  state: ViewState;
  explorer: ExplorerView;
  send: Send;
}) {
  const { ssh, discovery, foundation, deviceSection, deviceSectionRequest } = state;
  const connected = !!(ssh?.connected && ssh.host);
  const disabled = !!discovery?.busy || state.loading || (connected && !!explorer.orchestration?.busy);
  const selected = explorer.rows.find((row) => row.key === explorer.selected);
  const source = explorer.rows.find((row) => row.key === explorer.logKey);
  const sessions = explorer.rows.filter((row) => row.app?.status === "running").length;
  const services = explorer.rows.filter(
    (row) => row.member && row.service?.status?.state === "active",
  ).length;
  const shells = explorer.rows.filter((row) => row.shell?.status === "running").length;
  const error = ssh?.error ?? explorer.error ?? discovery?.error ?? state.error;
  const hint = sectionHint(deviceSection, connected, selected, explorer);
  useLayoutEffect(() => {
    if (!deviceSection) return;
    const section = document.getElementById("device-" + deviceSection);
    // Reveal the panel itself, not its first nested disclosure or a destructive action.
    const disclosure = section instanceof HTMLDetailsElement;
    if (disclosure) section.open = true;
    const target = disclosure ? section.querySelector("summary") : section;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: disclosure ? "center" : "start" });
    // Use the sidebar request, not the view revision. Refreshes should leave focus alone.
  }, [deviceSection, deviceSectionRequest]);
  return (
    <main className="explorer">
      <header>
        <div className="row">
          <div className="breadcrumb">
            <button
              className="link"
              disabled={disabled}
              onClick={() => send({ type: "explorer", action: "back" })}
            >
              <svg className="brand" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M1 6h9V4h13v6h-4a5 5 0 0 0-5 5v.5l5 2.5v2H5v-2l5-2.5V14H9C5 14 2 11 1 6Z" />
              </svg>
              Back to project
            </button>
            <span>/</span>
            <span>
              {state.project} · {state.environment}
            </span>
          </div>
          <div className="controls muted">
            {foundation?.workspace}
            {foundation?.profile && " · " + foundation.profile}
          </div>
        </div>
        <div className="row explorer-title">
          <h1>Device Explorer</h1>
          <div className="controls">
            {discovery?.busy ? (
              <DiscoveryControl state={state} send={send} />
            ) : connected ? (
              <>
                <button
                  className="secondary"
                  disabled={disabled}
                  title="End interactive sessions and disconnect from the device"
                  onClick={() => send({ type: "sshDisconnect" })}
                >
                  Disconnect
                </button>
                <button
                  className="primary discover"
                  disabled={disabled}
                  onClick={() => send({ type: "explorer", action: "refresh" })}
                >
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="M14 2v4h-4M14 6a6 6 0 1 0 0 4" />
                  </svg>
                  Refresh
                </button>
              </>
            ) : (
              <>
                {ssh?.host && (
                  <button
                    className="secondary"
                    disabled={disabled}
                    onClick={() => send({ type: "sshReconnect" })}
                  >
                    Reconnect
                  </button>
                )}
                <button className="primary" disabled={disabled} onClick={() => send({ type: "sshConnect" })}>
                  Connect via SSH
                </button>
              </>
            )}
          </div>
        </div>
        {error && (
          <div className="notice blocked" role="alert">
            {error}
          </div>
        )}
        {hint && (
          <div className="notice" id={"device-" + deviceSection} tabIndex={-1} role="status">
            {hint}
          </div>
        )}
      </header>
      <div className="box explorer-view">
        <div className="explorer-host">
          <div className="row">
            <div className="controls">
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <rect x="3" y="3" width="10" height="10" rx="1" />
                <path d="M6 1v2m4-2v2m-4 10v2m4-2v2M1 6h2m-2 4h2m10-4h2m-2 4h2M6 6h4v4H6Z" />
              </svg>
              <strong>{connected ? ssh.host : "No SSH connection"}</strong>
              {connected && explorer.architecture && <code>{explorer.architecture}</code>}
              <span className={"status " + (connected ? "succeeded" : "muted")}>
                {connected ? "Connected" : "Offline"}
              </span>
            </div>
            {foundation?.device && <span className="muted">Logical target · {foundation.device}</span>}
          </div>
          {connected ? (
            <div className="controls muted">
              <span>
                {sessions} running {sessions === 1 ? "application" : "applications"}
              </span>
              <span>
                {shells} open {shells === 1 ? "shell" : "shells"}
              </span>
              {services > 0 && (
                <span>
                  {services} running {services === 1 ? "service" : "services"}
                </span>
              )}
              {(sessions > 0 || shells > 0 || services > 0) && (
                <span>
                  Disconnecting ends interactive sessions. Services stay with the systemd user manager.
                </span>
              )}
            </div>
          ) : (
            <div className="muted">
              {ssh?.host && (
                <>
                  Last host · <code>{ssh.host}</code>.{" "}
                </>
              )}
              Connect to check deployments, services and sessions.
            </div>
          )}
        </div>
        {connected && <ServiceAlerts explorer={explorer} disabled={disabled} send={send} />}
        {connected && explorer.monitor && (
          <DeviceMonitor
            key={ssh.host}
            monitor={explorer.monitor}
            send={send}
            revealRequest={deviceSection === "monitor" ? deviceSectionRequest : undefined}
          />
        )}
        {explorer.jetpack && (
          <JetPackCompatibility
            report={explorer.jetpack}
            connected={connected}
            disabled={disabled || state.dirty}
            send={send}
          />
        )}
        {connected && explorer.rosInstall && (
          <RosInstallation view={explorer.rosInstall} disabled={disabled || !!state.dirty}
            busy={state.discovery?.busy === "rosInstall"} send={send} />
        )}
        {explorer.apt && (
          <SystemPackages
            apt={explorer.apt}
            connected={connected}
            disabled={disabled || state.dirty}
            send={send}
          />
        )}
        {connected && explorer.forwarding && (
          <PortForwarding
            key={"ports/" + ssh.host}
            forwarding={explorer.forwarding}
            disabled={disabled}
            send={send}
          />
        )}
        {connected && explorer.userManager && (
          <UserManager manager={explorer.userManager} disabled={disabled} send={send} />
        )}
        {connected && (
          <ServiceGroup explorer={explorer} disabled={disabled} dirty={state.dirty} send={send} />
        )}
        <div className="explorer-body">
          <div className="explorer-sidebar">
            <ProjectList explorer={explorer} connected={connected} disabled={disabled} send={send} />
          </div>
          <div className="explorer-inspector">
            {selected ? (
              <Deployment
                key={"project/" + selected.key}
                row={selected}
                rows={explorer.rows}
                files={explorer.files}
                connected={connected}
                state={state}
                disabled={disabled}
                send={send}
              />
            ) : (
              <p className="explorer-deployment muted">
                {explorer.rows.length ? "Select a project to inspect." : "No projects in this workspace."}
              </p>
            )}
            {connected && source && (
              <Logs
                key={"logs/" + source.key}
                explorer={explorer}
                source={source}
                disabled={disabled}
                send={send}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
