import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { openSync, closeSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { explain, lifecycleGraph, parseProject, planLifecycle, type TaskName } from "@jetanvil/core";
import { expect, it } from "vitest";
import { empty } from "../../../examples/yolov8-tensorrt/project.ts";
import { scenarios, simulate } from "../../../examples/yolov8-tensorrt/scenarios.ts";
import { readResolver } from "../../../examples/yolov8-tensorrt/workspace.ts";
import { PreviewService } from "../src/preview.ts";
import type { PreviewReply, PreviewRequest } from "../src/protocol.ts";

const dataDir = fileURLToPath(new URL("../dist/data", import.meta.url));
const example = fileURLToPath(new URL("../../../examples/yolov8-tensorrt", import.meta.url));
const yaml = readFileSync(join(example, "jetanvil.yaml"), "utf8");
const dev = "orin-nano-dev";
const release = "orin-nano-release";
const service = new PreviewService(dataDir);
const request: PreviewRequest = {
  id: 1,
  yaml,
  environment: dev,
  tasks: ["deploy"],
  binding: { kind: "simulation", scenario: "first" },
};

it("matches P2.6 steps, decisions, provider choices, costs, fingerprints and explanations for all 44 task previews", () => {
  const resolver = readResolver();
  const project = parseProject(yaml);
  let count = 0;
  for (const [environment, entry] of project.environments) {
    for (const scenario of scenarios) {
      const context = simulate(resolver, project, entry, scenario);
      for (const { id } of lifecycleGraph(entry.inference!.engine).nodes) {
        const tasks: TaskName[] = [id];
        const { plan, explanations } = service.preview({
          ...request,
          environment,
          tasks,
          binding: { kind: "simulation", scenario },
        });
        const expected = planLifecycle(project, { environment, tasks }, context);
        expect(plan).toStrictEqual(expected);
        const r = expected.resolution;
        if (r?.ok) {
          expect(Object.keys(explanations)).toHaveLength(r.install.length + r.reuse.length);
          for (const row of [...r.install, ...r.reuse]) {
            expect(explanations[row.packageName]).toStrictEqual(explain(r, row.packageName));
          }
        } else expect(explanations).toEqual({});
        count++;
      }
    }
  }
  expect(count).toBe(44);
});

it("maps unsaved YAML origins and inherited values without loading a snapshot or defaulting to simulation", () => {
  const offline = new PreviewService(join(dataDir, "missing"));
  const config: PreviewRequest = {
    ...request,
    environment: release,
    yaml: "# unsaved\n" + yaml,
    tasks: ["configure"],
    binding: { kind: "none" },
  };
  const preview = offline.preview(config);
  expect(preview.lineage).toEqual([dev, release]);
  expect(preview.fields).toContainEqual(
    expect.objectContaining({
      path: "/inference/engine",
      value: "existing",
      origin: "/environments/orin-nano-release/inference/engine",
      line: 37,
      column: 15,
    }),
  );
  expect(preview.fields).toContainEqual(
    expect.objectContaining({
      path: "/inference/precision",
      value: "fp16",
      origin: "/defaults/inference/precision",
      line: 24,
    }),
  );
  expect(preview.fields).toContainEqual({ path: "/target/channel", value: "ga" });
  expect(preview.device).toBeUndefined();
  expect(preview.plan.resolution).toBeUndefined();
  expect(() => offline.preview({ ...config, tasks: ["deploy"] })).toThrow(/device inventory/);
});

it("preserves standalone build scope, single-environment defaults, and unsupported release tasks", () => {
  const single = readFileSync(join(example, "single/jetanvil.yaml"), "utf8");
  const { plan, fields } = service.preview({ ...request, yaml: single, tasks: ["build"] });
  expect(plan.resolution?.ok && plan.resolution.install.length).toBe(41);
  expect(fields).toContainEqual({ path: "/inference/plugins", value: "false" });
  expect(fields).toContainEqual(
    expect.objectContaining({ path: "/target/hardware", origin: "/target/hardware" }),
  );
  const rejected = service.preview({ ...request, environment: release, tasks: ["build"] });
  expect(rejected.plan.ok).toBe(false);
  expect(rejected.plan.steps).toHaveLength(0);
  expect(rejected.plan.diagnostics[0]?.code).toBe("task");
});

it("uses imported data alone and does not reuse another inventory's facts", () => {
  const binding = { kind: "imported" as const, label: "device", device: { ...empty, engine: "missing" } };
  const noInputs = service.preview({ ...request, binding });
  expect(noInputs.plan.diagnostics[0]?.code).toBe("input");
  expect(noInputs.device?.deviceId).toBeUndefined();
  const blocked = service.preview({ ...request, environment: release, binding });
  expect(blocked.plan.diagnostics[0]?.code).toBe("engine");
  const custom = {
    ...binding,
    device: { ...empty, engine: "compatible" },
    inputs: {
      deviceId: "board-a",
      engineSha256: "a".repeat(64),
      applicationSha256: "b".repeat(64),
    },
    facts: JSON.parse(readFileSync(join(example, "debian-facts.json"), "utf8")),
  };
  const ready = service.preview({ ...request, environment: release, binding: custom });
  expect(ready.plan.ok).toBe(true);
  expect(ready.device?.deviceId).toBe("board-a");
  custom.facts.snapshotId = "different";
  expect(() => service.preview({ ...request, binding: custom })).toThrow(/snapshotId/);
  expect(() =>
    service.preview({ ...request, binding: { ...binding, inputs: { modelSha256: "invalid" } } }),
  ).toThrow(/SHA-256/);
  expect(service.preview(request).plan.ok).toBe(true);
});

it("checks resource bytes on first use and reuses verified indexes", () => {
  const dir = mkdtempSync(join(tmpdir(), "jetanvil-resources-"));
  try {
    const local = new PreviewService(dir);
    for (const name of ["registry-v2-jetpack-6.2.1.json", "debian-facts.json"]) {
      writeFileSync(join(dir, name), "{}");
      expect(() => local.preview(request)).toThrow("SHA-256 mismatch for bundled " + name);
      copyFileSync(join(dataDir, name), join(dir, name));
    }
    expect(local.preview(request).plan.ok).toBe(true);
    writeFileSync(join(dir, "debian-facts.json"), "{}");
    expect(local.preview(request).plan.ok).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function p26Plans() {
  // Capture the entire CLI response without IPC sockets or a stdout buffer limit.
  const dir = mkdtempSync(join(tmpdir(), "jetanvil-cli-"));
  const output = join(dir, "plans.json");
  const fd = openSync(output, "w");
  try {
    execFileSync(
      process.execPath,
      [
        join(example, "lifecycle.ts"),
        "--json",
        "--all",
        "--scenario",
        "after-release",
        "--task",
        "verify",
        "--task",
        "run",
      ],
      { stdio: ["ignore", fd, "inherit"] },
    );
    return JSON.parse(readFileSync(output, "utf8")).plans;
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

it("runs the packaged worker independently and returns the CLI's full JSON after an invalid request", async () => {
  const plans = p26Plans();
  const worker = new Worker(new URL("../dist/worker.cjs", import.meta.url), { workerData: { dataDir } });
  async function send(input: PreviewRequest): Promise<PreviewReply> {
    const answer = once(worker, "message");
    worker.postMessage(input);
    return (await answer)[0];
  }
  try {
    const invalid = await send({ ...request, yaml: "version: 1\nversion: 1\n" });
    expect(invalid).toMatchObject({ id: 1, error: expect.stringContaining("yaml-duplicate") });
    for (const [index, environment] of [dev, release].entries()) {
      const id = index + 2;
      const reply = await send({
        ...request,
        id,
        environment,
        tasks: ["verify", "run"],
        binding: { kind: "simulation", scenario: "after-release" },
      });
      expect(reply.id).toBe(id);
      if ("error" in reply) throw new Error(reply.error);
      expect(JSON.parse(JSON.stringify(reply.result.plan))).toStrictEqual(plans[environment]);
    }
  } finally {
    await worker.terminate();
  }
});
