import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type {
  ServiceControl,
  ServiceDiagnostic,
  ServiceHealth,
  ServiceInstall,
  ServiceOrchestration,
  ServiceStatus,
} from "../src/index.ts";
import { serviceInstall, serviceLogsResult, serviceMethods, serviceStatusResult } from "../src/services.ts";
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
const dependency = { ...target, projectId: "acec9631-bfaa-43ce-bf27-21d9205a8d26", directory: "apps/comm" };
const probe = { type: "tcp", port: 9001, intervalSeconds: 2, timeoutSeconds: 20, retries: 3 } as const;
const orchestration: ServiceOrchestration = { dependsOn: [dependency], health: probe };
const health: ServiceHealth = { state: "stopped", failures: 0, checkedAt: null };
const supervised = { ...installed, orchestration, health };
const request = { ...install, orchestration };
const http = { ...probe, type: "http", path: "/api/ready", jsonField: "result", expected: "ok" } as const;
const heartbeat = {
  type: "heartbeat",
  maxAgeSeconds: 10,
  intervalSeconds: 2,
  timeoutSeconds: 20,
  retries: 3,
} as const;
const diagnostic: ServiceDiagnostic = {
  id: "abcdef0123456789",
  at: 1740010200123,
  state: "degraded",
  code: "json-mismatch",
  failures: 1,
};

it("keeps a ROS 2 provider bound to the exact installed service revision", () => {
  const provider = { ...dependency, releaseId: "d".repeat(64), overlay: "install" };
  const ros2 = { distribution: "humble", provider, domainId: 31 };
  const approved = serviceInstall({ ...request, ros2 });
  expect(approved.ros2).toEqual(ros2);
  expect(approved.ros2?.provider).not.toBe(provider);
  const response = { ...supervised, ros2 };
  expect(serviceStatusResult(approved, response)).toEqual(response);
  expect(serviceStatusResult(target, response).ros2?.provider).not.toBe(provider);
  expect(() => serviceStatusResult(approved, supervised)).toThrow();
  expect(() => serviceStatusResult(request, response)).toThrow();
  expect(() => serviceStatusResult(target, { ...absent, ros2 })).toThrow();
  expect(() => serviceStatusResult(target, { ...installed, ros2: null })).toThrow();
  for (const changed of [
    { ...provider, releaseId },
    { ...provider, extra: true },
    { ...provider, overlay: ".." },
  ])
    expect(() =>
      serviceStatusResult(approved, { ...response, ros2: { ...ros2, provider: changed } }),
    ).toThrow();
  const runtime = { ...install.runtime, env: { ROS_DOMAIN_ID: "3" } };
  expect(() => serviceInstall({ ...install, ros2, runtime })).toThrow(/reserved/);
});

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

it("preserves approved dependency targets, reports readiness separately and requires no new RPC", async () => {
  const ready = {
    ...active,
    orchestration,
    health: { state: "healthy", checkedAt: active.startedAt, failures: 0 },
  };
  const { connection } = setup(
    peer +
      String.raw`
send(hello)
while line:=sys.stdin.buffer.readline():
    msg=json.loads(line)
    method,params,idx=msg["method"],msg["params"],msg["id"]
    if method=="service.install":
        assert params==json.loads('''${JSON.stringify(request)}''')
        send(json.loads('''${JSON.stringify(supervised)}'''),idx)
    elif method=="service.control":
        assert params==${JSON.stringify(control)}
        send(json.loads('''${JSON.stringify(ready)}'''),idx)
    elif method=="service.status":
        assert params==${JSON.stringify(target)}
        send(json.loads('''${JSON.stringify(ready)}'''),idx)
`,
  );
  await connection.connect();
  const local = structuredClone(request);
  const installing = connection.installService(local);
  local.orchestration.dependsOn[0]!.directory = "other";
  local.orchestration.health.port = 80;
  await expect(installing).resolves.toStrictEqual(supervised);
  await expect(connection.controlService(control)).resolves.toStrictEqual(ready);
  await expect(connection.serviceStatus(target)).resolves.toStrictEqual(ready);
});

it.each([http, heartbeat])(
  "round-trips normalized $type settings and diagnostics on all service replies",
  async (check) => {
    const policy = { ...orchestration, health: check };
    const input = { ...install, orchestration: policy };
    const created = { ...supervised, orchestration: policy, diagnostics: [] };
    const status = {
      ...active,
      orchestration: policy,
      health: { ...health, state: "degraded", failures: 1, checkedAt: diagnostic.at },
      diagnostics: [
        check.type === "http"
          ? { ...diagnostic, httpStatus: 200 }
          : { ...diagnostic, code: "heartbeat-stale" },
      ],
    };
    const { connection } = setup(
      peer +
        String.raw`
send(hello)
while line:=sys.stdin.buffer.readline():
    msg=json.loads(line)
    if msg["method"]=="service.install":
        assert msg["params"]==json.loads('''${JSON.stringify(input)}''')
        send(json.loads('''${JSON.stringify(created)}'''),msg["id"])
    else:
        assert msg["method"] in ("service.status","service.control")
        send(json.loads('''${JSON.stringify(status)}'''),msg["id"])
`,
    );
    await connection.connect();
    await expect(connection.installService(input)).resolves.toStrictEqual(created);
    await expect(connection.controlService(control)).resolves.toStrictEqual(status);
    await expect(connection.serviceStatus(target)).resolves.toStrictEqual(status);
  },
);

it("reserves the supervisor descriptor only for heartbeat services", () => {
  const runtime = { ...install.runtime, env: { JETANVIL_HEARTBEAT_FD: "7" } };
  expect(() =>
    serviceInstall({ ...install, runtime, orchestration: { dependsOn: [], health: heartbeat } }),
  ).toThrow(/JETANVIL_HEARTBEAT_FD/);
  expect(serviceInstall({ ...request, runtime }).runtime).toStrictEqual(runtime);
});

it("keeps diagnostic order through wall-clock corrections and accepts absent diagnostics on old units", () => {
  const diagnostics = Array.from({ length: 16 }, (_, i) => ({
    ...diagnostic,
    id: i.toString(16).padStart(16, "0"),
    at: diagnostic.at - i,
  }));
  const value = { ...supervised, orchestration: { ...orchestration, health: http }, diagnostics };
  const parsed = serviceStatusResult(target, value);
  expect(parsed).toStrictEqual(value);
  diagnostics[0]!.at = 1;
  expect(parsed.diagnostics![0]!.at).toBe(diagnostic.at);
  expect(serviceStatusResult(target, supervised)).not.toHaveProperty("diagnostics");
  for (const patch of [
    { code: "dependency", dependency: 0 },
    { code: "process-exit", exitCode: -255 },
    { code: "process-exit", exitCode: 255 },
    { code: "ready", state: "healthy", failures: 0 },
    { code: "http-status", httpStatus: 599 },
  ]) {
    const item = { ...diagnostic, ...patch };
    expect(serviceStatusResult(target, { ...value, diagnostics: [item] }).diagnostics).toStrictEqual([item]);
  }
});

it("rejects arbitrary text, oversized histories, duplicate identities and inconsistent diagnostics", () => {
  const value = { ...supervised, orchestration: { ...orchestration, health: http } };
  for (const status of [installed, absent]) {
    expect(() => serviceStatusResult(target, { ...status, diagnostics: [] })).toThrow(/status response/);
  }
  for (const diagnostics of [
    null,
    {},
    [null],
    [diagnostic, diagnostic],
    Array.from({ length: 17 }, (_, i) => ({ ...diagnostic, id: i.toString().padStart(16, "0") })),
    ...[
      { id: "0123456789ABCDEF" },
      { id: "short" },
      { at: 0 },
      { at: Number.MAX_SAFE_INTEGER },
      { state: "stopped" },
      { state: "running" },
      { failures: 1_000_001 },
      { failures: 1.5 },
      { code: "free text" },
      { body: "private" },
      { message: "private" },
      { code: "tcp-connect" },
      { code: "heartbeat-missing" },
      { code: "dependency", dependency: 1 },
      { code: "dependency", dependency: -1 },
      { code: "process-exit", exitCode: -256 },
      { code: "process-exit", exitCode: 256 },
      { code: "process-exit", exitCode: 1.2 },
      { exitCode: 0 },
      { dependency: 0 },
      { code: "ready", httpStatus: 200 },
      { httpStatus: 99 },
      { httpStatus: 600 },
    ].map((patch) => [{ ...diagnostic, ...patch }]),
  ])
    expect(() => serviceStatusResult(target, { ...value, diagnostics })).toThrow(/status response/);
  expect(() => serviceStatusResult(target, { ...supervised, diagnostics: [diagnostic] })).toThrow();
});

it("validates normalized probe fields and unique direct dependencies on requests and responses", () => {
  const targets = Array.from({ length: 17 }, (_, i) => ({ ...target, environment: "dep-" + i }));
  const process = { type: "process", intervalSeconds: 30, timeoutSeconds: 120, retries: 10 } as const;
  for (const dependsOn of [[], targets.slice(0, 16)]) {
    const input = { ...install, orchestration: { dependsOn, health: process } };
    expect(serviceInstall(input)).toStrictEqual(input);
  }
  for (const invalid of [
    null,
    undefined,
    {},
    { ...orchestration, alias: "comm" },
    { health: probe },
    { dependsOn: [] },
    ...[
      targets,
      [target],
      [{ ...target, directory: "another" }],
      [dependency, { ...dependency, directory: "elsewhere" }],
      [{ ...dependency, directory: "../outside" }],
      [{ ...dependency, unit: "custom.service" }],
      [{ ...dependency, environment: "constructor" }],
      ["comm"],
    ].map((dependsOn) => ({ dependsOn, health: probe })),
    ...[
      { ...probe, type: "http" },
      { ...probe, expected: "ok" },
      { ...http, port: 0 },
      { ...http, path: undefined },
      { ...http, path: "/api?key=value" },
      { ...http, path: "http://localhost" },
      { ...http, path: "/a\r\n" },
      { ...http, path: "/" + "x".repeat(96) },
      { ...http, jsonField: "result.value" },
      { ...http, jsonField: undefined },
      { ...http, expected: true },
      { ...http, expected: undefined },
      { ...http, maxAgeSeconds: 1 },
      { ...heartbeat, maxAgeSeconds: 301 },
      { ...heartbeat, maxAgeSeconds: 0 },
      { ...heartbeat, maxAgeSeconds: undefined },
      { ...heartbeat, port: 5000 },
      { ...heartbeat, path: "/health" },
      { ...probe, type: "process" },
      { ...probe, host: "127.0.0.1" },
      { ...probe, port: 0 },
      { ...probe, port: 65536 },
      { ...probe, port: "443" },
      { ...probe, port: undefined },
      { ...probe, intervalSeconds: 31 },
      { ...probe, intervalSeconds: 0 },
      { ...probe, timeoutSeconds: 121 },
      { ...probe, timeoutSeconds: 0 },
      { ...probe, retries: 11 },
      { ...probe, retries: 1.5 },
      { ...probe, retries: 0 },
      { type: "process" },
    ].map((health) => ({ dependsOn: [], health })),
  ]) {
    expect(() => serviceInstall({ ...install, orchestration: invalid } as ServiceInstall)).toThrow(
      /orchestration/,
    );
    expect(() => serviceStatusResult(target, { ...supervised, orchestration: invalid })).toThrow(
      /status response/,
    );
  }
});

it("requires paired health and orchestration only on installed units and checks install acknowledgements", () => {
  for (const state of ["stopped", "waiting", "starting", "healthy", "degraded", "unhealthy"]) {
    const status = { ...supervised, health: { ...health, state, failures: 1_000_000 } };
    expect(serviceStatusResult(target, status)).toStrictEqual(status);
  }
  for (const invalid of [
    { ...absent, orchestration, health },
    { ...installed, health },
    { ...installed, orchestration },
    ...[
      null,
      { ...health, extra: true },
      { ...health, state: "running" },
      { ...health, failures: 1.5 },
      { ...health, failures: -1 },
      { ...health, failures: 1_000_001 },
      { ...health, checkedAt: 0 },
      { ...health, checkedAt: Number.MAX_SAFE_INTEGER },
      { state: "starting", failures: 0 },
    ].map((health) => ({ ...supervised, health })),
  ])
    expect(() => serviceStatusResult(target, invalid)).toThrow(/status response/);
  expect(() => serviceStatusResult(install, supervised)).toThrow();
  expect(() => serviceStatusResult(request, installed)).toThrow();
  for (const changed of [
    { ...orchestration, dependsOn: [] },
    { ...orchestration, health: { ...probe, port: 80 } },
  ])
    expect(() => serviceStatusResult(request, { ...supervised, orchestration: changed })).toThrow();
});

it("reports an invalid dependency graph without exposing runner output or dropping the connection", async () => {
  const { connection } = setup(
    peer +
      String.raw`
send(hello)
request=read()
assert request["method"]=="service.install"
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32032,"message":"private details"}}))
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.installService(request)).rejects.toThrow(
    /^Service dependency is unavailable, invalid or cyclic\. Verify the installed services and refresh\.$/,
  );
  expect(connection.connected).toBe(true);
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
