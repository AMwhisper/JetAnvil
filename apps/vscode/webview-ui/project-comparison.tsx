import type { KeyboardEvent } from "react";
import {
  deployedLabel,
  processPhases,
  serviceBadge,
  serviceRunning,
  type ExplorerRow,
  type ExplorerView,
  type ViewMessage,
  type ViewState,
} from "../src/protocol.ts";
import { projectState } from "../src/sidebar.ts";
import { active, phaseTone, sessionTitle } from "./project-process.tsx";

type Controls = { disabled: boolean; send: (message: ViewMessage) => void };

export function application(row: ExplorerRow) {
  const { app } = row;
  const service = serviceBadge(row);
  if (service) return service;
  if (row.busy && !active(app)) return { tone: "warning", label: "In use elsewhere" };
  if (!app) return { tone: "muted", label: row.busy === false ? "Idle" : "Unknown" };
  const label =
    app.status === "lost"
      ? app.pid
        ? "Unknown"
        : "Launch failed"
      : app.status === "running" && (app.native || app.mode === "debug")
        ? app.paused
          ? "Paused"
          : "Debugging"
        : processPhases[app.status];
  return { tone: phaseTone(app), label };
}

/** The trees, prompts and logs use the same short name. Tooltips add the name from jetanvil.yaml. */
export function projectName(row: ExplorerRow) {
  return row.alias ?? row.name;
}

export function releaseLabel(row: ExplorerRow) {
  if (row.error) return "Check failed";
  if (row.integrity === "missing") return "Not deployed";
  if (!row.releaseId) return "Not checked";
  return deployedLabel(row, row.releaseId);
}

function RunningVersion({ row, id }: { row: ExplorerRow; id: string }) {
  const differs = !!row.releaseId && !row.error && row.releaseId !== id;
  return (
    <span className={differs ? "warning" : undefined}>
      <code title={id}>{deployedLabel(row, id)}</code>
      {differs && " · Differs"}
    </span>
  );
}

function SessionActions({ row, disabled, send }: Controls & { row: ExplorerRow }) {
  const lane = active(row.app) ? "app" : "shell";
  const session = row[lane];
  if (session?.status !== "running" || !session.sessionId) return null;
  const label = [
    projectName(row),
    row.environment,
    sessionTitle(session),
    deployedLabel(row, session.releaseId),
  ].join(" · ");
  const stop = lane === "app" ? "Stop" : "Close shell";
  const request = (action: "show" | "stop") => send({ type: "rowSession", action, key: row.key, lane });
  return (
    <div className="comparison-actions">
      <button disabled={disabled} aria-label={"Show · " + label} onClick={() => request("show")}>
        Show
      </button>
      <button
        disabled={disabled}
        className="stop"
        aria-label={stop + " · " + label}
        onClick={() => request("stop")}
      >
        {stop}
      </button>
    </div>
  );
}

function Observation({ state, row }: { state: ViewState; row: ExplorerRow }) {
  const app = active(row.app) ? row.app : undefined;
  const shell = active(row.shell) ? row.shell : undefined;
  const service = row.member && row.service?.status?.revision ? row.service.status : undefined;
  const running = app?.releaseId ?? (serviceRunning(service) && service?.releaseId);
  const status = application(row);
  const readiness = row.active && state.foundation?.delivery && projectState(state, state.foundation, row);
  // A process can be live while the next deployment still needs a build or preview.
  const health = !app && !row.service?.error ? service?.health?.state : undefined;
  return (
    <>
      <td>
        <span className={"status " + status.tone}>
          {health && health !== "stopped" ? "Service" : status.label}
        </span>
        {shell && <div>Shell · {processPhases[shell.status]}</div>}
        {readiness && readiness.status !== status.label && (
          <div className="muted" title={readiness.detail}>
            {readiness.status}
          </div>
        )}
      </td>
      <td data-column="Running">
        {running && <RunningVersion row={row} id={running} />}
        {shell && (
          <div>
            Shell <RunningVersion row={row} id={shell.releaseId} />
          </div>
        )}
        {!running && !shell && "—"}
      </td>
      <td data-column="Deployed" className={row.error ? "failed" : undefined}>
        <code title={row.error ?? row.releaseId}>{releaseLabel(row)}</code>
        {row.integrity === "changed" && <div className="warning">Changed</div>}
      </td>
      <td data-column="Health">
        {app?.status === "running" ? (
          "Live"
        ) : health ? (
          <span className={status.tone}>{health[0]!.toUpperCase() + health.slice(1)}</span>
        ) : row.service?.error ? (
          "Unknown"
        ) : (
          "—"
        )}
      </td>
    </>
  );
}

function moveFocus(event: KeyboardEvent<HTMLTableSectionElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-project-key]:enabled"),
  );
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

export function ProjectComparison({
  state,
  explorer,
  disabled,
  send,
  filter,
  onFilter,
}: Controls & {
  state: ViewState;
  explorer: ExplorerView;
  filter: string;
  onFilter: (value: string) => void;
}) {
  const query = filter.trim().toLowerCase();
  const connected = state.discovery?.allowed && state.ssh?.connected && state.ssh.host;
  const rows = explorer.rows.filter((row) =>
    [row.name, row.alias, row.environment].some((text) => text?.toLowerCase().includes(query)),
  );
  return (
    <section className="project-comparison" aria-label="Workspace projects">
      {(explorer.rows.length > 5 || filter) && (
        <div className="row">
          <input
            type="search"
            aria-label="Filter projects by name, alias or environment"
            placeholder="Filter projects"
            value={filter}
            onChange={(event) => onFilter(event.currentTarget.value)}
          />
          <span role="status" className="muted">
            {query && rows.length + " of "}
            {explorer.rows.length} projects
          </span>
        </div>
      )}
      {rows.length ? (
        <table aria-label="Project status comparison">
          <thead>
            <tr>
              <th scope="col">Project / Environment</th>
              <th scope="col">State</th>
              {connected && (
                <>
                  <th scope="col">Running</th>
                  <th scope="col">Deployed</th>
                  <th scope="col">Health</th>
                  <th scope="col">Session</th>
                </>
              )}
            </tr>
          </thead>
          <tbody onKeyDown={moveFocus}>
            {rows.map((row) => {
              const selected = row.key === explorer.selected;
              const inspect = () => send({ type: "explorer", action: "select", key: row.key });
              return (
                <tr
                  key={row.key}
                  className={selected ? "inspecting" : undefined}
                  onClick={(event) => {
                    // Buttons own their clicks. Showing or stopping a session must not change inspection.
                    if (!disabled && event.target instanceof Element && !event.target.closest("button"))
                      inspect();
                  }}
                >
                  <th scope="row">
                    <button
                      data-project-key={row.key}
                      aria-pressed={selected}
                      disabled={disabled}
                      title={[
                        "Inspect " + projectName(row),
                        row.name !== projectName(row) && row.name,
                        row.environment,
                        row.projectId,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      onClick={inspect}
                    >
                      <strong>{projectName(row)}</strong>
                      <span className="muted">
                        {row.environment}
                        {row.active ? " · Target" : !row.member && " · Session only"}
                        {selected && <span className="planned"> · Inspecting</span>}
                      </span>
                    </button>
                  </th>
                  {connected ? (
                    <>
                      <Observation state={state} row={row} />
                      <td>
                        <SessionActions row={row} disabled={disabled} send={send} />
                      </td>
                    </>
                  ) : (
                    <td className="muted">Offline</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="muted">{query ? "No matching projects." : "No projects in this workspace."}</p>
      )}
    </section>
  );
}
