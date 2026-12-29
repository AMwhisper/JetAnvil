import { projectBuildPlan } from "@jetanvil/core";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { maxChunk } from "../src/artifacts.ts";
import { buildProject, LocalExecutor, type BuiltProject } from "../src/index.ts";

// Simulate only the host underlay and executable. Staging, publication and verification
// use real files so the regular test suite also covers machines without ROS installed.
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  const prefix = "/opt/ros/fixture";
  return {
    ...fs,
    readdir: async (path: string) => (path === prefix + "/lib" ? ["python3.10"] : fs.readdir(path)),
    access: async (path: string, mode: number) => {
      if (path !== prefix + "/bin/colcon") await fs.access(path, mode);
    },
    stat: async (path: string) => {
      if (path === prefix + "/bin/colcon") return { isFile: () => true };
      if (path === prefix + "/lib/python3.10/site-packages") return { isDirectory: () => true };
      return fs.stat(path);
    },
  };
});

const settings = {
  build: { system: "colcon", source: "source files", directory: "ros overlay" },
  target: { rosDistribution: "fixture" },
} as const;
const workspace = {
  source: settings.build.source,
  packages: [{ name: "test_pkg", path: settings.build.source + "/pkg" }],
};
const sources = [{ source: "source files/pkg/package.xml", path: "src/package.xml" }];
const manifest = "share/test_pkg/package.xml";
const marker = "share/ament_index/resource_index/packages/test_pkg";
const signal = new AbortController().signal;
let root: string;
let built: BuiltProject | undefined;

function write(root: string, path: string, data: string | Buffer = "") {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "jetanvil ros-"));
  write(root, sources[0]!.source, "<package/>");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await built?.dispose();
  built = undefined;
  rmSync(root, { force: true, recursive: true });
});

async function build(plan = projectBuildPlan(settings, workspace)!) {
  built = await buildProject(root, sources, plan, signal, () => {});
  return built;
}

it("requires a complete ROS package selection and rejects argument or path substitution before execution", async () => {
  const run = vi.spyOn(LocalExecutor.prototype, "run");
  await expect(build(projectBuildPlan(settings)!)).rejects.toThrow(/Inspect the ROS 2 workspace/);
  const plan = projectBuildPlan(settings, workspace)!;
  plan.commands[0]!.argv.push("--symlink-install");
  await expect(build(plan)).rejects.toThrow(/adapter/);
  const missing = { ...workspace, packages: [{ name: "absent", path: "source files/absent" }] };
  await expect(build(projectBuildPlan(settings, missing)!)).rejects.toThrow(/Missing selected package.xml/);
  expect(run).not.toHaveBeenCalled();
});

it("publishes a relocatable merged install with executable metadata, Python modules and native libraries", async () => {
  const library = Buffer.alloc(20);
  library.writeUInt32BE(0x7f454c46);
  library[5] = 1;
  library.writeUInt16LE(183, 18);
  const run = vi
    .spyOn(LocalExecutor.prototype, "run")
    .mockImplementation(async ({ executable, env, args, cwd }) => {
      const work = dirname(cwd);
      const output = join(work, "output");
      expect(executable).toBe("/opt/ros/fixture/bin/colcon");
      expect(env).toMatchObject({
        ROS_DISTRO: "fixture",
        PATH: "/opt/ros/fixture/bin:/usr/bin:/bin",
        PYTHONPATH: "/opt/ros/fixture/lib/python3.10/site-packages",
        AMENT_PREFIX_PATH: "/opt/ros/fixture",
        HOME: join(work, "home"),
        JETANVIL_OUTPUT_DIR: output,
      });
      expect(args).toContain("./source files/pkg");
      expect(args).toContain(join(work, "log"));
      expect(args).toContain(join(work, "build"));
      expect(args).toContain(output);
      write(output, marker);
      write(output, manifest, "<package/>");
      write(output, "lib/pkg.so", library);
      write(output, "lib/python3.10/site-packages/pkg.py", "value = 1");
      write(output, "lib/test_pkg/check", "#!/usr/bin/python3\n");
      chmodSync(join(output, "lib/test_pkg/check"), 0o755);
      for (const path of [
        ".colcon_install_layout",
        "COLCON_IGNORE",
        "setup.sh",
        "local_setup.bash",
        "_local_setup_util_sh.py",
        "share/test_pkg/package.sh",
        "lib/__pycache__/pkg.cpython-310.pyc",
      ]) {
        write(output, path, work);
      }
      return { status: "succeeded", exitCode: 0, signal: null };
    });
  const result = await build();
  expect(run).toHaveBeenCalledOnce();
  expect(result.artifacts.map(({ path }) => path)).toEqual(
    ["lib/pkg.so", "lib/python3.10/site-packages/pkg.py", "lib/test_pkg/check", marker, manifest].map(
      (path) => "ros overlay/" + path,
    ),
  );
  expect(result.artifacts).toContainEqual(
    expect.objectContaining({ path: "ros overlay/lib/test_pkg/check", executable: true }),
  );
  expect(result.architectures).toEqual(["arm64"]);
  await result.verify(sources, signal);
});

it.each([
  ["missing", /Incomplete ROS 2 install/],
  ["extra", /Unexpected ROS 2 package/],
  ["hidden", /hidden file/],
  ["stale", /temporary build path/],
] as const)("blocks %s overlay contents", async (kind, error) => {
  vi.spyOn(LocalExecutor.prototype, "run").mockImplementation(async ({ env, cwd }) => {
    const output = env!.JETANVIL_OUTPUT_DIR!;
    write(output, manifest);
    if (kind !== "missing") write(output, marker);
    if (kind === "extra") write(output, marker + "_other");
    if (kind === "hidden") write(output, "lib/.private");
    if (kind === "stale") write(output, "lib/test.so", "0".repeat(maxChunk - 5) + dirname(cwd));
    return { status: "succeeded", exitCode: 0, signal: null };
  });
  await expect(build()).rejects.toThrow(error);
});
