import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { snapshotId, target } from "../../../examples/yolov8-tensorrt/project.ts";
import { readProject, readResolver } from "../../../examples/yolov8-tensorrt/workspace.ts";
import { assessObservation, parseObservation, Registry, type Observation } from "../src/index.ts";

const json = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const registry = new Registry(json("../../../data/snapshots/registry-v2-jetpack-6.2.1.json"), snapshotId);
const resolver = readResolver();
const project = readProject(new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url));
const sample = parseObservation(json("../../../examples/yolov8-tensorrt/orin-sample.json"), "orin-sample");
const local = { deviceId: "local" } as const;
const dev = "orin-nano-dev",
  release = "orin-nano-release";

function assess(patch: Partial<Observation> = {}, sampleWorkload = true) {
  const raw = parseObservation({ ...sample, ...patch }, patch.deviceId ?? sample.deviceId);
  return assessObservation(registry, resolver, project, raw, sampleWorkload);
}

it("accepts only the requested Runner identity and bounded, typed observations", () => {
  for (const bad of [
    null,
    [],
    { ...sample, deviceId: "local" },
    { ...sample, source: "observed" },
    { ...sample, engine: "compatible" },
    { ...sample, target },
    { ...sample, capturedAt: "2025-15-77T00:00:00Z" },
    { ...sample, capturedAt: "2025-07-01" },
    { ...sample, mode: "ssh" },
    { ...sample, architecture: "arm64\n" },
    { ...sample, model: "a".repeat(1025) },
    { ...sample, memoryMiB: -1 },
    { ...sample, freeBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...sample, warnings: ["bad\0warning"] },
    { ...sample, compatible: Array(257).fill("nvidia,tegra234") },
    { ...sample, inventory: "empty" },
    { ...sample, installed: Array(50001).fill(sample.installed[0]) },
    { ...sample, installed: [{ packageName: "libnvinfer10" }] },
    { ...sample, installed: [{ ...sample.installed[0], multiArch: "invalid" }] },
    { ...sample, installed: [{ ...sample.installed[0], files: [{ path: "/lib", present: 1 }] }] },
  ])
    expect(() => parseObservation(bad, "orin-sample")).toThrow(TypeError);
});

it("accepts UTC seconds or milliseconds and rejects impossible calendar dates", () => {
  for (const capturedAt of ["2024-02-29T01:02:03Z", "2025-07-01T00:00:00.019Z"]) {
    expect(parseObservation({ ...sample, capturedAt }, "orin-sample").capturedAt).toBe(capturedAt);
  }
  for (const capturedAt of [
    "2025-02-30T00:00:00Z",
    "2025-07-01T24:00:00Z",
    "2025-07-01T00:00Z",
    "2025-07-01T00:00:00.01Z",
    "2025-07-01T00:00:00.0191Z",
    "2025-07-01T00:00:00+00:00",
  ]) {
    expect(() => parseObservation({ ...sample, capturedAt }, "orin-sample")).toThrow(TypeError);
  }
});

it("rejects incomplete package identities and malformed file digests at the Runner boundary", () => {
  const pkg = sample.installed.find((p) => p.packageName === "libnvinfer10")!;
  for (const bad of [
    { ...pkg, packageName: "" },
    { ...pkg, packageVersion: "" },
    { ...pkg, architecture: "" },
    { ...pkg, packageSha256: "wrong" },
    { ...pkg, engine: "compatible" },
    { ...pkg, files: [{ ...pkg.files![0], path: "relative" }] },
    { ...pkg, files: [{ ...pkg.files![0], present: false }] },
    ...["a".repeat(63), "a".repeat(65), "g".repeat(64)].map((sha256) => ({
      ...pkg,
      files: [{ ...pkg.files![0], sha256 }],
    })),
  ]) {
    expect(() => parseObservation({ ...sample, installed: [bad] }, "orin-sample")).toThrow(TypeError);
  }
});

it("resolves both environments from one inventory while separating board RAM from MemTotal", () => {
  const { report, device } = assess();
  expect(device).toMatchObject({ source: "simulated", target, engine: "compatible", memoryMiB: 8192 });
  expect(report).toMatchObject({
    deviceId: "orin-sample",
    memoryMiB: 7620,
    nominalMemoryMiB: 8192,
    l4t: "36.4.4",
    jetpack: "6.2.1",
    inventory: "complete",
    packageCount: 39,
  });
  expect(report.environments).toEqual([
    { name: dev, matched: true, diagnostics: [], install: 6, reuse: 39 },
    { name: release, matched: true, diagnostics: [], install: 0, reuse: 39 },
  ]);
  expect(report.warnings.join(" ")).toMatch(/inferred/);
  expect(report).not.toHaveProperty("installed");
  expect(report).not.toHaveProperty("compatible");
  expect(report.capabilities).toHaveLength(8);
  const names = (state: string) =>
    report.capabilities
      .filter((c) => c.state === state)
      .map((c) => c.capability)
      .sort();
  expect(names("verified")).toEqual([
    "cuda.cudla",
    "cuda.driver",
    "cuda.runtime",
    "jetson.dla.compiler",
    "tensorrt.runtime",
  ]);
  expect(names("missing-package")).toEqual([
    "tensorrt.engine.build",
    "tensorrt.onnx.parse",
    "tensorrt.plugins",
  ]);
});

it("keeps the compatible engine assumption confined to the sample device and workload together", () => {
  for (const { device, report } of [assess({}, false), assess(local, true), assess(local, false)]) {
    expect(device.engine).toBe("unknown");
    expect(report.environments[0]).toMatchObject({ name: dev, matched: true, install: 6, reuse: 39 });
    expect(report.environments[1]).toMatchObject({ name: release, matched: false });
    expect(report.environments[1]!.diagnostics.join(" ")).toMatch(/compatible engine/);
    expect(report.warnings.join(" ")).not.toMatch(/compatibility is assumed/);
  }
  expect(assess(local).device.source).toBe("observed");
});

it.each(["missing-file", "digest-mismatch", "version-mismatch", "unmeasured"] as const)(
  "distinguishes %s from a verified runtime provider",
  (status) => {
    const installed = sample.installed.map((p) => {
      if (p.packageName !== "libnvinfer10") return p;
      const { path } = p.files![0]!;
      if (status === "version-mismatch") return { ...p, packageVersion: "9.0.0" };
      if (status === "missing-file") return { ...p, files: [{ path, present: false }] };
      if (status === "unmeasured") return { ...p, files: [{ path, present: true }] };
      return { ...p, files: [{ path, present: true, sha256: "0".repeat(64) }] };
    });
    const { report } = assess({ installed });
    expect(report.capabilities.find((c) => c.capability === "tensorrt.runtime")).toMatchObject({
      state: status,
      packageName: "libnvinfer10",
    });
    if (status !== "unmeasured") {
      expect(report.environments.every((env) => !env.matched)).toBe(true);
      if (status !== "version-mismatch")
        expect(
          report.environments.every((env) => env.diagnostics.join(" ").includes("libnvinfer.so.10")),
        ).toBe(true);
    }
  },
);

it("preserves positive file evidence but never infers absence or plans from a partial inventory", () => {
  const { report } = assess({ inventory: "partial", warnings: ["Foreign architecture excluded."] });
  expect(report.warnings).toContain("Foreign architecture excluded.");
  expect(report.capabilities.filter((c) => c.state === "verified")).toHaveLength(5);
  expect(report.capabilities.filter((c) => c.state === "unmeasured")).toHaveLength(3);
  for (const env of report.environments) {
    expect(env.matched).toBe(false);
    expect(env.install).toBeUndefined();
    expect(env.diagnostics.join(" ")).toMatch(/complete package inventory/);
  }
});

it("binds observed L4T to the BSP package and rejects contradictory release evidence", () => {
  const fromCore = assess({ ...local, l4t: undefined });
  expect(fromCore.report).toMatchObject({ l4t: "36.4.4", jetpack: "6.2.1" });
  expect(fromCore.report.environments[0]!.matched).toBe(true);
  const missing = assess({
    ...local,
    installed: sample.installed.filter((pkg) => pkg.packageName !== "nvidia-l4t-core"),
  });
  expect(missing.report.environments[0]!.diagnostics.join(" ")).toMatch(/nvidia-l4t-core: missing/);
  const conflict = assess({ ...local, l4t: "36.4.3" });
  expect(conflict.report.warnings.join(" ")).toMatch(/disagrees/);
  expect(conflict.report.environments.every((env) => !env.matched)).toBe(true);
  const installed = [
    ...sample.installed,
    { packageName: "nvidia-jetpack", packageVersion: "6.2.1-b38", architecture: "arm64" },
  ];
  const explicit = assess({ ...local, installed });
  expect(explicit.device.target).toEqual(target);
  expect(explicit.report.warnings.join(" ")).not.toMatch(/inferred/);
  const inconsistent = assess({ ...local, jetpack: "6.2", installed });
  expect(inconsistent.report.warnings.join(" ")).toMatch(/contradicts/);
  expect(inconsistent.report.environments.every((env) => !env.matched)).toBe(true);
});

it("distinguishes the 4 GB module, the 8 GB production SKU and unknown nominal capacity", () => {
  const small = assess({ compatible: ["nvidia,p3768-0000+p3767-0004"], memoryMiB: 3600 });
  expect(small.report.nominalMemoryMiB).toBe(4096);
  for (const env of small.report.environments) {
    expect(env.matched).toBe(false);
    expect(env.diagnostics.join(" ")).toContain("4096");
  }
  const production = assess({ compatible: ["nvidia,p3767-0003"], model: undefined });
  expect(production.report.nominalMemoryMiB).toBe(8192);
  expect(production.report.environments.every((env) => env.matched)).toBe(true);
  const unnamed = assess({ compatible: ["nvidia,tegra234"], model: "Jetson Orin Nano" });
  expect(unnamed.report.nominalMemoryMiB).toBeUndefined();
  expect(unnamed.report.environments.every((env) => !env.matched)).toBe(true);
});

it.each([
  ["36.2", "6.0+b52", "6.0:dp"],
  ["36.3", "6.0+b106", "6.0:ga"],
  ["36.4", "6.1+b123", "6.1:ga"],
])("uses the exact graph channel for L4T %s without extending provider scope", (l4t, meta, ref) => {
  const installed = sample.installed.filter((p) => p.packageName !== "nvidia-l4t-core");
  const { report, device } = assess({
    ...local,
    l4t,
    jetpack: meta.split("+")[0],
    installed: [
      ...installed,
      { packageName: "nvidia-l4t-core", packageVersion: l4t + ".0-1", architecture: "arm64" },
      { packageName: "nvidia-jetpack", packageVersion: meta, architecture: "arm64" },
    ],
  });
  expect(device.target.releaseRef).toBe("release:nvidia:jetpack:" + ref);
  expect(report.capabilities.every((c) => c.state === "unsupported")).toBe(true);
  expect(report.environments.every((e) => !e.matched)).toBe(true);
});

it.each([
  { model: "NVIDIA Jetson Orin NX" },
  { compatible: ["nvidia,p3768-0000+p3767-0000"] },
  { model: "Unknown", compatible: ["nvidia,p3768-0000", "nvidia,tegra234"] },
  { compatible: ["nvidia,p3767-0003", "nvidia,p3767-0004"] },
  { mode: "container" as const },
  { architecture: "amd64" },
])("rejects unsupported hardware or execution mode %j before claiming provider support", (patch) => {
  const { report } = assess({ ...local, ...patch });
  expect(report.environments.every((env) => !env.matched && !!env.diagnostics.length)).toBe(true);
  expect(report.capabilities.every((c) => c.state === "unsupported")).toBe(true);
});

it("allows staging for an unknown engine only after all platform and dependency checks pass", () => {
  const result = assess(local);
  expect(result.report.environments[1]).toMatchObject({
    name: release,
    matched: false,
    stagingOnly: true,
    install: 0,
    reuse: 39,
  });
  expect(result.device.engine).toBe("unknown");
  expect(resolver.resolve(project.environments.get(release)!.environment, result.device).ok).toBe(false);
  const broken = sample.installed.map((p) =>
    p.packageName === "libnvinfer10" ? { ...p, files: [{ path: p.files![0]!.path, present: false }] } : p,
  );
  for (const variant of [
    { inventory: "partial" as const },
    { architecture: "amd64" },
    { installed: broken },
    { l4t: "35.4.1" },
  ]) {
    const releaseReport = assess({ ...local, ...variant }).report.environments[1]!;
    expect(releaseReport.matched).toBe(false);
    expect(releaseReport.stagingOnly).toBeUndefined();
  }
});
