import type { RosView } from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

/** Static graph information is available before a connection. Only the host resolves a provider release. */
export function RosWorkspace({ ros }: { ros: RosView }) {
  const { workspace, provider, releaseId, overlay, enabled } = ros;
  return (
    <section aria-labelledby="ros-title">
      <div className="row device-section">
        <h2 id="ros-title">{workspace || ros.issue ? "ROS 2 workspace" : "ROS 2 client"}</h2>
        {workspace && (
          <span className="muted">
            {workspace.packages.length} packages · {workspace.source}
          </span>
        )}
      </div>
      <div className="box ros-workspace">
        {workspace && (
          <div className="ros-packages">
            <strong>Package build order</strong>
            <ol aria-label="Package build order">
              {workspace.packages.map((pkg) => (
                <li key={pkg.name}>
                  <details>
                    <summary>
                      <Chevron /> <code>{pkg.name}</code>
                      <span className="muted">{pkg.buildType}</span>
                      {!!pkg.dependencies.length && <span>After {pkg.dependencies.join(", ")}</span>}
                    </summary>
                    <div>
                      Source · <code>{pkg.path}</code>
                    </div>
                    <div>External dependencies · {pkg.external.join(", ") || "None declared"}</div>
                  </details>
                </li>
              ))}
            </ol>
          </div>
        )}
        {ros.issue && (
          <div role="alert" className="warning">
            {ros.issue}
          </div>
        )}
        {enabled ? (
          <dl className="build-settings">
            <div>
              <dt>Underlay</dt>
              <dd>
                <code>/opt/ros/{ros.distribution}</code>
              </dd>
            </div>
            <div>
              <dt>Domain ID</dt>
              <dd>{ros.domainId}</dd>
            </div>
            {overlay && (
              <div>
                <dt>Release overlay</dt>
                <dd>
                  <code>{overlay}/</code>
                </dd>
              </div>
            )}
            {provider && (
              <div>
                <dt>Workspace provider</dt>
                <dd>
                  {provider} ·{" "}
                  {releaseId ? <code title={releaseId}>{releaseId.slice(0, 12)}</code> : "Not verified"}
                </dd>
              </div>
            )}
            {!provider && !overlay && (
              <div>
                <dt>Environment</dt>
                <dd>System only</dd>
              </div>
            )}
          </dl>
        ) : (
          <div className="muted">
            Runtime inactive. Configure runtime.ros2 or a local colcon build to enable ROS 2.
          </div>
        )}
        {ros.blocked && (
          <div role="alert" className="warning">
            {ros.blocked}
          </div>
        )}
      </div>
      {enabled && (
        <div className="scope">
          Launches use verified release paths. Running sessions keep their original environment.
        </div>
      )}
    </section>
  );
}
