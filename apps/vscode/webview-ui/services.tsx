import { useLayoutEffect, useRef, useState } from "react";
import type { ExplorerRow, ServiceMessage, ServiceView, ViewMessage } from "../src/protocol.ts";
import { serviceStates as states } from "../src/protocol.ts";
import { ServiceDiagnostics } from "./diagnostics.tsx";
import { CheckPlan } from "./orchestration.tsx";
import { active } from "./project-process.tsx";
import { Chevron } from "./ui.tsx";

type Status = NonNullable<ServiceView["status"]>;
type Action = Exclude<ServiceMessage["action"], "install">;
type Send = (message: ViewMessage) => void;
const recovery = {
  "on-failure":
    "systemd retries when the service becomes unhealthy or loses a dependency, up to its start limit.",
  no: "Automatic recovery is off. Resolve the failure and start the service manually.",
};
const pending = {
  refresh: "Checking service…",
  install: "Saving service…",
  start: "Starting service…",
  restart: "Restarting service…",
  stop: "Stopping service…",
  enable: "Enabling autostart…",
  disable: "Disabling autostart…",
  linger: "Enabling lingering…",
  remove: "Removing service…",
  logs: "Reading service logs…",
  clearLogs: "Clearing view…",
};

type InstallProps = {
  row: ExplorerRow;
  status: Status;
  dirty: boolean;
  disabled: boolean;
  send: Send;
};

function Install({ row, status, dirty, disabled, send }: InstallProps) {
  const installed = !!status.revision;
  const [restart, setRestart] = useState<Status["restart"]>(
    installed ? status.restart : (row.service?.defaultRestart ?? "on-failure"),
  );
  const release = row.history?.releases.find((r) => r.releaseId === row.history?.current);
  const blocked = !row.active
    ? "Open this project to " + (installed ? "update" : "install") + " its service."
    : dirty
      ? "Save the project configuration before installing a service."
      : active(row.app) || row.busy
        ? "Stop the interactive application before installing a service."
        : row.service?.installBlocked;
  if (blocked) return <div className="muted">{blocked}</div>;
  if (!release || release.releaseId !== row.releaseId || row.integrity !== "verified")
    return (
      <div className="muted">Deploy a verified release and refresh Device Explorer to set up a service.</div>
    );
  if (release.kind !== "source" && release.kind !== "locked")
    return (
      <div className="muted">Services require a source-only release or a deployment with a Python lock.</div>
    );
  return (
    <div className="service-install">
      {!row.service?.plan && status.orchestration && (
        <div className="warning">
          Updating from this profile removes the installed health check and service dependencies.
        </div>
      )}
      <div className="row">
        <label className="controls">
          Restart policy
          <select
            value={restart}
            disabled={disabled}
            onChange={(e) => setRestart(e.currentTarget.value === "no" ? "no" : "on-failure")}
          >
            <option value="on-failure">On failure</option>
            <option value="no">Never</option>
          </select>
        </label>
        <button
          className={installed ? "secondary" : "primary"}
          disabled={disabled}
          onClick={() =>
            send({
              type: "serviceAction",
              key: row.key,
              action: "install",
              releaseId: release.releaseId,
              restart,
            })
          }
        >
          {installed ? "Update service" : "Install service"}
        </button>
      </div>
      <div className="muted">
        Pin <code title={release.releaseId}>{release.releaseId.slice(0, 12)}</code> and use saved local
        runtime settings.
        {installed ? " Start the service after updating." : " Start and enable autostart separately."}
        {row.service?.plan &&
          (!status.orchestration || restart !== status.restart) &&
          " " + recovery[restart]}
      </div>
    </div>
  );
}

function ServiceDetails({ status, deployed }: { status: Status; deployed?: string }) {
  const started = status.startedAt === null ? undefined : new Date(status.startedAt).toISOString();
  return (
    <>
      <dl className="service-fields">
        <div>
          <dt>{status.orchestration ? "Supervisor PID" : "PID"}</dt>
          <dd>{status.pid ?? "—"}</dd>
        </div>
        <div>
          <dt>Restarts</dt>
          <dd>{status.restarts}</dd>
        </div>
        <div>
          <dt>Restart policy</dt>
          <dd>{status.restart === "on-failure" ? "On failure" : "Never"}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>
            {started ? (
              <time dateTime={started} title={started}>
                {started.slice(0, 10)} {started.slice(11, 19)} UTC
              </time>
            ) : (
              "—"
            )}
          </dd>
        </div>
      </dl>
      <details>
        <summary>
          <Chevron /> Pinned release <code>{status.releaseId?.slice(0, 12)}</code>
          {status.lockDigest && (
            <>
              {" "}
              · Lock <code>{status.lockDigest.slice(0, 12)}</code>
            </>
          )}
        </summary>
        <div>
          systemd user unit <code>{status.unit}</code>
        </div>
        <div>
          Service release ID <code>{status.releaseId}</code>
        </div>
        {status.ros2 && (
          <div>
            ROS 2 {status.ros2.distribution} · Domain {status.ros2.domainId ?? 0}
            {status.ros2.overlay && (
              <>
                {" "}
                · <code>{status.ros2.overlay}/</code>
              </>
            )}
            {status.ros2.provider && (
              <>
                {" "}
                · Provider release <code>{status.ros2.provider.releaseId}</code>
              </>
            )}
          </div>
        )}
        {status.lockDigest && (
          <div>
            Service Python lock <code>{status.lockDigest}</code>
          </div>
        )}
      </details>
      {deployed && deployed !== status.releaseId && (
        <div className="warning">
          {status.state === "inactive" || status.state === "failed"
            ? "Start uses the pinned release. Update the service first to run the current deployment."
            : "Restart keeps the pinned release. To switch deployments, stop, update and start the service."}
        </div>
      )}
    </>
  );
}

function ServiceLogs({ logs }: { logs: NonNullable<ServiceView["logs"]> }) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = logs.lines.join("\n");
  // Show the newest lines on each read. Status and monitor ticks must not interrupt a reader.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [content]);
  return (
    <div className="service-logs">
      <div className="muted">Service logs · {logs.truncated ? "Recent output only" : "Saved on device"}</div>
      <div ref={viewport} className="explorer-lines" tabIndex={0} role="log" aria-label="Service logs">
        {logs.lines.length ? content : "No service output recorded."}
      </div>
    </div>
  );
}

export function BackgroundService({
  row,
  rows,
  disabled,
  dirty,
  send,
}: {
  row: ExplorerRow;
  rows: ExplorerRow[];
  disabled: boolean;
  dirty: boolean;
  send: Send;
}) {
  const { status, busy, error, message, logs, plan, mismatch, dependencies, startBlocked, removeBlocked } =
    row.service ?? {};
  const blocked = disabled || !!busy;
  const stopped = status?.state === "inactive" || status?.state === "failed";
  const stopping = status?.state === "deactivating";
  const action = (action: Action) => send({ type: "serviceAction", key: row.key, action });
  const [label, tone] = status ? states[status.state] : ["Not checked", "muted"];
  return (
    <section className="explorer-service" aria-label="Background service">
      <div className="row">
        <div className="controls">
          <h3>Background service</h3>
          {status?.orchestration && status.state === "active" ? (
            <span className="status muted">Unit active</span>
          ) : (
            <span className={"status " + tone}>{label}</span>
          )}
        </div>
        {busy ? (
          <span className="planned" role="status">
            {pending[busy]}
          </span>
        ) : (
          <button className="secondary" disabled={blocked} onClick={() => action("refresh")}>
            {row.service ? "Refresh service" : "Check service"}
          </button>
        )}
      </div>
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
      {message && <div role="status">{message}</div>}
      {status && !status.available && (
        <div className="muted">
          The systemd user manager is unavailable. Run <code>systemctl --user show</code> as the SSH account.
          If the user bus is missing, check the login session with the host administrator. File deployment and
          interactive terminals can still be used independently.
        </div>
      )}
      {mismatch && (
        <div className="warning">
          The installed service differs from this profile.{" "}
          {stopped ? "Update the service" : "Stop and update the service"} to apply the planned checks and
          dependencies.
        </div>
      )}
      {plan && (!status?.revision || mismatch) && (
        <CheckPlan plan={plan} rows={rows} aliases={dependencies} />
      )}
      {status?.available && status.revision && (
        <>
          <ServiceDetails status={status} deployed={row.releaseId} />
          {status.orchestration && (
            <CheckPlan plan={status.orchestration} rows={rows} reading={status.health} />
          )}
          <ServiceDiagnostics row={row} disabled={blocked} send={send} />
          {status.orchestration && (
            <>
              <div className="muted">{recovery[status.restart]}</div>
              {status.state === "failed" && !row.service?.diagnostics?.alert && (
                <div className="warning">
                  Review service logs and check dependencies before starting again.
                </div>
              )}
            </>
          )}
          {startBlocked && <div className="warning">{startBlocked}</div>}
          {removeBlocked && !stopped && !stopping && (
            <div className="warning">
              Stopping or restarting this service can interrupt dependent services.
            </div>
          )}
          <div className="controls" role="group" aria-label="Service controls">
            {stopped && (
              <button
                className="primary"
                disabled={blocked || !!startBlocked || active(row.app) || row.busy}
                onClick={() => action("start")}
              >
                Start service
              </button>
            )}
            {status.state === "active" && (
              <button
                className="secondary"
                disabled={blocked || !!startBlocked}
                onClick={() => action("restart")}
              >
                Restart service
              </button>
            )}
            {(status.state === "active" || status.state === "activating") && (
              <button className="stop" disabled={blocked} onClick={() => action("stop")}>
                Stop service
              </button>
            )}
            <button
              className="secondary"
              disabled={blocked}
              onClick={() => action("logs")}
              title="Read recent persistent output from this service. Logs may contain sensitive data."
            >
              {logs ? "Refresh logs" : "View service logs"}
            </button>
            {logs && (
              <button
                className="link"
                disabled={blocked}
                onClick={() => action("clearLogs")}
                title="Hide this log snapshot and keep files on the device"
              >
                Clear view
              </button>
            )}
          </div>
          {logs && <ServiceLogs logs={logs} />}
          {row.service?.temporary ? (
            <div className="warning">Temporary session. Autostart and lingering are unavailable.</div>
          ) : (
            <div className="row service-startup">
              <span>
                {status.linger ? "Start at boot" : "Start at login"} ·{" "}
                {status.enabled ? "Enabled" : "Disabled"}
              </span>
              <button
                className="secondary"
                disabled={blocked || stopping}
                onClick={() => action(status.enabled ? "disable" : "enable")}
              >
                {status.enabled ? "Disable autostart" : "Enable autostart"}
              </button>
            </div>
          )}
          {!row.service?.temporary && status.linger !== true && (
            <div className="service-linger">
              <span className="warning">
                {status.linger === null ? "Lingering status unknown." : "Lingering is off."} Starting at boot
                and staying active after logout require lingering for the entire SSH account.
              </span>
              {status.linger === false && (
                <button className="secondary" disabled={blocked || stopping} onClick={() => action("linger")}>
                  Enable lingering
                </button>
              )}
            </div>
          )}
        </>
      )}
      {status?.available && (stopped || status.state === "absent") && (
        <Install
          key={[row.key, status.revision, row.releaseId, row.service?.defaultRestart].join("/")}
          row={row}
          status={status}
          dirty={dirty}
          disabled={blocked}
          send={send}
        />
      )}
      {status?.available && stopped && (
        <div className="row">
          <span className="muted">
            {removeBlocked ??
              (status.enabled ? "Disable autostart before removal." : "Removal keeps releases and logs.")}
          </span>
          <button
            className="stop"
            disabled={blocked || !!removeBlocked || status.enabled}
            onClick={() => action("remove")}
          >
            Remove service
          </button>
        </div>
      )}
    </section>
  );
}
