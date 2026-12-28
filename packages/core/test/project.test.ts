import { expect, it } from "vitest";
import { parseProject, ProjectConfigError, selectEnvironment } from "../src/index.ts";

const header = `version: 1
project: { name: test }
`;
const target = 'target: { hardware: jetson-orin-nano-series, jetpack: "6.2.1", l4t: "36.4.4" }';
const single = header + target + "\n";
const common =
  header +
  `defaultEnvironment: dev
defaults:
  ${target}
  model: { path: models/demo.onnx, inputShape: [1, 3, 640, 640] }
  inference: { engine: build, precision: fp16, plugins: true }
  capabilities:
    run: [cuda.runtime, demo.io]
    verify: [demo.check]
environments:
`;

function error(text: string) {
  try {
    parseProject(text);
  } catch (e) {
    if (!(e instanceof ProjectConfigError)) throw e;
    const issue = e.issues[0]!;
    expect(issue.line).toBeGreaterThan(0);
    expect(issue.column).toBeGreaterThan(0);
    return issue;
  }
  throw new Error("Invalid project accepted");
}

it("accepts capability-only shorthand with no model or fabricated inference settings", () => {
  const project = parseProject(single + "capabilities: { run: [demo.application] }");
  expect(project.name).toBe("test");
  expect(project.defaultEnvironment).toBe("default");
  const entry = selectEnvironment(project);
  expect(entry.model).toBeUndefined();
  expect(entry.inference).toBeUndefined();
  expect(entry.environment).toStrictEqual({
    name: "default",
    target: {
      releaseRef: "release:nvidia:jetpack:6.2.1:ga",
      platformRef: "platform:nvidia:l4t:36.4.4",
      hardwareRef: "hw:nvidia:jetson-orin-nano-series",
      mode: "native",
      architecture: "arm64",
    },
    needs: [{ phase: "run", capability: "demo.application" }],
  });
  expect(() => selectEnvironment(project, "unknown")).toThrow(/Available: default/);
});

it("selects the only named environment and applies partial overrides before checking required fields", () => {
  const entry = selectEnvironment(
    parseProject(
      header +
        `
defaults:
  target: { hardware: jetson-orin-nano-series, jetpack: "6.2.1" }
  inference: { backend: tensorrt, precision: fp16 }
environments:
  release:
    target: { l4t: "36.4.4" }
    inference: { engine: existing }
`,
    ),
  );
  expect(entry.environment.name).toBe("release");
  expect(entry.environment.requireExistingEngine).toBe(true);
  expect(entry.environment.needs).toStrictEqual([{ phase: "run", capability: "tensorrt.runtime" }]);
  expect(entry.inference).toMatchObject({ engine: "existing", precision: "fp16", plugins: false });
});

it("resolves forward references, keeps object siblings and replaces arrays and booleans by value", () => {
  const project = parseProject(
    common +
      `  dev:
    extends: intermediate
    inference: { engine: existing, plugins: false }
    capabilities: { verify: [] }
    model: { inputShape: [1, 640] }
  intermediate:
    extends: parent
    target: { minMemoryMiB: 8192 }
    capabilities: { run: [cuda.runtime] }
  parent:
    target: { minMemoryMiB: 4096, channel: dp }
    model: { opset: 17 }
  independent: {}
`,
  );
  const effective = selectEnvironment(project);
  expect(effective.lineage).toEqual(["parent", "intermediate", "dev"]);
  expect(effective.model).toStrictEqual({
    path: "models/demo.onnx",
    format: "onnx",
    inputShape: [1, 640],
    opset: 17,
  });
  expect(effective.environment.minMemoryMiB).toBe(8192);
  expect(effective.environment.target.releaseRef).toBe("release:nvidia:jetpack:6.2.1:dp");
  expect(effective.environment.needs).toEqual([
    { phase: "run", capability: "cuda.runtime" },
    { phase: "run", capability: "tensorrt.runtime" },
  ]);
  expect(effective.origins).toMatchObject({
    "/target/hardware": "/defaults/target/hardware",
    "/target/channel": "/environments/parent/target/channel",
    "/target/minMemoryMiB": "/environments/intermediate/target/minMemoryMiB",
    "/inference/plugins": "/environments/dev/inference/plugins",
    "/capabilities/verify": "/environments/dev/capabilities/verify",
  });
  expect(effective.needOrigins["run:cuda.runtime"]).toEqual([
    "/environments/intermediate/capabilities/run/0",
  ]);
  const parent = selectEnvironment(project, "parent");
  expect(parent.model?.inputShape).toEqual([1, 3, 640, 640]);
  expect(parent.inference?.plugins).toBe(true);
  expect(parent.environment.minMemoryMiB).toBe(4096);
  const other = selectEnvironment(project, "independent");
  expect(other.environment.target.releaseRef).toMatch(/:ga$/);
  expect(other.environment.minMemoryMiB).toBeUndefined();
  expect(other.environment.needs.map((n) => n.capability)).toContain("demo.io");
  expect(other.environment.needs.at(-1)).toEqual({ phase: "verify", capability: "demo.check" });
  expect("set" in project.environments).toBe(false);
  expect(() => {
    parent.environment.target.mode = "container";
  }).toThrow();
  expect(() => {
    parent.model!.inputShape![0] = 2;
  }).toThrow();
});

it("combines duplicate declarations per phase and keeps their provenance", () => {
  const source =
    common +
    `  dev:
    capabilities:
      build: [tensorrt.engine.build, tensorrt.plugins]
      deploy: [{capability: demo.upload, precision: fp32}]
      run: [tensorrt.runtime, tensorrt.runtime]
`;
  const parsed = selectEnvironment(parseProject(source));
  expect(parsed.environment.needs).toEqual([
    { phase: "build", capability: "tensorrt.engine.build", precision: "fp16" },
    { phase: "build", capability: "tensorrt.plugins" },
    { phase: "deploy", capability: "demo.upload", precision: "fp32" },
    { phase: "run", capability: "tensorrt.runtime" },
    { phase: "run", capability: "tensorrt.plugins" },
    { phase: "verify", capability: "demo.check" },
  ]);
  expect(parsed.needOrigins["run:tensorrt.runtime"]).toHaveLength(3);
  const disabled = selectEnvironment(parseProject(source, { plugins: false }));
  expect(disabled.origins["/inference/plugins"]).toBe("option:plugins");
  expect(disabled.environment.needs.filter((n) => n.capability === "tensorrt.plugins")).toEqual([
    { phase: "build", capability: "tensorrt.plugins" },
  ]);
  expect(parsed.inference?.plugins).toBe(true);
});

it("rejects an inherited explicit engine build until the phase list is cleared", () => {
  const text =
    common +
    `  dev: { capabilities: { build: [tensorrt.engine.build] } }
  release:
    extends: dev
    inference: { engine: existing }
`;
  expect(error(text)).toMatchObject({
    code: "engine-conflict",
    path: "/environments/dev/capabilities/build/0",
  });
  const release = selectEnvironment(parseProject(text + "    capabilities: { build: [] }"), "release");
  expect(release.environment.needs.some((n) => n.phase === "build")).toBe(false);
});

it("reports both YAML coordinates and semantic paths, even for inherited values", () => {
  const source = common.replace("models/demo.onnx", "../demo.onnx") + "  dev: {}";
  expect(error(source)).toMatchObject({ code: "model-path", path: "/defaults/model/path", line: 6 });
  const invalid = single + 'inference: { plugins: "false" }';
  expect(error(invalid)).toMatchObject({ code: "schema", path: "/inference/plugins", line: 4 });
});

it.each([
  [common + "  unknown: {}", "default-environment", "/defaultEnvironment"],
  [
    common.replace("defaultEnvironment: dev", "") + "  dev: {}\n  release: {}",
    "default-environment",
    "/defaultEnvironment",
  ],
  [common + "  dev: {extends: missing}", "unknown-parent", "/environments/dev/extends"],
  [common + "  dev: {extends: dev}", "inheritance-cycle", "/environments/dev/extends"],
  [
    common + "  dev: {extends: release}\n  release: {extends: dev}",
    "inheritance-cycle",
    "/environments/release/extends",
  ],
  [common + "  dev: {}\n  unused: {extends: missing}", "unknown-parent", "/environments/unused/extends"],
  [single + "capabilities: { run: [] }", "empty-environment", ""],
  [single + "inference: { precision: fp16 }", "missing-field", "/inference/engine"],
  [single + "inference: { engine: build }", "model-required", "/inference/engine"],
  [single + "model: { format: onnx }", "missing-field", "/model/path"],
  [header + "target: {}", "missing-field", "/target/hardware"],
  [
    single +
      "capabilities: { run: [{capability: demo.app, precision: fp16}, {capability: demo.app, precision: int8}] }",
    "precision-conflict",
    "/capabilities/run/1/precision",
  ],
  [
    common + "  dev: {capabilities: {build: [{capability: tensorrt.engine.build, precision: int8}]}}",
    "precision-conflict",
    "/defaults/inference/precision",
  ],
])("fails closed on invalid expansion %#", (source, code, path) => {
  expect(error(source)).toMatchObject({ code, path });
});

it.each([
  "/root/model.onnx",
  "../model.onnx",
  "models/../model.onnx",
  "dir//x.onnx",
  "file:///data/model.onnx",
  "C:\\model.onnx",
  "model.pt",
  "model.onnx ",
])("rejects an invalid model path %s", (path) => {
  const yaml = single + "inference: {engine: build}\nmodel: {path: " + JSON.stringify(path) + "}";
  expect(error(yaml)).toMatchObject({ code: "model-path", path: "/model/path" });
});

it("locates both inherited and explicit conflicting precision declarations", () => {
  const conflict = error(
    common +
      `  dev: {}
  release:
    extends: dev
    inference: {precision: int8}
    capabilities:
      build: [{capability: tensorrt.engine.build, precision: fp32}]
`,
  );
  expect(conflict.path).toBe("/environments/release/inference/precision");
  expect(conflict.message).toContain("/environments/release/capabilities/build/0/precision");
});

it("bounds repeated shape arrays across inheritance", () => {
  const header = common.replace("[1, 3, 640, 640]", "[" + "1,".repeat(3000) + "1]");
  const yaml =
    header + "  dev: {}\n" + Array.from({ length: 40 }, (_, i) => `  child${i}: {extends: dev}`).join("\n");
  expect(error(yaml).code).toBe("expansion-limit");
});
