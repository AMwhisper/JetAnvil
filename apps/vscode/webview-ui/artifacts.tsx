import type { ArtifactView, ViewMessage } from "../src/protocol.ts";
import { bytes, Chevron } from "./ui.tsx";

type Props = {
  artifacts: ArtifactView;
  host: string;
  simulated: boolean;
  busy: boolean;
  transferring: boolean;
  send: (message: ViewMessage) => void;
};

const labels = { model: "ONNX model", application: "Application", engine: "TensorRT engine" };
const phases = { hash: "Hashing", upload: "Uploading", verify: "Verifying" };

function size(value: number) {
  if (value < 1024) return value + " B";
  if (value >= 2 ** 30) return (value / 2 ** 30).toFixed(2) + " GiB";
  return bytes(value);
}

function Summary({ plan }: { plan: NonNullable<ArtifactView["plan"]> }) {
  const total = plan.files.reduce((sum, file) => sum + file.size, 0);
  const changed = plan.current ? (plan.uploaded ?? []) : plan.needed;
  const transfer = plan.files.reduce((sum, file) => (changed.includes(file.role) ? sum + file.size : sum), 0);
  if (plan.current)
    return (
      <span className="status succeeded">
        Up to date · {size(total)} verified
        {plan.uploaded && " · " + size(transfer) + " uploaded · " + size(total - transfer) + " skipped"}
      </span>
    );
  return (
    <span>
      <strong>{transfer ? size(transfer) + " to upload" : "Manifest update only"}</strong>
      {total > transfer && " · " + size(total - transfer) + " verified"}
    </span>
  );
}

export function ArtifactSync({ artifacts, host, simulated, busy, transferring, send }: Props) {
  const { sample, sources, error } = artifacts;
  const plan = !error ? artifacts.plan : undefined;
  const progress = transferring && artifacts.progress;
  return (
    <section aria-labelledby="artifact-sync">
      <div className="row device-section">
        <h2 id="artifact-sync">Artifact sync</h2>
        {sample && <span className="badge warning">Demo files</span>}
        <button className="link" disabled={busy} onClick={() => send({ type: "artifactPreview" })}>
          Preview changes
        </button>
      </div>
      <div className="box artifact-list">
        {sources.map(({ role, path }) => {
          const file = plan?.files.find((entry) => entry.role === role);
          const upload = !plan?.current && plan?.needed.includes(role);
          const uploaded = plan?.uploaded?.includes(role);
          return (
            <div className="artifact" key={role}>
              <div>
                <strong>{labels[role]}</strong>
                <code className="muted">{path}</code>
              </div>
              {file && (
                <div className="artifact-result">
                  <span className="muted">{size(file.size)}</span>
                  <span className={upload ? "planned" : "succeeded"}>
                    {upload ? "To upload" : uploaded ? "Uploaded" : "Verified"}
                  </span>
                </div>
              )}
              {!sample && (
                <button
                  className="link"
                  aria-label={"Choose file for " + labels[role]}
                  disabled={busy}
                  onClick={() => send({ type: "artifactSelect", role })}
                >
                  Choose file
                </button>
              )}
              {file && (
                <details>
                  <summary className="muted">
                    <Chevron />
                    SHA-256
                  </summary>
                  <code className="digest">{file.sha256}</code>
                </details>
              )}
            </div>
          );
        })}
        <div className="artifact-actions">
          {error && (
            <div role="alert" className="blocked">
              {error}
            </div>
          )}
          <div className="row">
            {transferring ? (
              <>
                {progress ? (
                  <div className="artifact-progress">
                    <div className="row" role="status">
                      <span>
                        {phases[progress.phase]} {labels[progress.role]}
                      </span>
                      <span>
                        {size(progress.bytes)} / {size(progress.total)}
                      </span>
                    </div>
                    <progress
                      aria-label={labels[progress.role]}
                      value={progress.bytes}
                      max={progress.total}
                    />
                  </div>
                ) : (
                  <span role="status" className="status running">
                    Processing artifacts…
                  </span>
                )}
                <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <div role="status">
                  {plan ? (
                    <Summary plan={plan} />
                  ) : (
                    "Preview compares SHA-256 hashes without uploading files."
                  )}
                </div>
                {plan && !plan.current && (
                  <button className="primary" disabled={busy} onClick={() => send({ type: "artifactSync" })}>
                    Sync artifacts
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="scope">
        {sample && "Demo files are placeholders and cannot run inference. "}
        Sync writes files to <code>{host}</code>
        {simulated && ", even for this simulated device"}.
      </div>
    </section>
  );
}
