import { DebugpyControls, needsDebugpy } from "./debugpy.tsx";
import { useLayoutEffect, useRef, type RefObject } from "react";
import type {
  DeviceSection,
  ProjectSection,
  ExplorerRow,
  ExplorerView,
  ProcessView,
  ViewMessage,
  ViewState,
} from "../src/protocol.ts";
import { ProjectComparison, application, projectName, releaseLabel } from "./project-comparison.tsx";
import { WorkspaceHeader } from "./workspace-header.tsx";
import { DiscoveryControl } from "./device.tsx";
import { ServiceAlerts } from "./diagnostics.tsx";
import { RosInstallation } from "./ros-install.tsx";
import { SystemPackages } from "./apt.tsx";
import { JetPackCompatibility } from "./jetpack.tsx";
import { PythonEnvironment } from "./environment.tsx";
import { PortForwarding } from "./forwarding.tsx";
import { WebApplications, Headless } from "./web-apps.tsx";
import { LocalTime } from "./local-time.tsx";
import { DeviceMonitor } from "./monitor.tsx";
import { UserManager } from "./user-manager.tsx";
import { ServiceGroup } from "./orchestration.tsx";
import {
  deployedLabel,
  processPhases as phases,
  serviceRunning,
  projectSections,
  deviceSections,
} from "../src/protocol.ts";
import { active, sessionTitle } from "./project-process.tsx";
import { BackgroundService } from "./services.tsx";
import { RemoteFiles } from "./remote-files.tsx";
import { ReleaseHistory } from "./release-history.tsx";
import { Chevron, fileSize } from "./ui.tsx";

type Send = (message: ViewMessage) => void;
type PanelProps = { disabled: boolean; send: Send };

function Status({ row }: { row: ExplorerRow }) {
  const { tone, label } = application(row);
  return <span className={"status " + tone}>{label}</span>;
}

function Session({ session, row, disabled, send }: PanelProps & { session: ProcessView; row: ExplorerRow }) {
  const shell = session.mode === "shell";
  const name = sessionTitle(session);
  const canAct = !disabled && session.status === "running" && !!session.sessionId;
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
  section,
  connected,
  state,
  disabled,
  send,
}: PanelProps & {
  row: ExplorerRow;
  rows: ExplorerRow[];
  section: ProjectSection;
  connected: boolean;
  state: ViewState;
}) {
  const process = state.foundation?.process;
  const files = state.foundation?.explorer?.files;
  const plan = state.foundation?.delivery?.plan;
  const waiting =
    state.dirty ||
    !plan?.current ||
    row.integrity !== "verified" ||
    (!!plan.previous && plan.previous !== row.releaseId);
  const directory = row.directory && (row.directory.startsWith("/") ? "" : "~/") + row.directory;
  return (
    <section className="explorer-deployment" aria-label="Selected project" id="device-project" tabIndex={-1}>
      <div className="row">
        <div className="controls">
          <h2>
            <span className="muted">Inspecting</span> {projectName(row)} · {row.environment}
          </h2>
          {connected && <Status row={row} />}
        </div>
        <div className="controls">
          {row.member && !row.active && (
            <button
              className="secondary"
              disabled={disabled}
              title={"Use " + projectName(row) + " · " + row.environment + " for build, deploy and run"}
              onClick={() => send({ type: "explorer", action: "project", key: row.key })}
            >
              Set Active Target
            </button>
          )}
          {row.member && row.active && (
            <button
              className="link"
              disabled={disabled}
              onClick={() => send({ type: "explorer", action: "project", key: row.key })}
            >
              Open Release Review
            </button>
          )}
          <button
            className="link"
            onClick={() => {
              const rows = document.querySelectorAll<HTMLButtonElement>("[data-project-key]");
              const button = Array.from(rows).find((el) => el.dataset.projectKey === row.key);
              (button ?? document.querySelector<HTMLInputElement>(".project-comparison input"))?.focus();
            }}
          >
            Back to table
          </button>
        </div>
      </div>
      {!row.member && (
        <p className="muted">
          Session only · Switch back to this environment or profile to start a new session.
        </p>
      )}
      <nav aria-label="Project details">
        {projectSections.map((id) => {
          if (id === "uninstall") return null;
          if (id === "environment" && !row.dependencies) return null;
          if (!row.member && id !== "project" && id !== "logs") return null;
          return (
            <button
              key={id}
              disabled={disabled}
              aria-current={section === id ? "page" : undefined}
              onClick={() => send({ type: "explorer", action: "select", key: row.key, section: id })}
            >
              {detailTitles[id]}
            </button>
          );
        })}
      </nav>
      {section === "project" && (
        <>
          {connected && (
            <>
              {row.app && <Session row={row} session={row.app} disabled={disabled} send={send} />}
              {row.shell && <Session row={row} session={row.shell} disabled={disabled} send={send} />}
              <dl className="explorer-fields">
                <div>
                  <dt>Deployed release</dt>
                  <dd>
                    <code>{releaseLabel(row)}</code>
                  </dd>
                </div>
                <div>
                  <dt>Integrity</dt>
                  <dd
                    className={row.error ? "failed" : row.integrity === "verified" ? "succeeded" : "warning"}
                  >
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
                          ? "Preview changes in Release Review before debugging."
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
                  <p className="muted">
                    Use Release Review on the active target to preview changes, deploy files or launch a
                    session.
                  </p>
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
          {connected && row.member && row.webApps && (
            <WebApplications row={row} disabled={disabled || !!state.dirty} send={send} />
          )}
          {row.target && <div className="explorer-target muted">Configured target · {row.target}</div>}
        </>
      )}
      {connected && row.member && directory && (
        <>
          {section === "files" && row.releaseId && (
            <RemoteFiles
              key={row.releaseId}
              projectKey={row.key}
              directory={directory}
              files={files}
              disabled={disabled}
              send={send}
            />
          )}
          {section === "service" && (
            <BackgroundService row={row} rows={rows} disabled={disabled} dirty={state.dirty} send={send} />
          )}
          {section === "history" && (
            <ReleaseHistory row={row} disabled={disabled} dirty={state.dirty} send={send} />
          )}
        </>
      )}
      {section === "environment" && (
        <PythonEnvironment row={row} state={state} connected={connected} send={send} />
      )}
      {connected &&
        row.active &&
        row.member &&
        directory &&
        (section === "uninstall" || section === "history") && (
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
  const canFollow = source.app?.status === "running" && source.app.mode === "run" && !!source.app.sessionId;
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
    return explorer.monitor ? undefined : "Refresh Compare Projects to check monitoring.";
  if (section === "headless")
    return explorer.headless ? undefined : "Reconnect via SSH to check the headless environment.";
  if (section === "manager")
    return explorer.userManager ? undefined : "Refresh Compare Projects to check the SSH user session.";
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
      : "Refresh Compare Projects to check the deployed release before browsing remote files.";
}

const detailTitles = {
  project: "Session",
  history: "Releases",
  environment: "Environment",
  files: "Files",
  logs: "Logs",
  service: "Service",
  uninstall: "Uninstall",
};
const deviceTitles = {
  monitor: "Monitoring",
  headless: "Headless environment",
  jetpack: "JetPack compatibility",
  packages: "System packages",
  ros: "ROS 2",
  ports: "Forwarded ports",
  manager: "SSH user session",
  group: "Workspace orchestration",
};

function DeviceResource({
  section,
  explorer,
  state,
  disabled,
  send,
}: PanelProps & {
  section: DeviceSection;
  explorer: ExplorerView;
  state: ViewState;
}) {
  const { ssh, dirty } = state;
  const connected = !!(ssh?.connected && ssh.host);
  switch (section) {
    case "headless":
      return (
        explorer.headless && <Headless view={explorer.headless} disabled={disabled || dirty} send={send} />
      );
    case "monitor":
      return (
        explorer.monitor && (
          <DeviceMonitor
            key={ssh?.host}
            monitor={explorer.monitor}
            send={send}
            revealRequest={state.deviceSectionRequest}
          />
        )
      );
    case "jetpack":
      return (
        explorer.jetpack && (
          <JetPackCompatibility
            report={explorer.jetpack}
            connected={connected}
            disabled={disabled || dirty}
            send={send}
          />
        )
      );
    case "packages":
      return (
        explorer.apt && (
          <SystemPackages apt={explorer.apt} connected={connected} disabled={disabled || dirty} send={send} />
        )
      );
    case "ros":
      return (
        explorer.rosInstall && (
          <RosInstallation
            view={explorer.rosInstall}
            disabled={disabled || dirty}
            busy={state.discovery?.busy === "rosInstall"}
            send={send}
          />
        )
      );
    case "ports":
      return (
        explorer.forwarding && (
          <PortForwarding key={ssh?.host} forwarding={explorer.forwarding} disabled={disabled} send={send} />
        )
      );
    case "manager":
      return (
        explorer.userManager && <UserManager manager={explorer.userManager} disabled={disabled} send={send} />
      );
    case "group":
      return <ServiceGroup explorer={explorer} disabled={disabled} dirty={dirty} send={send} />;
  }
}

export function DeviceExplorer({
  state,
  explorer,
  send,
  filter,
  onFilter,
  scrollPosition,
}: {
  state: ViewState;
  explorer: ExplorerView;
  send: Send;
  filter: string;
  onFilter: (filter: string) => void;
  scrollPosition: RefObject<number>;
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
  const resource = deviceSections.find((s) => s === deviceSection);
  const section = projectSections.find((s) => s === deviceSection) ?? "project";
  const hint = sectionHint(deviceSection, connected, selected, explorer);
  const tools = deviceSections.filter((id) => !sectionHint(id, connected, selected, explorer));
  useLayoutEffect(() => {
    if (!deviceSection) window.scrollTo({ top: scrollPosition.current });
    return () => {
      scrollPosition.current = window.scrollY;
    };
  }, []);
  useLayoutEffect(() => {
    if (!deviceSection || deviceSectionRequest === undefined) return;
    if (deviceSection === "service" && document.activeElement?.id === "service-diagnostics") return;
    const panel = document.getElementById("device-" + deviceSection);
    const disclosure = panel instanceof HTMLDetailsElement;
    if (disclosure) panel.open = true;
    // A request can reveal the controls, never invoke a file request or a write.
    const target = disclosure ? panel.querySelector("summary") : panel;
    target?.focus({ preventScroll: true });
    (target?.querySelector(":scope > .row") ?? target)?.scrollIntoView({ block: "nearest" });
    // Refreshes, service polls and live samples should leave keyboard focus alone.
  }, [deviceSectionRequest]);

  return (
    <main className="explorer">
      <WorkspaceHeader state={state} view={foundation!} send={send}>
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
                className="primary"
                disabled={disabled}
                onClick={() => send({ type: "explorer", action: "refresh" })}
              >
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
      </WorkspaceHeader>
      {error && (
        <div className="notice blocked" role="alert">
          {error}
        </div>
      )}
      <div className="box explorer-view">
        {(connected || tools.length > 0) && (
          <div className="row explorer-host">
            <div className="controls muted">
              {connected && (
                <>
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
                </>
              )}
              {connected && explorer.pinned && source && section !== "logs" && (
                <button
                  className="link"
                  disabled={disabled}
                  onClick={() =>
                    send({ type: "explorer", action: "select", key: explorer.selected, section: "logs" })
                  }
                >
                  Logs · Pinned to {projectName(source)} · {source.environment}
                </button>
              )}
            </div>
            {tools.length > 0 && (
              <label>
                Device{" "}
                <select
                  disabled={disabled}
                  value={resource ?? ""}
                  onChange={(event) => {
                    const section = deviceSections.find((s) => s === event.currentTarget.value);
                    if (section) send({ type: "explorer", action: "open", section });
                    else if (selected)
                      send({ type: "explorer", action: "select", key: selected.key, section: "project" });
                  }}
                >
                  <option value="">Project details</option>
                  {tools.map((id) => (
                    <option key={id} value={id}>
                      {deviceTitles[id]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {connected && <ServiceAlerts explorer={explorer} disabled={disabled} send={send} />}
        <ProjectComparison
          state={state}
          explorer={explorer}
          disabled={disabled}
          send={send}
          filter={filter}
          onFilter={onFilter}
        />
        {resource ? (
          !hint && (
            <DeviceResource
              section={resource}
              explorer={explorer}
              state={state}
              disabled={disabled}
              send={send}
            />
          )
        ) : (
          <div className="explorer-inspector">
            {selected ? (
              <Deployment
                key={selected.key}
                row={selected}
                rows={explorer.rows}
                section={section}
                connected={connected}
                state={state}
                disabled={disabled}
                send={send}
              />
            ) : (
              explorer.rows.length > 0 && !hint && <p className="muted">Select a project to inspect.</p>
            )}
            {section === "logs" && connected && source && (
              <Logs key={source.key} explorer={explorer} source={source} disabled={disabled} send={send} />
            )}
          </div>
        )}
        {hint && (
          <div className="notice" id={"device-" + deviceSection} tabIndex={-1} role="status">
            {hint}
          </div>
        )}
      </div>
      {connected && (sessions > 0 || shells > 0 || services > 0) && (
        <p className="scope">
          Disconnecting ends interactive sessions. Services stay with the systemd user manager.
        </p>
      )}
    </main>
  );
}
