import { Ajv2020 } from "ajv/dist/2020.js";
import { expect, it } from "vitest";
import schema from "../../../contracts/project/v2.schema.json" with { type: "json" };
import {
  validateProjectV2Structure as validate,
  validateProjectStructure as v1,
  type ProjectV2,
} from "../src/index.js";

const full = new Ajv2020({ strict: true, ownProperties: true }).compile(schema);
const base = {
  version: 2 as const,
  project: { id: "0194c12a-2d17-4c88-b827-93a0c93bb840", name: "data-service" },
};
const fields = {
  target: { architecture: "arm64", jetpack: "6.2.1" },
  files: { groups: { source: { include: ["src/**"], required: true } }, exclude: ["**/*.log"] },
  dependencies: { run: [{ kind: "python", name: "numpy", version: ">=1.24,<2" }] },
  capabilities: { build: ["cuda.runtime"] },
  models: { aux: { path: "assets/m.onnx", format: "onnx" } },
  inference: { model: "aux", engine: "build" },
  build: { system: "cmake", options: { Debug: false } },
  deployment: { directory: "projects/my-service", mode: "managed", groups: ["source"] },
  runtime: { type: "python", args: ["--demo"], env: { MODE: "test" } },
  web: { apps: { monitor: { port: 5000, routes: { feed: "/video_feed" } } } },
  debug: { mode: "attach" },
  tasks: { test: { dependsOn: ["build"], location: "target" } },
  isolation: { python: { mode: "isolated" } },
  lock: { mode: "frozen" },
};
it("accepts an incomplete import, single environment or multiple environments, preserving v1 boundaries", () => {
  for (const input of [
    base,
    { ...base, ...fields, adapters: { python: {}, ros2: { mode: "client" } } },
    {
      ...base,
      interfaces: { requires: { data: { kind: "schema", name: "metric" } } },
      defaults: fields,
      environments: { dev: {}, release: { extends: "dev" } },
      defaultEnvironment: "dev",
    },
  ]) {
    expect(full(input)).toBe(true);
    const result = validate(input);
    if (!result.ok) throw Error(JSON.stringify(result.issues));
    const value: ProjectV2 = result.value;
    expect(value).toEqual(input);
    expect(v1(value).ok).toBe(false);
  }
});
const invalid: Record<string, unknown>[] = [
  { version: 1 },
  { project: { name: "no-id" } },
  { project: { ...base.project, id: "local-alias" } },
  { project: { ...base.project, id: "00000000-0000-0000-0000-000000000000" } },
  { environments: { dev: {} }, environment: "test" },
  { defaults: {} },
  { environments: {} },
  { environments: { constructor: {} } },
  { target: { jetpack: 6.2 } },
  { adapters: { shell: {} } },
  { interfaces: { requires: { x: { kind: "test" } } } },
  { dependencies: { run: [{ kind: "pip", name: "bad" }] } },
  { capabilities: { build: ["bad"] } },
  { files: { groups: { source: { include: [] } } } },
  { files: { exclude: ["/etc/passwd"] } },
  { files: { exclude: ["../root"] } },
  { models: { a: { path: "src/../m.onnx" } } },
  { build: { source: "../outside" } },
  { build: { command: "sh build.sh" } },
  { build: { command: [] } },
  { build: { command: ["python3", "tool\u0000.py"] } },
  { build: { command: Array(129).fill("arg") } },
  { build: { outputs: ["a", "a"] } },
  { build: { outputs: ["/bin/tool"] } },
  { build: { timeoutSeconds: 0 } },
  { build: { timeoutSeconds: 0.5 } },
  { build: { timeoutSeconds: 3601 } },
  { build: { env: { "CXX-FLAGS": "debug" } } },
  { build: { env: { JETANVIL_OUTPUT_DIR: "/tmp/my-dir" } } },
  { build: { env: { HOME: 1 } } },
  { build: { env: { constructor: "unsafe" } } },
  { build: { options: { CXXFLAGS: "a\nb" } } },
  { build: { shell: true } },
  { deployment: { directory: "/" } },
  { runtime: { env: { constructor: "unsafe" } } },
  { web: { apps: { constructor: { port: 5000 } } } },
  { web: { apps: { monitor: { localPort: 15000 } } } },
  { web: { apps: { monitor: { host: "0.0.0.0" } } } },
  { web: { apps: { monitor: { port: 65536 } } } },
  { web: { apps: { monitor: { port: 0 } } } },
  { web: { apps: { monitor: { port: 8080.5 } } } },
  { web: { apps: { monitor: { type: "sdk" } } } },
  { web: { apps: { monitor: { protocol: "file" } } } },
  { web: { apps: { monitor: { forward: true } } } },
  { web: { apps: { monitor: { routes: { "bad/name": "/" } } } } },
  { web: { apps: { monitor: { routes: { other: "//another-host" } } } } },
  { tasks: { task: { command: "shell" } } },
  { dependencies: { run: [{ kind: "python", name: "numpy", page: "https://example.com" }] } },
  { dependencies: { run: [{ kind: "sdk", name: "gxipy", page: "http://example.com" }] } },
  { dependencies: { run: [{ kind: "sdk", name: "gxipy", page: "https://example.com/a b" }] } },
  { dependencies: { run: [{ kind: "sdk", name: "gxipy", import: "gxipy; import os" }] } },
  { debug: { password: "secret" } },
  { lock: { mode: "other" } },
  { isolation: { system: { allowChanges: "true" } } },
  { inference: { plugins: null } },
  { environments: { dev: { project: base.project } } },
  { workspace: {} },
];
it.each(invalid)("rejects invalid v2 documents at a useful JSON pointer %#", (patch) => {
  const input = { ...base, ...patch };
  expect(full(input)).toBe(false);
  const result = validate(input);
  if (result.ok) throw Error("unexpected valid input");
  expect(result.issues[0]?.path).toMatch(/^\//);
});

it("allows partial build settings in environment patches before inheritance", () => {
  const input = {
    ...base,
    defaults: {
      build: { system: "custom", source: ".", directory: "deploy/bin", command: ["./compile", "--local"] },
    },
    environments: {
      dev: {
        build: {
          env: { PATH: "/bin:/usr/bin", AMENT_PREFIX_PATH: "/opt/ros/humble" },
          outputs: ["driver"],
          timeoutSeconds: 3600,
        },
      },
    },
  };
  expect(full(input)).toBe(true);
  expect(validate(input)).toEqual({ ok: true, value: input });
});

it("limits ROS runtime overrides to a workspace alias and an integer domain ID", () => {
  for (const ros2 of [{}, { domainId: 0 }, { provider: "robot-node", domainId: 232 }]) {
    const input = { ...base, runtime: { type: "python", ros2 } };
    expect(full(input)).toBe(true);
    expect(validate(input).ok).toBe(true);
  }
  for (const ros2 of [
    { provider: "../current" },
    { provider: "constructor" },
    { domainId: -1 },
    { domainId: "42" },
    { domainId: 1.2 },
    { domainId: 233 },
    { setup: "/tmp/setup.bash" },
    { releaseId: "forged" },
  ]) {
    const input = { ...base, runtime: { ros2 } };
    expect(full(input)).toBe(false);
    expect(validate(input).ok).toBe(false);
  }
});

it("keeps the steps of an SDK that a person installs", () => {
  const sdk = {
    kind: "sdk",
    name: "gxipy",
    import: "gxipy",
    page: "https://example.com/downloads?os=linux",
    note: "Linux SDK for ARM64 with Python",
  };
  const run = [sdk, { kind: "sdk", name: "cuda", version: "13.2" }];
  const result = validate({ ...base, dependencies: { run } });
  expect(result.ok ? [] : result.issues).toEqual([]);
  expect(full({ ...base, dependencies: { run } })).toBe(true);
});
