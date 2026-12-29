import type { AptMessage, AptView } from "../src/protocol.ts";
import { Chevron } from "./ui.tsx";

const labels = {
  empty: "No device requirements",
  unchecked: "Not checked",
  checking: "Checking…",
  installing: "Installing…",
  ready: "Ready",
  missing: "Missing packages",
  blocked: "Blocked",
  error: "Check failed",
};
const states = {
  installed: "Installed",
  missing: "Missing",
  unavailable: "Unavailable",
  conflict: "Version conflict",
  held: "Held",
};

export function SystemPackages({
  apt,
  connected,
  disabled,
  send,
}: {
  apt: AptView;
  connected: boolean;
  disabled: boolean;
  send: (message: AptMessage) => void;
}) {
  const { status, plan, installed } = apt;
  const pending = status === "installing" || status === "checking";
  const blocked = !!apt.installBlocked || status === "blocked" || status === "error";
  const declarations = Map.groupBy(
    apt.declarations.filter((d) => d.phase !== "build" || d.targetBuild),
    (d) => d.name,
  );
  const build = apt.declarations.filter((d) => d.phase === "build" && !d.targetBuild);
  const results = new Map(plan?.packages.map((p) => [p.name, p]));
  const additions = plan?.install.length ? plan.install : installed;
  return (
    <details
      id="device-packages"
      className="dependency-panel system-packages"
      open={blocked || status === "missing" || status === "installing"}
    >
      <summary>
        <Chevron />
        <strong>System packages</strong>
        <span className="muted">APT · {declarations.size} declared</span>
        <span
          className={
            "status " +
            (blocked ? "failed" : status === "ready" ? "succeeded" : pending ? "running" : "muted")
          }
          role="status"
        >
          {apt.installBlocked ? "Read-only" : labels[status]}
        </span>
      </summary>
      <section aria-label="Shared APT dependencies">
        <div className="row">
          <span className="muted">Shared across active projects{plan && " · " + plan.architecture}</span>
          <div className="controls">
            {!!declarations.size && !(status === "blocked" && !plan) && (
              <button
                className="secondary"
                disabled={!connected || disabled || pending}
                onClick={() => send({ type: "aptAction", action: "check" })}
              >
                Check packages
              </button>
            )}
            {status === "missing" && plan && !apt.installBlocked && (
              <button
                className="primary"
                disabled={!connected || disabled}
                onClick={() => send({ type: "aptAction", action: "install", digest: plan.digest })}
              >
                Install missing ({plan.install.length})…
              </button>
            )}
          </div>
        </div>
        {!declarations.size && (
          <span className="muted">
            Declare <code>kind: apt</code> in deploy, run or verify dependencies in jetanvil.yaml.
          </span>
        )}
        {!!declarations.size && !connected && (
          <span className="muted">Connect via SSH to check installed versions and candidates.</span>
        )}
        {(apt.error || apt.installBlocked) && (
          <div role="alert" className="notice blocked">
            {apt.error ?? apt.installBlocked}
          </div>
        )}
        {!!declarations.size && (
          <ul className="apt-list">
            {[...declarations].map(([name, owners]) => {
              const item = results.get(name);
              return (
                <li key={name}>
                  <div>
                    <code>{name}</code>
                    {owners.map((owner, index) => (
                      <div className="muted" key={index}>
                        {owner.owner} · {owner.phase} · {owner.version ?? "any version"}
                        {!owner.allowChanges && " · Read-only"}
                      </div>
                    ))}
                  </div>
                  {item && (
                    <>
                      <div className="apt-versions">
                        <span>
                          Installed <code>{item.installed ?? "—"}</code>
                        </span>
                        <span>
                          Candidate <code>{item.candidate ?? "—"}</code>
                        </span>
                      </div>
                      <span
                        className={
                          "status " +
                          (item.status === "installed"
                            ? "succeeded"
                            : item.status === "missing"
                              ? "planned"
                              : "failed")
                        }
                      >
                        {states[item.status]}
                      </span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!!additions?.length && (
          <details open={!installed}>
            <summary>
              <Chevron />
              {installed ? "Installed and verified" : "Proposed installation"} · {additions.length}
            </summary>
            <ul className="apt-pins">
              {additions.map((p) => (
                <li key={p.name}>
                  <code>
                    {p.name}={p.version}
                  </code>
                  {!declarations.has(p.name) && <span className="muted"> · Indirect dependency</span>}
                </li>
              ))}
            </ul>
            {!installed && (
              <div className="muted">
                New packages only. APT uses the device’s configured repositories. Package scripts can run as
                root.
              </div>
            )}
          </details>
        )}
        {!!build.length && (
          <details>
            <summary>
              <Chevron />
              Build host only · {build.length}
            </summary>
            {build.map((d, i) => (
              <div key={i}>
                <code>{d.name}</code> · {d.version ?? "any version"} · {d.owner}
              </div>
            ))}
            <div className="muted">Prepare these dependencies on the extension host.</div>
          </details>
        )}
      </section>
    </details>
  );
}
