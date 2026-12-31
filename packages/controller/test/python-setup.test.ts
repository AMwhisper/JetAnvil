import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { prelude, setup, stub } from "./ssh-peer.ts";
import { fetchResult, importFailure, planSetup, setupImports } from "../src/python-setup.ts";
import type { PythonSetupProgress } from "../src/index.ts";

const input = {
  projectId: "f0a795f9-763c-47eb-87b5-d44ab65128a2",
  environment: "dev",
  mode: "isolated" as const,
  requirements: ["demo-pkg>=1,<2"],
  source: "wheelhouse" as const,
};
const runtime = {
  python: "3.12.3",
  machine: "aarch64",
  glibc: "2.39",
  freeBytes: 5000,
  imports: [],
  packages: [],
  ros: {},
};
const wheel = {
  name: "demo-pkg",
  version: "1.0",
  filename: "demo_pkg-1.0-py3-none-any.whl",
  sha256: "a".repeat(64),
  size: 340,
  url: "",
};
const answer = { wheels: [wheel], freeBytes: 5000, expandedBytes: 680 };
const unused = async (): Promise<never> => {
  throw Error("unexpected source");
};
const index = { files: unused, requires: unused };
const handshake =
  prelude +
  `
hello["workerTarget"]="f"*64
hello["capabilities"]+=["device.runtime","environment.prepare","environment.inspect","environment.install","environment.resolve"]
`;
const preview =
  handshake +
  `
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    idx=req["id"]
    if req["method"]=="device.runtime":
        send(${JSON.stringify(runtime)},idx)
        continue
    p=req["params"]
    assert req["method"]=="environment.prepare"
    if p["action"]=="preview":
        send(${JSON.stringify(answer)},idx)
        continue
`;
it("distinguishes unknown transfer size from a local archive and keeps the lock portable", async () => {
  const offline = await planSetup(input, ["demo_pkg"], runtime, index, async () => answer);
  expect(offline).toMatchObject({ downloadBytes: 0, expandedBytes: 680, freeBytes: 5000 });
  const { size: _, ...file } = wheel;
  const online = await planSetup(
    { ...input, source: "pypi" },
    [],
    runtime,
    {
      files: async () => [{ ...file, url: "https://files.pythonhosted.org/packages/aa/" + file.filename }],
      requires: async () => [],
    },
    unused,
  );
  expect(online.downloadBytes).toBeUndefined();
  expect(online.expandedBytes).toBeUndefined();
  expect(online.request.lock).toEqual(offline.request.lock);
  expect(online.request.lock.packages).toEqual([{ name: "demo-pkg", version: "1.0", sha256: wheel.sha256 }]);
  await expect(
    planSetup({ ...input, lock: online.request.lock }, [], { ...runtime, python: "3.10.0" }, index, unused),
  ).rejects.toThrow(/different Python/);
  await expect(
    planSetup({ ...input, lock: online.request.lock }, [], runtime, index, async () => ({
      ...answer,
      wheels: [{ ...wheel, sha256: "b".repeat(64) }],
    })),
  ).rejects.toThrow(/differ/);
});
it("rejects malformed archive lists, changed bounds, foreign tags and incomplete progress receipts", async () => {
  for (const patch of [
    { url: "https://example.org" },
    { size: -1 },
    { filename: "../demo_pkg.whl" },
    { filename: "demo_pkg-1.0-cp310-cp310-linux_x86_64.whl" },
    { filename: "other-1.0-py3-none-any.whl" },
    { version: "3.0", filename: "demo_pkg-3.0-py3-none-any.whl" },
  ]) {
    await expect(
      planSetup(input, [], runtime, index, async () => ({ ...answer, wheels: [{ ...wheel, ...patch }] })),
    ).rejects.toThrow();
  }
  const good = { index: 0, bytes: 340, reused: false, freeBytes: 1000, expandedBytes: 680 };
  for (const changes of [
    { index: 1 },
    { bytes: 110 },
    { reused: 0 },
    { freeBytes: -1 },
    { expandedBytes: Infinity },
  ])
    expect(() => fetchResult({ ...good, ...changes }, 0, wheel)).toThrow();
  expect(() => setupImports(["package;cmd"])).toThrow();
  expect(setupImports(["demo_pkg.data", "demo_pkg.data", "abc"])).toEqual(["abc", "demo_pkg.data"]);
});
it("identifies the approved import without echoing remote traces or filenames", () => {
  const modules = ["numpy", "cv2"];
  const describe = (reason: unknown, index = 1) => importFailure(modules, { index, reason });
  expect(describe("libGL.so.1")).toContain("cv2 needs the shared library libGL.so.1");
  expect(describe("ModuleNotFoundError")).toContain("cv2 failed with ModuleNotFoundError");
  expect(describe("timeout", 0)).toContain("numpy timed out after 120 seconds");
  expect(describe("exited")).toContain("ended before");
  for (const reason of [
    "secret\n",
    "unknown",
    "/etc/path.so",
    "debug=key",
    {},
    "libGL.so\n",
    "a".repeat(200) + ".so",
  ])
    expect(describe(reason)).toBeUndefined();
  expect(describe("timeout", -1)).toBeUndefined();
  expect(describe("timeout", 2)).toBeUndefined();
});
it("authorizes only the original plan once and on the original connection", async () => {
  const { connection } = setup(preview + '    raise AssertionError("unapproved action")\n');
  await connection.connect();
  const plan = await connection.previewPythonSetup(input, ["demo_pkg"]);
  const count = stub.mock.calls.length;
  await expect(connection.installPythonSetup(structuredClone(plan), vi.fn())).rejects.toThrow(/changed/);
  plan.request.source = "pypi";
  await expect(connection.installPythonSetup(plan, vi.fn())).rejects.toThrow(/changed/);
  plan.request.source = "wheelhouse";
  await expect(connection.installPythonSetup(plan, vi.fn())).rejects.toThrow(/changed/);
  expect(stub.mock.calls).toHaveLength(count);
});
it("refuses an unsupported or mismatched secondary Runner before any setup operation", async () => {
  for (const alt of ['hello["workerTarget"]="a"*64', 'hello["capabilities"].remove("environment.prepare")']) {
    const { connection } = setup(
      handshake +
        `
if os.path.exists("used"):
    ${alt}
open("used","w").close()
send(hello)
sys.stdin.read()
`,
    );
    await connection.connect();
    await expect(connection.previewPythonSetup(input, [])).rejects.toThrow(/same SSH device/);
    expect(connection.connected).toBe(true);
  }
});
it("cancels a stalled setup probe without losing the parent SSH session", async () => {
  const { connection, dir } = setup(
    handshake +
      `
send(hello)
assert read()["method"]=="device.runtime"
open("probing","w").close()
sys.stdin.read()
`,
  );
  await connection.connect();
  const controller = new AbortController();
  const pending = connection.previewPythonSetup(input, [], controller.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "probing"))).toBe(true), { timeout: 3000 });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(connection.connected).toBe(true);
});
it("stops before installation on insufficient space, without interrupting the project connection", async () => {
  const { connection } = setup(
    preview +
      `
    assert p["action"]=="fetch"
    send(dict(index=0,reused=False,bytes=340,expandedBytes=680,freeBytes=500),idx)
`,
  );
  await connection.connect();
  const plan = await connection.previewPythonSetup(input, []);
  const events: PythonSetupProgress[] = [];
  await expect(connection.installPythonSetup(plan, (e) => events.push(e))).rejects.toThrow(/space/);
  expect(events.map((e) => e.phase)).toEqual(["fetch"]);
  expect(connection.connected).toBe(true);
});
it("runs the real offline Runner, resumes a canceled plan, and rechecks an existing environment without the source", async () => {
  const { connection, dir } = setup();
  const tests = fileURLToPath(new URL("../../../tests/integration/", import.meta.url));
  await promisify(execFile)("/usr/bin/python3", [
    "-I",
    "-B",
    "-c",
    `
from pathlib import Path
import sys
sys.path.insert(0,sys.argv[1])
from fixture_wheel import wheel
root=Path(sys.argv[2])
wheel(root,requires="helper-pkg>=1")
from zipfile import ZipFile
with ZipFile(wheel(root,"helper_pkg"),"a") as z:
    z.writestr("helper_pkg/native.py", "raise ImportError('libGL.so.1: cannot open shared object file: private path')")
    z.writestr("helper_pkg/indirect.py", "import jetanvil_uninstalled_lib")
    z.writestr("helper_pkg/early.py", "import os; os._exit(0)")
`,
    tests,
    dir,
  ]);
  await connection.connect();
  const first = await connection.previewPythonSetup(input, ["demo_pkg", "helper_pkg"]);
  expect(first.wheels.map((w) => w.name)).toEqual(["demo-pkg", "helper-pkg"]);
  expect(existsSync(join(dir, ".jetanvil/environments"))).toBe(false);
  const controller = new AbortController();
  await expect(
    connection.installPythonSetup(
      first,
      (event) => {
        if (event.phase === "verified") controller.abort();
      },
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(connection.connected).toBe(true);
  const second = await connection.previewPythonSetup(input, first.imports);
  const events: PythonSetupProgress[] = [];
  const ready = await connection.installPythonSetup(second, (e) => events.push(e));
  expect(ready.status).toBe("ready");
  expect(events.map((e) => e.phase)).toEqual(["fetch", "verified", "fetch", "verified", "install"]);
  expect(events[1]).toMatchObject({ reused: true, name: "demo-pkg" });
  expect(events[3]).toMatchObject({ reused: false, name: "helper-pkg" });
  rmSync(join(dir, ".jetanvil/wheels"), { recursive: true });
  const reuse = await connection.previewPythonSetup(second.request, first.imports);
  expect(reuse.wheels).toEqual([]);
  await expect(connection.installPythonSetup(reuse, vi.fn())).resolves.toMatchObject({
    reused: true,
    fingerprint: ready.fingerprint,
  });
  for (const [name, message] of [
    ["native", "needs the shared library libGL.so.1."],
    ["indirect", "needs the Python module jetanvil_uninstalled_lib."],
    ["early", "ended before the module finished loading."],
  ] as const) {
    const plan = await connection.previewPythonSetup(second.request, ["demo_pkg", "helper_pkg." + name]);
    await expect(connection.installPythonSetup(plan, vi.fn())).rejects.toMatchObject({
      message: "Python import check for helper_pkg." + name + " " + message,
    });
  }
  const broken = await connection.previewPythonSetup(second.request, ["not_an_installed_module_jetanvil"]);
  await expect(connection.installPythonSetup(broken, vi.fn())).rejects.toThrow(
    /import check for not_an_installed_module_jetanvil failed with ModuleNotFoundError/,
  );
  expect(connection.connected).toBe(true);
}, 60000);
