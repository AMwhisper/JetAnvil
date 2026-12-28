/** The hand-authored P2.4 environments are independent of YAML expansion. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { empty, environments, snapshotId } from "../../../examples/yolov8-tensorrt/project.ts";
import { explain, parseProject, Registry, Resolver, type Device, type Environment } from "../src/index.ts";

const example = new URL("../../../examples/yolov8-tensorrt/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, example), "utf8");
const registry = new Registry(
  JSON.parse(read("../../data/snapshots/registry-v2-jetpack-6.2.1.json")),
  snapshotId,
);
const resolver = new Resolver(registry, JSON.parse(read("debian-facts.json")));
const engine: Device = { ...empty, engine: "compatible" };

function compare(actual: Environment, original: Environment, device: Device) {
  const expected = resolver.resolve(original, device);
  const result = resolver.resolve(actual, device);
  if (!expected.ok || !result.ok) throw new Error("Expected both configurations to produce a solution");
  expect(result).toStrictEqual(expected);
  for (const pkg of [...expected.install, ...expected.reuse]) {
    const why = explain(expected, pkg.packageName);
    expect(why).toBeDefined();
    expect(explain(result, pkg.packageName)).toStrictEqual(why);
  }
}

it.each([false, true])(
  "matches both P2.4 environments and every incremental choice (plugins=%s)",
  (plugins) => {
    const project = parseProject(read("jetanvil.yaml"), { plugins });
    const original = environments(plugins);
    expect(project.defaultEnvironment).toBe(original.dev.name);
    expect(project.environments.size).toBe(2);

    // Build the installed inventory solely from P2.4, independent of either YAML result.
    const baseline = resolver.resolve(original.release, engine);
    if (!baseline.ok) throw new Error(JSON.stringify(baseline.diagnostics));
    const installed = baseline.install.map(({ packageName, packageVersion, architecture }) => ({
      packageName,
      packageVersion,
      architecture,
    }));
    for (const env of [original.dev, original.release]) {
      const expanded = project.environments.get(env.name)!.environment;
      expect(expanded).toEqual(env);
      const device = env.requireExistingEngine ? engine : empty;
      compare(expanded, env, device);
      compare(expanded, env, { ...device, installed });
    }
  },
);

it.each([false, true])("expands the single-environment shorthand to P2.4 dev (plugins=%s)", (plugins) => {
  const project = parseProject(read("single/jetanvil.yaml"), { plugins });
  const { dev } = environments(plugins);
  expect(project.defaultEnvironment).toBe(dev.name);
  expect([...project.environments.keys()]).toEqual([dev.name]);
  const expanded = project.environments.get(dev.name)!.environment;
  expect(expanded).toEqual(dev);
  compare(expanded, dev, empty);
});
