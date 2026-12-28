import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { RegistryV2 } from "@jetanvil/contracts";
import { Registry, registrySnapshotId, type Need, type Target } from "../src/registry.ts";

const snapshot = new URL("../../../data/snapshots/registry-v2-jetpack-6.2.1.json", import.meta.url);
const graph: RegistryV2 = JSON.parse(readFileSync(snapshot, "utf8"));
const id = "registry:sha256:975b10a91f0106f9a170d2ac60abb2cce11334c27b6f29671ea6ec20b118b4b6";
const registry = new Registry(graph, id);
const target: Target = {
  releaseRef: "release:nvidia:jetpack:6.2.1:ga",
  platformRef: "platform:nvidia:l4t:36.4.4",
  hardwareRef: "hw:nvidia:jetson-orin-nano-series",
  architecture: "arm64",
  mode: "native",
};
const build: Need = { capability: "tensorrt.engine.build", phase: "build", precision: "fp16" };

it("indexes the P2.3 graph and exposes the FP16 build evidence", () => {
  expect(registry.snapshotId).toBe(id);
  expect(registry.packages.size).toBe(579);
  expect(registry.capabilities.size).toBe(8);
  expect(registry.providers.size).toBe(8);
  expect(registry.matchTarget(target)).toEqual([]);
  const result = registry.query(build, target);
  expect(result.rejected).toEqual([]);
  expect(result.matches).toHaveLength(1);
  const offer = result.matches[0]!;
  expect(offer.provider.id).toBe("provider:nvidia:trtexec");
  expect(offer.artifact.packageName).toBe("libnvinfer-bin");
  expect(offer.file.path).toBe("/usr/src/tensorrt/bin/trtexec");
  expect(offer.relation.evidenceRefs).toContain(offer.file.evidenceRef);
  expect(registry.evidence.get(offer.file.evidenceRef)?.locator).toEqual({
    kind: "jsonPointer",
    pointer: "/inspections/libnvinfer-bin",
  });
  expect(offer.requires.map((edge) => edge.object)).toEqual([
    { ref: "tensorrt.onnx.parse" },
    { ref: "tensorrt.runtime" },
  ]);
  expect(registry.relationsFrom(offer.artifact.id).some((r) => r.predicate === "depends_on")).toBe(true);
});

it.each([
  [{ releaseRef: "release:nvidia:jetpack:6.2:ga" }, "targets_platform"],
  [{ releaseRef: "release:nvidia:jetpack:6.2.1:dp" }, "Unknown release"],
  [{ platformRef: "platform:nvidia:l4t:36.4.3" }, "targets_platform"],
  [{ platformRef: "platform:nvidia:l4t:unknown" }, "Unknown platform"],
  [{ hardwareRef: "hw:nvidia:jetson-xavier-nx-series" }, "targets_platform"],
  [{ hardwareRef: "hw:nvidia:jetson-orin-nano-8gb" }, "Unknown hardware"],
  [{ hardwareRef: "hw:nvidia:jetson-orin-nx-series" }, "hardwareRefs"],
  [{ architecture: "amd64" }, "architectures"],
  [{ mode: "container" as const }, "modes"],
] as const)("rejects a device or provider mismatch %j", (change, message) => {
  const result = registry.query(build, { ...target, ...change });
  expect(result.matches).toHaveLength(0);
  expect(result.rejected.join(" ")).toContain(message);
});

it.each([
  [{ phase: "run" }, "phase"],
  [{ phase: "deploy" }, "phase"],
  [{ precision: "int8" }, "precision"],
  [{ capability: "cuda.driver" }, "precision"],
  [{ capability: "imaginary.capability" }, "Unknown capability"],
] as const)("requires explicit evidence for requested dimensions %j", (change, message) => {
  const result = registry.query({ ...build, ...change }, target);
  expect(result.matches).toHaveLength(0);
  expect(result.rejected.join(" ")).toContain(message);
});

it("ignores packaging metadata and top-level row order but retains nested ordering", () => {
  const copy = structuredClone(graph);
  copy.metadata.generatedAt = "2025-09-01T00:00:00Z";
  copy.relations.reverse();
  copy.providers.reverse();
  copy.artifacts.reverse();
  expect(registrySnapshotId(copy)).toBe(id);
  copy.providers[0]!.evidenceRefs.reverse();
  expect(registrySnapshotId(copy)).not.toBe(id);
});

it("validates structure, identity and the optional external trust anchor", () => {
  expect(() => new Registry({})).toThrow(/structure/);
  expect(() => new Registry(graph, "other")).toThrow(/trusted/);
  const copy = structuredClone(graph);
  copy.artifacts[0]!.name += " changed";
  expect(() => new Registry(copy)).toThrow(/snapshotId/);
});

it("rejects duplicate and mistyped references", () => {
  const copy = structuredClone(graph);
  copy.providers.push(copy.providers[0]!);
  expect(() => new Registry(copy)).toThrow(/Duplicate Registry ID/);
  copy.providers.pop();
  copy.providers[0]!.artifactRef = copy.releases[0]!.id;
  expect(() => new Registry(copy)).toThrow(/Invalid Registry reference/);
});

it("keeps immutable records and deterministic results when inputs and query results are changed", () => {
  const copy = structuredClone(graph);
  copy.relations.reverse();
  const isolated = new Registry(copy);
  copy.providers.length = copy.relations.length = 0;
  const offer = isolated.query(build, target).matches[0]!;
  offer.requires.length = 0;
  expect(() => {
    offer.artifact.packageName = "edited";
  }).toThrow();
  expect("set" in isolated.packages).toBe(false);
  expect(isolated.query(build, target)).toEqual(registry.query(build, target));
});

it("rejects a stale file, failed digest or missing claim evidence even after a new snapshot ID", () => {
  const copy = structuredClone(graph);
  const provider = copy.providers.find((row) => row.key === "trtexec")!;
  provider.filePath = "/usr/bin/missing";
  const runtime = copy.providers.find((row) => row.key === "nvinfer")!;
  copy.verifications.find((v) => v.subjectRef === runtime.artifactRef && v.method === "digest")!.result =
    "fail";
  const parser = copy.providers.find((row) => row.key === "nvonnxparser")!;
  const claim = copy.relations.find((r) => r.subject === parser.id && r.predicate === "provides")!;
  claim.evidenceRefs = [parser.evidenceRefs.at(-1)!];
  copy.metadata.snapshotId = registrySnapshotId(copy);
  const changed = new Registry(copy);
  for (const capability of [build.capability, "tensorrt.runtime", "tensorrt.onnx.parse"]) {
    const result = changed.query({ capability, phase: "build" }, target);
    expect(result.matches).toHaveLength(0);
    expect(result.rejected.join(" ")).toContain("evidence");
  }
});

it("restricts the transitive requirements to the requested phase and target", () => {
  const copy = structuredClone(graph);
  const provider = copy.providers.find((row) => row.key === "nvinfer")!;
  const needs = copy.relations.filter((r) => r.subject === provider.id && r.predicate === "requires");
  needs[0]!.constraints = { phases: ["build"] };
  needs[1]!.scope!.modes = ["container"];
  copy.metadata.snapshotId = registrySnapshotId(copy);
  const changed = new Registry(copy);
  const run = changed.query({ capability: "tensorrt.runtime", phase: "run" }, target);
  expect(run.matches[0]!.requires).toEqual([needs[2]]);
});

it("refuses an applicable requirement whose Python constraints the native query cannot evaluate", () => {
  const copy = structuredClone(graph);
  const dependency = copy.relations.find(
    (r) => r.subject === "provider:nvidia:trtexec" && r.predicate === "requires",
  )!;
  dependency.constraints!.pythonTags = ["cp310"];
  copy.metadata.snapshotId = registrySnapshotId(copy);
  const result = new Registry(copy).query(build, target);
  expect(result.matches).toEqual([]);
  expect(result.rejected.join(" ")).toContain("unsupported Python constraints");
});
