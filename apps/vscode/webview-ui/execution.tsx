import type { Execution, ExecutionStatus, LogLine, TaskExecution, TaskStatus } from "@jetanvil/controller";
import { useLayoutEffect, useRef, useState } from "react";
import type { EngineView, ViewMessage, ViewState } from "../src/protocol.ts";
import { taskName } from "./ui.tsx";

type Send = (message: ViewMessage) => void;
const labels: Record<ExecutionStatus | TaskStatus, string> = {
  pending: "Pending",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  blocked: "Blocked",
  canceled: "Canceled",
  canceling: "Canceling",
};

export function isActive(execution?: Execution) {
  return execution?.status === "running" || execution?.status === "canceling";
}

export function RunControl({ state, send }: { state: ViewState; send: Send }) {
  const { execution } = state;
  if (execution && isActive(execution)) {
    const stopping = execution.status === "canceling";
    return (
      <button className="stop" disabled={stopping} onClick={() => send({ type: "cancel", id: execution.id })}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <rect x="4" y="4" width="8" height="8" />
        </svg>
        {stopping ? "Canceling…" : "Cancel"}
      </button>
    );
  }
  if (
    state.source.kind !== "simulation" ||
    !state.preview?.plan.ok ||
    state.loading ||
    state.error ||
    state.issues?.length ||
    !state.canExecute
  )
    return null;
  return (
    <button
      className="primary start"
      onClick={() => send({ type: "execute" })}
      aria-describedby="local-scope"
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4 2l9 6-9 6Z" />
      </svg>
      Run rehearsal
    </button>
  );
}

function elapsed(start: number, end: number) {
  const ms = Math.max(0, end - start);
  return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s";
}

function TaskResult({ task }: { task: TaskExecution }) {
  const duration =
    task.startedAt !== undefined && task.finishedAt !== undefined
      ? elapsed(task.startedAt, task.finishedAt)
      : undefined;
  return (
    <li className={"outcome " + task.status}>
      <strong>{taskName(task.id)}</strong>
      <span className="status">{labels[task.status]}</span>
      {duration && <small>{duration}</small>}
    </li>
  );
}

function diagnostic(task: TaskExecution, error?: string) {
  const exit = task.exitCode != null && task.exitCode !== 0 ? "Exit code " + task.exitCode : task.signal;
  const reason = task.reason;
  if (task.status === "skipped") {
    if (reason === "installed") return "All required packages are present.";
    if (reason === "verified-output") return "Fingerprint and output digest match.";
  }
  // The controller reports the same root cause on all blocked dependents.
  const duplicate = reason === labels[task.status] || (reason && error?.includes(reason));
  return [exit, duplicate ? undefined : reason].filter(Boolean).join(" · ");
}

type ConsoleProps = { send: Send } & (
  | { execution: Execution }
  | {
      job: Pick<NonNullable<EngineView["job"]>, "logs" | "dropped" | "status">;
      label: "Engine" | "Deployment";
    }
);

export function Console(props: ConsoleProps) {
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<LogLine["stream"] | "all">("all");
  const viewport = useRef<HTMLDivElement>(null);
  const remote = "job" in props;
  const logLabel = remote ? props.label + " log" : "Execution log";
  const logs = remote ? props.job.logs : props.execution.logs;
  const droppedLogs = remote ? props.job.dropped : props.execution.droppedLogs;
  const active = remote ? props.job.status === "running" : isActive(props.execution);
  const rows = filter === "all" ? logs : logs.filter((line) => line.stream === filter);
  const latest = rows.at(-1)?.sequence;
  useLayoutEffect(() => {
    const node = viewport.current;
    if (follow && node) node.scrollTop = node.scrollHeight;
  }, [follow, filter, latest]);
  return (
    <section
      className={remote ? "box console remote-output" : "box console"}
      aria-label={remote ? "Remote " + props.label.toLowerCase() + " output" : "Local process output"}
    >
      <div className="row console-tools">
        <strong>
          {remote ? (
            logLabel
          ) : (
            <>
              Log <span className="muted">· UTC</span>
            </>
          )}
        </strong>
        <select
          aria-label="Log stream"
          value={filter}
          onChange={(e) => setFilter(e.currentTarget.value as typeof filter)}
        >
          <option value="all">All streams</option>
          <option value="stdout">stdout</option>
          <option value="stderr">stderr</option>
          <option value="system">System</option>
        </select>
        <button
          className="follow"
          aria-pressed={follow}
          onClick={() => setFollow(!follow)}
          title="Scroll to new lines automatically"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 2v9M4 7l4 4 4-4M2 14h12" />
          </svg>
          Follow
        </button>
        <button className="link" onClick={() => props.send({ type: "showLogs" })}>
          Open Output ↗
        </button>
      </div>
      {droppedLogs > 0 && (
        <div className="truncated muted">
          {droppedLogs} earlier {droppedLogs === 1 ? "line" : "lines"} omitted.
          {!remote && " Open Output for the full log."}
        </div>
      )}
      <div
        ref={viewport}
        className="log-tail"
        tabIndex={0}
        role="log"
        aria-label={logLabel}
        aria-relevant="additions"
        onScroll={(event) => {
          const el = event.currentTarget;
          if (follow && el.scrollHeight - el.clientHeight - el.scrollTop > 12) setFollow(false);
        }}
      >
        {rows.length === 0 && (
          <span className="muted">
            {filter !== "all"
              ? "No " + filter + " messages."
              : active
                ? "Waiting for output…"
                : "No output recorded."}
          </span>
        )}
        {rows.map((line) => {
          const timestamp = "timestamp" in line ? new Date(line.timestamp).toISOString() : undefined;
          return (
            <div key={line.sequence} className={"log-row " + line.stream}>
              {timestamp && (
                <time dateTime={timestamp} title={timestamp}>
                  {timestamp.slice(11, 23)}
                </time>
              )}
              <span className="stream">{line.stream}</span>
              {"timestamp" in line && (
                <span className="origin">{line.task ? taskName(line.task) : "Controller"}</span>
              )}
              <span className="output">{line.text}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function RunInspector({ state, send }: { state: ViewState; send: Send }) {
  const { execution } = state;
  if (!execution)
    return (
      <section className="notice">
        <strong>No rehearsal yet</strong>
        <p>
          {state.canExecute && state.preview?.plan.ok
            ? "Use Run rehearsal to track local tasks and watch their output here."
            : "Local task results and logs will appear here after a rehearsal starts."}
        </p>
      </section>
    );
  return (
    <section aria-label="Rehearsal results" className="rehearsal">
      <div className="row execution-summary">
        <strong className={"status " + execution.status} role="status">
          {labels[execution.status]}
        </strong>
        <code>{execution.environment}</code>
        <span>{execution.requested.map(taskName).join(" + ")}</span>
        {execution.finishedAt !== undefined && (
          <span>{elapsed(execution.startedAt, execution.finishedAt)}</span>
        )}
        <code className="run-id muted" title={execution.id}>
          #{execution.id.slice(0, 8)}
        </code>
      </div>
      <ol className="outcomes box" aria-label="Local task results">
        {execution.tasks.map((task) => (
          <TaskResult key={task.id} task={task} />
        ))}
      </ol>
      {execution.tasks.map((task) => {
        const detail = diagnostic(task, execution.error);
        return (
          detail && (
            <div className={"task-note " + task.status} key={task.id}>
              <strong>{taskName(task.id)}</strong> · {detail}
            </div>
          )
        );
      })}
      {execution.error && (
        <div role="alert" className="notice blocked">
          {execution.error}
        </div>
      )}
      <Console key={execution.id} execution={execution} send={send} />
    </section>
  );
}
