import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseProject } from "@jetanvil/core";
import { parseMessage } from "../src/bridge.ts";
import { DiscoveryService } from "../src/discovery.ts";
import { Inputs, executionHint, initialView } from "../src/model.ts";
import { PreviewService } from "../src/preview.ts";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const yaml = readFileSync(join(dist, "data/jetanvil.yaml"), "utf8");
const client = new DiscoveryService(dist);
const service = new PreviewService(join(dist, "data"));
const dev = "orin-nano-dev",
  release = "orin-nano-release";
const signal = new AbortController().signal;

it("accepts only known device intents at the current revision", () => {
  for (const intent of [
    { type: "discover" },
    { type: "inspect", deviceId: "local" },
    { type: "inspect", deviceId: "orin-sample" },
    { type: "cancelProbe" },
    { type: "tab", tab: "device" },
    { type: "environment", name: release },
  ]) {
    expect(
      parseMessage({ ...intent, revision: 8, command: "unexpected", args: ["/bin/sh"], observation: {} }, 8),
    ).toEqual(intent);
    expect(parseMessage({ ...intent, revision: 7 }, 8)).toBeUndefined();
  }
  for (const bad of [
    { type: "inspect" },
    { type: "inspect", deviceId: "localhost" },
    { type: "inspect", deviceId: "/tmp/other" },
    { type: "environment", name: {} },
    { type: "probe", host: "address" },
  ])
    expect(parseMessage({ ...bad, revision: 8 }, 8)).toBeUndefined();
});

it("keeps Restricted Mode offline and disallows local inspection even without a UI", async () => {
  const absent = new DiscoveryService("/nonexistent/jetanvil");
  const choices = await absent.discover(false, signal);
  expect(choices.map((d) => d.id)).toEqual(["orin-sample"]);
  await expect(absent.inspect("local", false, signal)).rejects.toThrow(/Trust/);
  await expect(client.discover(true, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
});

it("reuses a Runner snapshot across environments and drops it on source or YAML change", () => {
  const inputs = new Inputs();
  const binding = {
    kind: "runner",
    deviceId: "local",
    observation: { installed: ["private-package"] },
    facts: { ranks: { private: 9 } },
  } as const;
  inputs.set(dev, { kind: "simulation", scenario: "first" });
  inputs.set(release, { kind: "imported", label: "old.json", device: {} });
  inputs.set(dev, binding);
  expect(inputs.get(release)).toBe(binding);
  const state = initialView(parseProject(yaml), release, inputs, ["prepare"], 1, false, "device");
  expect(state.source).toStrictEqual({ kind: "runner", deviceId: "local" });
  expect(JSON.stringify(state)).not.toMatch(/private|ranks|old.json/);
  inputs.invalidateImports();
  expect(inputs.get(release).kind).toBe("none");
  inputs.set(dev, binding);
  inputs.set(dev, { kind: "simulation", scenario: "repeat" });
  expect(inputs.get(release).kind).toBe("simulation");
});

it("uses the actual bundled Runner and real provider catalog for two independent Prepare resolutions", async () => {
  const catalog = JSON.parse(readFileSync(join(dist, "runner/catalog.json"), "utf8"));
  const binding = await client.inspect("orin-sample", false, signal);
  for (const environment of [dev, release]) {
    const preview = service.preview({ id: 1, yaml, environment, tasks: ["prepare"], binding });
    const report = preview.report!;
    expect(report.capabilities).toHaveLength(8);
    expect(catalog).toHaveLength(13);
    for (const row of report.capabilities) {
      expect(catalog).toContainEqual({ packageName: row.packageName, path: row.path });
      if (row.state === "verified") {
        expect(row.observedSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(row.expectedSha256).toBe(row.observedSha256);
      }
    }
    expect(preview.plan.ok).toBe(true);
    const result = preview.plan.resolution!;
    if (!result.ok) throw new Error("Expected a valid package plan");
    expect(result.install.length).toBe(environment === dev ? 6 : 0);
    expect(result.reuse).toHaveLength(39);
    expect(report.environments.find((e) => e.name === environment)).toMatchObject({
      matched: true,
      install: result.install.length,
      reuse: 39,
    });
    const inputs = new Inputs();
    inputs.set(environment, binding);
    const state = initialView(parseProject(yaml), environment, inputs, ["prepare"], 1, false, "device");
    expect(executionHint({ ...state, loading: false, preview }, true, true)).toMatch(/read-only/);
    expect(JSON.stringify(preview)).not.toContain('"installed":[');
  }
});

it("does not transfer a simulated compatible Engine to a changed workload or an observed host", async () => {
  const binding = await client.inspect("orin-sample", true, signal);
  const request = { id: 2, yaml, environment: release, binding };
  const repoYaml = readFileSync(
    new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url),
    "utf8",
  );
  const same = service.preview({ ...request, tasks: ["deploy"], yaml: repoYaml });
  expect(same.plan.ok).toBe(true);
  expect(same.plan.steps.some((s) => s.id === "build")).toBe(false);
  const changed = service.preview({
    ...request,
    tasks: ["prepare"],
    yaml: yaml.replace("yolov8.onnx", "changed.onnx"),
  });
  expect(changed.plan.diagnostics[0]?.code).toBe("engine");
  expect(changed.device?.engine).toBe("unknown");
  const observed = service.preview({
    ...request,
    tasks: ["prepare"],
    binding: {
      ...binding,
      deviceId: "local",
      observation: { ...(binding.observation as object), deviceId: "local" },
    },
  });
  expect(observed.device?.source).toBe("observed");
  expect(observed.plan.diagnostics[0]?.code).toBe("engine");
  expect(() =>
    service.preview({ ...request, tasks: ["prepare"], binding: { ...binding, deviceId: "local" } }),
  ).toThrow(/observation/);
});
