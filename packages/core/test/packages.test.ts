import { createHash } from "node:crypto";
import type { DebArtifact, DependencyGroup, PackageSelector, Relation } from "@jetanvil/contracts";
import { expect, it } from "vitest";
import { DebianIndex } from "../src/debian.ts";
import type { Device, Diagnostic, InstalledPackage } from "../src/device.ts";
import { PackagePool, type PackageReason } from "../src/packages.ts";
import type { Registry } from "../src/registry.ts";

const apt = new DebianIndex(
  {
    formatVersion: 1,
    snapshotId: "fixture",
    ranks: { "1": 0, "2": 1, "3": 2 },
    provides: { "virtual (= 2)": [{ packageName: "virtual", version: "2" }] },
  },
  "fixture",
);

function deb(name: string, overrides: Partial<DebArtifact> = {}): DebArtifact {
  return {
    id: name,
    name,
    packageName: name,
    packageVersion: "1",
    architecture: "arm64",
    format: "deb",
    digests: {
      sha256: createHash("sha256")
        .update(overrides.id ?? name)
        .digest("hex"),
    },
    integrityStatus: "declared",
    filename: name + ".deb",
    evidenceRefs: ["evidence-" + name],
    installedSizeBytes: 10,
    sizeBytes: 5,
    ...overrides,
  };
}

function installed({ packageName, packageVersion, architecture }: DebArtifact): InstalledPackage {
  return { packageName, packageVersion, architecture };
}

function group(first: string | PackageSelector, ...rest: string[]): DependencyGroup {
  return {
    anyOf: [
      typeof first === "string" ? { packageName: first } : first,
      ...rest.map((packageName) => ({ packageName })),
    ],
  };
}

type Predicate = "depends_on" | "pre_depends_on" | "conflicts_with" | "breaks";
function edge(
  subject: string,
  predicate: Predicate,
  first: DependencyGroup,
  ...rest: DependencyGroup[]
): Relation {
  const groups: [DependencyGroup, ...DependencyGroup[]] = [first, ...rest];
  const raw = groups
    .map((g) =>
      g.anyOf.map((a) => a.packageName + (a.operator ? ` (${a.operator} ${a.version})` : "")).join(" | "),
    )
    .join(", ");
  return {
    id: subject + "/" + predicate,
    subject,
    predicate,
    basis: "declared",
    parseStatus: "parsed",
    evidenceRefs: ["evidence-" + subject],
    object: { kind: "deb", raw, groups },
  };
}

const reason: PackageReason = {
  kind: "provider",
  phase: "run",
  capability: "fixture.runtime",
  providerId: "fixture",
  relationId: "provides",
};

function solve(artifacts: DebArtifact[], edges: Relation[], device: Partial<Device> = {}) {
  const registry: Pick<Registry, "packages" | "relationsFrom"> = {
    packages: new Map(artifacts.map((pkg) => [pkg.id, pkg])),
    relationsFrom: (id) => edges.filter((e) => e.subject === id),
  };
  const pool = new PackagePool(registry, apt, {
    source: "simulated",
    inventory: "complete",
    installed: [],
    target: {
      releaseRef: "release",
      hardwareRef: "hardware",
      platformRef: "platform",
      architecture: "arm64",
      mode: "native",
    },
    ...device,
  });
  const rejected: Diagnostic[] = [];
  const plan = pool.solve(new Map([["app", [reason]]]), {
    tick() {},
    reject: (issue) => rejected.push(issue),
  });
  return { plan, rejected };
}

it("chooses one shared package across two OR groups even when each first alternative is cheaper", () => {
  const artifacts = [deb("app"), deb("left"), deb("right"), deb("shared", { installedSizeBytes: 100 })];
  const deps = edge("app", "depends_on", group("left", "shared"), group("right", "shared"));
  const { plan } = solve(artifacts, [deps]);
  expect(plan?.cost).toEqual({ count: 2, installedSizeBytes: 110, downloadBytes: 10 });
  expect(plan?.install.map((a) => a.packageName)).toEqual(["app", "shared"]);
  expect(plan?.install[0]?.reasons).toEqual([reason]);
  expect(plan?.install[1]?.reasons).toMatchObject([
    { kind: "depends_on", group: 0, parent: "app", relationId: deps.id, selector: { packageName: "shared" } },
    { kind: "depends_on", group: 1, parent: "app", relationId: deps.id, selector: { packageName: "shared" } },
  ]);
  // A tight storage limit invalidates the smallest package count, but permits both small packages.
  expect(solve(artifacts, [deps], { freeBytes: 30 }).plan?.install.map((a) => a.packageName)).toEqual([
    "app",
    "left",
    "right",
  ]);
});

it("compares installed size, then download size, and never treats unknown sizes as zero", () => {
  const candidates = [
    deb("app"),
    deb("unknown", { installedSizeBytes: undefined, sizeBytes: 0 }),
    deb("large", { installedSizeBytes: 15, sizeBytes: 1 }),
    deb("slow", { sizeBytes: 7 }),
    deb("winner"),
  ];
  const alternatives = edge("app", "depends_on", group("unknown", "large", "slow", "winner"));
  const { plan } = solve(candidates, [alternatives]);
  expect(plan?.install.map((p) => p.packageName)).toEqual(["app", "winner"]);
  expect(plan?.cost).toEqual({ count: 2, installedSizeBytes: 20, downloadBytes: 10 });
});

it.each([undefined, 11])("blocks unknown or excessive installed bytes under a hard limit (%s)", (bytes) => {
  const result = solve([deb("app", { installedSizeBytes: bytes })], [], { freeBytes: 10 });
  expect(result.plan).toBeUndefined();
  expect(result.rejected).toMatchObject([{ code: "storage" }]);
});

it.each(["conflicts_with", "breaks"] as const)(
  "respects %s in either direction with unrequested installed packages",
  (predicate) => {
    const pinned = deb("base");
    for (const [from, to] of [
      ["app", "base"],
      ["base", "app"],
    ] as const) {
      const conflict = edge(from, predicate, group(to));
      const result = solve([deb("app"), pinned], [conflict], { installed: [installed(pinned)] });
      expect(result.plan).toBeUndefined();
      expect(result.rejected).toMatchObject([{ code: "conflict", relationId: conflict.id }]);
    }
  },
);

it("retains an installed version, backtracks past an incompatible upgrade, and reports its cause", () => {
  const needsNewer = { packageName: "base", operator: ">=", version: "2" } as const;
  const artifacts = [deb("app"), deb("base", { packageVersion: "2" }), deb("fallback")];
  const device = { installed: [installed(deb("base"))] };
  const deps = edge("app", "depends_on", group(needsNewer));
  const failed = solve(artifacts, [deps], device);
  expect(failed.plan).toBeUndefined();
  expect(failed.rejected).toMatchObject([{ code: "pinned", relationId: deps.id }]);
  const alternative = edge("app", "depends_on", group(needsNewer, "fallback"));
  const result = solve(artifacts, [alternative], device);
  expect(result.plan?.install.map((a) => a.packageName)).toEqual(["app", "fallback"]);
  expect(result.plan?.reuse).toEqual([]);
});

it("reconsiders an OR selection when its transitive dependencies conflict with another required package", () => {
  const artifacts = ["app", "primary", "legacy", "fallback", "required"].map((name) => deb(name));
  const conflict = edge("legacy", "conflicts_with", group("required"));
  const { plan } = solve(artifacts, [
    edge("app", "depends_on", group("required"), group("primary", "fallback")),
    edge("primary", "depends_on", group("legacy")),
    conflict,
  ]);
  expect(plan?.install.map((a) => a.packageName)).toEqual(["app", "fallback", "required"]);
  expect(plan?.install[1]?.reasons).toMatchObject([
    { parent: "app", group: 1, relationId: "app/depends_on" },
  ]);
});

it("uses an unlisted but installed compatible dependency over a new alternative", () => {
  const dep = edge("app", "depends_on", group("other", "base"));
  const base = installed(deb("base", { packageVersion: "3" }));
  const { plan } = solve([deb("app"), deb("other")], [dep], { installed: [base] });
  expect(plan?.install.map((a) => a.packageName)).toEqual(["app"]);
  expect(plan?.reuse).toMatchObject([{ ...base, match: "inventory", evidenceRefs: [] }]);
  expect(plan?.reuse[0]?.artifactRef).toBeUndefined();
});

it("matches a versioned virtual Pre-Depends and ignores its provider's conflict with itself", () => {
  const impl = deb("impl", { debProvides: "virtual (= 2)" });
  const needs = group({ packageName: "virtual", operator: "=", version: "2" });
  const relations = [
    edge("app", "pre_depends_on", needs, group("impl")),
    edge("impl", "conflicts_with", group("virtual")),
  ];
  const { plan } = solve([deb("app"), impl], relations, { installed: [installed(impl)] });
  expect(plan?.cost.count).toBe(1);
  expect(plan?.reuse).toMatchObject([
    {
      packageName: "impl",
      match: "coordinate",
      reasons: [
        { kind: "pre_depends_on", selector: { packageName: "virtual", version: "2" } },
        { kind: "pre_depends_on", selector: { packageName: "impl" } },
      ],
    },
  ]);
});

it("terminates self and mutual dependencies without duplicate actions or lost reasons", () => {
  const { plan } = solve(
    [deb("app"), deb("helper")],
    [edge("app", "depends_on", group("app"), group("helper")), edge("helper", "depends_on", group("app"))],
  );
  expect(plan?.install.map((a) => a.packageName)).toEqual(["app", "helper"]);
  expect(plan?.install[0]?.reasons).toMatchObject([reason, { parent: "app" }, { parent: "helper" }]);
});

it("rejects ambiguous coordinates until the installed digest uniquely identifies the artifact", () => {
  const alt = deb("app", { id: "app-other" });
  const artifacts = [deb("app"), alt];
  const ambiguous = solve(artifacts, []);
  expect(ambiguous.plan).toBeUndefined();
  expect(ambiguous.rejected).toMatchObject([{ code: "ambiguous" }]);
  const first = artifacts[0]!;
  expect(solve(artifacts, [], { installed: [installed(first)] }).plan).toBeUndefined();
  const pinned = solve(artifacts, [], {
    installed: [{ ...installed(first), packageSha256: first.digests.sha256 }],
  });
  expect(pinned.plan?.install).toEqual([]);
  expect(pinned.plan?.reuse).toMatchObject([{ match: "digest", artifactRef: first.id }]);
});

it("reports the offending edge and all unavailable alternatives", () => {
  const dep = edge("app", "depends_on", group("absent", "foreign"));
  const failed = solve([deb("app"), deb("foreign", { architecture: "amd64" })], [dep]);
  expect(failed.plan).toBeUndefined();
  expect(failed.rejected).toMatchObject([{ code: "dependency", relationId: dep.id }]);
  expect(failed.rejected[0]?.message).toContain("absent | foreign");
});
