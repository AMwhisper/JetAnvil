import { prelude, setup, stub } from "./ssh-peer.ts";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  validateProcessRequest,
  validatePythonEnvironmentSpec,
  validatePythonPackageLock,
  type PythonPackageLock,
  type PythonEnvironmentSpec,
  type RemoteProcessRequest,
} from "../src/index.ts";
import { environmentResolution, environmentResult } from "../src/python-environment.ts";

const project = { projectId: "f0a795f9-763c-47eb-87b5-d44ab65128a2", environment: "dev" };
const spec: PythonEnvironmentSpec = {
  mode: "isolated",
  source: "wheelhouse",
  requirements: ["demo-pkg>=1.2,<2", "abc", "demo-pkg<2", "abc"],
};
const input = { ...project, ...spec };
const shell: RemoteProcessRequest = {
  ...project,
  directory: "apps/demo",
  releaseId: "b".repeat(64),
  cols: 80,
  rows: 24,
  mode: "shell",
  pythonEnvironment: spec,
};
const runtime = { type: "python" as const, entry: "demo.py", args: [], env: {} };
// Precomputed with the Runner's sorted, compact JSON for Python 3.10.12.
const fingerprint = "4d7d786ee65872a2366c11cfd09724880a81b9db8bf3c1542e320c62761eb4d6";
const ready = {
  ...project,
  pythonVersion: "3.10.12",
  fingerprint,
  directory: `/home/jetson/.jetanvil/environments/${project.projectId}/dev/${fingerprint}`,
  status: "ready",
  packages: [
    { name: "abc", version: "5.0+local" },
    { name: "demo-pkg", version: "1.2" },
  ],
  reused: false,
};
const missing = { ...ready, status: "missing", packages: [] };

it("copies the bounded requirement list without losing constraints on the same package", () => {
  const copy = validatePythonEnvironmentSpec(spec);
  expect(copy).toEqual(spec);
  expect(copy.requirements).not.toBe(spec.requirements);
  expect(
    validatePythonEnvironmentSpec({
      mode: "ros2",
      source: "pypi",
      requirements: ["abc==1.0", "abc-123>0,<=2", "abc<1", "a".repeat(256)],
    }),
  ).toMatchObject({ mode: "ros2" });
  expect(
    validatePythonEnvironmentSpec({ ...spec, requirements: Array(128).fill("foo") }).requirements,
  ).toHaveLength(128);
  for (const invalid of [
    null,
    {},
    input,
    { ...spec, source: "url" },
    { ...spec, mode: "shared" },
    { ...spec, path: "/tmp" },
  ])
    expect(() => validatePythonEnvironmentSpec(invalid)).toThrow();
  for (const requirements of [
    null,
    [],
    Array(1),
    Array(129).fill("abc"),
    [null],
    ["a".repeat(257)],
    ["pkg-"],
    ["A"],
    ["abc_def"],
    ["a.b"],
    ["a--b"],
    ["é"],
    ["--user"],
    ["/tmp/file"],
    ["a@https://host"],
    ["a[b]"],
    ["a >=1"],
    ["abc\n"],
    ["abc\u0000"],
    ["a=1"],
    ["a!=1"],
    ["a>=1."],
    ["a<1,"],
    ["a==1.*"],
    ["a==="],
    ["a==v1"],
    ["a==1,2"],
  ])
    expect(() => validatePythonEnvironmentSpec({ ...spec, requirements })).toThrow();
});

it("allows scoped Python launches and shells, blocks binaries and reserved environment overrides", () => {
  for (const request of [
    shell,
    ...(["run", "debug"] as const).map((mode) => ({ ...shell, mode, runtime })),
  ]) {
    const copy = validateProcessRequest(request);
    expect(copy).toEqual(request);
    expect(copy.pythonEnvironment?.requirements).not.toBe(spec.requirements);
  }
  expect(() => validateProcessRequest({ ...shell, pythonEnvironment: undefined })).toThrow();
  expect(() =>
    validateProcessRequest({ ...shell, mode: "run", runtime: { ...runtime, type: "binary" } }),
  ).toThrow(/Python/);
  expect(() =>
    validateProcessRequest({
      ...shell,
      mode: "run",
      runtime: { ...runtime, env: { VIRTUAL_ENV: "/tmp" } },
    }),
  ).toThrow(/reserved/);
});

it("binds the response to the requested project, environment, Python version, source and constraints", () => {
  for (const response of [ready, missing, { ...missing, status: "changed" }])
    expect(environmentResult(input, response, "environment.inspect")).toEqual(response);
  const reused = { ...ready, reused: true };
  expect(environmentResult(input, reused, "environment.install")).toEqual(reused);
  expect(() => environmentResult(input, missing, "environment.install")).toThrow();
  for (const change of [
    { source: "pypi" as const },
    { mode: "system-site" as const },
    { requirements: ["abc"] },
  ])
    expect(() => environmentResult({ ...input, ...change }, ready, "environment.inspect")).toThrow();
  for (const invalid of [
    { projectId: "other" },
    { environment: "prod" },
    { pythonVersion: "3.10.13" },
    { fingerprint: "a".repeat(64) },
    { directory: ready.directory.slice(1) },
    { directory: "/../" + ready.directory.slice(1) },
    { directory: ready.directory + "/bin" },
    { directory: ready.directory.replace("/dev/", "/prod/") },
    { directory: "/\n" + ready.directory },
    { status: "busy" },
    { status: "changed" },
    { reused: true },
    { reused: 1 },
    { extra: "unexpected" },
    { packages: [] },
    { packages: ready.packages.slice(1) },
    { packages: Array(2049).fill({}) },
    ...[
      ready.packages[0],
      null,
      { name: "Mixed_Case", version: "1" },
      { name: "demo", version: "x\n" },
      { name: "demo", version: "a".repeat(129) },
      { name: "demo", version: "1", path: "/tmp" },
    ].map((pkg) => ({ packages: [...ready.packages, pkg] })),
  ])
    expect(() => environmentResult(input, { ...ready, ...invalid }, "environment.inspect")).toThrow(
      /response/,
    );
});

const legacy = prelude + '\nhello["capabilities"].extend(["process.start","process.poll","process.stop"])\n';
const current = legacy + '\nhello["capabilities"].extend(["environment.inspect","environment.install"])\n';
const peer =
  current +
  String.raw`
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="device.inspect":
        send(req["params"],req["id"])
        continue
    if req["method"]=="process.start":
        assert req["params"]==${JSON.stringify(shell)}
        print(json.dumps({"jsonrpc":"2.0","id":req["id"],"error":{"code":-32022,"message":"private"}}))
        continue
    assert req["params"]==${JSON.stringify(input)}
    if req["method"]=="environment.inspect":
        send(json.loads('${JSON.stringify(missing)}'),req["id"])
        continue
    assert req["method"]=="environment.install" and req["id"]==2
`;

it("does not downgrade an environment launch to the system interpreter on legacy peers", async () => {
  const { connection } = setup(legacy + 'send(hello)\nsend(read()["params"],2)\nsys.stdin.read()');
  await connection.connect();
  await expect(connection.inspectEnvironment(input)).rejects.toThrow(/lacks/);
  await expect(connection.installEnvironment(input)).rejects.toThrow(/lacks/);
  await expect(connection.startProcess(shell, () => {})).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("rechecks capabilities on the dedicated connections before checking, installing or launching", async () => {
  const { connection } = setup(
    current +
      String.raw`
if os.path.exists("initialized"):
    hello["capabilities"].remove("environment.install")
open("initialized","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.inspectEnvironment(input, new AbortController().signal)).rejects.toThrow(/lacks/);
  await expect(connection.installEnvironment(input)).rejects.toThrow(/lacks/);
  await expect(connection.startProcess(shell, () => {})).rejects.toThrow(/lacks/);
  expect(stub).toHaveBeenCalledTimes(4);
  expect(connection.connected).toBe(true);
});

it("validates before opening a channel, inspects on the parent and installs from a copied request", async () => {
  const { connection } = setup(peer + `    send(json.loads('${JSON.stringify(ready)}'),2)`);
  await expect(connection.installEnvironment(input)).rejects.toThrow(/Connect/);
  await connection.connect();
  for (const change of [
    { projectId: "other" },
    { environment: ".." },
    { directory: "tmp" },
    { requirements: ["--user"] },
  ]) {
    await expect(connection.inspectEnvironment({ ...input, ...change })).rejects.toThrow();
    await expect(connection.installEnvironment({ ...input, ...change })).rejects.toThrow();
  }
  await expect(connection.inspectEnvironment(input, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(connection.installEnvironment(input, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(connection.inspectEnvironment(input)).resolves.toEqual(missing);
  expect(stub).toHaveBeenCalledTimes(1);
  const request = structuredClone(input);
  const installed = connection.installEnvironment(request);
  request.requirements.push("mutated");
  await expect(installed).resolves.toEqual(ready);
  expect(stub).toHaveBeenCalledTimes(2);
  expect(stub.mock.results[1]?.value.exitCode).toBe(0);
  await expect(connection.startProcess(shell, () => {})).rejects.toThrow(/missing or has changed/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it.each([
  [-32020, /python3-venv/],
  [-32021, /installation failed/],
  [-32022, /missing or has changed/],
  [-32023, /busy/],
  [-32024, /interpreter version or platform/],
] as const)("sanitizes Runner error %s", async (code, expected) => {
  const { connection } = setup(
    peer +
      `    print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"private path"}}))`,
  );
  await connection.connect();
  const failure = await connection.installEnvironment(input).catch((error: Error) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toMatch(expected);
  expect(String(failure)).not.toContain("private");
  expect(connection.connected).toBe(true);
});

it("explains the limit for NumPy where pip would only fail", async () => {
  const fail = `    print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32021,"message":"private path"}}))`;
  const any = (peer + fail).replace(JSON.stringify(input), '{**req["params"]}');
  for (const [mode, expected] of [
    ["ros2", /NumPy major version of the system\. Give numpy a version in jetanvil\.yaml/],
    ["system-site", /and storage\.$/],
  ] as const) {
    const { connection } = setup(any);
    await connection.connect();
    await expect(connection.installEnvironment({ ...input, mode })).rejects.toThrow(expected);
    await connection.close();
  }
});

const blocked =
  peer +
  String.raw`
    open("pending","w").close()
    sys.stdin.read()
    open("eof","w").close()
`;
it("isolates a busy installation, delivers EOF on cancellation and frees the scope", async () => {
  const { connection, dir } = setup(blocked);
  await connection.connect();
  const cancel = new AbortController();
  const first = expect(connection.installEnvironment(input, cancel.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.waitFor(() => expect(existsSync(join(dir, "pending"))).toBe(true));
  await expect(connection.installEnvironment(input)).rejects.toThrow(/already/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  cancel.abort();
  await first;
  expect(existsSync(join(dir, "eof"))).toBe(true);
  const second = expect(connection.installEnvironment(input)).rejects.toMatchObject({ name: "AbortError" });
  await connection.close();
  await second;
  expect(stub).toHaveBeenCalledTimes(3);
  for (const result of stub.mock.results)
    expect(result.value.exitCode ?? result.value.signalCode).not.toBeNull();
});

it("gives a large installation half an hour, then stops it and preserves the parent connection", async () => {
  const { connection, dir } = setup(blocked);
  await connection.connect();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let ended = false;
  const pending = expect(connection.installEnvironment(input).finally(() => (ended = true))).rejects.toThrow(
    /timed out.*state is unknown/,
  );
  await vi.waitFor(() => expect(existsSync(join(dir, "pending"))).toBe(true));
  vi.advanceTimersByTime(1_800_000);
  await new Promise(setImmediate);
  expect(ended).toBe(false);
  vi.advanceTimersByTime(30_000);
  vi.useRealTimers();
  await pending;
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("checks an actual Runner without creating a venv or overwriting an unverified tree", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const result = await connection.inspectEnvironment(input);
  expect(result).toMatchObject({ ...project, status: "missing", packages: [], reused: false });
  expect(result.directory).toBe(
    join(dir, ".jetanvil", "environments", project.projectId, "dev", result.fingerprint),
  );
  expect(existsSync(join(dir, ".jetanvil"))).toBe(false);
  const sorted = { ...input, requirements: [...new Set(input.requirements)].sort() };
  await expect(connection.inspectEnvironment(sorted, new AbortController().signal)).resolves.toEqual(result);
  expect(stub).toHaveBeenCalledTimes(2);
  const second = await connection.inspectEnvironment({
    ...sorted,
    projectId: "3bd091d2-ab4c-43b3-a3af-ba5a513cce31",
  });
  expect(second.fingerprint).not.toBe(result.fingerprint);
  // An empty private HOME has no wheelhouse. The failed operation must remove only its new prefix.
  await expect(connection.installEnvironment(input)).rejects.toThrow(/installation failed/);
  expect(existsSync(result.directory)).toBe(false);
  mkdirSync(result.directory, { mode: 0o700 });
  await expect(connection.inspectEnvironment(input)).resolves.toEqual({ ...result, status: "changed" });
  await expect(connection.installEnvironment(input)).rejects.toThrow(/missing or has changed/);
  expect(existsSync(result.directory)).toBe(true);
  expect(connection.connected).toBe(true);
});

const stalledCheck =
  current +
  String.raw`
send(hello)
session={"sessionId":"c"*32}
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    method,params,idx=req["method"],req["params"],req["id"]
    if method=="environment.inspect":
        assert idx==2
        open("checking","w").close()
        time.sleep(60)
    elif method=="device.inspect":
        send(params,idx)
    elif method=="process.start":
        send({**session,"pid":123,"releaseId":params["releaseId"],"mode":params["mode"]},idx)
    elif method=="process.poll":
        send({**session,"status":"running","output":"","accepted":0},idx)
    elif method=="process.stop":
        send({**session,"stopped":True},idx)
`;

it("interrupts an in-flight environment check without waiting for a response or stopping a PTY", async () => {
  const { connection, dir, notify } = setup(stalledCheck);
  await connection.connect();
  const terminal = await connection.startProcess(shell, vi.fn());
  const control = new AbortController();
  const check = expect(connection.inspectEnvironment(input, control.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.waitFor(() => expect(existsSync(join(dir, "checking"))).toBe(true));
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  control.abort();
  await check;
  expect(stub).toHaveBeenCalledTimes(3);
  expect(stub.mock.results[2]?.value.signalCode).toBe("SIGKILL");
  await expect(terminal.stop()).resolves.toEqual({ status: "stopped" });
  expect(notify).not.toHaveBeenCalled();
  const next = expect(
    connection.inspectEnvironment(input, new AbortController().signal),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  await connection.close();
  await next;
  for (const result of stub.mock.results)
    expect(result.value.exitCode ?? result.value.signalCode).not.toBeNull();
});

it("times out only the dedicated environment check and releases the channel", async () => {
  const { connection, dir } = setup(stalledCheck);
  await connection.connect();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const check = expect(connection.inspectEnvironment(input, new AbortController().signal)).rejects.toThrow(
    /timed out/,
  );
  await vi.waitFor(() => expect(existsSync(join(dir, "checking"))).toBe(true));
  vi.advanceTimersByTime(330_000);
  vi.useRealTimers();
  await check;
  expect(stub.mock.results[1]?.value.signalCode).toBe("SIGKILL");
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

const lockedPackages = [...ready.packages, { name: "helper", version: "0.2.3rc1" }];
const lock: PythonPackageLock = {
  platform: "linux-aarch64",
  pythonVersion: ready.pythonVersion,
  packages: lockedPackages.map((pkg, index) => ({ ...pkg, sha256: String(index).repeat(64) })),
};
const resolution = { ...project, lock };
const lockedInput = { ...input, lock };
const lockedShell = { ...shell, pythonEnvironment: { ...spec, lock } };
// Precomputed with Python json.dumps(sort_keys=True, separators=(",", ":")).
const lockedFingerprint = "6917c839c3916886cf66976decfd094402833384e89e4016fe2b84fa53242885";
const lockedReady = {
  ...ready,
  packages: lockedPackages,
  fingerprint: lockedFingerprint,
  directory: ready.directory.replace(fingerprint, lockedFingerprint),
};

it("checks bounded canonical wheel locks and rejects unknown fields and missing direct requirements", () => {
  const copy = validatePythonPackageLock(lock, input.requirements);
  expect(copy).toEqual(lock);
  expect(copy.packages[0]).not.toBe(lock.packages[0]);
  const [first, second] = lock.packages;
  const group = Array.from({ length: 512 }, (_, i) => ({
    ...first!,
    name: "pkg-" + String(i).padStart(3, "0"),
  }));
  expect(validatePythonPackageLock({ ...lock, packages: group }, ["pkg-000"]).packages).toHaveLength(512);
  expect(() =>
    validatePythonPackageLock({ ...lock, packages: [...group, { ...first!, name: "pkg-512" }] }, ["pkg-000"]),
  ).toThrow();
  for (const invalid of [
    undefined,
    null,
    {},
    { ...lock, path: "/tmp" },
    { ...lock, platform: "linux-../../other" },
    { ...lock, platform: "linux-" },
    { ...lock, pythonVersion: "3.10" },
    { ...lock, pythonVersion: "2.7.0" },
    ...[null, [], [first], [first, first, second], [second, first], [null, ...lock.packages]].map(
      (packages) => ({ ...lock, packages }),
    ),
    ...[
      { name: "Demo_pkg" },
      { name: "d".repeat(257) },
      { version: ">=3" },
      { version: "1\n" },
      { version: "1 @ file:///pkg" },
      { sha256: "F".repeat(64) },
      { sha256: "0".repeat(63) },
      { url: "hidden" },
    ].map((change) => ({ ...lock, packages: [first, { ...second, ...change }] })),
  ]) {
    expect(() => validatePythonEnvironmentSpec({ ...spec, lock: invalid })).toThrow(/lock/);
    expect(() => environmentResolution(input, { ...project, lock: invalid })).toThrow(/lock/);
  }
  for (const change of [{ projectId: "foreign" }, { environment: "release" }, { extra: "unknown" }])
    expect(() => environmentResolution(input, { ...resolution, ...change })).toThrow(/response/);
});

it("matches the canonical locked fingerprint, exact interpreter and full installed closure", () => {
  expect(environmentResult(lockedInput, lockedReady, "environment.install")).toEqual(lockedReady);
  const order = lockedReady.packages.toReversed();
  expect(
    environmentResult(lockedInput, { ...lockedReady, packages: order }, "environment.inspect").packages,
  ).toEqual(order);
  const next = structuredClone(lockedInput);
  next.lock.packages[2]!.sha256 = "f".repeat(64);
  expect(() => environmentResult(next, lockedReady, "environment.inspect")).toThrow(/response/);
  const otherPython = "3d93553be512b6299537aa893762cec6942d6ed470c4402a6a13c73f2bf72679";
  const differentPlatform = { ...lockedInput, lock: { ...lock, platform: "linux-x86_64" } };
  expect(() => environmentResult(differentPlatform, lockedReady, "environment.inspect")).toThrow(/response/);
  for (const result of [
    ready,
    { ...lockedReady, packages: ready.packages },
    { ...lockedReady, packages: [...lockedPackages, { name: "extra", version: "1" }] },
    { ...lockedReady, packages: [...ready.packages, { name: "helper", version: "0.2.3" }] },
    {
      ...lockedReady,
      pythonVersion: "3.11.1",
      fingerprint: otherPython,
      directory: ready.directory.replace(fingerprint, otherPython),
    },
  ])
    expect(() => environmentResult(lockedInput, result, "environment.inspect")).toThrow(/response/);
});

const supportsLocks = current + '\nhello["capabilities"].append("environment.resolve")\n';
it.each([false, true])(
  "never sends a lock or resolution to a peer without lock support (secondary only: %s)",
  async (secondary) => {
    const { connection } = setup(
      current +
        (secondary
          ? `
if not os.path.exists("initialized"):
    hello["capabilities"].append("environment.resolve")
open("initialized","w").close()
`
          : "") +
        "send(hello)\nsys.stdin.read()",
    );
    await connection.connect();
    await expect(connection.resolveEnvironment(input)).rejects.toThrow(/lacks.*lock/);
    await expect(connection.inspectEnvironment(lockedInput, new AbortController().signal)).rejects.toThrow(
      /lacks.*lock/,
    );
    await expect(connection.installEnvironment(lockedInput)).rejects.toThrow(/lacks.*lock/);
    await expect(connection.startProcess(lockedShell, vi.fn())).rejects.toThrow(/lacks.*lock/);
    expect(stub).toHaveBeenCalledTimes(secondary ? 5 : 1);
    expect(connection.connected).toBe(true);
  },
);

it("resolves a new candidate separately and sends the copied lock on install, inspect and process start", async () => {
  const { connection } = setup(
    supportsLocks +
      `
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    method,params,idx=req["method"],req["params"],req["id"]
    if method=="environment.resolve":
        assert idx==2 and params==${JSON.stringify(input)}
        send(${JSON.stringify(resolution)},idx)
    elif method=="process.start":
        assert params==${JSON.stringify(lockedShell)}
        print(json.dumps({"jsonrpc":"2.0","id":idx,"error":{"code":-32022,"message":"private"}}))
    else:
        assert method in ("environment.inspect","environment.install")
        assert params==${JSON.stringify(lockedInput)}
        send(json.loads('${JSON.stringify(lockedReady)}'),idx)
`,
  );
  await connection.connect();
  await expect(connection.resolveEnvironment(lockedInput)).rejects.toThrow(/existing lock/);
  await expect(connection.resolveEnvironment(input, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  const candidate = await connection.resolveEnvironment(input);
  expect(candidate).toEqual(resolution);
  const installing = connection.installEnvironment({ ...input, lock: candidate.lock });
  candidate.lock.packages[0]!.version = "9";
  await expect(installing).resolves.toEqual(lockedReady);
  await expect(connection.inspectEnvironment(lockedInput)).resolves.toEqual(lockedReady);
  await expect(connection.startProcess(lockedShell, vi.fn())).rejects.toThrow(/missing or has changed/);
  expect(stub).toHaveBeenCalledTimes(4);
  expect(connection.connected).toBe(true);
});

it("cancels wheel resolution cleanly without blocking the parent connection", async () => {
  const { connection, dir } = setup(
    supportsLocks +
      `
send(hello)
req=read()
if req["method"]=="environment.resolve":
    open("pending","w").close()
    sys.stdin.read()
    open("eof","w").close()
else:
    send(req["params"],req["id"])
    sys.stdin.read()
`,
  );
  await connection.connect();
  const control = new AbortController();
  const running = expect(connection.resolveEnvironment(input, control.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.waitFor(() => expect(existsSync(join(dir, "pending"))).toBe(true));
  await expect(connection.resolveEnvironment(input)).rejects.toThrow(/already/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  control.abort();
  await running;
  expect(existsSync(join(dir, "eof"))).toBe(true);
  expect(connection.connected).toBe(true);
});
