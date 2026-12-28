import type { DebArtifact, DependencyGroup, PackageSelector, Relation } from "@jetanvil/contracts";
import type { DebianIndex, PackageInfo } from "./debian.ts";
import type { Device, Diagnostic, InstalledPackage } from "./device.ts";
import type { Registry } from "./registry.ts";

export type PackageReason =
  | { kind: "provider"; phase: string; capability: string; providerId: string; relationId: string }
  | {
      kind: "depends_on" | "pre_depends_on";
      parent: string;
      relationId: string;
      group: number;
      selector: PackageSelector;
      alternatives: readonly PackageSelector[];
    };

export type PackageAction = PackageInfo & {
  artifactRef?: string;
  packageSha256?: string;
  evidenceRefs: readonly string[];
  match: "new" | "digest" | "coordinate" | "inventory";
  reasons: PackageReason[];
};

export type Cost = { count: number; installedSizeBytes: number | null; downloadBytes: number | null };

type Candidate = {
  info: PackageInfo;
  artifact?: DebArtifact;
  local?: InstalledPackage;
  blocked?: Diagnostic;
  deps: Requirement[];
  conflicts: Relation[];
};
type Requirement = { owner: string; edge: Relation; group: DependencyGroup; index: number };
type Selection = Map<string, Candidate>;
export type PackageSolution = { cost: Cost; install: PackageAction[]; reuse: PackageAction[] };
export type Search = { tick(): void; reject(issue: Diagnostic): void };

const emptyCost: Cost = { count: 0, installedSizeBytes: 0, downloadBytes: 0 };

function plus(a: number | null, b?: number) {
  return a !== null && b !== undefined && Number.isSafeInteger(a + b) ? a + b : null;
}

function add(cost: Cost, candidate: Candidate): Cost {
  if (candidate.local) return cost;
  return {
    count: cost.count + 1,
    installedSizeBytes: plus(cost.installedSizeBytes, candidate.artifact?.installedSizeBytes),
    downloadBytes: plus(cost.downloadBytes, candidate.artifact?.sizeBytes),
  };
}

/** Unknown byte totals sort after known ones. All components are monotone under additions. */
export function compareCost(a: Cost, b: Cost): number {
  for (const key of ["count", "installedSizeBytes", "downloadBytes"] as const) {
    if (a[key] !== b[key]) return (a[key] ?? Infinity) - (b[key] ?? Infinity);
  }
  return 0;
}

function candidate(
  registry: Pick<Registry, "packages" | "relationsFrom">,
  info: PackageInfo,
  artifact?: DebArtifact,
  local?: InstalledPackage,
): Candidate {
  const item: Candidate = { info, artifact, local, deps: [], conflicts: [] };
  if (!artifact) return item;
  for (const observation of local?.files ?? []) {
    const file = artifact.files?.find((f) => f.path === observation.path || f.member === observation.path);
    if (file && (!observation.present || (observation.sha256 && observation.sha256 !== file.sha256))) {
      item.blocked = { code: "file", message: `${info.packageName}: missing or changed ${file.path}` };
    }
  }
  for (const edge of registry.relationsFrom(artifact.id)) {
    const obj = edge.object;
    if (!("kind" in obj) || obj.kind !== "deb") continue;
    if (edge.parseStatus !== "parsed" || edge.scope || edge.constraints) {
      item.blocked = {
        code: "dependency",
        message: `${info.packageName}: unsupported or partial Debian relation`,
        relationId: edge.id,
      };
    } else if (edge.predicate === "depends_on" || edge.predicate === "pre_depends_on") {
      obj.groups.forEach((group, index) => item.deps.push({ owner: info.packageName, edge, group, index }));
    } else {
      item.conflicts.push(edge);
    }
  }
  return item;
}

function conflict(a: Candidate, b: Candidate, apt: DebianIndex, arch: string): Diagnostic | undefined {
  for (const edge of a.conflicts) {
    const obj = edge.object;
    if (
      "kind" in obj &&
      obj.kind === "deb" &&
      obj.groups.some((g) => g.anyOf.some((atom) => apt.matches(b.info, atom, arch)))
    ) {
      return {
        code: "conflict",
        relationId: edge.id,
        message: `${a.info.packageName} ${edge.predicate} ${b.info.packageName}=${b.info.packageVersion}`,
      };
    }
  }
}

function actions(
  selected: Selection,
  cost: Cost,
  roots: Map<string, PackageReason[]>,
  matched: (item: Candidate, req: Requirement) => PackageSelector | undefined,
): PackageSolution {
  const solution: PackageSolution = { cost, install: [], reuse: [] };
  const reasons = new Map<string, PackageReason[]>();
  for (const item of selected.values()) {
    reasons.set(item.info.packageName, [...(roots.get(item.artifact?.id ?? "") ?? [])]);
  }
  for (const { deps } of selected.values()) {
    for (const req of deps) {
      for (const item of selected.values()) {
        const selector = matched(item, req);
        if (!selector) continue;
        reasons.get(item.info.packageName)!.push({
          kind: req.edge.predicate === "depends_on" ? "depends_on" : "pre_depends_on",
          parent: req.owner,
          group: req.index,
          relationId: req.edge.id,
          selector,
          alternatives: req.group.anyOf,
        });
        break;
      }
    }
  }
  for (const name of [...selected.keys()].sort()) {
    const { info, artifact, local } = selected.get(name)!;
    (local ? solution.reuse : solution.install).push({
      packageName: name,
      packageVersion: info.packageVersion,
      architecture: info.architecture,
      artifactRef: artifact?.id,
      packageSha256: local ? local.packageSha256 : artifact?.digests.sha256,
      multiArch: info.multiArch,
      debProvides: info.debProvides,
      evidenceRefs: artifact?.evidenceRefs ?? [],
      match: !local ? "new" : !artifact ? "inventory" : local.packageSha256 ? "digest" : "coordinate",
      reasons: reasons.get(name)!,
    });
  }
  return solution;
}

/** One package universe per solve. Installed packages remain pinned even when not requested. */
export class PackagePool {
  readonly #apt: DebianIndex;
  readonly #device: Device;
  readonly #byId = new Map<string, Candidate>();
  readonly #offers = new Map<string, Candidate[]>();
  readonly #pinned = new Map<string, Candidate>();

  constructor(registry: Pick<Registry, "packages" | "relationsFrom">, apt: DebianIndex, device: Device) {
    this.#apt = apt;
    this.#device = device;
    const arm = [...registry.packages.values()].filter(
      (a) => a.architecture === device.target.architecture || a.architecture === "all",
    );
    const coordinate = (a: PackageInfo) => [a.packageName, a.architecture, a.packageVersion].join("/");
    const variants = Map.groupBy(arm, coordinate);
    const register = (item: Candidate) => {
      for (const name of apt.names(item.info)) {
        const list = this.#offers.get(name) ?? [];
        list.push(item);
        this.#offers.set(name, list);
      }
    };
    for (const local of device.installed.toSorted((a, b) => order(a.packageName, b.packageName))) {
      const all = variants.get(coordinate(local)) ?? [];
      const exact = all.filter((a) => !local.packageSha256 || local.packageSha256 === a.digests.sha256);
      const artifact = exact.length === 1 ? exact[0] : undefined;
      const item = candidate(registry, artifact ?? local, artifact, local);
      if (
        all.length &&
        (!artifact ||
          artifact.integrityStatus === "failed" ||
          (local.multiArch !== undefined && local.multiArch !== artifact.multiArch) ||
          (local.debProvides !== undefined && local.debProvides !== artifact.debProvides))
      ) {
        item.blocked = {
          code: "ambiguous",
          message: `Inventory cannot uniquely identify ${coordinate(local)}`,
        };
      }
      this.#pinned.set(local.packageName, item);
      register(item);
    }
    for (const artifact of arm) {
      const local = this.#pinned.get(artifact.packageName);
      if (local?.artifact?.id === artifact.id) {
        this.#byId.set(artifact.id, local);
        continue;
      }
      const item = candidate(registry, artifact, artifact);
      if (local) {
        item.blocked = local.blocked ?? {
          code: "pinned",
          message: `${artifact.packageName} pinned to ${local.info.packageVersion}, cannot select ${artifact.packageVersion}`,
        };
      } else if (variants.get(coordinate(artifact))!.length > 1) {
        item.blocked = { code: "ambiguous", message: `Multiple DEB digests at ${coordinate(artifact)}` };
      } else if (artifact.integrityStatus === "failed") {
        item.blocked = { code: "dependency", message: `Failed DEB integrity check: ${artifact.id}` };
      }
      this.#byId.set(artifact.id, item);
      register(item);
    }
  }

  #blocked(item: Candidate, selected: Selection): Diagnostic | undefined {
    if (item.blocked) return item.blocked;
    const arch = this.#device.target.architecture;
    const name = item.info.packageName;
    if (selected.has(name) && selected.get(name) !== item) {
      return { code: "dependency", message: `Incompatible versions of ${name}` };
    }
    // A DEB can conflict with a virtual package it provides itself.
    for (const other of [...this.#pinned.values(), ...selected.values()]) {
      if (item === other) continue;
      const problem = conflict(item, other, this.#apt, arch) ?? conflict(other, item, this.#apt, arch);
      if (problem) return problem;
    }
  }

  solve(roots: Map<string, PackageReason[]>, search: Search): PackageSolution | undefined {
    const initial: Selection = new Map();
    let cost = { ...emptyCost };
    for (const id of [...roots.keys()].sort()) {
      const item = this.#byId.get(id);
      if (!item) {
        search.reject({ code: "dependency", message: `No DEB ${id}` });
        return;
      }
      const issue = this.#blocked(item, initial);
      if (issue) {
        search.reject({ ...issue, relationId: issue.relationId ?? roots.get(id)?.[0]?.relationId });
        return;
      }
      initial.set(item.info.packageName, item);
      cost = add(cost, item);
    }

    let best: PackageSolution | undefined;
    const arch = this.#device.target.architecture;
    const match = (item: Candidate, req: Requirement) =>
      req.group.anyOf.find((s) => this.#apt.matches(item.info, s, arch));
    const visit = (selected: Selection, pending: Requirement[], cost: Cost): void => {
      search.tick();
      if (best && compareCost(cost, best.cost) >= 0) return;
      const free = this.#device.freeBytes;
      if (free !== undefined && (cost.installedSizeBytes === null || cost.installedSizeBytes > free)) {
        search.reject({ code: "storage", message: `Installed size exceeds ${free} bytes or is unknown` });
        return;
      }
      while (pending.length) {
        const req = pending.pop()!;
        if ([...selected.values()].some((item) => match(item, req))) continue;
        const options = new Set<Candidate>();
        for (const atom of req.group.anyOf) {
          for (const item of this.#offers.get(atom.packageName) ?? []) {
            if (this.#apt.matches(item.info, atom, arch)) options.add(item);
          }
        }
        if (!options.size) {
          const names = req.group.anyOf.map((s) =>
            [s.packageName, s.operator, s.version].filter(Boolean).join(" "),
          );
          search.reject({
            code: "dependency",
            message: `${req.owner} needs ${names.join(" | ")}`,
            relationId: req.edge.id,
          });
        }
        for (const item of options) {
          const issue = this.#blocked(item, selected);
          if (issue) {
            search.reject({ ...issue, relationId: issue.relationId ?? req.edge.id });
            continue;
          }
          const next = new Map(selected).set(item.info.packageName, item);
          visit(next, pending.concat(item.deps), add(cost, item));
        }
        return;
      }
      best = actions(selected, cost, roots, match);
    };
    visit(
      initial,
      [...initial.values()].flatMap((item) => item.deps),
      cost,
    );
    return best;
  }
}

export function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
