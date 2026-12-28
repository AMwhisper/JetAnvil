import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { empty } from "../../../examples/yolov8-tensorrt/project.ts";
import { readResolver } from "../../../examples/yolov8-tensorrt/workspace.ts";
import {
  buildFingerprint,
  deployFingerprint,
  parseLifecycleInputs,
  parseProject,
  planLifecycle,
  selectEnvironment,
  type Device,
  type LifecycleInputs,
  type LifecyclePlan,
  type TaskName,
} from "../src/index.ts";

const yaml = readFileSync(
  new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url),
  "utf8",
);
const project = parseProject(yaml);
const dev = project.defaultEnvironment;
const release = "orin-nano-release";
const resolver = readResolver();
const deviceId = "board-1";
const modelSha256 = "a".repeat(64);
const engineSha256 = "b".repeat(64);
const applicationSha256 = "c".repeat(64);
const inputs = { deviceId, modelSha256, engineSha256, applicationSha256 };
const device: Device = { ...empty, engine: "compatible" };

function step(plan: LifecyclePlan, id: TaskName) {
  const task = plan.steps.find((s) => s.id === id);
  if (!task) throw new Error("Missing task " + id);
  return task;
}

function prior(environment = dev) {
  const entry = selectEnvironment(project, environment);
  const plan = resolver.resolve(entry.environment, device);
  if (!plan.ok) throw new Error("Missing reference solution");
  const installed = plan.install.map(({ packageName, packageVersion, architecture }) => ({
    packageName,
    packageVersion,
    architecture,
  }));
  const previous: NonNullable<LifecycleInputs["previous"]> = {
    version: 1,
    deviceId,
    source: "simulated",
    project: project.name,
    environment,
    deploy: {
      status: "succeeded",
      fingerprint: deployFingerprint(entry, plan, engineSha256, applicationSha256, deviceId),
    },
  };
  if (environment === dev)
    previous.build = {
      status: "succeeded",
      fingerprint: buildFingerprint(entry, plan, modelSha256, deviceId),
      engineSha256,
    };
  return {
    resolver,
    device: { ...device, installed },
    inputs: { ...inputs, previous, deployed: { engineSha256, applicationSha256 } },
  };
}

it("configures without a resolver, and explicitly prepares the whole environment without file inputs", () => {
  const config = planLifecycle(project, { environment: release, tasks: ["configure"] });
  expect(config.steps.map((s) => s.id)).toEqual(["configure"]);
  expect(config.configuration.inference?.engine).toBe("existing");
  expect(config.resolution).toBeUndefined();
  const plan = planLifecycle(project, { tasks: ["prepare"] }, { resolver, device });
  expect(plan.resolution?.ok && plan.resolution.install).toHaveLength(45);
  expect(plan.steps.map((s) => s.id)).toEqual(["configure", "prepare"]);
  expect(() => planLifecycle(project, { tasks: [] })).toThrow(/one task/);
  expect(() => planLifecycle(project, { tasks: ["other" as TaskName] })).toThrow(/Unknown task/);
});

it.each([false, true])(
  "reuses a standalone build across the larger deployment closure (plugins=%s)",
  (plugins) => {
    const current = parseProject(yaml, { plugins });
    const build = planLifecycle(
      current,
      { tasks: ["build"] },
      { resolver, device: empty, inputs: { deviceId, modelSha256 } },
    );
    if (!build.resolution?.ok) throw new Error("build must resolve");
    expect(build.resolution.install).toHaveLength(41);
    expect(build.resolution.capabilities.every((c) => c.phase === "build")).toBe(true);
    const fingerprint = step(build, "build").fingerprint!;
    const installed = build.resolution.install.map(({ packageName, packageVersion, architecture }) => ({
      packageName,
      packageVersion,
      architecture,
    }));
    const deploy = planLifecycle(
      current,
      { tasks: ["deploy"] },
      {
        resolver,
        device: { ...empty, installed },
        inputs: {
          ...inputs,
          previous: {
            version: 1,
            source: "simulated",
            project: project.name,
            environment: dev,
            deviceId,
            build: { status: "succeeded", fingerprint, engineSha256 },
          },
        },
      },
    );
    expect(deploy.resolution?.ok && deploy.resolution.install).toHaveLength(4);
    expect(step(deploy, "build")).toMatchObject({ status: "up-to-date", fingerprint });
    expect(step(deploy, "deploy")).toMatchObject({ status: "planned", reason: "no-receipt" });
    expect(step(deploy, "deploy").fingerprint).toMatch(/^[0-9a-f]{64}$/);
  },
);

it("isolates verify-only capabilities until explicitly required", () => {
  const current = parseProject(
    yaml.replace("run: [cuda.runtime]", "run: [cuda.runtime]\n    verify: [future.validation]"),
  );
  const context = { resolver, device, inputs };
  const run = planLifecycle(current, { tasks: ["run"] }, context);
  expect(run.ok).toBe(true);
  expect(run.steps.map((s) => s.id)).toEqual(["configure", "prepare", "build", "deploy", "run"]);
  const verify = planLifecycle(current, { tasks: ["verify"] }, context);
  expect(verify.ok).toBe(false);
  expect(verify.steps.some((s) => s.id === "run")).toBe(false);
  expect(verify.diagnostics[0]?.code).toBe("provider");
  expect(verify.steps.slice(1).every((s) => s.status === "blocked")).toBe(true);
  expect(planLifecycle(current, { tasks: ["prepare", "run"] }, context).ok).toBe(false);
});

it("keeps non-inference projects usable for configuration and preparation only", () => {
  const current = parseProject(`version: 1
project: {name: utility}
target: {hardware: jetson-orin-nano-series, jetpack: "6.2.1", l4t: "36.4.4"}
capabilities: {run: [cuda.runtime]}
`);
  expect(planLifecycle(current, { tasks: ["prepare"] }, { resolver, device }).ok).toBe(true);
  const plan = planLifecycle(current, { tasks: ["deploy"] }, { resolver, device, inputs });
  expect(plan.diagnostics[0]?.code).toBe("task");
  expect(plan.steps).toHaveLength(0);
});

it("never treats the previous or stale output as a predicted new Engine", () => {
  const cold = planLifecycle(project, { tasks: ["deploy"] }, { resolver, device, inputs });
  expect(step(cold, "build").reason).toBe("no-receipt");
  expect(step(cold, "deploy").reason).toBe("awaiting-build");
  expect(step(cold, "deploy")).not.toHaveProperty("fingerprint");
  const warm = prior();
  for (const [patch, reason] of [
    [{ modelSha256: engineSha256 }, "inputs-changed"],
    [{ engineSha256: undefined }, "output-missing"],
    [{ engineSha256: modelSha256 }, "output-changed"],
  ] as const) {
    const plan = planLifecycle(
      project,
      { tasks: ["deploy"] },
      { ...warm, inputs: { ...warm.inputs, ...patch } },
    );
    expect(step(plan, "build")).toMatchObject({ status: "planned", reason });
    expect(step(plan, "deploy").reason).toBe("awaiting-build");
    expect(step(plan, "deploy")).not.toHaveProperty("fingerprint");
  }
  const rejected = planLifecycle(
    project,
    { tasks: ["build"] },
    { ...warm, device: { ...warm.device, engine: "incompatible" } },
  );
  expect(step(rejected, "build").reason).toBe("engine-rejected");
});

it.each([dev, release])(
  "checks both deployed outputs and limits application changes to deploy for %s",
  (environment) => {
    const warm = prior(environment);
    for (const [patch, reason] of [
      [{ applicationSha256: modelSha256 }, "inputs-changed"],
      [{ deployed: undefined }, "output-missing"],
      [{ deployed: { engineSha256: modelSha256, applicationSha256 } }, "output-changed"],
      [{ deployed: { engineSha256, applicationSha256: modelSha256 } }, "output-changed"],
    ] as const) {
      const plan = planLifecycle(
        project,
        { environment, tasks: ["run"] },
        { ...warm, inputs: { ...warm.inputs, ...patch } },
      );
      expect(step(plan, "prepare").status).toBe("up-to-date");
      if (environment === dev) expect(step(plan, "build").status).toBe("up-to-date");
      expect(step(plan, "deploy")).toMatchObject({ status: "planned", reason });
      expect(step(plan, "run").status).toBe("planned");
    }
  },
);

it("isolates successful receipts by project, environment, device and inventory source", () => {
  const warm = prior();
  const previous = warm.inputs.previous;
  for (const patch of [
    { project: "another" },
    { environment: release },
    { deviceId: "board-2" },
    { source: "observed" as const },
  ]) {
    const plan = planLifecycle(
      project,
      { tasks: ["deploy"] },
      { ...warm, inputs: { ...warm.inputs, previous: { ...previous, ...patch } } },
    );
    expect(step(plan, "build").reason).toBe("no-receipt");
  }
  const releasePlan = planLifecycle(project, { environment: release, tasks: ["deploy"] }, warm);
  expect(step(releasePlan, "deploy").reason).toBe("no-receipt");
});

it.each([undefined, "missing", "unknown", "incompatible"] as const)(
  "blocks release even with matching receipts for engine=%s",
  (engine) => {
    const warm = prior(release);
    const plan = planLifecycle(
      project,
      { environment: release, tasks: ["verify"] },
      { ...warm, device: { ...warm.device, engine } },
    );
    expect(plan.ok).toBe(false);
    expect(plan.diagnostics[0]?.code).toBe("engine");
    expect(plan.steps.map((s) => s.id)).toEqual(["configure", "prepare", "deploy", "verify"]);
    expect(step(plan, "verify").status).toBe("blocked");
  },
);

it("requires each digest only at its consuming step, with no fallback to synthetic inputs", () => {
  const deploy = { tasks: ["deploy"] as const };
  for (const [environment, field, id] of [
    [dev, "deviceId", "build"],
    [dev, "modelSha256", "build"],
    [dev, "applicationSha256", "deploy"],
    [release, "engineSha256", "deploy"],
  ] as const) {
    const plan = planLifecycle(
      project,
      { ...deploy, environment },
      { resolver, device, inputs: { ...inputs, [field]: undefined } },
    );
    expect(plan.ok).toBe(false);
    expect(step(plan, id).reason).toBe("missing-input");
    expect(plan.diagnostics[0]?.message).toContain(field);
  }
  expect(
    planLifecycle(
      project,
      { ...deploy, environment: release },
      { resolver, device, inputs: { deviceId, engineSha256, applicationSha256 } },
    ).ok,
  ).toBe(true);
});

it("validates state envelopes, digests and success receipts before reuse", () => {
  const value = prior().inputs;
  const { previous } = value;
  expect(parseLifecycleInputs(JSON.parse(JSON.stringify(value)))).toEqual(value);
  for (const bad of [
    null,
    [],
    { modelSha256: "abc" },
    { applicationSHA256: applicationSha256 },
    { deviceId: " " },
    { deployed: { engineSha256 } },
    { previous: { ...previous, version: 2 } },
    { previous: { ...previous, source: "other" } },
    { previous: { ...previous, build: previous.deploy } },
    { previous: { ...previous, deploy: { ...previous.deploy, status: "failed" } } },
    { previous: { ...previous, deploy: { ...previous.deploy, status: "unknown" } } },
  ])
    expect(() => parseLifecycleInputs(bad)).toThrow(TypeError);
});

it("is deterministic, deduplicates requests and leaves caller-owned observations unchanged", () => {
  const warm = prior();
  const original = structuredClone({ inputs: warm.inputs, device: warm.device });
  const plan = planLifecycle(project, { tasks: ["verify", "run", "verify"] }, warm);
  expect(plan).toStrictEqual(planLifecycle(project, { tasks: ["run", "verify"] }, warm));
  expect(plan.requested).toEqual(["run", "verify"]);
  expect(plan.steps.map((s) => s.status)).toEqual([
    "planned",
    "up-to-date",
    "up-to-date",
    "up-to-date",
    "planned",
    "planned",
  ]);
  expect(plan.inputs).not.toHaveProperty("previous");
  expect(Object.isFrozen(plan.inputs?.deployed)).toBe(true);
  expect(Object.isFrozen(step(plan, "deploy"))).toBe(true);
  expect({ inputs: warm.inputs, device: warm.device }).toEqual(original);
  expect(Object.isFrozen(warm.inputs.deployed)).toBe(false);
});
