import { freeze } from "./immutable.ts";

/** Tie-breaker for independent tasks, including multi-target previews. */
export const taskNames = Object.freeze(["configure", "prepare", "build", "deploy", "run", "verify"] as const);
export type TaskName = (typeof taskNames)[number];

export interface TaskNode {
  readonly id: TaskName;
  readonly dependsOn: readonly TaskName[];
}

/** Validate the entire DAG once and retain a canonical topological order. */
export class TaskGraph {
  readonly nodes: readonly TaskNode[];

  constructor(nodes: readonly TaskNode[]) {
    if (!Array.isArray(nodes) || !nodes.length) throw new Error("A task graph requires at least one task");
    const pending = new Map<TaskName, TaskNode>();
    for (const node of nodes) {
      if (!taskNames.includes(node?.id)) throw new Error(`Unknown task ${node?.id}`);
      const { id, dependsOn } = node;
      if (pending.has(id)) throw new Error(`Duplicate task ${id}`);
      if (!Array.isArray(dependsOn)) throw new Error(`Expected dependencies for task ${id}`);
      const dependencies = new Set<TaskName>(dependsOn);
      if (dependencies.size !== dependsOn.length) throw new Error(`Duplicate dependency for task ${id}`);
      for (const dep of dependencies) {
        if (!taskNames.includes(dep)) throw new Error(`Unknown dependency ${dep} for task ${id}`);
      }
      pending.set(id, { id, dependsOn: taskNames.filter((dep) => dependencies.has(dep)) });
    }
    for (const { id, dependsOn } of pending.values()) {
      for (const dep of dependsOn) {
        if (!pending.has(dep)) throw new Error(`Missing dependency ${dep} for task ${id}`);
      }
    }

    const ordered: TaskNode[] = [];
    while (pending.size) {
      const next = taskNames.find((id) => pending.get(id)?.dependsOn.every((dep) => !pending.has(dep)));
      if (!next) throw new Error(`Dependency cycle in remaining tasks: ${[...pending.keys()].join(", ")}`);
      ordered.push(pending.get(next)!);
      pending.delete(next);
    }
    freeze(ordered);
    this.nodes = ordered;
    Object.freeze(this);
  }

  order(requested: readonly TaskName[]): readonly TaskNode[] {
    if (!Array.isArray(requested) || !requested.length) throw new Error("Request at least one task");
    const closure = new Set<TaskName>(requested);
    for (const id of closure) {
      if (!this.nodes.some((node) => node.id === id)) {
        throw new Error(`Task ${id} is unavailable in this graph`);
      }
    }
    // Each task is visited before its prerequisites, so one reverse pass reaches every ancestor.
    for (const node of this.nodes.toReversed()) {
      if (!closure.has(node.id)) continue;
      for (const dep of node.dependsOn) closure.add(dep);
    }
    return Object.freeze(this.nodes.filter((node) => closure.has(node.id)));
  }
}

export function lifecycleGraph(engine: "build" | "existing"): TaskGraph {
  if (engine !== "build" && engine !== "existing") throw new Error(`Unknown engine policy ${engine}`);
  const nodes: TaskNode[] = [
    { id: "configure", dependsOn: [] },
    { id: "prepare", dependsOn: ["configure"] },
  ];
  if (engine === "build") nodes.push({ id: "build", dependsOn: ["prepare"] });
  return new TaskGraph([
    ...nodes,
    { id: "deploy", dependsOn: [engine === "build" ? "build" : "prepare"] },
    { id: "run", dependsOn: ["deploy"] },
    { id: "verify", dependsOn: ["deploy"] },
  ]);
}
