import { expect, it } from "vitest";
import { readFacts, readRegistry } from "../../../examples/yolov8-tensorrt/workspace.ts";
import {
  assessObservation,
  parseDevice,
  sameJetsonProfile,
  parseObservation,
  parseProject,
  Resolver,
  type Observation,
} from "../src/index.ts";
import { dev, observed, release, yaml } from "./orin-fixture.ts";

const registry = readRegistry();
const resolver = new Resolver(registry, readFacts());
const project = parseProject(yaml);
function assess(patch: Partial<Observation> = {}) {
  const raw = parseObservation({ ...observed(), ...patch }, patch.deviceId ?? "local");
  return assessObservation(registry, resolver, project, raw);
}

it("bounds Jetson diagnostics and accepts only the matching tool path, major version and precision mode", () => {
  const raw = observed();
  const { jetson } = raw;
  const { device } = assess();
  expect(parseDevice(device)).toEqual(device);
  const legacy = {
    ...jetson.tool,
    path: "/usr/src/tensorrt/bin/trtexec",
    version: "10.3.0",
    precisionMode: "fp16-flag",
  };
  expect(parseObservation({ ...raw, jetson: { ...jetson, tool: legacy } }, "local").jetson?.tool).toEqual(
    legacy,
  );
  for (const patch of [
    { kernel: "invalid\n" },
    { userRuntime: true },
    { processTracking: "unknown" },
    { unknown: 1 },
    ...[
      { path: "/tmp/trtexec" },
      { version: "10.3" },
      { precisionMode: "fp16-flag" },
      { sha256: "invalid" },
      { flag: "--fp16" },
    ].map((change) => ({ tool: { ...jetson.tool, ...change } })),
  ]) {
    expect(() => parseDevice({ ...device, jetson: { ...jetson, ...patch } })).toThrow(TypeError);
    expect(() => parseObservation({ ...raw, jetson: { ...jetson, ...patch } }, "local")).toThrow(TypeError);
  }
  expect(() => parseObservation({ ...raw, architecture: "amd64" }, "local")).toThrow(TypeError);
  expect(() => parseObservation({ ...raw, deviceId: "orin-sample" }, "orin-sample")).toThrow(TypeError);
});

it("keeps the Engine gate separate from the two verified TensorRT 11 runtime packages", () => {
  const { device, report } = assess();
  expect(report).toMatchObject({ jetpack: "7.2.2", nominalMemoryMiB: 8192, jetson: observed().jetson });
  expect(report.warnings.join(" ")).toMatch(/inferred/);
  expect(report.environments).toMatchObject([
    { name: dev, matched: true, reuse: 5, install: 0 },
    { name: release, matched: false, stagingOnly: true, reuse: 2, install: 0 },
  ]);
  expect(device.engine).toBe("unknown");
  const result = resolver.resolve(project.environments.get(release)!.environment, {
    ...device,
    engine: "compatible",
  });
  if (!result.ok) throw Error(JSON.stringify(result.diagnostics));
  expect(result.install).toEqual([]);
  expect(result.reuse.map((row) => row.packageName).sort()).toEqual(["cuda-cudart-13-2", "libnvinfer11"]);
  expect(result.capabilities.every((c) => c.fileState === "digest-match")).toBe(true);
});

it.each(["version-mismatch", "digest-mismatch", "unmeasured", "missing-file", "missing-package"])(
  "blocks both environments without proposing APT when the runtime is %s",
  (state) => {
    const installed = observed()
      .installed.map((pkg) => {
        if (pkg.packageName !== "libnvinfer11" || !("files" in pkg)) return pkg;
        const { path } = pkg.files[0]!;
        if (state === "version-mismatch") return { ...pkg, packageVersion: "11.4.1" };
        if (state === "digest-mismatch")
          return { ...pkg, files: [{ path, present: true, sha256: "b".repeat(64) }] };
        return { ...pkg, files: [{ path, present: state === "unmeasured" }] };
      })
      .filter((pkg) => state !== "missing-package" || pkg.packageName !== "libnvinfer11");
    const { report } = assess({ installed });
    expect(report.capabilities.find((c) => c.packageName === "libnvinfer11")?.state).toBe(state);
    for (const env of report.environments) {
      expect(env.matched).toBe(false);
      expect(env.stagingOnly).toBeUndefined();
      expect(env.install).toBeUndefined();
      expect(env.diagnostics.join(" ")).toContain(state);
    }
  },
);

it("requires independent build tool evidence while allowing runtime staging without a compiler", () => {
  const { jetson, installed } = observed();
  for (const patch of [
    { jetson: { ...jetson, tool: undefined } },
    { jetson: { ...jetson, tool: { ...jetson.tool, sha256: "0".repeat(64) } } },
    { jetson: { ...jetson, tool: { ...jetson.tool, version: "11.4.0" } } },
    ...["libnvinfer-bin", "libnvonnxparsers11", "python3-libnvinfer"].map((name) => ({
      installed: installed.filter((pkg) => pkg.packageName !== name),
    })),
  ]) {
    expect(assess(patch).report.environments).toMatchObject([
      { name: dev, matched: false },
      { name: release, stagingOnly: true, reuse: 2, install: 0 },
    ]);
  }
});

it("rechecks the builder and runtime after approval without binding inference to a login session", () => {
  const { report } = assess();
  const raw = observed();
  expect(sameJetsonProfile(report, raw, true)).toBe(true);
  const changed = { ...raw, jetson: { ...raw.jetson, userRuntime: "discovered" as const } };
  expect(sameJetsonProfile(report, changed, true)).toBe(true);
  const noTool = { ...raw, jetson: { ...raw.jetson, tool: undefined } };
  expect(sameJetsonProfile(report, noTool, true)).toBe(false);
  expect(sameJetsonProfile(report, noTool, false)).toBe(true);
  for (const update of [
    { inventory: "partial" },
    { l4t: "39.2.1" },
    { jetpack: "6.2.1" },
    { installed: raw.installed.filter((pkg) => pkg.packageName !== "libnvinfer11") },
  ] satisfies Partial<Observation>[]) {
    expect(sameJetsonProfile(report, { ...raw, ...update }, false)).toBe(false);
  }
});

it("does not infer absence from a partial inventory", () => {
  const { report } = assess({
    inventory: "partial",
    installed: observed().installed.filter((pkg) => pkg.packageName !== "libnvinfer11"),
  });
  expect(report.capabilities.find((c) => c.packageName === "libnvinfer11")?.state).toBe("unmeasured");
  expect(report.environments.every((env) => !env.matched && !env.stagingOnly)).toBe(true);
});

it("retains BSP, inventory and platform gates and never unlocks the profile on a sample", () => {
  const { jetson, installed } = observed();
  for (const patch of [
    { installed: installed.filter((pkg) => pkg.packageName !== "nvidia-l4t-core") },
    { inventory: "partial" },
    { mode: "container" },
    { jetpack: "6.2.1" },
    { l4t: "39.2.1" },
    { jetson: { ...jetson, ubuntu: "22.04" } },
    { jetson: undefined },
    { deviceId: "orin-sample", jetson: undefined },
  ] satisfies Partial<Observation>[]) {
    expect(assess(patch).report.environments.every((env) => !env.matched && !env.stagingOnly)).toBe(true);
  }
});

it("never borrows unsupported capabilities or precision modes from another profile", () => {
  const { device } = assess();
  const env = project.environments.get(dev)!.environment;
  expect(resolver.resolve(env, { ...device, source: "simulated" }).ok).toBe(false);
  for (const need of [
    { phase: "build", capability: "tensorrt.engine.build", precision: "fp32" },
    { phase: "run", capability: "tensorrt.plugins" },
  ] as const) {
    expect(resolver.resolve({ ...env, needs: [need] }, device)).toMatchObject({
      ok: false,
      diagnostics: [{ code: "provider" }],
    });
  }
});
