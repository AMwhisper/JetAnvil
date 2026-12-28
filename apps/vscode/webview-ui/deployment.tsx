import type { DeploymentOperation, DeploymentView, ViewMessage } from "../src/protocol.ts";
import { Console } from "./execution.tsx";
import { Chevron, Field } from "./ui.tsx";

type Props = {
  deployment: DeploymentView;
  environment: string;
  host: string;
  busy: boolean;
  send: (message: ViewMessage) => void;
};

type Job = NonNullable<DeploymentView["job"]>;
const order: DeploymentOperation[] = ["check", "deploy", "run", "verify"];
const labels = {
  check: "Check compatibility",
  deploy: "Deploy application",
  run: "Run inference",
  verify: "Verify result",
};
const sources = { build: "Built engine", reuse: "Reused engine", verify: "Uploaded engine" };
const statuses = { running: "Running", succeeded: "Succeeded", failed: "Failed", canceled: "Canceled" };
const stepLabels = { ...statuses, succeeded: "Completed", waiting: "Waiting", planned: "Ready" };

function Inputs({ deployment, environment }: Pick<Props, "deployment" | "environment">) {
  const { source, sourceEnvironment, engineSha256, applicationSha256, fingerprint } = deployment;
  if (!source) return null;
  const origin = source === "reuse" ? sourceEnvironment : environment;
  return (
    <div className="row deployment-inputs">
      <div>
        <strong>{sources[source]}</strong>
        {" · "}Application from <code>{origin ?? "the parent environment"}</code>
      </div>
      {(engineSha256 || applicationSha256 || fingerprint) && (
        <details>
          <summary className="muted">
            <Chevron />
            Deployment details
          </summary>
          <dl>
            {engineSha256 && (
              <Field label="Engine SHA-256">
                <code className="digest">{engineSha256}</code>
              </Field>
            )}
            {applicationSha256 && (
              <Field label="App SHA-256">
                <code className="digest">{applicationSha256}</code>
              </Field>
            )}
            {fingerprint && (
              <Field label="Fingerprint">
                <code className="digest">{fingerprint}</code>
              </Field>
            )}
          </dl>
        </details>
      )}
    </div>
  );
}

function InferenceResult({ result }: { result: NonNullable<Job["result"]> }) {
  const { summary, resultSha256, runId, mode, operation } = result;
  if (!summary || !resultSha256 || !runId || (operation !== "run" && operation !== "verify")) return null;
  const verified = operation === "verify";
  return (
    <div className="inference-result">
      <div className="row">
        <strong>{mode === "simulation" ? "Simulated inference" : "Inference result"}</strong>
        <span className={verified ? "status succeeded" : "status muted"} role="status">
          {verified ? "Result verified" : "Awaiting verification"}
        </span>
      </div>
      <dl className="device-facts">
        <div>
          <dt>Input</dt>
          <dd>{summary.frames} synthetic frame</dd>
        </div>
        <div>
          <dt>Detections</dt>
          <dd>{summary.detections}</dd>
        </div>
        <div>
          <dt>Latency</dt>
          <dd>{summary.latencyMs} ms</dd>
        </div>
        <div>
          <dt>Max score</dt>
          <dd>{summary.maxScore}</dd>
        </div>
      </dl>
      <dl>
        <Field label="Run ID">
          <code className="digest">{runId}</code>
        </Field>
        <Field label="Result SHA-256">
          <code className="digest">{resultSha256}</code>
        </Field>
      </dl>
    </div>
  );
}

export function RemoteDeployment({ deployment, host, environment, busy, send }: Props) {
  const { actions, completed, hint, mode, job } = deployment;
  const simulated = mode === "simulation";
  const running = job?.status === "running";
  const result =
    job?.status === "succeeded" && job.result?.operation === job.operation && job.result.mode === mode
      ? job.result
      : undefined;
  const next = running
    ? job.operation
    : order.find((operation) => actions.includes(operation) && !completed.includes(operation));
  return (
    <section className="deployment" aria-labelledby="remote-deployment">
      <div className="row device-section">
        <h2 id="remote-deployment">Remote deployment</h2>
        <span className={simulated ? "badge warning" : "badge"}>{simulated ? "Simulation" : "Native"}</span>
        {job && (
          <span className={"status " + job.status} role="status">
            {labels[job.operation]} · {statuses[job.status]}
            {result?.cached && result.operation !== "verify" && " · Cache hit"}
          </span>
        )}
        {running && (
          <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
            Cancel
          </button>
        )}
      </div>
      <div className="box deployment-panel">
        <Inputs deployment={deployment} environment={environment} />
        <div id="deployment-scope" className="scope">
          {simulated ? (
            <>
              Simulation writes files on <code>{host}</code> and never executes the uploaded application. The
              compatibility check and single-frame inference are simulated.
            </>
          ) : (
            <>
              Use only trusted files. JetAnvil asks for confirmation before each check and run on{" "}
              <code>{host}</code>. The application loads the engine to check YOLOv8 tensor shapes. A matching
              digest alone is insufficient. Inference uses one synthetic frame.
            </>
          )}
        </div>
        {hint && <div className="muted deployment-hint">{hint}</div>}
        <ol aria-label="Deployment steps" className="deployment-steps">
          {order.map((operation, i) => {
            const available = actions.includes(operation);
            const done = completed.includes(operation);
            const active = next === operation;
            const state =
              job?.operation === operation && job.status !== "succeeded"
                ? job.status
                : done
                  ? "succeeded"
                  : available
                    ? "planned"
                    : "waiting";
            return (
              <li key={operation}>
                <button
                  disabled={!available || busy || running}
                  aria-current={active ? "step" : undefined}
                  aria-describedby="deployment-scope"
                  title={
                    done && available && operation !== "verify"
                      ? "Repeat this step and reset later steps"
                      : undefined
                  }
                  onClick={() => send({ type: "deploymentTask", operation })}
                >
                  <span className={"step-index " + state} aria-hidden="true">
                    {state === "succeeded" ? (
                      <svg viewBox="0 0 16 16">
                        <path d="m3.5 8 3 3 6-6" />
                      </svg>
                    ) : (
                      i + 1
                    )}
                  </span>
                  <span>{labels[operation]}</span>
                  <small className={state}>{stepLabels[state]}</small>
                </button>
              </li>
            );
          })}
        </ol>
        {job?.error && (
          <div className="blocked deployment-error" role="alert">
            {job.error}
          </div>
        )}
        {result && <InferenceResult result={result} />}
      </div>
      {job && <Console key={job.operation} label="Deployment" job={job} send={send} />}
    </section>
  );
}
