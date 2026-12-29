import { useState } from "react";
import type { JetPackView, RegistryMessage } from "../src/protocol.ts";
import { JetsonDiagnostics } from "./hardware.tsx";
import { LocalTime } from "./local-time.tsx";
import { Chevron } from "./ui.tsx";

const labels = {
  "not-applicable": "No JetPack requirements",
  offline: "Not checked",
  compatible: "Compatible",
  incompatible: "Incompatible",
  unverified: "Unverified",
};
const tone = {
  offline: "muted",
  compatible: "succeeded",
  incompatible: "failed",
  unverified: "warning",
  "not-applicable": "muted",
};
const names: Record<string, string> = {
  target: "Target",
  cuda: "CUDA",
  tensorrt: "TensorRT",
  cudnn: "cuDNN",
  jetpack: "JetPack",
  l4t: "L4T",
};

function Releases({ report }: { report: JetPackView }) {
  const [all, showAll] = useState(false);
  const { candidates, matrix, device } = report;
  const filtered = !all && candidates.length > 0 && candidates.length < matrix.length;
  return (
    <details className="jp-releases">
      <summary>
        <Chevron />
        Release matrix · {candidates.length} of {matrix.length} match the shared requirements
      </summary>
      <div className="row">
        <span className="muted">NVIDIA release defaults · Actual installations can differ</span>
        {!!candidates.length && candidates.length < matrix.length && (
          <button className="link" onClick={() => showAll(!all)}>
            {all ? "Show matches" : "Show all releases"}
          </button>
        )}
      </div>
      <div className="jp-scroll" tabIndex={0} aria-label="JetPack release matrix">
        <table>
          <thead>
            <tr>
              {["JetPack", "L4T", "Ubuntu", "CUDA", "TensorRT", "cuDNN", "Profile"].map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(filtered ? candidates : matrix).toReversed().map((release) => {
              const matches = candidates.some((row) => row.l4t === release.l4t);
              const detected = device?.release?.l4t === release.l4t;
              return (
                <tr key={release.l4t} className={detected ? "jp-current" : ""}>
                  <th scope="row" title={release.source}>
                    {release.jetpack} {release.channel.toUpperCase()}
                    {detected && " · Device"}
                  </th>
                  <td>{release.l4t}</td>
                  <td>{release.ubuntu}</td>
                  <td>{release.components.cuda ?? "—"}</td>
                  <td>{release.components.tensorrt ?? "—"}</td>
                  <td>{release.components.cudnn ?? "—"}</td>
                  <td className={matches ? "succeeded" : "muted"}>{matches ? "Match" : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function JetPackCompatibility({
  report,
  connected,
  disabled,
  send,
}: {
  report: JetPackView;
  connected: boolean;
  disabled: boolean;
  send: (message: RegistryMessage) => void;
}) {
  const { device, status, via, checks, diagnostics, candidates } = report;
  const probe = (action: RegistryMessage["action"]) => send({ type: "registryAction", action });
  const summary = device
    ? [
        device.jetpack &&
          "JetPack " + device.jetpack + (device.release ? " " + device.release.channel.toUpperCase() : ""),
        device.l4t && "L4T " + device.l4t,
        device.inferred && "Inferred",
        device.architecture,
      ]
        .filter(Boolean)
        .join(" · ")
    : candidates.length + (candidates.length === 1 ? " matching release" : " matching releases");
  const label =
    via === "sample"
      ? "Simulated Orin Nano 8GB"
      : via === "local"
        ? "Workspace host"
        : via === "ssh"
          ? "SSH device"
          : "Offline profile";
  return (
    <details
      id="device-jetpack"
      className="dependency-panel jp-panel"
      open={status !== "compatible" || via !== "ssh"}
    >
      <summary>
        <Chevron />
        <strong>JetPack compatibility</strong>
        <span className="muted">
          {via === "sample" && "Sample · "}
          {summary}
        </span>
        <span role="status" className={"status " + tone[status]}>
          {labels[status]}
        </span>
      </summary>
      <section aria-label="JetPack compatibility">
        <div className="row">
          <div>
            <strong>{label}</strong>
            {device && <LocalTime className="muted" prefix=" · " value={device.capturedAt} />}
          </div>
          <div className="controls">
            {connected ? (
              <button disabled={disabled} className="secondary" onClick={() => probe("ssh")}>
                Check SSH device
              </button>
            ) : (
              <>
                <button disabled={disabled} className="secondary" onClick={() => probe("local")}>
                  Check workspace host
                </button>
                <button disabled={disabled} className="secondary" onClick={() => probe("sample")}>
                  Try Orin sample
                </button>
              </>
            )}
          </div>
        </div>
        {!!device && (
          <div className="muted">
            {[
              via !== "sample" && device.model,
              device.os,
              device.nominalMemoryMiB && device.nominalMemoryMiB + " MiB nominal",
              device.memoryMiB && device.memoryMiB + " MiB usable",
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        )}
        {via === "sample" && (
          <div className="notice">Preview only. Deployment requires a fresh check over SSH.</div>
        )}
        <JetsonDiagnostics probe={device?.jetson} />
        {diagnostics.length > 0 && (
          <div className={"notice " + tone[status]} role="status">
            {diagnostics.map((d, i) => (
              <div key={i}>{d}</div>
            ))}
          </div>
        )}
        {checks.length > 0 && (
          <ul className="jp-checks" aria-label="Project requirements">
            {checks.map((item, index) => (
              <li key={index}>
                <div>
                  <strong>{item.alias}</strong>
                  <span className="muted">
                    {" "}
                    · {item.environment} · {item.phase}
                  </span>
                  <div>
                    {item.phase !== "target" && (names[item.name] ?? item.name) + " "}
                    <code>{item.required}</code>
                  </div>
                </div>
                <div>
                  {(item.stock || item.observed) && (
                    <div>
                      Default <code>{item.stock ?? "—"}</code> · Observed <code>{item.observed ?? "—"}</code>
                    </div>
                  )}
                  <div className="muted">{item.message}</div>
                </div>
                <span className={"status " + tone[item.status]}>{labels[item.status]}</span>
              </li>
            ))}
          </ul>
        )}
        <Releases report={report} />
      </section>
    </details>
  );
}
