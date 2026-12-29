import type { DebugpyView } from "../src/protocol.ts";

export function needsDebugpy(view?: DebugpyView) {
  return (
    view?.status === "missing" ||
    view?.status === "damaged" ||
    (view?.status === "error" && view.retryInstall)
  );
}

function description(view: DebugpyView) {
  switch (view.status) {
    case "ready":
      return view.provider === "private" ? "Ready · Private debugpy 1.8.20" : "Ready · Python interpreter";
    case "checking":
      return "Checking the remote Python interpreter…";
    case "installing":
      return "Installing and verifying debugpy 1.8.20…";
    case "missing":
      return "Missing. Only Debug in VS Code needs this adapter.";
    case "damaged":
      return "The private wheel failed verification. Reinstall it to debug.";
    case "environment-missing":
      return "Prepare the project’s Python environment, then check again.";
    case "error":
      return view.error;
  }
}

export function DebugpyControls({
  view,
  disabled,
  request,
}: {
  view?: DebugpyView;
  disabled: boolean;
  request: (action: "installDebugpy" | "checkDebugpy") => void;
}) {
  if (!view) return null;
  const busy = view.status === "checking" || view.status === "installing";
  const warning = view.status === "error" || view.status === "damaged";
  return (
    <div className="row project-route">
      <div>
        <strong>Python debugger · debugpy</strong>{" "}
        <span className={warning ? "warning" : view.status === "ready" ? "succeeded" : "muted"} role="status">
          {description(view)}
        </span>
      </div>
      {!busy && (
        <div className="controls">
          {needsDebugpy(view) && (
            <button className="primary" disabled={disabled} onClick={() => request("installDebugpy")}>
              {view.status === "damaged" ? "Reinstall debugpy" : "Install debugpy"}
            </button>
          )}
          <button className="secondary" disabled={disabled} onClick={() => request("checkDebugpy")}>
            Check again
          </button>
        </div>
      )}
    </div>
  );
}
