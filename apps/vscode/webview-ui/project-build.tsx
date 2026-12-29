import { useLayoutEffect, useRef, useState } from "react";
import type { ProjectBuildView as Build, ViewMessage, ViewState } from "../src/protocol.ts";
import { Chevron, fileSize } from "./ui.tsx";

const phases = {
  ready: ["Ready to build", "planned"],
  building: ["Building…", "running"],
  built: ["Build succeeded", "succeeded"],
  failed: ["Build failed", "failed"],
  unsupported: ["Unsupported build", "warning"],
} as const;

export function buildBlocker(build?: Build) {
  if (!build || build.status === "built" || build.status === "unsupported") return;
  if (build.status === "building") return "Wait for the build to finish before previewing changes.";
  if (build.status === "failed") return "Resolve the build error and rebuild before previewing changes.";
  return "Build this project before previewing changes.";
}

// Show argument boundaries, including spaces and empty strings. The page never supplies a command.
function displayArgument(value: string) {
  return /^[a-zA-Z0-9_./:@,+%=-]+$/.test(value) ? value : JSON.stringify(value);
}

function BuildLog({ lines, send }: { lines: string[]; send: (message: ViewMessage) => void }) {
  const [expanded, setExpanded] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const text = lines.join("\n");
  useLayoutEffect(() => {
    const node = viewport.current;
    if (expanded && node && follow.current) node.scrollTop = node.scrollHeight;
  }, [text, expanded]);
  return (
    <div className="build-log">
      <div className="row">
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Chevron /> Build log
        </button>
        <div className="controls">
          <span className="muted">Recent output</span>
          <button className="link" onClick={() => send({ type: "showLogs" })}>
            Open Output ↗
          </button>
        </div>
      </div>
      <div
        hidden={!expanded}
        className="log-tail"
        role="log"
        aria-label="Build log"
        ref={viewport}
        tabIndex={0}
        onScroll={({ currentTarget: node }) => {
          follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 12;
        }}
      >
        {text || "Waiting for build output…"}
      </div>
    </div>
  );
}

function BuildResult({ artifacts, fingerprint }: Build) {
  return (
    <div className="build-result">
      <div className="row">
        <strong>Build artifacts · {artifacts?.length ?? 0}</strong>
        {fingerprint && (
          <details className="project-identity">
            <summary>
              <Chevron /> Fingerprint <code>{fingerprint.slice(0, 12)}</code>
            </summary>
            <code className="digest">{fingerprint}</code>
          </details>
        )}
      </div>
      {!!artifacts?.length && (
        <ul className="foundation-files" aria-label="Build artifacts">
          {artifacts.map(({ path, size, sha256 }) => (
            <li key={path}>
              <details>
                <summary title="Show SHA-256">
                  <Chevron /> <code>{path}</code>
                </summary>
                <span className="muted">SHA-256 </span>
                <code className="digest">{sha256}</code>
              </details>
              <span>{fileSize(size)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ProjectBuild({
  build,
  state,
  send,
}: {
  build: Build;
  state: ViewState;
  send: (message: ViewMessage) => void;
}) {
  if (!state.discovery?.allowed) return null;
  const { system, location, host, source, directory, commands, outputs } = build;
  const { busy } = state.discovery;
  const status = busy === "build" ? "building" : build.status;
  // The host publishes the busy flag before checking the saved project and clearing the previous run.
  const log = status === "building" && build.status !== "building" ? [] : build.log;
  const [label, tone] = phases[status];
  const supported = status !== "unsupported";
  const systemName =
    system === "cmake" ? "CMake" : system === "python" ? "Python" : system === "custom" ? "Custom" : system;
  return (
    <section aria-labelledby="project-build-title">
      <div className="row device-section">
        <h2 id="project-build-title">Project build</h2>
        <span className="badge planned">{systemName}</span>
        <span className={"status " + tone} role="status">
          {label}
        </span>
      </div>
      <div className="box project-build">
        <div className="row project-route">
          <dl className="build-settings">
            <div>
              <dt>{location === "local" ? "Extension host" : "Build location"}</dt>
              <dd>
                <code>{location === "local" ? host : location}</code>
              </dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>
                <code>{source}</code>
              </dd>
            </div>
            {supported && (
              <div>
                <dt>Artifact folder in release</dt>
                <dd>
                  <code>{directory}</code>
                </dd>
              </div>
            )}
          </dl>
          {status === "building" ? (
            <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
              Cancel build
            </button>
          ) : (
            supported && (
              <button
                className={status === "built" ? "secondary" : "primary"}
                aria-describedby="build-scope"
                disabled={!!busy || state.dirty || !commands.length}
                onClick={() => send({ type: "projectBuild" })}
              >
                Build Project
              </button>
            )
          )}
        </div>
        {supported && commands.length > 0 && (
          <ol className="build-commands" aria-label="Build commands">
            {commands.map((args, index) => (
              <li key={index}>
                <code>{args.map(displayArgument).join(" ")}</code>
              </li>
            ))}
          </ol>
        )}
        {supported && commands.length > 0 && status !== "built" && (
          <div className="build-outputs">
            <span className="muted">
              Expected outputs in <code>{system === "custom" ? "JETANVIL_OUTPUT_DIR" : "@OUTPUT@"}</code>
            </span>
            {outputs?.length ? (
              outputs.map((path) => <code key={path}>{path}</code>)
            ) : (
              <span>{system === "colcon" ? "Merged ROS 2 install" : "All generated files"}</span>
            )}
          </div>
        )}
        {supported && (status === "building" || log.length > 0) && <BuildLog lines={log} send={send} />}
        {status === "built" && <BuildResult {...build} />}
        {build.error && status !== "building" && (
          <div className={supported ? "blocked" : "warning"} role="alert">
            {build.error}
          </div>
        )}
        {supported && state.dirty && <div className="warning">Save jetanvil.yaml before building.</div>}
      </div>
      <div id="build-scope" className="scope">
        {supported
          ? "Builds run locally on the VS Code extension host after confirmation. Cross-compiling native code requires a toolchain for the device."
          : "Source-only preview available. Deployment excludes build artifacts."}
      </div>
    </section>
  );
}
