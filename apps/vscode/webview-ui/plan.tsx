import type { LifecyclePlan, Plan, TaskStep } from "@jetanvil/core";
import type { Tab } from "../src/protocol.ts";
import { bytes, Chevron, Field, Marker, taskName } from "./ui.tsx";

type Select = (tab: Tab) => void;

export function Metrics({ resolution, select }: { resolution: Plan; select?: Select }) {
  return (
    <div className="metrics">
      <span>
        New <b>{resolution.install.length}</b>
      </span>
      <span>
        Reuse <b>{resolution.reuse.length}</b>
      </span>
      <span>
        Download <b>{bytes(resolution.cost.downloadBytes)}</b>
      </span>
      <span>
        Disk space <b>{bytes(resolution.cost.installedSizeBytes)}</b>
      </span>
      {select && (
        <button className="link" onClick={() => select("dependencies")}>
          Inspect dependencies ›
        </button>
      )}
    </div>
  );
}

const reasons: Record<TaskStep["reason"], string> = {
  configure: "Resolve target and inherited settings",
  install: "Add missing packages",
  installed: "All required packages are present",
  "resolution-failed": "Dependency resolution failed",
  "missing-input": "Missing required inputs",
  "dependency-blocked": "A prerequisite is blocked",
  "no-receipt": "No matching successful run",
  "inputs-changed": "Input fingerprint changed",
  "output-missing": "Missing output digest",
  "output-changed": "Output digest changed",
  "engine-rejected": "Engine compatibility unconfirmed",
  "verified-output": "Fingerprint and output digest match",
  "awaiting-build": "Waiting for the new engine digest",
  "explicit-request": "Explicit request, always included",
};

function StepInfo({ plan, step, select }: { plan: LifecyclePlan; step: TaskStep; select: Select }) {
  const { model, inference } = plan.configuration;
  const solution = plan.resolution?.ok ? plan.resolution : undefined;
  const builder = solution?.capabilities.find(
    (c) => c.phase === "build" && c.capability === "tensorrt.engine.build",
  );
  return (
    <div className="detail">
      <dl>
        {step.dependsOn.length > 0 && (
          <Field label="Depends on">{step.dependsOn.map(taskName).join(", ")}</Field>
        )}
        {step.id === "configure" && (
          <Field label="Configuration">
            <button className="link" onClick={() => select("configuration")}>
              Inspect field origins ↗
            </button>
          </Field>
        )}
        {step.id === "prepare" && solution && (
          <Field label="Dependencies">
            <button className="link" onClick={() => select("dependencies")}>
              Inspect {solution.capabilities.length} provider selections ↗
            </button>
          </Field>
        )}
        {step.id === "build" && (
          <>
            <Field label="Build tool">
              {builder && (
                <code>
                  {builder.filePath} · {builder.packageVersion}
                </code>
              )}
            </Field>
            <Field label="Model">{model?.path}</Field>
            <Field label="Input shape">{model?.inputShape?.join(" × ")}</Field>
            <Field label="ONNX opset">{model?.opset}</Field>
            <Field label="Precision preference">{inference?.precision?.toUpperCase()}</Field>
          </>
        )}
        {step.id === "deploy" && (
          <>
            <Field label="Artifacts">
              {inference?.engine === "existing" ? "Existing engine" : "Target-built engine"} and application
            </Field>
            {step.reason === "awaiting-build" && (
              <Field label="Deploy fingerprint">Recalculate after building and hashing the new engine.</Field>
            )}
          </>
        )}
        {step.id === "run" && <Field label="Scope">Launch the application after deployment.</Field>}
        {step.id === "verify" && <Field label="Scope">Check the deployment independently of Run.</Field>}
        {step.fingerprint && (
          <Field label="Fingerprint (SHA-256)">
            <code className="digest">{step.fingerprint}</code>
          </Field>
        )}
      </dl>
    </div>
  );
}

export function Timeline({ plan, select }: { plan: LifecyclePlan; select: Select }) {
  const solution = plan.resolution?.ok ? plan.resolution : undefined;
  const selected = plan.steps.find((step) => step.status === "blocked") ?? plan.steps.at(-1);
  if (!selected) return null;
  return (
    <>
      <ol className="timeline box" aria-label="Planned task order">
        {plan.steps.map((step, i) => {
          // A second leaf after Run is a sibling, not a dependency on Run.
          const previous = plan.steps[i - 1];
          const sibling = previous && !step.dependsOn.includes(previous.id);
          const summary =
            step.reason === "install" && solution
              ? "Add " + solution.install.length + (solution.install.length === 1 ? " package" : " packages")
              : reasons[step.reason];
          return (
            <li key={step.id} className={sibling ? "sibling" : ""}>
              <details open={step === selected}>
                <summary className="step">
                  <Marker step={step} />
                  <strong>{taskName(step.id)}</strong>
                  <span className="why">{summary}</span>
                  <Chevron />
                </summary>
                <StepInfo plan={plan} step={step} select={select} />
              </details>
            </li>
          );
        })}
      </ol>
      {solution && solution.warnings.length > 0 && (
        <section className="warnings">
          <strong className="warning">Resolver notes</strong>
          {solution.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </section>
      )}
    </>
  );
}
