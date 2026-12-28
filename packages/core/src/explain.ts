import type { PackageAction } from "./packages.ts";
import type { Plan } from "./resolver.ts";

export type Explanation = {
  action: "install" | "reuse";
  match: PackageAction["match"];
  chain: string[];
  relationIds: string[];
};

/** Shortest path to a project root. The plan also retains every incoming dependency group. */
export function explain(plan: Plan, packageName: string): Explanation | undefined {
  const packages = new Map([...plan.install, ...plan.reuse].map((p) => [p.packageName, p]));
  const initial = packages.get(packageName);
  if (!initial) return;
  const action = initial.match === "new" ? "install" : "reuse";
  const queue = [
    { node: packageName, chain: [`${packageName}=${initial.packageVersion}`], relationIds: [] as string[] },
  ];
  const visited = new Set<string>();
  for (const { node, chain, relationIds } of queue) {
    if (visited.has(node)) continue;
    visited.add(node);
    const cap = plan.capabilities.find((c) => c.phase + ":" + c.capability === node);
    if (cap) {
      if (cap.requested) return { action, match: initial.match, chain, relationIds };
      for (const parent of cap.requiredBy) {
        const next = cap.phase + ":" + parent.capability;
        const source = plan.capabilities.find(
          (c) => c.phase === cap.phase && c.capability === parent.capability,
        )!;
        queue.push({
          node: next,
          chain: [next, parent.providerId, ...chain],
          relationIds: [source.relationId, parent.relationId, ...relationIds],
        });
      }
    } else {
      for (const reason of packages.get(node)?.reasons ?? []) {
        const provider = reason.kind === "provider";
        const next = provider ? reason.phase + ":" + reason.capability : reason.parent;
        const via = provider ? reason.providerId : `${reason.kind}(${reason.selector.packageName})`;
        queue.push({
          node: next,
          chain: [next, via, ...chain],
          relationIds: [reason.relationId, ...relationIds],
        });
      }
    }
  }
  throw new Error(`No project reason for ${packageName}`);
}
