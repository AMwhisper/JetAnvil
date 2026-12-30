import { useLayoutEffect, useRef, useState } from "react";
import { DeviceExplorer } from "./explorer.tsx";
import { DependencyReview, ReviewReleases, type SectionProps } from "./review-sections.tsx";
import {
  deployedLabel,
  processPhases,
  serviceRunning,
  serviceStates,
  type FoundationView,
  type ProjectDeliveryView,
  type ViewMessage,
  type ViewState,
} from "../src/protocol.ts";
import { projectState } from "../src/sidebar.ts";
import { WorkspaceHeader } from "./workspace-header.tsx";
import { GitStatus } from "./release-history.tsx";
import { active, ProjectProcesses } from "./project-process.tsx";
import { buildBlocker, ProjectBuild } from "./project-build.tsx";
import { Chevron, Field, fileSize } from "./ui.tsx";

type Files = NonNullable<FoundationView["files"]>;
type Send = (message: ViewMessage) => void;

function FilePreview({ files }: { files: Files }) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = ({ path }: { path: string }) => path.toLowerCase().includes(query);
  const selected = files.selected.filter(matches);
  const excluded = files.excluded.filter(matches);
  const truncated = files.selected.length < files.count || files.excluded.length < files.excludedCount;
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
          aria-describedby={truncated ? "preview-limit" : undefined}
          placeholder="Filter paths"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        />
      </div>
      <div className="box">
        {truncated && (
          <div id="preview-limit" className="truncated">
            Filtering searches only the paths shown here.
          </div>
        )}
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

function FileDelta({
  label,
  files,
  compare,
}: {
  label: string;
  files: DeliveryPlan["files"];
  compare?: (file: DeliveryPlan["files"][number]) => void;
}) {
  const size = files.reduce((total, file) => total + file.size, 0);
  return (
    <details className="project-delta">
      <summary>
        <Chevron />
        {label} · {files.length}
        <span className="muted">{fileSize(size)}</span>
      </summary>
      <ul className="foundation-files" aria-label={label}>
        {files.map((file) => (
          <li key={file.path}>
            <details>
              <summary title="Show SHA-256">
                <Chevron />
                <code>{file.path}</code>
              </summary>
              <span className="muted">SHA-256 </span>
              <code className="digest">{file.sha256}</code>
            </details>
            <div className="controls">
              {file.executable && <span className="muted">Executable</span>}
              {compare && file.size <= 256 * 1024 && !/(^|\/)\./.test(file.path) && (
                <button
                  className="link"
                  title="Compare with current release in VS Code · UTF-8 text up to 256 KiB per side"
                  aria-label={"Compare " + file.path}
                  onClick={() => compare(file)}
                >
                  Compare
                </button>
              )}
            </div>
            <span>{fileSize(file.size)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Changes({ plan, send }: { plan: DeliveryPlan; send: Send }) {
  const { current, needed, uploaded, files, removed } = plan;
  const transfer = new Set(current ? uploaded : needed);
  return (
    <>
      {transfer.size > 0 && (
        <FileDelta
          label={current ? "Uploaded" : "To upload"}
          files={files.filter((_, index) => transfer.has(index))}
          compare={
            !current && plan.previous
              ? (file) => send({ type: "projectDiff", index: files.indexOf(file) })
              : undefined
          }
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

// Use a single visibility gate for the summary, file sets and deployment controls.
function preview(state: ViewState, delivery: ProjectDeliveryView) {
  const { ssh, discovery, dirty } = state;
  const blocked =
    delivery.blocked ??
    (dirty ? "Save jetanvil.yaml before previewing changes." : buildBlocker(delivery.build));
  const error = delivery.error ?? ssh?.error ?? discovery?.error;
  const plan =
    discovery?.allowed && ssh?.connected && ssh.host && !error && !blocked && !discovery.busy
      ? delivery.plan
      : undefined;
  return { blocked, error, plan };
}

function ProjectDelivery({
  state,
  delivery,
  send,
}: {
  state: ViewState;
  delivery: ProjectDeliveryView;
  send: Send;
}) {
  const { ssh, discovery, dirty } = state;
  if (!discovery?.allowed || !ssh) return null;
  const { progress } = delivery;
  const connected = ssh.connected && !!ssh.host;
  const { busy } = discovery;
  const { blocked, error, plan } = preview(state, delivery);
  const active = busy === "project" || busy === "connect" || busy === "files";
  const count = plan?.current ? plan.uploaded?.length : plan?.needed.length;
  return (
    <section aria-label="Project deployment" className="review-deployment">
      <div className="box project-delivery">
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
                    {busy === "connect"
                      ? "Connecting…"
                      : busy === "files"
                        ? "Comparing files…"
                        : "Checking project files…"}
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
                      <div className="review-counts">
                        {count !== undefined && (
                          <>
                            <strong>
                              {count} {plan.current ? "uploaded" : "to upload"}
                            </strong>
                            <span>
                              {plan.files.length - count} {plan.current ? "reused" : "to reuse"}
                            </span>
                            <span>
                              {plan.removed.length} {plan.current ? "omitted" : "to omit"}
                            </span>
                          </>
                        )}
                        {state.foundation?.files && (
                          <span>{state.foundation.files.excludedCount} excluded</span>
                        )}
                      </div>
                    )}
                    {plan && (
                      <div className="muted">
                        <GitStatus metadata={plan.metadata} context="preview" />
                        {plan.current &&
                          (!plan.uploaded || plan.linkUpdated) &&
                          " · Release history unchanged"}
                      </div>
                    )}
                    {plan?.current && plan.linkPending && !plan.linkUpdated && (
                      <div>Only the project link will change. No new deployment will be created.</div>
                    )}
                    {plan && !plan.current && (
                      <div>
                        The new release replaces current. Existing sessions keep their original release.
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
                    {plan && (!plan.current || (plan.linkPending && !plan.linkUpdated)) && (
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
        {plan && <Changes plan={plan} send={send} />}
        <details className="review-settings">
          <summary>
            <Chevron /> Release details and project link
          </summary>
          <div className="row project-route">
            <div>
              <div className="muted">Next release</div>
              {plan && !plan.current && plan.metadata?.name && <bdi>{plan.metadata.name}</bdi>}
              {plan && !plan.current && plan.metadata?.notes && <div dir="auto">{plan.metadata.notes}</div>}
            </div>
            <button
              className="link"
              disabled={!!busy || dirty}
              onClick={() => send({ type: "releaseDetails" })}
            >
              Edit release details…
            </button>
          </div>
          {delivery.linkName && (
            <div className="row project-route">
              <div>
                <span className="muted">
                  Project link{plan?.linkPending && !plan.linkUpdated && " · Pending"}{" "}
                </span>
                <code>~/JetAnvil/{delivery.linkName}</code>
              </div>
              <button className="link" disabled={!!busy} onClick={() => send({ type: "projectLinkName" })}>
                Change link name
              </button>
            </div>
          )}
          {plan?.previous && (
            <div className="project-route">
              Active release <code>{plan.previous}</code>
            </div>
          )}
        </details>
      </div>
      <div className="scope">
        File deployment applies only to this project and environment. It does not install packages or start
        services.
      </div>
    </section>
  );
}

type ReviewProps = Pick<SectionProps, "state" | "view" | "send">;

// The selected comparison row and pinned log source may both belong to another member.
function reviewRow(state: ViewState, view: FoundationView) {
  if (!state.discovery?.allowed || !view.delivery) return;
  return view.explorer?.rows.find(
    (row) =>
      row.member &&
      row.active &&
      row.key === view.projectId + "/" + state.environment &&
      row.directory === view.delivery?.directory,
  );
}

function ReviewControls({ state, view, send, disabled }: SectionProps) {
  const { environments, environment, dirty, ssh } = state;
  const delivery = state.discovery?.allowed && view.delivery;
  return (
    <div className="row review-controls">
      <div className="controls">
        {!delivery && <span className="badge planned">Read-only preview</span>}
        {!delivery && view.adapters.length > 0 && (
          <span className="muted">Adapters · {view.adapters.join(" · ")}</span>
        )}
        {dirty && <span className="warning">Unsaved changes</span>}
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
        {!view.profile && environment && environments.length > 1 && (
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
        )}
      </div>
      <div className="controls">
        {delivery &&
          ssh &&
          (ssh.connected && ssh.host ? (
            <button className="secondary" disabled={disabled} onClick={() => send({ type: "sshDisconnect" })}>
              Disconnect
            </button>
          ) : (
            <>
              {ssh.host && (
                <button className="link" disabled={disabled} onClick={() => send({ type: "sshReconnect" })}>
                  Reconnect
                </button>
              )}
              <button className="primary" disabled={disabled} onClick={() => send({ type: "sshConnect" })}>
                Connect via SSH
              </button>
            </>
          ))}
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
  );
}

function ReviewSummary({ state, view, row, disabled, send }: SectionProps) {
  if (!state.discovery?.allowed || !view.delivery) return null;
  const { directory, mode, override, build } = view.delivery;
  const connected = !!(state.ssh?.connected && state.ssh.host);
  const { plan } = preview(state, view.delivery);
  const { status, next } = projectState(state, view, row);
  // Use the same next action as Projects and the status bar. Steps are informational.
  const steps = [...(build ? ["Build"] : []), "Preview", "Deploy", ...(view.process ? ["Run"] : [])];
  const step =
    next === "projectBuild"
      ? "Build"
      : next === "projectPreview"
        ? "Preview"
        : plan && (next === "projectDeploy" || next === "updateProjectLink")
          ? "Deploy"
          : plan && (next === "processStart" || next === "nativeDebug" || next === "processFocus")
            ? "Run"
            : undefined;
  const reviewService = connected && row?.service?.status?.revision && !row.service.error;
  const app = connected ? (row?.app ?? view.process?.app) : undefined;
  const service = reviewService ? row?.service?.status : undefined;
  const deployed =
    connected && !row?.error && row?.integrity !== "missing" ? (row?.releaseId ?? plan?.previous) : undefined;
  const running =
    app && active(app)
      ? { releaseId: app.releaseId, phase: app.paused ? "Paused" : processPhases[app.status] }
      : service && serviceRunning(service)
        ? { releaseId: service.releaseId, phase: "Service · " + serviceStates[service.state][0] }
        : undefined;
  const differs = !!(deployed && running?.releaseId && running.releaseId !== deployed);
  const label = (id: string) => <code title={id}>{row ? deployedLabel(row, id) : id.slice(0, 12)}</code>;
  return (
    <dl className="review-summary">
      <Field label="Release path">
        <div className="controls">
          {directory ? (
            <code>
              {directory.startsWith("/") ? "" : "~/"}
              {directory}/current
            </code>
          ) : (
            "Unavailable"
          )}
          {directory && (
            <span className="muted">
              {mode === "managed" ? "Managed" : "Direct"}
              {override && " · Local override"}
            </span>
          )}
          <button className="link" disabled={disabled} onClick={() => send({ type: "projectDirectory" })}>
            Change directory
          </button>
        </div>
      </Field>
      <Field label="Status">
        <div className="controls">
          {step && (
            <ol className="review-steps muted" aria-label="Release workflow">
              {steps.map((name) => (
                <li key={name} aria-current={step === name ? "step" : undefined}>
                  {name}
                </li>
              ))}
            </ol>
          )}
          {step !== status && <strong>{status}</strong>}
          {row && reviewService && (
            <button
              className="link"
              disabled={disabled}
              onClick={() => send({ type: "explorer", action: "select", key: row.key, section: "service" })}
            >
              View service
            </button>
          )}
          <span className="muted">
            {build
              ? build.location === "target"
                ? "Build on SSH device"
                : "Build on extension host"
              : "No build required"}
          </span>
          {view.adapters.length > 0 && <span className="muted">{view.adapters.join(" · ")}</span>}
        </div>
      </Field>
      {connected && (
        <Field label="Deployed">
          <div className="controls">
            {deployed
              ? label(deployed)
              : row?.error
                ? "Check failed"
                : row?.integrity === "missing" || plan?.previous === null
                  ? "Not deployed"
                  : "Not checked"}
            {row?.integrity === "changed" && <span className="warning">Files changed</span>}
            {running?.releaseId && (
              <span className={differs ? "warning" : undefined}>
                {running.phase} {label(running.releaseId)}
                {differs && " · Different release"}
              </span>
            )}
            {app?.status === "lost" && <span className="warning">Session status unknown</span>}
          </div>
        </Field>
      )}
      {row?.dependencies && (
        <Field label="Python">
          <div className="controls">
            <span>
              {row.dependencies.mode === "system"
                ? "System Python"
                : row.dependencies.mode === "system-site"
                  ? "Venv with system packages"
                  : "Isolated venv"}
              {row.dependencies.mode !== "system" &&
                (row.dependencies.source === "pypi" ? " · PyPI" : " · Offline wheels")}
            </span>
            <span>{connected ? row.dependencies.status : "Offline"}</span>
            <button
              className="link"
              title="Manage Python packages in Compare Projects."
              disabled={disabled}
              onClick={() =>
                send({ type: "explorer", action: "select", key: row.key, section: "environment" })
              }
            >
              Python environment
            </button>
          </div>
        </Field>
      )}
    </dl>
  );
}

const sections = ["Changes", "Dependencies", "Releases"] as const;
type Section = (typeof sections)[number];

function Review({ state, view, send, row, disabled }: SectionProps) {
  const { tab, discovery } = state;
  const [section, setSection] = useState<Section>(tab === "dependencies" ? "Dependencies" : "Changes");
  const props = { state, view, send, row, disabled };
  const build = discovery?.allowed && view.delivery?.build;
  const live =
    discovery?.busy === "build" ||
    discovery?.busy === "project" ||
    discovery?.busy === "files" ||
    discovery?.busy === "process" ||
    discovery?.busy === "connect";
  // Commands can target the same section repeatedly. Background revisions must not move focus.
  useLayoutEffect(() => {
    const id =
      tab === "configuration" && view.files
        ? "files-title"
        : tab === "dependencies"
          ? "isolation-title"
          : undefined;
    if (!id) {
      window.scrollTo({ top: 0 });
      return;
    }
    const heading = document.getElementById(id);
    const details = heading?.closest("details");
    if (details) details.open = true;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <>
      <nav aria-label="Release review sections">
        {sections.map((name) => (
          <button
            key={name}
            aria-current={section === name ? "page" : undefined}
            onClick={() => setSection(name)}
          >
            {name}
          </button>
        ))}
      </nav>
      {section === "Changes" ? (
        <>
          {build && (
            <details className="review-group" open={build.status !== "built" || discovery?.busy === "build"}>
              <summary>
                <Chevron /> Project build · {build.system} ·{" "}
                {discovery?.busy === "build" ? "building" : build.status}
              </summary>
              <ProjectBuild state={state} build={build} send={send} />
            </details>
          )}
          {view.delivery && <ProjectDelivery state={state} delivery={view.delivery} send={send} />}
          {view.files && (
            <details className="review-group" open={tab === "configuration"}>
              <summary>
                <Chevron /> File selection · {view.files.count} selected · {view.files.excludedCount} excluded
              </summary>
              <FilePreview files={view.files} />
            </details>
          )}
          {view.process && discovery?.allowed && (
            <details
              className="review-group"
              open={
                !!view.delivery?.plan?.current ||
                active(view.process.app) ||
                active(view.process.shell) ||
                discovery.busy === "process"
              }
            >
              <summary>
                <Chevron /> Run, debug and shell
              </summary>
              <ProjectProcesses state={state} process={view.process} send={send} />
            </details>
          )}
        </>
      ) : section === "Dependencies" ? (
        <DependencyReview {...props} />
      ) : (
        <ReviewReleases {...props} />
      )}
      {live && section !== "Changes" && (
        <div className="row notice" role="status">
          Working on the active target…
          <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}

export function Foundation({ state, view, send }: ReviewProps) {
  const { loading, error, issues } = state;
  const [filter, setFilter] = useState("");
  const scrollPosition = useRef(0);
  const disabled = loading || !!state.discovery?.busy || !!view.explorer?.orchestration?.busy;
  const explorer = state.discovery?.allowed && view.explorer;
  const compare = explorer && state.tab === "device";
  const target = JSON.stringify([view.projectId, state.environment, view.profile, view.delivery?.directory]);
  const lastTarget = useRef(target);
  const [changed, setChanged] = useState(false);
  useLayoutEffect(() => {
    if (loading) return;
    if (lastTarget.current !== target) {
      lastTarget.current = target;
      setChanged(!compare);
    } else if (view.delivery?.plan || compare) setChanged(false);
  }, [target, loading, compare, view.delivery?.plan]);
  if (compare)
    return (
      <DeviceExplorer
        state={state}
        explorer={explorer}
        send={send}
        filter={filter}
        onFilter={setFilter}
        scrollPosition={scrollPosition}
      />
    );
  const props = { state, view, send, row: reviewRow(state, view), disabled };
  return (
    <main className="foundation">
      <WorkspaceHeader state={state} view={view} send={send} />
      <ReviewControls {...props} />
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
          {!error && !issues?.length && (
            <>
              {changed && !view.delivery?.plan && (
                <div className="notice" role="status">
                  Target changed to {state.project} · {state.environment}. Review this target before
                  deployment.
                </div>
              )}
              <ReviewSummary {...props} />
              <Review
                key={JSON.stringify([target, state.ssh?.host, state.tab, state.reviewRequest])}
                {...props}
              />
            </>
          )}
        </>
      )}
    </main>
  );
}
