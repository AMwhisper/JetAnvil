import { access, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { projectInputs } from "../src/deployment.ts";
import { inspectFolder } from "../src/import.ts";
import { discoverProject, draftProject, inspectRosWorkspace } from "../src/index.ts";

const id = "c82b5e77-34f2-45aa-8180-16e73505d22a";
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-ros-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));

const manifest = (name: string, tags = "", build = "ament_cmake") =>
  '<package format="3"><name>' +
  name +
  "</name>" +
  tags +
  "<export><build_type>" +
  build +
  "</build_type></export></package>";
const sources = (...paths: string[]) => paths.map((source) => ({ source }));
async function file(path: string, content: string | Buffer = "") {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

it("uses selected package.xml edges for stable dependency order and keeps legacy package paths", async () => {
  await file(
    "src/a/package.xml",
    manifest(
      "client",
      "<depend>types</depend><exec_depend>types</exec_depend><depend>rclpy</depend><test_depend>lint</test_depend>",
      "ament_python",
    ),
  );
  await file("src/a/setup.py", 'open("forbidden", "w").close()');
  await file(
    "src/b/package.xml",
    manifest(
      "types",
      "<member_of_group>rosidl_interface_packages</member_of_group><buildtool_depend>ament_cmake</buildtool_depend>",
    ),
  );
  await file("src/c/package.xml", manifest("other"));
  const input = await projectInputs(root, {});
  const expected = {
    source: "src",
    packages: [
      { name: "other", path: "src/c", buildType: "ament_cmake", dependencies: [], external: [] },
      { name: "types", path: "src/b", buildType: "ament_cmake", dependencies: [], external: ["ament_cmake"] },
      {
        name: "client",
        path: "src/a",
        buildType: "ament_python",
        dependencies: ["types"],
        external: ["lint", "rclpy"],
      },
    ],
  };
  await expect(inspectRosWorkspace(root, input.reverse(), "src")).resolves.toEqual(expected);
  const report = await discoverProject(root);
  expect(report.rosWorkspace).toEqual(expected);
  expect(report.packages[0]).toEqual({
    name: "client",
    path: "src/a/package.xml",
    buildType: "ament_python",
  });
  const draft = draftProject(report, id);
  expect(draft.build).toEqual({ system: "colcon", source: "src" });
  expect(draft.dependencies?.run).toEqual([{ name: "rclpy", kind: "ros2" }]);
  await expect(access(join(root, "forbidden"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("never crawls unselected, generated, ignored or unrelated trees", async () => {
  const selected = sources("src/selected/package.xml", "src/absent/setup.py", "src-other/absent/package.xml");
  await file("src/selected/package.xml", manifest("selected"));
  await file("src/unselected/package.xml", "not XML");
  for (const dir of ["build", "install", "log"]) {
    selected.push({ source: "src/" + dir + "/missing/package.xml" });
    await file(dir + "/COLCON_IGNORE");
    await file(dir + "/old/package.xml", "not XML");
  }
  for (const marker of ["COLCON_IGNORE", "AMENT_IGNORE", "CATKIN_IGNORE"]) {
    const dir = "src/other-" + marker;
    selected.push(...sources(dir + "/bad/package.xml", dir + "/" + marker));
    await file(dir + "/bad/package.xml", "not XML");
    await file(dir + "/" + marker);
  }
  const result = await inspectRosWorkspace(root, selected, "src");
  expect(result.packages.map((p) => p.name)).toEqual(["selected"]);
  await expect(
    inspectRosWorkspace(root, [...selected, ...sources("src/COLCON_IGNORE")], "src"),
  ).rejects.toThrow(/No selected ROS 2 package.xml/);
  await file(".gitignore", "src/unselected/\nCOLCON_IGNORE\nAMENT_IGNORE\nCATKIN_IGNORE\n");
  const xmlOnly = await projectInputs(root, {
    files: { groups: { source: { include: ["src/**/package.xml"] } } },
  });
  expect(xmlOnly).toHaveLength(4);
  await expect(inspectRosWorkspace(root, xmlOnly, "src")).resolves.toEqual(result);
  const report = await discoverProject(root);
  expect(report.issues).toEqual([]);
  expect(report.rosWorkspace).toEqual(result);
});

it("supports root packages without modifying an existing manifest", async () => {
  const config = JSON.stringify({ version: 2, project: { id, name: "preserve" }, build: { system: "none" } });
  await file("jetanvil.yaml", config);
  await file("package.xml", manifest("root_package"));
  const preview = await inspectFolder(root);
  expect(preview.report.rosWorkspace).toMatchObject({
    source: ".",
    packages: [{ path: ".", name: "root_package" }],
  });
  expect(draftProject(preview.report, id).build).toEqual({ system: "colcon", source: "." });
  expect(preview.yaml).toBe(config);
  expect(await readFile(join(root, "jetanvil.yaml"), "utf8")).toBe(config);
});

it("never proposes a colcon build for a Python ROS client", async () => {
  await file("node.py", "import rclpy");
  const report = await discoverProject(root);
  expect(report.rosWorkspace).toBeUndefined();
  const draft = draftProject(report, id);
  expect(draft.adapters?.ros2?.mode).toBe("client");
  expect(draft.build).toBeUndefined();
});

it("detects duplicate names and reports an actual cycle without blaming its downstream consumer", async () => {
  const paths = sources("src/a/package.xml", "src/b/package.xml", "src/c/package.xml");
  await file(paths[0]!.source, manifest("app", "<exec_depend>beta</exec_depend>"));
  await file(paths[1]!.source, manifest("beta", "<buildtool_export_depend>gamma</buildtool_export_depend>"));
  await file(paths[2]!.source, manifest("beta"));
  await expect(inspectRosWorkspace(root, paths, "src")).rejects.toThrow(/Duplicate ROS package beta/);
  await file(paths[2]!.source, manifest("gamma", "<build_export_depend>beta</build_export_depend>"));
  await expect(inspectRosWorkspace(root, paths, "src")).rejects.toThrow(/cycle: beta → gamma → beta/);
  const report = await discoverProject(root);
  expect(report.issues[0]?.message).toMatch(/cycle/);
  expect(report.packages).toHaveLength(3);
  expect(draftProject(report, id).build).toBeUndefined();
});

it.each([
  [
    '<!DOCTYPE package [<!ENTITY e SYSTEM "file:///etc/hosts">]>' + manifest("bad", "<depend>&e;</depend>"),
    /safely parse/,
  ],
  [Buffer.from(manifest("bad"), "utf16le"), /safely parse/],
  ["<package><name>bad</name></package>", /build type/],
  [manifest("bad", "", "catkin"), /build type/],
  [manifest("bad", "<export><build_type>ament_python</build_type></export>"), /build type/],
  [manifest("bad", "<name>other</name>"), /safely parse/],
  [manifest("bad", "<depend>bad</depend>"), /cycle/],
  [manifest("bad", '<depend condition="$ROS_VERSION == 2">rclpy</depend>'), /Conditional/],
  [manifest("bad", '<depend version_gte="2.0.0">rclpy</depend>'), /Versioned/],
  [manifest("bad", "<group_depend>all_packages</group_depend>"), /group/],
  [manifest("bad", "<depend></depend>"), /Invalid ROS/],
  [" ".repeat(256 * 1024 + 1), /256 KiB/],
] as const)("does not infer a build from unsafe, invalid or ambiguous manifests %#", async (xml, message) => {
  const path = "src/pkg/package.xml";
  await file(path, xml);
  await expect(inspectRosWorkspace(root, sources(path), "src")).rejects.toThrow(message);
  const report = await discoverProject(root);
  expect(report.issues.length).toBeGreaterThan(0);
  expect(report.rosWorkspace).toBeUndefined();
  expect(draftProject(report, id).build).toBeUndefined();
});

it("rejects nested manifests, unsafe paths and symlinks without following them", async () => {
  const path = "src/a/package.xml";
  await file(path, manifest("a"));
  await symlink("a", join(root, "src/link"));
  await symlink("a/package.xml", join(root, "src/package.xml"));
  for (const name of ["src/link/package.xml", "src/package.xml"])
    await expect(inspectRosWorkspace(root, sources(name), "src")).rejects.toThrow(/without links/);
  await expect(inspectRosWorkspace(root, sources(path, "src/package.xml"), "src")).rejects.toThrow(/Nested/);
  await expect(inspectRosWorkspace(root, sources(path, path), "src")).rejects.toThrow(/Duplicate/);
  for (const name of [
    "src/../package.xml",
    "src/.git/package.xml",
    "src/./package.xml",
    "src/\u202efile/package.xml",
  ])
    await expect(inspectRosWorkspace(root, sources(name), "src")).rejects.toThrow(/project-relative/);
  for (const source of ["../", "/tmp", "~user", "src//a", "src/*"])
    await expect(inspectRosWorkspace(root, sources(path), source)).rejects.toThrow(/project-relative/);
  await link(join(root, path), join(root, "hardlink"));
  await expect(inspectRosWorkspace(root, sources(path), "src")).rejects.toThrow(/without links/);
});
