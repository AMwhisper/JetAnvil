import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { empty, snapshotId } from "../../../examples/yolov8-tensorrt/project.ts";
import { buildFingerprint, deployFingerprint, isDeviceId, isSha256 } from "../src/fingerprint.ts";
import {
  parseProject,
  Registry,
  Resolver,
  selectEnvironment,
  type Plan,
  type ProjectEnvironment,
} from "../src/index.ts";

const example = new URL("../../../examples/yolov8-tensorrt/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, example), "utf8");
const resolver = new Resolver(
  new Registry(JSON.parse(read("../../data/snapshots/registry-v2-jetpack-6.2.1.json")), snapshotId),
  JSON.parse(read("debian-facts.json")),
);
const project = parseProject(read("jetanvil.yaml"));
const dev = selectEnvironment(project);
const release = selectEnvironment(project, "orin-nano-release");
const model = "1".repeat(64);
const engine = "2".repeat(64);
const app = "3".repeat(64);
const device = "board-a";

function resolve(entry: ProjectEnvironment, rows: Plan["install"] = []) {
  const installed = rows.map(({ packageName, packageVersion, architecture }) => ({
    packageName,
    packageVersion,
    architecture,
  }));
  const result = resolver.resolve(entry.environment, { ...empty, engine: "compatible", installed });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

const cold = resolve(dev);
const build = (plan = cold, entry = dev) => buildFingerprint(entry, plan, model, device);
const deploy = (plan = cold, entry = dev) => deployFingerprint(entry, plan, engine, app, device);

it("preserves the v1 format across single/multi YAML, renames and equivalent inputs", () => {
  const single = selectEnvironment(parseProject(read("single/jetanvil.yaml")));
  const renamed = { ...single, model: { ...single.model!, path: "moved.onnx" } };
  expect(build()).toBe("742d881aceb1e7cf7c75269c85b408e85880a544bfaa9d5d018520975fe27aa1");
  expect(deploy()).toBe("7ab32a76241c4bfd46760b5945df5e62e6049c6b37338e1638718c4e7d1ce2b3");
  expect(build(resolve(renamed), renamed)).toBe(build());
  expect(deploy(resolve(renamed), renamed)).toBe(deploy());
});

it("ignores ordering, install vs coordinate reuse, diagnostics and evidence metadata", () => {
  for (const entry of [dev, release]) {
    const first = resolve(entry);
    for (const prior of [resolve(release), first]) {
      const warm = resolve(entry, prior.install);
      warm.install.reverse();
      warm.reuse.reverse();
      warm.capabilities.reverse();
      warm.capabilities[0]!.evidenceRefs = ["updated"];
      warm.target = Object.fromEntries(Object.entries(warm.target).reverse()) as Plan["target"];
      expect(warm.reuse.length).toBeGreaterThan(0);
      expect(deploy(warm, entry)).toBe(deploy(first, entry));
      if (entry === dev) expect(build(warm)).toBe(build());
    }
  }
});

it("distinguishes recipe inputs from the actual deployed artifacts", () => {
  expect(buildFingerprint(dev, cold, app, device)).not.toBe(build());
  expect(deployFingerprint(dev, cold, app, engine, device)).not.toBe(deploy());
  expect(deployFingerprint(dev, cold, engine, model, device)).not.toBe(deploy());
  expect(deployFingerprint(dev, cold, model, app, device)).not.toBe(deploy());
  const changes: ProjectEnvironment[] = [
    { ...dev, model: { ...dev.model!, opset: 18 } },
    { ...dev, model: { ...dev.model!, inputShape: [1, 3, 320, 640] } },
    { ...dev, inference: { ...dev.inference!, precision: "fp32" } },
    { ...dev, inference: { ...dev.inference!, plugins: true } },
  ];
  for (const change of changes) {
    expect(build(cold, change)).not.toBe(build());
    expect(deploy(cold, change)).toBe(deploy());
  }
  const plugins = selectEnvironment(parseProject(read("jetanvil.yaml"), { plugins: true }));
  expect(deploy(resolve(plugins), plugins)).not.toBe(deploy());
});

it("scopes fingerprints to the physical device, target and frozen snapshot", () => {
  expect(buildFingerprint(dev, cold, model, "board-b")).not.toBe(build());
  expect(deployFingerprint(dev, cold, engine, app, "board-b")).not.toBe(deploy());
  for (const plan of [
    { ...cold, snapshotId: "another-snapshot" },
    { ...cold, target: { ...cold.target, platformRef: "another-l4t" } },
  ]) {
    const entry = { ...dev, environment: { ...dev.environment, target: plan.target } };
    expect(build(plan, entry)).not.toBe(build());
    expect(deploy(plan, entry)).not.toBe(deploy());
  }
  const renamed = { ...dev, environment: { ...dev.environment, name: "staging" } };
  expect(deploy(resolve(renamed), renamed)).not.toBe(deploy());
});

it("tracks each task's providers and transitive DEB dependencies independently", () => {
  const builder = structuredClone(cold);
  builder.capabilities.find((c) => c.capability === "tensorrt.engine.build")!.fileSha256 = model;
  expect(build(builder)).not.toBe(build());
  expect(deploy(builder)).toBe(deploy());
  const runtime = structuredClone(cold);
  runtime.capabilities.find((c) => c.capability === "cuda.runtime")!.providerId = "other-provider";
  expect(build(runtime)).toBe(build());
  expect(deploy(runtime)).not.toBe(deploy());
  const shared = structuredClone(cold);
  shared.install.find((p) => p.packageName === "libc6")!.packageVersion = "2.40";
  expect(build(shared)).not.toBe(build());
  expect(deploy(shared)).not.toBe(deploy());
  const development = structuredClone(cold);
  development.install.find((p) => p.packageName === "libnvinfer-lean10")!.artifactRef = "different";
  expect(build(development)).not.toBe(build());
  expect(deploy(development)).toBe(deploy());
});

it("rejects malformed identities, mismatched environments and release builds", () => {
  for (const value of [null, 42, "", " ", " board", "a\0b", "a\nb", "x".repeat(257)]) {
    expect(isDeviceId(value)).toBe(false);
  }
  for (const value of [model + "\n", "A".repeat(64), "z".repeat(64), model.slice(1), [model]]) {
    expect(isSha256(value)).toBe(false);
  }
  expect(() => buildFingerprint(dev, cold, "bad", device)).toThrow(/model/);
  expect(() => deployFingerprint(dev, cold, "", app, device)).toThrow(/engine/);
  expect(() => deployFingerprint(dev, cold, engine, "", device)).toThrow(/application/);
  expect(() => buildFingerprint(dev, cold, model, "")).toThrow(/device/);
  expect(() => deploy(cold, release)).toThrow(/mismatch/);
  expect(() => build({ ...cold, target: { ...cold.target, platformRef: "another-l4t" } })).toThrow(
    /target mismatch/,
  );
  expect(() =>
    deploy({ ...cold, capabilities: cold.capabilities.filter((c) => c.phase === "build") }),
  ).toThrow(/Missing plan provider/);
  expect(() => build(resolve(release), release)).toThrow(/build environment/);
});
