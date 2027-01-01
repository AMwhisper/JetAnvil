import { prelude, session, setup, stub } from "./ssh-peer.ts";
import { withPythonLock, type PythonLockInput } from "@jetanvil/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  ProjectTransport,
  validateReleaseMetadata,
  type DeploymentBinding,
  type ProjectTarget,
} from "../src/index.ts";
import {
  comparisonResult,
  deleteResult,
  deploymentBinding,
  historyResult,
  stableResult,
  verifiedRelease,
} from "../src/releases.ts";

const target: ProjectTarget = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  directory: "apps/demo",
  environment: "dev",
};
const releaseId = "a".repeat(64);
const current = "b".repeat(64);
const selection = { ...target, expectedCurrent: current, releaseId };
const metadata = { name: "Camera replay", notes: "FPS test", commit: "a".repeat(40), dirty: false };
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
const managedPeer =
  peer + '\nhello["capabilities"].extend(["project.stable","project.delete","project.compare"])\n';

it("preserves older history access without silently sending unsupported actions or metadata", async () => {
  const { connection, dir } = setup(
    peer +
      String.raw`
send(hello)
request=read()
assert request["method"] == "project.history"
send({**request["params"],"current":None,"releases":[],"skipped":0},2)
sys.stdin.read()
`,
  );
  await connection.connect();
  const transport = new ProjectTransport(connection, dir);
  await expect(
    transport.preview(target, sources, signal, undefined, source, undefined, metadata),
  ).rejects.toThrow(/lacks/);
  await expect(connection.setReleaseStable({ ...selection, stable: true })).rejects.toThrow(/lacks/);
  await expect(connection.deleteRelease(selection)).rejects.toThrow(/lacks/);
  await expect(connection.compareReleaseFile({ ...selection, path: file.path })).rejects.toThrow(/lacks/);
  await expect(connection.projectHistory(target)).resolves.toMatchObject({ current: null, releases: [] });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("counts Unicode code points, accepts both Git object formats and rejects ambiguous metadata", () => {
  for (const valid of [
    {},
    metadata,
    { git: "no-commits" },
    { git: "not-tracked" },
    { git: "unavailable" },
    { name: "🚀".repeat(80), notes: "文".repeat(500), commit: current, dirty: true },
  ])
    expect(validateReleaseMetadata(valid)).toEqual(valid);
  for (const invalid of [
    null,
    [],
    new Date(),
    { extra: "unknown" },
    { name: undefined },
    { name: "" },
    { name: "🚀".repeat(81) },
    { name: "v1 " },
    { notes: "\uFEFFtest" },
    { name: "a\nb" },
    { notes: "a\u0085b" },
    { notes: "a\u2028b" },
    { name: "a\uD800b" },
    { notes: "n".repeat(501) },
    { notes: 1 },
    { dirty: false },
    { git: "unknown" },
    { git: null },
    { git: ["unavailable"] },
    { git: "no-commits", dirty: false },
    { git: "not-tracked", commit: current },
    { git: "unavailable", ...metadata },
    { ...metadata, dirty: 1 },
    { commit: "A".repeat(40) },
    { commit: "1".repeat(41) },
  ])
    expect(() => validateReleaseMetadata(invalid)).toThrow(/metadata/);
});

it("pins deployment details to the preview before hashing, including an unchanged deployment", async () => {
  const { connection, dir } = setup(
    managedPeer +
      String.raw`
send(hello)
preview=read()
assert preview["method"]=="project.status"
manifest=preview["params"]
assert manifest["metadata"]=={"name":"Camera replay","notes":"FPS test","commit":"a"*40,"dirty":False}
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
  const editable = { ...metadata };
  const plan = await transport.preview(
    target,
    sources,
    signal,
    () => {
      editable.notes = "changed";
    },
    source,
    "demo",
    editable,
  );
  expect(plan.metadata).toEqual(metadata);
  const sync = (details?: typeof metadata) =>
    transport.sync(target, sources, plan, signal, undefined, source, "demo", details);
  for (const changed of [undefined, editable, { ...metadata, dirty: true }, { ...metadata, commit: current }])
    await expect(sync(changed)).rejects.toThrow(/Preview/);
  plan.metadata!.name = "changed";
  await expect(sync(metadata)).rejects.toThrow(/Preview/);
  plan.metadata!.name = metadata.name;
  await expect(sync(metadata)).resolves.toMatchObject({ current: true, metadata, uploaded: [] });
});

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
  const numbered = { ...latest, number: 3, stable: true, metadata };
  const history = { ...target, current, releases: [numbered, prior, legacy], skipped: 0 };
  expect(historyResult(target, history)).toEqual(history);
  expect(historyResult(target, { ...history, releases: [prior], skipped: 1 }).current).toBe(current);
  for (const change of [
    { environment: "other" },
    { directory: "elsewhere" },
    { current: "current" },
    { skipped: -1 },
    { releases: [] },
    { releases: [latest, latest] },
    { releases: [numbered, { ...prior, number: 3 }] },
    ...[0, 1.5, Number.MAX_SAFE_INTEGER + 1].map((number) => ({ releases: [{ ...numbered, number }] })),
    { releases: [{ ...numbered, stable: false }] },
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
  expect(() =>
    historyResult(target, { ...history, releases: [{ ...numbered, metadata: { dirty: true } }] }),
  ).toThrow(/metadata/);
});

it("checks both trees of a rollback diff and keeps an unavailable baseline distinct from no changes", () => {
  const diff = [
    { path: "app.py", kind: "added" },
    { path: "app.py/old", kind: "removed" },
    { path: "bin", kind: "mode" },
    { path: "config", kind: "modified" },
  ];
  const candidate = { ...verified, files: ["app.py", "bin", "config"].map((path) => ({ ...file, path })) };
  for (const changes of [diff, []])
    expect(verifiedRelease("project.verify", selection, { ...candidate, diff: changes }).diff).toEqual(
      changes,
    );
  expect(verifiedRelease("project.verify", selection, candidate).diff).toBeUndefined();
  for (const changes of [
    null,
    [...diff].reverse(),
    [...diff, diff[3]],
    [diff[1]],
    [{ ...diff[2], extra: true }],
    [{ path: "missing", kind: "modified" }],
    [{ path: "bin", kind: "removed" }],
    [{ path: "../other", kind: "removed" }],
    [{ path: "bin", kind: "unknown" }],
  ])
    expect(() => verifiedRelease("project.verify", selection, { ...candidate, diff: changes })).toThrow();
  expect(() =>
    verifiedRelease("project.rollback", selection, { ...candidate, current: releaseId, diff }),
  ).toThrow();
  expect(() =>
    verifiedRelease(
      "project.verify",
      { ...selection, releaseId: current },
      { ...candidate, releaseId: current, diff: [] },
    ),
  ).toThrow();
});

it("rejects dangerous or ambiguous release actions before opening SSH and checks exact acknowledgements", async () => {
  const { connection } = setup(managedPeer + "send(hello)\nsys.stdin.read()");
  await connection.connect();
  const stable = { ...selection, stable: true };
  const compare = { ...selection, path: file.path };
  await expect(
    connection.setReleaseStable({ ...selection, stable: 1 as unknown as boolean }),
  ).rejects.toThrow();
  await expect(connection.deleteRelease({ ...selection, releaseId: current })).rejects.toThrow();
  await expect(connection.deleteRelease(stable)).rejects.toThrow();
  await expect(connection.compareReleaseFile({ ...compare, releaseId: current })).rejects.toThrow();
  await expect(connection.compareReleaseFile({ ...compare, path: ".ssh/id_rsa" })).rejects.toThrow();
  expect(stub).toHaveBeenCalledTimes(1);
  const identity = { ...target, current, releaseId };
  expect(() => stableResult(stable, { ...identity, stable: false })).toThrow();
  expect(() => deleteResult(selection, { ...identity, deleted: 1 })).toThrow();
  const valid = { ...identity, path: file.path, before: null, after: "" };
  expect(comparisonResult(compare, valid)).toEqual(valid);
  for (const change of [
    { releaseId: current },
    { current: releaseId },
    { extra: 1 },
    { environment: "prod" },
  ]) {
    expect(() => stableResult(stable, { ...identity, stable: true, ...change })).toThrow();
    expect(() => deleteResult(selection, { ...identity, deleted: true, ...change })).toThrow();
    expect(() => comparisonResult(compare, { ...valid, ...change })).toThrow();
  }
  for (const patch of [
    { path: "elsewhere" },
    { after: null },
    { before: "" },
    { before: undefined },
    { before: "\0" },
    { after: "\uD800" },
    { after: "é".repeat(128 * 1024 + 1) },
  ])
    expect(() => comparisonResult(compare, { ...valid, ...patch })).toThrow();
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

it("takes the nodes of a release only from its own executables", () => {
  const node = { ...file, path: "ros/lib/pkg/node", executable: true };
  const release = { ...verified, files: [file, node] };
  for (const nodes of [[], [node.path]])
    for (const method of ["project.verify", "project.rollback"] as const) {
      const value = { ...release, nodes, current: method === "project.verify" ? current : releaseId };
      expect(verifiedRelease(method, selection, value)).toEqual(value);
    }
  for (const nodes of [
    [file.path],
    ["ros/lib/pkg/other"],
    [node.path, node.path],
    [1],
    ["../x"],
    node.path,
    null,
  ])
    expect(() => verifiedRelease("project.verify", selection, { ...release, nodes })).toThrow();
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

it("binds missing Git provenance to the preview and keeps it when HEAD first appears", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const root = join(dir, "local");
  mkdirSync(root);
  writeFileSync(join(root, file.path), "first");
  const transport = new ProjectTransport(connection, root);
  const unborn = { git: "no-commits", name: "Before initial commit" } as const;
  const plan = await transport.preview(target, sources, signal, undefined, source, undefined, unborn);
  await expect(
    transport.sync(target, sources, plan, signal, undefined, source, undefined, {
      name: unborn.name,
      git: "not-tracked",
    }),
  ).rejects.toThrow(/Preview/);
  await expect(
    transport.sync(target, sources, plan, signal, undefined, source, undefined, {
      name: unborn.name,
      commit: metadata.commit,
      dirty: false,
    }),
  ).rejects.toThrow(/Preview/);
  const first = await transport.sync(target, sources, plan, signal, undefined, source, undefined, unborn);
  const fresh = await transport.preview(target, sources, signal, undefined, source, undefined, metadata);
  expect(fresh).toMatchObject({ current: true, previous: first.previous, metadata });
  expect((await connection.projectHistory(target)).releases).toMatchObject([
    { releaseId: first.previous, metadata: unborn },
  ]);
});

it("manages numbered releases and opens verified text diffs with the bundled Runner", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const root = join(dir, "local");
  mkdirSync(root);
  const transport = new ProjectTransport(connection, root);
  async function deploy(content: string) {
    writeFileSync(join(root, file.path), content);
    const plan = await transport.preview(target, sources, signal, undefined, source, "demo", metadata);
    const result = await transport.sync(target, sources, plan, signal, undefined, source, "demo", metadata);
    return result.previous!;
  }
  const first = await deploy("first");
  expect(await deploy("first")).toBe(first);
  const second = await deploy("second");
  const request = { ...target, releaseId: first, expectedCurrent: second };
  await expect(connection.verifyRelease(request)).resolves.toMatchObject({
    diff: [{ path: file.path, kind: "modified" }],
  });
  await expect(connection.compareReleaseFile({ ...request, path: file.path })).resolves.toEqual({
    ...target,
    releaseId: first,
    current: second,
    path: file.path,
    before: "second",
    after: "first",
  });
  await expect(connection.compareReleaseFile({ ...request, path: "missing" })).rejects.toThrow(
    /Text comparison unavailable/,
  );
  await connection.setReleaseStable({ ...request, stable: true });
  expect((await connection.projectHistory(target)).releases).toMatchObject([
    { number: 2, releaseId: second, metadata },
    { number: 1, releaseId: first, metadata, stable: true },
  ]);
  await expect(connection.deleteRelease(request)).rejects.toThrow(/protected/);
  await connection.rollbackRelease(request);
  const stale = { ...target, releaseId: second, expectedCurrent: first };
  await expect(connection.deleteRelease(stale)).resolves.toEqual({
    ...target,
    current: first,
    releaseId: second,
    deleted: true,
  });
  const third = await deploy("third");
  expect((await connection.projectHistory(target)).releases).toMatchObject([
    { number: 3, releaseId: third, metadata },
    { number: 1, releaseId: first, stable: true },
  ]);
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

it("checks the release verification channel against the original login", async () => {
  const { connection, dir } = setup(
    peer +
      String.raw`
main=not os.path.exists("main")
open("main","w").close()
hello["workerTarget"]=("a" if main else "b")*64
send(hello)
if not main and sys.stdin.buffer.readline():
    open("unexpected","w").close()
sys.stdin.read()
`,
  );
  await connection.connect();
  const endpoint = connection.setupTargetId;
  expect(endpoint).toMatch(/^[a-f0-9]{64}$/);
  expect(endpoint).not.toBe("a".repeat(64));
  await expect(connection.verifyRelease(selection)).rejects.toThrow("different SSH target");
  expect(existsSync(join(dir, "unexpected"))).toBe(false);
  expect(connection.connected).toBe(true);
});

it("retains the SSH destination across boots without reusing an old live connection", async () => {
  const login = async (boot: string) => {
    const { connection } = setup(
      peer + '\nhello["workerTarget"]="' + boot.repeat(64) + '"\nsend(hello)\nsys.stdin.read()\n',
    );
    await connection.connect();
    const id = connection.setupTargetId;
    await connection.close();
    return id;
  };
  const first = await login("a");
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  expect(await login("b")).toBe(first);
});
