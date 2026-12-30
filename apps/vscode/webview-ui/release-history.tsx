import {
  gitStatusLabel,
  releaseDeleteProtection,
  releaseLabel as label,
  manageableRelease,
  type ExplorerRow,
  type ReleaseHistoryView,
  type ReleaseMessage,
  type ReleaseSummary,
} from "../src/protocol.ts";
import { LocalTime } from "./local-time.tsx";
import { active } from "./project-process.tsx";
import { Chevron, fileSize } from "./ui.tsx";

const pending = {
  history: "Loading releases…",
  verify: "Verifying release…",
  rollback: "Restoring deployment…",
  launch: "Starting deployed application…",
  compare: "Opening comparison…",
  markStable: "Marking release stable…",
  unmarkStable: "Removing stable mark…",
  delete: "Deleting release…",
};

function restorable(release: ReleaseSummary) {
  return release.kind === "locked" || release.kind === "source";
}

export function GitStatus({
  metadata,
  context,
}: {
  metadata: ReleaseSummary["metadata"];
  context: "history" | "preview";
}) {
  const warning = metadata?.dirty || metadata?.git === "unavailable";
  return (
    <span className={warning ? "warning" : undefined} title={metadata?.commit}>
      {context === "preview" && "Local "}
      {gitStatusLabel(metadata, context)}
    </span>
  );
}

function Summary({ release }: { release: ReleaseSummary }) {
  const { releaseId, kind, files, bytes, createdAt, lockDigest, pythonVersion, packageCount, metadata } =
    release;
  return (
    <div className="release-info">
      <details>
        <summary>
          <Chevron /> <code title={releaseId}>{label(releaseId, release)}</code>
          {metadata?.name && (
            <strong>
              {" "}
              <bdi>{metadata.name}</bdi>
            </strong>
          )}
          {" · "}
          {createdAt ? <LocalTime value={createdAt} /> : "Date unknown"}
          {metadata?.notes && " · Notes"}
        </summary>
        {metadata?.notes && (
          <div className="release-notes" dir="auto">
            {metadata.notes}
          </div>
        )}
        {metadata?.commit && (
          <div>
            Git commit <code>{metadata.commit}</code>
          </div>
        )}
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
        <GitStatus metadata={metadata} context="history" />
      </div>
      <div className="muted">
        {files} {files === 1 ? "file" : "files"} · {fileSize(bytes)} ·{" "}
        {kind === "locked" && (
          <>
            Python {pythonVersion} · {packageCount} {packageCount === 1 ? "package" : "packages"} · Lock{" "}
            <code title={lockDigest}>{lockDigest?.slice(0, 12)}</code>
          </>
        )}
        {kind === "source" && "Source only · No managed venv"}
        {kind === "unlocked" &&
          (release.number ? "Unlocked Python · Rollback unavailable" : "Unlocked Python · View only")}
        {kind === "legacy" && "Legacy release · View only"}
      </div>
    </div>
  );
}

type RollbackPreview = NonNullable<ReleaseHistoryView["preview"]>;

const changeLabels = {
  added: "Added",
  removed: "Removed",
  modified: "Modified",
  mode: "Executable bit changed",
};

function FileChanges({
  diff,
  compare,
  disabled,
}: {
  diff: RollbackPreview["diff"];
  compare: (index: number) => void;
  disabled: boolean;
}) {
  if (!diff)
    return (
      <div className="warning">File comparison unavailable. Review the verified files before rollback.</div>
    );
  if (!diff.length) return <div>No file changes on rollback.</div>;
  const counts = { added: 0, removed: 0, modified: 0, mode: 0 };
  for (const { kind } of diff) counts[kind]++;
  return (
    <>
      <div>
        <strong>File changes on rollback</strong> · {counts.added} added · {counts.removed} removed ·{" "}
        {counts.modified} modified · {counts.mode} executable bit only
      </div>
      <ul className="wheel-changes release-diff" aria-label="File changes on rollback">
        {diff.map(({ kind, path }, index) => (
          <li key={path}>
            <span>{changeLabels[kind]}</span>
            <code>{path}</code>
            {kind !== "mode" && (
              <button
                className="link"
                title="Compare in VS Code · UTF-8 text up to 256 KiB per side"
                aria-label={"Compare " + path}
                disabled={disabled}
                onClick={() => compare(index)}
              >
                Compare
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Preview({
  preview,
  target,
  current,
  deployed,
  compare,
  disabled,
}: {
  preview: RollbackPreview;
  target: ReleaseSummary;
  current: string;
  deployed?: ReleaseSummary;
  compare: (index: number) => void;
  disabled: boolean;
}) {
  const { packages, paths, source } = preview;
  return (
    <>
      <strong>Deployment rollback preview</strong>
      <div>
        Current <code title={current}>{label(current, deployed)}</code> → Restore{" "}
        <code title={target.releaseId}>{label(target.releaseId, target)}</code>{" "}
        {target.stable && <span className="badge up-to-date">Stable</span>}
      </div>
      <Summary release={target} />
      <FileChanges diff={preview.diff} compare={compare} disabled={disabled} />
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
    const manageable = !!current && manageableRelease(release);
    const protection = manageable && releaseDeleteProtection(row, release);
    return (
      <li key={releaseId} aria-current={selected || undefined} className="row">
        <div className="release-body">
          {(selected || live || release.stable) && (
            <div className="controls">
              {selected && <span className="planned">Current</span>}
              {live && <span className="status succeeded">Running</span>}
              {release.stable && <span className="badge up-to-date">Stable</span>}
            </div>
          )}
          <Summary release={release} />
          {protection && <div className="muted">Deletion blocked · {protection}</div>}
        </div>
        {manageable && (
          <div
            className="controls release-actions"
            role="group"
            aria-label={"Release " + label(releaseId, release)}
          >
            {restorable(release) && (!selected || (row.active && !launchBlocked)) && (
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
            <button
              className="link"
              disabled={unavailable || dirty}
              onClick={() =>
                send({
                  type: "releaseAction",
                  action: release.stable ? "unmarkStable" : "markStable",
                  key,
                  releaseId,
                })
              }
            >
              {release.stable ? "Unmark stable" : "Mark stable"}
            </button>
            <button
              className="delete-release"
              disabled={unavailable || dirty || !!protection}
              onClick={() => send({ type: "releaseAction", action: "delete", key, releaseId })}
            >
              Delete release…
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <section className="release-history" aria-label="Deployment history" id="device-history" tabIndex={-1}>
      <div className="row">
        <h3>
          Deployment history{releases.length > 0 && <span className="muted"> · {releases.length}</span>}
        </h3>
        <div className="controls">
          {row.active && (
            <button
              className="secondary"
              title="Set a name and notes for the next deployment. Preview changes in Projects."
              disabled={unavailable || dirty || !!preview || row.busy}
              onClick={() => send({ type: "releaseAction", action: "details", key })}
            >
              Set release details…
            </button>
          )}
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
      </div>
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
      {message && <div role="status">{message}</div>}
      {(history || row.active) && dirty && (
        <div className="warning">Save jetanvil.yaml before changing deployments.</div>
      )}
      {preview ? (
        <section className="lock-preview" aria-label="Deployment rollback preview">
          {target ? (
            <Preview
              preview={preview}
              target={target}
              current={current}
              deployed={deployed}
              disabled={unavailable || dirty}
              compare={(index) =>
                send({ type: "releaseAction", action: "compare", key, releaseId: target.releaseId, index })
              }
            />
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
              <div className="warning">Deploy a current release to enable release management.</div>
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
                    ? "Set this project as the active target to start the deployed release."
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
