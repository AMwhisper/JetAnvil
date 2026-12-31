import {
  canceling,
  type DeviceId,
  type DeviceReport,
  type ViewMessage,
  type ViewState,
} from "../src/protocol.ts";
import { ArtifactSync } from "./artifacts.tsx";
import { RemoteDeployment } from "./deployment.tsx";
import { RemoteEngine } from "./engine.tsx";
import { isActive } from "./execution.tsx";
import { JetsonDiagnostics } from "./hardware.tsx";
import { LocalTime } from "./local-time.tsx";
import { bytes, Chevron, Field } from "./ui.tsx";

type Props = { state: ViewState; send: (message: ViewMessage) => void };
type Evidence = DeviceReport["capabilities"][number];

export function deviceLabel(id: DeviceId, host?: string) {
  if (id === "local") return host ? "SSH host" : "Local host";
  return host ? "Simulated Orin Nano over SSH" : "Simulated Orin Nano";
}

const operations = {
  discover: "Discovering devices…",
  inspect: "Inspecting device…",
  check: "Checking for Jetson…",
  connect: "Connecting via SSH…",
  workspace: "Checking remote workspace…",
  project: "Checking project files…",
  process: "Checking remote process…",
  environment: "Preparing Python environment",
  apt: "Checking system packages…",
  rosInstall: "Managing ROS 2…",
  explorer: "Checking project releases…",
  service: "Managing background service…",
  files: "Accessing remote files…",
  build: "Building project…",
  artifacts: "Processing artifacts…",
  engine: "Processing remote engine…",
  deployment: "Processing remote deployment…",
  image: "Preparing image…",
  video: "Preparing video…",
};

export function DiscoveryControl({ state, send }: Props) {
  if (state.discovery?.busy)
    return (
      <>
        <span role="status" className="status running">
          {state.discovery.step ? state.discovery.step + "…" : operations[state.discovery.busy]}
        </span>
        {state.foundation?.explorer?.apt?.status === "installing" ? (
          <span>Waiting for APT to finish…</span>
        ) : (
          state.discovery.step !== canceling && (
            <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
              Cancel
            </button>
          )
        )}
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
      {state.ssh?.connected ? "Discover over SSH" : "Discover devices"}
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

function space(value?: number) {
  return value === undefined
    ? "Unknown"
    : value >= 2 ** 30
      ? (value / 2 ** 30).toFixed(1) + " GiB"
      : bytes(value);
}

function Snapshot({ report, host }: { report: DeviceReport; host?: string }) {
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
        <h2>{report.model || deviceLabel(report.deviceId, host)}</h2>
        <span className={sample ? "badge warning" : "badge"}>
          {sample
            ? host
              ? "Simulated over SSH"
              : "Simulated"
            : host
              ? "SSH observation"
              : "Local observation"}
        </span>
        <LocalTime className="muted" value={report.capturedAt} />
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
      <JetsonDiagnostics probe={report.jetson} />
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
        {report.environments.map(({ name, matched, stagingOnly, diagnostics, install, reuse }) => {
          const active = name === state.environment;
          const checked = stagingOnly && active && checkedDeployment(state);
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
              <span
                className={
                  matched || checked === "native"
                    ? "status succeeded"
                    : stagingOnly
                      ? "status warning"
                      : "status failed"
                }
              >
                {matched
                  ? "Matched"
                  : checked
                    ? checked === "native"
                      ? "Checked"
                      : "Simulated"
                    : stagingOnly
                      ? "Check required"
                      : "Blocked"}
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
                  <div>
                    {checked && "At inspection · "}
                    {diagnostics[0]}
                  </div>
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

function Connection({ state, send }: Props) {
  const { discovery, ssh } = state;
  if (!ssh || !discovery?.allowed) return null;
  const { host, connected } = ssh;
  const busy = !!discovery.busy || isActive(state.execution);
  return (
    <section aria-label="SSH connection">
      <div className="row ssh-route">
        <div className="row">
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <rect x="1.5" y="3" width="15" height="12" rx="1.5" />
            <path d="m5 7 2 2-2 2m4 0h3" />
          </svg>
          <strong>{connected ? "SSH" : "Remote connection"}</strong>
          {host && <code>{host}</code>}
          {connected ? (
            <span className="status succeeded" role="status">
              Connected
            </span>
          ) : host ? (
            <span className="status muted">Disconnected</span>
          ) : (
            <span className="muted">Use an OpenSSH host or alias</span>
          )}
        </div>
        <div className="controls">
          {connected ? (
            <button className="secondary" disabled={busy} onClick={() => send({ type: "sshDisconnect" })}>
              Disconnect
            </button>
          ) : (
            <>
              {host && (
                <button className="link" disabled={busy} onClick={() => send({ type: "sshReconnect" })}>
                  Reconnect
                </button>
              )}
              <button className="secondary" disabled={busy} onClick={() => send({ type: "sshConnect" })}>
                Connect via SSH
              </button>
            </>
          )}
        </div>
      </div>
      {ssh.error && ssh.error !== discovery.error && (
        <div role="alert" className="notice blocked">
          {ssh.error}
        </div>
      )}
    </section>
  );
}

function checkedDeployment({ ssh, environment, dirty, discovery, source }: ViewState) {
  if (
    !dirty &&
    discovery?.allowed &&
    ssh?.connected &&
    ssh.host &&
    source.kind === "runner" &&
    source.sshHost === ssh.host &&
    ssh.workspace?.state === "ready" &&
    ssh.workspace.environment === environment &&
    ssh.deployment?.completed.includes("check")
  )
    return ssh.deployment.mode;
}

function RemoteFolder({ state, send }: Props) {
  const { ssh, discovery, source, environment } = state;
  if (
    !discovery?.allowed ||
    !ssh?.connected ||
    !ssh.host ||
    source.kind !== "runner" ||
    source.sshHost !== ssh.host
  )
    return null;
  const workspace = ssh.workspace?.environment === environment ? ssh.workspace : undefined;
  const busy = !!discovery.busy || isActive(state.execution);
  const ready = workspace?.state === "ready";
  const stale = workspace?.state === "stale";
  const match = state.preview?.report?.environments.find((entry) => entry.name === environment);
  const canStage = match?.matched || match?.stagingOnly;
  const canPrepare = !state.dirty && ssh.canPrepare && canStage && workspace && !ready;
  return (
    <>
      <section aria-labelledby="remote-workspace">
        <div className="row device-section">
          <h2 id="remote-workspace">Remote workspace</h2>
          <button className="link" disabled={busy} onClick={() => send({ type: "workspaceStatus" })}>
            Check status
          </button>
        </div>
        <div className="box ssh-folder">
          <div className="row">
            <div className="row" role="status">
              <span className={ready ? "status succeeded" : stale ? "status warning" : "status muted"}>
                {ready ? "Ready" : stale ? "Out of date" : workspace ? "Not prepared" : "Not checked"}
              </span>
              <code>{environment}</code>
            </div>
            {canPrepare && (
              <button className="primary" disabled={busy} onClick={() => send({ type: "workspacePrepare" })}>
                {stale ? "Update workspace" : "Prepare workspace"}
              </button>
            )}
          </div>
          {workspace && <code className="ssh-path">{workspace.path}</code>}
          {workspace?.sha256 && (
            <details>
              <summary className="muted">
                <Chevron />
                Remote configuration SHA-256
              </summary>
              <code className="digest">{workspace.sha256}</code>
            </details>
          )}
          {ssh.workspaceHint && <p className="muted">{ssh.workspaceHint}</p>}
          {match?.stagingOnly && !checkedDeployment(state) && (
            <p className="warning">
              You can sync files. Check compatibility with the application before deployment.
            </p>
          )}
          {canPrepare && (
            <p className="muted">
              This writes the effective environment configuration to <code>{ssh.host}</code>
              {source.deviceId === "orin-sample" && ", even for this simulated device"}. Source files and
              model data stay local.
            </p>
          )}
        </div>
      </section>
      {ready && canStage && !state.dirty && ssh.artifacts && (
        <ArtifactSync
          artifacts={ssh.artifacts}
          host={ssh.host}
          simulated={source.deviceId === "orin-sample"}
          busy={busy}
          transferring={discovery.busy === "artifacts"}
          send={send}
        />
      )}
      {ready && canStage && !state.dirty && ssh.engine && (
        <RemoteEngine
          engine={ssh.engine}
          explicitFp16={state.preview?.report?.jetson?.tool?.precisionMode === "explicit-fp16"}
          host={ssh.host}
          busy={busy}
          send={send}
        />
      )}
      {ready && canStage && !state.dirty && ssh.deployment && (
        <RemoteDeployment
          deployment={ssh.deployment}
          environment={environment}
          host={ssh.host}
          busy={busy}
          send={send}
        />
      )}
    </>
  );
}

export function DeviceInspector({ state, send }: Props) {
  const { discovery, preview, source } = state;
  const busy = !!discovery?.busy || isActive(state.execution);
  const host = state.ssh?.connected ? state.ssh.host : undefined;
  const report =
    source.kind === "runner" && source.sshHost === host && preview?.report?.deviceId === source.deviceId
      ? preview.report
      : undefined;
  return (
    <div className="inspection">
      <Connection state={state} send={send} />
      {discovery?.error && (
        <section role="alert" className="notice blocked">
          {discovery.error}
          {report && <div>Showing the previous inspection for {deviceLabel(report.deviceId, host)}.</div>}
        </section>
      )}
      {discovery?.allowed === false && (
        <p className="notice">
          Trust this workspace to inspect the local host or connect via SSH. The simulated Orin Nano is
          available in Restricted Mode.
        </p>
      )}
      {discovery?.devices.length ? (
        <ul aria-label="Available devices" className="box device-options">
          {discovery.devices.map(({ id, label, architecture, model }) => {
            const selected = id === report?.deviceId;
            const action = selected ? "Refresh" : "Inspect";
            const name = host && id === "local" ? "SSH host" : label;
            return (
              <li key={id} aria-current={selected || undefined}>
                <DeviceIcon id={id} />
                <div>
                  <strong>{name}</strong>
                  <div className="muted">
                    {id === "local" ? host || "Workspace host" : host ? "Simulated over SSH" : "Simulated"} ·{" "}
                    {architecture}
                  </div>
                  {id === "local" && model && model !== label && <div className="muted">{model}</div>}
                </div>
                <button
                  className={selected ? "secondary" : "link"}
                  aria-label={action + " " + name}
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
                : host
                  ? "Choose Discover over SSH to inspect the connected host or use the simulated Orin Nano."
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
          <Snapshot report={report} host={host} />
          <EnvironmentMatches state={state} send={send} report={report} />
          <RemoteFolder state={state} send={send} />
          <EvidenceRows capabilities={report.capabilities} />
        </>
      )}
    </div>
  );
}
