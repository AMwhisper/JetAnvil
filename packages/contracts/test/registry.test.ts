import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateRegistryStructure } from "../src/index.js";
import type { RegistryV2 } from "../src/index.js";

const root = new URL("../../../fixtures/registry/", import.meta.url);
function readFixture(path: string) {
  return JSON.parse(readFileSync(new URL(path, root), "utf8"));
}

for (const folder of ["valid", "invalid"]) {
  for (const file of readdirSync(new URL(folder, root))) {
    it(`checks ${folder}/${file}`, () => {
      const data = readFixture(`${folder}/${file}`);
      expect(validateRegistryStructure(data).ok).toBe(folder === "valid");
    });
  }
}

type Case = { name: string; base: string; path: string; value?: unknown; error: string };
const cases: Case[] = readFixture("cases.json");

describe("shared with the Python producer", () => {
  it.each(cases)("$name", (item) => {
    const data = readFixture(`valid/${item.base}.json`);
    const path = item.path.slice(1).split("/");
    const last = path.pop()!;
    const parent = path.reduce((cursor, key) => cursor[key], data);
    if ("value" in item) parent[last] = item.value;
    else delete parent[last];
    // Graph-level negatives must survive the common structural boundary.
    expect(validateRegistryStructure(data).ok).toBe(item.error !== "schema");
  });
});

it("returns typed data without coercion or defaults", () => {
  const data = readFixture("valid/migration.json");
  const original = structuredClone(data);
  const result = validateRegistryStructure(data);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const registry: RegistryV2 = result.value;
  expect(registry.schemaVersion).toBe(2);
  expect(registry.artifacts.find((a) => a.format === "deb")?.packageVersion).toBe("6.2.1+b38");
  expect(registry.distributions.find((d) => d.channel === "container")?.buildRef).toBeUndefined();
  expect(registry).toEqual(original);
});

it("retains errors across subsequent calls", () => {
  const result = validateRegistryStructure(readFixture("invalid/unknown-version.json"));
  validateRegistryStructure(readFixture("valid/empty.json"));
  if (result.ok) throw new Error("unknown schema accepted");
  expect(result.issues[0]?.path).toBe("/schemaVersion");
});

// Independent digest check for these snapshots with ASCII keys and safe numbers.
function checkSnapshotId(registry: RegistryV2) {
  const data = structuredClone({ ...registry, metadata: {
    normalizationVersion: registry.metadata.normalizationVersion,
  } });
  const expected = registry.metadata.snapshotId;
  for (const rows of Object.values(data)) {
    if (Array.isArray(rows)) rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const canonical = JSON.stringify(data, (_, value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  expect("registry:sha256:" + createHash("sha256").update(canonical).digest("hex")).toBe(expected);
}

it.each(["empty", "catalog", "migration"])("matches the %s snapshot identity", (name) => {
  checkSnapshotId(readFixture(`valid/${name}.json`));
});

it("consumes the complete Python-generated Registry and traces it to the frozen bytes", () => {
  const files = new URL("../../../data/", import.meta.url);
  const bytes = readFileSync(new URL("baseline/registry-0.1/registry.json", files));
  const result = validateRegistryStructure(
    JSON.parse(readFileSync(new URL("snapshots/registry-v2.json", files), "utf8")),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const graph = result.value;
  checkSnapshotId(graph);
  const source = graph.sourceSnapshots.find((s) => s.sourceRef === "source:jetanvil:registry-0.1");
  expect(source?.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
  const pointers = graph.evidence.flatMap((e) =>
    e.snapshotRef === source?.id && e.locator.kind === "jsonPointer" ? [e.locator.pointer] : [],
  );
  const legacy = JSON.parse(bytes.toString("utf8"));
  for (const table of ["orin_nano", "pytorch_all", "common_arm64"]) {
    for (const index of legacy[table].keys()) expect(pointers).toContain(`/${table}/${index}`);
  }
});

it.each([2 ** 53, "\ud800", Infinity])("rejects non-canonical raw value %j", (value) => {
  const data = readFixture("valid/migration.json");
  data.evidence[0].raw = value;
  expect(validateRegistryStructure(data).ok).toBe(false);
});

it("follows the FP16 build claim to a measured AArch64 package member", () => {
  const file = new URL("../../../data/snapshots/registry-v2-jetpack-6.2.1.json", import.meta.url);
  const data = JSON.parse(readFileSync(file, "utf8"));
  const result = validateRegistryStructure(data);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const graph = result.value;
  checkSnapshotId(graph);
  const claim = graph.relations.find(
    (r) => r.predicate === "provides" && "ref" in r.object && r.object.ref === "tensorrt.engine.build",
  );
  expect(claim?.constraints?.precisions).toEqual(["fp16"]);
  const provider = graph.providers.find((p) => p.id === claim?.subject);
  const artifact = graph.artifacts.find((a) => a.id === provider?.artifactRef);
  if (!provider || artifact?.format !== "deb") throw new Error("missing native build provider");
  expect(artifact.packageName).toBe("libnvinfer-bin");
  const tool = artifact.files?.find((f) => f.path === provider.filePath);
  expect(tool?.machine).toBe("AArch64");
  expect(tool?.embeddedOptions).toContain("--fp16");
  expect(claim?.evidenceRefs).toContain(tool?.evidenceRef);
  provider.filePath = "../bin/trtexec";
  expect(validateRegistryStructure(data).ok).toBe(false);
});
