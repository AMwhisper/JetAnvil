import { useLayoutEffect, useState } from "react";
import type { MonitorSample, MonitorView, ViewMessage } from "../src/protocol.ts";
import { LocalTime } from "./local-time.tsx";
import { Chevron } from "./ui.tsx";

const metrics = {
  cpuPercent: ["CPU usage", "%", 1, "cpu"],
  gpuPercent: ["GPU usage", "%", 1, "gpu"],
  memoryUsedMiB: ["Memory", " MiB", 0, "memory"],
  temperatureC: ["Temperature", " °C", 1, "thermal"],
  cpuMHz: ["CPU clock", " MHz", 0, "cpu"],
  gpuMHz: ["GPU clock", " MHz", 0, "gpu"],
  powerW: ["Power", " W", 2, "power"],
} as const;
type Metric = keyof typeof metrics;

function source(metric: Metric, sample: MonitorSample) {
  switch (metric) {
    case "cpuPercent":
      return "All cores";
    case "cpuMHz":
      return "Core average";
    case "gpuPercent":
    case "gpuMHz":
      return sample.gpuSource;
    case "memoryUsedMiB":
      return sample.memoryTotalMiB == null ? null : "of " + sample.memoryTotalMiB + " MiB";
    case "temperatureC":
      return sample.sensor;
    case "powerW":
      return sample.powerSource;
  }
}

function format(metric: Metric, value: number) {
  const [, unit, decimals] = metrics[metric];
  return value.toFixed(decimals) + unit;
}

function History({ metric, monitor }: { metric: Metric; monitor: MonitorView }) {
  const { samples } = monitor;
  const latest = samples.at(-1)!;
  const origin = source(metric, latest);
  // A change of rail, GPU, or thermal zone starts a new series. Missing readings
  // and delays are gaps, never zeroes or interpolated activity.
  const start =
    samples.findLastIndex(
      (s, i) =>
        (s[metric] != null && source(metric, s) !== origin) ||
        (i + 1 < samples.length && s.at > samples[i + 1]!.at),
    ) + 1;
  const series = samples.slice(start);
  const values = series.map((s) => s[metric]).filter((v) => v != null);
  if (values.length < 2) return null;
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const floor = Math.min(0, minimum);
  const ceiling =
    metric === "cpuPercent" || metric === "gpuPercent"
      ? 100
      : metric === "memoryUsedMiB"
        ? latest.memoryTotalMiB
        : null;
  const span = Math.max(1, maximum, ceiling ?? 0) - floor;
  // Keep one time axis for every metric. Prior 5 s readings are still valid
  // after switching to 1 s, so a delay must exceed two longest intervals.
  const duration = Math.max(latest.at - samples[0]!.at, 10000);
  let line = "";
  for (const [i, sample] of series.entries()) {
    const value = sample[metric];
    if (value == null) continue;
    const previous = series[i - 1];
    const continuous = previous?.[metric] != null && sample.at - previous.at <= 10000;
    const x = 100 * (1 - (latest.at - sample.at) / duration);
    const y = 23 - (20 * (value - floor)) / span;
    line += (continuous ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
    if (!continuous) line += "h0"; // Show an isolated sample as a round point.
  }
  const range = [
    metrics[metric][0],
    values.length + " readings",
    "Min " + format(metric, minimum),
    "Max " + format(metric, maximum),
  ].join(" · ");
  return (
    <svg
      className="monitor-history"
      viewBox="0 0 100 26"
      preserveAspectRatio="none"
      role="img"
      aria-label={range}
    >
      <title>{range}</title>
      <path opacity=".25" d="M0 23h100" vectorEffect="non-scaling-stroke" />
      <path d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Reading({ metric, monitor }: { metric: Metric; monitor: MonitorView }) {
  const latest = monitor.samples.at(-1)!;
  const value = latest[metric];
  const [label, , , color] = metrics[metric];
  const note = value == null ? null : source(metric, latest);
  const warming = monitor.status === "live" && monitor.samples.length === 1 && metric === "cpuPercent";
  return (
    <div className={"monitor-" + color}>
      <dt>{label}</dt>
      <dd className={value == null ? "muted" : undefined}>
        {value == null ? (warming ? "Warming up" : "Unavailable") : format(metric, value)}
      </dd>
      {note && (
        <dd className="monitor-source muted" title={note}>
          {note}
        </dd>
      )}
      {value != null && <History metric={metric} monitor={monitor} />}
    </div>
  );
}

const states = {
  connecting: ["Connecting", "running"],
  live: ["Live", "succeeded"],
  paused: ["Paused", "muted"],
  error: ["Unavailable", "failed"],
} as const;

export function DeviceMonitor({
  monitor,
  send,
  revealRequest,
}: {
  monitor: MonitorView;
  send: (message: ViewMessage) => void;
  revealRequest?: number;
}) {
  const [expanded, setExpanded] = useState(true);
  useLayoutEffect(() => {
    if (revealRequest !== undefined) setExpanded(true);
  }, [revealRequest]);
  const { status, samples, interval } = monitor;
  const [label, tone] = states[status];
  const active = status === "connecting" || status === "live";
  const timestamp = samples.at(-1)?.at;
  return (
    <section className="device-monitor" aria-label="Device monitoring" id="device-monitor" tabIndex={-1}>
      <div className="row">
        <div className="controls">
          <h3>
            <button
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              title={
                expanded
                  ? "Collapse host metrics. Sampling continues while the panel is visible."
                  : "Show host metrics"
              }
            >
              <Chevron /> Device monitoring
            </button>
          </h3>
          <span role="status" className={"status " + tone}>
            {label}
          </span>
          {timestamp !== undefined && (
            <LocalTime
              className="muted"
              value={timestamp}
              format="clock"
              prefix={status === "live" ? undefined : "Last sample · "}
            />
          )}
        </div>
        <div className="controls">
          <label>
            Interval{" "}
            <select
              aria-label="Sampling interval"
              value={interval}
              onChange={(e) => {
                const interval = Number(e.currentTarget.value);
                if (interval === 1 || interval === 2 || interval === 5)
                  send({ type: "monitor", action: "interval", interval });
              }}
            >
              {[1, 2, 5].map((seconds) => (
                <option key={seconds} value={seconds}>
                  {seconds} s
                </option>
              ))}
            </select>
          </label>
          <button
            className="secondary"
            onClick={() => send({ type: "monitor", action: active ? "pause" : "resume" })}
          >
            {active ? "Pause" : status === "error" ? "Retry" : "Resume"}
          </button>
        </div>
      </div>
      {status === "error" && (
        <p role="alert" className="blocked">
          {monitor.error ?? "Could not read device sensors."}
        </p>
      )}
      {expanded && samples.length > 0 && (
        <dl className="monitor-readings" aria-label="SSH host metrics">
          {(Object.keys(metrics) as Metric[]).map((metric) => (
            <Reading key={metric} metric={metric} monitor={monitor} />
          ))}
        </dl>
      )}
      {expanded && !samples.length && active && <p className="muted">Waiting for the first sample…</p>}
    </section>
  );
}
