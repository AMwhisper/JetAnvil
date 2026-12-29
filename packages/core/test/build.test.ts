import type { BuildOptions } from "@jetanvil/contracts";
import { expect, it } from "vitest";
import { parseProjectV2, projectBuildPlan, ProjectConfigError } from "../src/index.ts";

const base = {
  version: 2,
  project: { name: "example", id: "0194c12a-2d17-4c88-b827-93a0c93bb840" },
};
const parse = (patch: object) => parseProjectV2(JSON.stringify({ ...base, ...patch })).environments;

it("leaves source-only projects unchanged and inherits validated target commands", () => {
  expect(projectBuildPlan({})).toBeUndefined();
  expect(projectBuildPlan({ build: {} })).toBeUndefined();
  const environments = parse({
    defaultEnvironment: "regular",
    defaults: { build: { command: ["mytool"], outputs: ["bin/tool"] } },
    environments: {
      regular: { build: { system: "none" } },
      remote: { build: { system: "custom", location: "target" } },
    },
  });
  expect(projectBuildPlan(environments.get("regular")!.settings)).toBeUndefined();
  expect(projectBuildPlan(environments.get("remote")!.settings)).toMatchObject({
    location: "target",
    commands: [{ argv: ["mytool"] }],
  });
  expect(() =>
    parse({ build: { system: "custom", location: "target", command: ["tool"], outputs: ["../bad"] } }),
  ).toThrow();
  expect(() =>
    parse({ target: { architecture: "amd64" }, build: { system: "cmake", location: "target" } }),
  ).toThrow();
});

it("defers colcon commands until discovery and keeps the inherited workspace source in expanded settings", () => {
  const build = { system: "colcon" } as const;
  expect(projectBuildPlan({ build })).toMatchObject({
    source: "src",
    directory: "artifacts",
    location: "local",
    rosDistribution: "humble",
    commands: [],
  });
  const environments = parse({
    adapters: { ros2: { sourceDirectory: "sensor packages" } },
    defaults: { build, target: { rosDistribution: "jazzy" } },
    environments: {
      dev: { build: { options: { BUILD_TESTING: false } } },
      release: { build: { source: "." } },
    },
    defaultEnvironment: "dev",
  });
  const dev = environments.get("dev")!;
  expect(dev.settings.build?.source).toBe("sensor packages");
  expect(dev.origins["/build/source"]).toBe("/adapters/ros2/sourceDirectory");
  const workspace = {
    source: "sensor packages",
    packages: [
      { name: "interfaces", path: "sensor packages/msg" },
      { name: "client", path: "sensor packages/client" },
    ],
  };
  const plan = projectBuildPlan(dev.settings, workspace)!;
  expect(plan.rosDistribution).toBe("jazzy");
  expect(plan.commands).toEqual([
    {
      argv: [
        "colcon",
        "--log-base",
        "@LOG@",
        "build",
        "--merge-install",
        "--executor",
        "sequential",
        "--build-base",
        "@BUILD@",
        "--install-base",
        "@OUTPUT@",
        "--paths",
        "./sensor packages/msg",
        "./sensor packages/client",
        "--packages-select",
        "interfaces",
        "client",
        "--cmake-args",
        "-DCMAKE_BUILD_TYPE=Release",
        "-DCMAKE_SKIP_RPATH=ON",
        "-DBUILD_TESTING=OFF",
      ],
    },
  ]);
  workspace.packages[0]!.path = "changed";
  expect(plan.workspace!.packages[0]!.path).toBe("sensor packages/msg");
  const release = projectBuildPlan(environments.get("release")!.settings, {
    source: ".",
    packages: [{ name: "root_pkg", path: "." }],
  });
  expect(release?.commands[0]?.argv).toContain(".");
  expect(projectBuildPlan({ build: { ...build, location: "target" } })).toMatchObject({
    location: "target",
    commands: [],
  });
});

it("checks the discovered package list again before generating colcon arguments", () => {
  const build = { system: "colcon" } as const;
  const pkg = { name: "messages", path: "src/msg" };
  for (const packages of [
    [],
    [pkg, pkg],
    [pkg, { ...pkg, name: "other" }],
    [pkg, { ...pkg, path: "src/other" }],
    [pkg, { name: "inner", path: "src/msg/inner" }],
    [{ ...pkg, name: "--help" }],
    [{ ...pkg, path: "elsewhere" }],
    [{ ...pkg, path: "src/*" }],
    [{ ...pkg, path: "src/../other" }],
  ]) {
    expect(() => projectBuildPlan({ build }, { source: "src", packages })).toThrow(ProjectConfigError);
  }
  expect(() => projectBuildPlan({ build }, { source: ".", packages: [pkg] })).toThrow(ProjectConfigError);
  expect(() => projectBuildPlan({ build, target: { rosDistribution: "../other" } })).toThrow(
    ProjectConfigError,
  );
});

it("reserves overlay variables for the ROS 2 runtime, including inherited settings", () => {
  for (const key of [
    "ROS_DOMAIN_ID",
    "ROS_DISTRO",
    "AMENT_PREFIX_PATH",
    "COLCON_HOME",
    "CMAKE_PREFIX_PATH",
    "LD_LIBRARY_PATH",
    "PYTHONPATH",
    "PATH",
  ]) {
    const env = { [key]: "custom" };
    expect(() => parse({ runtime: { type: "ros2", env } })).toThrow(/ROS 2 runtime/);
    expect(() => parse({ runtime: { ros2: { domainId: 42 }, env } })).toThrow(/ROS 2 runtime/);
    expect(() => parse({ build: { system: "colcon" }, runtime: { env } })).toThrow(/ROS 2 runtime/);
  }
  expect(() =>
    parse({ runtime: { type: "ros2", env: { RMW_IMPLEMENTATION: "rmw_fastrtps_cpp" } } }),
  ).not.toThrow();
  expect(() => parse({ runtime: { type: "ros2" }, target: { rosDistribution: "not-valid" } })).toThrow(
    /distribution/,
  );
  expect(() =>
    parse({
      defaults: { isolation: { ros2: { mode: "system" } } },
      environments: { dev: { runtime: { ros2: { provider: "workspace" } } } },
    }),
  ).toThrow(/requires an overlay/);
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
  { system: "colcon", command: ["colcon"] },
  { system: "colcon", env: { ROS_DISTRO: "other" } },
  { system: "colcon", env: { PATH: "/tmp" } },
  { system: "colcon", outputs: ["bin/tool"] },
  { system: "colcon", options: { CMAKE_SKIP_RPATH: false } },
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
