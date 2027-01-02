import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "vitest";
import type { PythonIndex } from "@jetanvil/core";
import type { DesktopPython } from "../src/desktop.ts";
import { checkFit, isRosModule, jetsonRelease, type FitRequest, type RuntimeAnswer } from "../src/fit.ts";

let root: string, project: string, python: DesktopPython;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-fit-"));
  project = join(root, "robot");
  python = { id: "env", label: "autoaim", kind: "conda", version: "3.10", sites: [join(root, "site")] };
});
afterEach(() => rm(root, { recursive: true, force: true }));
async function write(files: Record<string, string>) {
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
}
/** Packages of this computer: name, version, import name and requirements. */
async function install(...packages: [name: string, version: string, module: string, requires?: string[]][]) {
  for (const [name, version, module, requires = []] of packages) {
    const info = "site/" + name.replaceAll("-", "_") + "-" + version + ".dist-info/";
    await write({
      [info + "METADATA"]: [
        "Metadata-Version: 2.1",
        "Name: " + name,
        "Version: " + version,
        ...requires.map((r) => "Requires-Dist: " + r),
        "",
        "",
      ].join("\n"),
      [info + "RECORD"]: module + "/__init__.py,,\n",
      ["site/" + module + "/__init__.py"]: "",
    });
  }
}
const arm = "-cp312-cp312-manylinux_2_28_aarch64.whl";
/** name → version → requirements. Every version has a wheel for ARM64. */
function index(projects: Record<string, Record<string, string[]>>): PythonIndex {
  return {
    files: async (name) =>
      projects[name] &&
      Object.keys(projects[name]).map((version) => {
        const filename = name.replaceAll("-", "_") + "-" + version + arm;
        return { filename, url: name + " " + version, size: 100 };
      }),
    requires: async ({ url }) => projects[url.split(" ")[0]!]![url.split(" ")[1]!]!,
  };
}
const jetson = { python: "3.12.3", machine: "aarch64", glibc: "2.39", l4t: "39.2.2" };
function device(
  modules: Record<string, Partial<RuntimeAnswer["imports"][number]>> = {},
  more: Partial<RuntimeAnswer> = {},
) {
  const asked: string[][] = [];
  const inspect: FitRequest["inspect"] = async ({ imports, packages }) => {
    asked.push([...imports, ...packages]);
    return {
      ...jetson,
      ...more,
      imports: imports.map((name) => ({
        name,
        status: "missing",
        error: "No module named '" + name + "'",
        ...modules[name],
      })),
      packages: packages.map((name) => ({ name, candidate: "9.1" })),
    };
  };
  return { inspect, asked };
}
const check = (request: Partial<FitRequest>) =>
  checkFit({ root: project, python, index: index({}), inspect: device().inspect, system: root, ...request });

const published = {
  numpy: { "1.26.4": [], "2.6.0": [] },
  "opencv-python": { "4.10.0.84": ["numpy>=1.21"], "5.1.0": ["numpy>=2"] },
  torch: { "2.7.1": ["numpy"], "2.16.0": ["cuda-toolkit==13.2.2"] },
  "cuda-toolkit": { "13.2.2": [] },
  pyyaml: { "6.0": [] },
};

test("tells listed, forgotten and hand-installed packages apart", async () => {
  await install(
    ["numpy", "1.26.4", "numpy"],
    ["opencv-python", "4.10.0.84", "cv2"],
    ["torch", "2.7.1+cu128", "torch"],
    ["gxipy", "2.0.2412.9191", "gxipy"],
  );
  await write({
    "robot/setup.py": "from setuptools import setup\nsetup(install_requires=['gxipy', 'opencv-python'])\n",
    "robot/camera.py": "import gxipy as gx\nimport cv2\nimport numpy as np\n",
    "robot/detector.py": "import torch\nimport rclpy\nfrom std_msgs.msg import String\nimport nowhere\n",
  });
  const { inspect, asked } = device();
  const fit = await check({ index: index(published), inspect });
  assert.deepEqual(fit.device, { python: "3.12.3", machine: "aarch64", jetpack: "7.2.2", cuda: "13.2" });
  assert.deepEqual(fit.list, ["setup.py"]);
  assert.ok(fit.importChecks?.some(({ name, module }) => name === "opencv-python" && module === "cv2"));
  assert.ok(!fit.importChecks?.some(({ module }) => ["gxipy", "torch", "nowhere"].includes(module)));
  assert.deepEqual(fit.omitted, [
    { name: "torch", module: "torch", path: "detector.py", line: 1, version: "2.7.1+cu128" },
  ]);
  assert.deepEqual(fit.unknown, [{ module: "nowhere", path: "detector.py", line: 4 }]);
  assert.deepEqual(fit.sdks, [
    {
      name: "gxipy",
      module: "gxipy",
      at: { path: "camera.py", line: 1 },
      here: "2.0.2412.9191",
      status: "missing",
      error: "No module named 'gxipy'",
    },
  ]);
  // Nobody listed NumPy, but ROS 2 and OpenCV need it. It keeps the version of this computer.
  assert.deepEqual(fit.packages.slice(0, 1), [
    { name: "opencv-python", here: "4.10.0.84", there: "4.10.0.84" },
  ]);
  assert.deepEqual(
    fit.packages.find((item) => item.name === "numpy"),
    { name: "numpy", here: "1.26.4", there: "1.26.4" },
  );
  assert.deepEqual(fit.ros, {
    names: ["rclpy", "std_msgs"],
    at: { path: "detector.py", line: 2 },
    required: true,
    here: [],
    there: [],
    own: [],
    lacks: {},
    python: ["pyyaml", "numpy"],
  });
  assert.deepEqual(asked[0], []);
});

test("counts what the device has by itself when the project has no environment of its own", async () => {
  await install(["opencv-python", "5.1.0", "cv2"], ["numpy", "2.6.0", "numpy"], ["flask", "3.1", "flask"]);
  await write({ "robot/monitor.py": "import cv2\nimport numpy\nimport onnxruntime\nimport serial\n" });
  const system = {
    cv2: { status: "ready" as const, version: "4.6.0", error: undefined },
    numpy: { status: "ready" as const, error: undefined },
    serial: { status: "ready" as const, version: "3.5", error: undefined },
  };
  const { inspect, asked } = device(system);
  const fit = await check({ index: index(published), inspect });
  assert.deepEqual(asked, [[], ["cv2", "numpy", "onnxruntime", "serial"]]);
  assert.deepEqual(
    fit.omitted.map(({ name, version, present }) => [name, version, present]),
    [
      ["opencv-python", "5.1.0", { version: "4.6.0" }],
      ["numpy", "2.6.0", {}],
    ],
  );
  // The device has pyserial, although this computer does not.
  assert.deepEqual(
    fit.unknown.map((item) => item.module),
    ["onnxruntime"],
  );
  // With a list, the project gets an environment that sees nothing of the device, unless it asks for that.
  await write({ "robot/requirements.txt": "numpy\n" });
  const alone = await check({ index: index(published), inspect });
  assert.deepEqual(
    [alone.omitted.map((item) => [item.name, item.present]), alone.unknown.length],
    [[["opencv-python", undefined]], 2],
  );
  const shared = await check({ index: index(published), inspect, shared: true });
  assert.deepEqual([shared.omitted, shared.unknown.map((item) => item.module)], [[], ["onnxruntime"]]);
});

test("knows packages that the project brings along in an archive", async () => {
  await write({ "robot/web.py": "import flask, werkzeug.serving\nimport data\nimport torch\n" });
  const names = ["flask/__init__.py", "werkzeug/__init__.py", "werkzeug/serving.py", "data/readme.txt"];
  // A stored ZIP archive with empty files.
  execFileSync("/usr/bin/python3", [
    "-c",
    "import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n for n in sys.argv[2:]: z.writestr(n, '')",
    join(project, "lib.zip"),
    ...names,
  ]);
  const modules = async (files?: FitRequest["files"]) =>
    (await check({ files })).unknown.map((item) => item.module);
  assert.deepEqual(await modules(), ["data", "torch"]);
  // An archive that stays on this computer does not help the device.
  assert.deepEqual(await modules({ groups: { code: { include: ["*.py"] } } }), [
    "flask",
    "werkzeug.serving",
    "data",
    "torch",
  ]);
  await write({ "robot/lib.zip": "no archive" });
  assert.equal((await modules()).length, 4);
});

test("names the Pythons of this computer that have a missing module", async () => {
  await write({ "robot/main.py": "import serial\nimport nowhere\n", "other/serial/__init__.py": "" });
  const other = (label: string, folder: string) => ({
    python: {
      id: label,
      label,
      kind: "conda",
      version: "3.10",
      sites: [join(root, folder)],
    } as DesktopPython,
    inventory: { packages: {}, absent: [] },
  });
  const fit = await check({ others: [other("autoaim", "site"), other("lab", "other")] });
  assert.deepEqual(
    fit.unknown.map(({ module, others }) => [module, others]),
    [
      ["serial", ["lab"]],
      ["nowhere", undefined],
    ],
  );
});

test("compares ROS 2 and finds the source of packages that are not part of it", async () => {
  await write({
    "opt/ros/humble/setup.bash": "",
    "opt/ros/humble/local/lib/python3.10/dist-packages/rclpy/__init__.py": "",
    "opt/ros/humble/local/lib/python3.10/dist-packages/std_msgs/__init__.py": "",
    "opt/ros/leftover/readme": "",
    "robot/node.py":
      "from std_msgs.msg import String\nfrom interface.msg import Target\nimport rclpy\nfrom interface.srv import Reset\n",
    "comm/src/interface/package.xml": "<package><name> interface </name></package>",
    "other/interface/package.xml": "<package><name>something_else</name></package>",
  });
  const jazzy = { jazzy: ["rclpy", "yaml"] };
  const fit = await check({ inspect: device({}, { ros: jazzy }).inspect });
  assert.deepEqual(fit.ros, {
    names: ["std_msgs", "rclpy"],
    at: { path: "node.py", line: 1 },
    required: true,
    here: ["humble"],
    there: ["jazzy"],
    own: [{ name: "interface", path: "node.py", line: 2, folder: join(root, "comm/src/interface") }],
    lacks: { jazzy: [{ name: "std_msgs", path: "node.py", line: 1 }] },
    python: ["pyyaml", "numpy"],
  });
  // The system Python would run this project, and the device has neither of the two that ROS 2 needs.
  assert.deepEqual(
    [fit.unknown, fit.omitted.map(({ name, path, line }) => [name, path, line])],
    [
      [],
      [
        ["pyyaml", "node.py", 1],
        ["numpy", "node.py", 1],
      ],
    ],
  );
  const system = { yaml: { status: "ready" as const }, numpy: { status: "ready" as const } };
  const complete = await check({ inspect: device(system, { ros: jazzy }).inspect });
  assert.deepEqual([complete.omitted, complete.ros!.python], [[], []]);
  // An environment of the project does not see the packages of the system.
  await write({ "robot/requirements.txt": "numpy==1.26.4\n" });
  const own = await check({
    index: index(published),
    inspect: device(system, { ros: jazzy }).inspect,
  });
  assert.deepEqual(
    [own.packages.map((item) => item.name), own.ros!.python],
    [["numpy", "pyyaml"], ["pyyaml"]],
  );
  // A native program of a colcon workspace never uses the environment, so the device needs the modules itself.
  await write({ "robot/node.py": "import rclpy\nimport serial\n" });
  const serial = { ...system, serial: { status: "ready" as const, version: "3.5" } };
  const workspace = { index: index(published), workspace: true };
  const built = await check({ ...workspace, inspect: device(serial, { ros: jazzy }).inspect });
  assert.deepEqual([built.unknown, built.ros!.python, built.ros!.lacks], [[], [], { jazzy: [] }]);
  const partial = { serial: serial.serial, numpy: system.numpy };
  assert.deepEqual(
    (await check({ ...workspace, inspect: device(partial, { ros: jazzy }).inspect })).ros!.lacks,
    { jazzy: [{ name: "yaml", path: "node.py", line: 1 }] },
  );
  // A Python node starts with the environment of the project, so what the system lacks can go there.
  const node = { ...workspace, node: true };
  const inside = await check({ ...node, inspect: device(partial, { ros: jazzy }).inspect });
  assert.deepEqual(
    [inside.omitted.map((item) => item.name), inside.ros!.python, inside.ros!.lacks],
    [["pyyaml"], ["pyyaml"], { jazzy: [] }],
  );
  const supplied = await check({ ...node, inspect: device(serial, { ros: jazzy }).inspect });
  assert.deepEqual([supplied.omitted, supplied.ros!.python], [[], []]);
  // The device still lacks it after the project names it, or after another package brings it along.
  const lists = ["numpy==1.26.4\npyyaml\n", "numpy==1.26.4\nsettings-tool\n", "numpy==1.26.4\n"];
  for (const text of lists) {
    await write({ "robot/requirements.txt": text });
    const named = await check({
      ...node,
      index: index({ ...published, "settings-tool": { "1.0": ["pyyaml>=6"] } }),
      // Without a line in the list, jetanvil.yaml names it.
      ...(text === lists.at(-1) && { declared: [{ name: "PyYAML" }] }),
      inspect: device(partial, { ros: jazzy }).inspect,
    });
    assert.deepEqual([named.omitted, named.ros!.python, named.ros!.lacks], [[], [], { jazzy: [] }], text);
  }
  await rm(join(project, "requirements.txt"));
  // A program that also works without ROS 2 does not need it.
  await write({ "robot/node.py": "try:\n    import rclpy\nexcept ImportError:\n    rclpy = None\n" });
  const optional = (await check({})).ros!;
  assert.deepEqual([optional.required, optional.names, optional.own], [undefined, ["rclpy"], []]);
  await write({ "robot/node.py": "import json\n" });
  assert.equal((await check({})).ros, undefined);
});

test("uses the new list after the user accepted the forgotten package", async () => {
  await install(["torch", "2.7.1+cu128", "torch"], ["numpy", "1.26.4", "numpy"]);
  await write({
    "robot/requirements.txt": "torch==2.7.1\nnumpy==1.26.4\n",
    "robot/main.py": "import torch\n",
  });
  const fit = await check({ index: index(published) });
  assert.deepEqual(fit.omitted, []);
  assert.deepEqual(fit.packages, [
    { name: "torch", here: "2.7.1+cu128", there: "2.16.0", why: { kind: "gpu", version: "2.7.1" } },
    { name: "numpy", here: "1.26.4", there: "1.26.4" },
  ]);
  assert.equal(fit.count, 3);
  assert.equal(fit.downloadBytes, 300);
  // The same project on an ordinary ARM64 computer or on JetPack 6 keeps its version.
  for (const l4t of [undefined, "36.4.4"])
    assert.equal(
      (await check({ index: index(published), inspect: device({}, { l4t }).inspect })).packages[0]!.why?.kind,
      "cpu",
    );
});

test("accepts an SDK once the device can import it", async () => {
  await write({ "robot/requirements.txt": "gxipy\n", "robot/main.py": "import gxipy\n" });
  const ready = device({ gxipy: { status: "ready", version: "2.1", error: undefined } });
  const fit = await check({ inspect: ready.inspect });
  assert.deepEqual(fit.sdks, [
    { name: "gxipy", module: "gxipy", at: { path: "main.py", line: 1 }, status: "ready", there: "2.1" },
  ]);
  // A saved SDK stays one, even if PyPI gets a package of this name later.
  const saved = await check({
    index: index({ gxipy: { "9.9": [] } }),
    manual: [{ name: "gxipy", module: "gxipy" }],
  });
  assert.equal(saved.sdks[0]!.status, "missing");
  assert.deepEqual(saved.packages, []);
  assert.deepEqual((await check({ without: new Set(["gxipy"]) })).sdks, []);
});

test("remembers an SDK that no longer stands in the list", async () => {
  await write({ "robot/requirements.txt": "", "robot/main.py": "import gxipy\nimport ultralytics\n" });
  const lost = await check({ index: index({ ultralytics: { "8.3": [] } }) });
  assert.deepEqual([lost.unknown.map((item) => item.module), lost.sdks], [["gxipy", "ultralytics"], []]);
  const seen = [
    { name: "gxipy", module: "gxipy" },
    { name: "other", module: "other" },
  ];
  assert.deepEqual(
    (await check({ seen })).sdks.map((item) => item.name),
    ["gxipy"],
  );
  // Another Python of this computer has it, and PyPI does not. A module that PyPI knows is never guessed.
  const system: DesktopPython = {
    id: "/usr",
    label: "System Python",
    kind: "system",
    version: "3.10",
    sites: [],
  };
  const inventory = { packages: { gxipy: "2.0", ultralytics: "8.3" }, absent: [] };
  const fit = await check({
    index: index({ ultralytics: { "8.3": [] } }),
    others: [{ python: system, inventory }],
  });
  assert.deepEqual(
    [fit.unknown.map((item) => item.module), fit.sdks.map((item) => item.here)],
    [["ultralytics"], ["2.0"]],
  );
});

test("finds an SDK that was copied, or that only another Python has", async () => {
  await write({
    "site/MvImport/__init__.py": "",
    "robot/requirements.txt": "gxipy\n",
    "robot/main.py": "from MvImport.MvCameraControl_class import MvCamera\nimport gxipy\n",
  });
  const system: DesktopPython = {
    id: "/usr",
    label: "System Python",
    kind: "system",
    version: "3.10",
    sites: [],
  };
  const fit = await check({
    others: [{ python: system, inventory: { packages: { gxipy: "2.0" }, absent: [] } }],
  });
  assert.deepEqual(
    fit.sdks.map(({ name, module, here }) => [name, module, here]),
    [
      ["gxipy", "gxipy", "2.0"],
      ["mvimport", "MvImport", undefined],
    ],
  );
});

test("names packages from the environment when the project has no list", async () => {
  await install(
    ["opencv-python", "4.10.0.84", "cv2"],
    ["numpy", "1.26.4", "numpy"],
    ["private-tool", "3.0", "private_tool"],
  );
  await write({ "robot/count.py": "import cv2\nimport numpy\nimport private_tool\n" });
  const fit = await check({ index: index(published) });
  assert.equal(fit.list, undefined);
  assert.deepEqual(
    fit.omitted.map((item) => item.name),
    ["opencv-python", "numpy"],
  );
  assert.deepEqual(
    fit.sdks.map((item) => item.name),
    ["private-tool"],
  );
  // Without a Python there is no way to tell what is missing, so nothing is claimed.
  const alone = await check({ python: undefined });
  assert.deepEqual([alone.omitted, alone.unknown, alone.packages], [[], [], []]);
});

test("does not call a listed package missing because its import name differs", async () => {
  await write({ "robot/requirements.txt": "opencv-python\nPyYAML\n", "robot/main.py": "import cv2, yaml\n" });
  const fit = await check({ index: index({ ...published, pyyaml: { "6.0": [] } }) });
  assert.deepEqual([fit.omitted, fit.unknown], [[], []]);
});

test("keeps packages that only jetanvil.yaml names, while the list decides about its own", async () => {
  await install(["numpy", "1.26.4", "numpy"], ["opencv-python", "5.1.0", "cv2"]);
  await write({ "robot/requirements.txt": "numpy==1.26.4\n", "robot/main.py": "import cv2, numpy\n" });
  const fit = await check({
    index: index(published),
    declared: [
      { name: "NumPy", version: "==2.6.0" },
      { name: "opencv_python", version: "<5" },
      { name: "gxipy" },
    ],
    manual: [{ name: "gxipy", module: "gxipy" }],
  });
  assert.deepEqual(fit.omitted, []);
  assert.deepEqual(fit.packages, [
    { name: "numpy", here: "1.26.4", there: "1.26.4" },
    { name: "opencv-python", here: "5.1.0", there: "4.10.0.84" },
  ]);
});

test("compares CMake libraries and compiled parts", async () => {
  const elf = "\x7fELF\x02\x01\x01" + "\0".repeat(11) + "\x3e\0" + "\0".repeat(100);
  await write({
    "robot/CMakeLists.txt":
      "find_package(OpenGL REQUIRED)\nfind_package(Nothing REQUIRED)\nfind_package(Maybe)\ntarget_link_libraries(app gxiapi third_party/librange.so)\n",
    "robot/filter.cpp": "#include <immintrin.h>\n",
    "robot/third_party/librange.so": elf,
    "usr/lib/libgxiapi.so": elf,
  });
  const fit = await check({ python: undefined });
  assert.deepEqual(fit.libraries, [
    {
      name: "OpenGL",
      at: { path: "CMakeLists.txt", line: 1 },
      required: true,
      package: "libgl-dev",
      there: "9.1",
      ...(fit.libraries[0]!.here && { here: fit.libraries[0]!.here }),
    },
    { name: "Nothing", at: { path: "CMakeLists.txt", line: 2 }, required: true },
    {
      name: "gxiapi",
      at: { path: "CMakeLists.txt", line: 4 },
      required: true,
      file: join(root, "usr/lib/libgxiapi.so"),
      machine: "x86-64",
    },
  ]);
  assert.deepEqual(fit.binaries, [
    { path: "third_party/librange.so", machine: "x86-64", at: "CMakeLists.txt:4" },
  ]);
  assert.deepEqual(fit.instructions, [{ path: "filter.cpp", lines: [1] }]);
  const same = await check({ python: undefined, inspect: device({}, { machine: "x86_64" }).inspect });
  assert.deepEqual([same.binaries, same.instructions], [[], []]);
});

test("knows JetPack releases and ROS modules", () => {
  assert.deepEqual(jetsonRelease("39.2.2"), { jetpack: "7.2.2", cuda: "13.2", gpu: [13, 2] });
  assert.deepEqual(jetsonRelease("36.4.0"), { jetpack: "6.1", cuda: "12.6" });
  assert.deepEqual(jetsonRelease("39.9"), { cuda: "13.2", gpu: [13, 2] });
  assert.deepEqual([jetsonRelease(undefined), jetsonRelease("99.1")], [{}, {}]);
  const known = new Set(["angles"]);
  for (const [module, ros] of [
    ["rclpy.node", true],
    ["my_robot.msg", true],
    ["angles", true],
    ["launch", true],
    ["launcher", false],
    ["torch", false],
  ] as const)
    assert.equal(isRosModule(module, known), ros, module);
});

test("a missing visualization folder is a file issue even when the import is inside a function", async () => {
  await write({
    "robot/app/start.py": "def main():\n    import jetanvil_viz as v\n    v.start(port=5100)\n",
  });
  await install(["jetanvil-viz", "1.0", "jetanvil_viz"]);
  const fit = await check({});
  assert.ok(fit.visualization?.missing.includes("app/jetanvil_viz/parameters.js"));
  assert.deepEqual([fit.omitted, fit.unknown, fit.sdks, fit.packages], [[], [], [], []]);
});

test("recognizes a required JsonCpp package even without local development files", async () => {
  await write({
    "robot/CMakeLists.txt": "find_package(jsoncpp CONFIG QUIET)\nfind_package(jsoncpp CONFIG REQUIRED)\n",
  });
  const fit = await check({ python: undefined });
  assert.equal(
    fit.libraries.find((item) => item.name === "jsoncpp" && item.required)?.package,
    "libjsoncpp-dev",
  );
});
