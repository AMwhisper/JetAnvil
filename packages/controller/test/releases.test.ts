import { prelude, session, setup, stub } from "./ssh-peer.ts";
import { withPythonLock, type PythonLockInput } from "@jetanvil/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ProjectTransport, type DeploymentBinding, type ProjectTarget } from "../src/index.ts";
import { deploymentBinding, historyResult, verifiedRelease } from "../src/releases.ts";

const target: ProjectTarget = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  directory: "apps/demo",
  environment: "dev",
};
const releaseId = "a".repeat(64);
const current = "b".repeat(64);
const selection = { ...target, expectedCurrent: current, releaseId };
const pythonEnvironment: PythonLockInput = {
  mode: "isolated",
  source: "wheelhouse",
  requirements: ["demo-pkg>=1"],
  lock: {
    pythonVersion: "3.10.12",
    platform: "linux-aarch64",
    packages: [{ name: "demo-pkg", version: "1.2", sha256: "c".repeat(64) }],
  },
};
const lockDigest = withPythonLock(undefined, target.projectId, target.environment, pythonEnvironment).python!
  .dev!.digest;
const locked = { kind: "locked", pythonEnvironment, lockDigest } satisfies DeploymentBinding;
const source = { kind: "source" } as const;
const file = { path: "app.py", executable: false, sha256: "d".repeat(64), size: 10 };
const files = [file];
const verified = { ...target, releaseId, current, files, binding: locked };
const signal = new AbortController().signal;
const sources = [{ source: "app.py", path: "app.py" }];
const peer =
  prelude +
  String.raw`
hello["capabilities"].extend(["project.history","project.verify","project.rollback"])
`;

it("keeps legacy SSH peers usable but never drops an explicit binding", async () => {
  const { connection, dir } = setup(session + "send(request['params'],2)\nsys.stdin.read()");
  await connection.connect();
  const transport = new ProjectTransport(connection, dir);
  await expect(transport.preview(target, sources, signal, undefined, source)).rejects.toThrow(/lacks/);
  await expect(connection.projectHistory(target)).rejects.toThrow(/lacks/);
  await expect(connection.verifyRelease(selection)).rejects.toThrow(/lacks/);
  await expect(connection.rollbackRelease(selection)).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("copies the lock before hashing and pins it to the reviewed manifest and project identity", async () => {
  const { connection, dir } = setup(
    peer +
      String.raw`
send(hello)
preview=read()
manifest=preview["params"]
assert preview["method"]=="project.status"
assert manifest["binding"]==${JSON.stringify(locked)}
result={"directory":manifest["directory"],"current":True,"previous":"b"*64,"needed":[],"removed":[]}
send(result,2)
deploy=read()
assert deploy["method"]=="project.begin" and deploy["params"]==manifest
send(result,3)
sys.stdin.read()
`,
  );
  await connection.connect();
  const transport = new ProjectTransport(connection, dir);
  writeFileSync(join(dir, "app.py"), "print(42)");
  const editable = structuredClone(locked);
  const preview = await transport.preview(
    target,
    sources,
    signal,
    () => {
      editable.pythonEnvironment.lock.packages[0]!.version = "2.0";
    },
    editable,
  );
  expect(preview.binding).toEqual(locked);
  for (const changed of [undefined, source, { kind: "unlocked" } as const, editable])
    await expect(transport.sync(target, sources, preview, signal, undefined, changed)).rejects.toThrow();
  const updated = withPythonLock(undefined, target.projectId, target.environment, editable.pythonEnvironment);
  editable.lockDigest = updated.python!.dev!.digest;
  await expect(transport.sync(target, sources, preview, signal, undefined, editable)).rejects.toThrow(
    /Preview/,
  );
  preview.binding = source;
  await expect(transport.sync(target, sources, preview, signal, undefined, locked)).rejects.toThrow(
    /Preview/,
  );
  preview.binding = locked;
  await expect(transport.sync(target, sources, preview, signal, undefined, locked)).resolves.toMatchObject({
    current: true,
    binding: locked,
    uploaded: [],
  });
  for (const change of [{ environment: "release" }, { projectId: "3bd091d2-ab4c-43b3-a3af-ba5a513cce31" }])
    expect(() => deploymentBinding({ ...target, ...change }, locked)).toThrow(/lock/);
});

it("binds the actual installation separately from the package source recorded by the lock", () => {
  const online = { ...pythonEnvironment, source: "pypi" as const };
  const pypiLock = withPythonLock(undefined, target.projectId, target.environment, online);
  const offlineInstall = {
    ...locked,
    lockDigest: pypiLock.python!.dev!.digest,
    lockSource: "pypi",
  } satisfies DeploymentBinding;
  const onlineInstall = {
    ...locked,
    pythonEnvironment: online,
    lockSource: "wheelhouse",
  } satisfies DeploymentBinding;
  for (const binding of [offlineInstall, onlineInstall]) {
    expect(deploymentBinding(target, binding)).toEqual(binding);
    expect(verifiedRelease("project.verify", selection, { ...verified, binding }).binding).toEqual(binding);
  }
  for (const invalid of [
    { ...source, lockSource: "pypi" },
    { kind: "unlocked", lockSource: "wheelhouse" },
    { ...locked, lockSource: "pypi" },
    { ...locked, lockSource: "wheelhouse" },
    { ...locked, lockSource: "other" },
    { ...locked, lockSource: undefined },
    { ...locked, lockDigest: offlineInstall.lockDigest },
  ])
    expect(() => deploymentBinding(target, invalid)).toThrow();
});

it("accepts bounded, newest-first history including legacy or skipped damaged entries", () => {
  const latest = { releaseId: current, createdAt: 123, files: 1, bytes: 10, kind: "source" };
  const prior = {
    ...latest,
    releaseId,
    kind: "locked",
    pythonVersion: "3.10.12",
    packageCount: 1,
    lockDigest,
  };
  const legacy = { ...latest, releaseId: "e".repeat(64), createdAt: 0, kind: "legacy" };
  const history = { ...target, current, releases: [latest, prior, legacy], skipped: 0 };
  expect(historyResult(target, history)).toEqual(history);
  expect(historyResult(target, { ...history, releases: [prior], skipped: 1 }).current).toBe(current);
  for (const change of [
    { environment: "other" },
    { directory: "elsewhere" },
    { current: "current" },
    { skipped: -1 },
    { releases: [] },
    { releases: [latest, latest] },
    { releases: [legacy, latest] },
    { token: "extra" },
    {
      releases: Array.from({ length: 51 }, (_, i) => ({ ...latest, releaseId: String(i).padStart(64, "0") })),
      current: null,
    },
    ...[
      { createdAt: 0 },
      { createdAt: 9e15 },
      { bytes: -1 },
      { bytes: 8 * 1024 ** 3 + 1 },
      { files: 0 },
      { files: 2001 },
      { kind: "other" },
      { kind: "unlocked" },
      { lockDigest: "bad" },
      { packageCount: 513 },
      { pythonVersion: "3" },
      { path: "extra" },
    ].map((patch) => ({ releases: [latest, { ...prior, ...patch }] })),
  ])
    expect(() => historyResult(target, { ...history, ...change })).toThrow(/history/);
});

it("checks the active pointer, selected manifest and bound lock before returning a verified release", () => {
  expect(verifiedRelease("project.verify", selection, verified)).toEqual(verified);
  const switched = { ...verified, current: releaseId };
  expect(verifiedRelease("project.rollback", selection, switched)).toEqual(switched);
  expect(() => verifiedRelease("project.rollback", selection, verified)).toThrow();
  for (const patch of [
    { current: releaseId },
    { releaseId: current },
    { projectId: "other" },
    { directory: "other" },
    { files: [] },
    { files: Array(2001).fill(file) },
    { files: [file, file] },
    { files: [file, { ...file, path: "app.py/sub" }] },
    { files: [file, { ...file, path: "a" }] },
    ...[
      { path: ".git/config" },
      { path: "../x" },
      { size: -1 },
      { sha256: "1" },
      { executable: 1 },
      { source: "x" },
    ].map((change) => ({ files: [{ ...file, ...change }] })),
    ...[
      undefined,
      { kind: "legacy" },
      { kind: "unlocked" },
      { ...source, lockDigest },
      { ...locked, lockDigest: current },
      { ...locked, pythonEnvironment: { ...pythonEnvironment, lock: undefined } },
    ].map((binding) => ({ binding })),
  ])
    expect(() => verifiedRelease("project.verify", selection, { ...verified, ...patch })).toThrow();
});

it("refuses invalid selections before SSH and requires the peer to confirm the actual switch", async () => {
  const { connection } = setup(
    peer +
      String.raw`
send(hello)
request=read()
assert request["method"]=="project.rollback" and request["params"]==${JSON.stringify(selection)}
send(json.loads('''${JSON.stringify(verified)}'''),2)
sys.stdin.read()
`,
  );
  await connection.connect();
  for (const change of [{ releaseId: current }, { expectedCurrent: "" }, { directory: ".." }, { pid: 1 }])
    await expect(connection.rollbackRelease({ ...selection, ...change })).rejects.toThrow();
  await expect(connection.verifyRelease(selection, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stub).toHaveBeenCalledTimes(1);
  await expect(connection.rollbackRelease(selection)).rejects.toThrow(/verification.*unknown/);
  expect(connection.connected).toBe(true);
});

it("can cancel a slow verification or switch without interrupting other terminals", async () => {
  const { connection, dir } = setup(
    peer +
      String.raw`
hello["capabilities"].extend(["process.start", "process.poll", "process.stop"])
send(hello)
identity={"sessionId":"c"*32}
while line := sys.stdin.buffer.readline():
    request=json.loads(line)
    method,params,idx=request["method"],request["params"],request["id"]
    if method in ("project.verify","project.rollback"):
        open(method,"w").close()
        time.sleep(60)
    elif method=="device.inspect":
        send(params,idx)
    elif method=="process.start":
        send({**identity,"pid":123,"releaseId":params["releaseId"],"mode":params["mode"]},idx)
    elif method=="process.poll":
        send({**identity,"status":"running","output":"","accepted":0},idx)
    elif method=="process.stop":
        send({**identity,"stopped":True},idx)
`,
  );
  await connection.connect();
  const terminal = await connection.startProcess(
    { ...target, releaseId, mode: "shell", cols: 80, rows: 24 },
    vi.fn(),
  );
  for (const method of ["project.verify", "project.rollback"]) {
    const abort = new AbortController();
    const request =
      method === "project.verify"
        ? connection.verifyRelease(selection, abort.signal)
        : connection.rollbackRelease(selection, abort.signal);
    const pending = expect(request).rejects.toMatchObject({
      name: "AbortError",
      ...(method === "project.rollback" && { message: expect.stringMatching(/unknown/) }),
    });
    await vi.waitFor(() => expect(existsSync(join(dir, method))).toBe(true));
    await expect(connection.verifyRelease(selection)).rejects.toThrow(/already/);
    await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
    abort.abort();
    await pending;
  }
  await expect(terminal.stop()).resolves.toEqual({ status: "stopped" });
});

it("deploys, lists, verifies and rolls back a retained release using the bundled Runner", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const root = join(dir, "local");
  mkdirSync(root);
  writeFileSync(join(root, "app.py"), "print('first')");
  const transport = new ProjectTransport(connection, root);
  async function deploy(binding: DeploymentBinding) {
    const plan = await transport.preview(target, sources, signal, undefined, binding);
    return transport.sync(target, sources, plan, signal, undefined, binding);
  }
  await expect(connection.projectHistory(target)).resolves.toEqual({
    ...target,
    current: null,
    releases: [],
    skipped: 0,
  });
  const first = await deploy(source);
  const second = await deploy({ kind: "unlocked" });
  expect(second.uploaded).toEqual([]);
  expect(second.previous).not.toBe(first.previous);
  expect((await transport.preview(target, sources, signal)).current).toBe(true);
  const history = await connection.projectHistory(target);
  expect(history.current).toBe(second.previous);
  expect(history.releases).toHaveLength(2);
  const request = { ...target, releaseId: first.previous!, expectedCurrent: second.previous! };
  await expect(connection.verifyRelease({ ...request, releaseId: second.previous! })).rejects.toThrow(
    /ineligible/,
  );
  await expect(connection.verifyRelease(request)).resolves.toMatchObject({
    files: first.files,
    binding: source,
    current: second.previous,
  });
  await expect(connection.rollbackRelease(request)).resolves.toMatchObject({
    files: first.files,
    current: first.previous,
  });
  await expect(connection.rollbackRelease(request)).rejects.toThrow(/busy or changed/);
  writeFileSync(join(root, "app.py"), "print('latest')");
  const third = await deploy(source);
  await connection.rollbackRelease({ ...request, expectedCurrent: third.previous! });
  expect(readFileSync(join(dir, target.directory, "current", "app.py"), "utf8")).toBe("print('first')");
  await expect(
    connection.verifyRelease({ ...request, expectedCurrent: first.previous! }),
  ).resolves.toMatchObject({ current: first.previous });
});
