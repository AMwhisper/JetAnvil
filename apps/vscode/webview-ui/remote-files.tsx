import type { RemoteFilesMessage, RemoteFilesView } from "../src/protocol.ts";
import { Chevron, fileSize } from "./ui.tsx";

type Root = RemoteFilesView["root"];
const roots = { current: "Current release", shared: "Shared files" };
const operations = { list: "Reading folder…", upload: "Uploading…", download: "Downloading…" };
const limit = 8 * 1024 ** 3;
const size = (bytes: number) =>
  bytes < 1024 ** 3 ? fileSize(bytes) : (bytes / 1024 ** 3).toFixed(2) + " GiB";

export function RemoteFiles({
  projectKey,
  directory,
  files,
  disabled,
  send,
}: {
  projectKey: string;
  directory: string;
  files?: RemoteFilesView;
  disabled: boolean;
  send: (message: RemoteFilesMessage) => void;
}) {
  const view = files?.key === projectKey ? files : undefined;
  const { root = "current", path = "", entries, exists, busy, progress, message, error } = view ?? {};
  const shared = root === "shared";
  const blocked = disabled || !!busy;
  const target = { type: "remoteFiles", key: projectKey } as const;
  const list = (root: Root, path: string) => send({ ...target, action: "list", root, path });
  const count = entries?.length;
  return (
    <details id="device-files" className="remote-files">
      <summary
        className="row"
        onClick={(event) => {
          // Opening from the sidebar only reveals the controls. A user expanding
          // the summary (including by keyboard) still requests the initial list.
          if (!event.currentTarget.parentElement?.hasAttribute("open") && !blocked && !entries && !error)
            list(root, path);
        }}
      >
        <strong>
          <Chevron /> Remote files
        </strong>
        {busy ? (
          <span className="status running" role="status">
            {operations[busy]}
          </span>
        ) : error ? (
          <span className="status failed">File error</span>
        ) : count !== undefined ? (
          <span className="muted">
            {roots[root]} · {count} {count === 1 ? "item" : "items"}
          </span>
        ) : null}
      </summary>
      <section aria-label="Remote files">
        <div className="row">
          <div className="switch" role="group" aria-label="File location">
            {(["current", "shared"] as const).map((location) => (
              <button
                key={location}
                aria-pressed={root === location}
                disabled={blocked}
                onClick={() => list(location, "")}
              >
                {roots[location]}
              </button>
            ))}
          </div>
          <div className="controls">
            <button
              className="secondary"
              disabled={blocked || !path}
              onClick={() => list(root, path.split("/").slice(0, -1).join("/"))}
            >
              Up
            </button>
            <button className="secondary" disabled={blocked} onClick={() => list(root, path)}>
              Refresh
            </button>
            {shared && (
              <button
                className="primary"
                disabled={blocked || !entries}
                onClick={() => send({ ...target, action: "upload" })}
              >
                Upload file
              </button>
            )}
          </div>
        </div>
        <div className="remote-path">
          <code>
            {directory}/{root}
            {path && "/" + path}
          </code>
          <span className="muted">{shared ? "Persistent across releases" : "Read-only"}</span>
        </div>
        {error && (
          <div className="blocked" role="alert">
            {error}
          </div>
        )}
        {message && <div role="status">{message}</div>}
        {busy && progress && progress.total > 0 && (
          <div className="artifact-progress">
            {size(progress.done)} of {size(progress.total)}
            <progress aria-label="File transfer progress" value={progress.done} max={progress.total} />
          </div>
        )}
        {entries?.length ? (
          <ul className="remote-entries" aria-label="Remote folder contents">
            {entries.map(({ name, kind, size: bytes }) => (
              <li key={name}>
                {kind === "directory" ? (
                  <button
                    className="link"
                    disabled={blocked}
                    title={"Open folder " + name}
                    onClick={() => list(root, path ? path + "/" + name : name)}
                  >
                    <svg aria-hidden="true" viewBox="0 0 16 16">
                      <path d="M1 3h5l2 2h7v8H1z" />
                    </svg>
                    <bdi>{name}</bdi>
                    <Chevron />
                  </button>
                ) : (
                  <>
                    <svg aria-hidden="true" className="muted" viewBox="0 0 16 16">
                      <path d="M3 1h6l4 4v10H3zM9 1v4h4" />
                    </svg>
                    <bdi>{name}</bdi>
                    <span className="muted">{size(bytes)}</span>
                    <button
                      className="secondary"
                      aria-label={"Download " + name}
                      title={bytes > limit ? "Exceeds the 8 GiB transfer limit" : "Download " + name}
                      disabled={blocked || bytes > limit}
                      onClick={() => send({ ...target, action: "download", name })}
                    >
                      Download
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          !busy &&
          !error && (
            <div className="muted">
              {shared && exists === false
                ? "Your first upload creates the shared folder."
                : entries
                  ? "This folder is empty."
                  : "Refresh to load this folder."}
            </div>
          )
        )}
        <div className="muted">8 GiB per file · No overwrites · Hidden files and links are omitted</div>
      </section>
    </details>
  );
}
