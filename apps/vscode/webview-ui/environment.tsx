import type { EnvironmentView, ExplorerRow, ViewMessage, ViewState } from "../src/protocol.ts";
import { PythonVersions } from "./python-versions.tsx";
import { Chevron } from "./ui.tsx";

type Assessments = EnvironmentView["assessments"];

export function DependencyStatus({ value }: { value: string }) {
  const text = value.charAt(0).toUpperCase() + value.slice(1);
  const tone = ["Conflict", "Blocked", "Incompatible", "Missing"].includes(text)
    ? "blocked"
    : text === "Resolved"
      ? "up-to-date"
      : text === "Isolated"
        ? "planned"
        : "warning";
  return <span className={"badge " + tone}>{text}</span>;
}

export function DependencyList({ items }: { items: Assessments }) {
  return (
    <ul className="foundation-list box">
      {items.map(({ key, status, reason, requirements }) => (
        <li key={key}>
          <div className="row">
            <code>{key}</code>
            <DependencyStatus value={status} />
          </div>
          {requirements.map((item, index) => (
            <div key={index}>{item}</div>
          ))}
          <div className="muted">{reason}</div>
        </li>
      ))}
    </ul>
  );
}

function DependencyChecks({ items, ready }: { items: Assessments; ready: boolean }) {
  if (!items.length) return null;
  const conflicts = items.filter(({ status }) => status === "Conflict" || status === "Blocked").length;
  const isolated = items.filter(({ status }) => status === "Isolated").length;
  const review = items.filter(({ status }) => status === "Needs review").length;
  return (
    <details open={conflicts > 0}>
      <summary>
        <Chevron /> Dependency checks · {items.length}
        {conflicts > 0 && (
          <span className="blocked">
            {" "}
            · {conflicts} {conflicts === 1 ? "conflict" : "conflicts"}
          </span>
        )}
        {review > 0 && <span className="warning"> · {review} for review</span>}
        {isolated > 0 && <span className="planned"> · {isolated} isolated</span>}
      </summary>
      <div>
        These checks compare declared requirements.
        {ready && " See Environment details for installed versions."}
        {items.some(({ key }) => !key.startsWith("python:")) &&
          " Check system and ROS 2 packages separately in Compare Projects."}
      </div>
      <DependencyList items={items} />
    </details>
  );
}

const states = {
  empty: ["No Python requirements", "muted"],
  unchecked: ["Not checked", "muted"],
  checking: ["Checking…", "running"],
  installing: ["Installing…", "running"],
  missing: ["Missing", "warning"],
  ready: ["Ready", "succeeded"],
  changed: ["Changed", "warning"],
  blocked: ["Blocked", "blocked"],
  error: ["Failed", "failed"],
};
const modes = {
  isolated: "Isolated venv",
  "system-site": "Venv with system packages",
  system: "System Python · review only",
};

export function PythonEnvironment({
  row,
  connected,
  state,
  send,
}: {
  row: ExplorerRow;
  connected: boolean;
  state: ViewState;
  send: (message: ViewMessage) => void;
}) {
  const environment = row.dependencies;
  if (!environment) return null;
  const { requirements, mode, source, status, assessments, pythonVersion } = environment;
  const managed = mode !== "system" && requirements.length > 0 && status !== "blocked" && status !== "empty";
  const observed = managed && connected && row.member;
  const busy = status === "installing" || status === "checking";
  const { versions } = environment;
  const locked = state.loading || state.dirty || !!state.discovery?.busy || busy || !!versions?.busy;
  const deployed = row.history?.releases.find((r) => r.releaseId === row.history?.current);
  const differentLock = deployed && deployed.lockDigest !== versions?.current?.digest;
  const pendingReview = !!versions?.proposal;
  const blocked = !!versions?.blocked;
  const ready = status === "ready";
  const [label, tone] = states[status];
  return (
    <section
      className="explorer-environment"
      aria-label="Python environment"
      id="device-environment"
      tabIndex={-1}
    >
      <div className="row">
        <div className="controls">
          <h3>Python environment</h3>
          {(observed || status === "blocked" || status === "empty") && (
            <span role="status" className={"status " + tone}>
              {label}
              {ready && environment.reused && " · reused"}
            </span>
          )}
        </div>
        {observed && (
          <button
            className="secondary"
            disabled={locked || blocked || pendingReview}
            onClick={() => send({ type: "environmentAction", action: "check", key: row.key })}
          >
            Check environment
          </button>
        )}
      </div>
      {status !== "empty" && (
        <div className="controls">
          <span className="muted">
            {modes[mode]}
            {observed && pythonVersion && " · Python " + pythonVersion}
          </span>
          {requirements.length > 0 && (
            <code className="environment-requirements">{requirements.join(" · ")}</code>
          )}
        </div>
      )}
      <DependencyChecks items={assessments} ready={observed && ready} />
      {(connected || status === "blocked") && environment.error && (
        <div className="blocked" role="alert">
          {environment.error}
        </div>
      )}
      {observed && state.dirty && (
        <div className="warning">Save jetanvil.yaml before managing dependencies.</div>
      )}
      {observed && (
        <>
          <div className="controls environment-install">
            <select
              aria-label="Package source"
              disabled={locked || pendingReview || versions?.state === "invalid"}
              value={source}
              onChange={(event) =>
                send({
                  type: "environmentAction",
                  action: "source",
                  key: row.key,
                  source: event.currentTarget.value === "pypi" ? "pypi" : "wheelhouse",
                })
              }
            >
              <option value="wheelhouse">Offline wheels</option>
              <option value="pypi">PyPI</option>
            </select>
            {source === "wheelhouse" ? (
              <code className="muted" title="Wheel directory on the SSH host">
                ~/.jetanvil/wheels
              </code>
            ) : (
              <span className="warning">The SSH host downloads from PyPI only after confirmation.</span>
            )}
            {ready ? (
              !blocked &&
              !pendingReview && (
                <span className="succeeded">
                  {differentLock ? "Ready for deployment" : "Reusable on next launch"}
                </span>
              )
            ) : busy && state.discovery?.busy === "environment" ? (
              <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
                {status === "installing" ? "Cancel installation" : "Cancel check"}
              </button>
            ) : (
              <button
                className="primary"
                disabled={locked || blocked || pendingReview || status === "changed"}
                onClick={() => send({ type: "environmentAction", action: "install", key: row.key })}
              >
                Install dependencies
              </button>
            )}
          </div>
          <div className="muted">
            This workspace remembers the package source for each SSH target, project and environment.
          </div>
          {differentLock && (
            <div className="warning">
              The deployed release and the local project use different Python locks. To keep the deployed
              version, use Deployment history. To publish the local selection, preview changes and deploy the
              project.
            </div>
          )}
          {status === "changed" && (
            <div className="warning">
              JetAnvil preserves the changed environment. Review its files or choose a new environment name in
              jetanvil.yaml.
            </div>
          )}
          {!blocked && !pendingReview && (status === "unchecked" || status === "missing") && (
            <div className="muted">
              Starting, debugging or opening a shell can also install missing packages after confirmation.
            </div>
          )}
          <EnvironmentDetails environment={environment} />
        </>
      )}
      {versions && row.member && managed && (
        <PythonVersions versions={versions} row={row} connected={connected} disabled={locked} send={send} />
      )}
    </section>
  );
}

function EnvironmentDetails({ environment }: { environment: EnvironmentView }) {
  const { status, directory, fingerprint, packages } = environment;
  const ready = status === "ready";
  if (!directory && !fingerprint && !(ready && packages)) return null;
  return (
    <details>
      <summary>
        <Chevron /> Environment details{ready && packages && " · " + packages.length + " installed"}
      </summary>
      {directory && (
        <div>
          {ready ? "Interpreter" : "Expected interpreter"} <code>{directory}/bin/python</code>
        </div>
      )}
      {fingerprint && (
        <div>
          Fingerprint <code>{fingerprint}</code>
        </div>
      )}
      {ready && !!packages?.length && (
        <ul aria-label="Installed packages" className="environment-packages">
          {packages.map(({ name, version }) => (
            <li key={name}>
              <code>
                {name}=={version}
              </code>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
