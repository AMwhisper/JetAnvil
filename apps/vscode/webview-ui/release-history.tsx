import type { ExplorerRow, ReleaseHistoryView, ReleaseMessage, ReleaseSummary } from "../src/protocol.ts";
import { active } from "./project-process.tsx";
import { Chevron, fileSize } from "./ui.tsx";

const pending = {
  history: "Loading releases…",
  verify: "Verifying release…",
  rollback: "Restoring deployment…",
  launch: "Starting deployed application…",
};

function restorable(release: ReleaseSummary) {
  return release.kind === "locked" || release.kind === "source";
}

function Summary({ release }: { release: ReleaseSummary }) {
  const { releaseId, kind, files, bytes, createdAt, lockDigest, pythonVersion, packageCount } = release;
  const date = createdAt ? new Date(createdAt).toISOString() : undefined;
  return (
    <div className="release-info">
      <details>
        <summary>
          <Chevron /> <code>{releaseId.slice(0, 12)}</code>
          {" · "}
          {date ? (
            <time dateTime={date}>
              {date.slice(0, 10)} {date.slice(11, 19)} UTC
            </time>
          ) : (
            "Date unknown"
          )}
        </summary>
        <div>
          Release ID <code>{releaseId}</code>
        </div>
        {lockDigest && (
          <div>
            Python lock <code>{lockDigest}</code>
          </div>
        )}
      </details>
      <div className="muted">
        {files} {files === 1 ? "file" : "files"} · {fileSize(bytes)} ·{" "}
        {kind === "locked" && (
          <>
            Python {pythonVersion} · {packageCount} {packageCount === 1 ? "package" : "packages"} · Lock{" "}
            <code title={lockDigest}>{lockDigest?.slice(0, 12)}</code>
          </>
        )}
        {kind === "source" && "Source only · No managed venv"}
        {kind === "unlocked" && "Unlocked Python · View only"}
        {kind === "legacy" && "Legacy release · View only"}
      </div>
    </div>
  );
}

function Preview({
  preview,
  target,
  current,
}: {
  preview: NonNullable<ReleaseHistoryView["preview"]>;
  target: ReleaseSummary;
  current: string;
}) {
  const { packages, paths, source } = preview;
  return (
    <>
      <strong>Deployment rollback preview</strong>
      <div>
        <code title={current}>{current.slice(0, 12)}</code> → <code>{target.releaseId.slice(0, 12)}</code>
      </div>
      <Summary release={target} />
      <details>
        <summary>
          <Chevron /> Verified files · {paths.length}
        </summary>
        <ul className="wheel-inventory">
          {paths.map((path) => (
            <li key={path}>
              <code>{path}</code>
            </li>
          ))}
        </ul>
      </details>
      {target.kind === "locked" && (
        <details>
          <summary>
            <Chevron /> Locked packages · {packages.length} · {source === "pypi" ? "PyPI" : "Offline wheels"}
          </summary>
          <ul className="environment-packages">
            {packages.map(({ name, version }) => (
              <li key={name}>
                <code>
                  {name}=={version}
                </code>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div>
        {target.kind === "locked"
          ? "Restore the remote source and its locked Python environment together."
          : "Restore the remote source only. This release has no managed Python environment."}{" "}
        Local files and <code>jetanvil.lock</code> stay unchanged.
      </div>
      {target.kind === "locked" && (
        <div className="muted">
          Requires the verified environment on this device. No packages will be installed.
        </div>
      )}
      <div className="muted">Running sessions keep their code and interpreter until restarted.</div>
    </>
  );
}

export function ReleaseHistory({
  row,
  disabled,
  dirty,
  send,
}: {
  row: ExplorerRow;
  disabled: boolean;
  dirty: boolean;
  send: (message: ReleaseMessage) => void;
}) {
  const { key, history, app } = row;
  const { current, releases, preview, busy, error, message, skipped, launchBlocked } = history ?? {
    current: null,
    releases: [],
    skipped: 0,
  };
  const deployed = releases.find((item) => item.releaseId === current);
  const target =
    current &&
    preview &&
    releases.find(
      (item) => item.releaseId === preview.releaseId && item.releaseId !== current && restorable(item),
    );
  const unavailable = disabled || !!busy;
  const running = app?.status === "running";
  const local = row.dependencies?.versions?.current;
  const launchable = deployed && restorable(deployed);

  function item(release: ReleaseSummary) {
    const { releaseId } = release;
    const selected = releaseId === current;
    const live = running && app.releaseId === releaseId;
    const actionable = current && restorable(release) && (!selected || (row.active && !launchBlocked));
    return (
      <li key={releaseId} aria-current={selected || undefined} className="row">
        <div>
          {(selected || live) && (
            <div className="controls">
              {selected && <span className="planned">Current</span>}
              {live && <span className="status succeeded">Running</span>}
            </div>
          )}
          <Summary release={release} />
        </div>
        {actionable && (
          <button
            className="secondary"
            title={
              selected
                ? "Use the saved local runtime settings with this remote release"
                : "Verify release " + releaseId
            }
            disabled={unavailable || dirty || (selected && active(app) && !running)}
            onClick={() =>
              send({ type: "releaseAction", action: selected ? "launch" : "verify", key, releaseId })
            }
          >
            {selected ? (running ? "Restart deployed" : "Start deployed") : "Preview rollback"}
          </button>
        )}
      </li>
    );
  }

  return (
    <section className="release-history" aria-label="Deployment history">
      <div className="row">
        <h3>
          Deployment history{releases.length > 0 && <span className="muted"> · {releases.length}</span>}
        </h3>
        {busy ? (
          <span className="planned" role="status">
            {pending[busy]}
          </span>
        ) : (
          !preview && (
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => send({ type: "releaseAction", action: "history", key })}
            >
              {history ? "Refresh history" : "View history"}
            </button>
          )
        )}
      </div>
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
      {message && <div role="status">{message}</div>}
      {history && dirty && <div className="warning">Save jetanvil.yaml before changing deployments.</div>}
      {preview ? (
        <section className="lock-preview" aria-label="Deployment rollback preview">
          {target ? (
            <Preview preview={preview} target={target} current={current} />
          ) : (
            <div className="warning">Release unavailable. Discard this preview and refresh history.</div>
          )}
          <div className="controls">
            {target && (
              <button
                className="primary"
                disabled={unavailable || dirty}
                onClick={() =>
                  send({ type: "releaseAction", action: "rollback", key, releaseId: target.releaseId })
                }
              >
                Roll back deployment
              </button>
            )}
            <button
              className="secondary"
              disabled={unavailable}
              onClick={() =>
                send({ type: "releaseAction", action: "discard", key, releaseId: preview.releaseId })
              }
            >
              Discard preview
            </button>
          </div>
        </section>
      ) : (
        history && (
          <>
            {releases.length > 0 ? (
              <ol className="release-list box" aria-label="Remote releases">
                {releases.map(item)}
              </ol>
            ) : (
              !error && !busy && <div className="muted">No releases found.</div>
            )}
            {releases.length > 0 && !current && (
              <div className="warning">Deploy a current release to enable rollback.</div>
            )}
            {skipped > 0 && (
              <div className="warning">
                Skipped {skipped} {skipped === 1 ? "entry" : "entries"} while reading history.
              </div>
            )}
            {launchable && (
              <div className="muted">
                {launchBlocked ||
                  (!row.active
                    ? "Open this project to start the deployed release."
                    : "Starting the deployed release uses your saved local runtime settings.")}
              </div>
            )}
            {local && (
              <div className="muted">
                Local project lock <code>{local.digest.slice(0, 12)}</code> · Managed under Python
                environment.
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}
