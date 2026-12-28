import { readFileSync } from "node:fs";
import type { PackageSelector, RegistryV2 } from "@jetanvil/contracts";
import { expect, it } from "vitest";
import { DebianIndex } from "../src/debian.ts";
import type { DebianFacts, PackageInfo } from "../src/debian.ts";

function read(path: string) {
  return JSON.parse(readFileSync(new URL("../../../" + path, import.meta.url), "utf8"));
}

const registry: RegistryV2 = read("data/snapshots/registry-v2-jetpack-6.2.1.json");
const facts: DebianFacts = read("examples/yolov8-tensorrt/debian-facts.json");
const index = new DebianIndex(facts, registry.metadata.snapshotId);
const library: PackageInfo = {
  packageName: "cuda-cudart-dev-12-6",
  architecture: "arm64",
  packageVersion: "12.6.68-1",
  debProvides: "libcudart.so.12-dev (= 12.6.68)",
};

it("uses libapt ordering for epochs, equivalent spellings, revisions and the tilde", () => {
  expect(index.compare("1:3.13", "36.4.4-20250616085344")).toBe(1);
  expect(index.compare("1.01", "1.1")).toBe(0);
  expect(index.compare("12.6.68", "12.6.68-1")).toBe(-1);
  expect(index.compare("0.0~r122", "0.0.0~20120605")).toBe(-1);
});

it.each([
  ["=", "12.6.68", true],
  ["=", "12.6.68-1", false],
  ["<<", "12.6.68", false],
  ["<<", "12.6.68-1", true],
  ["<=", "12.6.68", true],
  [">=", "12.6.68-1", false],
  [">>", "5", true],
] as const)("checks virtual version %s %s", (operator, version, expected) => {
  expect(index.names(library)).toEqual([library.packageName, "libcudart.so.12-dev"]);
  const selector = { packageName: "libcudart.so.12-dev", operator, version };
  expect(index.matches(library, selector, "arm64")).toBe(expected);
});

it("preserves the distinction between real and unversioned virtual packages", () => {
  const pkg = { ...library, debProvides: "libc-dev" };
  const actual: PackageSelector = {
    packageName: pkg.packageName,
    version: pkg.packageVersion,
    operator: "=",
  };
  expect(index.matches(pkg, actual, "arm64")).toBe(true);
  expect(index.matches(pkg, { ...actual, packageName: "libc-dev" }, "arm64")).toBe(false);
  expect(index.matches(pkg, { packageName: "libc-dev" }, "arm64")).toBe(true);
});

it("checks architecture and Multi-Arch on the supplying package", () => {
  const selector = { packageName: "libcudart.so.12-dev" };
  const any = { ...selector, architecture: "any" };
  expect(index.matches(library, selector, "amd64")).toBe(false);
  expect(index.matches(library, { ...selector, architecture: "amd64" }, "arm64")).toBe(false);
  expect(index.matches(library, { ...selector, architecture: "native" }, "arm64")).toBe(true);
  expect(index.matches({ ...library, architecture: "all" }, selector, "arm64")).toBe(true);
  expect(index.matches(library, any, "arm64")).toBe(false);
  expect(index.matches({ ...library, multiArch: "allowed" }, any, "arm64")).toBe(true);
});

it("rejects stale or missing data without guessing the order of an unseen version", () => {
  expect(() => new DebianIndex(facts, "different-snapshot")).toThrow(/snapshotId/);
  expect(index.compare("unseen", "unseen")).toBe(0);
  expect(() => index.compare("unseen", "5")).toThrow(/--device/);
  const unknown = { ...library, debProvides: "virtual-lib (= 5)" };
  expect(() => index.names(unknown)).toThrow(/missing Provides/);
  expect(() => index.matches(unknown, { packageName: "virtual-lib" }, "arm64")).toThrow(/missing Provides/);
});

it.each([
  null,
  { ...facts, formatVersion: 2 },
  { ...facts, ranks: { "1.1": -1 } },
  { ...facts, provides: { "libc-dev": [] } },
  { ...facts, provides: { "libc-dev": [{ packageName: "libc-dev", version: "unseen" }] } },
])("rejects malformed facts %#", (input) => {
  expect(() => new DebianIndex(input, facts.snapshotId)).toThrow(/Invalid Debian facts/);
});

it("covers every P2.3 positive dependency group with the snapshot-bound facts", () => {
  const packages = registry.artifacts.filter((a) => a.format === "deb");
  const offers = new Map<string, PackageInfo[]>();
  for (const pkg of packages) {
    for (const name of index.names(pkg)) {
      const rows = offers.get(name) ?? [];
      rows.push(pkg);
      offers.set(name, rows);
    }
  }
  let count = 0;
  for (const edge of registry.relations) {
    if (edge.predicate !== "depends_on" && edge.predicate !== "pre_depends_on") continue;
    if (!("kind" in edge.object) || edge.object.kind !== "deb") throw new Error(edge.id);
    for (const group of edge.object.groups) {
      const found = group.anyOf.some((selector) =>
        offers.get(selector.packageName)?.some((p) => index.matches(p, selector, "arm64")),
      );
      if (!found) throw new Error(`Missing candidate for ${JSON.stringify(group)}`);
      count++;
    }
  }
  expect(count).toBe(1890);
});
