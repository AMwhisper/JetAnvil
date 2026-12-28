import type { TaskName } from "@jetanvil/core";
import { useLayoutEffect, useRef } from "react";
import type { Preview, Scenario, Tab, ViewMessage, ViewState } from "../src/protocol.ts";
import { scenarioLabels } from "../src/protocol.ts";
import { Dependencies } from "./dependencies.tsx";
import { Foundation } from "./foundation.tsx";
import { DeviceInspector, DiscoveryControl, deviceLabel } from "./device.tsx";
import { Metrics, Timeline } from "./plan.tsx";
import { isActive, RunControl, RunInspector } from "./execution.tsx";
import { tasks } from "./ui.tsx";

type Send = (message: ViewMessage) => void;
type Props = { state: ViewState; send: Send };
const tabs: Record<Tab, string> = {
  plan: "Plan",
  device: "Device",
  dependencies: "Dependencies",
  configuration: "Configuration",
  execution: "Execution",
};

function sourceLabel({ source, preview }: ViewState) {
  switch (source.kind) {
    case "none":
      return "No inventory";
    case "simulation":
      return "Simulation";
    case "runner":
      return deviceLabel(source.deviceId, source.sshHost);
    case "imported":
      return preview?.device?.source === "simulated" ? "Imported simulation" : "Imported inventory";
  }
}

function Header({ state, send }: Props) {
  const { project, source, environment, environments, requested, available, preview } = state;
  const { model, inference, environment: config } = preview?.plan.configuration ?? {};
  const inspecting = state.tab === "device";
  const probing = !!state.discovery?.busy;
  const busy = isActive(state.execution) || probing;
  const hardware = config?.target.hardwareRef.replace(/^hw:nvidia:/, "");
  const showSource = () => send({ type: "source" });
  const title = requested.map((id) => tasks[id]).join(" + ") || "Workspace";
  return (
    <header>
      <div className="row">
        <div className="breadcrumb">
          <button
            onClick={() => send({ type: "openYaml", revision: state.revision })}
            disabled={busy}
            title="Open jetanvil.yaml"
          >
            <svg className="brand" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M1 6h9V4h13v6h-4a5 5 0 0 0-5 5v.5l5 2.5v2H5v-2l5-2.5V14H9C5 14 2 11 1 6Z" />
            </svg>
            {project || "jetanvil.yaml"}
          </button>
          {environment && (
            <>
              <span>/</span>
              {environments.length > 1 ? (
                <button
                  className="link"
                  disabled={busy}
                  title="Switch environment"
                  onClick={() => send({ type: "environment" })}
                >
                  {environment} ⌄
                </button>
              ) : (
                <span>{environment}</span>
              )}
            </>
          )}
        </div>
        <div className="controls">
          {source.kind === "simulation" && !inspecting && (
            <select
              disabled={busy}
              aria-label="Simulation scenario"
              value={source.scenario}
              onChange={(e) => send({ type: "scenario", scenario: e.currentTarget.value as Scenario })}
            >
              {Object.entries(scenarioLabels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <button disabled={busy} onClick={showSource} className="secondary">
            {source.kind === "none" ? "Select input" : "Change input"}
          </button>
          {!inspecting && (
            <button
              disabled={busy}
              aria-label="Refresh preview"
              title="Refresh preview"
              onClick={() => send({ type: "refresh" })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M14 2v4h-4M14 6a6 6 0 1 0 0 4" />
              </svg>
            </button>
          )}
        </div>
      </div>
      <div className="row heading">
        <h1>
          {inspecting ? "Device inspection" : title + (state.tab === "execution" ? " rehearsal" : " preview")}
        </h1>
        <span
          className={
            !inspecting &&
            (source.kind === "simulation" ||
              preview?.device?.source === "simulated" ||
              (source.kind === "runner" && source.deviceId === "orin-sample"))
              ? "badge warning"
              : "badge"
          }
        >
          {inspecting ? (state.ssh?.connected ? "SSH" : "Read-only") : sourceLabel(state)}
        </span>
        {state.dirty && <span className="warning">Unsaved changes</span>}
        <div className="task-actions">
          {!inspecting && available.length > 0 && (
            <select
              disabled={busy}
              aria-label="Preview task"
              value={requested.join("+")}
              onChange={(e) => send({ type: "tasks", tasks: e.currentTarget.value.split("+") as TaskName[] })}
            >
              {available.map((id) => (
                <option value={id} key={id}>
                  {tasks[id]}
                </option>
              ))}
              {available.includes("run") && available.includes("verify") && (
                <option value="run+verify">Run + Verify</option>
              )}
            </select>
          )}
          {(inspecting || probing) && !isActive(state.execution) ? (
            <DiscoveryControl state={state} send={send} />
          ) : (
            <RunControl state={state} send={send} />
          )}
        </div>
      </div>
      {config && (
        <div className="context">
          {[
            inspecting && "Project target",
            hardware === "jetson-orin-nano-series" ? "Orin Nano" : hardware,
            config.minMemoryMiB && "≥ " + config.minMemoryMiB / 1024 + " GiB",
            config.target.releaseRef.replace(/^release:nvidia:jetpack:/, "JetPack ").replace(/:ga$/, ""),
            model?.path,
            inference && ["TensorRT", inference.precision?.toUpperCase()].filter(Boolean).join(" "),
            inference && (inference.engine === "build" ? "Build on target" : "Use existing engine"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      )}
      {!inspecting && source.kind === "imported" && (
        <div className="context">
          Inventory · {source.label}
          {preview?.device?.deviceId && " · " + preview.device.deviceId}
        </div>
      )}
      {!inspecting && source.kind === "runner" && source.sshHost && (
        <div className="context">
          SSH host · <code>{source.sshHost}</code>
        </div>
      )}
      {!inspecting && !probing && (busy || state.canExecute || state.execution || state.executionHint) && (
        <div className="scope" id="local-scope">
          {!busy && !state.canExecute && state.executionHint
            ? state.executionHint
            : "Rehearsal uses local processes and simulated artifacts. No package installation or device inference."}
        </div>
      )}
    </header>
  );
}

function Configuration({
  preview,
  open,
  busy,
}: {
  preview: Preview;
  open: (path?: string) => void;
  busy: boolean;
}) {
  return (
    <>
      <div className="row toolbar">
        <span>Inheritance · {preview.lineage.join(" → ")}</span>
        <button className="link" disabled={busy} onClick={() => open()}>
          Open jetanvil.yaml ↗
        </button>
      </div>
      <div className="box">
        <div className="config-row labels">
          <span>Field</span>
          <span>Effective value</span>
          <span>Origin</span>
        </div>
        {preview.fields.map(({ path, value, origin, line }) => {
          const layer = origin?.startsWith("/environments/")
            ? origin.split("/")[2]
            : origin?.startsWith("/defaults/")
              ? "defaults"
              : "jetanvil.yaml";
          return (
            <div key={path} className="config-row">
              <code>{path.slice(1).replaceAll("/", ".")}</code>
              <code>{value}</code>
              {line && origin ? (
                <button className="link" disabled={busy} title={origin} onClick={() => open(path)}>
                  {layer} · line {line} ↗
                </button>
              ) : (
                <span className="muted">{origin ?? "Built-in default"}</span>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Navigation({ state, send }: Props) {
  const select = (tab: Tab) => send({ type: "tab", tab });
  return (
    <nav aria-label="Workspace views">
      {(Object.keys(tabs) as Tab[]).map((tab) => (
        <button key={tab} aria-current={state.tab === tab ? "page" : undefined} onClick={() => select(tab)}>
          {tabs[tab]}
          {tab === "device" && state.discovery?.busy && (
            <span className="activity running" aria-label="Inspecting devices" />
          )}
          {tab === "execution" && state.execution && (
            <span className={"activity " + state.execution.status} aria-label={state.execution.status} />
          )}
        </button>
      ))}
    </nav>
  );
}

function Inspector({ state, send, preview }: Props & { preview: Preview }) {
  const { plan } = preview;
  const select = (tab: Tab) => send({ type: "tab", tab });
  const open = (path?: string) => send({ type: "openYaml", revision: state.revision, path });
  return (
    <>
      {!plan.ok && (
        <section role="alert" className="notice blocked">
          <strong>{state.ssh?.deployment ? "Plan blocked at inspection" : "Plan blocked"}</strong>
          {state.ssh?.deployment && plan.diagnostics.some((d) => d.code === "engine") && (
            <p>
              This preview uses the original device inspection. See{" "}
              <button className="link" onClick={() => select("device")}>
                Remote deployment
              </button>{" "}
              for the compatibility check of the selected engine and application.
            </p>
          )}
          {plan.diagnostics.map((d, i) => (
            <div key={i}>
              {d.code === "engine" && (
                <div>
                  Release requires an engine compatible with the model, precision and target. This environment
                  cannot build one.
                </div>
              )}
              <code>{d.code}</code> · {d.message}
            </div>
          ))}
        </section>
      )}
      {state.tab === "execution" ? (
        <RunInspector state={state} send={send} />
      ) : state.tab === "configuration" ? (
        <Configuration
          preview={preview}
          open={open}
          busy={isActive(state.execution) || !!state.discovery?.busy}
        />
      ) : (
        <>
          {plan.resolution?.ok && (
            <Metrics resolution={plan.resolution} select={state.tab === "plan" ? select : undefined} />
          )}
          {state.tab === "plan" ? (
            <Timeline plan={plan} select={select} />
          ) : (
            <Dependencies preview={preview} />
          )}
        </>
      )}
    </>
  );
}

export function Workspace({ state, send }: Props) {
  return state.foundation ? (
    <Foundation state={state} view={state.foundation} send={send} />
  ) : (
    <LegacyWorkspace state={state} send={send} />
  );
}

function LegacyWorkspace({ state, send }: Props) {
  const { loading, preview, error, issues, revision } = state;
  // DeviceInspector remounts for each operation. Keep the selected clip here so
  // progress, tab switches and temporarily hidden deployments preserve the user's scroll.
  const lastVideo = useRef<string | undefined>(undefined);
  const hasDeployment = !!state.ssh?.deployment;
  const video = state.ssh?.deployment?.video?.sha256;
  useLayoutEffect(() => {
    if (!hasDeployment || video === lastVideo.current) return;
    lastVideo.current = video;
    if (!video || state.tab !== "device") return;
    const steps = document.querySelector(".deployment-steps");
    const frame = document.querySelector(".video-monitor :is(.detection-frame, .live-placeholder)");
    if (!steps || !frame) return;
    if (
      steps.getBoundingClientRect().top < -1 ||
      frame.getBoundingClientRect().bottom > window.innerHeight + 1
    )
      steps.scrollIntoView({ block: "start" });
  }, [hasDeployment, video, state.tab]);

  return (
    <main>
      <Header state={state} send={send} />
      {!loading && !!state.environment && <Navigation state={state} send={send} />}
      {loading ? (
        <div role="status" className="notice">
          Preparing task plan…
        </div>
      ) : error || issues?.length ? (
        <section role="alert" className="notice blocked">
          {error && <div>{error}</div>}
          {issues?.map((issue, i) => (
            <div key={i}>
              {issue.line ? "Line " + issue.line + " · " : ""}
              {issue.message}
            </div>
          ))}
          <button className="link" onClick={() => send({ type: "openYaml", revision })}>
            View jetanvil.yaml ↗
          </button>
        </section>
      ) : (
        preview &&
        state.tab !== "device" && <Inspector key={revision} preview={preview} state={state} send={send} />
      )}
      {!loading && !!state.environment && state.tab === "device" && (
        <DeviceInspector key={revision} state={state} send={send} />
      )}
      {!loading && state.tab !== "device" && state.source.kind === "none" && state.available.length > 0 && (
        <div className="notice">
          <strong>Select a device input</strong>
          <p>
            Inspect a device, choose a simulation or import an inventory to preview tasks beyond Configure.
          </p>
          <div className="controls">
            <button
              className="primary"
              disabled={isActive(state.execution) || !!state.discovery?.busy}
              onClick={() => send({ type: "discover" })}
            >
              Discover devices
            </button>
            <button
              className="secondary"
              disabled={isActive(state.execution) || !!state.discovery?.busy}
              onClick={() => send({ type: "source" })}
            >
              Select input
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
