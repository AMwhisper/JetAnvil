import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { LockV1, RegistryV2 } from "@jetanvil/contracts";
import { empty, snapshotId } from "../../../examples/yolov8-tensorrt/project.ts";
import {
  Registry,
  Resolver,
  checkLock,
  generateLock,
  withPythonLock,
  parseLock,
  registrySnapshotId,
  parseProjectDocument,
  upgradeProjectV1,
  type Device,
  type ProjectDocument,
} from "../src/index.ts";
import { canonical } from "../src/registry.ts";

const read = (path: string) => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
const registry = new Registry(JSON.parse(read("data/snapshots/registry-v2-jetpack-6.2.1.json")), snapshotId);
const resolver = new Resolver(registry, JSON.parse(read("examples/yolov8-tensorrt/debian-facts.json")));
const id = "12345678-1234-4234-8234-123456789abc";
const document = (source: unknown) => parseProjectDocument(JSON.stringify(source));
const example = (name: string) => {
  const project = parseProjectDocument(read("examples/" + name + "/jetanvil.yaml"));
  if (project.source.version !== 1) throw new Error("Expected a legacy fixture");
  return document(upgradeProjectV1(project.source, id));
};
function resolve(project: ProjectDocument, device: Device = { ...empty, engine: "compatible" }) {
  return [...project.environments.values()].map(({ resolverInput }) => {
    const plan = resolver.resolve(resolverInput!.environment, device);
    if (!plan.ok) throw new Error(JSON.stringify(plan.diagnostics));
    return plan;
  });
}
const cuda = example("cuda-tool");
const cudaPlan = resolve(cuda)[0]!;
const cudaLock = generateLock(registry, cuda, [cudaPlan]);

it("locks the model-free CUDA closure without device identity, inventory or YAML location", () => {
  const text = JSON.stringify(cudaLock);
  expect(text).not.toMatch(/deviceId|simulated|installed|\/home\//);
  expect(Object.keys(cudaLock.packages)).toHaveLength(36);
  expect(Object.keys(cudaLock.artifacts)).toHaveLength(36);
  expect(cudaLock.sources.registry?.snapshotId).toBe(snapshotId);
  expect(Object.isFrozen(cudaLock.packages)).toBe(true);
  expect(parseLock(text)).toEqual(cudaLock);
  const renamed = document({ ...cuda.source, project: { id, name: "other" }, lock: { mode: "frozen" } });
  checkLock(cudaLock, renamed, "default", generateLock(registry, renamed, resolve(renamed)));
});

it("preserves both environments and deterministic bytes across order and install/reuse partitions", () => {
  const project = example("yolov8-tensorrt");
  const plans = resolve(project);
  const baseline = generateLock(registry, project, plans);
  expect(Object.values(baseline.resolutions).map((r) => r.packageRefs.length)).toEqual([45, 39]);
  expect(Object.keys(baseline.packages)).toHaveLength(45);
  const installed = plans[1]!.install.map(({ packageName, packageVersion, architecture }) => ({
    packageName,
    packageVersion,
    architecture,
  }));
  const reused = resolve(project, { ...empty, source: "observed", engine: "compatible", installed });
  expect(reused.map((plan) => plan.install.length)).toEqual([6, 0]);
  expect(JSON.stringify(generateLock(registry, project, reused.reverse()))).toBe(JSON.stringify(baseline));
  for (const plan of plans) {
    const selected = generateLock(registry, project, [plan]);
    checkLock(baseline, project, plan.environment, selected);
  }
  const one = generateLock(registry, project, [plans[0]!]);
  expect(() => checkLock(one, project, plans[1]!.environment)).toThrow(/partition/);
  expect(() => generateLock(registry, project, [plans[0]!, plans[0]!])).toThrow(/Duplicate/);
});

it("refuses to issue a lock for legacy, partial, mismatched or unverified input", () => {
  const v1 = parseProjectDocument(read("examples/cuda-tool/jetanvil.yaml"));
  expect(() => generateLock(registry, v1, [cudaPlan])).toThrow(/UUID/);
  const pending = document({ ...cuda.source, dependencies: { run: [{ kind: "python", name: "example" }] } });
  expect(() => generateLock(registry, pending, [cudaPlan])).toThrow(/Unresolved/);
  expect(() => generateLock(registry, cuda, [])).toThrow(/complete plan/);
  expect(() => generateLock(registry, cuda, [{ ...cudaPlan, snapshotId: "other" }])).toThrow(/snapshot/);
  expect(() => generateLock(registry, cuda, [{ ...cudaPlan, capabilities: [] }])).toThrow(/requirements/);
  const incomplete = structuredClone(cudaPlan);
  incomplete.install.pop();
  expect(() => generateLock(registry, cuda, [incomplete])).toThrow();
  const unavailable = structuredClone(cudaPlan);
  delete unavailable.install[0]!.artifactRef;
  expect(() => generateLock(registry, cuda, [unavailable])).toThrow(/artifact/);
});

it("checks frozen project identity and requirements without mutating or replacing the lock", () => {
  const other = document({ ...cuda.source, project: { id: id.slice(0, -1) + "d", name: "other" } });
  expect(() => checkLock(cudaLock, other, "default")).toThrow(/identity/);
  const changed = document({ ...cuda.source, isolation: { python: { mode: "system" } } });
  expect(() => checkLock(cudaLock, changed, "default")).toThrow(/requirements/);
  expect(() => checkLock(cudaLock, cuda, "missing")).toThrow(/Unknown/);
});

function reseal(lock: LockV1) {
  const { integrity, ...content } = lock;
  integrity.digest = createHash("sha256").update(canonical(content)).digest("hex");
  return JSON.stringify(lock);
}

it("rejects duplicate JSON keys, broken references, stale checksums and altered partition data", () => {
  const text = JSON.stringify(cudaLock);
  expect(() => parseLock('{"lockVersion":1,' + text.slice(1))).toThrow(/Duplicate/);
  expect(() => parseLock(text.replace(snapshotId, "changed"))).toThrow(/integrity/);
  const edit = structuredClone(cudaLock);
  edit.sources.registry!.snapshotId = "changed";
  expect(() => parseLock(reseal(edit))).toThrow(/partition digest/);
  const missing = structuredClone(cudaLock);
  Object.values(missing.resolutions)[0]!.dependencies[0]!.childRef = "missing";
  expect(() => parseLock(reseal(missing))).toThrow(/outside/);
  const wrong = structuredClone(cudaLock);
  Object.values(wrong.artifacts)[0]!.sourceRef = "unknown";
  expect(() => parseLock(reseal(wrong))).toThrow(/reference/);
});

it("detects a changed snapshot when comparing a fresh resolution against the frozen partition", () => {
  const next: RegistryV2 = JSON.parse(read("data/snapshots/registry-v2-jetpack-6.2.1.json"));
  next.artifacts[0]!.name += " changed";
  next.metadata.snapshotId = registrySnapshotId(next);
  const changed = new Registry(next);
  const candidate = generateLock(changed, cuda, [{ ...cudaPlan, snapshotId: changed.snapshotId }]);
  expect(() => checkLock(cudaLock, cuda, "default", candidate)).toThrow(/Frozen lock resolution/);
});

it("appends Python wheel data without changing a native lock partition", () => {
  const mixed = withPythonLock(cudaLock, id, "scripts", {
    mode: "isolated",
    source: "pypi",
    requirements: ["packaging"],
    lock: {
      pythonVersion: "3.10.12",
      platform: "linux-aarch64",
      packages: [{ name: "packaging", version: "24.0", sha256: "b".repeat(64) }],
    },
  });
  expect(mixed.resolutions).toEqual(cudaLock.resolutions);
  expect(mixed.integrity.digest).not.toBe(cudaLock.integrity.digest);
  checkLock(parseLock(JSON.stringify(mixed)), cuda, "default", cudaLock);
});
