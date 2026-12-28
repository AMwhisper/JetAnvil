import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller, localRehearsal, type Execution, type TaskDriver } from "@jetanvil/controller";
import type { LifecyclePlan, TaskName } from "@jetanvil/core";
import { expect, it, vi } from "vitest";
import { PreviewService } from "../src/preview.ts";
import type { Scenario } from "../src/protocol.ts";

const data = fileURLToPath(new URL("../dist/data", import.meta.url));
const script = fileURLToPath(new URL("../dist/rehearsal.cjs", import.meta.url));
const yaml = readFileSync(join(data, "jetanvil.yaml"), "utf8");
const service = new PreviewService(data);
const dev = "orin-nano-dev";
const release = "orin-nano-release";

function preview(environment: string, scenario: Scenario, tasks: TaskName[] = ["run", "verify"]) {
  return service.preview({ id: 1, yaml, environment, tasks, binding: { kind: "simulation", scenario } }).plan;
}

// Intercept command creation between real child processes. Every step must use
// the same temporary directory, which must be gone when the controller returns.
async function rehearse(
  plan: LifecyclePlan,
  options: { before?: (task: TaskName, cwd: string) => void; cancelOnOutput?: boolean } = {},
) {
  const local = localRehearsal(script, yaml);
  const controller = new Controller();
  const launched: TaskName[] = [];
  const directories = new Set<string>();
  const driver: TaskDriver = {
    async open(input, signal) {
      const session = await local.open(input, signal);
      return {
        close: () => session.close(),
        command(step) {
          const command = session.command(step);
          directories.add(command.cwd);
          options.before?.(step.id, command.cwd);
          launched.push(step.id);
          return command;
        },
      };
    },
  };
  const result = await controller.execute(plan, driver, (snapshot, line) => {
    if (options.cancelOnOutput && line.stream === "stdout") controller.cancel(snapshot.id);
  });
  expect(directories.size, result.error).toBe(1);
  for (const cwd of directories) expect(existsSync(cwd)).toBe(false);
  expect(controller.activeId).toBeUndefined();
  return { result, launched };
}

function stdout(result: Execution, task: TaskName) {
  return result.logs
    .filter((line) => line.task === task && line.stream === "stdout")
    .map((line) => line.text);
}

it.each([
  [dev, "after-release", ["configure", "prepare", "build", "deploy", "run", "verify"]],
  [release, "after-release", ["configure", "deploy", "run", "verify"]],
  [dev, "model-changed", ["configure", "build", "deploy", "run", "verify"]],
  [dev, "repeat", ["configure", "run", "verify"]],
  [release, "repeat", ["configure", "run", "verify"]],
] as const)(
  "executes the bundled run and verify tasks for %s (%s)",
  async (environment, scenario, expected) => {
    const plan = preview(environment, scenario);
    const { result, launched } = await rehearse(plan);
    expect(result.status, result.error).toBe("succeeded");
    expect(launched).toEqual(expected);
    expect(result.tasks.map(({ id, status, exitCode }) => [id, status, exitCode])).toEqual(
      plan.steps.map((step) =>
        step.status === "up-to-date" ? [step.id, "skipped", undefined] : [step.id, "succeeded", 0],
      ),
    );
    expect(stdout(result, "run").join("\n")).toMatch(/input checksum [a-f0-9]{64}/);
    expect(stdout(result, "verify").join("\n")).toContain(
      (environment === dev ? 45 : 39) + " package coordinates",
    );
    if (environment === dev && scenario === "after-release") {
      expect(stdout(result, "prepare")).toContainEqual(expect.stringContaining("add 6 · reuse 39"));
    }
    if (environment === dev && scenario !== "repeat") {
      const output = stdout(result, "build").join("\n");
      expect(output).toContain("fp16");
      expect(output).toMatch(/Built fixture SHA-256 [a-f0-9]{64}/);
      if (scenario === "model-changed") {
        const previous = plan.inputs?.engineSha256;
        expect(previous).toMatch(/^[a-f0-9]{64}$/);
        expect(output).not.toContain(previous);
      }
    }
  },
);

it("blocks an incompatible release engine before opening a rehearsal directory", async () => {
  const plan = preview(release, "model-changed");
  expect(plan.diagnostics[0]?.code).toBe("engine");
  const local = localRehearsal(script, yaml);
  const open = vi.spyOn(local, "open");
  await expect(new Controller().execute(plan, local)).rejects.toThrow(/blockers/);
  expect(open).not.toHaveBeenCalled();
});

it("rejects observed inventory and a relative worker path at the local driver boundary", async () => {
  const plan = preview(dev, "after-release");
  if (!plan.resolution?.ok) throw new Error("Expected a valid package plan");
  expect(() => localRehearsal("rehearsal.cjs", yaml)).toThrow(/absolute/);
  const observed: LifecyclePlan = { ...plan, resolution: { ...plan.resolution, source: "observed" } };
  const result = await new Controller().execute(observed, localRehearsal(script, yaml));
  expect(result.status).toBe("failed");
  expect(result.error).toMatch(/simulated plan/);
  expect(result.tasks.every((task) => task.status === "blocked")).toBe(true);
  expect(result.logs.every((line) => line.stream === "system")).toBe(true);
});

it("compares the supplied YAML to the pinned effective configuration before preparing packages", async () => {
  const plan = preview(dev, "first");
  const changed = yaml.replace("models/yolov8.onnx", "models/different.onnx");
  const result = await new Controller().execute(plan, localRehearsal(script, changed));
  expect(result.status).toBe("failed");
  expect(result.tasks[0]).toMatchObject({ id: "configure", status: "failed", exitCode: 1 });
  expect(result.tasks.slice(1).every((task) => task.status === "blocked")).toBe(true);
  expect(
    result.logs.some(
      (line) => line.stream === "stderr" && line.text.includes("Effective configuration changed"),
    ),
  ).toBe(true);
});

it.each([
  ["configure", ["configure"], 0],
  ["prepare", ["configure", "prepare"], 45],
  ["build", ["configure", "prepare", "build"], 41],
] as const)("limits a standalone %s request to its own closure", async (task, order, packages) => {
  const { result, launched } = await rehearse(preview(dev, "first", [task]));
  expect(result.status, result.error).toBe("succeeded");
  expect(launched).toEqual(order);
  expect(stdout(result, "prepare").filter((line) => line.startsWith("+ "))).toHaveLength(packages);
});

it("stops on live configure output and removes the interrupted rehearsal", async () => {
  const { result, launched } = await rehearse(preview(dev, "first"), { cancelOnOutput: true });
  expect(result.status).toBe("canceled");
  expect(launched).toEqual(["configure"]);
  expect(result.tasks.every((task) => task.status === "canceled")).toBe(true);
});

it.each([
  [dev, "deploy", "engine.fixture", "Missing or changed engine output", ["run", "verify"]],
  [release, "verify", "deployment/app", "Deployed application mismatch", []],
] as const)(
  "rejects a corrupted artifact in %s at %s",
  async (environment, target, artifact, message, blocked) => {
    const { result, launched } = await rehearse(preview(environment, "first"), {
      before(task, cwd) {
        if (task === target) writeFileSync(join(cwd, artifact), "damaged", { flag: "r+" });
      },
    });
    expect(result.status).toBe("failed");
    expect(launched.at(-1)).toBe(target);
    expect(result.tasks.find((task) => task.id === target)).toMatchObject({ status: "failed", exitCode: 1 });
    expect(result.logs).toContainEqual(
      expect.objectContaining({ stream: "stderr", task: target, text: message }),
    );
    expect(result.tasks.filter((task) => task.status === "blocked").map((task) => task.id)).toEqual(blocked);
  },
);
