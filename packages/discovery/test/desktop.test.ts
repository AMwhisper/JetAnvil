import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "vitest";
import {
  findPythons,
  installedPackages,
  inventories,
  locateLibraries,
  packageLibraries,
  rosModules,
} from "../src/desktop.ts";

let root: string, home: string, project: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-desktop-"));
  home = join(root, "home/dev");
  project = join(home, "robot");
  await write({ "home/dev/robot/main.py": "", "usr/bin/python3.10": "" });
  await symlink("python3.10", join(root, "usr/bin/python3"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
async function write(files: Record<string, string>) {
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
}
/** An installed package as pip leaves it. */
function dist(
  site: string,
  name: string,
  version: string,
  files: string[] = [],
  more: Record<string, string> = {},
  head = "",
) {
  const info = site + "/" + name + "-" + version + ".dist-info/";
  return {
    [info + "METADATA"]:
      "Metadata-Version: 2.1\nName: " + name + "\nVersion: " + version + "\n" + head + "\n",
    [info + "RECORD"]: files.map((file) => file + ",,\n").join(""),
    ...Object.fromEntries(Object.entries(more).map(([file, data]) => [info + file, data])),
    ...Object.fromEntries(files.map((file) => [site + "/" + file, ""])),
  };
}

test("finds environments and names them as the user knows them", async () => {
  await write({
    "home/dev/miniconda3/condabin/conda": "",
    "home/dev/miniconda3/bin/python": "",
    "home/dev/miniconda3/conda-meta/history": "",
    "home/dev/miniconda3/lib/python3.11/site-packages/x": "",
    "home/dev/miniconda3/envs/autoaim/bin/python": "",
    "home/dev/miniconda3/envs/autoaim/conda-meta/pytorch-cuda-12.1-0.json": "",
    "home/dev/miniconda3/envs/autoaim/lib/python3.10/site-packages/x": "",
    "home/dev/miniconda3/envs/empty/x": "",
    "home/dev/robot/.venv/bin/python": "",
    "home/dev/robot/.venv/pyvenv.cfg": "include-system-site-packages = true\n",
    "home/dev/robot/.venv/lib/python3.10/site-packages/x": "",
    "data/env/bin/python": "",
    "data/env/pyvenv.cfg": "version = 3.9.1\n",
    "data/env/lib/python3.9/site-packages/x": "",
  });
  await write({ "home/dev/.conda/environments.txt": join(home, "miniconda3/envs/autoaim") + "\n/gone\n" });
  const short = async (preferred?: string) =>
    (await findPythons(project, { home, system: root, preferred })).map((p) => [
      p.label,
      p.kind,
      p.version,
      p.sites.length,
      !!p.gpu,
    ]);
  assert.deepEqual(await short(), [
    [".venv", "venv", "3.10", 5, false],
    ["autoaim", "conda", "3.10", 2, true],
    ["base", "conda", "3.11", 2, false],
    ["System Python", "system", "3.10", 4, false],
  ]);
  assert.deepEqual((await short(join(root, "data/env/bin/python3")))[0], ["env", "venv", "3.9", 1, false]);
  assert.equal((await short(join(root, "usr/bin/python3")))[0]![0], "System Python");
});

test("maps imports to packages, versions and origins without running anything", async () => {
  const site = "env/lib/python3.10/site-packages";
  await write({
    ...dist(site, "opencv_python", "4.10.0.84", ["cv2/__init__.py", "cv2/cv2.abi3.so"]),
    ...dist(site, "PyYAML", "6.0.2", ["yaml/__init__.py"], { "top_level.txt": "_yaml\nyaml\n" }),
    ...dist(site, "protobuf", "5.29.0", ["google/protobuf/message.py", "google/_upb/x.so"]),
    ...dist(
      site,
      "google_cloud_storage",
      "2.19",
      ["google/cloud/storage/__init__.py"],
      {},
      "Requires-Dist: requests>=2.18\n",
    ),
    ...dist(site, "six", "1.17.0", ["six.py"]),
    ...dist(site, "mine", "0.1", ["mine.py"], {
      "direct_url.json": '{"url":"file:///home/dev/mine","dir_info":{"editable":true}}',
    }),
    ...dist(
      site,
      "torch",
      "2.7.1+cu128",
      ["torch/__init__.py"],
      {},
      "Project-URL: Homepage, https://pytorch.org\nRequires-Dist: numpy\n",
    ),
    [site + "/easy-install.pth"]: "./gxipy-2.0.2412.9191-py3.10.egg\nimport sys; raise SystemExit(5)\n",
    [site + "/gxipy-2.0.2412.9191-py3.10.egg/EGG-INFO/PKG-INFO"]:
      "Metadata-Version: 2.1\nName: gxipy\nVersion: 2.0.2412.9191\nHome-page: UNKNOWN\n",
    [site + "/gxipy-2.0.2412.9191-py3.10.egg/EGG-INFO/top_level.txt"]: "gxipy\n",
    [site + "/gxipy-2.0.2412.9191-py3.10.egg/gxipy/gxwrapper.py"]:
      "raise SystemExit(5)\ndll = CDLL('/usr/lib/libgxiapi.so')\nother = \"libc.so.6\"\n",
    [site + "/copied/__init__.py"]: "",
    [site + "/broken-1.dist-info/METADATA"]: "",
  });
  const python = {
    id: "env",
    label: "env",
    kind: "venv" as const,
    version: "3.10",
    sites: [join(root, site), join(root, "none")],
  };
  const [first, none] = await inventories(
    [python, { ...python, sites: [] }],
    ["cv2", "gxipy", "six", "torchvision"],
  );
  assert.equal(first!.packages["opencv-python"], "4.10.0.84");
  assert.equal(first!.packages.gxipy, "2.0.2412.9191");
  assert.deepEqual(first!.absent, ["torchvision"]);
  assert.deepEqual(none, { packages: {}, absent: ["cv2", "gxipy", "six", "torchvision"] });
  const use = (module: string, ...names: string[]) => ({
    module,
    names,
    path: "a.py",
    line: 1,
    optional: false,
  });
  const { modules, packages } = await installedPackages(
    python,
    [
      use("cv2"),
      use("yaml"),
      use("google.protobuf", "message"),
      use("google.cloud", "storage"),
      use("six.moves"),
      use("gxipy"),
      use("copied"),
      use("absent"),
    ],
    ["torch", "mine", "unknown"],
  );
  assert.deepEqual(modules, [
    { module: "cv2", owners: ["opencv-python"] },
    { module: "yaml", owners: ["pyyaml"] },
    { module: "google.protobuf", owners: ["protobuf"] },
    { module: "google.cloud", owners: ["google-cloud-storage"] },
    { module: "six.moves", owners: ["six"] },
    { module: "gxipy", owners: ["gxipy"] },
    { module: "copied", owners: [], path: join(root, site, "copied") },
    { module: "absent", owners: [] },
  ]);
  assert.deepEqual(packages.torch, {
    version: "2.7.1+cu128",
    requires: ["numpy"],
    home: "https://pytorch.org",
  });
  assert.deepEqual(packages["google-cloud-storage"]!.requires, ["requests>=2.18"]);
  assert.equal(packages.mine!.origin, "file:///home/dev/mine");
  assert.equal(packages.unknown, undefined);
  assert.deepEqual((await packageLibraries(python, ["gxipy"])).gxipy, {
    loads: ["/usr/lib/libgxiapi.so", "libc.so.6"],
    built: [],
  });
  assert.equal((await packageLibraries(python, ["opencv-python"]))["opencv-python"]!.built.length, 0);
});

test("finds the system package behind a CMake library", async () => {
  const lib = "usr/lib/x86_64-linux-gnu";
  await write({
    [lib + "/cmake/opencv4/OpenCVConfig.cmake"]: "",
    "usr/share/eigen3/cmake/Eigen3Config.cmake": "",
    [lib + "/cmake/Boost-1.74.0/BoostConfig.cmake"]: "",
    "usr/local/lib/cmake/ceres/CeresConfig.cmake": "",
    "opt/ros/humble/share/rclcpp/cmake/rclcppConfig.cmake": "",
    [lib + "/pkgconfig/libusb-1.0.pc"]: "",
    "usr/lib/libgxiapi.so": "",
  });
  const calls: string[][] = [];
  const query = async (_: string, args: readonly string[]) => {
    calls.push([...args]);
    if (args[0] === "-S")
      return [
        "libopencv-dev:amd64: " + join(root, lib, "cmake/opencv4/OpenCVConfig.cmake"),
        "libeigen3-dev: " + join(root, "usr/share/eigen3/cmake/Eigen3Config.cmake"),
        "libboost1.74-dev:amd64: " + join(root, lib, "cmake/Boost-1.74.0/BoostConfig.cmake"),
        "libusb-1.0-0-dev:amd64: " + join(root, lib, "pkgconfig/libusb-1.0.pc"),
        "ros-humble-rclcpp: " + join(root, "opt/ros/humble/share/rclcpp/cmake/rclcppConfig.cmake"),
      ].join("\n");
    return "ii \tlibopencv-dev\t4.5.4\nii \tlibboost1.74-dev\t1.74.0\nii \tlibboost-dev\t1.74.0.3\nrc \tlibssl-dev\t3.0\nii \tlibusb-1.0-0-dev\t1.0.25\n";
  };
  const want = (name: string, kind: "package" | "pkgconfig" | "library" = "package") => ({
    name,
    kind,
    required: true,
    path: "CMakeLists.txt",
    line: 1,
  });
  assert.deepEqual(
    await locateLibraries(
      [
        want("OpenCV"),
        want("Eigen3"),
        want("Boost"),
        want("Ceres"),
        want("rclcpp"),
        want("libusb-1.0", "pkgconfig"),
        want("gxiapi", "library"),
        want("OpenSSL"),
        want("Threads"),
        want("Nothing"),
      ],
      { system: root, query, arch: "x64" },
    ),
    [
      { packages: ["libopencv-dev"], version: "4.5.4" },
      { packages: ["libeigen3-dev"] },
      { packages: ["libboost1.74-dev", "libboost-dev"], version: "1.74.0" },
      { packages: [], file: join(root, "usr/local/lib/cmake/ceres/CeresConfig.cmake") },
      { packages: ["ros-humble-rclcpp"], ros: "humble" },
      { packages: ["libusb-1.0-0-dev"], version: "1.0.25" },
      { packages: [], file: join(root, "usr/lib/libgxiapi.so") },
      { packages: ["libssl-dev"] },
      { packages: [], included: true },
      { packages: [] },
    ],
  );
  assert.equal(calls.length, 2);
});

test("reads packages from a zipped egg", async () => {
  const site = join(root, "usr/local/lib/python3.10/dist-packages");
  await write({ "usr/local/lib/python3.10/dist-packages/easy-install.pth": "./gxipy-2.0-py3.10.egg\n" });
  const script = [
    "import sys, zipfile",
    "with zipfile.ZipFile(sys.argv[1], 'w') as z:",
    "    z.writestr('EGG-INFO/PKG-INFO', 'Metadata-Version: 1.0\\nName: gxipy\\nVersion: 2.0\\n')",
    "    z.writestr('EGG-INFO/top_level.txt', 'gxipy\\n')",
    "    z.writestr('gxipy/gxwrapper.py', 'dll = CDLL(\"libgxiapi.so\")')",
  ].join("\n");
  execFileSync("/usr/bin/python3", ["-c", script, join(site, "gxipy-2.0-py3.10.egg")]);
  const [system] = await findPythons(project, { home, system: root });
  const [found] = await inventories([system!], ["gxipy"]);
  assert.deepEqual(found, { packages: { gxipy: "2.0" }, absent: [] });
  assert.deepEqual((await packageLibraries(system!, ["gxipy"])).gxipy, {
    loads: ["libgxiapi.so"],
    built: [],
  });
});

test("knows the modules of ROS 2", async () => {
  await write({
    "opt/ros/humble/lib/python3.10/site-packages/rclpy/__init__.py": "",
    "opt/ros/humble/local/lib/python3.10/dist-packages/cv_bridge/__init__.py": "",
    "opt/ros/humble/local/lib/python3.10/dist-packages/cv_bridge-3.2.egg-info/PKG-INFO": "",
  });
  assert.deepEqual([...(await rosModules({ system: root }))].sort(), ["cv_bridge", "rclpy"]);
  assert.equal((await rosModules({ system: join(root, "none") })).size, 0);
});
