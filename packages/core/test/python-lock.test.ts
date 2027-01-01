import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  checkLock,
  checkPythonLock,
  parseLock,
  parseProjectV2,
  withPythonLock,
  type PythonLockInput,
  type LockV1,
} from "../src/index.ts";
import { canonical } from "../src/registry.ts";

const id = "12345678-1234-4234-8234-123456789abc";
const other = id.slice(0, -1) + "d";
const wheel = { name: "demo-pkg", version: "1.0", sha256: "a".repeat(64) };
const helper = { name: "leaf", version: "2.0", sha256: "b".repeat(64) };
const input: PythonLockInput = {
  mode: "isolated",
  source: "wheelhouse",
  requirements: ["demo-pkg<2,>=1"],
  lock: { pythonVersion: "3.10.12", platform: "linux-aarch64", packages: [wheel, helper] },
};
const run = [{ kind: "python", name: "Demo_pkg", version: ">= 1, < 2" }];
function project(patch: object = {}) {
  return parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id, name: "demo" },
      environment: "dev",
      dependencies: { run },
      lock: { mode: "frozen" },
      ...patch,
    }),
  );
}
const request = { projectId: id, environment: "dev", settings: project().environments.get("dev")!.settings };
const initial = withPythonLock(undefined, id, "dev", input);

it("checks frozen Python-only projects without requiring a native Registry target", () => {
  const text = JSON.stringify(initial);
  expect(text).not.toMatch(/deviceId|\/home\/|installed|sshHost/);
  expect(parseLock(text)).toEqual(initial);
  expect(checkPythonLock(initial, request)).toEqual(initial.python!.dev);
  checkLock(initial, project(), "dev", initial);
  expect(initial.resolutions).toEqual({});
  expect(Object.isFrozen(initial.python!.dev!.lock.packages)).toBe(true);
  expect(Object.isFrozen(input.lock.packages)).toBe(false);
});
it("preserves other environments, produces stable bytes and supports restoring a prior entry", () => {
  const before = withPythonLock(initial, id, "release", input);
  const reverse = withPythonLock(withPythonLock(undefined, id, "release", input), id, "dev", input);
  expect(JSON.stringify(before)).toEqual(JSON.stringify(reverse));
  expect(before.python!.dev!.digest).not.toBe(before.python!.release!.digest);
  const next = withPythonLock(before, id, "dev", {
    ...input,
    lock: { ...input.lock, packages: [wheel, { ...helper, version: "2.1" }] },
  });
  expect(next.python!.dev!.digest).not.toBe(before.python!.dev!.digest);
  expect(next.python!.release).toEqual(before.python!.release);
  expect(() => checkLock(before, project(), "dev", next)).toThrow(/Frozen lock resolution/);
  expect(withPythonLock(next, id, "dev", before.python!.dev!)).toEqual(before);
  expect(() => withPythonLock(next, id, "release", before.python!.dev!)).toThrow(/digest/);
});
it("requires the right project, environment, effective requirements and isolation policy", () => {
  expect(() => withPythonLock(initial, other, "dev", input)).toThrow(/identity/);
  expect(() => checkPythonLock(initial, { ...request, projectId: other })).toThrow(/identity/);
  expect(() => checkPythonLock(initial, { ...request, environment: "other" })).toThrow(/partition/);
  const changed = project({ dependencies: { run: [{ ...run[0], version: ">=1" }] } });
  expect(() => checkLock(initial, changed, "dev")).toThrow(/requirements/);
  const visible = project({ isolation: { python: { mode: "system-site" } } });
  expect(() => checkLock(initial, visible, "dev")).toThrow(/requirements/);
  const incompatible = project({ isolation: { python: { interpreter: "/usr/local/bin/other" } } });
  expect(() => checkLock(initial, incompatible, "dev")).toThrow(/interpreter/);
});
it("keeps the locks of ROS 2 projects from before nodes had an environment of their own", () => {
  const node = { runtime: { type: "ros2", entry: "reader/read" } };
  const locks = Object.fromEntries(
    (["isolated", "system-site", "ros2"] as const).map((mode) => [
      mode,
      withPythonLock(undefined, id, "dev", { ...input, mode }),
    ]),
  );
  const fits = (patch: object, starts?: boolean) =>
    Object.keys(locks).filter((mode) => {
      const { settings } = project(patch).environments.get("dev")!;
      try {
        return checkPythonLock(locks[mode]!, { ...request, settings, node: starts }).mode === mode;
      } catch {
        return false;
      }
    });
  const mode = (value: string) => ({ isolation: { python: { mode: value } } });
  // The command line does not read the sources, so it cannot know whether the entry is a node.
  for (const starts of [true, false, undefined]) {
    expect(fits(node, starts)).toEqual(["isolated", "ros2"]);
    expect(fits({ ...node, ...mode("auto") }, starts)).toEqual(["isolated", "ros2"]);
    expect(fits({ ...node, ...mode("system-site") }, starts)).toEqual(["system-site", "ros2"]);
    expect(fits({ ...node, ...mode("isolated") }, starts)).toEqual(["isolated"]);
  }
  // Nothing changes for other programs.
  expect([fits({}), fits(mode("auto")), fits(mode("system-site"))]).toEqual([
    ["isolated"],
    ["isolated"],
    ["system-site"],
  ]);
});
it.each([
  { dependencies: { run: [...run, { kind: "apt", name: "curl" }] } },
  { dependencies: { run: [...run, { kind: "ros2", name: "rclpy" }] } },
  { capabilities: { run: ["cuda.runtime"] } },
  { interfaces: { requires: { metric: { kind: "ros2", name: "metrics.msg.Metric" } } } },
])("does not count a Python partition as evidence for a mixed environment %#", (patch) => {
  const mixed = project(patch);
  const settings = mixed.environments.get("dev")!.settings;
  expect(checkPythonLock(initial, { ...request, settings })).toEqual(initial.python!.dev);
  expect(() => checkLock(initial, mixed, "dev")).toThrow(/non-Python/);
});
it.each([
  { requirements: ["leaf", "demo-pkg"] },
  { requirements: ["demo-pkg>=1,<2"] },
  { requirements: ["demo-pkg<2,<2"] },
  { requirements: ["demo-pkg<2", "demo-pkg>=1"] },
  { requirements: ["demo-pkg==2.0"] },
  { requirements: ["demo-pkg>1.0.0"] },
  { requirements: ["demo-pkg<1.0"] },
  { requirements: ["demo-pkg<1,>=1"] },
  { requirements: ["missing"] },
  { lock: { ...input.lock, packages: [helper, wheel] } },
  { lock: { ...input.lock, packages: [wheel, wheel] } },
  { lock: { ...input.lock, packages: [{ ...wheel, version: "2.0+local" }] } },
])("rejects incompatible or noncanonical wheel sets %#", (patch) => {
  expect(() => withPythonLock(undefined, id, "dev", { ...input, ...patch })).toThrow();
});
it("rejects changed platform, wheel, provenance or partition identity after resealing the outer digest", () => {
  for (const key of ["platform", "wheel", "source", "environment", "project"]) {
    const edit: LockV1 = structuredClone(initial);
    const entry = edit.python!.dev!;
    if (key === "platform") entry.lock.platform = "linux-x86_64";
    if (key === "wheel") entry.lock.packages[0].sha256 = "c".repeat(64);
    if (key === "source") entry.source = "pypi";
    if (key === "environment") edit.python = { other: entry };
    if (key === "project") edit.projectId = other;
    const { integrity, ...content } = edit;
    integrity.digest = createHash("sha256").update(canonical(content)).digest("hex");
    expect(() => parseLock(JSON.stringify(edit))).toThrow(/partition digest/);
    expect(() => withPythonLock(edit, id, "dev", input)).toThrow(/partition digest/);
  }
});
