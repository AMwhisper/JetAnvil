/** Read-only indexes over a structurally validated, content-addressed Registry v2. */
import { freeze, readonlyIndex } from "./immutable.ts";
import { createHash } from "node:crypto";
import {
  validateRegistryStructure,
  type Capability,
  type DebArtifact,
  type DebFile,
  type Evidence,
  type Platform,
  type Provider,
  type RegistryV2,
  type Relation,
  type Scope,
  type Verification,
} from "@jetanvil/contracts";

export type Target = {
  releaseRef: string;
  platformRef: string;
  hardwareRef: string;
  architecture: string;
  mode: "native" | "container";
};

export type Need = {
  capability: string;
  phase: "build" | "deploy" | "run" | "verify";
  precision?: string;
};

export type Offer = {
  provider: Provider;
  artifact: DebArtifact;
  file: DebFile;
  relation: Relation;
  requires: Relation[];
};

type Row = { id: string };
const byId = (a: Row, b: Row) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// RFC 8785 on the contracts package's strict JSON domain. Build object text directly
// so that integer-like keys in raw evidence are also ordered by UTF-16 code units.
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const entries = Object.keys(value)
    .sort()
    .map((key) => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key]));
  return "{" + entries.join(",") + "}";
}

export function registrySnapshotId(graph: RegistryV2): string {
  const { schemaVersion, metadata, ...collections } = graph;
  const payload = {
    schemaVersion,
    metadata: { normalizationVersion: metadata.normalizationVersion },
    ...Object.fromEntries(Object.entries(collections).map(([key, rows]) => [key, rows.toSorted(byId)])),
  };
  return "registry:sha256:" + createHash("sha256").update(canonical(payload)).digest("hex");
}

function index<T extends Row>(rows: T[]): ReadonlyMap<string, T> {
  return readonlyIndex(rows.map((row) => [row.id, row] as const));
}

function checkReferences(graph: RegistryV2): Map<string, string> {
  const { schemaVersion, metadata, ...collections } = graph;
  const groups = new Map<string, string>();
  for (const [group, rows] of Object.entries(collections)) {
    for (const { id } of rows) {
      if (groups.has(id)) throw new Error(`Duplicate Registry ID: ${id}`);
      groups.set(id, group);
    }
  }
  const check = (ref: string, ...allowed: string[]) => {
    const group = groups.get(ref);
    if (!group || (allowed.length && !allowed.includes(group))) {
      throw new Error(`Invalid Registry reference: ${ref} (expected ${allowed.join("|") || "existing ID"})`);
    }
  };
  for (const row of Object.values(collections).flat()) {
    if ("evidenceRefs" in row) row.evidenceRefs.forEach((id) => check(id, "evidence"));
    if ("verificationRefs" in row) row.verificationRefs?.forEach((id) => check(id, "verifications"));
    if ("softwareRef" in row) check(row.softwareRef, "software");
    if ("buildRef" in row && row.buildRef) check(row.buildRef, "builds");
    if ("distributionRef" in row && row.distributionRef) check(row.distributionRef, "distributions");
    if ("definition" in row && row.definition.kind === "componentSet") {
      row.definition.componentRefs.forEach((id) => check(id, "builds", "distributions", "artifacts"));
    }
    if ("snapshotRef" in row) check(row.snapshotRef, "sourceSnapshots");
    if ("upstreamSnapshotRef" in row && row.upstreamSnapshotRef)
      check(row.upstreamSnapshotRef, "sourceSnapshots");
    if ("scope" in row) {
      row.scope?.hardwareRefs?.forEach((id) => check(id, "hardware"));
      row.scope?.platformRefs?.forEach((id) => check(id, "platforms"));
      row.scope?.releaseRefs?.forEach((id) => check(id, "releases"));
    }
  }
  for (const row of graph.sourceSnapshots) check(row.sourceRef, "sources");
  for (const row of graph.repositoryIndexes) check(row.repositoryRef, "repositories");
  for (const row of graph.verifications) check(row.subjectRef);
  for (const row of graph.providers) if (row.artifactRef) check(row.artifactRef, "artifacts");
  for (const a of graph.artifacts) {
    if (a.id !== `${a.format}:sha256:${a.digests.sha256}`) throw new Error(`Invalid artifact ID: ${a.id}`);
    if (a.format === "deb") a.files?.forEach((f) => check(f.evidenceRef, "evidence"));
  }
  for (const { predicate, subject, object } of graph.relations) {
    check(subject);
    if ("ref" in object) {
      check(object.ref);
      if (predicate === "provides" || predicate === "requires") {
        if (predicate === "provides") check(subject, "providers");
        else check(subject, "providers", "stacks", "builds", "distributions");
        check(object.ref, "capabilities");
      } else if (predicate === "targets_platform") {
        check(subject, "releases");
        check(object.ref, "platforms");
      } else if (predicate === "listed_in") {
        check(subject, "artifacts");
        check(object.ref, "repositoryIndexes");
      }
    } else if (object.kind === "deb") {
      check(subject, "artifacts");
      if (!subject.startsWith("deb:")) throw new Error(`Invalid Debian subject: ${subject}`);
    }
  }
  return groups;
}

function scopeMismatch(scope: Scope | undefined, target: Target, explicit = false): string | undefined {
  const values = {
    releaseRefs: target.releaseRef,
    platformRefs: target.platformRef,
    hardwareRefs: target.hardwareRef,
    architectures: target.architecture,
    modes: target.mode,
  };
  for (const key of Object.keys(values) as (keyof Scope)[]) {
    const allowed: string[] | undefined = scope?.[key];
    if (allowed ? !allowed.includes(values[key]) : explicit) return `${key} does not cover ${values[key]}`;
  }
}

function mismatch(edge: Relation, need: Need, target: Target): string | undefined {
  const claim = edge.predicate === "provides";
  const { phases, precisions } = edge.constraints ?? {};
  if (phases ? !phases.includes(need.phase) : claim) return `unsupported phase ${need.phase}`;
  if (need.precision !== undefined && (precisions ? !precisions.includes(need.precision) : claim)) {
    return `unsupported precision ${need.precision}`;
  }
  return scopeMismatch(edge.scope, target, claim);
}

function hasUnsupportedConstraints(edge: Relation): boolean {
  const { pythonTags, platformTags, abiTags } = edge.constraints ?? {};
  return !!(pythonTags || platformTags || abiTags);
}

export class Registry {
  readonly snapshotId: string;
  readonly packages: ReadonlyMap<string, DebArtifact>;
  readonly platforms: ReadonlyMap<string, Platform>;
  readonly capabilities: ReadonlyMap<string, Capability>;
  readonly providers: ReadonlyMap<string, Provider>;
  readonly evidence: ReadonlyMap<string, Evidence>;
  readonly #checks: ReadonlyMap<string, Verification>;
  readonly #groups: Map<string, string>;
  readonly #outgoing: Map<string, Relation[]>;
  readonly #claims: Map<string, Relation[]>;

  constructor(data: unknown, expectedSnapshotId?: string) {
    const result = validateRegistryStructure(data);
    if (!result.ok) {
      const first = result.issues[0];
      throw new Error(`Invalid Registry structure at ${first?.path}: ${first?.message}`);
    }
    const graph = structuredClone(result.value);
    this.#groups = checkReferences(graph);
    this.snapshotId = registrySnapshotId(graph);
    if (
      this.snapshotId !== graph.metadata.snapshotId ||
      this.snapshotId === graph.metadata.parentSnapshotId
    ) {
      throw new Error("Invalid Registry snapshotId or self-referencing parent");
    }
    if (expectedSnapshotId !== undefined && expectedSnapshotId !== this.snapshotId) {
      throw new Error("Registry snapshotId differs from the trusted snapshotId");
    }
    for (const rows of Object.values(graph)) if (Array.isArray(rows)) rows.sort(byId);
    freeze(graph);
    this.platforms = index(graph.platforms);
    this.packages = index(graph.artifacts.filter((artifact) => artifact.format === "deb"));
    this.providers = index(graph.providers);
    this.capabilities = index(graph.capabilities);
    this.evidence = index(graph.evidence);
    this.#checks = index(graph.verifications);
    this.#outgoing = Map.groupBy(graph.relations, (edge) => edge.subject);
    for (const edges of this.#outgoing.values()) Object.freeze(edges);
    this.#claims = Map.groupBy(
      graph.relations.filter((edge) => edge.predicate === "provides"),
      (edge) => ("ref" in edge.object ? edge.object.ref : ""),
    );
    Object.freeze(this);
  }

  relationsFrom(id: string): readonly Relation[] {
    return this.#outgoing.get(id) ?? [];
  }

  /** Infer a compatible release only when the snapshot has one applicable claim. */
  releasesFor(platform: Omit<Target, "releaseRef">): string[] {
    const refs: string[] = [];
    for (const [releaseRef, group] of this.#groups) {
      if (group === "releases" && !this.matchTarget({ ...platform, releaseRef }).length)
        refs.push(releaseRef);
    }
    return refs;
  }

  matchTarget(target: Target): string[] {
    const errors: string[] = [];
    if (this.#groups.get(target.releaseRef) !== "releases")
      errors.push(`Unknown release ${target.releaseRef}`);
    if (!this.platforms.has(target.platformRef)) errors.push(`Unknown platform ${target.platformRef}`);
    if (this.#groups.get(target.hardwareRef) !== "hardware")
      errors.push(`Unknown hardware ${target.hardwareRef}`);
    const matched = this.relationsFrom(target.releaseRef).some(
      (edge) =>
        edge.predicate === "targets_platform" &&
        edge.parseStatus === "parsed" &&
        "ref" in edge.object &&
        edge.object.ref === target.platformRef &&
        !scopeMismatch(edge.scope, target),
    );
    if (!errors.length && !matched) {
      errors.push(
        `No targets_platform claim for ${target.releaseRef}, ${target.platformRef}, ${target.hardwareRef}`,
      );
    }
    return errors;
  }

  #file(provider: Provider, artifact: DebArtifact, relation: Relation): DebFile | undefined {
    if (artifact.integrityStatus !== "verified") return;
    const paths = artifact.files?.filter((f) => f.path === provider.filePath);
    if (paths?.length !== 1) return;
    const file = paths[0]!;
    const ref = file.evidenceRef;
    if (
      this.evidence.get(ref)?.parseStatus !== "parsed" ||
      ![relation, provider, artifact].every((row) => row.evidenceRefs.includes(ref))
    )
      return;
    const verified = artifact.verificationRefs?.some((id) => {
      const check = this.#checks.get(id);
      return (
        check?.method === "digest" &&
        check.result === "pass" &&
        check.subjectRef === artifact.id &&
        check.evidenceRefs.includes(ref)
      );
    });
    if (!verified) return;
    if (provider.kind === "library" && file.soname) return file;
    if (provider.kind === "executable" && file.executable && !file.soname) return file;
  }

  query(need: Need, target: Target): { matches: Offer[]; rejected: string[] } {
    const matches: Offer[] = [];
    const rejected = this.matchTarget(target);
    if (!this.capabilities.has(need.capability)) rejected.push(`Unknown capability ${need.capability}`);
    if (rejected.length) return { matches, rejected };
    const claims = this.#claims.get(need.capability) ?? [];
    if (!claims.length) rejected.push(`No provider declaration for ${need.capability}`);
    for (const relation of claims) {
      const provider = this.providers.get(relation.subject)!;
      const artifact = this.packages.get(provider.artifactRef ?? "");
      const file = artifact && this.#file(provider, artifact, relation);
      const reason = mismatch(relation, need, target);
      if (reason) {
        rejected.push(`${provider.id}: ${reason}`);
        continue;
      }
      if (
        !artifact ||
        !file ||
        artifact.architecture !== target.architecture ||
        target.architecture !== "arm64" ||
        relation.parseStatus !== "parsed"
      ) {
        rejected.push(`${provider.id}: missing verified ARM64 package file evidence`);
        continue;
      }
      const requires = this.relationsFrom(provider.id).filter(
        (edge) => edge.predicate === "requires" && !mismatch(edge, need, target),
      );
      // An unknown condition on an applicable requirement must never silently drop a dependency.
      if ([relation, ...requires].some(hasUnsupportedConstraints)) {
        rejected.push(`${provider.id}: unsupported Python constraints`);
        continue;
      }
      if (
        requires.some(
          (edge) => edge.parseStatus !== "parsed" || !edge.evidenceRefs.includes(file.evidenceRef),
        )
      ) {
        rejected.push(`${provider.id}: incomplete requirement evidence`);
        continue;
      }
      matches.push({ provider, artifact, file, relation, requires });
    }
    matches.sort((a, b) => byId(a.provider, b.provider));
    return { matches, rejected };
  }
}
