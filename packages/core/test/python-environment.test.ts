import { expect, it } from "vitest";
import {
  analyzeDependencies,
  isolationPlan,
  namesPython,
  planPythonEnvironment,
  type EnvironmentRequest,
} from "../src/index.ts";
const req = (
  version: string,
  projectId = "first",
  mode: "system" | "isolated" | "system-site" = "isolated",
): EnvironmentRequest => ({
  projectId,
  environment: "dev",
  settings: {
    dependencies: { run: [{ kind: "python", name: "Demo_pkg", version }] },
    isolation: { python: { mode } },
  },
});
it("collects a stable Python-only plan from the effective environment", () => {
  const input = req(">= 1.1, <2");
  input.settings.dependencies!.build = [
    { kind: "python", name: "Demo.pkg", version: "<2" },
    { kind: "apt", name: "python3" },
  ];
  input.settings.dependencies!.deploy = [{ kind: "python", name: "abc" }];
  input.settings.dependencies!.verify = [{ kind: "ros2", name: "rclpy" }];
  expect(planPythonEnvironment(input)).toEqual({
    mode: "isolated",
    requirements: ["abc", "demo-pkg<2,>=1.1"],
  });
});
it("plans an environment of its own kind for the Python nodes of ROS 2", () => {
  const plan = (mode?: "auto" | "isolated" | "system-site" | "system", node?: boolean, name = "pyserial") => {
    const request = req("==1");
    request.settings.runtime = { type: "ros2", entry: "reader/read" };
    request.settings.dependencies = { run: [{ kind: "python", name }] };
    request.settings.isolation = mode && { python: { mode } };
    request.node = node;
    // A Registry lock records the general policy, which has not changed.
    expect(isolationPlan(request.settings).python).toBe(mode && mode !== "auto" ? mode : "isolated");
    return planPythonEnvironment(request).mode;
  };
  expect([plan(undefined, true), plan("auto", true), plan("system-site", true)]).toEqual([
    "ros2",
    "ros2",
    "ros2",
  ]);
  // A project can close it. A native program never asks for it.
  expect([plan("isolated", true), plan("system", true), plan(), plan("auto", false)]).toEqual([
    "isolated",
    "system",
    "isolated",
    "isolated",
  ]);
  // Every ROS 2 package asks for setuptools. Nothing has to be installed for that.
  expect([plan("auto", true, "Setuptools"), plan("system-site", true, "wheel")]).toEqual([
    "isolated",
    "system-site",
  ]);
  const script = req("==1");
  script.settings = {
    ...script.settings,
    isolation: {},
    runtime: { type: "python", entry: "a.py", ros2: {} },
  };
  expect(planPythonEnvironment({ ...script, node: true }).mode).toBe("isolated");
});
it("reviews the packages of a node like those of every program that sees the system", () => {
  const node = (mode?: "system-site", projectId = "first", version = ">=2"): EnvironmentRequest => ({
    ...req(version, projectId),
    settings: {
      ...req(version).settings,
      isolation: mode && { python: { mode } },
      runtime: { type: "ros2", entry: "reader/read" },
    },
    node: true,
  });
  const other = req("<2", "second");
  for (const mode of [undefined, "system-site"] as const) {
    expect(analyzeDependencies([node(mode), other])[0]?.status).toBe("Needs review");
    expect(analyzeDependencies([node(mode)])[0]?.status).toBe("Needs review");
  }
  const native = { ...node(), node: false };
  expect(analyzeDependencies([native, other])[0]?.status).toBe("Isolated");
  expect(analyzeDependencies([native])[0]?.status).toBe("Unresolved");
});
it("recognizes a Python program by a first line without options", () => {
  for (const line of [
    "#!/usr/bin/python3",
    "#!/usr/bin/env python3",
    "#! /usr/bin/python3.12",
    "#!/opt/x/bin/python",
  ])
    for (const end of ["", "\n", "\r\n", " \nimport sys\n"]) expect(namesPython(line + end), line).toBe(true);
  // Only the first 128 bytes are known. A line that fills them can go on with options.
  const long = (length: number) => "#!/" + "x".repeat(length - 11) + "/python3";
  expect([namesPython(long(127)), namesPython(long(127) + "\n"), namesPython(long(128))]).toEqual([
    true,
    true,
    false,
  ]);
  for (const text of [
    "",
    "import sys\n",
    "#!/bin/sh\n",
    "#!/usr/bin/python3 -I\n",
    "#!/usr/bin/env -S python3 -u\n",
    "#!/usr/bin/env python2\n",
    "#!/usr/bin/python3-config\n",
    "#!python3\n",
    "#!\n/usr/bin/python3\n",
    " #!/usr/bin/python3\n",
    "\x7fELF/usr/bin/python3\n",
  ])
    expect(namesPython(text), JSON.stringify(text)).toBe(false);
});
it("allows disjoint isolated pins and blocks conflicts in the same environment or device", () => {
  const a = req("==1"),
    b = req("==2", "second");
  expect(planPythonEnvironment(a, analyzeDependencies([a, b])).blocked).toBeUndefined();
  a.settings.dependencies!.verify = [{ kind: "python", name: "demo-pkg", version: ">=2" }];
  const workspace = analyzeDependencies([a, b]);
  expect(planPythonEnvironment(a, workspace).blocked).toMatch(/Incompatible/);
  expect(planPythonEnvironment(b, workspace).blocked).toBeUndefined();
  const shared = [req("==1", "a", "system"), req("==2", "b", "system")];
  expect(planPythonEnvironment(shared[0]!, analyzeDependencies(shared)).blocked).toMatch(/Shared/);
});
it("normalizes frozen input and refuses inconsistent targets or unsupported interpreters", () => {
  const a = req("==1"),
    b = req("==2", "second");
  a.settings.target = { architecture: "arm64" };
  b.settings.target = { architecture: "amd64" };
  expect(planPythonEnvironment(a, analyzeDependencies([a, b])).blocked).toMatch(/platform/);
  a.settings.lock = { mode: "frozen" };
  expect(planPythonEnvironment(a)).toEqual({ mode: "isolated", requirements: ["demo-pkg==1"] });
  delete a.settings.lock;
  a.settings.isolation!.python!.interpreter = "/other/python";
  expect(planPythonEnvironment(a).blocked).toMatch(/interpreter/);
});
it.each(["~=1.0", "==1.*", "!=1", "==1,", "==1 --pre", "== 1 2", ">=2; python_version", "@ https://host"])(
  "rejects an unsupported requirement %s",
  (v) => {
    expect(planPythonEnvironment(req(v)).blocked).toMatch(/Unsupported/);
  },
);
it.each(["-r", "file:///pkg", "pkg[foo]", "name...", "other @ file"])(
  "rejects an unsafe distribution %s",
  (name) => {
    const item = req("==1");
    item.settings.dependencies!.run![0]!.name = name;
    expect(planPythonEnvironment(item).blocked).toMatch(/Invalid/);
  },
);
