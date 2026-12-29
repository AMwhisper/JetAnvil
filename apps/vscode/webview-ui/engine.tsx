import type { EngineView, ViewMessage } from "../src/protocol.ts";
import { Console } from "./execution.tsx";
import { Chevron, Field, fileSize } from "./ui.tsx";

type Props = {
  engine: EngineView;
  explicitFp16: boolean;
  host: string;
  busy: boolean;
  send: (message: ViewMessage) => void;
};

type Job = NonNullable<EngineView["job"]>;

const operations = { build: "Build", reuse: "Reuse", verify: "Digest check" };
const statuses = { running: "Running", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled" };

function EngineResult({ result }: { result: NonNullable<Job["result"]> }) {
  return (
    <div className="engine-result">
      <div className="row">
        <strong>{result.mode === "simulation" ? "Simulated result" : "Engine file"}</strong>
        <span>{fileSize(result.size)}</span>
        {result.cached && <span className="badge">Cache hit</span>}
        <span className="succeeded">SHA-256 verified</span>
      </div>
      <code className="ssh-path">{result.path}</code>
      <details>
        <summary className="muted">
          <Chevron />
          Engine details
        </summary>
        <dl>
          <Field label="SHA-256">
            <code className="digest">{result.sha256}</code>
          </Field>
          <Field label="Fingerprint">
            <code className="digest">{result.fingerprint}</code>
          </Field>
        </dl>
      </details>
    </div>
  );
}

export function RemoteEngine({ engine, explicitFp16, host, busy, send }: Props) {
  const { actions, mode, sourceEnvironment, hint, job } = engine;
  const simulated = mode === "simulation";
  const running = job?.status === "running";
  const buttons = {
    build: simulated ? "Simulate build" : "Build FP16 engine",
    reuse: "Reuse engine",
    verify: "Verify digest",
  };
  const descriptions = {
    build: simulated ? (
      "Create a placeholder engine without running TensorRT."
    ) : explicitFp16 ? (
      <>
        Check explicit FP16 in the synced ONNX model, then build with <code>trtexec --skipInference</code>.
      </>
    ) : (
      <>
        Compile the synced ONNX model with <code>trtexec --fp16 --skipInference</code>.
      </>
    ),
    reuse: (
      <>
        Copy and verify the engine from <code>{sourceEnvironment ?? "the build environment"}</code> on this
        host without recompiling. Deployment uses that environment’s application.
      </>
    ),
    verify: "Check the uploaded engine’s SHA-256 only. A match does not confirm runtime compatibility.",
  };
  return (
    <section className="remote-engine" aria-labelledby="remote-engine">
      <div className="row device-section">
        <h2 id="remote-engine">Remote engine</h2>
        <span className={simulated ? "badge warning" : "badge"}>{simulated ? "Simulation" : "Native"}</span>
        {job && (
          <span className={"status " + job.status} role="status">
            {operations[job.operation]} · {statuses[job.status]}
          </span>
        )}
        {running && (
          <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
            Cancel
          </button>
        )}
      </div>
      <div className="box engine-panel">
        {hint && <div className="muted">{hint}</div>}
        {!hint && !actions.length && !job && <div className="muted">No engine actions available.</div>}
        {job?.operation === "verify" && !actions.includes("verify") && (
          <div className="muted">{descriptions.verify}</div>
        )}
        {actions.map((operation) => (
          <div className="row engine-action" key={operation}>
            <span>{descriptions[operation]}</span>
            <button
              className={operation === "verify" ? "secondary" : "primary"}
              disabled={busy || running}
              aria-describedby="engine-scope"
              onClick={() => send({ type: "engineTask", operation })}
            >
              {buttons[operation]}
            </button>
          </div>
        ))}
        {job?.error && (
          <div className="blocked" role="alert">
            {job.error}
          </div>
        )}
        {job?.status === "succeeded" && job.result && <EngineResult result={job.result} />}
      </div>
      <div className="scope" id="engine-scope">
        {simulated ? (
          <>
            Simulation uses files on <code>{host}</code>. Simulated engines cannot run inference. The Runner
            generates sample results.
          </>
        ) : (
          <>
            Use only trusted files on <code>{host}</code>. Engine preparation does not run inference.
          </>
        )}
      </div>
      {job && <Console job={job} label="Engine" send={send} />}
    </section>
  );
}
