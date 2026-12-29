import { useLayoutEffect, useRef } from "react";
import type { ExplorerRow, ExplorerView, ViewMessage } from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

type Controls = { disabled: boolean; send: (message: ViewMessage) => void };
const severity = { error: "failed", warning: "warning", info: "muted" };

function EventTime({ at }: { at: number }) {
  const iso = new Date(at).toISOString();
  return (
    <time className="muted" dateTime={iso} title={iso}>
      {iso.slice(0, 10)} {iso.slice(11, 19)} UTC
    </time>
  );
}

function focusDiagnostics() {
  const panel = document.getElementById("service-diagnostics");
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: "center" });
}

export function ServiceAlerts({ explorer, disabled, send }: Controls & { explorer: ExplorerView }) {
  // Wait for the host's selection before moving focus. Polls must not move the reader.
  const jump = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (jump.current === explorer.selected) focusDiagnostics();
    jump.current = undefined;
  }, [explorer.selected]);
  useLayoutEffect(() => {
    if (explorer.focusDiagnostics !== undefined) focusDiagnostics();
  }, [explorer.focusDiagnostics]);
  const alerts = explorer.rows.flatMap((row) => {
    const alert = row.service?.diagnostics?.alert;
    return alert && row.member && row.directory && row.service?.status?.revision ? [{ row, alert }] : [];
  });
  if (!alerts.length) return null;
  const unseen = alerts.filter(({ alert }) => !alert.acknowledged).length;
  return (
    <section className="service-alerts" aria-label="Service alerts">
      <div className="controls">
        <h3>Service alerts</h3>
        <span className="muted" role="status">
          {unseen ? unseen + " unacknowledged" : "All acknowledged"}
        </span>
      </div>
      <ul>
        {alerts.map(({ row, alert }) => (
          <li key={row.key}>
            <button
              disabled={disabled}
              title={"Show diagnostics for " + row.name + " · " + row.environment}
              onClick={() => {
                if (explorer.selected === row.key) return focusDiagnostics();
                jump.current = row.key;
                send({ type: "explorer", action: "select", key: row.key });
              }}
            >
              <span className={"status " + severity[alert.severity]}>
                {alert.severity === "error" ? "Error" : "Warning"}
              </span>
              <strong>
                {row.alias ?? row.name} <span className="muted">· {row.environment}</span>
              </strong>
              <span>{alert.title}</span>
              {alert.acknowledged && <span className="muted">Acknowledged</span>}
              <Chevron />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ServiceDiagnostics({ row, disabled, send }: Controls & { row: ExplorerRow }) {
  const diagnostics = row.service?.diagnostics;
  if (!diagnostics) return null;
  const { events, alert } = diagnostics;
  const latest = events[0];
  if (!alert && !latest) return null;
  return (
    <section id="service-diagnostics" aria-label="Service diagnostics" tabIndex={-1}>
      {alert && (
        <div className={"service-alert " + severity[alert.severity]}>
          <div className="row">
            <strong className="status">{alert.title}</strong>
            {alert.acknowledged ? (
              <span className="muted">Acknowledged</span>
            ) : (
              <button
                className="secondary"
                disabled={disabled}
                title="Mark this alert as seen. Health checks and recovery continue."
                onClick={() => send({ type: "acknowledgeAlert", key: row.key, id: alert.id })}
              >
                Acknowledge alert
              </button>
            )}
          </div>
          <div className="alert-detail">{alert.detail}</div>
          {alert.hint && <div className="muted">{alert.hint}</div>}
          <EventTime at={alert.at} />
        </div>
      )}
      {latest && (
        <details className="service-timeline">
          <summary>
            <Chevron /> Health timeline · {events.length} {events.length === 1 ? "event" : "events"}
            {!alert && <span> · {latest.title}</span>}
          </summary>
          <ol aria-label="Health events, newest first">
            {events.map((event) => (
              <li key={event.id}>
                <div className="controls">
                  <EventTime at={event.at} />
                  <span className={"status " + severity[event.severity]}>{event.state}</span>
                  <strong>{event.title}</strong>
                  {event.failures > 0 && <span className="muted">Consecutive failures {event.failures}</span>}
                </div>
                <div>{event.detail}</div>
                {event.hint && <div className="muted">{event.hint}</div>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
