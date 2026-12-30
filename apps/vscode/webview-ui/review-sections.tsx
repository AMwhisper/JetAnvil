import {
  deployedLabel,
  releaseDeleteProtection,
  type ExplorerRow,
  type FoundationView,
  type ViewMessage,
  type ViewState,
} from "../src/protocol.ts";
import { DependencyList, DependencyStatus } from "./environment.tsx";
import { GitStatus } from "./release-history.tsx";
import { LocalTime } from "./local-time.tsx";
import { active } from "./project-process.tsx";
import { RosWorkspace } from "./ros-workspace.tsx";
import { Chevron, Field } from "./ui.tsx";

export type SectionProps = {
  state: ViewState;
  view: FoundationView;
  row?: ExplorerRow;
  disabled: boolean;
  send: (message: ViewMessage) => void;
};

function Dependencies({ view }: { view: FoundationView }) {
  return (
    <>
      <section aria-labelledby="isolation-title">
        <div className="row device-section">
          <h2 id="isolation-title" tabIndex={-1}>
            Isolation plan
          </h2>
          <span className="muted">Lock · {view.lock}</span>
        </div>
        <ul className="foundation-policy">
          {view.isolation.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        {view.notes?.map((note) => (
          <div className="scope" key={note}>
            {note}
          </div>
        ))}
      </section>
      {view.bindings.length > 0 && (
        <section aria-labelledby="bindings-title">
          <div className="row device-section">
            <h2 id="bindings-title">Interface bindings</h2>
            <span className="muted">Consumer → Provider</span>
          </div>
          <ul className="foundation-list box">
            {view.bindings.map(({ consumer, provider, candidates, status }) => (
              <li key={consumer}>
                <div className="row">
                  <code>
                    {consumer} → {provider ?? "Unbound"}
                  </code>
                  <DependencyStatus value={status} />
                </div>
                {!provider && candidates.length > 0 && (
                  <span className="muted">Candidates · {candidates.join(", ")}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="dependencies-title">
        <div className="row device-section">
          <h2 id="dependencies-title">{view.workspace ? "Workspace dependencies" : "Dependencies"}</h2>
          <span className="muted">Declared requirements · {view.dependencies.length}</span>
        </div>
        {view.dependencies.length ? (
          <DependencyList items={view.dependencies} />
        ) : (
          <div className="muted">No explicit package constraints to compare.</div>
        )}
      </section>
    </>
  );
}

export function DependencyReview({ state, view, row, disabled, send }: SectionProps) {
  const explorer = state.discovery?.allowed ? view.explorer : undefined;
  const { apt, jetpack, rosInstall } = explorer ?? {};
  const environment = row?.dependencies;
  return (
    <>
      {environment?.error && (
        <div className="notice blocked" role="alert">
          {environment.error}
        </div>
      )}
      {environment?.versions?.blocked && <div className="warning">{environment.versions.blocked}</div>}
      {environment?.requirements.length ? (
        <div className="scope">Project Python requirements · {environment.requirements.join(", ")}</div>
      ) : null}
      {(apt || jetpack || rosInstall) && (
        <section aria-labelledby="review-device">
          <div className="row device-section">
            <h2 id="review-device">Device dependencies</h2>
          </div>
          <dl>
            {apt && (
              <Field label="Shared APT">
                <button
                  className="link"
                  disabled={disabled}
                  onClick={() => send({ type: "explorer", action: "open", section: "packages" })}
                >
                  System packages
                </button>
                {" · "}
                {state.ssh?.connected ? apt.status : "Offline"}
                {apt.declarations.some((d) => d.phase === "build" && !d.targetBuild) &&
                  " · Includes separate extension host requirements"}
                {(apt.error || apt.installBlocked) && (
                  <div className="warning">{apt.error ?? apt.installBlocked}</div>
                )}
              </Field>
            )}
            {jetpack && (
              <Field label="JetPack">
                <button
                  className="link"
                  disabled={disabled}
                  onClick={() => send({ type: "explorer", action: "open", section: "jetpack" })}
                >
                  Compatibility
                </button>
                {" · "}
                {jetpack.status}
                {jetpack.via && " · " + jetpack.via}
              </Field>
            )}
            {rosInstall && (
              <Field label="ROS 2">
                <button
                  className="link"
                  disabled={disabled}
                  onClick={() => send({ type: "explorer", action: "open", section: "ros" })}
                >
                  ROS 2 installation
                </button>
                {" · "}
                {rosInstall.distribution}
                {rosInstall.blocked && <div className="warning">{rosInstall.blocked}</div>}
              </Field>
            )}
          </dl>
          <div className="scope">
            System packages affect the whole device. Installation requires separate confirmation.
          </div>
        </section>
      )}
      {view.delivery?.ros && state.discovery?.allowed && <RosWorkspace ros={view.delivery.ros} />}
      <Dependencies view={view} />
    </>
  );
}

export function ReviewReleases({ row, state, disabled, send }: SectionProps) {
  if (!state.discovery?.allowed || !state.ssh?.connected || !state.ssh.host) {
    return <p className="muted">Deployment history requires a trusted workspace and SSH connection.</p>;
  }
  if (!row?.directory) return <p className="muted">No deployment directory for this target.</p>;
  const { history } = row;
  return (
    <section aria-labelledby="review-releases">
      <div className="row device-section">
        <h2 id="review-releases">Deployment history</h2>
        <button
          className="secondary"
          disabled={disabled}
          onClick={() => send({ type: "explorer", action: "select", key: row.key, section: "history" })}
        >
          Open history and rollback preview
        </button>
      </div>
      {history?.error && (
        <div className="notice blocked" role="alert">
          {history.error}
        </div>
      )}
      {!!history?.skipped && (
        <div className="warning">Incomplete release records skipped · {history.skipped}</div>
      )}
      {history?.releases.length ? (
        <>
          <ul className="box foundation-list">
            {history.releases.slice(0, 5).map((release) => {
              const protection = releaseDeleteProtection(row, release);
              return (
                <li key={release.releaseId}>
                  <div className="row">
                    <strong>
                      <bdi>{deployedLabel(row, release.releaseId)}</bdi>
                    </strong>
                    <span>
                      {release.releaseId === row.releaseId && "Deployed · "}
                      {row.app?.releaseId === release.releaseId &&
                        active(row.app) &&
                        "In use by application · "}
                      {release.stable && "Stable · "}
                      {release.kind}
                    </span>
                  </div>
                  {release.createdAt > 0 && (
                    <>
                      <LocalTime value={release.createdAt} />
                      {" · "}
                    </>
                  )}
                  <GitStatus metadata={release.metadata} context="history" />
                  <details>
                    <summary>
                      <Chevron /> Release ID and notes
                    </summary>
                    <code>{release.releaseId}</code>
                    {protection && <div className="muted">Deletion blocked · {protection}</div>}
                    {release.metadata?.notes && <div dir="auto">{release.metadata.notes}</div>}
                  </details>
                </li>
              );
            })}
          </ul>
          {history.releases.length > 5 && (
            <p className="muted">Showing 5 of {history.releases.length} releases.</p>
          )}
        </>
      ) : (
        <p className="muted">
          {history ? "No releases listed." : "Open history to check releases on this device."}
        </p>
      )}
      <p className="scope">
        Rollback requires a verified preview and confirmation. It leaves local files, locks and running
        sessions unchanged.
      </p>
    </section>
  );
}
