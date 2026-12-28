import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import schema from "../../../contracts/project/v1.schema.json" with { type: "json" };
import {
  validateProjectStructure,
  type CapabilitySpec,
  type EnvironmentPatch,
  type MultiProject,
  type NamedEnvironment,
  type ProjectV1,
  type SingleProject,
} from "../src/index.js";

// Check that the concise per-form diagnostics accept exactly the published schema.
const accepts = new Ajv2020({ strict: true, ownProperties: true }).compile(schema);
const header = { version: 1 as const, project: { name: "yolov8" } };
const settings: EnvironmentPatch = {
  model: { path: "models/yolov8.onnx", format: "onnx", opset: 17, inputShape: [1, 3, 640, 640] },
  inference: { engine: "build", backend: "tensorrt", precision: "fp16", plugins: true },
  capabilities: {
    build: [{ capability: "tensorrt.engine.build", precision: "fp16" }],
    run: ["cuda.runtime"],
  },
};
const target = { hardware: "jetson-orin-nano-series", jetpack: "6.2.1", l4t: "36.4.4", minMemoryMiB: 8192 };
const single: SingleProject = { ...header, target, ...settings };
const multi: MultiProject = {
  ...header,
  defaultEnvironment: "dev",
  defaults: { ...settings, target },
  environments: {
    dev: {},
    release: {
      extends: "dev",
      inference: { engine: "existing", plugins: false },
      capabilities: { build: [] },
    },
  },
};

it("returns typed configuration without expanding, coercing or mutating", () => {
  for (const input of [single, multi, { ...single, environment: "dev" }]) {
    const original = structuredClone(input);
    expect(accepts(input)).toBe(true);
    const result = validateProjectStructure(input);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    const project: ProjectV1 = result.value;
    if ("environments" in project) {
      const release: NamedEnvironment | undefined = project.environments.release;
      expect(release?.inference?.plugins).toBe(false);
      expect(release?.capabilities?.build).toEqual([]);
    } else {
      const entry: CapabilitySpec | undefined = project.capabilities?.run?.[0];
      expect(entry).toBe("cuda.runtime");
    }
    expect(project).toStrictEqual(original);
  }
});

function reject(input: unknown, expected: string[]) {
  expect(accepts(input)).toBe(false);
  const result = validateProjectStructure(input);
  if (result.ok) throw new Error("Unexpected valid project");
  expect(result.issues.map((issue) => issue.path)).toEqual(expected);
}

const invalid: [unknown, string][] = [
  [null, ""],
  [{ ...single, version: 2 }, "/version"],
  [{ ...single, version: "1" }, "/version"],
  [{ ...single, project: {} }, "/project/name"],
  [{ ...single, project: { name: "  " } }, "/project/name"],
  [{ ...single, project: { name: "test", "foo~/": true } }, "/project/foo~0~1"],
  [header, "/target"],
  [{ ...header, defaults: {} }, "/environments"],
  [{ ...header, environments: {} }, "/environments"],
  [{ ...multi, environment: "dev" }, "/environment"],
  [{ ...multi, target }, "/target"],
  [{ ...single, extends: "dev" }, "/extends"],
  [{ ...multi, defaults: { extends: "dev" } }, "/defaults/extends"],
  [{ ...multi, defaults: { target: { jetpack: 6.2 } } }, "/defaults/target/jetpack"],
  [{ ...multi, environments: { dev: null } }, "/environments/dev"],
  [{ ...multi, environments: { dev: { extends: ["parent"] } } }, "/environments/dev/extends"],
  [{ ...multi, environments: { dev: { wrong: true } } }, "/environments/dev/wrong"],
  [{ ...single, target: { hardware: "hw:nvidia:invalid" } }, "/target/hardware"],
  [{ ...single, target: { l4t: "36.x" } }, "/target/l4t"],
  [{ ...single, target: { architecture: "amd64" } }, "/target/architecture"],
  [{ ...single, target: { minMemoryMiB: 2 ** 53 } }, "/target/minMemoryMiB"],
  [{ ...single, model: { path: "" } }, "/model/path"],
  [{ ...single, model: { format: "engine" } }, "/model/format"],
  [{ ...single, model: { inputShape: [] } }, "/model/inputShape"],
  [{ ...single, model: { inputShape: [1, 0] } }, "/model/inputShape/1"],
  [{ ...single, model: { opset: 0.5 } }, "/model/opset"],
  [{ ...single, inference: { plugins: "false" } }, "/inference/plugins"],
  [{ ...single, inference: { engine: "automatic" } }, "/inference/engine"],
  [{ ...single, capabilities: { unknown: [] } }, "/capabilities/unknown"],
  [{ ...single, capabilities: { run: null } }, "/capabilities/run"],
  [{ ...single, capabilities: { run: [false] } }, "/capabilities/run/0"],
  [{ ...single, capabilities: { run: ["broken"] } }, "/capabilities/run/0"],
  [{ ...single, capabilities: { run: [{}] } }, "/capabilities/run/0/capability"],
  [{ ...single, capabilities: { run: [{ capability: "a.b", key: true }] } }, "/capabilities/run/0/key"],
];
it.each(invalid)("rejects malformed input %# at its exact JSON pointer", (input, path) =>
  reject(input, [path]),
);

it.each(["Invalid", "_other", "__proto__", "constructor", "prototype", "name\n", "a".repeat(65)])(
  "rejects invalid or reserved environment name %j",
  (name) => {
    reject({ ...multi, environments: { [name]: {} } }, ["/environments/" + name]);
    reject({ ...single, environment: name }, ["/environment"]);
  },
);

it("keeps multiple errors from one capability object without unrelated union branch errors", () => {
  reject(
    { ...multi, environments: { dev: { capabilities: { run: [{ capability: "bad", precision: null }] } } } },
    ["/environments/dev/capabilities/run/0/capability", "/environments/dev/capabilities/run/0/precision"],
  );
});
