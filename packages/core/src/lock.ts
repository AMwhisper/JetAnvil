/** A lock records a selected graph, never a particular device's install/reuse split. */
import { createHash } from "node:crypto";
import {
  validateLockStructure,
  type LockEdge,
  type LockResolution,
  type LockTarget,
  type LockV1,
  type LockedWheel,
  type PythonLockEntry,
} from "@jetanvil/contracts";
import { freeze } from "./immutable.ts";
import {
  conflictsWithPythonVersion,
  isolationPlan,
  lockModes,
  type EnvironmentRequest,
} from "./isolation.ts";
import { planPythonEnvironment } from "./python-environment.ts";
import { order } from "./packages.ts";
import type { ProjectDocument } from "./project-document.ts";
import { canonical, type Registry } from "./registry.ts";
import type { Plan } from "./resolver.ts";

const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const compare = (a: unknown, b: unknown) => order(canonical(a), canonical(b));

function required<T>(table: Record<string, T>, id: string): T {
  if (!Object.hasOwn(table, id)) throw new Error("Missing lock reference: " + id);
  return table[id]!;
}

/** Include only the resolved dependencies of this environment in its fingerprint. */
function partitionDigest(lock: LockV1, resolution: LockResolution) {
  const { digest: _, ...graph } = resolution;
  const entries = <T>(ids: Iterable<string>, table: Record<string, T>) =>
    Object.fromEntries([...ids].map((id) => [id, required(table, id)]));
  const packages = entries(graph.packageRefs, lock.packages);
  const artifacts = entries(
    new Set(Object.values(packages).flatMap((pkg) => pkg.artifactRefs)),
    lock.artifacts,
  );
  const sources = entries(
    new Set([...Object.values(packages), ...Object.values(artifacts)].map((item) => item.sourceRef)),
    lock.sources,
  );
  return digest({
    projectId: lock.projectId,
    graph,
    packages,
    artifacts,
    sources,
    target: required(lock.targets, graph.targetRef),
  });
}

/** The controller supplies arrays whose non-empty shape we verify at the contract boundary. */
export type PythonLockInput = Pick<PythonLockEntry, "mode" | "source"> & {
  requirements: string[];
  lock: { pythonVersion: string; platform: string; packages: LockedWheel[] };
};

function pythonDigest(projectId: string, environment: string, input: PythonLockInput) {
  return digest({ projectId, environment, input });
}

function verifyPythonPartition(projectId: string, environment: string, entry: PythonLockEntry) {
  const { digest: expected, ...input } = entry;
  if (expected !== pythonDigest(projectId, environment, input))
    throw new Error("Python lock partition digest mismatch for " + environment);
  const versions = new Map<string, string>();
  let previous = "";
  for (const { name, version } of input.lock.packages) {
    if (name <= previous) throw new Error("Expected unique Python wheels sorted by distribution name");
    versions.set(name, version);
    previous = name;
  }
  previous = "";
  const direct = new Set<string>();
  for (const requirement of input.requirements) {
    const name = requirement.split(/[<>=]/, 1)[0]!;
    const bounds = requirement.slice(name.length);
    const normalized = [...new Set(bounds.split(","))].sort().join(",");
    if (requirement <= previous || direct.has(name) || normalized !== bounds)
      throw new Error("Expected canonical Python requirements for " + environment);
    direct.add(name);
    previous = requirement;
    const version = versions.get(name);
    if (!version) throw new Error("Missing locked wheel for " + name);
    if (conflictsWithPythonVersion(bounds, version))
      throw new Error("Locked version does not satisfy " + requirement);
  }
}

/** Replace only one Python partition. Installation state and device paths never enter the lock. */
export function withPythonLock(
  existing: LockV1 | undefined,
  projectId: string,
  environment: string,
  input: PythonLockInput,
): LockV1 {
  if (existing && verify(existing).projectId !== projectId) throw new Error("Lock project identity mismatch");
  const { integrity: _, ...base } = existing ?? {
    lockVersion: 1,
    projectId,
    generator: { name: "jetanvil", version: "0.2.23", resolverVersion: "1", normalizationVersion: 1 },
    sources: {},
    targets: {},
    packages: {},
    artifacts: {},
    resolutions: {},
    integrity: undefined,
  };
  const { digest: supplied, ...selection } = input as PythonLockInput & { digest?: string };
  const hash = pythonDigest(projectId, environment, selection);
  if (supplied !== undefined && supplied !== hash) throw new Error("Python lock partition digest mismatch");
  const content = {
    ...base,
    python: { ...existing?.python, [environment]: { ...selection, digest: hash } },
  };
  return parseLock(canonical({ ...content, integrity: { algorithm: "sha256", digest: digest(content) } }));
}

/** Validate only Python. A matching wheel set says nothing about native libraries or ROS interfaces. */
export function checkPythonLock(lock: LockV1, request: EnvironmentRequest): PythonLockEntry {
  if (verify(lock).projectId !== request.projectId) throw new Error("Lock project identity mismatch");
  const { environment } = request;
  if (!lock.python || !Object.hasOwn(lock.python, environment))
    throw new Error("Missing Python lock partition for " + environment);
  const entry = lock.python[environment]!;
  const plan = planPythonEnvironment(request);
  if (plan.blocked) throw new Error(plan.blocked);
  if (
    !lockModes(request).includes(entry.mode) ||
    canonical(entry.requirements) !== canonical(plan.requirements)
  )
    throw new Error("Python lock requirements changed for " + environment);
  return entry;
}

function verify(data: unknown): LockV1 {
  const result = validateLockStructure(data);
  if (!result.ok)
    throw new Error("Invalid lock at " + result.issues[0]?.path + ": " + result.issues[0]?.message);
  const { integrity, ...content } = result.value;
  if (digest(content) !== integrity.digest) throw new Error("Lock integrity mismatch");
  for (const [environment, entry] of Object.entries(content.python ?? {}))
    verifyPythonPartition(content.projectId, environment, entry);
  for (const [id, file] of Object.entries(content.artifacts)) {
    required(content.sources, file.sourceRef);
    if (id.includes(":sha256:") && id !== file.type + ":sha256:" + file.sha256)
      throw new Error("Lock artifact identity mismatch: " + id);
  }
  for (const pkg of Object.values(content.packages)) {
    required(content.sources, pkg.sourceRef);
    for (const id of pkg.artifactRefs) required(content.artifacts, id);
  }
  const seen = new Set<string>();
  for (const item of Object.values(content.resolutions)) {
    const target = required(content.targets, item.targetRef);
    if (target.executionMode !== item.isolation.strategy) throw new Error("Incompatible lock isolation");
    const key = item.environment + ":" + digest(target);
    if (seen.has(key)) throw new Error("Duplicate lock partition: " + key);
    seen.add(key);
    const members = new Set(item.packageRefs);
    const contains = (id: string) => {
      if (!members.has(id)) throw new Error("Package outside lock partition: " + id);
    };
    const providers = new Set<string>();
    for (const provider of item.providers) {
      contains(provider.packageRef);
      const need = provider.phase + ":" + provider.capability;
      if (providers.has(need)) throw new Error("Duplicate locked provider: " + need);
      providers.add(need);
      if (!item.roots[provider.phase]?.includes(provider.packageRef))
        throw new Error("Missing provider package in phase roots: " + need);
    }
    const children = Map.groupBy(item.dependencies, (edge) => edge.parentRef);
    for (const edge of item.dependencies) {
      contains(edge.parentRef);
      contains(edge.childRef);
    }
    // Debian permits cycles. Require reachability, not an acyclic package graph.
    const reach = new Set(Object.values(item.roots).flat());
    for (const id of reach) {
      contains(id);
      for (const edge of children.get(id) ?? []) reach.add(edge.childRef);
    }
    if (reach.size !== members.size) throw new Error("Unreachable package in lock partition");
    if (item.digest !== partitionDigest(result.value, item))
      throw new Error("Lock partition digest mismatch");
  }
  return result.value;
}

export function parseLock(text: string): LockV1 {
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error("Lock exceeds 8 MiB");
  const input: unknown = JSON.parse(text);
  // JSON.parse accepts repeated keys. Reject ambiguous content, including escaped keys.
  const stack: Set<string>[] = [];
  for (const [part, key] of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}]/g)) {
    if (part === "{") stack.push(new Set());
    else if (part === "}") stack.pop();
    else if (part.endsWith(":")) {
      const name = JSON.parse(key!);
      if (stack.at(-1)!.has(name)) throw new Error("Duplicate lock field: " + name);
      stack.at(-1)!.add(name);
    }
  }
  const lock = verify(input);
  freeze(lock);
  return lock;
}

function inputs(project: ProjectDocument, name: string) {
  const entry = project.environments.get(name);
  if (!entry) throw new Error("Unknown lock environment: " + name);
  if (!entry.resolverInput || entry.pending.length)
    throw new Error("Unresolved dependencies for " + name + ": " + entry.pending.join(", "));
  const env = entry.resolverInput.environment;
  const { target, isolation } = entry.settings;
  const { hardware, jetpack, l4t, channel = "ga", os, osVersion, rosDistribution } = target!;
  const platform: LockTarget = {
    hardware: hardware!,
    jetpack: jetpack!,
    l4t: l4t!,
    channel,
    architecture: env.target.architecture,
    executionMode: env.target.mode,
    ...(os && { os }),
    ...(osVersion && { osVersion }),
    ...(rosDistribution && { rosDistribution }),
  };
  const { allowSystemChanges, ...policy } = isolationPlan(entry.settings);
  const needs = env.needs.toSorted(compare);
  const requirementsDigest = digest({
    ...env,
    needs,
    platform,
    isolation: isolation ?? {},
    inference: entry.settings.inference ?? {},
  });
  return { env, needs, platform, policy, requirementsDigest };
}

function partition(registry: Registry, project: ProjectDocument, plan: Plan, lock: LockV1) {
  const { env, needs, platform, policy, requirementsDigest } = inputs(project, plan.environment);
  if (!plan.ok || plan.snapshotId !== registry.snapshotId || canonical(plan.target) !== canonical(env.target))
    throw new Error("Plan does not match lock target or registry snapshot");
  const targetRef = "target:" + digest(platform);
  const key = plan.environment + ":" + targetRef;
  if (lock.resolutions[key]) throw new Error("Duplicate plan for " + plan.environment);
  lock.targets[targetRef] = platform;
  const actions = [...plan.install, ...plan.reuse];
  const ids = new Map<string, string>();
  for (const row of actions) {
    const artifact = registry.packages.get(row.artifactRef ?? "");
    if (
      !artifact ||
      !artifact.filename ||
      artifact.sizeBytes === undefined ||
      row.packageName !== artifact.packageName ||
      row.packageVersion !== artifact.packageVersion ||
      row.architecture !== artifact.architecture ||
      ids.has(row.packageName) ||
      (row.packageSha256 && row.packageSha256 !== artifact.digests.sha256)
    )
      throw new Error("Missing or inconsistent artifact evidence for " + row.packageName);
    const id = artifact.id;
    ids.set(row.packageName, id);
    lock.artifacts[id] = {
      sourceRef: "registry",
      type: "deb",
      filename: artifact.filename.split("/").at(-1)!,
      size: artifact.sizeBytes,
      sha256: artifact.digests.sha256,
    };
    lock.packages[id] = {
      ecosystem: "deb",
      sourceRef: "registry",
      name: artifact.packageName,
      version: artifact.packageVersion,
      architecture: artifact.architecture,
      artifactRefs: [id],
    };
  }

  // A plan for a single lifecycle phase or an incomplete package closure must
  // never replace a full lock. Each hard relation group selects one alternative.
  const remaining = new Set<string>();
  for (const id of ids.values()) {
    for (const edge of registry.relationsFrom(id)) {
      if (edge.predicate !== "depends_on" && edge.predicate !== "pre_depends_on") continue;
      if (!("kind" in edge.object) || edge.object.kind !== "deb" || edge.parseStatus !== "parsed")
        throw new Error("Incomplete Debian relation: " + edge.id);
      edge.object.groups.forEach((_, group) => remaining.add([id, edge.predicate, edge.id, group].join("/")));
    }
  }
  const dependencies: LockEdge[] = [];
  for (const row of actions) {
    for (const reason of row.reasons) {
      if (reason.kind === "provider") continue;
      const parentRef = ids.get(reason.parent);
      if (!parentRef) throw new Error("Missing dependency parent: " + reason.parent);
      if (!remaining.delete([parentRef, reason.kind, reason.relationId, reason.group].join("/")))
        throw new Error("Unexpected lock dependency for " + reason.parent);
      dependencies.push({
        parentRef,
        childRef: row.artifactRef!,
        kind: reason.kind,
        relationId: reason.relationId,
        group: reason.group,
      });
    }
  }
  if (remaining.size) throw new Error("Incomplete dependency closure");
  const roots: LockResolution["roots"] = {};
  const providers = plan.capabilities.map((choice) => {
    const { phase, capability, precision, providerId, requested, fileSha256, artifactRef } = choice;
    const offer = registry.query(choice, env.target).matches.find((o) => o.provider.id === providerId);
    if (
      !offer ||
      offer.file.sha256 !== fileSha256 ||
      offer.artifact.id !== artifactRef ||
      offer.artifact.packageVersion !== choice.packageVersion ||
      ids.get(choice.packageName) !== artifactRef
    )
      throw new Error("Invalid provider evidence for " + capability);
    for (const edge of offer.requires) {
      const target = edge.object;
      if ("ref" in target && !plan.capabilities.some((c) => c.phase === phase && c.capability === target.ref))
        throw new Error("Missing provider requirement: " + target.ref);
    }
    const refs = (roots[phase] ??= []);
    if (!refs.includes(artifactRef)) refs.push(artifactRef);
    return {
      phase,
      capability,
      ...(precision && { precision }),
      providerId,
      requested,
      fileSha256,
      packageRef: artifactRef,
    };
  });
  for (const refs of Object.values(roots)) refs.sort();
  const requested = providers
    .filter((p) => p.requested)
    .map(({ phase, capability, precision }) => ({ phase, capability, ...(precision && { precision }) }));
  if (canonical(requested.sort(compare)) !== canonical(needs))
    throw new Error("Plan does not cover the project requirements");

  const resolution: LockResolution = {
    environment: plan.environment,
    targetRef,
    requirementsDigest,
    isolation: policy,
    roots,
    providers: providers.sort(compare),
    packageRefs: [...ids.values()].sort(),
    dependencies: dependencies.sort(compare),
    digest: "",
  };
  resolution.digest = partitionDigest(lock, resolution);
  lock.resolutions[key] = resolution;
}

/** Freeze supported, complete registry plans only. Unresolved packages must remain proposals. */
export function generateLock(registry: Registry, project: ProjectDocument, plans: readonly Plan[]): LockV1 {
  if (project.version !== 2 || !project.id) throw new Error("A lock requires a persistent Project v2 UUID");
  if (!plans.length) throw new Error("Expected at least one complete plan");
  const lock: LockV1 = {
    lockVersion: 1,
    projectId: project.id,
    generator: { name: "jetanvil", version: "0.2.17", resolverVersion: "1", normalizationVersion: 1 },
    sources: { registry: { kind: "registry", snapshotId: registry.snapshotId } },
    targets: {},
    packages: {},
    artifacts: {},
    resolutions: {},
    integrity: { algorithm: "sha256", digest: "" },
  };
  for (const plan of plans) partition(registry, project, plan, lock);
  const { integrity, ...content } = lock;
  integrity.digest = digest(content);
  const result = verify(JSON.parse(canonical(lock)));
  freeze(result);
  return result;
}

/** Throws on drift. A fresh expected lock also checks all selected providers, packages and source identities. */
export function checkLock(
  lock: LockV1,
  project: ProjectDocument,
  environment: string,
  expected?: LockV1,
): void {
  const entry = project.environments.get(environment);
  if (entry && project.source.version === 2) {
    const { settings } = entry;
    const packages = Object.values(settings.dependencies ?? {}).flat();
    if (packages.some((item) => item.kind === "python")) {
      const request = { projectId: project.source.project.id, environment, settings };
      const selected = checkPythonLock(lock, request);
      // A Python partition alone cannot satisfy an unresolved native or interface requirement.
      if (
        packages.some((item) => item.kind !== "python") ||
        settings.inference ||
        Object.values(settings.capabilities ?? {}).some((items) => items.length) ||
        Object.keys(project.source.interfaces?.requires ?? {}).length
      )
        throw new Error("Unresolved non-Python dependencies for " + environment);
      if (expected && selected.digest !== checkPythonLock(expected, request).digest)
        throw new Error("Frozen lock resolution differs for " + environment);
      return;
    }
  }
  const { platform, requirementsDigest, policy } = inputs(project, environment);
  function find(input: LockV1) {
    verify(input);
    if (project.id !== input.projectId) throw new Error("Lock project identity mismatch");
    const resolution = Object.values(input.resolutions).find(
      (item) =>
        item.environment === environment && canonical(input.targets[item.targetRef]) === canonical(platform),
    );
    if (!resolution) throw new Error("Missing lock partition for " + environment);
    if (
      resolution.requirementsDigest !== requirementsDigest ||
      canonical(resolution.isolation) !== canonical(policy)
    )
      throw new Error("Lock requirements changed for " + environment);
    return resolution.digest;
  }
  const previous = find(lock);
  if (expected && previous !== find(expected))
    throw new Error("Frozen lock resolution differs for " + environment);
}
