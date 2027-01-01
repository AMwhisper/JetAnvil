import type { ExplorerRow, PythonVersionView, VersionsView, ViewMessage } from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

type VersionProps = {
  versions: VersionsView;
  row: ExplorerRow;
  connected: boolean;
  disabled: boolean;
  send: (message: ViewMessage) => void;
};

const states = {
  invalid: ["Invalid", "blocked"],
  stale: ["Stale", "warning"],
  unlocked: ["Unlocked", "muted"],
  locked: ["Locked", "up-to-date"],
};
const pending = {
  resolving: "Resolving wheels…",
  applying: "Applying lock…",
  restoring: "Verifying rollback…",
};
const actions = { lock: "Apply lock", update: "Apply update", rollback: "Roll back" };
const previews = { lock: "Lock preview", update: "Update preview", rollback: "Rollback preview" };

export const managedModes = {
  isolated: "Isolated venv",
  "system-site": "Venv with system packages",
  ros2: "Venv for ROS 2 nodes",
};

function WheelDetails({ version, title }: { version: PythonVersionView; title: string }) {
  const { digest, pythonVersion, platform, source, packages } = version;
  return (
    <details>
      <summary>
        <Chevron /> {title} · <code>{digest.slice(0, 12)}</code> · {packages.length}{" "}
        {packages.length === 1 ? "wheel" : "wheels"}
      </summary>
      <div>
        Python {pythonVersion} · {platform} · {source === "pypi" ? "PyPI" : "Offline wheels"}
      </div>
      <div>
        Lock SHA-256 <code>{digest}</code>
      </div>
      <ul className="wheel-inventory" aria-label={title + " wheel hashes"} tabIndex={0}>
        {packages.map((pkg) => (
          <li key={pkg.name}>
            <code>
              {pkg.name}=={pkg.version}
            </code>
            <div className="muted">
              SHA-256 <code>{pkg.sha256}</code>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Preview({ versions, disabled, row, send }: VersionProps) {
  const { kind, target, changes } = versions.proposal!;
  const mode = versions.current?.mode ?? target.mode;
  return (
    <section className="lock-preview" aria-label={previews[kind]}>
      <strong>{previews[kind]}</strong>
      {mode !== target.mode && (
        <div>
          {managedModes[mode]} → {managedModes[target.mode]}
        </div>
      )}
      {changes.length ? (
        <ul className="wheel-changes" aria-label="Package changes">
          {changes.map(({ name, from, to, repacked }) => (
            <li className="row" key={name}>
              <code>{name}</code>
              {repacked ? (
                <span className="warning">{to} · Wheel hash changed</span>
              ) : !from ? (
                <span className="up-to-date">Add {to}</span>
              ) : !to ? (
                <span className="warning">Remove {from}</span>
              ) : (
                <code>
                  {from} → {to}
                </code>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div>Package versions and wheel hashes are unchanged. Review the lock details.</div>
      )}
      <WheelDetails version={target} title="Proposed lock" />
      <div className="muted">
        {kind === "rollback"
          ? "Verify the previous environment before restoring its lock."
          : "Verify the new environment before saving jetanvil.lock."}{" "}
        Running sessions keep their current interpreter.
      </div>
      {!versions.busy && (
        <div className="controls">
          <button
            className="primary"
            disabled={disabled}
            onClick={() =>
              send({ type: "environmentAction", action: "apply", digest: target.digest, key: row.key })
            }
          >
            {actions[kind]}
          </button>
          <button
            className="secondary"
            disabled={disabled}
            onClick={() => send({ type: "environmentAction", action: "discard", key: row.key })}
          >
            Discard preview
          </button>
        </div>
      )}
    </section>
  );
}

export function PythonVersions(props: VersionProps) {
  const { versions, row, connected, disabled, send } = props;
  const { state, frozen, busy, current, history, proposal, message, error, blocked } = versions;
  const [label, tone] = states[state];
  const editable = connected && !frozen && state !== "invalid";
  const active = current?.digest ?? "unlocked";
  const differs = (session: ExplorerRow["app"]) =>
    connected &&
    !blocked &&
    session?.status === "running" &&
    session.pythonLock &&
    session.pythonLock !== active;
  return (
    <section className="python-lock" aria-label="Python dependency lock">
      <div className="row">
        <div className="controls">
          <code>jetanvil.lock</code>
          <span className={"badge " + tone}>
            {label}
            {frozen && " · Frozen"}
          </span>
        </div>
        {busy ? (
          <div className="controls">
            <span className="planned" role="status">
              {pending[busy]}
            </span>
            <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
              Cancel
            </button>
          </div>
        ) : (
          editable &&
          !proposal && (
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => send({ type: "environmentAction", action: "resolve", key: row.key })}
            >
              {state === "unlocked" ? "Preview lock" : "Check for updates"}
            </button>
          )
        )}
      </div>
      {current && <WheelDetails version={current} title="Current lock" />}
      {blocked && (
        <div className="blocked" role="alert">
          {blocked}
        </div>
      )}
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
      {message && <div role="status">{message}</div>}
      {editable && !proposal && history.length > 0 && (
        <details>
          <summary>
            <Chevron /> Previous locks · {history.length}
          </summary>
          <ul className="wheel-changes">
            {history.map((item) => (
              <li className="row" key={item.digest}>
                <span>
                  <code>{item.digest.slice(0, 12)}</code> · {item.label}
                </span>
                <button
                  className="secondary"
                  disabled={disabled || !!busy}
                  onClick={() =>
                    send({ type: "environmentAction", action: "rollback", digest: item.digest, key: row.key })
                  }
                >
                  Preview rollback
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {editable && proposal && <Preview {...props} />}
      {differs(row.app) && (
        <div className="warning">
          The application uses different dependencies. Verify or deploy the local selection before restarting.
        </div>
      )}
      {differs(row.shell) && (
        <div className="warning">
          The shell uses different dependencies. Verify or deploy the local selection before reopening it.
        </div>
      )}
    </section>
  );
}
