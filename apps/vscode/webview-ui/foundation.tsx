import { useState } from "react";
import type { FoundationView, ViewMessage, ViewState } from "../src/protocol.ts";
import { Chevron, fileSize } from "./ui.tsx";

type Files = NonNullable<FoundationView["files"]>;
type Send = (message: ViewMessage) => void;

function MemberPicker({ view, disabled, send }: { view: FoundationView; disabled: boolean; send: Send }) {
  if (!view.members.length) return null;
  return (
    <div role="group" aria-label="Workspace projects" className="foundation-members box">
      {view.members.map(({ alias, name, environment }) => (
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
        <h2 id="files-title">File preview</h2>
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

function Status({ value }: { value: string }) {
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

function Dependencies({ view }: { view: FoundationView }) {
  return (
    <>
      <section aria-labelledby="isolation-title">
        <div className="row device-section">
          <h2 id="isolation-title">Isolation plan</h2>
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
                  <Status value={status} />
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
          <ul className="foundation-list box">
            {view.dependencies.map(({ key, status, reason, requirements }) => (
              <li key={key}>
                <div className="row">
                  <code>{key}</code>
                  <Status value={status} />
                </div>
                {requirements.map((item, index) => (
                  <div key={index}>{item}</div>
                ))}
                <div className="muted">{reason}</div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="muted">No explicit package constraints to compare.</div>
        )}
      </section>
    </>
  );
}

export function Foundation({ state, view, send }: { state: ViewState; view: FoundationView; send: Send }) {
  const { loading, dirty, error, issues, project, environment, environments } = state;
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
                  disabled={loading}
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
            <button
              className="secondary"
              disabled={loading}
              onClick={() => send({ type: "openYaml", revision: state.revision })}
            >
              Open YAML
            </button>
            <button
              disabled={loading}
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
        {view.workspace && <MemberPicker view={view} disabled={loading} send={send} />}
        <div className="row heading">
          <h1>{project || "Project preview"}</h1>
          <span className="badge planned">Read-only preview</span>
          {dirty && <span className="warning">Unsaved changes</span>}
          {environment && (
            <div className="task-actions">
              {!view.profile && environments.length > 1 ? (
                <label>
                  Environment
                  <select
                    disabled={loading}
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
              <Dependencies view={view} />
              {view.files && <FilePreview key={state.revision} files={view.files} />}
            </>
          )}
        </>
      )}
    </main>
  );
}
