import { describe, expect, it } from "vitest";
import type { Fit } from "@jetanvil/discovery/fit";
import {
  checkView,
  deviceChanges,
  deviceDependencies,
  fileSize,
  listDraft,
  pin,
  pythonDetail,
  sameDependencies,
  type CheckContext,
} from "../src/check-view.ts";

export const fit: Fit = {
  device: { python: "3.12.3", machine: "aarch64", jetpack: "7.2.2", cuda: "13.2" },
  list: ["setup.py"],
  omitted: [
    { name: "torch", version: "2.7.1+cu128", module: "torch", path: "detector.py", line: 6 },
    { name: "opencv-python", version: "4.10.0.84", module: "cv2", path: "camera.py", line: 5 },
  ],
  unknown: [],
  sdks: [
    {
      name: "gxipy",
      module: "gxipy",
      at: { path: "camera.py", line: 1 },
      here: "2.0.2412.9191",
      library: { file: "/usr/lib/libgxiapi.so", machine: "x86-64" },
      status: "missing",
      error: "No module named 'gxipy'",
    },
  ],
  packages: [
    { name: "numpy", here: "1.26.4", there: "1.26.4" },
    { name: "filterpy", here: "1.4.5", there: "2.0.0", why: { kind: "source", version: "1.4.5" } },
  ],
  extras: [],
  count: 2,
  downloadBytes: 14_100_000,
  elsewhere: [],
  unread: [],
  libraries: [],
  binaries: [],
  instructions: [],
  models: [{ path: "weight/best.engine", format: "tensorrt", from: "weight/best.pt" }],
  ros: {
    names: ["rclpy"],
    at: { path: "node.py", line: 1 },
    here: [],
    there: [],
    own: [],
    lacks: {},
    python: [],
  },
  skipped: [],
};
const context: CheckContext = {
  host: "orin-nano",
  project: "Autoaim_2026",
  python: "autoaim",
  settings: {},
  dismissed: [],
};
const show = (change: Partial<Fit> = {}, more: Partial<CheckContext> = {}) =>
  checkView({ ...fit, ...change }, { ...context, ...more });
const titles = (view: ReturnType<typeof show>) =>
  view.items.map((item) => (item.done ? "✓ " : "") + item.title);

it("says what is missing, where it is used and what a person has to do", () => {
  const view = show();
  expect(view.facts).toEqual(["JetPack 7.2.2", "Python 3.12", "CUDA 13.2"]);
  expect(titles(view)).toEqual([
    "Your code uses 2 packages that setup.py does not list",
    "gxipy has to be installed by hand",
    "1 TensorRT engine only fits the kind of GPU that made it",
  ]);
  const [omitted, sdk, engine] = view.items;
  expect(omitted!.rows).toEqual([
    { name: "torch", at: "detector.py:6", note: "2.7.1+cu128 on this computer" },
    { name: "opencv-python", at: "camera.py:5", note: "import cv2 · 4.10.0.84 on this computer" },
  ]);
  expect(omitted!.actions!.map((a) => a.label)).toEqual(["Create requirements.txt…", "They Are Not Needed"]);
  expect(sdk!.text).toContain(
    "uses libgxiapi.so, which is compiled for x86-64 and comes from no system package.",
  );
  expect(sdk!.steps!.map((s) => s.text + " " + s.actions.map((a) => a.label).join(" / "))).toEqual([
    "Download the version for ARM64. Open Download Page / Change Address…",
    "Install it on orin-nano. Open Remote Terminal",
    'Let JetAnvil try "import gxipy" there. Check Again',
  ]);
  // The first look is no failed attempt of the user.
  expect(sdk!.tried).toBeUndefined();
  expect(show({}, { tried: true }).items[1]!.tried).toBe("No module named 'gxipy'");
  expect(engine!.rows).toEqual([{ name: "best.engine", note: "from best.pt" }]);
  expect(view.packages).toEqual([
    { name: "numpy", here: "1.26.4", there: "1.26.4", tone: "ok", state: "Same version" },
    {
      name: "filterpy",
      here: "1.4.5",
      there: "2.0.0",
      tone: "warning",
      state: "New major version",
      why: "Only the source of 1.4.5 is published",
    },
  ]);
  expect(view.download).toEqual({ count: 2, size: "14 MB" });
  expect(view.saved).toBe(false);
});

it("changes its words for a project without a list and for one with requirements.txt", () => {
  const view = show({ list: undefined, sdks: [], models: [], packages: [], count: 0 });
  expect(view.items[0]).toMatchObject({
    title: "Autoaim_2026 has no dependency list",
    text: "The code imports 2 packages. JetAnvil can write the list from autoaim, with the names and versions that work here.",
    actions: [{ action: "list", label: "Create requirements.txt…" }],
  });
  expect(view.list).toBeUndefined();
  const [item] = show({ list: ["app/requirements.txt"], omitted: fit.omitted.slice(0, 1) }).items;
  expect(item!.title).toBe("Your code uses 1 package that requirements.txt does not list");
  expect(item!.actions!.map((a) => a.label)).toEqual(["Add to requirements.txt…", "It Is Not Needed"]);
  expect(show({}, { draft: "list" }).items[0]!.actions!.map((a) => a.action)).toEqual([
    "saveList",
    "discard",
  ]);
});

it("asks for another Python only when one of them can help", () => {
  const unknown = [
    { module: "ultralytics", path: "detector.py", line: 7 },
    { module: "serial", path: "gimbal.py", line: 2, others: ["lab", "base"] },
  ];
  const help = show({ unknown });
  expect(titles(help)[0]).toBe("autoaim does not have 2 modules that the code imports");
  expect(help.items[0]).toMatchObject({
    text: "lab and base have some of them. Choose the Python that runs this project, or add the package to the list yourself.",
    rows: [
      { name: "ultralytics", at: "detector.py:7" },
      { name: "serial", at: "gimbal.py:2", note: "in lab and base" },
    ],
    actions: [{ label: "Choose Another Python…" }, { label: "Not Needed" }],
  });
  // Otherwise the list comes first, and then the user adds the package there.
  const none = show({ unknown: unknown.slice(0, 1) });
  expect(titles(none).slice(0, 2)).toEqual([
    "Your code uses 2 packages that setup.py does not list",
    "autoaim does not have 1 module that the code imports",
  ]);
  expect(none.items[1]).toMatchObject({
    text: "No Python on this computer has it. Add the package behind it to setup.py. JetAnvil does not guess its name.",
    actions: [{ action: "openList", label: "Open setup.py" }, { action: "leaveOut" }],
  });
  const bare = show({ unknown: unknown.slice(0, 1), list: undefined, omitted: [] });
  expect(bare.items[0]).toMatchObject({
    text: "No Python on this computer has it. If the program needs it, write a requirements.txt with the package. JetAnvil does not guess its name.",
    actions: [{ action: "leaveOut", label: "Not Needed" }],
  });
});

it("shows what the device has by itself instead of asking for a list", () => {
  const omitted = [
    { ...fit.omitted[1]!, present: { version: "4.6.0" } },
    {
      name: "numpy",
      version: "1.26.4",
      module: "numpy",
      path: "a.py",
      line: 2,
      present: { version: "1.26" },
    },
    { name: "tool", module: "tool", path: "a.py", line: 3, present: {} },
  ];
  const none = { list: undefined, packages: [], sdks: [], models: [], count: 0 };
  const view = show({ ...none, omitted });
  expect([view.items, view.saved]).toEqual([[], true]);
  expect(view.present).toEqual([
    { name: "opencv-python", here: "4.10.0.84", there: "4.6.0", tone: "info", state: "Other version" },
    { name: "numpy", here: "1.26.4", there: "1.26", tone: "ok", state: "Same version" },
    { name: "tool", there: "Installed", tone: "info", state: "Unknown version" },
  ]);
  // One missing package needs an environment, and that one needs them all.
  const mixed = show({ ...none, omitted: [omitted[0]!, fit.omitted[0]!] });
  expect(mixed.present).toBeUndefined();
  expect(mixed.items[0]!.rows!.map((row) => row.note)).toEqual([
    "import cv2 · 4.10.0.84 on this computer · 4.6.0 on orin-nano",
    "2.7.1+cu128 on this computer",
  ]);
});

describe("ROS 2", () => {
  const at = { path: "node.py", line: 4 };
  const ros = {
    names: ["rclpy"],
    at,
    required: true as const,
    here: ["humble"],
    there: ["jazzy"],
    own: [],
    lacks: { jazzy: [] },
    python: [],
  };
  const none = { omitted: [], packages: [], sdks: [], models: [], count: 0 };
  const changes = (change: Partial<Fit>, settings: CheckContext["settings"] = {}, dismissed: string[] = []) =>
    deviceChanges({ ...fit, ...none, ...change }, { settings, dismissed });

  it("switches to the distribution of the device", () => {
    const view = show({ ...none, ros });
    expect(view.items).toEqual([
      {
        id: "ros",
        tone: "ok",
        done: true,
        title: "orin-nano has ROS 2 jazzy",
        text: "This computer has humble. On orin-nano the project uses jazzy.",
      },
    ]);
    expect(view.saved).toBe(false);
    expect(changes({ ros })).toEqual([[["target", "rosDistribution"], "jazzy"]]);
    const runtime = { type: "python" as const, entry: "node.py" };
    expect(changes({ ros }, { runtime })).toEqual([
      [["target", "rosDistribution"], "jazzy"],
      [["runtime", "ros2"], {}],
    ]);
    const saved = { runtime: { ...runtime, ros2: {} }, target: { rosDistribution: "jazzy" } };
    expect(changes({ ros }, saved)).toEqual([]);
    expect(show({ ...none, ros }, { settings: saved }).saved).toBe(true);
    // The device has the wanted one among others. "rolling" is no release.
    expect(changes({ ros: { ...ros, there: ["humble", "jazzy"] } })).toEqual([]);
    expect(changes({ ros: { ...ros, there: ["jazzy", "rolling"] } })).toEqual([
      [["target", "rosDistribution"], "jazzy"],
    ]);
    // A project that can do without it is left alone.
    expect(changes({ ros: { ...ros, required: undefined } })).toEqual([]);
    expect(show({ ...none, ros: { ...ros, required: undefined } }).items).toEqual([]);
  });

  it("says when the device has none", () => {
    const bare = { ...ros, there: [] };
    const view = show({ ...none, ros: bare });
    expect(view.items).toMatchObject([
      {
        id: "ros",
        tone: "warning",
        title: "orin-nano has no ROS 2",
        text: "The program stops when it loads rclpy. Save the result first. Then Device → ROS 2 can install Jazzy.",
        rows: [{ name: "import rclpy", at: "node.py:4" }],
      },
    ]);
    // Nothing starts without it, so the runtime stays as it is.
    const runtime = { type: "python" as const, entry: "node.py" };
    expect(changes({ ros: bare }, { runtime })).toEqual([[["target", "rosDistribution"], "jazzy"]]);
    expect(changes({ ros: bare }, {}, ["ros"])).toEqual([]);
    const older = { ...fit.device, python: "3.10.12" };
    expect(show({ ...none, ros: bare, device: older }).items[0]!.text).toContain(
      "Install humble in /opt/ros/humble.",
    );
  });

  it("names modules that the distribution of the device lacks", () => {
    const lacks = {
      humble: [],
      jazzy: [
        { name: "sensor_msgs", path: "camera.py", line: 3 },
        { name: "cv_bridge", path: "camera.py", line: 4 },
      ],
    };
    const view = show({ ...none, ros: { ...ros, lacks } });
    expect(view.items[1]).toMatchObject({
      id: "ros:packages",
      tone: "warning",
      title: "ROS 2 jazzy on orin-nano lacks 2 modules that the program needs",
      text: "Many distributions are installed in parts. Install the missing ones there, for example ros-jazzy-sensor-msgs with apt.",
      rows: [
        { name: "sensor_msgs", at: "camera.py:3" },
        { name: "cv_bridge", at: "camera.py:4" },
      ],
    });
    expect(show({ ...none, ros: { ...ros, lacks, here: [] } }).items[1]!.text).toContain(
      "A package of your own has to be built there.",
    );
    const yaml = { jazzy: [{ name: "yaml", path: "node.py", line: 1 }] };
    expect(show({ ...none, ros: { ...ros, lacks: yaml } }).items[1]!.text).toContain(
      "for example python3-yaml with apt.",
    );
    // The project asks for another distribution, which has them all.
    const both = { ...ros, lacks, there: ["humble", "jazzy"] };
    expect(titles(show({ ...none, ros: both }))).toEqual(["✓ orin-nano has ROS 2 humble"]);
  });

  it("explains packages that only ROS 2 needs", () => {
    const packages = [
      { name: "pyyaml", here: "6.0.1", there: "6.0.1" },
      { name: "numpy", there: "2.6.0" },
      { name: "flask", here: "3.1", there: "3.1" },
    ];
    const view = show({ ...none, packages, count: 3, ros: { ...ros, python: ["pyyaml", "numpy"] } });
    expect(view.packages.map((row) => [row.name, row.state, row.why])).toEqual([
      ["pyyaml", "Same version", "ROS 2 needs it"],
      ["numpy", "Newest version", "ROS 2 needs it"],
      ["flask", "Same version", undefined],
    ]);
  });

  it("asks for packages that somebody has to build, unless a provider does", () => {
    const own = [{ name: "interface", path: "node.py", line: 5, folder: "/home/me/comm/src/interface" }];
    const view = show({ ...none, ros: { ...ros, own } }, { home: "/home/me" });
    expect(titles(view)).toEqual([
      "✓ orin-nano has ROS 2 jazzy",
      "interface is not part of ROS 2, so it has to be built on orin-nano",
    ]);
    expect(view.items[1]).toMatchObject({
      id: "ros:interface",
      rows: [{ name: "import interface", at: "node.py:5" }],
      actions: [{ action: "rosGuide" }, { action: "leaveOut", label: "Continue without It" }],
    });
    expect(view.items[1]!.text).toMatch(/^Its source is in ~\/comm\/src\/interface\. Import the folder/);
    for (const settings of [
      { runtime: { ros2: { provider: "comm" } } },
      { build: { system: "colcon" as const } },
    ])
      expect(show({ ...none, ros: { ...ros, own } }, { settings }).items).toHaveLength(1);
  });
});

it("lets the user set items aside and take them back", () => {
  const view = show({}, { dismissed: ["omitted", "sdk:gxipy", "engines"] });
  expect(titles(view)).toEqual([
    "✓ Your code uses 2 packages that setup.py does not list",
    "✓ gxipy is skipped",
    "✓ 1 TensorRT engine only fits the kind of GPU that made it",
  ]);
  expect(
    view.items.every((item) => item.actions!.length === 1 && item.actions![0]!.action === "restore"),
  ).toBe(true);
  expect(view.items[1]!.text).toBe("The program stops at camera.py:1 when it loads this module.");
  expect(view.items[0]!.text).toBe("You set this aside: torch, opencv-python.");
  // The next check leaves the package out. The way back has to stay.
  expect(show({ omitted: [], sdks: [], models: [] }, { dismissed: ["package:closed"] }).items).toMatchObject([
    { id: "package:closed", done: true, title: "closed is left out", actions: [{ action: "restore" }] },
  ]);
  // An SDK that works needs no choice any more.
  const sdks = [{ ...fit.sdks[0]!, status: "ready" as const, there: "2.0.2412" }];
  expect(titles(show({ sdks }, { dismissed: ["sdk:gxipy"] }))[1]).toBe("✓ gxipy 2.0.2412 works on orin-nano");
  const failed = [{ ...fit.sdks[0]!, status: "failed" as const, error: "OSError: libgxiapi.so" }];
  expect(show({ sdks: failed }).items[1]).toMatchObject({
    title: "gxipy is on orin-nano, but it does not load",
    tried: "OSError: libgxiapi.so",
  });
});

it("explains packages that change or that the device cannot have", () => {
  const packages: Fit["packages"] = [
    { name: "torch", here: "2.7.1+cu128", there: "2.16.0", why: { kind: "gpu", version: "2.7.1" } },
    {
      name: "torchvision",
      here: "0.22.1",
      there: "0.29.2",
      why: { kind: "needs", name: "torch", version: "2.16.0" },
    },
    { name: "onnx", here: "1.17.0", there: "1.18.0", why: { kind: "platform", version: "1.17.0" } },
    {
      name: "opencv-python",
      here: "4.10.0",
      there: "4.10.0.84",
      why: { kind: "unpublished", version: "4.10.0" },
    },
    { name: "rich", there: "13.9" },
    { name: "gpu", here: "1.0", there: "1.0", why: { kind: "cpu" } },
    { name: "closed", here: "1.0", why: { kind: "platform", version: "1.0" } },
    { name: "source", here: "1.0", why: { kind: "source", version: "1.0" } },
  ];
  const view = show({ packages, omitted: [], sdks: [], models: [], conflict: "a 1 needs b <2, not 3." });
  expect(view.packages.map((row) => [row.name, row.tone, row.state, row.why])).toEqual([
    ["torch", "info", "Other version", "2.7.1 for ARM64 has no GPU support"],
    ["torchvision", "info", "Other version", "torch 2.16.0 needs it"],
    ["onnx", "info", "Other version", "1.17.0 has no package for Python 3.12 on ARM64"],
    ["opencv-python", "info", "Other version", "PyPI has no 4.10.0"],
    ["rich", "info", "Newest version", undefined],
    ["gpu", "warning", "Runs on the CPU", "PyPI has no version with GPU support for this device"],
  ]);
  expect(view.items.map((item) => item.title + " · " + item.text)).toEqual([
    "closed has no package for this device · PyPI has 1.0, but nothing for Python 3.12 on ARM64.",
    "source has no package for this device · Only the source of 1.0 is published, and JetAnvil does not build Python packages.",
    "Some packages do not fit together on this device · a 1 needs b <2, not 3.",
  ]);
});

it("groups many findings of the same kind and names compiled parts", () => {
  const binary = (i: number) => ({
    path: `lib/lib${i}.so`,
    machine: "x86-64" as const,
    at: "CMakeLists.txt:" + i,
  });
  const source = (i: number) => ({ path: `src/${i}.cpp`, lines: [i, i + 1] });
  const base = { omitted: [], sdks: [], models: [], packages: [], count: 0 };
  const few = show({ ...base, binaries: [binary(1)], instructions: [source(2)] });
  expect(titles(few)).toEqual([
    "lib1.so is compiled for x86-64",
    "2.cpp uses instructions that only x86 processors have",
  ]);
  expect(few.items[0]!.text).toContain("CMAKE_SYSTEM_PROCESSOR");
  expect(few.items.map((item) => item.actions![0]!.label)).toEqual(["Open CMakeLists.txt", "Open 2.cpp"]);
  expect(few.items[1]!.rows).toEqual([{ name: "src/2.cpp", at: "src/2.cpp:2", note: "lines 2, 3" }]);
  const many = show({ ...base, binaries: [1, 2, 3, 4].map(binary), instructions: [1, 2, 3, 4].map(source) });
  expect(titles(many)).toEqual([
    "4 files are compiled for x86",
    "4 source files use instructions that only x86 processors have",
  ]);
  expect(many.items[0]!.rows).toHaveLength(4);
});

it("compares system packages by their upstream version", () => {
  const at = { path: "CMakeLists.txt", line: 4 };
  const libraries: Fit["libraries"] = [
    {
      name: "OpenCV",
      at,
      required: true,
      package: "libopencv-dev",
      here: "4.5.4+dfsg-9ubuntu4",
      there: "4.8.0-4-g18251aa",
    },
    {
      name: "Eigen3",
      at,
      required: true,
      package: "libeigen3-dev",
      here: "3.4.0-2ubuntu2",
      there: "3.4.0-4build0.1",
      installed: true,
    },
    { name: "fmt", at, required: true, package: "libfmt-dev", here: "8.1.1+ds1-2" },
    { name: "gxiapi", at, required: true, file: "/usr/lib/libgxiapi.so", machine: "x86-64" },
    { name: "Nothing", at, required: true },
  ];
  const view = show({ libraries, omitted: [], sdks: [], models: [] });
  expect(view.libraries).toEqual([
    {
      name: "OpenCV",
      package: "libopencv-dev",
      here: "4.5.4",
      there: "4.8.0",
      tone: "info",
      state: "Other version",
    },
    {
      name: "Eigen3",
      package: "libeigen3-dev",
      here: "3.4.0",
      there: "3.4.0",
      tone: "ok",
      state: "Already installed",
    },
  ]);
  expect(titles(view)).toEqual([
    "orin-nano does not offer libfmt-dev",
    "gxiapi has to be installed by hand",
    "Nothing was not found on this computer",
  ]);
  expect(
    titles(
      show({ libraries: libraries.slice(2, 3), aptUnavailable: true, omitted: [], sdks: [], models: [] }),
    ),
  ).toEqual([]);
});

it("writes device versions and SDK steps to jetanvil.yaml and nothing else", () => {
  const settings: CheckContext["settings"] = {
    dependencies: {
      deploy: [{ kind: "apt", name: "libusb-1.0-0" }],
      run: [
        { kind: "python", name: "gxipy" },
        { kind: "python", name: "NumPy", version: ">=1.20" },
        { kind: "sdk", name: "cuda", version: "13.2" },
      ],
      verify: [{ kind: "python", name: "pytest" }],
    },
  };
  const packages: Fit["packages"] = [
    { name: "torch", here: "2.7.1", there: "2.16.0" },
    { name: "numpy", there: "1.26.4" },
    { name: "pytest", there: "8.0" },
    { name: "python-dateutil", there: "2.9.0.post0" },
    { name: "missing" },
  ];
  const all = { ...fit, packages, extras: [{ name: "httptools", version: "0.6.1" }] };
  const wanted = deviceDependencies(all, {
    settings,
    dismissed: [],
    pages: { gxipy: "https://example.com/sdk" },
  });
  expect(wanted).toEqual({
    deploy: [{ kind: "apt", name: "libusb-1.0-0" }],
    run: [
      { kind: "sdk", name: "gxipy", import: "gxipy", page: "https://example.com/sdk" },
      { kind: "python", name: "NumPy", version: "==1.26.4" },
      { kind: "sdk", name: "cuda", version: "13.2" },
      { kind: "python", name: "httptools", version: "==0.6.1" },
      { kind: "python", name: "python-dateutil", version: ">=2.9.0,<2.9.1" },
      { kind: "python", name: "torch", version: "==2.16.0" },
    ],
    verify: [{ kind: "python", name: "pytest" }],
  });
  expect(sameDependencies(settings.dependencies, wanted)).toBe(false);
  const saved = { dependencies: { ...wanted, run: [...wanted.run!].reverse() } };
  expect(checkView(all, { ...context, settings: saved }).saved).toBe(true);
  // A note of the user stays.
  const note = {
    dependencies: { run: [{ kind: "sdk" as const, name: "gxipy", import: "gxipy", note: "USB driver too" }] },
  };
  expect(
    deviceDependencies({ ...all, packages: [], extras: [] }, { settings: note, dismissed: [] }).run,
  ).toEqual([
    {
      kind: "sdk",
      name: "gxipy",
      import: "gxipy",
      note: "USB driver too",
      page: "https://en.daheng-imaging.com/list-58-1.html",
    },
  ]);
  expect(
    deviceDependencies({ ...all, packages: [], extras: [], sdks: [] }, { settings: {}, dismissed: [] }),
  ).toEqual({});
  expect([pin("1.2"), pin("2024.1"), pin("0.9rc1")]).toEqual(["==1.2", "==2024.1", ">=0.9,<0.10"]);
});

it("writes a list with the versions of this computer", () => {
  expect(listDraft({ ...fit, list: undefined }, "autoaim")).toBe(
    [
      '# Versions of "autoaim" on this computer',
      "filterpy==1.4.5",
      "numpy==1.26.4",
      "opencv-python==4.10.0.84",
      "torch==2.7.1",
      "# gxipy is installed by hand, see jetanvil.yaml.",
      "",
    ].join("\n"),
  );
  // Lines that exist stay as they are.
  expect(listDraft(fit, "autoaim", "# mine\nnumpy")).toBe(
    "# mine\nnumpy\ntorch==2.7.1\nopencv-python==4.10.0.84\n",
  );
  expect(listDraft(fit, "autoaim", "numpy\r\n")).toBe(
    "numpy\r\ntorch==2.7.1\r\nopencv-python==4.10.0.84\r\n",
  );
});

it("tells which Python of this computer fits", () => {
  const packages = { numpy: "1.26.4", "opencv-python": "4.10.0.84" };
  const detail = (names: string[], absent: string[], list?: string) =>
    pythonDetail({ packages, absent }, names, ["cv2", "torch", "PIL"], list);
  expect(detail(["numpy"], [], "setup.py")).toEqual({ missing: 0, detail: "Has every package of setup.py" });
  expect(detail([], [])).toEqual({ missing: 0, detail: "Has every package that the code imports" });
  // cv2 belongs to a listed package, which is counted under its own name.
  expect(detail(["opencv-python-headless", "pillow"], ["cv2", "torch", "other"], "requirements.txt")).toEqual(
    {
      missing: 3,
      detail: "Missing 3: opencv-python-headless, pillow, torch",
    },
  );
  expect(detail(["a", "b", "c", "d", "e", "f"], []).detail).toBe("Missing 6: a, b, c, d and 2 more");
});

it("prints sizes in the units of a download page", () => {
  expect([0, 999, 60_800_000, 999_600_000, 3_473_000_000, 12_000_000_000].map(fileSize)).toEqual([
    "0 B",
    "999 B",
    "61 MB",
    "1.0 GB",
    "3.5 GB",
    "12 GB",
  ]);
});

it("checks the deployed visualization folder without proposing a package installation", () => {
  const missing = ["jetanvil_viz/parameters.js"];
  const issue = show({ visualization: { missing } }).items.find((x) => x.id === "visualization");
  expect(issue?.tone).toBe("warning");
  expect(issue?.rows).toEqual([{ name: missing[0] }]);
  expect(issue?.actions).toBeUndefined();
  const ready = show({ visualization: { missing: [] } }).items.find((x) => x.id === "visualization");
  expect(ready?.text).toContain("NumPy and OpenCV");
  expect(ready?.done).toBe(true);
});

it("explains setup.py package data, local gaps and deployment exclusions separately", () => {
  const items = show({
    visualization: {
      missing: ["missing", "excluded"],
      sites: [
        {
          language: "python",
          root: "src/jetanvil_viz",
          scope: "deployment",
          setup: "src/setup.py",
          absent: [],
          excluded: ["excluded"],
        },
        { language: "cpp", root: "jetanvil_viz", scope: "local", absent: ["missing"], excluded: [] },
      ],
    },
  }).items;
  const python = items.find((x) => x.title.startsWith("Python visualization"));
  expect(python?.title).toContain("1 file not selected");
  expect(python?.actions).toContainEqual({ action: "fileSelection", label: "File Selection" });
  expect(python?.text).toContain("package_data");
  expect(python?.text).toContain("File Selection");
  expect(python?.rows?.[0]?.note).toBe("Not selected");
  const cpp = items.find((x) => x.title.startsWith("C++ visualization"));
  expect(cpp?.actions).toContainEqual({ action: "addVisualizationSdk", label: "Add Visualization SDK…" });
  expect(cpp?.text).toContain("Local builds");
  expect(cpp?.text).not.toContain("File Selection");
  expect(cpp?.rows?.[0]?.note).toBe("Missing locally");
});

it("keeps a manual path exception on the same SDK after the scan order changes", () => {
  const python = {
    language: "python" as const,
    root: "scripts/jetanvil_viz",
    scope: "deployment" as const,
    absent: ["one"],
    excluded: [],
    otherCopy: "jetanvil_viz",
  };
  const ros = {
    ...python,
    root: "src/comm/jetanvil_viz",
    setup: "src/comm/setup.py",
    absent: [],
    reviewSetup: true,
  };
  const [first] = show({ visualization: { sites: [python], missing: ["one"] } }).items;
  expect(first?.text).toContain("Another copy is in jetanvil_viz");
  expect(first?.actions).toContainEqual({ action: "leaveOut", label: "Not Needed" });
  const [other, hidden] = show(
    { visualization: { sites: [ros, python], missing: ["one"] } },
    { dismissed: [first!.id] },
  ).items;
  expect(other?.title).toContain("setup.py");
  expect(other?.tone).toBe("warning");
  expect(other?.actions).toContainEqual({ action: "openSetup", label: "Open setup.py" });
  const complete = show({ visualization: { sites: [{ ...ros, reviewSetup: false }], missing: [] } }).items[0];
  expect(complete?.tone).toBe("ok");
  expect(complete?.text).toContain("Found SDK and package_data declarations");

  expect(hidden?.actions?.[0]?.action).toBe("restore");
});
