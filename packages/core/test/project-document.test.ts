import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseProjectDocument, parseProjectV2, environmentKey, upgradeProjectV1 } from "../src/index.ts";
const id = "0194c12a-2d17-4c88-b827-93a0c93bb840";
const base = { version: 2, project: { name: "hello", id } };
const doc = (extra: object) => parseProjectDocument(JSON.stringify({ ...base, ...extra }));
it("allows import without a target, keeps identity across renames and scopes it to the device", () => {
  const project = doc({});
  expect(project.environments.get("default")?.pending).toContain("Target required");
  expect(project.environments.get("default")?.resolverInput).toBeUndefined();
  expect(environmentKey(project, "a")).toEqual(
    environmentKey(doc({ project: { id, name: "renamed" } }), "a"),
  );
  expect(environmentKey(project, "a")).not.toEqual(environmentKey(project, "b"));
});
it("limits the execution target to Registry plans and unsupported containers", () => {
  const pending = (extra: object) => doc(extra).environments.get("default")!.pending;
  const x86 = { target: { architecture: "amd64" } };
  expect(pending(x86)).toEqual(["Target required", "No registry capabilities"]);
  expect(pending({ ...x86, capabilities: { run: ["cuda.runtime"] } })).toContain(
    "Unsupported execution target",
  );
  expect(pending({ deployment: { mode: "container" } })).toContain("Unsupported execution target");
});
it("expands forward references and deep maps, replaces arrays and preserves false", () => {
  const p = doc({
    defaultEnvironment: "a",
    defaults: {
      runtime: { args: ["--flag"], terminal: true, env: { A: "one" } },
      dependencies: { run: [{ kind: "python", name: "numpy" }] },
      isolation: { python: { mode: "system" } },
    },
    environments: {
      a: { extends: "z", runtime: { terminal: false, args: [] }, dependencies: { run: [] } },
      z: { isolation: { python: { interpreter: "3.10" } }, runtime: { env: { B: "two" } } },
    },
  });
  const a = p.environments.get("a")!;
  expect(a.lineage).toEqual(["z", "a"]);
  expect(a.settings.runtime).toEqual({ terminal: false, args: [], env: { A: "one", B: "two" } });
  expect(a.settings.dependencies?.run).toEqual([]);
  expect(a.origins["/runtime/env/B"]).toEqual("/environments/z/runtime/env/B");
  expect(a.settings.isolation?.python).toEqual({ mode: "system", interpreter: "3.10" });
  expect(Object.isFrozen(a.settings.runtime?.env)).toBe(true);
});
it("merges argument presets by name and replaces each list", () => {
  const p = doc({
    defaultEnvironment: "dev",
    defaults: { runtime: { args: ["--a"], presets: { night: ["--n", "1"], day: ["--d"] } } },
    environments: { dev: { runtime: { presets: { night: ["--n", "2"], none: [] } } } },
  });
  expect(p.environments.get("dev")!.settings.runtime).toEqual({
    args: ["--a"],
    presets: { night: ["--n", "2"], day: ["--d"], none: [] },
  });
  // The review already calls the plain arguments the project default.
  for (const presets of [{ default: [] }, { "Two words": [] }, { night: "--n" }, { night: [1] }])
    expect(() => doc({ runtime: { presets } }), JSON.stringify(presets)).toThrow();
});
it.each(["yolov8-tensorrt", "yolov8-tensorrt/single", "cuda-tool"])(
  "keeps %s intact and offers a typed v2 copy",
  (folder) => {
    const input = readFileSync(new URL(`../../../examples/${folder}/jetanvil.yaml`, import.meta.url), "utf8");
    const legacy = parseProjectDocument(input);
    if (legacy.source.version !== 1) throw Error();
    expect(legacy.id).toBeUndefined();
    const draft = upgradeProjectV1(legacy.source, id);
    const v2 = parseProjectV2(JSON.stringify(draft));
    expect(v2.defaultEnvironment).toBe(legacy.defaultEnvironment);
    expect(legacy.source.version).toBe(1);
    for (const [name, entry] of legacy.environments) {
      expect(v2.environments.get(name)?.resolverInput?.environment).toEqual(entry.resolverInput?.environment);
    }
  },
);
const invalid: [object, string][] = [
  [{ environments: { a: {}, b: {} } }, "default-environment"],
  [{ environments: { a: { extends: "a" } } }, "inheritance-cycle"],
  [{ environments: { a: { extends: "unknown" } } }, "unknown-parent"],
  [{ models: { a: {} } }, "requires a path"],
  [{ inference: { model: "gone" } }, "Unknown model"],
  [{ inference: { engine: "build" } }, "Choose a model"],
  [{ target: { mode: "native" }, isolation: { strategy: "container" } }, "strategy conflicts"],
  [{ deployment: { directory: "/tmp/one" } }, "Only a direct"],
  [{ deployment: { groups: ["a"] } }, "Unknown file group"],
  [{ tasks: { task: { dependsOn: ["test"] } } }, "unknown-task"],
  [{ tasks: { a: { dependsOn: ["b"] }, b: { dependsOn: ["a"] } } }, "task-cycle"],
];
it.each(invalid)("diagnoses invalid relationships %#", (value, msg) => expect(() => doc(value)).toThrow(msg));
it("preserves input positions in v2 and rejects a workspace as a project", () => {
  expect(() => parseProjectDocument("version: 2\nproject:\n  name: Test\n  id: abc\n")).toThrow(
    "4:7 /project/id",
  );
  expect(() => parseProjectDocument("version: 1\nworkspace: {}")).toThrow(/workspace/);
});
