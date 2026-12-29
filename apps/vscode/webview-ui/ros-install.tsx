import type { RosInstallView, ViewMessage } from "../src/protocol.ts";
import { Chevron, fileSize } from "./ui.tsx";

export function RosInstallation({
  view,
  disabled,
  busy,
  send,
}: {
  view: RosInstallView;
  disabled: boolean;
  busy: boolean;
  send: (message: ViewMessage) => void;
}) {
  const { result, distribution, member, blocked, progress } = view;
  const error = view.error || result?.error;
  const digest = result?.status === "planned" && result.digest;
  const ready = result?.status === "ready";
  const label =
    progress ||
    (error
      ? "Blocked"
      : ready
        ? result.managed
          ? "Managed · Ready"
          : "Existing · Ready"
        : result
          ? digest
            ? "Review packages"
            : "Missing"
          : "Not checked");
  return (
    <details
      id="device-ros"
      className="dependency-panel system-packages"
      open={!!error || !!digest || busy || result?.status === "missing"}
    >
      <summary>
        <Chevron />
        <strong>ROS 2 · {distribution}</strong>
        <span className="muted">{member}</span>
        <span className={"status " + (ready ? "succeeded" : error ? "failed" : "planned")} role="status">
          {label}
        </span>
      </summary>
      <div className="controls">
        <code>/opt/ros/{distribution}</code>
        {busy ? (
          <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
            Cancel
          </button>
        ) : (
          <>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => send({ type: "rosInstall", action: "check" })}
            >
              Check ROS 2
            </button>
            {!ready && distribution === "jazzy" && (
              <button
                className="secondary"
                disabled={disabled}
                onClick={() => send({ type: "rosInstall", action: "plan" })}
              >
                Preview installation
              </button>
            )}
            {digest && (
              <button
                className="primary"
                disabled={disabled || !!blocked}
                onClick={() => send({ type: "rosInstall", action: "install", digest })}
              >
                Install ROS 2…
              </button>
            )}
          </>
        )}
      </div>
      {error && (
        <div className="blocked" role="alert">
          {error}
        </div>
      )}
      {!ready && blocked && <div className="muted">{blocked}</div>}
      {!ready && distribution === "jazzy" && (
        <div className="muted">
          Ubuntu 24.04 ARM64 · Root required. Preview contacts GitHub, ROS and Ubuntu repositories.
          Installation adds a shared underlay and private colcon tools without replacing system packages.
        </div>
      )}
      {distribution === "jazzy" && (
        <div className="muted">
          Python applications need PyYAML and NumPy in their own runtime. Declare them in each isolated
          environment. The installation check tests the shared ROS 2 bindings only.
        </div>
      )}
      {result?.packages && (
        <details>
          <summary>
            <Chevron /> {result.packages.length} packages · {fileSize(result.bytes!)} ·{" "}
            <code>{result.digest?.slice(0, 12)}</code>
          </summary>
          <ol className="build-commands">
            {result.packages.map((item) => (
              <li key={item}>
                <code>{item}</code>
              </li>
            ))}
          </ol>
        </details>
      )}
    </details>
  );
}
