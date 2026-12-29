import { expect, it } from "vitest";
import { analyzeDependencies, planPythonEnvironment, type EnvironmentRequest } from "../src/index.ts";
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
