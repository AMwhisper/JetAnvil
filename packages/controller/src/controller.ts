import { randomUUID } from "node:crypto";
import { lifecycleGraph, type LifecyclePlan, type TaskName, type TaskStep } from "@jetanvil/core";
import { LocalExecutor, type Command, type Executor } from "./executor.ts";
import type { Execution, LogLine, TaskExecution } from "./types.ts";

/** Only a trusted adapter can supply argv. The plan and its YAML are data. */
export interface TaskSession {
  command(step: TaskStep): Command;
  close(): Promise<void>;
}
export interface TaskDriver {
  open(plan: LifecyclePlan, signal: AbortSignal): Promise<TaskSession>;
}
export type Observer = (snapshot: Execution, line: LogLine) => void;

function canSkip(plan: LifecyclePlan, step: TaskStep) {
  if (step.id === "prepare")
    return step.reason === "installed" && plan.resolution?.ok && !plan.resolution.install.length;
  const inputs = plan.inputs;
  if (
    step.reason !== "verified-output" ||
    typeof step.fingerprint !== "string" ||
    !/^[a-f0-9]{64}$/.test(step.fingerprint) ||
    !inputs?.engineSha256
  )
    return false;
  if (step.id === "build") return !!inputs.modelSha256;
  return (
    step.id === "deploy" &&
    !!inputs.applicationSha256 &&
    inputs.deployed?.engineSha256 === inputs.engineSha256 &&
    inputs.deployed.applicationSha256 === inputs.applicationSha256 &&
    !plan.steps.some((s) => s.id === "build" && s.status === "planned")
  );
}

function validate(plan: LifecyclePlan) {
  if (!plan.ok || plan.diagnostics.length || plan.steps.some((s) => s.status === "blocked"))
    throw new Error("Resolve all plan blockers before execution.");
  const { environment, inference } = plan.configuration;
  const order = lifecycleGraph(inference?.engine ?? "existing").order(plan.requested);
  if (
    environment.name !== plan.environment ||
    order.length !== plan.steps.length ||
    (order.length > 1 && (!plan.resolution?.ok || plan.resolution.environment !== plan.environment))
  )
    throw new Error("Inconsistent environment or incomplete task plan.");
  for (const [i, expected] of order.entries()) {
    const step = plan.steps[i]!;
    if (
      step.id !== expected.id ||
      step.dependsOn.length !== expected.dependsOn.length ||
      step.dependsOn.some((id, j) => id !== expected.dependsOn[j]) ||
      (!inference && !["configure", "prepare"].includes(step.id))
    )
      throw new Error("Task plan does not match the lifecycle graph.");
    if (step.status !== "planned" && !(step.status === "up-to-date" && canSkip(plan, step)))
      throw new Error("Invalid task decision for " + step.id);
  }
}

const logLimit = 300;
const describe = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)) || "Unknown execution error";

/** A controller owns one execution slot. The scheduler consumes Core's canonical
 * task order serially, even for the independent run and verify leaves. */
export class Controller {
  private readonly executor: Executor;
  private active?: { id: string; abort: AbortController };
  constructor(executor: Executor = new LocalExecutor()) {
    this.executor = executor;
  }
  get activeId() {
    return this.active?.id;
  }

  cancel(id: string): boolean {
    if (this.active?.id !== id || this.active.abort.signal.aborted) return false;
    this.active.abort.abort();
    return true;
  }

  async execute(input: LifecyclePlan, driver: TaskDriver, observe?: Observer): Promise<Execution> {
    if (this.active) throw new Error("An execution is already in progress.");
    const plan = structuredClone(input);
    validate(plan);
    const abort = new AbortController();
    const id = randomUUID();
    this.active = { id, abort };
    const tasks: TaskExecution[] = plan.steps.map(({ id }) => ({ id, status: "pending" }));
    const logs: LogLine[] = [];
    const run: Execution = {
      id,
      project: plan.project,
      environment: plan.environment,
      requested: Object.freeze([...plan.requested]),
      startedAt: Date.now(),
      status: "running",
      tasks,
      logs,
      droppedLogs: 0,
    };
    const snapshot = (): Execution => ({ ...run, tasks: tasks.map((t) => ({ ...t })), logs: logs.slice() });
    let sequence = 0;
    const emit = (text: string, task?: TaskName, stream: LogLine["stream"] = "system") => {
      const line: LogLine = Object.freeze({
        timestamp: Date.now(),
        sequence: ++sequence,
        task,
        stream,
        text,
      });
      logs.push(line);
      if (logs.length > logLimit) {
        logs.shift();
        run.droppedLogs++;
      }
      // A disposed log sink must not orphan a running process.
      try {
        observe?.(snapshot(), line);
      } catch {
        observe = undefined;
      }
    };
    abort.signal.addEventListener(
      "abort",
      () => {
        run.status = "canceling";
        emit("Cancellation requested.");
      },
      { once: true },
    );

    let session: TaskSession | undefined;
    let failed: string | undefined;
    try {
      emit("Starting " + plan.requested.join(" + ") + " for " + plan.environment + ".");
      if (!abort.signal.aborted) session = await driver.open(plan, abort.signal);
      for (const [i, step] of plan.steps.entries()) {
        if (abort.signal.aborted) break;
        if (!session) throw new Error("Driver did not provide a task session.");
        const row = tasks[i]!;
        if (step.status === "up-to-date") {
          row.status = "skipped";
          row.reason = step.reason;
          row.finishedAt = Date.now();
          emit("Skipped · " + step.reason, step.id);
          continue;
        }
        row.startedAt = Date.now();
        row.status = "running";
        emit("Started.", step.id);
        if (abort.signal.aborted) break;
        const result = await this.executor.run(
          session.command(step),
          (stream, text) => emit(text, step.id, stream),
          abort.signal,
        );
        row.finishedAt = Date.now();
        row.exitCode = result.exitCode;
        row.signal = result.signal;
        if (abort.signal.aborted || result.status === "canceled") {
          if (!abort.signal.aborted) abort.abort();
          break;
        }
        if (result.status !== "succeeded" || result.exitCode !== 0) {
          row.status = "failed";
          row.reason =
            result.error ??
            (result.status === "timed-out"
              ? "Process timed out."
              : "Process exited with " + (result.signal ?? result.exitCode ?? "unknown status") + ".");
          failed = step.id + ": " + row.reason;
          emit(row.reason, step.id);
          break;
        }
        row.status = "succeeded";
        emit("Completed · exit 0", step.id);
      }
    } catch (error) {
      if (!abort.signal.aborted) failed = describe(error);
    } finally {
      try {
        await session?.close();
      } catch (error) {
        failed = [failed, "Cleanup failed: " + describe(error)].filter(Boolean).join(" · ");
      }
      this.active = undefined;
    }
    run.finishedAt = Date.now();
    run.status = failed ? "failed" : abort.signal.aborted ? "canceled" : "succeeded";
    if (failed) run.error = failed;
    for (const task of tasks) {
      if (task.status === "running" || task.status === "pending") {
        task.status = abort.signal.aborted ? "canceled" : task.status === "running" ? "failed" : "blocked";
        task.reason = abort.signal.aborted ? "Canceled" : failed;
        task.finishedAt = run.finishedAt;
      }
    }
    emit("Execution " + run.status + "." + (failed ? " " + failed : ""));
    return snapshot();
  }
}
