import { prelude, setup, stub } from "./ssh-peer.ts";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { aptRequest, aptResult, type AptPlan } from "../src/apt.ts";

const python = { name: "python3", constraints: [">=3.10", "<<4"], allowChanges: false };
const reader = { name: "ros-humble-reader", constraints: [">>1:3.0~beta", "<=1:4.0"], allowChanges: true };
const request = { requirements: [python, reader] };
const installed = { name: python.name, status: "installed" as const, installed: "3.10.12-1ubuntu0.3" };
const version = "1:3.0-2+deb12u1";
const absent = { name: reader.name, status: "missing" as const, candidate: version };
const direct = { name: reader.name, version };
const transit = { name: "libhelper0", version: "3.2-1" };
const missing: AptPlan = {
  status: "missing",
  architecture: "arm64",
  digest: "a".repeat(64),
  packages: [installed, absent],
  install: [transit, direct],
};
const install = { ...request, digest: missing.digest };
const approved = { ...request, plan: missing };
const ready: AptPlan = {
  ...missing,
  status: "ready",
  digest: "b".repeat(64),
  packages: [{ name: reader.name, status: "installed", installed: version }, installed],
  install: [],
};
const blocked: AptPlan = {
  ...missing,
  status: "blocked",
  packages: [installed, { name: reader.name, status: "held" }],
  install: [],
  reason: "A requested package is held.",
};

it("copies only bounded canonical Debian requirements, excluding commands, sources, flags and duplicate names", () => {
  const copy = aptRequest("apt.inspect", request);
  expect(copy).toEqual(request);
  expect(copy.requirements[0]?.constraints).not.toBe(python.constraints);
  for (const requirements of [
    undefined,
    [],
    Array(1),
    Array(129).fill(python),
    [python, python],
    ...[
      "-y",
      "a",
      "lib+",
      "apt-",
      "pkg:arm64",
      "foo.*",
      "a b",
      "x.deb/path",
      "../foo",
      "demo\n",
      "MY_PACKAGE",
      "a".repeat(129),
    ].map((name) => [{ ...python, name }]),
    ...[
      null,
      Array(1),
      Array(33).fill("=1"),
      ["=1", "=1"],
      ["=0:abc"],
      ["=3.10-"],
      [">1"],
      ["==2"],
      ["=2,=3"],
      ["<= 2"],
      ["=2\n"],
      ["=" + "1".repeat(129)],
    ].map((constraints) => [{ ...python, constraints }]),
    [{ ...python, allowChanges: "true" }],
    [{ ...python, path: "/tmp/pkg.deb" }],
  ])
    expect(() => aptRequest("apt.inspect", { requirements })).toThrow();
  expect(() => aptRequest("apt.inspect", install)).toThrow();
  expect(() => aptRequest("apt.install", { ...install, flags: ["--allow-downgrades"] }, approved)).toThrow();
  expect(() => aptRequest("apt.install", { ...install, digest: "x" }, approved)).toThrow();
  const locked = { requirements: [python, { ...reader, allowChanges: false }] };
  expect(() =>
    aptRequest("apt.install", { ...locked, digest: missing.digest }, { ...locked, plan: missing }),
  ).toThrow(/allow system changes/);
  expect(aptRequest("apt.install", install, approved)).toEqual(install);
});

it("validates coverage, Debian bounds and exact direct/transitive install pins", () => {
  for (const result of [missing, ready, blocked]) expect(aptResult(request, result)).toEqual(result);
  for (const patch of [
    { architecture: "amd64 -y" },
    { digest: "other" },
    { status: "upgrading" },
    { flags: ["--yes"] },
    { status: "ready" },
    { status: "blocked", install: [] },
    { reason: "unrequested" },
    { packages: [absent] },
    { packages: [absent, absent] },
    { packages: [installed, { ...absent, name: "other" }] },
    { packages: [{ ...installed, installed: "3.9.9" }, absent] },
    {
      packages: [installed, { ...absent, candidate: "1:3.0~beta" }],
      install: [{ ...direct, version: "1:3.0~beta" }],
    },
    { packages: [installed, { ...absent, installed: "1.0" }] },
    { packages: [installed, { ...absent, status: "conflict" }] },
    { packages: [installed, { ...absent, unsafe: true }] },
    { packages: [installed, { ...absent, candidate: null }] },
    { install: [] },
    { install: [transit] },
    { install: [direct, direct] },
    { install: [{ ...direct, version: "1:3.1" }] },
    { install: [direct, { name: python.name, version: "3.11" }] },
    { install: [direct, { name: "--fix-broken", version: "4" }] },
    { install: [direct, { ...transit, version: "1-" }] },
    { install: [direct, { ...transit, flag: "-y" }] },
    { install: Array(513).fill(direct) },
  ])
    expect(() => aptResult(request, { ...missing, ...patch })).toThrow(/APT plan/);
  for (const reason of [
    undefined,
    "",
    " ",
    "invalid\n",
    "a".repeat(513),
    "https://private/",
    "Failed at /tmp/repo",
  ])
    expect(() => aptResult(request, { ...blocked, reason })).toThrow();
  expect(() => aptResult(request, { ...ready, packages: [installed, absent] })).toThrow();
});

it("requires a verified post-install inventory on the reviewed architecture with every direct pin unchanged", () => {
  expect(aptResult(request, ready, approved)).toEqual(ready);
  for (const result of [
    missing,
    blocked,
    { ...ready, architecture: "amd64" },
    { ...ready, packages: [{ ...ready.packages[0], installed: "1:3.2" }, installed] },
    { ...ready, packages: [ready.packages[0], { ...installed, installed: "3.11" }] },
  ])
    expect(() => aptResult(request, result, approved)).toThrow(/APT plan/);
});

const methods = 'hello["capabilities"] += ["apt.inspect", "apt.install"]\n';
const peer =
  prelude +
  methods +
  String.raw`
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="device.inspect":
        send(req["params"],req["id"])
        continue
    assert req["id"]==2
    if req["method"]=="apt.inspect":
        assert req["params"]==json.loads('${JSON.stringify(request)}')
        send(json.loads('${JSON.stringify(missing)}'),2)
        continue
    assert req["method"]=="apt.install"
    assert req["params"]==json.loads('${JSON.stringify(install)}')
`;
const success = "    send(json.loads('" + JSON.stringify(ready) + "'),2)\n";

it("refuses legacy runners, including capability loss on the independent channel", async () => {
  const legacy = setup(prelude + 'send(hello)\nsend(read()["params"],2)\nsys.stdin.read()');
  await legacy.connection.connect();
  await expect(legacy.connection.inspectApt(request)).rejects.toThrow(/lacks APT/);
  await expect(legacy.connection.installApt(install)).rejects.toThrow(/lacks APT/);
  await expect(legacy.connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(1);
  const { connection } = setup(
    prelude +
      methods +
      String.raw`
if os.path.exists("init"):
    hello["capabilities"].remove("apt.install")
open("init","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.inspectApt(request)).rejects.toThrow(/lacks APT/);
  expect(connection.connected).toBe(true);
});

it("consumes a single review on the same connection, copies both directions and rejects stale or canceled writes", async () => {
  const { connection: c } = setup(peer + success);
  await expect(c.inspectApt(request)).rejects.toThrow(/Connect/);
  await c.connect();
  await expect(c.inspectApt({ requirements: [] })).rejects.toThrow();
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  expect(stub).toHaveBeenCalledTimes(1);
  const input = structuredClone(request);
  const pending = c.inspectApt(input);
  input.requirements[1]!.constraints.push("=3");
  const reviewed = await pending;
  expect(reviewed).toEqual(missing);
  reviewed.packages[1]!.candidate = "9";
  const change = structuredClone(install);
  const installing = c.installApt(change);
  change.digest = "changed";
  await expect(installing).resolves.toEqual(ready);
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  await c.inspectApt(request);
  await expect(c.installApt({ ...install, digest: ready.digest })).rejects.toThrow(/Review/);
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  await c.inspectApt(request);
  await expect(c.installApt({ ...install, requirements: [reader] })).rejects.toThrow(/Review/);
  await c.inspectApt(request);
  await expect(c.installApt(install, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  await expect(c.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it.each([
  [-32050, /unavailable/],
  [-32051, /changed or is blocked/],
  [-32052, /sudo/],
  [-32053, /verification failed/],
  [-32054, /busy/],
] as const)("sanitizes APT RPC error %s without replaying installation", async (code, reason) => {
  const { connection: c } = setup(
    peer +
      '    print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":' +
      code +
      ',"message":"private URL"}}))',
  );
  await c.connect();
  await c.inspectApt(request);
  const error = await c.installApt(install).catch((e: Error) => e);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toMatch(reason);
  expect(String(error)).not.toContain("private");
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  expect(c.connected).toBe(true);
});

it("never retries a disconnected installation and preserves the parent SSH connection", async () => {
  const { connection: c } = setup(peer + "    sys.exit(1)");
  await c.connect();
  await c.inspectApt(request);
  await expect(c.installApt(install)).rejects.toThrow(/APT state is unknown/);
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  await expect(c.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(3);
});

it("cancels inspection on a dedicated channel without closing the parent", async () => {
  const { connection: c, dir } = setup(
    prelude +
      methods +
      String.raw`
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="apt.inspect":
        open("checking","w").close()
        sys.stdin.read()
        break
    send(req["params"],req["id"])
`,
  );
  await c.connect();
  const abort = new AbortController();
  const check = expect(c.inspectApt(request, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(existsSync(join(dir, "checking"))).toBe(true));
  abort.abort();
  await check;
  await expect(c.installApt(install)).rejects.toThrow(/Review/);
  await expect(c.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(2);
});

it("drains an in-flight APT installation after abort, normal RPC deadlines or parent close", async () => {
  const { connection: c, dir } = setup(
    peer +
      String.raw`
    open("pending","w").close()
    for _ in range(300):
        if os.path.exists("finish"):
            break
        time.sleep(.01)
    else:
        sys.exit(1)
` +
      success,
  );
  await c.connect();
  await c.inspectApt(request);
  const abort = new AbortController();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const installing = c.installApt(install, abort.signal);
  try {
    await vi.waitFor(() => expect(existsSync(join(dir, "pending"))).toBe(true));
    vi.advanceTimersByTime(20 * 60_000);
    vi.useRealTimers();
    await expect(c.inspectApt(request)).rejects.toThrow(/already/);
    await expect(c.installApt(install)).rejects.toThrow(/already/);
    await expect(c.inspect("local")).resolves.toEqual({ deviceId: "local" });
    abort.abort();
    const closing = c.close();
    writeFileSync(join(dir, "finish"), "");
    await expect(installing).resolves.toEqual(ready);
    await closing;
  } finally {
    vi.useRealTimers();
    writeFileSync(join(dir, "finish"), "");
  }
});
