import { expect, it } from "vitest";
import { lifecycleGraph, TaskGraph, taskNames, type TaskName, type TaskNode } from "../src/task-graph.ts";

function ids(nodes: readonly TaskNode[]) {
  return nodes.map((node) => node.id);
}

it("expands only prerequisites when invoking any development task independently", () => {
  const graph = lifecycleGraph("build");
  const deploy = ["configure", "prepare", "build", "deploy"];
  expect(ids(graph.order(["configure"]))).toEqual(["configure"]);
  expect(ids(graph.order(["prepare"]))).toEqual(["configure", "prepare"]);
  expect(ids(graph.order(["build"]))).toEqual(["configure", "prepare", "build"]);
  expect(ids(graph.order(["deploy"]))).toEqual(deploy);
  expect(ids(graph.order(["run"]))).toEqual([...deploy, "run"]);
  expect(ids(graph.order(["verify"]))).toEqual([...deploy, "verify"]);
});

it("excludes the builder for an existing engine even when explicitly requested", () => {
  const graph = lifecycleGraph("existing");
  expect(ids(graph.nodes)).toEqual(["configure", "prepare", "deploy", "run", "verify"]);
  expect(graph.order(["verify"])).toEqual([
    { id: "configure", dependsOn: [] },
    { id: "prepare", dependsOn: ["configure"] },
    { id: "deploy", dependsOn: ["prepare"] },
    { id: "verify", dependsOn: ["deploy"] },
  ]);
  expect(() => graph.order(["deploy", "build"])).toThrow(/build.*unavailable/);
});

it("deduplicates targets and shared ancestors with stable order across independent branches", () => {
  const graph = lifecycleGraph("build");
  const tasks = graph.order(["verify", "run", "deploy", "verify"]);
  expect(ids(tasks)).toEqual(taskNames);
  expect(tasks).toEqual(new TaskGraph(graph.nodes.toReversed()).order(["run", "verify"]));
});

it("honors explicit edges even against the built-in task order", () => {
  const graph = new TaskGraph([
    { id: "build", dependsOn: ["run", "configure"] },
    { id: "configure", dependsOn: ["verify"] },
    { id: "run", dependsOn: [] },
    { id: "verify", dependsOn: [] },
  ]);
  expect(ids(graph.order(["build"]))).toEqual(["run", "verify", "configure", "build"]);
  expect(graph.nodes.at(-1)?.dependsOn).toEqual(["configure", "run"]);
});

it("rejects cycles at construction, including unreachable branches and self-loops", () => {
  expect(() => new TaskGraph([{ id: "run", dependsOn: ["run"] }])).toThrow(/cycle/);
  expect(
    () =>
      new TaskGraph([
        { id: "prepare", dependsOn: [] },
        { id: "deploy", dependsOn: ["run"] },
        { id: "run", dependsOn: ["deploy"] },
      ]),
  ).toThrow(/cycle/);
});

it("rejects malformed definitions, edges and selections", () => {
  const invalid = "unknown" as TaskName;
  const run: TaskNode = { id: "run", dependsOn: [] };
  expect(() => new TaskGraph([])).toThrow(/at least one/);
  expect(() => new TaskGraph([run, run])).toThrow(/Duplicate task/);
  expect(() => new TaskGraph([{ id: invalid, dependsOn: [] }])).toThrow(/Unknown task/);
  expect(() => new TaskGraph([{ id: "run", dependsOn: [invalid] }])).toThrow(/Unknown dependency/);
  expect(() => new TaskGraph([{ id: "run", dependsOn: ["deploy"] }])).toThrow(/Missing dependency/);
  expect(() => new TaskGraph([run, { id: "verify", dependsOn: ["run", "run"] }])).toThrow(
    /Duplicate dependency/,
  );
  const graph = lifecycleGraph("build");
  expect(() => graph.order([])).toThrow(/at least one/);
  expect(() => graph.order([invalid])).toThrow(/unavailable/);
  expect(() => lifecycleGraph("auto" as "build")).toThrow(/Unknown engine policy/);
});

it("owns immutable nodes and order without freezing the caller's definitions", () => {
  const deps: TaskName[] = ["deploy"];
  const nodes: TaskNode[] = [
    { id: "run", dependsOn: deps },
    { id: "deploy", dependsOn: [] },
  ];
  const graph = new TaskGraph(nodes);
  deps.pop();
  nodes.pop();
  expect(ids(graph.order(["run"]))).toEqual(["deploy", "run"]);
  for (const item of [taskNames, graph, graph.nodes, graph.order(["run"]), ...graph.nodes]) {
    expect(Object.isFrozen(item)).toBe(true);
  }
  for (const node of graph.nodes) expect(Object.isFrozen(node.dependsOn)).toBe(true);
});
