import type { ReactNode } from "react";
import type { FoundationView, ViewMessage, ViewState } from "../src/protocol.ts";

/** The target is always the host selection, even when a different row is being inspected. */
export function WorkspaceHeader({
  state,
  view,
  send,
  title,
  children,
}: {
  state: ViewState;
  view: FoundationView;
  send: (message: ViewMessage) => void;
  /** Name of a page other than the two main ones. */
  title?: string;
  children?: ReactNode;
}) {
  const explorer = state.discovery?.allowed && view.explorer;
  const compare = explorer && state.tab === "device";
  const ssh = state.discovery?.allowed && (view.delivery || explorer) ? state.ssh : undefined;
  const online = ssh && ssh.connected && ssh.host;
  const disabled = state.loading || !!state.discovery?.busy || !!view.explorer?.orchestration?.busy;
  const target = [view.alias ?? state.project, state.environment].filter(Boolean).join(" · ");
  return (
    <header className="workspace-header">
      <div className="row">
        <h1>{title ?? (compare ? "Compare Projects" : "Release Review")}</h1>
        <div className="controls">
          {explorer && (view.members.length > 1 || (!view.profile && state.environments.length > 1)) ? (
            <button
              className="link"
              title="Select Active Target"
              disabled={disabled}
              onClick={() => send({ type: "selectTarget" })}
            >
              Target · <strong title={state.project}>{target}</strong>
            </button>
          ) : (
            <span>
              Target · <strong title={state.project}>{target}</strong>
            </span>
          )}
          {explorer && title && (
            <button
              className="secondary"
              disabled={disabled}
              title="Inspect projects without changing the active target"
              onClick={() =>
                send({ type: "explorer", action: "select", key: explorer.selected, section: "project" })
              }
            >
              Compare Projects
            </button>
          )}
          {explorer && (
            <button
              className="secondary"
              disabled={disabled}
              title={
                compare
                  ? "Review the active target · " + target
                  : "Inspect projects without changing the active target"
              }
              onClick={() => send({ type: "explorer", action: compare ? "back" : "open" })}
            >
              {compare ? "Release Review" : "Compare Projects"}
            </button>
          )}
        </div>
      </div>
      <div className="row">
        <div className="controls muted workspace-context">
          {ssh &&
            (online ? (
              <span>
                SSH · <strong>{ssh.host}</strong>
                {explorer && explorer.architecture && " · " + explorer.architecture}
              </span>
            ) : (
              <span>
                SSH offline
                {ssh.host && (
                  <>
                    {" "}
                    · Last host · <code>{ssh.host}</code>
                  </>
                )}
              </span>
            ))}
          {view.device && <span>Logical target · {view.device}</span>}
          {view.workspace && <span>{view.workspace}</span>}
          {compare && view.profile && <span>Profile · {view.profile}</span>}
        </div>
        {children}
      </div>
    </header>
  );
}
