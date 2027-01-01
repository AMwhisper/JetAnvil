import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  analyzeDependencies,
  aptConstraintsCompatible,
  compareDebianVersions,
  isAptPackageName,
  isDebianVersion,
  parseAptConstraints,
  parseProjectV2,
  planAptEnvironment,
  planPythonEnvironment,
  type DebianFacts,
  type EnvironmentRequest,
} from "../src/index.ts";

const apt = (name: string, version?: string) => ({ kind: "apt" as const, name, version });
const project = (id: string, settings: EnvironmentRequest["settings"]): EnvironmentRequest => ({
  projectId: id,
  environment: "dev",
  settings,
});
const allow = { system: { allowChanges: true } };

it("matches the snapshot's independent libapt ordering, including equivalent spellings", () => {
  const facts: DebianFacts = JSON.parse(
    readFileSync(new URL("../../../examples/yolov8-tensorrt/debian-facts.json", import.meta.url), "utf8"),
  );
  const byRank = Object.entries(facts.ranks).sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < byRank.length; i++) {
    const [a, x] = byRank[i - 1]!,
      [b, y] = byRank[i]!;
    expect(compareDebianVersions(a, b), a + " vs " + b).toBe(Math.sign(x - y));
    expect(compareDebianVersions(b, a), b + " vs " + a).toBe(Math.sign(y - x));
  }
});

it.each([
  ["2:1", "1:9999", 1],
  ["2:1:3-1", "2:1:03-01", 0],
  ["3.1~rc2", "3.1", -1],
  ["1.0~~a", "1.0~a", -1],
  ["4.5a", "4.5+", -1],
  ["4.5a", "4.5a0", 0],
  ["1.2-1ubuntu10", "1.2-1ubuntu9", 1],
  ["1-2-3", "1-2-11", -1],
  ["1.0", "0:1.00-0", 0],
  ["9007199254740992", "9007199254740993", -1],
] as const)("compares Debian versions %s and %s", (a, b, expected) => {
  expect(compareDebianVersions(a, b)).toBe(expected);
});

it("normalizes bounds, compares intersections and verifies a candidate without weakening precise pins", () => {
  expect(parseAptConstraints()).toEqual([]);
  expect(parseAptConstraints(" < 2, >>1~rc1, >=1, <<2, > 1~rc1")).toEqual(["<<2", ">=1", ">>1~rc1"]);
  expect(parseAptConstraints("==1:2.3-4,1:2.3-4")).toEqual(["=1:2.3-4"]);
  expect(aptConstraintsCompatible(["<=1.0", ">=1.00", "=0:1.0-0"])).toBe(true);
  expect(aptConstraintsCompatible(["<=1.0", ">>1.00", ">=1.00"])).toBe(false);
  expect(aptConstraintsCompatible(["<<1.0", "<=1.00", "=1.0"])).toBe(false);
  expect(aptConstraintsCompatible(["=1.1", "=1.2"])).toBe(false);
  expect(aptConstraintsCompatible(["=bad"])).toBe(false);
  expect(aptConstraintsCompatible(["<1"])).toBe(false);
  const all = Array.from({ length: 32 }, (_, i) => ">=" + i);
  expect(aptConstraintsCompatible([...all, "=32"])).toBe(true);
});

it("rejects options, architecture qualifiers, globs, release and action suffixes and malformed versions", () => {
  for (const name of ["libstdc++6", "g++", "python3.10", "cmake", "ros-humble-rclpy", "a".repeat(128)]) {
    expect(isAptPackageName(name), name).toBe(true);
  }
  for (const name of [
    "",
    "a",
    "Curl",
    "curl-",
    "curl+",
    "curl++",
    "g+",
    "g+++",
    "g++-",
    "--help",
    "lib*",
    "zz/xx",
    "zz:any",
    "foo=1",
    "x x",
    "zz\n",
    "a".repeat(129),
  ]) {
    expect(isAptPackageName(name), name).toBe(false);
  }
  for (const version of [
    "",
    "latest",
    "2147483648:1",
    "1:",
    ":1",
    "3:~rc",
    "2-",
    "2-1:a",
    "-1",
    "3_0",
    "1;id",
    "1\n",
    "1".repeat(129),
  ]) {
    expect(isDebianVersion(version), version).toBe(false);
    expect(() => compareDebianVersions("1", version)).toThrow(/Invalid Debian/);
  }
  for (const clause of [
    " ",
    "1,",
    ",1",
    "<<",
    "<>2",
    "== 1.*",
    "!=1",
    "1 > 2",
    "2|1",
    ">=1\n",
    "~=1",
    "1 --help",
  ]) {
    expect(parseAptConstraints(clause), clause).toBeUndefined();
  }
});

it("merges one requirement per package, retaining both owners and the effective phase and permissions", () => {
  const first = project("first", {
    dependencies: {
      deploy: [apt("libusb-1.0-0", ">=1.0"), apt("curl")],
      run: [apt("libusb-1.0-0", ">= 1.0, < 2")],
      verify: [apt("zip")],
    },
    isolation: allow,
  });
  const second = project("second", { dependencies: { run: [apt("libusb-1.0-0", "<<2")] } });
  const plan = planAptEnvironment([first, second]);
  expect(plan.blocked).toBeUndefined();
  expect(plan.requirements).toEqual([
    { name: "curl", constraints: [], allowChanges: true },
    { name: "libusb-1.0-0", constraints: ["<<2", ">=1.0"], allowChanges: false },
    { name: "zip", constraints: [], allowChanges: true },
  ]);
  expect(plan.declarations.filter((d) => d.name === "libusb-1.0-0")).toEqual([
    { name: "libusb-1.0-0", owner: "first/dev", phase: "deploy", version: ">=1.0", allowChanges: true },
    { name: "libusb-1.0-0", owner: "first/dev", phase: "run", version: ">= 1.0, < 2", allowChanges: true },
    { name: "libusb-1.0-0", owner: "second/dev", phase: "run", version: "<<2", allowChanges: false },
  ]);
  expect(planAptEnvironment([second, first]).requirements).toEqual(plan.requirements);
  second.settings.isolation = allow;
  expect(planAptEnvironment([first, second]).requirements.every((r) => r.allowChanges)).toBe(true);
  second.protected = true;
  expect(planAptEnvironment([first, second]).requirements).toEqual(plan.requirements);
});

it("uses only the selected environment after inheritance and keeps frozen or denied projects read-only", () => {
  const doc = parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { name: "app", id: "0194c12a-2d17-4c88-b827-93a0c93bb840" },
      defaultEnvironment: "dev",
      defaults: { isolation: allow, dependencies: { run: [apt("curl")] } },
      environments: {
        dev: {},
        release: { lock: { mode: "frozen" } },
        limited: { isolation: { system: { allowChanges: false } } },
        none: { dependencies: { run: [] } },
      },
    }),
  );
  const plan = (environment: string) =>
    planAptEnvironment([
      { projectId: doc.id!, environment, settings: doc.environments.get(environment)!.settings },
    ]);
  expect(plan("dev").requirements[0]?.allowChanges).toBe(true);
  expect(plan("release").requirements[0]?.allowChanges).toBe(false);
  expect(plan("limited").requirements[0]?.allowChanges).toBe(false);
  expect(plan("none")).toEqual({ declarations: [], requirements: [] });
});

it("never turns Python, ROS, SDK, library or tool declarations into APT command arguments", () => {
  const run = (["python", "ros2", "tool", "sdk", "library"] as const).map((kind) => ({
    kind,
    name: "python3",
  }));
  expect(planAptEnvironment([project("solo", { dependencies: { run }, isolation: allow })])).toEqual({
    requirements: [],
    declarations: [],
  });
});

it("separates build-host conflicts from SSH device requirements", () => {
  const a = project("a", {
    dependencies: { build: [apt("cmake", "<<3")], run: [apt("cmake", ">=4")] },
    isolation: allow,
  });
  const b = project("b", { dependencies: { build: [apt("cmake", ">=3")] } });
  expect(analyzeDependencies([a, b])).toMatchObject([
    { key: "apt:cmake", status: "Unresolved" },
    { key: "build:apt:cmake", status: "Blocked" },
  ]);
  const plan = planAptEnvironment([a, b]);
  expect(plan.blocked).toBeUndefined();
  expect(plan.requirements).toEqual([{ name: "cmake", constraints: [">=4"], allowChanges: true }]);
  expect(plan.declarations.filter((d) => d.phase === "build")).toHaveLength(2);
  expect(planAptEnvironment([b])).toEqual({
    requirements: [],
    declarations: [{ owner: "b/dev", phase: "build", name: "cmake", version: ">=3", allowChanges: false }],
  });
});

it("blocks incompatible shared Debian constraints without denying a separate Python environment", () => {
  const first = project("first", {
    dependencies: { run: [apt("curl", ">=1:2"), { kind: "python", name: "demo" }] },
    isolation: allow,
  });
  const second = project("second", {
    dependencies: { deploy: [apt("curl", "<1:2-0"), apt("wget")] },
    isolation: { native: { mode: "private" } },
  });
  const analysis = analyzeDependencies([first, second]);
  expect(analysis.find((row) => row.key === "apt:curl")?.status).toBe("Blocked");
  const plan = planAptEnvironment([first, second]);
  expect(plan.blocked).toMatch(/apt:curl.*Conflicting APT/);
  expect(plan.requirements).toEqual([]);
  expect(plan.declarations).toHaveLength(3);
  expect(planPythonEnvironment(first, analysis).blocked).toBeUndefined();
  first.settings.dependencies!.verify = [apt("curl", "<<1:2")];
  expect(planPythonEnvironment(first).blocked).toBeUndefined();
});

it.each([
  [{ isolation: { strategy: "container" } }, /Container/],
  [{ deployment: { mode: "container" } }, /Container/],
  [{ target: { mode: "container" } }, /Container/],
  [{ dependencies: { run: [apt("--remove")] } }, /Invalid APT/],
  [{ dependencies: { run: [apt("curl", "!=3")] } }, /Unsupported Debian/],
  [{ target: { jetpack: "6.1" } }, /platform:jetpack/],
] satisfies [EnvironmentRequest["settings"], RegExp][])(
  "prevents partial plans for unsupported members %#",
  (settings, reason) => {
    const a = project("a", { dependencies: { run: [apt("zip")] }, target: { jetpack: "6.2.1" } });
    const b = project("b", { dependencies: { run: [apt("gzip")] }, ...settings });
    expect(planAptEnvironment([a, b])).toMatchObject({
      requirements: [],
      blocked: expect.stringMatching(reason),
    });
  },
);

it("enforces request limits after grouping and deduplication", () => {
  const run = Array.from({ length: 128 }, (_, i) => apt("pkg" + i));
  const a = project("a", { dependencies: { run } });
  expect(planAptEnvironment([a, a]).requirements).toHaveLength(128);
  run.push(apt("extra"));
  expect(planAptEnvironment([a]).blocked).toMatch(/128/);
  const verify = Array.from({ length: 32 }, (_, i) => apt("test", ">=" + i));
  const b = project("b", { dependencies: { verify } });
  expect(planAptEnvironment([b, b]).requirements[0]?.constraints).toHaveLength(32);
  verify.push(apt("test", "<<99"));
  expect(planAptEnvironment([b]).blocked).toMatch(/32/);
});

it("blocks a workspace request larger than the transport even when each member fits", () => {
  const members = Array.from({ length: 4 }, (_, i) =>
    project("p" + i, {
      dependencies: {
        run: Array.from({ length: 128 }, (_, p) =>
          apt(
            "libx" + p,
            Array.from({ length: 8 }, (_, n) => ">=" + String(1 + i * 8 + n).padStart(124, "0")).join(","),
          ),
        ),
      },
    }),
  );
  expect(planAptEnvironment(members).blocked).toMatch(/480 KiB/);
});

it("accepts both C++ dashboard builds without granting system changes", () => {
  const projects = ["receiver", "replay"].map((id) =>
    project(id, {
      build: { system: "cmake", location: "target" },
      dependencies: { build: [apt("cmake"), apt("g++"), apt("libjsoncpp-dev")] },
    }),
  );
  const plan = planAptEnvironment(projects);
  expect(plan.blocked).toBeUndefined();
  expect(plan.requirements).toEqual(
    ["cmake", "g++", "libjsoncpp-dev"].map((name) => ({ name, constraints: [], allowChanges: false })),
  );
});

it("checks ARM64 build packages against every user of the device package database", () => {
  const owner = project("first", {
    build: { system: "cmake", location: "target" },
    isolation: allow,
    dependencies: { build: [apt("cmake", ">=3.22")] },
  });
  const plan = planAptEnvironment([owner]);
  expect(plan.declarations).toMatchObject([{ phase: "build", targetBuild: true, allowChanges: true }]);
  expect(plan.requirements).toMatchObject([{ name: "cmake", allowChanges: true }]);
  const conflicting = planAptEnvironment([
    owner,
    project("other", { dependencies: { run: [apt("cmake", "<<3")] } }),
  ]);
  expect(conflicting.blocked).toContain("apt:cmake");
  expect(conflicting.requirements).toHaveLength(0);
});
