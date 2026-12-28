import type { TaskName, TaskStep } from "@jetanvil/core";
import type { ReactNode } from "react";

export const tasks: Record<TaskName, string> = {
  configure: "Configure",
  prepare: "Prepare",
  build: "Build",
  deploy: "Deploy",
  run: "Run",
  verify: "Verify",
};

export const taskName = (id: TaskName) => tasks[id];

export function bytes(value: number | null) {
  if (value === null) return "Unknown";
  if (value === 0) return "0 B";
  return value < 1048576 ? (value / 1024).toFixed(1) + " KiB" : (value / 1048576).toFixed(2) + " MiB";
}

export function fileSize(value: number) {
  if (value < 1024) return value + " B";
  if (value >= 2 ** 30) return (value / 2 ** 30).toFixed(2) + " GiB";
  return bytes(value);
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return children === undefined || children === null ? null : (
    <div className="field">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function Chevron() {
  return (
    <svg aria-hidden="true" className="chevron" viewBox="0 0 16 16">
      <path d="m6 3 5 5-5 5" />
    </svg>
  );
}

const markers = {
  planned: { title: "Planned", path: "M6.5 4.5 10.5 8l-4 3.5" },
  "up-to-date": { title: "Reuse", path: "M4.5 8h7" },
  blocked: { title: "Blocked", path: "M5.5 5.5l5 5m0-5-5 5" },
  waiting: { title: "Waiting", path: "M8 3.5V8l3 2" },
};

export function Marker({ step }: { step: TaskStep }) {
  const state = step.reason === "awaiting-build" ? "waiting" : step.status;
  const marker = markers[state];
  return (
    <span className={"marker " + state}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7" />
        <path d={marker.path} />
      </svg>
      <span>{marker.title}</span>
    </span>
  );
}
