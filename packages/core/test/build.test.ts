import type { BuildOptions } from "@jetanvil/contracts";
import { expect, it } from "vitest";
import { parseProjectV2, projectBuildPlan, ProjectConfigError } from "../src/index.ts";

const base = {
  version: 2,
  project: { name: "example", id: "0194c12a-2d17-4c88-b827-93a0c93bb840" },
};
const parse = (patch: object) => parseProjectV2(JSON.stringify({ ...base, ...patch })).environments;

it("leaves source-only projects unchanged and defers unsupported backends until build planning", () => {
  expect(projectBuildPlan({})).toBeUndefined();
  expect(projectBuildPlan({ build: {} })).toBeUndefined();
  const environments = parse({
    defaultEnvironment: "regular",
    defaults: { build: { command: ["mytool"], outputs: ["bin/tool"] } },
    environments: {
      regular: { build: { system: "none" } },
      ros: { build: { system: "colcon" } },
      remote: { build: { system: "custom", location: "target" } },
    },
  });
  expect(projectBuildPlan(environments.get("regular")!.settings)).toBeUndefined();
  expect(() => projectBuildPlan(environments.get("ros")!.settings)).toThrow(
    /Colcon builds are not supported/,
  );
  expect(() => projectBuildPlan(environments.get("remote")!.settings)).toThrow(
    /Target builds are not supported/,
  );
});

it("plans a local offline wheel without installing build dependencies", () => {
  const plan = projectBuildPlan({ build: { system: "python" } });
  expect(plan).toEqual({
    system: "python",
    location: "local",
    source: ".",
    directory: "artifacts",
    profile: "Release",
    commands: [
      {
        argv: [
          "python3",
          "-m",
          "pip",
          "wheel",
          "--no-deps",
          "--no-build-isolation",
          "--no-index",
          "--disable-pip-version-check",
          "--wheel-dir",
          "@OUTPUT@",
          ".",
        ],
      },
    ],
    outputs: [],
    env: {},
    timeoutSeconds: 600,
  });
});

it("combines inherited CMake options and environment keys, replacing lists and preserving spaces", () => {
  const environments = parse({
    defaultEnvironment: "dev",
    defaults: {
      build: {
        system: "cmake",
        source: "drivers/lidar",
        directory: "release files",
        timeoutSeconds: 3600,
        options: { USE_CUDA: true, SIZE: 10, CMAKE_PREFIX_PATH: "/opt/ros/humble;/usr/local" },
        env: { PATH: "/bin:/usr/bin", AMENT_PREFIX_PATH: "/opt/ros/humble" },
      },
    },
    environments: {
      dev: {
        extends: "release",
        build: {
          profile: "Debug",
          outputs: [],
          env: { PATH: "/opt/toolchain/bin:/usr/bin" },
          options: { USE_CUDA: false, CHECK: true },
        },
      },
      release: { build: { outputs: ["bin/driver"] } },
    },
  });
  const dev = projectBuildPlan(environments.get("dev")!.settings)!;
  expect(dev).toEqual({
    system: "cmake",
    location: "local",
    profile: "Debug",
    options: { CHECK: true, USE_CUDA: false, SIZE: 10, CMAKE_PREFIX_PATH: "/opt/ros/humble;/usr/local" },
    source: "drivers/lidar",
    directory: "release files",
    timeoutSeconds: 3600,
    env: { PATH: "/opt/toolchain/bin:/usr/bin", AMENT_PREFIX_PATH: "/opt/ros/humble" },
    outputs: [],
    commands: [
      {
        argv: [
          "cmake",
          "-S",
          ".",
          "-B",
          "@BUILD@",
          "-DCMAKE_BUILD_TYPE=Debug",
          "-DCHECK=ON",
          "-DCMAKE_PREFIX_PATH=/opt/ros/humble;/usr/local",
          "-DSIZE=10",
          "-DUSE_CUDA=OFF",
        ],
      },
      { argv: ["cmake", "--build", "@BUILD@", "--config", "Debug", "--parallel", "2"] },
      { argv: ["cmake", "--install", "@BUILD@", "--config", "Debug", "--prefix", "@OUTPUT@"] },
    ],
  });
  const release = projectBuildPlan(environments.get("release")!.settings)!;
  expect(release.outputs).toEqual(["bin/driver"]);
  expect(release.commands[0]!.argv).toContain("-DCMAKE_BUILD_TYPE=Release");
  expect(release.commands[0]!.argv).toContain("-DUSE_CUDA=ON");
});

it("keeps custom argv literal, copies input arrays and never expands shell or generated placeholders", () => {
  const build: BuildOptions = {
    system: "custom",
    source: ".",
    command: ["./tools/build", "@OUTPUT@", "@BUILD@", "", "$(pwd)", "x y", "$PATH", "--flag=a;b"],
    outputs: ["bin/main", "etc/data.json"],
    env: { PATH: "/usr/bin" },
    timeoutSeconds: 1,
  };
  const plan = projectBuildPlan({ build })!;
  expect(plan.commands).toEqual([{ argv: build.command }]);
  build.command![0] = "other";
  build.outputs![0] = "other";
  build.env!.PATH = "/tmp";
  expect(plan.commands[0]!.argv[0]).toBe("./tools/build");
  expect(plan.outputs).toEqual(["bin/main", "etc/data.json"]);
  expect(plan.env).toEqual({ PATH: "/usr/bin" });
});

const custom = { system: "custom", command: ["tool"], outputs: ["file"] };
it.each([
  { command: ["build"] },
  { system: "custom", outputs: ["file"] },
  { ...custom, outputs: [] },
  { ...custom, command: [""] },
  { ...custom, command: ["python3 script.py"] },
  { ...custom, command: ["../tools/build"] },
  { ...custom, command: ["-i"] },
  { ...custom, command: ["tool", "lines\nhidden"] },
  { ...custom, outputs: ["bin/tool", "bin"] },
  { ...custom, outputs: ["bin", "bin/tool"] },
  { ...custom, outputs: ["bin", "bin"] },
  { ...custom, outputs: ["**/*.bin"] },
  { ...custom, directory: ".jetanvil/cache" },
  { ...custom, source: "src/.git" },
  { ...custom, source: "src/ path" },
  { ...custom, source: "src/\u202edata" },
  { ...custom, source: "~user/src" },
  { ...custom, directory: "a/".repeat(63) + "b" },
  { ...custom, outputs: ["a".repeat(256)] },
  { ...custom, env: { JETANVIL_BUILD_DIR: "/tmp" } },
  { ...custom, env: { LD_LIBRARY_PATH: "nul\0" } },
  { ...custom, options: { SIZE: 1 } },
  { ...custom, timeoutSeconds: -1 },
  { ...custom, timeoutSeconds: 1.1 },
  { ...custom, timeoutSeconds: 3601 },
  { system: "cmake", command: ["script"] },
  { system: "cmake", options: { CMAKE_BUILD_TYPE: "Debug" } },
  { system: "cmake", options: { CMAKE_INSTALL_PREFIX: "/tmp" } },
  { system: "cmake", profile: "Release;Debug" },
  { system: "python", options: { SOME_FLAG: false } },
  { system: "python", command: ["script"] },
  { system: "python", unknown: true },
])("blocks unsafe or ambiguous settings during parsing and direct planning %#", (build) => {
  expect(() => parse({ build })).toThrow(ProjectConfigError);
  expect(() => projectBuildPlan({ build: build as BuildOptions })).toThrow(ProjectConfigError);
});

it("points to the inherited setting causing an invalid plan without echoing the variable value", () => {
  const defaults = { build: { system: "cmake", env: { MY_TOKEN: "secret\u200b" } } };
  const environments = { dev: { build: { profile: "Debug" } } };
  expect(() => parse({ defaults, environments })).toThrow(
    /\/defaults\/build\/env\/MY_TOKEN \[invalid-build\]/,
  );
  expect(() => parse({ defaults, environments })).not.toThrow(/secret/);
});
