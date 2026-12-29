import type { ExplorerRow, ExplorerView, ServiceStatus, ServiceView, ViewMessage } from "../src/protocol.ts";
import { serviceStates } from "../src/protocol.ts";

type Plan = NonNullable<ServiceView["plan"]>;
type Health = NonNullable<ServiceStatus["health"]>;

const readings = {
  healthy: ["Healthy", "succeeded"],
  degraded: ["Degraded", "warning"],
  unhealthy: ["Unhealthy", "failed"],
  waiting: ["Waiting", "warning"],
  starting: ["Starting", "running"],
  stopped: ["Stopped", "muted"],
} as const;

function checkName(check: Plan["health"], compact = false) {
  switch (check.type) {
    case "http":
      return compact ? "HTTP 127.0.0.1:" + check.port : "HTTP GET 127.0.0.1:" + check.port + check.path;
    case "heartbeat":
      return "Heartbeat · " + check.maxAgeSeconds + "s max age";
    case "tcp":
      return "TCP 127.0.0.1:" + check.port;
    case "process":
      return "Process";
  }
}

function dependencies(plan: Plan, rows: ExplorerRow[]) {
  return plan.dependsOn.map(({ projectId, environment, directory }) => {
    const match = rows.find(
      (row) => row.projectId === projectId && row.environment === environment && row.directory === directory,
    );
    return match?.alias ?? match?.name ?? projectId + "/" + environment;
  });
}

export function CheckPlan({
  plan,
  rows,
  aliases,
  reading,
}: {
  plan: Plan;
  rows: ExplorerRow[];
  aliases?: string[];
  reading?: Health;
}) {
  const { health } = plan;
  const required = aliases ?? dependencies(plan, rows);
  const checked = reading?.checkedAt == null ? undefined : new Date(reading.checkedAt).toISOString();
  return (
    <div className="service-check">
      <div className="controls">
        <strong>{reading ? "Health check" : "Planned health check"}</strong>
        <span>{checkName(health)}</span>
        {reading && (
          <span className={"status " + readings[reading.state][1]}>{readings[reading.state][0]}</span>
        )}
      </div>
      {health.type === "tcp" && (
        <div className="muted">Checks loopback connectivity only. Use a dedicated port for this service.</div>
      )}
      {health.type === "http" && (
        <div className="muted">
          Requires HTTP 200 and a top-level JSON field <code>{health.jsonField}</code> equal to{" "}
          <code>{JSON.stringify(health.expected)}</code>.
        </div>
      )}
      {health.type === "heartbeat" && (
        <div className="muted">
          The application must write to the file descriptor in <code>JETANVIL_HEARTBEAT_FD</code>.
        </div>
      )}
      {!!required.length && <div>Requires healthy services · {required.join(", ")}</div>}
      <div className="muted">
        Startup deadline {health.timeoutSeconds}s · Once ready, check every {health.intervalSeconds}s ·
        Unhealthy after {health.retries === 1 ? "1 failure" : health.retries + " consecutive failures"}
      </div>
      {reading && (
        <div className="muted">
          {checked ? (
            <time dateTime={checked} title={checked}>
              Checked {checked.slice(11, 19)} UTC
            </time>
          ) : (
            "No check recorded"
          )}
          {" · "}Consecutive failures {reading.failures}
        </div>
      )}
    </div>
  );
}

function readiness(service?: ServiceView) {
  const status = service?.status;
  if (!status) return ["Not checked", "muted"];
  if (status.state === "absent") return ["Install required", "warning"];
  if (service?.mismatch) return ["Update required", "warning"];
  if (status.health && (status.state === "active" || status.state === "activating"))
    return readings[status.health.state];
  return serviceStates[status.state];
}

function WorkspaceReleases({
  explorer,
  blocked,
  send,
}: {
  explorer: ExplorerView;
  blocked: boolean;
  send: (message: ViewMessage) => void;
}) {
  const { checkpoint, checkpointBlocked, rollbackBlocked, preview } = explorer.orchestration!;
  const saved = checkpoint && new Date(checkpoint.createdAt).toISOString();
  return (
    <div className="workspace-releases">
      <div className="row">
        <div className="controls">
          <strong>Workspace checkpoint</strong>
          {saved && (
            <time className="muted" dateTime={saved}>
              {saved.slice(0, 10)} · {saved.slice(11, 19)} UTC
            </time>
          )}
        </div>
        <div className="controls">
          <button
            className="secondary"
            disabled={blocked || !!checkpointBlocked || preview}
            onClick={() => send({ type: "orchestrationAction", action: "checkpoint" })}
          >
            {saved ? "Replace checkpoint" : "Save checkpoint"}
          </button>
          {checkpoint && (
            <button
              className="secondary"
              disabled={blocked || !!rollbackBlocked}
              onClick={() => send({ type: "orchestrationAction", action: "previewRollback" })}
            >
              {preview ? "Recheck versions" : "Preview rollback"}
            </button>
          )}
        </div>
      </div>
      {!checkpoint && (
        <span className="muted">
          {checkpointBlocked ?? "Save the healthy releases and Python locks for this profile and SSH host."}
        </span>
      )}
      {checkpoint && (
        <>
          <div className="workspace-versions">
            <table aria-label="Workspace release comparison">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Deployed</th>
                  <th>Service</th>
                  <th>Checkpoint</th>
                  <th>Python lock</th>
                </tr>
              </thead>
              <tbody>
                {checkpoint.members.map((pin) => {
                  const row = explorer.rows.find((r) => r.key === pin.key);
                  if (!row) return null;
                  const status = row.service?.status;
                  const changed = pin.releaseId !== row.releaseId || pin.releaseId !== status?.releaseId;
                  return (
                    <tr key={pin.key}>
                      <th scope="row">{row.alias ?? row.name}</th>
                      <td>
                        <code title={row.releaseId}>{row.releaseId?.slice(0, 10) ?? "—"}</code>
                      </td>
                      <td>
                        <code title={status?.releaseId ?? undefined}>
                          {status?.releaseId?.slice(0, 10) ?? "—"}
                        </code>
                      </td>
                      <td className={changed ? "planned" : "muted"}>
                        <code title={pin.releaseId}>{pin.releaseId.slice(0, 10)}</code>
                      </td>
                      <td>
                        {status?.revision && status.lockDigest !== pin.lockDigest && (
                          <>
                            <code title={status.lockDigest ?? undefined}>
                              {status.lockDigest?.slice(0, 8) ?? "None"}
                            </code>{" "}
                            →{" "}
                          </>
                        )}
                        <code title={pin.lockDigest ?? undefined}>
                          {pin.lockDigest?.slice(0, 8) ?? "None"}
                        </code>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {preview ? (
            <div className="row">
              <span className="warning">
                Checkpoint verified. All listed services will stop in reverse order, then start from the
                checkpoint in dependency order. Local files stay unchanged.
              </span>
              <button
                className="stop"
                disabled={blocked || !!rollbackBlocked}
                onClick={() => send({ type: "orchestrationAction", action: "rollback" })}
              >
                Roll back workspace
              </button>
            </div>
          ) : (
            <span className="muted">
              {rollbackBlocked ??
                "Preview checks retained files, Python environments and service settings without stopping services."}
            </span>
          )}
        </>
      )}
    </div>
  );
}

export function ServiceGroup({
  explorer,
  disabled,
  dirty,
  send,
}: {
  explorer: ExplorerView;
  disabled: boolean;
  dirty: boolean;
  send: (message: ViewMessage) => void;
}) {
  const group = explorer.orchestration;
  if (!group) return null;
  const { order, current, busy, startBlocked, stopBlocked, error, message } = group;
  const members = order.map((key) => explorer.rows.find((row) => row.member && row.key === key));
  const incomplete = members.some((row) => !row);
  const ready = members.filter(
    (row) =>
      !row?.service?.mismatch &&
      row?.service?.status?.state === "active" &&
      row.service.status.health?.state === "healthy",
  ).length;
  const step = current ? order.indexOf(current) : -1;
  const pending =
    busy &&
    (
      {
        start: "Starting",
        stop: "Stopping",
        check: "Checking health for",
        checkpoint: "Saving checkpoint for",
        previewRollback: "Verifying rollback for",
        rollback: "Restoring releases and checking health for",
      } as const
    )[busy];
  const blocked = disabled || dirty || !!busy || incomplete || !order.length;
  return (
    <section className="service-group" aria-label="Workspace orchestration">
      <div className="row">
        <div className="controls">
          <h3>Workspace orchestration</h3>
          {order.length > 0 && (
            <span className={ready === order.length ? "succeeded" : "muted"}>
              {ready} of {order.length} ready
            </span>
          )}
        </div>
        <div className="controls">
          <button
            className="primary"
            disabled={blocked || !!startBlocked}
            onClick={() => send({ type: "orchestrationAction", action: "start" })}
          >
            Start group
          </button>
          <button
            className="secondary"
            disabled={blocked}
            onClick={() => send({ type: "orchestrationAction", action: "check" })}
          >
            Check health
          </button>
          <button
            className="stop"
            disabled={blocked || !!stopBlocked}
            onClick={() => send({ type: "orchestrationAction", action: "stop" })}
          >
            Stop group
          </button>
        </div>
      </div>
      {order.length > 0 && (
        <div className="muted">
          Start follows this order and skips healthy services. Stop runs in reverse order.
        </div>
      )}
      <ol aria-label="Service startup order">
        {members.map((row, index) => {
          if (!row) return null;
          const { dependencies: aliases, plan } = row.service ?? {};
          const required = aliases ?? (plan && dependencies(plan, explorer.rows));
          const [label, tone] = readiness(row.service);
          return (
            <li key={row.key} aria-current={busy && current === row.key ? "step" : undefined}>
              <button
                aria-pressed={explorer.selected === row.key}
                disabled={disabled || !!busy}
                title={"Inspect " + row.name + " · " + row.environment}
                onClick={() => send({ type: "explorer", action: "select", key: row.key })}
              >
                <span className="group-index">{index + 1}</span>
                <strong>{row.alias ?? row.name}</strong>
                <span className="group-dependencies muted">
                  {required?.length ? "After " + required.join(", ") : "No dependencies"}
                </span>
                <span className="group-check muted">{plan && checkName(plan.health, true)}</span>
                <span className={"status " + tone}>{label}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {order.length > 0 && <WorkspaceReleases explorer={explorer} blocked={blocked} send={send} />}
      {incomplete && <div className="warning">Refresh Device Explorer to check missing services.</div>}
      {dirty && <div className="warning">Save the project configuration before managing the group.</div>}
      {busy ? (
        <div role="status" className="planned">
          {pending} {members[step]?.alias ?? members[step]?.name ?? "group"}…
          {step >= 0 &&
            " · Step " + (busy === "stop" ? order.length - step : step + 1) + " of " + order.length}
        </div>
      ) : (
        <>
          {message && <div role="status">{message}</div>}
          {startBlocked && <div className="muted">{startBlocked}</div>}
          {stopBlocked && stopBlocked !== startBlocked && <div className="muted">{stopBlocked}</div>}
        </>
      )}
      {error && (
        <div role="alert" className="blocked">
          {error}
        </div>
      )}
    </section>
  );
}
