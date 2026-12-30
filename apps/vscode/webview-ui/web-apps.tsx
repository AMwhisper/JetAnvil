import type {
  ExplorerRow,
  HeadlessView,
  WebApplicationMessage,
  WebApplicationView,
} from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

type Props = { disabled: boolean; send: (action: WebApplicationMessage) => void };

function status(app: WebApplicationView, paused?: boolean) {
  if (app.busy) return "Checking…";
  if (paused) return "Waits at the breakpoint";
  if (app.error) return "Needs attention";
  switch (app.status?.status) {
    case "offline":
      return "Offline";
    case "not-ready":
      return "Not ready";
    case "wrong-owner":
      return "Port conflict";
    case "unverified":
      return "Owner unverified";
    case "verified":
      return app.local ? "Ready" : "Service ready";
    default:
      return "Not checked";
  }
}

export function WebApplications({ row, send, disabled }: Props & { row: ExplorerRow }) {
  const apps = row.webApps ?? [];
  const paused = row.app?.paused;
  return (
    <details className="web-access" key={row.key} open={apps.length > 0}>
      <summary className="row">
        <strong>
          <Chevron /> Web applications
        </strong>
        <span className="muted">
          {apps.length
            ? apps.filter((a) => a.local).length + " of " + apps.length + " forwarded"
            : "None configured"}
        </span>
      </summary>
      {apps.map((app) => {
        const request = (action: Extract<WebApplicationMessage, { id: string }>["action"]) =>
          send({ type: "webApp", key: row.key, id: app.id, action });
        const blocked = disabled || app.busy;
        return (
          <section key={app.id} aria-label={app.name}>
            <div className="row">
              <strong>{app.name}</strong>
              <span
                className={"status " + (app.error || paused ? "warning" : app.local ? "succeeded" : "muted")}
              >
                {status(app, paused)}
              </span>
            </div>
            {app.description && <span>{app.description}</span>}
            {paused && <span>The page answers again after you continue the program.</span>}
            <span className="muted">
              Device{" "}
              <code>
                {app.protocol} · {app.devicePort}
                {app.path}
              </code>
              {app.local
                ? " · Forwarded on " + app.local
                : app.preferred
                  ? " · Preferred " + app.preferred
                  : " · Automatic port"}
              {app.onRun ? " · Forward on run" : ""}
              {app.localOnly ? " · Local settings" : ""}
              {app.status?.httpStatus ? " · HTTP " + app.status.httpStatus : ""}
            </span>
            {app.routes.length > 0 && (
              <span className="muted">Additional pages · {app.routes.join(", ")}</span>
            )}
            {app.status?.wildcard && (
              <span className="warning">
                The device listens on all IPv4 interfaces. SSH forwarding does not restrict other access.
              </span>
            )}
            {app.error && (
              <div role="alert" className="warning">
                {app.error}
              </div>
            )}
            <div className="controls">
              <button disabled={blocked} onClick={() => request("vscode")}>
                Open in VS Code
              </button>
              <button disabled={blocked} onClick={() => request("browser")}>
                Open in Browser
              </button>
              <button className="link" disabled={blocked} onClick={() => request("copy")}>
                Copy URL
              </button>
            </div>
            <div className="controls">
              <button className="link" disabled={blocked} onClick={() => request("check")}>
                Check service
              </button>
              <button className="link" disabled={blocked} onClick={() => request("port")}>
                Change port…
              </button>
              <button
                className="link"
                disabled={blocked}
                onClick={() => request(app.local ? "stop" : "start")}
              >
                {app.local ? "Stop forwarding" : "Start forwarding"}
              </button>
              {app.localOnly && (
                <button className="link" disabled={blocked} onClick={() => request("remove")}>
                  Remove…
                </button>
              )}
            </div>
          </section>
        );
      })}
      <div className="controls">
        <button disabled={disabled} onClick={() => send({ type: "webApp", action: "add", key: row.key })}>
          Add Web Application…
        </button>
      </div>
    </details>
  );
}

export function Headless({ view, disabled, send }: Props & { view: HeadlessView }) {
  const data = view.result;
  return (
    <details id="device-headless" className="port-forwarding" open>
      <summary className="row">
        <strong>
          <Chevron /> Headless environment
        </strong>
        <span className="muted">
          {view.busy ? "Checking…" : data ? "Display · " + data.display : "Read-only check"}
        </span>
      </summary>
      <section>
        {data && (
          <>
            <div>
              Physical display · {data.display} &nbsp; SSH display session · {data.session} &nbsp; Virtual
              display process · {data.virtualDisplay ? "Detected" : "Not observed"}
            </div>
            <div>
              Boot target · {data.bootTarget ?? "Unknown"} &nbsp; User services ·{" "}
              {data.userManager ? "Available" : "Not confirmed"} &nbsp; SSH environment ·{" "}
              {data.ssh ? "Detected" : "Unknown"}
            </div>
          </>
        )}
        <span className="muted">
          Web access uses SSH and does not require a desktop. This check observes the SSH session and leaves
          display settings unchanged.
        </span>
        {view.error && (
          <span role="alert" className="warning">
            {view.error}
          </span>
        )}
        <div>
          <button
            disabled={disabled || view.busy}
            onClick={() => send({ type: "webApp", action: "headless" })}
          >
            Check headless environment
          </button>
        </div>
      </section>
    </details>
  );
}
