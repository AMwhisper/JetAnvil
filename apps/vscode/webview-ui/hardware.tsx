import type { DeviceReport } from "../src/protocol.ts";
import { Chevron, Field } from "./ui.tsx";

const tracking = {
  children: "Kernel child lists",
  "proc-stat": "/proc stat fallback",
  unavailable: "Unavailable",
};
const runtime = {
  session: "XDG_RUNTIME_DIR set",
  discovered: "systemd socket found",
  missing: "Missing",
};

/** Observed host features are independent of a project's release match. */
export function JetsonDiagnostics({ probe }: { probe: DeviceReport["jetson"] }) {
  if (!probe) return null;
  const { kernel, ubuntu, processTracking, userRuntime, tool } = probe;
  const explicit = tool?.precisionMode === "explicit-fp16";
  return (
    <section aria-label="Jetson diagnostics">
      <div className="row device-section">
        <strong>Jetson diagnostics</strong>
        <span className="muted">{ubuntu === "unknown" ? "Ubuntu release unknown" : "Ubuntu " + ubuntu}</span>
      </div>
      <dl className="box device-facts">
        <div>
          <dt>Kernel</dt>
          <dd>{kernel}</dd>
        </div>
        <div>
          <dt>Process tracking</dt>
          <dd className={processTracking === "unavailable" ? "warning" : undefined}>
            {tracking[processTracking]}
          </dd>
        </div>
        <div>
          <dt>User runtime</dt>
          <dd className={userRuntime === "missing" ? "warning" : undefined}>{runtime[userRuntime]}</dd>
        </div>
        <div>
          <dt>TensorRT builder</dt>
          <dd className={tool ? undefined : "warning"}>{tool?.version ?? "Unverified"}</dd>
        </div>
      </dl>
      {processTracking === "unavailable" && (
        <p className="warning">Check access to /proc before starting managed processes.</p>
      )}
      {userRuntime === "missing" && (
        <p className="warning">Check the systemd user session before managing background services.</p>
      )}
      {tool ? (
        <details className="ssh-folder">
          <summary>
            <Chevron /> <code>{tool.path}</code> · {explicit ? "Explicit FP16 in ONNX" : "FP16 via --fp16"}
          </summary>
          <p>
            {explicit
              ? "The YOLOv8 build checks for FP16 convolution or matrix multiplication and FP32 input and output before running trtexec."
              : "JetAnvil passes --fp16 to trtexec when building the engine."}
          </p>
          <dl>
            <Field label="Tool SHA-256">
              <code className="digest">{tool.sha256}</code>
            </Field>
          </dl>
        </details>
      ) : (
        <p className="warning">
          Check the trtexec executable and matching TensorRT runtime and ONNX parser packages. TensorRT 11
          builds also require matching Python bindings.
        </p>
      )}
    </section>
  );
}
