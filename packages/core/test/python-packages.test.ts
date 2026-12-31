import assert from "node:assert/strict";
import { test } from "vitest";
import {
  planPackages,
  resolvePythonWheels,
  targetReleases,
  type PythonFile,
  type PythonIndex,
  type WantedPackage,
} from "../src/python-packages.ts";
import { parseRequirement, type PythonTarget } from "../src/python-release.ts";

const target: PythonTarget = { python: "3.12.3", machine: "aarch64", glibc: [2, 39] };
const arm = "cp312-cp312-manylinux_2_28_aarch64.whl";
type Entry = { tag?: string; requires?: string[]; python?: string; size?: number; yanked?: boolean };

/** An index in memory: name → version → what was published. Without a tag it is a wheel for every computer. */
function index(projects: Record<string, Record<string, Entry>>) {
  const reads: string[] = [];
  const needs = new Map<string, string[]>();
  const source: PythonIndex = {
    async files(name) {
      reads.push(name);
      const versions = projects[name];
      return (
        versions &&
        Object.entries(versions).map(([version, entry]): PythonFile => {
          const { tag = "py3-none-any.whl", requires = [], python, size = 10, yanked } = entry;
          const filename =
            name.replaceAll("-", "_") + "-" + version + (tag.startsWith(".") ? tag : "-" + tag);
          needs.set(filename, requires);
          return { filename, url: filename, size, requiresPython: python, yanked };
        })
      );
    },
    requires: async (file) => needs.get(file.filename)!,
  };
  return { source, reads };
}
const want = (text: string, here?: string, gpu?: boolean): WantedPackage => {
  const { name, extras, specifiers } = parseRequirement(text)!;
  return { name, extras, specifiers, here, gpu };
};
const plan = (projects: Parameters<typeof index>[0], wanted: WantedPackage[], cuda?: [number, number]) =>
  planPackages({ index: index(projects).source, target, wanted, cuda });

const torch = {
  torch: {
    "2.16.0": { tag: arm, requires: ['cuda-toolkit[cudart]==13.2.2; platform_system == "Linux"'], size: 491 },
    "2.17.0": { tag: arm, requires: ["cuda-toolkit==13.4.1"] },
    "2.11.0": { tag: arm, requires: ["cuda-toolkit==13.0.2"] },
    "2.7.1": { tag: arm, requires: ['nvidia-cublas-cu12==12.6; platform_machine == "x86_64"', "numpy"] },
  },
  "cuda-toolkit": {
    "13.4.1": {},
    "13.2.2": { requires: ['cuda-runtime==13.2.2; extra == "cudart"'] },
    "13.0.2": {},
  },
  "cuda-runtime": { "13.2.2": { tag: arm } },
  numpy: {
    "2.6.0": { tag: arm },
    "1.26.4": { tag: arm },
    "1.23.5": { tag: "cp310-cp310-manylinux_2_17_aarch64.whl" },
  },
};

test("keeps the versions of this computer when the device has them", async () => {
  const result = await plan(torch, [want("numpy", "1.26.4")]);
  assert.deepEqual(result.packages, [{ name: "numpy", here: "1.26.4", there: "1.26.4" }]);
  assert.deepEqual((await plan(torch, [want("numpy")])).packages, [{ name: "numpy", there: "2.6.0" }]);
  assert.deepEqual((await plan(torch, [want("numpy<2", "2.6.0")])).packages, [
    { name: "numpy", here: "2.6.0", there: "1.26.4" },
  ]);
});

test("leaves a version without GPU support for the newest one that suits the device", async () => {
  const result = await plan(
    torch,
    [want("numpy", "1.26.4"), want("torch==2.7.1", "2.7.1+cu128", true)],
    [13, 2],
  );
  assert.deepEqual(result.packages, [
    { name: "numpy", here: "1.26.4", there: "1.26.4" },
    { name: "torch", here: "2.7.1+cu128", there: "2.16.0", why: { kind: "gpu", version: "2.7.1" } },
  ]);
  assert.deepEqual(result.all.map((p) => p.name + " " + p.version).sort(), [
    "cuda-runtime 13.2.2",
    "cuda-toolkit 13.2.2",
    "numpy 1.26.4",
    "torch 2.16.0",
  ]);
  assert.equal(result.downloadBytes, 491 + 10 + 10 + 10);
  // JetPack 6 has CUDA 12, for which PyPI serves nothing on ARM64. Say so instead of changing the version.
  for (const cuda of [[12, 6], undefined] as const)
    assert.deepEqual((await plan(torch, [want("torch", "2.7.1", true)], cuda && [...cuda])).packages, [
      { name: "torch", here: "2.7.1", there: "2.7.1", why: { kind: "cpu" } },
    ]);
  // A project that never used the GPU keeps its version.
  assert.equal((await plan(torch, [want("torch", "2.7.1")], [13, 2])).packages[0]!.there, "2.7.1");
});

test("moves packages that depend on a changed one, and says why", async () => {
  const projects = {
    ...torch,
    torchvision: {
      "0.29.2": { tag: arm, requires: ["torch>=2.14"] },
      "0.22.1": { tag: arm, requires: ["torch==2.7.1", "numpy"] },
    },
    ultralytics: { "8.3.40": { requires: ["torch>=1.8", "torchvision>=0.9", "numpy>=1.23"] } },
  };
  const result = await plan(
    projects,
    [
      want("ultralytics", "8.3.40"),
      want("torchvision==0.22.1", "0.22.1"),
      want("torch==2.7.1", "2.7.1", true),
    ],
    [13, 2],
  );
  assert.deepEqual(result.packages, [
    { name: "ultralytics", here: "8.3.40", there: "8.3.40" },
    {
      name: "torchvision",
      here: "0.22.1",
      there: "0.29.2",
      why: { kind: "needs", name: "torch", version: "2.16.0" },
    },
    { name: "torch", here: "2.7.1", there: "2.16.0", why: { kind: "gpu", version: "2.7.1" } },
  ]);
  assert.equal(result.conflict, undefined);
});

test("takes the smallest step when a version has no package for the device", async () => {
  const result = await plan({ ...torch, filterpy: { "2.0.0": {}, "1.4.5": { tag: ".zip" } } }, [
    want("numpy==1.23.5", "1.23.5"),
    want("filterpy", "1.4.5"),
  ]);
  assert.deepEqual(result.packages, [
    { name: "numpy", here: "1.23.5", there: "1.26.4", why: { kind: "platform", version: "1.23.5" } },
    { name: "filterpy", here: "1.4.5", there: "2.0.0", why: { kind: "source", version: "1.4.5" } },
  ]);
});

test("never takes another package that only shares the name", async () => {
  const projects = {
    gxipy: { "0.0.1": {} },
    "opencv-python": { "4.10.0.84": {}, "4.10.0.82": {}, "4.11.0.86": {} },
    closed: { "1.0": { tag: "cp312-cp312-manylinux_2_28_x86_64.whl" } },
  };
  assert.deepEqual(
    (
      await plan(projects, [
        want("gxipy", "2.0.2412.9191"),
        want("nowhere", "1.0"),
        want("opencv-python", "4.10.0"),
        want("closed", "1.0"),
      ])
    ).packages,
    [
      { name: "gxipy", here: "2.0.2412.9191", foreign: true },
      { name: "nowhere", here: "1.0", foreign: true },
      {
        name: "opencv-python",
        here: "4.10.0",
        there: "4.10.0.84",
        why: { kind: "unpublished", version: "4.10.0" },
      },
      { name: "closed", here: "1.0", why: { kind: "platform", version: "1.0" } },
    ],
  );
});

test("steps back to the decision that caused a conflict", async () => {
  // The newest web needs a newer core than plugin allows. Unrelated packages must not be tried again and again.
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 1 + ".0", {}]));
  const { source, reads } = index({
    plugin: { "1.0": { requires: ["core<2"] } },
    web: { "3.0": { requires: ["core>=2", "other"] }, "2.0": { requires: ["core>=1", "other"] } },
    core: { "2.0": {}, "1.5": {} },
    other: many,
    noise: many,
  });
  const wanted = [want("web"), want("noise"), want("plugin")];
  const result = await planPackages({ index: source, target, wanted });
  assert.deepEqual(
    result.packages.map((p) => p.name + " " + p.there),
    ["web 2.0", "noise 40.0", "plugin 1.0"],
  );
  assert.equal(new Set(reads).size, reads.length, "every project is read once");
  const broken = await plan(
    {
      a: { "1.0": { requires: ["c<2"] } },
      b: { "1.0": { requires: ["c>=2"] } },
      c: { "1.0": {}, "2.0": {} },
    },
    [want("a"), want("b")],
  );
  assert.match(broken.conflict!, /^No version of c for this device fits a \(<2\) and b \(>=2\)\.$/);
  assert.match(
    (await plan({ a: { "1.0": { requires: ["gone"] } } }, [want("a")])).conflict!,
    /gone is not on PyPI/,
  );
});

test("follows extras and skips what belongs to other computers", async () => {
  const result = await plan(
    {
      uvicorn: {
        "0.30": {
          requires: [
            "click",
            'colorama; sys_platform == "win32" and extra == "standard"',
            'httptools>=0.5; extra == "standard"',
            'websockets; extra == "test"',
            'typing-extensions; python_version < "3.11"',
          ],
        },
      },
      click: { "8.1": {} },
      httptools: { "0.6.1": { tag: arm }, "0.7.0": { tag: arm, python: ">=3.13" } },
    },
    [want("uvicorn[standard]", "0.30")],
  );
  assert.deepEqual(result.all.map((p) => p.name + " " + p.version).sort(), [
    "click 8.1",
    "httptools 0.6.1",
    "uvicorn 0.30",
  ]);
  assert.deepEqual(result.extras, [{ name: "httptools", version: "0.6.1" }]);
});

test("ignores withdrawn and early releases unless they are asked for", async () => {
  const projects = { lib: { "2.0rc1": {}, "1.2": { yanked: true }, "1.1": {} }, early: { "0.1a1": {} } };
  assert.equal((await plan(projects, [want("lib")])).packages[0]!.there, "1.1");
  assert.equal((await plan(projects, [want("lib==1.2")])).packages[0]!.there, "1.2");
  assert.deepEqual(
    targetReleases(
      [
        { filename: "a-1.0.tar.gz", url: "" },
        { filename: "a-1.tar.gz", url: "" },
        { filename: "x", url: "" },
      ],
      target,
    ).map(({ source, wheel }) => [source, wheel]),
    [[true, undefined]],
  );
});

const wheel = (filename: string, overrides: Partial<PythonFile> = {}): PythonFile => ({
  filename,
  sha256: "a".repeat(64),
  url: "https://files.pythonhosted.org/packages/ab/cd/" + filename,
  ...overrides,
});

function strictIndex(
  available: Record<string, PythonFile[]>,
  dependencies: Record<string, string[]> = {},
): PythonIndex {
  return {
    async files(name) {
      return available[name];
    },
    async requires(file, strict) {
      assert.equal(strict, true);
      return dependencies[file.filename] ?? [];
    },
  };
}

test("resolves direct and indirect wheels for the device without relaxing an exact requirement", async () => {
  const root = wheel("record_view-1.0-py3-none-any.whl", { size: 52 });
  const indirect = wheel("draw-1.0-" + arm);
  const index = strictIndex(
    {
      "record-view": [root, wheel("record_view-2.0-py3-none-any.whl")],
      draw: [
        wheel("draw-1.2-cp312-cp312-manylinux_2_17_x86_64.whl"),
        wheel("draw-1.1-" + arm, { requiresPython: ">=3.13" }),
        indirect,
      ],
    },
    {
      [root.filename]: ["draw>=1; python_version >= '3.12'", "old; python_version < '3.11'"],
    },
  );
  assert.deepEqual(await resolvePythonWheels({ index, target, requirements: ["record-view==1.0"] }), [
    { name: "draw", version: "1.0", ...indirect },
    { name: "record-view", version: "1.0", ...root },
  ]);
  await assert.rejects(
    resolvePythonWheels({ index, target, requirements: ["record-view==1.0", "draw<1"] }),
    /draw/,
  );
  await assert.rejects(
    resolvePythonWheels({ index, target, requirements: ["record-view==1.3"] }),
    /No compatible wheel/,
  );
});

test("a lock pins one compatible file and the exact reachable package set", async () => {
  const root = wheel("a-1.0-py3-none-any.whl");
  const portable = wheel("b-1.0-py3-none-any.whl");
  const specific = wheel("b-1.0-" + arm, { sha256: "c".repeat(64) });
  const index = strictIndex(
    { a: [root], b: [portable, specific, wheel("b-2.0-" + arm)] },
    { [root.filename]: ["b>=1"] },
  );
  const a = { name: "a", version: "1.0", sha256: root.sha256! };
  const b = { name: "b", version: "1.0", sha256: specific.sha256! };
  const solve = (locked: (typeof a)[]) => resolvePythonWheels({ index, target, requirements: ["a"], locked });
  assert.deepEqual(await solve([a, b]), [
    { ...a, ...root },
    { ...b, ...specific },
  ]);
  await assert.rejects(solve([a]), /Missing dependency.*lock/);
  await assert.rejects(solve([a, b, { ...b, name: "extra" }]), /unrelated/);
  await assert.rejects(solve([a, { ...b, sha256: "d".repeat(64) }]), /SHA-256/);
  await assert.rejects(solve([a, a, b]), /Invalid Python dependency lock/);
});

test("file approval cannot be inherited from another wheel or URL", async () => {
  const first = wheel("tool-1.0-py3-none-any.whl", { yanked: true });
  const other = wheel("tool-1.0-" + arm, { sha256: "c".repeat(64) });
  const resolve = (...files: PythonFile[]) =>
    resolvePythonWheels({ index: strictIndex({ tool: files }), target, requirements: ["tool==1"] });
  assert.equal((await resolve(first, other))[0]?.filename, other.filename);
  await assert.rejects(resolve(first), /yanked/);
  await assert.rejects(resolve({ ...other, sha256: undefined }), /SHA-256/);
  await assert.rejects(resolve({ ...other, size: -1 }), /size/);
  await assert.rejects(resolve(wheel("foreign-1.0-" + arm)), /No compatible wheel/);
  for (const url of [
    first.url,
    "undefined" + other.filename,
    other.url + "?redirect",
    other.url.replace("org/", "org.evil/"),
    other.url.replace("/ab/", "/../"),
    other.url.replace("https:", "http:"),
  ])
    await assert.rejects(resolve({ ...other, url }), /Untrusted/);
});

test("only an existing pin of the exact bytes can restore a yanked wheel, also for indirect dependencies", async () => {
  const app = wheel("app-1.0-py3-none-any.whl");
  const lib = wheel("lib-1.0-py3-none-any.whl", { yanked: true });
  const alternative = wheel("lib-1.0-" + arm, { sha256: "b".repeat(64) });
  const index = strictIndex({ app: [app], lib: [alternative, lib] }, { [app.filename]: ["lib>=1"] });
  const a = { name: "app", version: "1.0", sha256: app.sha256! };
  const b = { name: "lib", version: "1.0", sha256: lib.sha256! };
  const resolve = (locked?: (typeof a)[]) =>
    resolvePythonWheels({ index, target, requirements: ["app"], locked });
  assert.deepEqual(await resolve(), [
    { ...a, ...app },
    { ...b, ...alternative },
  ]);
  assert.deepEqual(await resolve([a, b]), [
    { ...a, ...app },
    { ...b, ...lib, yanked: true },
  ]);
  await assert.rejects(resolve([a, { ...b, sha256: "c".repeat(64) }]), /SHA-256/);
  await assert.rejects(resolve([a, { ...b, version: "1.1" }]), /No compatible wheel/);
  await assert.rejects(resolve([a, { ...b, name: "others" }]), /Missing dependency/);
  await assert.rejects(
    resolvePythonWheels({ index: strictIndex({ lib: [lib] }), target, requirements: ["lib==1.0"] }),
    /yanked/,
  );
});

test("ranks CPython and ABI before platform, then the best compatible manylinux tag within one release", async () => {
  const best = async (...tags: string[]) => {
    const files = tags.map((tag) => wheel("lib-1.0-" + tag + ".whl"));
    const pick = async () =>
      (await resolvePythonWheels({ index: strictIndex({ lib: files }), target, requirements: ["lib"] }))[0]!
        .filename;
    const answer = await pick();
    files.reverse();
    assert.equal(await pick(), answer, "index order must not affect tag preference");
    return answer;
  };
  for (const pair of ["cp312-cp312", "cp37-abi3", "cp39-abi3", "cp312-none"]) {
    const expected = pair + "-manylinux_2_34_aarch64.manylinux_2_28_aarch64";
    assert.equal(
      await best(
        pair + "-manylinux2014_aarch64.manylinux_2_17_aarch64",
        pair + "-manylinux_2_28_aarch64",
        pair + "-manylinux_2_40_aarch64",
        expected,
      ),
      "lib-1.0-" + expected + ".whl",
    );
  }
  assert.equal(
    await best("py3-none-any", "cp312-abi3-manylinux_2_39_aarch64", "cp312-cp312-linux_aarch64"),
    "lib-1.0-cp312-cp312-linux_aarch64.whl",
  );
  assert.equal(
    await best("cp37-abi3-manylinux_2_39_aarch64", "cp39-abi3-manylinux2014_aarch64"),
    "lib-1.0-cp39-abi3-manylinux2014_aarch64.whl",
  );
  assert.equal(
    await best("py3-none-any", "2-py3-none-any", "10-py3-none-any"),
    "lib-1.0-10-py3-none-any.whl",
  );
});

test("rejects unsupported saved requirements and unreadable transitive metadata", async () => {
  const first = wheel("tool-1.0-py3-none-any.whl");
  const resolve = (requirement: string, dependencies: string[]) =>
    resolvePythonWheels({
      index: strictIndex({ tool: [first] }, { [first.filename]: dependencies }),
      target,
      requirements: [requirement],
    });
  for (const req of [
    "tool===1",
    "tool==1.*",
    "tool[extra]",
    "tool @ https://invalid.org/file.whl",
    "tool; os_name == 'nt'",
  ])
    await assert.rejects(resolve(req, []), /saved Python requirement/);
  for (const dependency of [
    "??",
    "other @ https://invalid.org/other.whl",
    "other; future_name == 'a'",
    "other; sys_platform ?== 'nt'",
  ])
    await assert.rejects(resolve("tool", [dependency]), /metadata|marker/);
  await assert.rejects(resolve("tool", ["tool>1"]), /tool.*needs tool/);
});
