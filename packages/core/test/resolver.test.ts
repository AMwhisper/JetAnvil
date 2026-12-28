import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { RegistryV2, Relation } from "@jetanvil/contracts";
import {
  Registry,
  Resolver,
  explain,
  matchDevice,
  registrySnapshotId,
  type Device,
  type Environment,
  type InstalledPackage,
  type Plan,
  type Resolution,
} from "../src/index.ts";
import { empty, environments, snapshotId, target } from "../../../examples/yolov8-tensorrt/project.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"));
const graph: RegistryV2 = read("data/snapshots/registry-v2-jetpack-6.2.1.json");
const facts = read("examples/yolov8-tensorrt/debian-facts.json");
const registry = new Registry(graph, snapshotId);
const resolver = new Resolver(registry, facts);
const { dev, release } = environments();
const compatible: Device = { ...empty, engine: "compatible" };

function success(plan: Resolution): Plan {
  if (!plan.ok) throw new Error(JSON.stringify(plan.diagnostics));
  return plan;
}
function failure(plan: Resolution) {
  expect(plan).not.toHaveProperty("install");
  if (plan.ok) throw new Error("Unexpected feasible plan");
  return plan.diagnostics.map((d) => d.code);
}
const base = success(resolver.resolve(release, compatible));
const installed = base.install.map(({ packageName, packageVersion, architecture }) => ({
  packageName,
  packageVersion,
  architecture,
}));
const observed: Device = { ...compatible, source: "observed", installed };
function changed(pkg: string, fields: Partial<InstalledPackage>): Device {
  return { ...observed, installed: installed.map((p) => (p.packageName === pkg ? { ...p, ...fields } : p)) };
}

it("finds exact costs, explains every selection and distinguishes build from runtime", () => {
  const plan = success(resolver.resolve(dev, observed));
  expect(plan.cost).toEqual({ count: 6, downloadBytes: 12493544, installedSizeBytes: 50754560 });
  expect(plan.reuse).toHaveLength(39);
  expect(plan.unmatchedNeeded).toEqual([]);
  expect(plan.capabilities.filter((c) => c.phase === "build")).toHaveLength(6);
  expect(plan.capabilities.filter((c) => c.phase === "run")).toHaveLength(5);
  const ids = new Set(graph.relations.map((r) => r.id));
  for (const item of [...plan.install, ...plan.reuse]) {
    const why = explain(plan, item.packageName)!;
    expect(why.action).toBe(item.match === "new" ? "install" : "reuse");
    expect(why.chain[0]).toMatch(/^(build:tensorrt.engine.build|run:cuda.runtime|run:tensorrt.runtime)$/);
    expect(why.relationIds.length).toBeGreaterThan(0);
    expect(why.relationIds.every((id) => ids.has(id))).toBe(true);
  }
  expect(explain(plan, "libnvinfer-lean10")?.chain).toContain("libnvinfer-bin");
  expect(explain(base, "libnvinfer-lean10")).toBeUndefined();
  expect(
    explain(base, "libcudla-12-6")?.relationIds.map(
      (id) => graph.relations.find((r) => r.id === id)?.predicate,
    ),
  ).toEqual(["provides", "requires", "provides"]);
  expect(explain(plan, "python3-torch")).toBeUndefined();
});

it("is deterministic across reordered inventories and requests, with no ambient plan state", () => {
  const first = success(resolver.resolve(dev, observed));
  const repeat = resolver.resolve(
    { ...dev, needs: [...dev.needs].reverse() },
    { ...observed, installed: [...installed].reverse() },
  );
  expect(repeat).toEqual(first);
  const noop = success(resolver.resolve(release, observed));
  expect(noop.install).toEqual([]);
  expect(noop.reuse.every((p) => p.match === "coordinate" && p.packageSha256 === undefined)).toBe(true);
  noop.cost.count = 1000;
  const another = success(resolver.resolve(release, { ...observed, installed: noop.reuse }));
  expect(another.reuse.every((p) => p.match === "coordinate")).toBe(true);
  expect(another.cost.count).toBe(0);
  expect(resolver.resolve(dev, observed)).toEqual(first);
});

it("honors exact space boundaries and rejects partial search results", () => {
  expect(failure(resolver.resolve(dev, { ...observed, freeBytes: 50754559 }))).toContain("storage");
  expect(success(resolver.resolve(dev, { ...observed, freeBytes: 50754560 })).install).toHaveLength(6);
  expect(failure(resolver.resolve(dev, empty, { maxStates: 4 }))).toEqual(["limit"]);
});

it.each([
  [{ inventory: "partial" }, "inventory"],
  [{ installed: [...installed, installed[0]!] }, "inventory"],
  [{ installed: [] }, "bsp"],
  [{ memoryMiB: 4096 }, "memory"],
  [{ memoryMiB: undefined }, "memory"],
  [{ engine: "incompatible" }, "engine"],
  [{ engine: "unknown" }, "engine"],
  [{ engine: undefined }, "engine"],
  [{ target: { ...target, mode: "container" } }, "target"],
  [{ target: { ...target, architecture: "amd64" } }, "target"],
  [{ target: { ...target, hardwareRef: "hw:nvidia:jetson-orin-nx-series" } }, "target"],
] as const)("rejects incompatible device %j", (fields, code) => {
  const device: Device = { ...observed, ...fields };
  expect(matchDevice(registry, release, device).map((d) => d.code)).toContain(code);
  expect(failure(resolver.resolve(release, device))).toContain(code);
});

it("never proposes a BSP change or a silently substituted provider version", () => {
  expect(
    failure(resolver.resolve(dev, changed("nvidia-l4t-core", { packageVersion: "36.4.7-1" }))),
  ).toContain("bsp");
  expect(failure(resolver.resolve(dev, changed("libnvinfer10", { packageVersion: "8.5.2" })))).toContain(
    "pinned",
  );
  expect(
    failure(resolver.resolve(dev, changed("libnvinfer10", { packageSha256: "f".repeat(64) }))),
  ).toContain("ambiguous");
  expect(failure(resolver.resolve(dev, changed("libc6", { packageVersion: "2.35-device" })))).toContain(
    "facts",
  );
});

it("checks both package-local links and resolved files, including transitive libraries", () => {
  const runtime = registry.query({ phase: "run", capability: "tensorrt.runtime" }, target).matches[0]!;
  for (const path of [runtime.file.path, runtime.file.member]) {
    for (const entry of [
      { path, present: false },
      { path, present: true, sha256: "0".repeat(64) },
    ]) {
      expect(failure(resolver.resolve(release, changed("libnvinfer10", { files: [entry] })))).toContain(
        "file",
      );
    }
  }
  const broken = changed("libc6", { files: [{ path: "/lib/aarch64-linux-gnu/libc.so.6", present: false }] });
  expect(failure(resolver.resolve(release, broken))).toContain("file");
  const verified = changed("libnvinfer10", {
    packageSha256: runtime.artifact.digests.sha256,
    files: [{ path: runtime.file.path, sha256: runtime.file.sha256, present: true }],
  });
  const solution = success(resolver.resolve(release, verified));
  expect(solution.reuse.find((p) => p.packageName === "libnvinfer10")?.match).toBe("digest");
  expect(solution.capabilities.find((c) => c.capability === "tensorrt.runtime")?.fileState).toBe(
    "digest-match",
  );
  expect(solution.capabilities.find((c) => c.capability === "cuda.runtime")?.fileState).toBe("unmeasured");
});

it("requires supported phases and precisions, merges duplicate roots and tolerates no implicit fallback", () => {
  const engine = dev.needs[0]!;
  const unsupported = { ...engine, precision: "int8" };
  expect(failure(resolver.resolve({ ...dev, needs: [unsupported] }, empty))).toContain("provider");
  expect(failure(resolver.resolve({ ...dev, needs: [unsupported, engine] }, empty))).toContain("request");
  expect(failure(resolver.resolve({ ...dev, needs: [] }, empty))).toContain("request");
  expect(resolver.resolve({ ...dev, needs: [engine, ...dev.needs] }, empty)).toEqual(
    resolver.resolve(dev, empty),
  );
});

it("compares whole solutions across alternative providers, including shared and cyclic requirements", () => {
  // Synthetic claim: give the parser capability to a provider already required by the caller.
  const copy = structuredClone(graph);
  const parser: Environment = { ...dev, needs: [{ phase: "build", capability: "tensorrt.onnx.parse" }] };
  const runtimeId = "provider:nvidia:nvinfer";
  const runtime = copy.relations.find((e) => e.subject === runtimeId && e.predicate === "provides")!;
  const extra = (predicate: "provides" | "requires", n: number): Relation => ({
    ...runtime,
    predicate,
    id: "rel:sha256:" + String(n).repeat(64),
    object: { ref: "tensorrt.onnx.parse" },
    constraints: { phases: ["build"] },
  });
  copy.relations.push(extra("provides", 1), extra("requires", 2));
  copy.metadata.snapshotId = registrySnapshotId(copy);
  const alternative = new Resolver(new Registry(copy), { ...facts, snapshotId: copy.metadata.snapshotId });
  const plan = success(alternative.resolve(parser, observed));
  expect(plan.install).toHaveLength(0);
  const choice = plan.capabilities.find((c) => c.capability === "tensorrt.onnx.parse")!;
  expect(choice.providerId).toBe(runtimeId);
  expect(choice.alternatives).toMatchObject([
    { providerId: "provider:nvidia:nvonnxparser", cost: { count: 1 } },
  ]);
  expect(plan.search.feasibleProviderSets).toBe(2);
  expect(failure(alternative.resolve(parser, observed, { maxStates: plan.search.states - 1 }))).toEqual([
    "limit",
  ]);
});
