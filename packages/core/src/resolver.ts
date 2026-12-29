import { matchesInstalledProfile, resolveInstalled } from "./orin-runtime.ts";
import { DebianFactsError, DebianIndex } from "./debian.ts";
import { matchDevice, type Device, type Diagnostic, type Environment } from "./device.ts";
import {
  compareCost,
  order,
  PackagePool,
  type Cost,
  type PackageReason,
  type PackageSolution,
  type Search,
} from "./packages.ts";
import type { Need, Offer, Registry, Target } from "./registry.ts";

type Source = { capability: string; providerId: string; relationId: string };
type Choice = { need: Need; offer: Offer };
type Comparison = Map<string, Map<string, Cost | null>>;

export type CapabilityChoice = Need & {
  requested: boolean;
  requiredBy: Source[];
  providerId: string;
  packageName: string;
  packageVersion: string;
  artifactRef: string;
  filePath: string;
  fileSha256: string;
  fileState: "planned" | "unmeasured" | "present" | "digest-match";
  relationId: string;
  evidenceRefs: readonly string[];
  /** Cheapest whole plan using each other eligible provider. Null means infeasible. */
  alternatives: { providerId: string; cost: Cost | null }[];
};

type Context = { snapshotId: string; environment: string };
export type Plan = Context &
  PackageSolution & {
    ok: true;
    target: Target;
    source: Device["source"];
    capabilities: CapabilityChoice[];
    warnings: string[];
    unmatchedNeeded: string[];
    search: { states: number; feasibleProviderSets: number };
  };
export type Resolution = Plan | (Context & { ok: false; diagnostics: Diagnostic[] });

const key = (n: Need) => n.phase + ":" + n.capability;

function requirements(choice: Choice) {
  return choice.offer.requires.map((edge) => {
    if (!("ref" in edge.object)) throw new Error("Expected a capability reference");
    return {
      need: { phase: choice.need.phase, capability: edge.object.ref },
      from: { capability: choice.need.capability, providerId: choice.offer.provider.id, relationId: edge.id },
    };
  });
}

function describe(
  choices: Map<string, Choice>,
  env: Environment,
  device: Device,
  costs: Comparison,
): CapabilityChoice[] {
  const parents = Map.groupBy([...choices.values()].flatMap(requirements), (r) => key(r.need));
  return [...choices.values()]
    .map(({ need, offer }): CapabilityChoice => {
      const { artifact, file, provider, relation } = offer;
      const local = device.installed.find((p) => p.packageName === artifact.packageName);
      const observed = local?.files?.find((f) => f.path === file.path);
      return {
        ...need,
        requested: env.needs.some((root) => key(root) === key(need)),
        requiredBy: (parents.get(key(need)) ?? []).map((x) => x.from),
        providerId: provider.id,
        packageName: artifact.packageName,
        packageVersion: artifact.packageVersion,
        artifactRef: artifact.id,
        filePath: file.path,
        fileSha256: file.sha256,
        fileState: !local
          ? "planned"
          : !observed
            ? "unmeasured"
            : observed.sha256
              ? "digest-match"
              : "present",
        relationId: relation.id,
        evidenceRefs: relation.evidenceRefs,
        alternatives: [...costs.get(key(need))!]
          .filter(([id]) => id !== provider.id)
          .map(([providerId, cost]) => ({ providerId, cost })),
      };
    })
    .sort((a, b) => order(key(a), key(b)));
}

function inspectSolution(registry: Registry, solution: PackageSolution, device: Device) {
  const warnings: string[] = [];
  const rows = [...solution.install, ...solution.reuse];
  const files = rows.flatMap((row) => registry.packages.get(row.artifactRef ?? "")?.files ?? []);
  const paths = new Set(files.map((f) => f.path.split("/").at(-1)));
  const missing = [...new Set(files.flatMap((f) => f.needed).filter((lib) => !paths.has(lib)))].sort();
  if (missing.length) warnings.push("Some DT_NEEDED names lack inspected file evidence");
  if (solution.install.some((p) => p.packageName.startsWith("nvidia-l4t-"))) {
    warnings.push("Includes target BSP packages. Review with the device APT adapter before installation");
  }
  if (solution.reuse.some((p) => p.match === "coordinate")) {
    warnings.push("Some packages were matched by coordinate without a device DEB digest");
  }
  const coords = new Set(
    [...registry.packages.values()].map((p) => [p.packageName, p.packageVersion, p.architecture].join("/")),
  );
  if (
    device.installed.some((p) => !coords.has([p.packageName, p.packageVersion, p.architecture].join("/")))
  ) {
    warnings.push(
      "Inventory includes packages outside the snapshot. Their own dependencies and conflicts are unknown",
    );
  }
  return { warnings, unmatchedNeeded: missing };
}

class Limit extends Error {}

/** Search complete provider assignments and their hard Debian dependency closures together. */
export class Resolver {
  readonly #registry: Registry;
  readonly #apt: DebianIndex;

  constructor(registry: Registry, facts: unknown) {
    this.#registry = registry;
    this.#apt = new DebianIndex(facts, registry.snapshotId);
  }

  resolve(env: Environment, device: Device, options: { maxStates?: number } = {}): Resolution {
    const registry = this.#registry;
    const context = { snapshotId: registry.snapshotId, environment: env.name };
    const diagnostics = matchDevice(registry, env, device);
    const limit = options.maxStates ?? 50000;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      diagnostics.push({ code: "limit", message: "maxStates must be a positive integer" });
    }
    if (matchesInstalledProfile(device)) return resolveInstalled(env, device, diagnostics);
    const roots = new Map<string, Need>();
    for (const need of env.needs) {
      const prev = roots.get(key(need));
      if (prev?.precision && need.precision && prev.precision !== need.precision) {
        diagnostics.push({ code: "request", message: `Conflicting precisions for ${key(need)}` });
      }
      if (!prev?.precision) roots.set(key(need), need);
    }
    if (diagnostics.length) return { ok: false, ...context, diagnostics };

    const searchStats = { states: 0, feasibleProviderSets: 0 };
    const costs: Comparison = new Map();
    const search: Search = {
      tick() {
        if (++searchStats.states > limit) throw new Limit(`Search budget of ${limit} states exhausted`);
      },
      reject(problem) {
        if (
          diagnostics.length < 32 &&
          !diagnostics.some((d) => d.message === problem.message && d.relationId === problem.relationId)
        ) {
          diagnostics.push(problem);
        }
      },
    };
    let best: { solution: PackageSolution; choices: Map<string, Choice> } | undefined;
    try {
      const pool = new PackagePool(registry, this.#apt, device);
      const evaluate = (choices: Map<string, Choice>) => {
        const packages = new Map<string, PackageReason[]>();
        for (const { offer, need } of choices.values()) {
          const reasons = packages.get(offer.artifact.id) ?? [];
          reasons.push({
            kind: "provider",
            phase: need.phase,
            capability: need.capability,
            providerId: offer.provider.id,
            relationId: offer.relation.id,
          });
          packages.set(offer.artifact.id, reasons);
        }
        const solution = pool.solve(packages, search);
        if (solution) {
          searchStats.feasibleProviderSets++;
          for (const [id, choice] of choices) {
            const providers = costs.get(id)!;
            const ref = choice.offer.provider.id;
            const prior = providers.get(ref);
            if (!prior || compareCost(solution.cost, prior) < 0) providers.set(ref, solution.cost);
          }
          if (!best || compareCost(solution.cost, best.solution.cost) < 0) best = { solution, choices };
        }
      };

      const visit = (choices: Map<string, Choice>, pending: Map<string, Need>): void => {
        search.tick();
        if (!pending.size) return evaluate(choices);
        const id = [...pending.keys()].sort()[0]!;
        const need = pending.get(id)!;
        const result = registry.query(need, device.target);
        if (!result.matches.length) {
          search.reject({ code: "provider", message: `${id}: ${result.rejected.join(", ")}` });
        }
        if (!costs.has(id)) costs.set(id, new Map(result.matches.map((o) => [o.provider.id, null])));
        for (const offer of result.matches) {
          const choice = { need, offer };
          const next = new Map(choices).set(id, choice);
          const remaining = new Map(pending);
          remaining.delete(id);
          for (const req of requirements(choice)) {
            const child = key(req.need);
            if (!next.has(child) && !remaining.has(child)) remaining.set(child, req.need);
          }
          visit(next, remaining);
        }
      };
      visit(new Map(), roots);
    } catch (error) {
      if (!(error instanceof Limit) && !(error instanceof DebianFactsError)) throw error;
      const code = error instanceof Limit ? "limit" : "facts";
      return { ok: false, ...context, diagnostics: [{ code, message: error.message }] };
    }
    if (!best) return { ok: false, ...context, diagnostics };
    return {
      ok: true,
      ...context,
      target: { ...device.target },
      source: device.source,
      capabilities: describe(best.choices, env, device, costs),
      ...best.solution,
      ...inspectSolution(registry, best.solution, device),
      search: searchStats,
    };
  }
}
