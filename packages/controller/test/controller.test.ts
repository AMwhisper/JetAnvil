import { expect, it, vi } from "vitest";
import {
  planLifecycle,
  selectEnvironment,
  type LifecyclePlan,
  type TaskName,
  type TaskStep,
} from "@jetanvil/core";
import { simulate, type scenarios } from "../../../examples/yolov8-tensorrt/scenarios.ts";
import { readProject, readResolver } from "../../../examples/yolov8-tensorrt/workspace.ts";
import { Controller, type TaskDriver } from "../src/controller.ts";
import type { CommandResult, Executor } from "../src/executor.ts";
import type { Execution, LogLine } from "../src/types.ts";

const project = readProject(new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url));
const resolver = readResolver();
const dev = project.defaultEnvironment;
const release = "orin-nano-release";
const ok: CommandResult = { status: "succeeded", exitCode: 0, signal: null };

function plan(
  environment: string,
  scenario: (typeof scenarios)[number],
  tasks: TaskName[] = ["run", "verify"],
) {
  const context = simulate(resolver, project, selectEnvironment(project, environment), scenario);
  return planLifecycle(project, { environment, tasks }, context);
}

// Only the execution boundary is simulated. Core determines every precondition,
// cache decision and edge from the same YAML and inputs used by the extension.
function harness(run: Executor["run"] = async () => ok) {
  const close = vi.fn(async () => {});
  const command = vi.fn((step: TaskStep) => ({ executable: "/fixture", args: [step.id], cwd: "/" }));
  const open = vi.fn(async (_plan: LifecyclePlan, _signal: AbortSignal) => ({ command, close }));
  const driver: TaskDriver = { open };
  const executor = { run: vi.fn(run) };
  const controller = new Controller(executor);
  const executed = () => executor.run.mock.calls.map(([spec]) => spec.args[0]);
  return { controller, driver, executed, open, close, command };
}

it("runs a canonical closure once per task, keeps independent leaves ordered and streams logs before completion", async () => {
  const input = plan(dev, "first", ["verify", "run", "verify"]);
  const h = harness(async ({ args }, log) => {
    log("stdout", "working " + args[0]);
    log("stderr", "diagnostic");
    return ok;
  });
  const events: { run: Execution; line: LogLine }[] = [];
  const result = await h.controller.execute(input, h.driver, (run, line) => events.push({ run, line }));
  expect(h.open.mock.calls[0]![0]).not.toBe(input);
  expect(h.executed()).toEqual(["configure", "prepare", "build", "deploy", "run", "verify"]);
  expect(result.status).toBe("succeeded");
  expect(result.tasks.every((task) => task.status === "succeeded" && task.exitCode === 0)).toBe(true);
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.controller.activeId).toBeUndefined();
  expect(events.map((e) => e.line)).toEqual(result.logs);
  const step = events.find((e) => e.line.text === "working build")!;
  expect(step.line).toMatchObject({ task: "build", stream: "stdout" });
  expect(step.run.id).toBe(result.id);
  expect(step.run.status).toBe("running");
  expect(step.run.tasks.map((t) => t.status)).toEqual([
    "succeeded",
    "succeeded",
    "running",
    "pending",
    "pending",
    "pending",
  ]);
  expect(step.run.logs.at(-1)).toEqual(step.line);
  expect(events.some((e) => e.line.task === "build" && e.line.stream === "stderr")).toBe(true);
  expect(events.at(-1)?.run).toEqual(result);
});

it.each([
  [dev, "repeat", ["configure", "run", "verify"]],
  [release, "repeat", ["configure", "run", "verify"]],
  [release, "after-release", ["configure", "deploy", "run", "verify"]],
  [dev, "model-changed", ["configure", "build", "deploy", "run", "verify"]],
] as const)(
  "honors Core skips and never launches omitted tasks for %s %s",
  async (environment, scenario, expected) => {
    const input = plan(environment, scenario);
    const h = harness();
    const result = await h.controller.execute(input, h.driver);
    expect(h.executed()).toEqual(expected);
    expect(h.command).toHaveBeenCalledTimes(expected.length);
    expect(result.status).toBe("succeeded");
    expect(result.tasks.filter((t) => t.status === "skipped").map((t) => [t.id, t.reason])).toEqual(
      input.steps.filter((t) => t.status === "up-to-date").map((t) => [t.id, t.reason]),
    );
    if (environment === release) expect(result.tasks.some((t) => t.id === "build")).toBe(false);
  },
);

it("rejects blocked, incomplete, reordered and invalidly skipped plans before opening a driver", async () => {
  const cold = plan(dev, "first");
  const h = harness();
  function replace(id: TaskName, patch: Partial<TaskStep>): LifecyclePlan {
    return { ...cold, steps: cold.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) };
  }
  const bad: LifecyclePlan[] = [
    plan(release, "model-changed"),
    plan(release, "first", ["build"]),
    { ...cold, environment: "stale" },
    { ...cold, resolution: undefined },
    { ...cold, steps: cold.steps.slice(1) },
    { ...cold, steps: cold.steps.toReversed() },
    replace("deploy", { dependsOn: ["prepare"] }),
    replace("prepare", { status: "up-to-date" }),
    replace("build", { status: "up-to-date" }),
    replace("run", { status: "up-to-date" }),
    replace("verify", { status: "blocked" }),
  ];
  for (const item of bad) await expect(h.controller.execute(item, h.driver)).rejects.toThrow();
  expect(h.open).not.toHaveBeenCalled();
  expect(h.executed()).toEqual([]);
  expect(h.controller.activeId).toBeUndefined();
});

it("rejects malformed fingerprints on skipped builds and deployments before opening a driver", async () => {
  const warm = plan(dev, "repeat");
  const h = harness();
  for (const id of ["build", "deploy"]) {
    expect(warm.steps.find((step) => step.id === id)?.status).toBe("up-to-date");
    for (const fingerprint of ["a".repeat(63), "a".repeat(65), "g".repeat(64), "A".repeat(64)]) {
      const steps = warm.steps.map((step) => (step.id === id ? { ...step, fingerprint } : step));
      await expect(h.controller.execute({ ...warm, steps }, h.driver)).rejects.toThrow();
    }
  }
  expect(h.open).not.toHaveBeenCalled();
  expect(h.executed()).toEqual([]);
});

it("rejects a skipped deployment when a new engine build is planned", async () => {
  const warm = plan(dev, "repeat");
  const h = harness();
  const steps = warm.steps.map((step): TaskStep =>
    step.id === "build" ? { ...step, status: "planned", reason: "inputs-changed" } : step,
  );
  expect(steps.find((step) => step.id === "deploy")?.status).toBe("up-to-date");
  await expect(h.controller.execute({ ...warm, steps }, h.driver)).rejects.toThrow();
  expect(h.open).not.toHaveBeenCalled();
  expect(h.executed()).toEqual([]);
});

it("never skips work on a plan missing the matching deployed artifacts or package decision", async () => {
  const warm = plan(release, "repeat");
  const h = harness();
  const missing = { ...warm, inputs: { ...warm.inputs, deployed: undefined } };
  const steps = warm.steps.map((s): TaskStep => (s.id === "prepare" ? { ...s, reason: "install" } : s));
  await expect(h.controller.execute(missing, h.driver)).rejects.toThrow(/deploy/);
  await expect(h.controller.execute({ ...warm, steps }, h.driver)).rejects.toThrow(/prepare/);
  expect(h.open).not.toHaveBeenCalled();
});

it("permits only one active execution and cancels the matching ID through the executor and cleanup", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const closing = Promise.withResolvers<void>();
  const releaseClose = Promise.withResolvers<void>();
  const h = harness(async (_cmd, _log, signal) => {
    started.resolve(signal!);
    return new Promise((resolve) =>
      signal!.addEventListener("abort", () => resolve({ ...ok, status: "canceled" }), { once: true }),
    );
  });
  h.close.mockImplementationOnce(async () => {
    closing.resolve();
    await releaseClose.promise;
  });
  const states: string[] = [];
  const input = plan(dev, "first");
  const pending = h.controller.execute(input, h.driver, (snapshot) => states.push(snapshot.status));
  const signal = await started.promise;
  const id = h.controller.activeId!;
  await expect(h.controller.execute(input, h.driver)).rejects.toThrow(/progress/);
  expect(h.controller.cancel("stale-id")).toBe(false);
  expect(signal.aborted).toBe(false);
  expect(h.controller.cancel(id)).toBe(true);
  expect(signal.aborted).toBe(true);
  expect(h.controller.cancel(id)).toBe(false);
  await closing.promise;
  expect(h.controller.activeId).toBe(id);
  releaseClose.resolve();
  const canceled = await pending;
  expect(canceled.id).toBe(id);
  expect(canceled.status).toBe("canceled");
  expect(canceled.tasks.every((t) => t.status === "canceled")).toBe(true);
  expect(states).toContain("canceling");
  expect(h.executed()).toEqual(["configure"]);
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.controller.activeId).toBeUndefined();
  expect(h.controller.cancel(id)).toBe(false);
});

it.each<CommandResult>([
  { status: "failed", exitCode: 17, signal: null },
  { status: "timed-out", exitCode: null, signal: "SIGKILL" },
  { status: "succeeded", exitCode: 1, signal: null },
])("halts after a failed process, timeout or inconsistent exit ($status, $exitCode)", async (failure) => {
  const h = harness(async ({ args }) => (args[0] === "build" ? failure : ok));
  const result = await h.controller.execute(plan(dev, "first"), h.driver);
  expect(h.executed()).toEqual(["configure", "prepare", "build"]);
  expect(result.status).toBe("failed");
  expect(result.error).toContain("build");
  expect(result.tasks[2]).toMatchObject({
    status: "failed",
    signal: failure.signal,
    exitCode: failure.exitCode,
  });
  expect(result.tasks.slice(3).every((t) => t.status === "blocked")).toBe(true);
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.controller.activeId).toBeUndefined();
});

it("reports open failures, releases the slot and never closes an unopened session", async () => {
  const h = harness();
  h.open.mockRejectedValueOnce(new Error("no workspace"));
  const single = plan(dev, "first", ["configure"]);
  const first = await h.controller.execute(single, h.driver);
  expect(first).toMatchObject({
    status: "failed",
    error: "no workspace",
    tasks: [{ id: "configure", status: "blocked" }],
  });
  expect(h.close).not.toHaveBeenCalled();
  expect(h.executed()).toEqual([]);
  const next = await h.controller.execute(single, h.driver);
  expect(next.id).not.toBe(first.id);
  expect(next.status).toBe("succeeded");
  expect(h.close).toHaveBeenCalledOnce();
});

it("reports a failed execution even when opening the driver throws an empty string", async () => {
  const h = harness();
  h.open.mockRejectedValueOnce("");
  const result = await h.controller.execute(plan(dev, "first", ["configure"]), h.driver);
  expect(result).toMatchObject({
    status: "failed",
    error: "Unknown execution error",
    tasks: [{ id: "configure", status: "blocked" }],
  });
  expect(h.executed()).toEqual([]);
  expect(h.close).not.toHaveBeenCalled();
  expect(h.controller.activeId).toBeUndefined();
});

it("preserves executor and cleanup failures, and never claims success after cleanup alone fails", async () => {
  const h = harness(async ({ args }) => {
    if (args[0] === "prepare") throw new Error("could not spawn");
    return ok;
  });
  h.close.mockRejectedValue(new Error("cleanup denied"));
  const failed = await h.controller.execute(plan(dev, "first"), h.driver);
  expect(failed.status).toBe("failed");
  expect(failed.error).toContain("could not spawn");
  expect(failed.error).toContain("cleanup denied");
  expect(failed.tasks[1]?.status).toBe("failed");
  expect(failed.tasks[2]?.status).toBe("blocked");
  const cleanup = await h.controller.execute(plan(dev, "first", ["configure"]), h.driver);
  expect(cleanup.status).toBe("failed");
  expect(cleanup.error).toContain("cleanup denied");
  expect(h.close).toHaveBeenCalledTimes(2);
});

it("bounds the retained log without reusing sequence numbers or truncating live delivery", async () => {
  const h = harness(async (_cmd, log) => {
    for (let i = 0; i < 500; i++) log(i % 2 ? "stdout" : "stderr", String(i));
    return ok;
  });
  const live: LogLine[] = [];
  const result = await h.controller.execute(plan(dev, "first", ["configure"]), h.driver, (_run, line) =>
    live.push(line),
  );
  expect(live.filter((l) => l.stream !== "system")).toHaveLength(500);
  expect(live.every((l, i) => l.sequence === i + 1)).toBe(true);
  expect(result.logs).toHaveLength(300);
  expect(result.droppedLogs).toBe(live.length - 300);
  expect(result.logs).toEqual(live.slice(-300));
});

it("isolates snapshots and detaches an observer that throws", async () => {
  const h = harness();
  let calls = 0;
  const result = await h.controller.execute(plan(dev, "first", ["build"]), h.driver, (snapshot) => {
    calls++;
    snapshot.tasks[0]!.status = "failed";
    throw new Error("view disposed");
  });
  expect(calls).toBe(1);
  expect(result.status).toBe("succeeded");
  expect(result.tasks.every((t) => t.status === "succeeded")).toBe(true);
  expect(h.close).toHaveBeenCalledOnce();
});
