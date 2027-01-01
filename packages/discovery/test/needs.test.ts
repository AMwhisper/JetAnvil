import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "vitest";
import { binaryMachine, cmakeLibraries, x86Lines } from "../src/native.ts";
import { projectNeeds, visualizationFiles, cppVisualizationFiles } from "../src/needs.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-needs-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));
async function write(files: Record<string, string | Buffer>) {
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
}
/** The first bytes of a compiled file. 62 is x86-64 and 183 is ARM64. */
function elf(machine: number) {
  const data = Buffer.alloc(120);
  data.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  data.writeUInt16LE(machine, 18);
  return data;
}
const names = (items: { name: string; line: number }[]) => items.map((p) => p.name + ":" + p.line);

test("requirements.txt decides before other files, with its includes and limits", async () => {
  await write({
    "requirements.txt": [
      "# comment",
      "--extra-index-url https://download.pytorch.org/whl/cu128",
      "-r requirements-gpu.txt",
      "-c constraints/requirements-limits.txt",
      "Flask>=3 ; python_version >= '3.8'",
      "numpy==1.26.4 \\",
      "    --hash=sha256:aa",
      "uvicorn[standard]",
      "-e .",
      "-e ../shared",
      "tool @ git+https://example.com/tool",
      "./wheels/local.whl",
      "what is this",
      "-r missing.txt",
    ].join("\n"),
    "requirements-gpu.txt": "torch==2.7.1\n-r requirements.txt\n",
    "constraints/requirements-limits.txt": "pillow<11\n",
    "requirements-dev.txt": "pytest\n",
    "setup.py": "from setuptools import setup\nsetup(install_requires=['filterpy'])\n",
  });
  const { list } = await projectNeeds(root);
  assert.deepEqual(list!.files, ["requirements.txt"]);
  assert.deepEqual(names(list!.packages), ["torch:1", "flask:5", "numpy:6", "uvicorn:8"]);
  assert.deepEqual(names(list!.constraints), ["pillow:1"]);
  assert.deepEqual(
    list!.elsewhere.map((item) => item.text),
    ["../shared", "git+https://example.com/tool", "./wheels/local.whl"],
  );
  assert.deepEqual(
    list!.unread.map((item) => item.text),
    ["what is this", "-r missing.txt"],
  );
});

test("falls back to pyproject.toml, then to setup files", async () => {
  await write({
    "setup.py":
      "from setuptools import setup\nsetup(name='a', install_requires=[\n  'gxipy',\n  'opencv-python'])\n",
    "setup.cfg": "[metadata]\nname = a\n[options]\ninstall_requires =\n    filterpy\n    numpy>=1.20\n",
    "tests/setup.py": "from setuptools import setup\nsetup(install_requires=['mock'])\n",
  });
  let { list } = await projectNeeds(root);
  assert.deepEqual(list!.files, ["setup.cfg", "setup.py"]);
  assert.deepEqual(names(list!.packages), ["filterpy:5", "numpy:6", "gxipy:3", "opencv-python:4"]);
  await write({
    "pyproject.toml":
      '[build-system]\nrequires = ["setuptools"]\n[project]\nname = "a"\ndependencies = [\n  "rich>=13",\n]\n',
  });
  ({ list } = await projectNeeds(root));
  assert.deepEqual([list!.files, names(list!.packages)], [["pyproject.toml"], ["rich:6"]]);
});

test("reports a missing list and where each package is imported", async () => {
  await write({
    "count.py":
      "import cv2\nimport os\nfrom google.protobuf import message\ntry:\n    import cupy\nexcept ImportError:\n    cupy = None\n",
    "app/main.py":
      "from typing import TYPE_CHECKING\nfrom helpers import tool\nfrom . import view\nif TYPE_CHECKING:\n    import pandas\nelse:\n    import yaml\ndef late():\n    import cupy.linalg, cv2\n",
    "app/helpers/tool.py": "import app.main\n",
    "tests/test_count.py": "import pytest\n",
    "setup_env.py": "import torch\n",
    "data/table.py": "x = '" + "0".repeat(300 * 1024) + "'\n",
  });
  const { list, imports, skipped } = await projectNeeds(root);
  assert.equal(list, undefined);
  assert.deepEqual(skipped, ["data/table.py"]);
  assert.deepEqual(imports.map((i) => [i.module, i.path + ":" + i.line, i.optional]).sort(), [
    ["cupy", "count.py:5", true],
    ["cupy.linalg", "app/main.py:9", false],
    ["cv2", "app/main.py:9", false],
    ["google.protobuf", "count.py:3", false],
    ["pandas", "app/main.py:5", true],
    ["torch", "setup_env.py:1", false],
    ["yaml", "app/main.py:7", false],
  ]);
});

test("finds the list outside of the deployed files, and reads only deployed code", async () => {
  await write({
    "requirements.txt": "numpy\n",
    "helpers.py": "import scipy\n",
    "src/main.py": "import helpers\nimport cv2\n",
    "tools/train.py": "import wandb\n",
    "tools/lib.so": elf(62),
  });
  const { list, imports, native } = await projectNeeds(root, { groups: { source: { include: ["src/**"] } } });
  assert.deepEqual([list!.files, names(list!.packages)], [["requirements.txt"], ["numpy:1"]]);
  // helpers.py belongs to the project, so it is no package that somebody forgot.
  assert.deepEqual(
    imports.map((item) => item.module),
    ["cv2"],
  );
  assert.deepEqual(native.binaries, []);
});

test("recognizes compiled files by their header", async () => {
  const member = (name: string, data: Buffer) =>
    Buffer.concat([Buffer.from(name.padEnd(48) + String(data.length).padEnd(10) + "`\n", "latin1"), data]);
  await write({
    "lib/librangefinder.so.2": elf(62),
    "lib/libok.so": elf(183),
    "lib/libstatic.a": Buffer.concat([
      Buffer.from("!<arch>\n"),
      member("/", Buffer.alloc(4)),
      member("a.o/", elf(62)),
    ]),
    "bin/tool": elf(62),
    "bin/script": "#!/bin/sh\n" + "echo hello\n".repeat(10),
    "lib/fake.so": "not a library",
    "weight/best.engine": "x",
    "weight/best.pt": "x",
    "weight/other.engine": "x",
  });
  const { native, models } = await projectNeeds(root);
  assert.deepEqual(native.binaries, [
    { path: "bin/tool", machine: "x86-64" },
    { path: "lib/libok.so", machine: "arm64" },
    { path: "lib/librangefinder.so.2", machine: "x86-64" },
    { path: "lib/libstatic.a", machine: "x86-64" },
  ]);
  assert.deepEqual(models, [
    { path: "weight/best.engine", format: "tensorrt", from: "weight/best.pt" },
    { path: "weight/best.pt", format: "pytorch" },
    { path: "weight/other.engine", format: "tensorrt" },
  ]);
  assert.equal(await binaryMachine(join(root, "missing")), undefined);
  assert.equal(await binaryMachine(root), undefined);
  // System development packages commonly link libfoo.so to the current ABI.
  const link = join(root, "lib/liblinked.so");
  await symlink("libok.so", link);
  assert.equal(await binaryMachine(link), "arm64");
  assert.equal(await binaryMachine(link, { noFollow: true }), undefined);
});

test("finds x86 instructions, but not behind a check of the processor", () => {
  const lines = (...text: string[]) => x86Lines(text.join("\n"));
  assert.deepEqual(lines("#include <immintrin.h>", "__m256 a = _mm256_setzero_ps();", "int b;"), [1, 2]);
  assert.deepEqual(lines("// _mm_add_ps(", "/* __m128", " __m128 */", "int _mm;"), []);
  assert.deepEqual(lines("#ifdef __AVX2__", "#include <immintrin.h>", "#else", "__m128 x;", "#endif"), [4]);
  assert.deepEqual(
    lines("#if defined(__aarch64__)", "#include <arm_neon.h>", "#else", "__m128 x;", "#endif"),
    [],
  );
  assert.deepEqual(lines("#ifndef __ARM_NEON", "__m128 x;", "#else", "__m128 y;", "#endif"), [4]);
  assert.deepEqual(
    lines("#if !defined(__SSE2__)", "__m128 x;", "#elif FOO", "__m128 y;", "#endif", "__m128 z;"),
    [2, 4, 6],
  );
  assert.deepEqual(lines('#include "sse2neon.h"', "__m128 x;"), []);
});

test("reads the libraries that CMake looks for", () => {
  const { libraries, instructions, mentions } = cmakeLibraries(
    new Map([
      [
        "CMakeLists.txt",
        [
          "cmake_minimum_required(VERSION 3.16)",
          "find_package(OpenCV 4 REQUIRED COMPONENTS core) # find_package(Old)",
          "find_package(Eigen3)",
          "find_package(Own REQUIRED)",
          "find_package(${NAME} REQUIRED)",
          "pkg_check_modules(USB REQUIRED",
          "  IMPORTED_TARGET libusb-1.0>=1.0.20)",
          'set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -O3 -mavx2")',
          "add_library(core STATIC a.cpp)",
          "target_link_libraries(app PRIVATE core pthread Eigen3 gxiapi ${OpenCV_LIBS} Eigen3::Eigen",
          '  "${CMAKE_SOURCE_DIR}/third_party/librangefinder.so")',
        ].join("\n"),
      ],
      ["cmake/FindOwn.cmake", "find_library(OWN own)"],
      [
        "arm/CMakeLists.txt",
        'if(CMAKE_SYSTEM_PROCESSOR MATCHES "x86")\nadd_compile_options(-mavx2)\nendif()',
      ],
    ]),
  );
  assert.deepEqual(
    libraries.map((l) => [l.kind, l.name, l.required, l.line]),
    [
      ["package", "OpenCV", true, 2],
      ["package", "Eigen3", false, 3],
      ["pkgconfig", "libusb-1.0", true, 6],
      ["library", "gxiapi", true, 10],
    ],
  );
  assert.deepEqual(instructions, [{ path: "CMakeLists.txt", lines: [8] }]);
  assert.equal(mentions.get("librangefinder.so"), "CMakeLists.txt:11");
});

test("checks deployed visualization assets against the actual source SDK and keeps image imports optional", async () => {
  const sdk = fileURLToPath(new URL("../../../python/visualization/jetanvil_viz/", import.meta.url));
  const sources = (await readdir(sdk, { withFileTypes: true })).filter((x) => x.isFile()).map((x) => x.name);
  assert.deepEqual(sources.sort(), [...visualizationFiles].sort());
  const script = "import jetanvil_viz as viz\nviz.start(port=5100)\n";
  await write({ "main.py": script });
  const absent = await projectNeeds(root);
  assert.equal(absent.visualization?.missing.length, sources.length);
  assert.deepEqual(absent.imports, []);
  await cp(sdk, join(root, "jetanvil_viz"), { recursive: true });
  const full = await projectNeeds(root);
  assert.deepEqual(full.visualization?.missing, []);
  assert.deepEqual(full.imports.map((x) => [x.module, x.optional]).sort(), [
    ["cv2", true],
    ["numpy", true],
  ]);
  const partial = await projectNeeds(root, { exclude: ["jetanvil_viz/parameters.js"] });
  assert.deepEqual(partial.visualization?.missing, ["jetanvil_viz/parameters.js"]);
  await write({ "main.py": script + "import cv2\n" });
  assert.equal((await projectNeeds(root)).imports.find((x) => x.module === "cv2")?.optional, false);
});

test("does not exempt a user's own imports in a same-name module", async () => {
  await write({ "main.py": "import jetanvil_viz", "jetanvil_viz/__init__.py": "import cv2" });
  const { imports, visualization } = await projectNeeds(root);
  assert.equal(visualization, undefined);
  assert.equal(imports.find((x) => x.module === "cv2")?.optional, false);
});

test("locates an ancestor SDK for nested callers independently of port inference", async () => {
  await write({
    "app/lib/plot.py": "import jetanvil_viz as viz\ndef draw(viz): pass\nviz.start(port=get_port())",
    "app/jetanvil_viz/_wire.py": "",
    "app/jetanvil_viz/_child.py": "",
  });
  const partial = await projectNeeds(root);
  assert.ok(partial.visualization?.missing.includes("app/jetanvil_viz/__init__.py"));
  assert.ok(partial.visualization!.missing.includes("app/jetanvil_viz/parameters.js"));
  assert.ok(partial.visualization!.missing.every((name) => name.startsWith("app/jetanvil_viz/")));
});

test("a helper imports from the entry directory, even if a partial copy exists by the helper", async () => {
  await write({
    "app/main.py": "from lib import plot",
    "app/lib/plot.py": "import jetanvil_viz",
    "app/lib/jetanvil_viz/_session.py": "",
    "app/jetanvil_viz/view.js": "",
  });
  const { visualization } = await projectNeeds(
    root,
    { exclude: ["app/jetanvil_viz/view.js"] },
    { runtime: { type: "python", entry: "app/main.py" } },
  );
  const [site] = visualization!.sites!;
  assert.equal(site!.root, "app/jetanvil_viz");
  assert.deepEqual(site!.excluded, ["app/jetanvil_viz/view.js"]);
  assert.equal(site!.absent.length, visualizationFiles.length - 1);
});

test("ROS Python imports require the package next to setup.py and its page data", async () => {
  await write({
    "src/comm/setup.py": "",
    "src/comm/package.xml": "<package/>",
    "src/comm/comm/node.py": "import jetanvil_viz",
    "src/comm/jetanvil_viz/_wire.py": "",
    "src/comm/comm/jetanvil_viz/_child.py": "",
  });
  const { visualization } = await projectNeeds(root, {}, { build: { system: "colcon" } });
  assert.equal(visualization!.sites![0]!.root, "src/comm/jetanvil_viz");
  assert.equal(visualization!.sites![0]!.setup, "src/comm/setup.py");
  assert.ok(visualization!.missing.includes("src/comm/jetanvil_viz/index.html"));
});

test("literal SDK directories use local files or device selection according to the build host", async () => {
  const cpp = fileURLToPath(new URL("../../../cpp/visualization/", import.meta.url));
  await write({
    "src/CMakeLists.txt": [
      "# add_subdirectory(ignored/jetanvil_viz)",
      "#[[\nadd_subdirectory(unused/jetanvil_viz)\n]]",
      'add_subdirectory("../jetanvil_viz")',
      'add_subdirectory("${SDK}/jetanvil_viz")',
      'ADD_SUBDIRECTORY(\n  "${CMAKE_CURRENT_SOURCE_DIR}/vendor/jetanvil_viz" build EXCLUDE_FROM_ALL)',
      "add_subdirectory(jetanvil_viz)",
      "add_subdirectory(third_party/jetanvil_viz optional)",
    ].join("\n"),
  });
  await cp(cpp, join(root, "src/vendor/jetanvil_viz"), { recursive: true });
  const selection = { exclude: ["src/vendor/**"] };
  const check = async (location: "local" | "target") =>
    (await projectNeeds(root, selection, { build: { system: "cmake", location, source: "src" } }))
      .visualization!.sites!;
  const local = await check("local");
  assert.deepEqual(
    local.map((s) => s.root),
    ["src/vendor/jetanvil_viz", "src/jetanvil_viz", "src/third_party/jetanvil_viz"],
  );
  assert.deepEqual(local[0]!.absent, []);
  assert.equal(local[0]!.excluded.length, cppVisualizationFiles.length);
  const standalone = await projectNeeds(root, selection);
  assert.deepEqual(standalone.visualization!.sites![0]!.excluded, []);
  assert.equal(local[1]!.absent.length, cppVisualizationFiles.length);
  const target = await check("target");
  assert.deepEqual(target[0]!.excluded, local[0]!.excluded);
  assert.equal(target[0]!.excluded.length, cppVisualizationFiles.length);
  assert.ok(target[0]!.excluded.includes("src/vendor/jetanvil_viz/src/invitations.cpp"));
});

test("checks the C++ source list against the distribution directory", async () => {
  const sdk = fileURLToPath(new URL("../../../cpp/visualization/", import.meta.url));
  const paths = (await readdir(sdk, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && !e.name.endsWith(".md"))
    .map((e) => join(e.parentPath, e.name).slice(sdk.length));
  assert.deepEqual(paths.sort(), [...cppVisualizationFiles].sort());
});

test("reports the actual deployment groups and other complete Python copies", async () => {
  await write({ "scripts/run.py": "import jetanvil_viz", "src/app.py": "import jetanvil_viz" });
  const sdk = fileURLToPath(new URL("../../../python/visualization/jetanvil_viz/", import.meta.url));
  await cp(sdk, join(root, "jetanvil_viz"), { recursive: true });
  const files: Parameters<typeof projectNeeds>[1] = {
    groups: { source: { include: ["scripts/**", "src/**"] }, sdk: { include: ["jetanvil_viz/**"] } },
  };
  const direct = await projectNeeds(root, files, { runtime: { type: "python", entry: "scripts/run.py" } });
  assert.equal(direct.visualization?.sites?.[0]?.otherCopy, "jetanvil_viz");
  const outcome = await projectNeeds(root, files, {
    deployment: { groups: ["source"] },
    runtime: { type: "python", entry: "main.py" },
  });
  assert.deepEqual(outcome.visualization?.sites?.[0]?.absent, []);
  assert.equal(outcome.visualization?.sites?.[0]?.excluded.length, visualizationFiles.length);
});

test("reviews ROS package data even with all files next to setup.py", async () => {
  await write({
    "src/comm/comm/node.py": "import jetanvil_viz",
    "src/comm/setup.py": "setup(packages=['comm']) # jetanvil_viz package_data",
    "src/comm/package.xml": "<package/>",
  });
  const sdk = fileURLToPath(new URL("../../../python/visualization/jetanvil_viz/", import.meta.url));
  await cp(sdk, join(root, "src/comm/jetanvil_viz"), { recursive: true });
  const site = async () => (await projectNeeds(root)).visualization?.sites?.[0];
  assert.equal((await site())?.reviewSetup, true);
  await write({
    "src/comm/setup.py":
      "setup(packages=['comm','jetanvil_viz'],package_data={'jetanvil_viz':['*.js','*.css','*.html']})",
  });
  assert.equal((await site())?.reviewSetup, undefined);
});

test("suggests CMake application folders inside a ROS workspace and in plain projects", async () => {
  await write({
    "src/vision/CMakeLists.txt": "project(vision)\nADD_EXECUTABLE ( camera main.cpp )",
    "src/vision/package.xml": "<package/>",
    "src/auto/CMakeLists.txt": "ament_auto_add_executable(app main.cpp)",
    "src/plugin/CMakeLists.txt": "rclcpp_components_register_node(node PLUGIN Node EXECUTABLE demo)",
    "src/other/CMakeLists.txt": 'rclcpp_components_register_nodes(lib "Node")',
    "src/utility/CMakeLists.txt": "add_library(lib lib.cpp)\n#[[\nadd_executable(ignore x.cpp)\n]]",
    "cpp/CMakeLists.txt": "add_executable(app app.cpp)",
    "cpp/jetanvil_viz/CMakeLists.txt": "add_executable(tool test.cpp)",
    "tests/CMakeLists.txt": "add_executable(unit test.cpp)",
  });
  const expected = ["cpp", "src/auto", "src/other", "src/plugin", "src/vision"].map(
    (dir) => dir + "/CMakeLists.txt",
  );
  assert.deepEqual((await projectNeeds(root)).cmakeEntries, expected);
  assert.deepEqual((await projectNeeds(root, {}, { build: { system: "colcon" } })).cmakeEntries, expected);
});
