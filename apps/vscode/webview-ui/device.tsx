import type { DeviceId, DeviceReport, ViewMessage, ViewState } from "../src/protocol.ts";
import { isActive } from "./execution.tsx";
import { bytes, Chevron, Field } from "./ui.tsx";

type Props = { state: ViewState; send: (message: ViewMessage) => void };
type Evidence = DeviceReport["capabilities"][number];

export const deviceLabel = (id: DeviceId) => (id === "local" ? "Local host" : "Simulated Orin Nano");

export function DiscoveryControl({ state, send }: Props) {
  if (state.discovery?.busy)
    return (
      <>
        <span role="status" className="status running">
          {state.discovery.busy === "discover" ? "Discovering devices…" : "Inspecting device…"}
        </span>
        <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
          Cancel
        </button>
      </>
    );
  return (
    <button
      className="primary discover"
      disabled={state.loading || !state.environment}
      onClick={() => send({ type: "discover" })}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="6.5" cy="6.5" r="4.9" />
        <path d="m10 10 4.4 4.4" />
      </svg>
      Discover devices
    </button>
  );
}

function DeviceIcon({ id }: { id: DeviceId }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      {id === "local" ? (
        <>
          <rect x="1.5" y="3" width="17" height="11" rx="1.5" />
          <path d="M10 14v3m-4 0h8" />
        </>
      ) : (
        <path d="M7 2h6M8 2v6L3 16a1.2 1.2 0 0 0 1 1.8h12a1.2 1.2 0 0 0 1-1.8l-5-8V2M6 11h8" />
      )}
    </svg>
  );
}

function capturedAt(value: string) {
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? time.toISOString().slice(0, 19).replace("T", " ") + " UTC" : value;
}

function space(value?: number) {
  return value === undefined
    ? "Unknown"
    : value >= 2 ** 30
      ? (value / 2 ** 30).toFixed(1) + " GiB"
      : bytes(value);
}

function Snapshot({ report }: { report: DeviceReport }) {
  const sample = report.deviceId === "orin-sample";
  const facts = [
    ["Platform", report.architecture + " · " + report.mode],
    ["OS", report.os],
    ["JetPack", report.jetpack],
    ["L4T", report.l4t],
    ["Usable memory", report.memoryMiB === undefined ? undefined : report.memoryMiB + " MiB"],
    ["Nominal memory", report.nominalMemoryMiB === undefined ? undefined : report.nominalMemoryMiB + " MiB"],
    ["Free disk", space(report.freeBytes)],
    ["Packages", report.packageCount + " · " + report.inventory],
  ] as const;
  return (
    <section aria-label="Device snapshot">
      <div className="row device-section">
        <h2>{report.model || deviceLabel(report.deviceId)}</h2>
        <span className={sample ? "badge warning" : "badge"}>
          {sample ? "Simulated" : "Local observation"}
        </span>
        <time className="muted" dateTime={report.capturedAt}>
          {capturedAt(report.capturedAt)}
        </time>
      </div>
      <dl className="box device-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={label === "Packages" && report.inventory === "partial" ? "warning" : undefined}>
              {value ?? "Unknown"}
            </dd>
          </div>
        ))}
      </dl>
      {report.warnings.length > 0 && (
        <div className="warnings">
          <strong className="warning">Inspection notes</strong>
          {report.warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
        </div>
      )}
    </section>
  );
}

function EnvironmentMatches({ state, send, report }: Props & { report: DeviceReport }) {
  const resolution = state.preview?.plan.resolution;
  const activeMatch = report.environments.find((entry) => entry.name === state.environment);
  return (
    <section aria-labelledby="device-matches">
      <div className="row device-section">
        <h2 id="device-matches">Environment match</h2>
        {resolution?.ok && state.requested.includes("prepare") ? (
          <button className="link" onClick={() => send({ type: "tab", tab: "dependencies" })}>
            Inspect dependencies ›
          </button>
        ) : activeMatch?.matched && state.available.includes("prepare") ? (
          <button
            className="link"
            disabled={!!state.discovery?.busy || isActive(state.execution)}
            onClick={() => send({ type: "tasks", tasks: ["prepare"] })}
          >
            Preview Prepare ›
          </button>
        ) : null}
      </div>
      <div className="box">
        {report.environments.map(({ name, matched, diagnostics, install, reuse }) => {
          const active = name === state.environment;
          return (
            <div className="device-match" key={name}>
              {active ? (
                <span>
                  <code>{name}</code> <small className="muted">Active</small>
                </span>
              ) : (
                <button
                  className="link"
                  disabled={!!state.discovery?.busy || isActive(state.execution)}
                  title={"Switch to " + name}
                  onClick={() => send({ type: "environment", name })}
                >
                  <code>{name}</code> ↗
                </button>
              )}
              <span className={matched ? "status succeeded" : "status failed"}>
                {matched ? "Matched" : "Blocked"}
              </span>
              {install !== undefined && reuse !== undefined && (
                <div className="package-delta">
                  <span>
                    New <b>{install}</b>
                  </span>
                  <span>
                    Reuse <b>{reuse}</b>
                  </span>
                </div>
              )}
              {diagnostics.length > 0 && (
                <div className="device-diagnostics">
                  <div>{diagnostics[0]}</div>
                  {diagnostics.length > 1 && (
                    <details>
                      <summary className="planned">
                        <Chevron /> {diagnostics.length - 1} more{" "}
                        {diagnostics.length === 2 ? "issue" : "issues"}
                      </summary>
                      {diagnostics.slice(1).map((text, i) => (
                        <div key={i}>{text}</div>
                      ))}
                    </details>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

const evidenceLabels: Record<Evidence["state"], [string, string]> = {
  verified: ["Digest match", "succeeded"],
  "missing-package": ["Package missing", "muted"],
  "missing-file": ["File missing", "failed"],
  unmeasured: ["Unmeasured", "muted"],
  "version-mismatch": ["Version mismatch", "warning"],
  "digest-mismatch": ["Digest mismatch", "failed"],
  unsupported: ["Unsupported", "muted"],
};

function EvidenceRows({ capabilities }: Pick<DeviceReport, "capabilities">) {
  const verified = capabilities.filter((c) => c.state === "verified").length;
  return (
    <section aria-labelledby="evidence">
      <div className="row device-section">
        <h2 id="evidence">Capability evidence</h2>
        {capabilities.length > 0 && (
          <span className="muted">
            {capabilities.every((entry) => entry.state === "unsupported")
              ? "Outside the supported target"
              : verified + " of " + capabilities.length + " providers verified"}
          </span>
        )}
      </div>
      {capabilities.length ? (
        <div className="box file-evidence">
          {capabilities.map((c) => {
            const [label, tone] = evidenceLabels[c.state];
            return (
              <details key={c.providerId + "|" + c.capability + "|" + c.path}>
                <summary>
                  <Chevron />
                  <code>{c.capability}</code>
                  <span className="muted">{c.packageName}</span>
                  <span className={tone}>{label}</span>
                </summary>
                <dl className="detail">
                  <Field label="Provider">
                    <code>{c.providerId}</code>
                  </Field>
                  <Field label="Package">
                    <code>{c.packageName}</code>
                  </Field>
                  <Field label="Installed version">
                    <code>
                      {c.packageVersion ?? (c.state === "missing-package" ? "Not installed" : "Unknown")}
                    </code>
                  </Field>
                  <Field label="File">
                    <code>{c.path}</code>
                  </Field>
                  {c.expectedVersion && (
                    <Field label="Registry version">
                      <code>{c.expectedVersion}</code>
                    </Field>
                  )}
                  {c.observedSha256 && (
                    <Field label="File SHA-256">
                      <code>{c.observedSha256}</code>
                    </Field>
                  )}
                  {c.expectedSha256 && (
                    <Field label="Registry SHA-256">
                      <code>{c.expectedSha256}</code>
                    </Field>
                  )}
                </dl>
              </details>
            );
          })}
        </div>
      ) : (
        <p className="muted">No matching provider evidence for this device.</p>
      )}
    </section>
  );
}

export function DeviceInspector({ state, send }: Props) {
  const { discovery, preview, source } = state;
  const busy = !!discovery?.busy || isActive(state.execution);
  const report =
    source.kind === "runner" && preview?.report?.deviceId === source.deviceId ? preview.report : undefined;
  return (
    <div className="inspection">
      {discovery?.error && (
        <section role="alert" className="notice blocked">
          {discovery.error}
          {report && <div>Showing the previous inspection for {deviceLabel(report.deviceId)}.</div>}
        </section>
      )}
      {discovery?.allowed === false && (
        <p className="notice">
          Trust this workspace to inspect the local host. The simulated Orin Nano is available in Restricted
          Mode.
        </p>
      )}
      {discovery?.devices.length ? (
        <ul aria-label="Available devices" className="box device-options">
          {discovery.devices.map(({ id, label, architecture, model }) => {
            const selected = id === report?.deviceId;
            const action = selected ? "Refresh" : "Inspect";
            return (
              <li key={id} aria-current={selected || undefined}>
                <DeviceIcon id={id} />
                <div>
                  <strong>{label}</strong>
                  <div className="muted">
                    {id === "local" ? "Workspace host" : "Simulated"} · {architecture}
                  </div>
                  {id === "local" && model && model !== label && <div className="muted">{model}</div>}
                </div>
                <button
                  className={selected ? "secondary" : "link"}
                  aria-label={action + " " + label}
                  disabled={busy || (id === "local" && !discovery.allowed)}
                  onClick={() => send({ type: "inspect", deviceId: id })}
                >
                  {action}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        !report &&
        !discovery?.busy &&
        !discovery?.error && (
          <section className="notice">
            <strong>Compare the project with a device</strong>
            <p>
              {discovery?.allowed === false
                ? "Choose Discover devices to inspect the simulated Orin Nano."
                : "Choose Discover devices to find the VS Code workspace host or use the simulated Orin Nano."}
            </p>
            <p>
              Inspection reads hardware, installed packages and provider files. It makes no system changes.
            </p>
          </section>
        )
      )}
      {!report && !!discovery?.devices.length && !discovery.busy && (
        <p className="muted">
          Inspect a device to compare project environments, review package changes and check provider files.
        </p>
      )}
      {report && (
        <>
          <Snapshot report={report} />
          <EnvironmentMatches state={state} send={send} report={report} />
          <EvidenceRows capabilities={report.capabilities} />
        </>
      )}
    </div>
  );
}
