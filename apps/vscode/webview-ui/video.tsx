import type { DeploymentView, VideoView, ViewMessage } from "../src/protocol.ts";
import { DetectionView, ImagePreview } from "./image.tsx";
import { Field } from "./ui.tsx";

type Props = {
  video: VideoView;
  host: string;
  busy: boolean;
  canRun: boolean;
  job?: DeploymentView["job"];
  simulated: boolean;
  send: (message: ViewMessage) => void;
};

function clock(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return (
    [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":") +
    "." +
    String(Math.floor(ms % 1000)).padStart(3, "0")
  );
}

function Trend({ samples, maximum }: { samples: (number | null)[]; maximum?: number }) {
  const values = samples.filter((value) => value !== null);
  if (!values.length || samples.length < 2) return null;
  const low = Math.min(0, ...values);
  const range = (maximum ?? Math.max(...values, 1)) - low;
  // Start a new line after each missing sample. Unknown utilization is not zero.
  const line = samples
    .map((value, i) => {
      if (value === null) return "";
      const x = (i / (samples.length - 1)) * 200;
      const y = 29 - 26 * ((value - low) / range);
      return (samples[i - 1] == null ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2);
    })
    .join(" ");
  return (
    <svg className="video-trend" viewBox="0 0 200 32" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 29h200" opacity=".25" vectorEffect="non-scaling-stroke" />
      <path d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function StreamMetrics({ video, simulated }: Pick<Props, "video" | "simulated">) {
  if (!video.frame) return null;
  return (
    <dl className="stream-metrics">
      <div className="video-fps" title="Observed output rate, including source pacing and SSH transfer">
        <dt>End-to-end FPS</dt>
        <dd>{video.fps == null ? "Unavailable" : video.fps.toFixed(1)}</dd>
        <Trend samples={video.history.map((p) => p.fps)} />
      </div>
      <div className="video-latency">
        <dt>{simulated ? "Demo latency" : "Inference latency"}</dt>
        <dd>{video.frame.latencyMs.toFixed(2)} ms</dd>
        <Trend samples={video.history.map((p) => p.latencyMs)} />
      </div>
    </dl>
  );
}

function HostTelemetry({ video, host }: Pick<Props, "video" | "host">) {
  if (!video.frame) return null;
  const { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor } = video.frame.telemetry;
  const memory =
    memoryUsedMiB == null && memoryTotalMiB == null
      ? "Unavailable"
      : (memoryUsedMiB ?? "Unavailable") + " / " + (memoryTotalMiB ?? "Unavailable") + " MiB";
  const samples = video.history.map((p) => p.telemetry);
  return (
    <section aria-label="SSH host telemetry" className="host-telemetry">
      <div className="row">
        <div>
          <strong>SSH host telemetry</strong> · <code>{host}</code>
        </div>
        <span className="muted">
          Measured on host · {samples.length} {samples.length === 1 ? "sample" : "samples"}
        </span>
      </div>
      <dl>
        <div className="video-gpu">
          <dt>GPU usage</dt>
          <dd>{gpuPercent == null ? "Unavailable" : Number(gpuPercent.toFixed(1)) + "%"}</dd>
          <Trend samples={samples.map((t) => t.gpuPercent)} maximum={100} />
        </div>
        <div className="video-memory">
          <dt>Memory used / total</dt>
          <dd>{memory}</dd>
          <Trend samples={samples.map((t) => t.memoryUsedMiB)} maximum={memoryTotalMiB ?? undefined} />
        </div>
        <div className="video-temperature">
          <dt>Temperature · {sensor ?? "Sensor unavailable"}</dt>
          <dd>{temperatureC == null ? "Unavailable" : temperatureC.toFixed(1) + " °C"}</dd>
          <Trend samples={samples.map((t) => t.temperatureC)} />
        </div>
      </dl>
    </section>
  );
}

type Live = NonNullable<VideoView["live"]>;
const sourceNames = { usb: "USB camera", csi: "CSI camera", rtsp: "RTSP stream", sample: "Test pattern" };

function LiveMetrics({ live, busy, send }: Pick<Props, "busy" | "send"> & { live: Live }) {
  return (
    <dl className="live-metrics" aria-label="Stream diagnostics">
      <div>
        <dt>Target FPS</dt>
        <dd>
          {busy ? (
            live.fps
          ) : (
            <button
              className="link"
              title="Change target FPS"
              onClick={() => send({ type: "liveInput", action: "fps" })}
            >
              {live.fps} · Change
            </button>
          )}
        </dd>
      </div>
      <div title="Time from capture to inference result on the SSH host, excluding network transfer">
        <dt>Frame age on host</dt>
        <dd>{live.ageMs == null ? "Unavailable" : live.ageMs + " ms"}</dd>
      </div>
      <div>
        <dt>Frames skipped</dt>
        <dd>{live.dropped}</dd>
      </div>
      <div>
        <dt>Reconnects</dt>
        <dd>{live.reconnects}</dd>
      </div>
    </dl>
  );
}

function StreamPlaceholder({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="live-placeholder">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <path d="M2 10V4h6m16 0h6v6m0 12v6h-6M8 28H2v-6" />
        <rect x="7" y="11" width="12" height="10" rx="2" />
        <path d="m19 15 6-4v10l-6-4" />
      </svg>
      <strong>{title}</strong>
      <span className="muted">{hint}</span>
    </div>
  );
}

export function VideoMonitor({ video, host, job, simulated, busy, canRun, send }: Props) {
  const { frame, preview, durationMs, frameCount, timeMs, live } = video;
  const running = job?.operation === "run" && job.status === "running";
  const result =
    job?.status === "succeeded" && job.operation === video.result?.operation ? video.result : undefined;
  const verified = result?.operation === "verify";
  const reconnecting = running && !!live?.reconnecting;
  const discarded =
    live && job?.operation === "run" && (job.status === "canceled" || job.status === "failed");
  const aligned =
    frame && !!preview.preview && frame.imageSha256 === preview.sha256 && !reconnecting && !discarded;
  const status = live?.stopping
    ? "Saving…"
    : reconnecting
      ? "Reconnecting…"
      : aligned
        ? "Live"
        : "Waiting for frames…";
  return (
    <section className="video-monitor" aria-label={live ? "Live stream monitor" : "Video monitor"}>
      <div className="row video-toolbar">
        <div className="controls">
          <strong>
            {live ? sourceNames[live.kind] : simulated ? "Video simulation" : "Video inference"}
          </strong>
          {live && (
            <span className={simulated ? "badge warning" : "badge"}>
              {simulated ? "Simulated detection" : "Native inference"}
            </span>
          )}
          {running && (
            <span className={reconnecting ? "status warning" : "status running"} role="status">
              {status}
            </span>
          )}
          {result && (
            <span className={verified ? "status succeeded" : "status muted"} role="status">
              {verified
                ? live
                  ? "Stream result verified"
                  : "Video result verified"
                : "Awaiting verification"}
            </span>
          )}
        </div>
        <div className="controls">
          {frame && !discarded && (
            <span>
              Frame {frame.index}
              {!live && frameCount != null && " / " + frameCount}
              {live && <span className="muted"> · {clock(timeMs).slice(0, 5)}</span>}
            </span>
          )}
          {!live && (
            <span className="muted" title="Approximate position based on the source frame rate">
              Source time {video.sourceFps == null ? "unavailable" : "≈ " + clock(timeMs)}
              {durationMs != null && " / " + clock(durationMs)}
            </span>
          )}
          {running && live && (
            <button
              className="primary"
              disabled={!frame || live.stopping}
              title="Finish after the current frame, then choose Verify result"
              onClick={() => send({ type: "liveInput", action: "stop" })}
            >
              Stop &amp; save
            </button>
          )}
          {running && (
            <button className="stop" onClick={() => send({ type: "cancelProbe" })}>
              {live ? "Cancel & discard" : "Cancel video"}
            </button>
          )}
        </div>
      </div>
      {live && <LiveMetrics live={live} busy={busy} send={send} />}
      {!live && frame && frameCount != null && frameCount > 0 && (
        <progress aria-label="Video progress" value={frame.index} max={frameCount} />
      )}
      {aligned ? (
        <>
          <DetectionView image={preview} boxes={frame.boxes} live={running}>
            <StreamMetrics video={video} simulated={simulated} />
          </DetectionView>
          <HostTelemetry video={video} host={host} />
        </>
      ) : live ? (
        <StreamPlaceholder
          title={
            running ? status : discarded ? "Stream ended" : canRun ? "Ready to stream" : "Source selected"
          }
          hint={
            reconnecting
              ? "The SSH host retries up to three times. The previous frame is hidden."
              : running && frame
                ? "Waiting for a matching frame preview."
                : running
                  ? "Stop & save becomes available after the first frame."
                  : canRun
                    ? "Choose Start stream to begin. Capture ends after 30 minutes or 100,000 frames."
                    : "Check compatibility and deploy the application before starting the stream."
          }
        />
      ) : (
        <>
          {frame && <div className="warning">Waiting for a matching frame preview.</div>}
          <ImagePreview image={preview} />
        </>
      )}
      {result && (
        <div className="video-summary">
          <div className="row">
            <strong>
              {result.frames} frames · {result.detections} detections
            </strong>
            <span>
              {simulated ? "Mean demo latency" : "Mean inference latency"} · {result.meanLatencyMs.toFixed(2)}{" "}
              ms
            </span>
          </div>
          <dl>
            <Field label="Run ID">
              <code className="digest">{result.runId}</code>
            </Field>
            <Field label="Result SHA-256">
              <code className="digest">{result.resultSha256}</code>
            </Field>
          </dl>
        </div>
      )}
    </section>
  );
}
