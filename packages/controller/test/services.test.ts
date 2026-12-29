import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { ServiceControl, ServiceInstall, ServiceStatus } from "../src/index.ts";
import { serviceLogsResult, serviceMethods, serviceStatusResult } from "../src/services.ts";
import { prelude, session, setup, stub } from "./ssh-peer.ts";

const target = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  environment: "dev",
  directory: "apps/metrics",
};
const unit = "jetanvil-" + target.projectId + "-dev.service";
const revision = "a".repeat(64);
const releaseId = "b".repeat(64);
const selection = { ...target, expected: revision };
const install: ServiceInstall = {
  ...target,
  expected: null,
  releaseId,
  restart: "on-failure",
  runtime: {
    type: "python",
    entry: "src/main.py",
    cwd: "src",
    args: ["one argument"],
    env: { CONFIG: "example" },
  },
};
const control: ServiceControl = { ...selection, action: "start" };
const absent: ServiceStatus = {
  ...target,
  available: true,
  linger: false,
  unit,
  state: "absent",
  revision: null,
  releaseId: null,
  lockDigest: null,
  enabled: false,
  restart: "no",
  pid: null,
  restarts: 0,
  startedAt: null,
};
const installed: ServiceStatus = { ...absent, state: "inactive", releaseId, revision, restart: "on-failure" };
const active: ServiceStatus = {
  ...installed,
  state: "active",
  pid: 123,
  startedAt: 1740010200123,
  restarts: 2,
  lockDigest: "f".repeat(64),
};
const logs = { ...target, revision, lines: ["ready", "restarted"], truncated: true };
const peer = prelude + 'hello["capabilities"].extend(' + JSON.stringify(serviceMethods) + ")\n";

it("negotiates service support without breaking old SSH peers", async () => {
  const { connection } = setup(session + 'send(request["params"],2)\nsys.stdin.read()');
  await expect(connection.serviceStatus(target)).rejects.toThrow(/Connect/);
  await connection.connect();
  await expect(connection.serviceStatus(target)).rejects.toThrow(/lacks/);
  await expect(connection.installService(install)).rejects.toThrow(/lacks/);
  await expect(connection.controlService(control)).rejects.toThrow(/lacks/);
  await expect(connection.serviceLogs(selection)).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("requires all four capabilities on each new management channel", async () => {
  const { connection } = setup(
    peer +
      String.raw`
if os.path.exists("parent"):
    hello["capabilities"].remove("service.logs")
open("parent","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.installService(install)).rejects.toThrow(/lacks/);
  expect(stub).toHaveBeenCalledTimes(2);
  expect(connection.connected).toBe(true);
});

it("refuses unscoped commands, invalid policies and unsafe runtimes before creating a channel", async () => {
  const { connection } = setup(peer + "send(hello)\nsys.stdin.read()");
  await connection.connect();
  for (const patch of [
    { pid: 1 },
    { unit },
    { directory: "../other" },
    { projectId: "invalid" },
    { environment: "staging.service" },
  ]) {
    await expect(connection.serviceStatus({ ...target, ...patch })).rejects.toThrow();
    await expect(connection.installService({ ...install, ...patch })).rejects.toThrow();
    await expect(connection.controlService({ ...control, ...patch })).rejects.toThrow();
    await expect(connection.serviceLogs({ ...selection, ...patch })).rejects.toThrow();
  }
  for (const patch of [
    { expected: "" },
    { expected: undefined },
    { releaseId: "latest" },
    { restart: "always" },
    { pythonEnvironment: {} },
    { mode: "debug" },
  ])
    await expect(connection.installService({ ...install, ...patch } as ServiceInstall)).rejects.toThrow();
  for (const patch of [
    { type: "shell" },
    { cwd: ".." },
    { entry: "/bin/bash" },
    { entry: ".ssh/config" },
    { env: { PATH: "." } },
    { args: ["a".repeat(4097)] },
  ])
    await expect(
      connection.installService({ ...install, runtime: { ...install.runtime, ...patch } } as ServiceInstall),
    ).rejects.toThrow();
  await expect(
    connection.controlService({ ...control, action: "reload" } as unknown as ServiceControl),
  ).rejects.toThrow();
  await expect(connection.controlService({ ...control, expected: "bad" })).rejects.toThrow();
  await expect(connection.serviceLogs({ ...selection, expected: "bad" })).rejects.toThrow();
  await expect(connection.controlService(control, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("uses the approved runtime copy and project-scoped revisions, never passing a command or unit", async () => {
  const { connection } = setup(
    peer +
      String.raw`
send(hello)
expected=json.loads('''${JSON.stringify(install)}''')
selection=${JSON.stringify(selection)}
status=json.loads('''${JSON.stringify(installed)}''')
while line:=sys.stdin.buffer.readline():
    message=json.loads(line)
    method,params,idx=message["method"],message["params"],message["id"]
    if method=="service.status":
        assert params==${JSON.stringify(target)}
        send(json.loads('''${JSON.stringify(absent)}'''),idx)
    elif method=="service.install":
        assert params==expected
        send(status,idx)
    elif method=="service.control":
        action=params.pop("action")
        assert params==selection
        if action=="start":
            send(json.loads('''${JSON.stringify(active)}'''),idx)
        elif action=="remove":
            send(json.loads('''${JSON.stringify(absent)}'''),idx)
        else:
            send({**status,"enabled": action=="enable","linger":action=="linger"},idx)
    elif method=="service.logs":
        assert params==selection
        send(json.loads('''${JSON.stringify(logs)}'''),idx)
`,
  );
  await connection.connect();
  await expect(connection.serviceStatus(target)).resolves.toEqual(absent);
  const local = structuredClone(install);
  const installing = connection.installService(local);
  local.runtime.env.CONFIG = "changed";
  local.runtime.args[0] = "changed";
  await expect(installing).resolves.toEqual(installed);
  await expect(connection.controlService(control)).resolves.toEqual(active);
  await expect(connection.serviceLogs(selection)).resolves.toEqual(logs);
  for (const action of ["stop", "restart", "enable", "disable", "linger", "remove"] as const) {
    const reply = await connection.controlService({ ...selection, action });
    expect(reply.enabled).toBe(action === "enable");
    expect(reply.linger).toBe(action === "linger");
    expect(reply.revision).toBe(action === "remove" ? null : revision);
  }
});

it("checks returned identity, state and write acknowledgement against the request", () => {
  const unavailable = { ...absent, available: false, state: "unavailable", linger: null };
  for (const item of [
    unavailable,
    absent,
    installed,
    active,
    { ...installed, state: "activating" },
    { ...installed, state: "failed" },
  ])
    expect(serviceStatusResult(target, item)).toEqual(item);
  for (const patch of [
    { unit: "foreign.service" },
    { projectId: "other" },
    { directory: "other" },
    { environment: "other" },
    { revision: null },
    { releaseId: null },
    { lockDigest: "stale" },
    { enabled: 0 },
    { state: "stopped" },
    { state: "absent" },
    { state: "unavailable" },
    { available: false },
    { linger: "unknown" },
    { restart: "always" },
    { pid: 0 },
    { pid: 4_194_305 },
    { restarts: -1 },
    { restarts: 0.5 },
    { startedAt: -1 },
    { startedAt: Number.MAX_SAFE_INTEGER },
    { runtime: install.runtime },
  ])
    expect(() => serviceStatusResult(target, { ...active, ...patch })).toThrow(/status response/);
  for (const key of Object.keys(absent)) {
    const missing = Object.fromEntries(Object.entries(absent).filter(([field]) => field !== key));
    expect(() => serviceStatusResult(target, missing)).toThrow(/status response/);
  }
  expect(() => serviceStatusResult(install, { ...installed, enabled: true })).toThrow();
  expect(
    serviceStatusResult({ ...install, expected: releaseId }, { ...installed, enabled: true }),
  ).toMatchObject({ enabled: true });
  expect(() => serviceStatusResult({ ...install, expected: revision }, installed)).toThrow();
  expect(() => serviceStatusResult({ ...install, restart: "no" }, installed)).toThrow();
  expect(() => serviceStatusResult({ ...install, releaseId: revision }, installed)).toThrow();
  expect(() => serviceStatusResult({ ...control, expected: releaseId }, installed)).toThrow();
  for (const action of ["enable", "linger", "remove"] as const)
    expect(() => serviceStatusResult({ ...selection, action }, installed)).toThrow();
  expect(() =>
    serviceStatusResult({ ...selection, action: "disable" }, { ...installed, enabled: true }),
  ).toThrow();
});

it("limits logs to a bounded, printable tail belonging to the requested service revision", () => {
  expect(
    serviceLogsResult(selection, { ...logs, lines: Array(100).fill("a".repeat(1024)) }).lines,
  ).toHaveLength(100);
  for (const patch of [
    { revision: releaseId },
    { directory: "other" },
    { runtime: {} },
    { truncated: 1 },
    { lines: [1] },
    { lines: Array(101).fill("") },
    { lines: ["a".repeat(1025)] },
    { lines: ["\n"] },
    { lines: ["\x1b[0m"] },
    { lines: ["\u2028"] },
    { lines: ["\ud800"] },
  ])
    expect(() => serviceLogsResult(selection, { ...logs, ...patch })).toThrow(/logs response/);
});

it("maps service errors without forwarding raw SSH account or service output", async () => {
  const { connection } = setup(
    peer +
      String.raw`
send(hello)
request=read()
assert request["method"]=="service.control" and request["params"]["action"]=="linger"
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32031,"message":"private details"}}))
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.controlService({ ...selection, action: "linger" })).rejects.toThrow(
    /^Could not enable lingering for the SSH account\. Ask the host administrator to review the user manager policy\.$/,
  );
  expect(connection.connected).toBe(true);
});

it("drains canceled status reads and cancels isolated operations without closing active PTYs", async () => {
  const { connection, dir } = setup(
    peer +
      String.raw`
hello["capabilities"].extend(["process.start","process.poll","process.stop"])
send(hello)
identity={"sessionId":"c"*32}
while line := sys.stdin.buffer.readline():
    request=json.loads(line)
    method,params,idx=request["method"],request["params"],request["id"]
    if method.startswith("service."):
        open(method,"w").close()
        if method=="service.status":
            while not os.path.exists("continue"):
                time.sleep(0.01)
            send(json.loads('''${JSON.stringify(active)}'''),idx)
        else:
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
  for (const method of serviceMethods) {
    const abort = new AbortController();
    const op =
      method === "service.status"
        ? connection.serviceStatus(target, abort.signal)
        : method === "service.install"
          ? connection.installService(install, abort.signal)
          : method === "service.control"
            ? connection.controlService(control, abort.signal)
            : connection.serviceLogs(selection, abort.signal);
    const write = method === "service.install" || method === "service.control";
    const pending = expect(op).rejects.toMatchObject({
      name: "AbortError",
      ...(write && { message: expect.stringMatching(/unknown/) }),
    });
    await vi.waitFor(() => expect(existsSync(join(dir, method))).toBe(true));
    if (method !== "service.status")
      await expect(connection.controlService(control)).rejects.toThrow(/already/);
    abort.abort();
    if (method === "service.status") writeFileSync(join(dir, "continue"), "");
    await pending;
    await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  }
  await expect(terminal.stop()).resolves.toEqual({ status: "stopped" });
});
