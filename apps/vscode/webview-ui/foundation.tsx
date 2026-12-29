import { useLayoutEffect, useRef, useState } from "react";
import { DeviceExplorer } from "./explorer.tsx";
import { DependencyList, DependencyStatus } from "./environment.tsx";
import type { FoundationView, ProjectDeliveryView, ViewMessage, ViewState } from "../src/protocol.ts";
import { GitStatus } from "./release-history.tsx";
import { ProjectProcesses } from "./project-process.tsx";
import { RosWorkspace } from "./ros-workspace.tsx";
import { buildBlocker, ProjectBuild } from "./project-build.tsx";
import { Chevron, fileSize } from "./ui.tsx";

type Files = NonNullable<FoundationView["files"]>;
type Send = (message: ViewMessage) => void;

function MemberPicker({
  view,
  disabled,
  send,
  connected,
}: {
  view: FoundationView;
  disabled: boolean;
  send: Send;
  connected: boolean;
}) {
  if (!view.members.length) return null;
  return (
    <div role="group" aria-label="Workspace projects" className="foundation-members box">
      {view.members.map(({ alias, name, environment, status }) => (
        <button
          key={alias}
          aria-pressed={alias === view.alias}
          disabled={disabled}
          onClick={() => send({ type: "member", name: alias })}
        >
          <strong>{name}</strong>
          <span className="muted">
            {alias !== name && <>{alias} · </>}
            {environment}
          </span>
          {connected && status && <span className="status member-process">{status}</span>}
        </button>
      ))}
    </div>
  );
}

function FilePreview({ files }: { files: Files }) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = ({ path }: { path: string }) => path.toLowerCase().includes(query);
  const selected = files.selected.filter(matches);
  const excluded = files.excluded.filter(matches);
  return (
    <section aria-labelledby="files-title">
      <div className="row device-section">
        <h2 id="files-title" tabIndex={-1}>
          File preview
        </h2>
        <span className="muted">
          {files.count} selected · {files.excludedCount} excluded · {fileSize(files.totalBytes)}
        </span>
        <input
          type="search"
          aria-label="Filter preview by path"
          placeholder="Filter paths"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
      </div>
      <div className="box">
        {files.selected.length < files.count && (
          <div className="truncated">Showing the first {files.selected.length} selected files.</div>
        )}
        {!selected.length && (
          <div className="foundation-empty muted">
            {query ? "No matching selected paths." : "No files selected."}
          </div>
        )}
        {selected.length > 0 && (
          <ul className="foundation-files" aria-label="Selected files">
            {selected.map(({ path, groups, size }) => (
              <li key={path}>
                <code>{path}</code>
                <span className="muted">{groups.join(", ")}</span>
                <span>{fileSize(size)}</span>
              </li>
            ))}
          </ul>
        )}
        {files.excludedCount > 0 && (
          <details className="foundation-excluded">
            <summary>
              <Chevron /> Excluded paths{" "}
              {query && <span className="muted"> · {excluded.length} matches</span>}
            </summary>
            {files.excluded.length < files.excludedCount && (
              <div className="truncated">Showing the first {files.excluded.length} excluded paths.</div>
            )}
            <ul className="foundation-files" aria-label="Excluded paths">
              {excluded.map(({ path, reason }) => (
                <li key={path}>
                  <code>{path}</code>
                  <span className="muted">{reason}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

type DeliveryPlan = NonNullable<ProjectDeliveryView["plan"]>;

function FileDelta({ label, files }: { label: string; files: DeliveryPlan["files"] }) {
  const size = files.reduce((total, file) => total + file.size, 0);
  return (
    <details className="project-delta">
      <summary>
        <Chevron />
        {label} · {files.length}
        <span className="muted">{fileSize(size)}</span>
      </summary>
      <ul className="foundation-files" aria-label={label}>
        {files.map(({ path, executable, size, sha256 }) => (
          <li key={path}>
            <details>
              <summary title="Show SHA-256">
                <Chevron />
                <code>{path}</code>
              </summary>
              <span className="muted">SHA-256 </span>
              <code className="digest">{sha256}</code>
            </details>
            <span className="muted">{executable && "Executable"}</span>
            <span>{fileSize(size)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Changes({ plan }: { plan: DeliveryPlan }) {
  const { current, needed, uploaded, files, removed } = plan;
  const transfer = new Set(current ? uploaded : needed);
  return (
    <>
      {transfer.size > 0 && (
        <FileDelta
          label={current ? "Uploaded" : "To upload"}
          files={files.filter((_, index) => transfer.has(index))}
        />
      )}
      {transfer.size < files.length && (
        <FileDelta
          label={current ? (uploaded ? "Reused" : "Verified") : "To reuse"}
          files={files.filter((_, index) => !transfer.has(index))}
        />
      )}
      {plan.untracked && (
        <div role="alert" className="warning">
          Untracked files on the host will stay in the previous release. The new release contains only the
          listed files.
        </div>
      )}
      {removed.length > 0 && (
        <details className="project-delta">
          <summary className="warning">
            <Chevron />
            {current ? "Removed from this release" : "Omit from next release"} · {removed.length}
          </summary>
          <ul className="foundation-files" aria-label="Removed paths">
            {removed.map((path) => (
              <li key={path}>
                <code>{path}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

const phases = { hash: "Hashing", upload: "Uploading", verify: "Verifying" };

function ProjectDelivery({
  state,
  delivery,
  send,
}: {
  state: ViewState;
  delivery: ProjectDeliveryView;
  send: Send;
}) {
  const { ssh, discovery, dirty, project, environment } = state;
  if (!discovery?.allowed || !ssh) return null;
  const { directory, mode, override, progress } = delivery;
  const { host } = ssh;
  const connected = ssh.connected && !!host;
  const { busy } = discovery;
  const blocked =
    delivery.blocked ??
    (dirty ? "Save jetanvil.yaml before previewing changes." : buildBlocker(delivery.build));
  const error = delivery.error ?? ssh.error ?? discovery.error;
  const plan = connected && !error && !blocked && !busy ? delivery.plan : undefined;
  const active = busy === "project" || busy === "connect";
  const target = directory.startsWith("/") ? directory : "~/" + directory;
  return (
    <section aria-labelledby="project-delivery-title">
      <div className="row device-section">
        <h2 id="project-delivery-title">Project deployment</h2>
        <span className="muted">
          {state.foundation?.alias && state.foundation.alias !== project && state.foundation.alias + " · "}
          {project} · {environment}
        </span>
      </div>
      <div className="box project-delivery">
        <div className="row project-route">
          <div className="controls">
            <strong>SSH</strong>
            {host && <code>{host}</code>}
            <span className={connected ? "status succeeded" : "status muted"}>
              {connected ? "Connected" : "Disconnected"}
            </span>
          </div>
          <div className="controls">
            {connected ? (
              <button className="secondary" disabled={!!busy} onClick={() => send({ type: "sshDisconnect" })}>
                Disconnect
              </button>
            ) : (
              <>
                {host && (
                  <button className="link" disabled={!!busy} onClick={() => send({ type: "sshReconnect" })}>
                    Reconnect
                  </button>
                )}
                <button className="primary" disabled={!!busy} onClick={() => send({ type: "sshConnect" })}>
                  Connect via SSH
                </button>
              </>
            )}
          </div>
        </div>
        <div className="row project-route">
          <div>
            <div className="muted">
              Release path · {directory ? (mode === "managed" ? "Managed" : "Direct") : "Unavailable"}
              {directory && override && " · Local override"}
            </div>
            {directory && <code>{target}/current</code>}
            {plan?.previous && (
              <details className="project-identity">
                <summary className="muted">
                  <Chevron /> Active release
                </summary>
                <code>{plan.previous}</code>
              </details>
            )}
          </div>
          <button className="link" disabled={!!busy} onClick={() => send({ type: "projectDirectory" })}>
            Change directory
          </button>
        </div>
        {delivery.linkName && (
          <div className="row project-route">
            <div>
              <span className="muted">Project link{plan?.linkPending && " · Pending"} </span>
              <code>~/JetAnvil/{delivery.linkName}</code>
            </div>
            <button className="link" disabled={!!busy} onClick={() => send({ type: "projectLinkName" })}>
              Change link name
            </button>
          </div>
        )}
        {plan && <Changes plan={plan} />}
        <div className="artifact-actions">
          {error && (
            <div className="blocked" role="alert">
              {error}
            </div>
          )}
          {blocked && (
            <div className="warning" role="status">
              {blocked}
            </div>
          )}
          <div className="row">
            {active ? (
              <>
                {busy === "project" && progress ? (
                  <div className="artifact-progress">
                    <div className="row" role="status">
                      <span>
                        {phases[progress.phase]} <code>{progress.path}</code>
                      </span>
                      <span>
                        {fileSize(progress.bytes)} / {fileSize(progress.total)}
                      </span>
                    </div>
                    <progress
                      aria-label={phases[progress.phase] + " " + progress.path}
                      value={progress.bytes}
                      max={progress.total || 1}
                    />
                  </div>
                ) : (
                  <span className="status running" role="status">
                    {busy === "connect" ? "Connecting…" : "Checking project files…"}
                  </span>
                )}
                <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                {!blocked && (
                  <div role="status">
                    {plan?.current ? (
                      <span className="status succeeded">
                        {plan.linkUpdated
                          ? "Project link updated"
                          : plan.uploaded
                            ? "Files deployed"
                            : "Up to date"}{" "}
                        · {plan.files.length} verified
                      </span>
                    ) : plan ? (
                      <strong>
                        {plan.previous && !plan.needed.length && !plan.removed.length && !plan.untracked
                          ? "New deployment version · Reuse all files"
                          : "Review changes before confirming deployment."}
                      </strong>
                    ) : (
                      <span className="muted">
                        Preview compares paths and SHA-256 hashes without uploading files.
                      </span>
                    )}
                    {plan && (
                      <div className="muted">
                        <GitStatus metadata={plan.metadata} context="preview" />
                        {plan.current &&
                          (!plan.uploaded || plan.linkUpdated) &&
                          " · Release history unchanged"}
                      </div>
                    )}
                    {plan?.version && (
                      <div className="muted">
                        {plan.version.kind === "locked"
                          ? "Python lock " +
                            plan.version.lockDigest?.slice(0, 12) +
                            " · " +
                            plan.version.packages +
                            " packages"
                          : plan.version.kind === "source"
                            ? "Source only · No managed venv"
                            : "Unlocked Python · Apply a lock to enable rollback."}
                      </div>
                    )}
                  </div>
                )}
                {connected && (
                  <div className="controls">
                    <button
                      className={plan ? "secondary" : "primary"}
                      disabled={!!busy || !!blocked}
                      onClick={() => send({ type: "projectPreview" })}
                    >
                      Preview changes
                    </button>
                    {plan && (!plan.current || plan.linkPending) && (
                      <button className="primary" onClick={() => send({ type: "projectDeploy" })}>
                        {plan.current ? "Update Project Link" : "Deploy Files"}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="scope">
        File deployment applies only to this project and environment. It does not install packages or start
        services.
        {state.foundation?.explorer?.rows.some(
          (row) => row.active && row.dependencies?.requirements.length && row.dependencies.mode !== "system",
        ) && " Manage Python packages in Device Explorer."}
      </div>
    </section>
  );
}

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

export function Foundation({ state, view, send }: { state: ViewState; view: FoundationView; send: Send }) {
  const { loading, dirty, error, issues, project, environment, environments } = state;
  const disabled = loading || !!state.discovery?.busy;
  const explorer = state.discovery?.allowed && view.explorer;
  // Advanced commands share an overview. A refresh of the same route should
  // preserve the reader's current position and keyboard focus.
  const lastTab = useRef<ViewState["tab"] | undefined>(undefined);
  useLayoutEffect(() => {
    if (loading || lastTab.current === state.tab) return;
    const previous = lastTab.current;
    lastTab.current = state.tab;
    if (state.tab === "device") return;
    const id =
      state.tab === "configuration"
        ? "files-title"
        : state.tab === "dependencies"
          ? "isolation-title"
          : undefined;
    const heading = id && document.getElementById(id);
    if (heading) {
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "start" });
    } else if (previous) window.scrollTo({ top: 0 });
  }, [state.tab, loading]);
  if (explorer && state.tab === "device")
    return <DeviceExplorer state={state} explorer={explorer} send={send} />;
  return (
    <main className="foundation">
      <header>
        <div className="row">
          <div className="controls">
            <strong>{view.workspace ?? "Project"}</strong>
            {view.profiles.length > 0 && (
              <label>
                Profile
                <select
                  aria-label="Workspace profile"
                  disabled={disabled}
                  value={view.profile ?? ""}
                  onChange={(event) => send({ type: "profile", name: event.currentTarget.value })}
                >
                  {view.profiles.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {view.device && <span className="muted">Device · {view.device}</span>}
          </div>
          <div className="controls">
            {explorer && (
              <button
                className="secondary discover"
                disabled={disabled}
                onClick={() => send({ type: "explorer", action: "open" })}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <rect x="1.5" y="2" width="13" height="5" rx="1" />
                  <rect x="1.5" y="9" width="13" height="5" rx="1" />
                  <path d="M4 4.5h1M4 11.5h1" />
                </svg>
                Device Explorer
              </button>
            )}
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => send({ type: "openYaml", revision: state.revision })}
            >
              Open YAML
            </button>
            <button
              disabled={disabled}
              aria-label="Refresh preview"
              title="Refresh preview"
              onClick={() => send({ type: "refresh" })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M14 2v4h-4M14 6a6 6 0 1 0 0 4" />
              </svg>
            </button>
          </div>
        </div>
        {view.workspace && (
          <MemberPicker
            view={view}
            disabled={disabled}
            send={send}
            connected={!!(state.discovery?.allowed && state.ssh?.connected)}
          />
        )}
        <div className="row heading">
          <h1>{project || "Project preview"}</h1>
          {(!view.delivery || !state.discovery?.allowed) && (
            <span className="badge planned">Read-only preview</span>
          )}
          {dirty && <span className="warning">Unsaved changes</span>}
          {environment && (
            <div className="task-actions">
              {!view.profile && environments.length > 1 ? (
                <label>
                  Environment
                  <select
                    disabled={disabled}
                    aria-label="Environment"
                    value={environment}
                    onChange={(event) => send({ type: "environment", name: event.currentTarget.value })}
                  >
                    {environments.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span>
                  Environment · <code>{environment}</code>
                </span>
              )}
            </div>
          )}
        </div>
        {view.adapters.length > 0 && <div className="context">Adapters · {view.adapters.join(" · ")}</div>}
      </header>
      {loading ? (
        <div className="notice" role="status">
          Inspecting project…
        </div>
      ) : (
        <>
          {(error || !!issues?.length) && (
            <section className="notice blocked" role="alert">
              {error && <div>{error}</div>}
              {issues?.map(({ line, path, message }, index) => (
                <div key={index}>
                  {line && <>Line {line} · </>}
                  {path && (
                    <>
                      <code>{path}</code> ·{" "}
                    </>
                  )}
                  {message}
                </div>
              ))}
            </section>
          )}
          {view.pending.length > 0 && (
            <section className="warnings" role="status">
              <strong>Needs review</strong>
              <ul>
                {view.pending.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            </section>
          )}
          {!error && (
            <>
              {view.delivery?.ros && state.discovery?.allowed && <RosWorkspace ros={view.delivery.ros} />}
              {view.delivery?.build && (
                <ProjectBuild
                  key={[view.projectId, environment, view.profile].join("/")}
                  state={state}
                  build={view.delivery.build}
                  send={send}
                />
              )}
              {view.delivery && <ProjectDelivery state={state} delivery={view.delivery} send={send} />}
              {view.process && <ProjectProcesses state={state} process={view.process} send={send} />}
              <Dependencies view={view} />
              {view.files && <FilePreview key={state.revision} files={view.files} />}
            </>
          )}
        </>
      )}
    </main>
  );
}
