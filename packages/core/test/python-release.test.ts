import assert from "node:assert/strict";
import { test } from "vitest";
import {
  compareVersions,
  fileVersion,
  fitsTarget,
  markerEnvironment,
  matchesMarker,
  parseRequirement,
  parseSpecifiers,
  parseVersion,
  satisfies,
  type PythonTarget,
} from "../src/python-release.ts";

const jetson: PythonTarget = { python: "3.12.3", machine: "aarch64", glibc: [2, 39] };
const v = (text: string) => parseVersion(text)!;
const fits = (version: string, bounds: string) => satisfies(v(version), parseSpecifiers(bounds)!);

test("orders versions as PEP 440 does", () => {
  const ordered = [
    "1.0.dev456",
    "1.0a1",
    "1.0a2.dev456",
    "1.0a12.dev456",
    "1.0a12",
    "1.0b1.dev456",
    "1.0b2",
    "1.0b2.post345.dev456",
    "1.0b2.post345",
    "1.0rc1.dev456",
    "1.0rc1",
    "1.0",
    "1.0+abc.5",
    "1.0+abc.7",
    "1.0+5",
    "1.0.post456.dev34",
    "1.0.post456",
    "1.1.dev1",
    "1.10",
    "1!0.5",
  ];
  for (const [i, a] of ordered.entries())
    for (const [j, b] of ordered.entries())
      assert.equal(Math.sign(compareVersions(v(a), v(b))), Math.sign(i - j), a + " and " + b);
  for (const [a, b] of [
    ["1.0", "1.0.0"],
    ["v1.0-ALPHA-1", "1.0a1"],
    ["1.0-1", "1.0.post1"],
    ["1.0c2", "1.0rc2"],
    ["1.0+ubuntu-1", "1.0+ubuntu.1"],
  ] as const)
    assert.equal(compareVersions(v(a), v(b)), 0, a);
  for (const bad of ["", "abc", "1.0-", "1..0", "1.0 1", "1.0+", "x1"])
    assert.equal(parseVersion(bad), undefined, bad);
});

test("applies version bounds", () => {
  for (const [version, bounds, expected] of [
    ["2.7.1+cu128", "==2.7.1", true],
    ["2.7.1+cu128", "==2.7.1+cu126", false],
    ["1.26.4", ">=1.23,<2", true],
    ["2.0.0rc1", "<2", false],
    ["2.0.0rc1", "<2.0.0rc2", true],
    ["1.26.4", "==1.26.*", true],
    ["1.27", "!=1.26.*", true],
    ["2.2.3", "~=2.2", true],
    ["3.0", "~=2.2", false],
    ["2.3", "~=2.2.0", false],
    ["1.7.post1", ">1.7", false],
    ["1.7.post2", ">1.7.post1", true],
    ["1.0", "===1.0", true],
    ["1.0.0", "===1.0", false],
    ["5.0", "", true],
  ] as const)
    assert.equal(fits(version, bounds), expected, version + " " + bounds);
  for (const bad of ["1.0", ">=", "=>1", "~=2", ">=1.*"]) assert.equal(parseSpecifiers(bad), undefined, bad);
});

test("reads requirements with extras, URLs and markers", () => {
  const read = (text: string) => {
    const { specifiers, ...rest } = parseRequirement(text)!;
    return { ...rest, bounds: specifiers.map(({ op, version }) => op + version.text).join(",") };
  };
  assert.deepEqual(read("Opencv_Python >=4.8, <5"), {
    name: "opencv-python",
    extras: [],
    bounds: ">=4.8,<5",
  });
  assert.deepEqual(read("uvicorn[standard, Test]==0.30"), {
    name: "uvicorn",
    extras: ["standard", "test"],
    bounds: "==0.30",
  });
  assert.deepEqual(read('torch (==2.7.1); extra == "gpu"'), {
    name: "torch",
    extras: [],
    bounds: "==2.7.1",
    marker: 'extra == "gpu"',
  });
  assert.deepEqual(read("tool @ git+https://example.com/a;b ; python_version > '3'"), {
    name: "tool",
    extras: [],
    bounds: "",
    url: "git+https://example.com/a;b",
    marker: "python_version > '3'",
  });
  for (const bad of ["", "-r base.txt", "name ==", "name what", "na me"])
    assert.equal(parseRequirement(bad), undefined, bad);
});

test("evaluates markers for the device, not for this computer", () => {
  const here = markerEnvironment(jetson);
  for (const [marker, expected] of [
    ['platform_machine == "aarch64" and sys_platform == "linux"', true],
    ['platform_machine == "x86_64"', false],
    ['python_version < "3.9"', false],
    ['python_version >= "3.9"', true],
    ['"3.13" > python_version', true],
    ['python_full_version == "3.12.*"', true],
    ['os.name == "nt" or (platform_system == "Linux" and python_version not in "2.7 3.6")', true],
    ['platform_python_implementation != "PyPy"', true],
    ['extra == "dev"', false],
    ["platform_machine in 'x86_64 AMD64'", false],
    ["something_new == '1'", true],
    ["(python_version > '3'", true],
  ] as const)
    assert.equal(matchesMarker(marker, here), expected, marker);
  assert.equal(matchesMarker("extra == 'Dev_Tools'", here, "dev-tools"), true);
  assert.equal(
    matchesMarker('python_version < "3.10"', markerEnvironment({ ...jetson, python: "3.9.1" })),
    true,
  );
});

test("recognizes wheels that the device can use", () => {
  for (const [name, expected] of [
    ["numpy-1.26.4-cp312-cp312-manylinux_2_17_aarch64.manylinux2014_aarch64.whl", true],
    ["numpy-1.26.4-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl", false],
    ["numpy-1.23.5-cp311-cp311-manylinux_2_17_aarch64.whl", false],
    ["opencv_python-4.10.0.84-cp37-abi3-manylinux_2_17_aarch64.whl", true],
    ["thing-1.0-cp313-abi3-manylinux_2_17_aarch64.whl", false],
    ["flask-3.0.3-py3-none-any.whl", true],
    ["six-1.17.0-py2.py3-none-any.whl", true],
    ["old-1.0-py2-none-any.whl", false],
    ["new-1.0-py313-none-any.whl", false],
    ["thing-1.0-1-py3-none-manylinux_2_40_aarch64.whl", false],
    ["thing-1.0-py3-none-manylinux1_aarch64.whl", true],
    ["thing-1.0-cp312-cp312-musllinux_1_2_aarch64.whl", false],
    ["thing-1.0-cp312-cp312t-manylinux_2_17_aarch64.whl", false],
    ["filterpy-1.4.5.zip", false],
  ] as const)
    assert.equal(fitsTarget(name, jetson), expected, name);
  for (const [name, version] of [
    ["filterpy-1.4.5.zip", "1.4.5"],
    ["opencv-python-4.10.0.84.tar.gz", "4.10.0.84"],
    ["python-dateutil-2.9.0.post0.tar.gz", "2.9.0.post0"],
    ["torch-2.7.1-cp312-cp312-manylinux_2_28_aarch64.whl", "2.7.1"],
  ] as const)
    assert.equal(fileVersion(name)?.text, version, name);
  assert.equal(fileVersion("README"), undefined);
});
