import { prelude, session, setup, stub } from "./ssh-peer.ts";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  ProjectTransport,
  validateProcessRequest,
  type ProjectTarget,
  type RemoteProcessRequest,
  type RosRuntime,
} from "../src/index.ts";

const first: ProjectTarget = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  directory: "work/first project",
  environment: "dev",
};
const second = {
  ...first,
  projectId: "3bd091d2-ab4c-43b3-a3af-ba5a513cce31",
  directory: "work/second project",
};
const shell = { ...first, releaseId: "a".repeat(64), mode: "shell" as const, cols: 80, rows: 24 };
const runtime = {
  type: "python" as const,
  entry: "lib/app.py",
  cwd: "lib",
  args: ["--name", "A $B"],
  env: { EXAMPLE: "hello" },
};
const run: RemoteProcessRequest = { ...shell, mode: "run", runtime };

it("copies bounded prompt labels only for interactive shell sessions", () => {
  const shellPrompt = { host: "dev@super-test:2222", project: "Autoaim_2026" };
  const request = validateProcessRequest({ ...shell, shellPrompt });
  expect(request.shellPrompt).toEqual(shellPrompt);
  expect(request.shellPrompt).not.toBe(shellPrompt);
  expect(() => validateProcessRequest({ ...run, shellPrompt })).toThrow(/Only shell/);
  for (const invalid of [
    undefined,
    null,
    {},
    { ...shellPrompt, PS1: "override" },
    { ...shellPrompt, host: "$(id)" },
    { ...shellPrompt, host: "x".repeat(519) },
    { ...shellPrompt, project: "\x1b[31m" },
    { ...shellPrompt, project: " " },
    { ...shellPrompt, project: "界".repeat(1366) },
  ]) {
    expect(() => validateProcessRequest({ ...shell, shellPrompt: invalid } as RemoteProcessRequest)).toThrow(
      /shell prompt/,
    );
  }
});

it("accepts pinned ROS 2 overlays for terminals, apps and debuggers without sharing mutable targets", () => {
  const ros2: RosRuntime = {
    distribution: "humble",
    domainId: 232,
    overlay: "out/install",
    provider: { ...second, releaseId: "b".repeat(64), overlay: "install" },
  };
  for (const base of [shell, run, { ...run, mode: "debug" as const }]) {
    const clean = validateProcessRequest({ ...base, ros2 });
    expect(clean.ros2).toEqual(ros2);
    expect(clean.ros2?.provider).not.toBe(ros2.provider);
  }
  const binary = { ...runtime, type: "binary" as const, env: { RMW_IMPLEMENTATION: "rmw_example" } };
  expect(validateProcessRequest({ ...run, runtime: binary, ros2 }).runtime).toEqual(binary);
  expect(validateProcessRequest({ ...shell, ros2: { distribution: "jazzy", domainId: 0 } }).ros2).toEqual({
    distribution: "jazzy",
    domainId: 0,
  });
});

it("rejects unpinned ROS 2 providers, unsafe overlays and runtime overrides only in managed sessions", () => {
  const provider = { ...second, releaseId: "b".repeat(64), overlay: "install" };
  for (const invalid of [
    null,
    {},
    { distribution: "../humble" },
    { distribution: "Humble" },
    { distribution: "a".repeat(33) },
    { distribution: "humble", setup: "setup.sh" },
    ...[null, false, 233, -1, 1.1].map((domainId) => ({ distribution: "humble", domainId })),
    ...["", "../install", "/opt/ros", "~user", ".hidden", "foo/*", "dir/ test", "foo\u200e"].map(
      (overlay) => ({ distribution: "humble", overlay }),
    ),
    ...[
      null,
      second,
      { ...provider, releaseId: "current" },
      { ...provider, overlay: "../outside" },
      { ...provider, environment: "prod", projectId: first.projectId },
      { ...provider, directory: "../other" },
      { ...provider, extra: true },
    ].map((provider) => ({ distribution: "humble", provider })),
  ])
    expect(() => validateProcessRequest({ ...shell, ros2: invalid } as RemoteProcessRequest)).toThrow();
  for (const name of [
    "ROS_DISTRO",
    "ROS_DOMAIN_ID",
    "COLCON_PREFIX_PATH",
    "AMENT_PREFIX_PATH",
    "CMAKE_PREFIX_PATH",
  ]) {
    const request = { ...run, runtime: { ...runtime, env: { [name]: "test" } } };
    expect(validateProcessRequest(request)).toEqual(request);
    expect(() => validateProcessRequest({ ...request, ros2: { distribution: "humble" } })).toThrow(
      /reserved/,
    );
  }
});

it("copies the approved destination and structured runtime without interpreting arguments", () => {
  const clean = validateProcessRequest(run);
  expect(clean).toEqual(run);
  expect(clean.runtime?.args).not.toBe(runtime.args);
  expect(clean.runtime?.env).not.toBe(runtime.env);
  expect(validateProcessRequest(shell)).toEqual(shell);
  const binary = { ...run, runtime: { ...runtime, type: "binary" as const, entry: "-app" } };
  expect(validateProcessRequest(binary)).toEqual(binary);
  expect(() => validateProcessRequest({ ...binary, mode: "debug" })).toThrow(/Python/);
});

it("rejects invalid scope, terminal dimensions, command strings and unsafe launch options", () => {
  for (const invalid of [
    { projectId: "../escape" },
    { environment: "Dev" },
    { directory: ".." },
    { releaseId: "current" },
    { rows: 0 },
    { rows: 501 },
    { cols: 1 },
    { cols: 1001 },
    { cols: 2.5 },
    { mode: "open" },
    { mode: "shell" },
    { runtime: undefined },
    { pid: 123 },
    { command: "ls" },
  ])
    expect(() => validateProcessRequest({ ...run, ...invalid } as RemoteProcessRequest)).toThrow();
  for (const invalid of [
    { entry: "../escape" },
    { cwd: "." },
    { cwd: "/etc" },
    { entry: ".git/ignored" },
    { type: "script" },
    { env: null },
    { env: new Map() },
    { env: { lower: "x" } },
    { env: { OK: "bad\0" } },
    { env: Object.fromEntries(Array.from({ length: 65 }, (_, i) => ["K" + i, "x"])) },
    ...["PATH", "PYTHONPATH", "LD_PRELOAD", "TERM", "BASH_ENV", "HOME"].map((k) => ({ env: { [k]: "x" } })),
    { args: ["界".repeat(1366)] },
    { args: Array(129).fill("") },
    { args: Array(128).fill("x".repeat(4096)) },
    { args: ["\ud800"] },
    { script: "ignored" },
  ])
    expect(() =>
      validateProcessRequest({ ...run, runtime: { ...runtime, ...invalid } } as RemoteProcessRequest),
    ).toThrow();
});

const support =
  prelude +
  String.raw`
hello["capabilities"].extend(["process.start","process.poll","process.stop"])
send(hello)
request=read()
if request["method"]=="device.inspect":
    sys.exit(1)
assert request["method"]=="process.start"
params=request["params"]
identity={"sessionId":"c"*32,"pid":123,"releaseId":params["releaseId"],"mode":params["mode"]}
`;
const started =
  support +
  String.raw`
send(identity,2)
update={"sessionId":identity["sessionId"],"status":"running","accepted":0,"output":""}
poll=read()
assert poll["method"]=="process.poll" and poll["params"]=={"sessionId":identity["sessionId"]}
`;

const withDashboard = started.replace(
  "send(hello)",
  `
hello["capabilities"].append("process.dashboard")
hello["workerTarget"]="d"*64
send(hello)`,
);

it("uses the original Run channel for dashboard tickets, including revocation and rejected requests", async () => {
  const { connection } = setup(
    withDashboard +
      String.raw`
send(update,3)
turn=0
while True:
    request=read()
    idx=request["id"]
    if request["method"]=="process.poll":
        send(update,idx)
        continue
    if request["method"]=="process.stop":
        assert turn==7
        send({"sessionId":identity["sessionId"],"stopped":True},idx)
        break
    assert request["method"]=="process.dashboard"
    expected={"sessionId":"c"*32,"port":5100,"listenerPid":456}
    if turn==1:
        expected["cancel"]="e"*64
    assert request["params"]==expected
    grant={"session":"a"*32,"ticket":"e"*64}
    if turn==6:
        print(json.dumps({"jsonrpc":"2.0","id":idx,"error":{"code":-32018,"message":"private"}}))
    else:
        send([grant, {}, {}, {**grant,"ticket":"x"*64}, {**grant,"session":"a"}, {**grant,"extra":0}][turn],idx)
    turn+=1
sys.stdin.read()
`,
  );
  await connection.connect();
  const output = vi.fn();
  const terminal = await connection.startProcess(run, output);
  const issue = terminal.dashboard!;
  expect(await issue(1023, 456)).toBeUndefined();
  expect(await issue(5100, 0)).toBeUndefined();
  expect(await issue(5100, 456, "invalid")).toBeUndefined();
  expect(await issue(5100, 456)).toEqual({ session: "a".repeat(32), ticket: "e".repeat(64) });
  expect(await issue(5100, 456, "e".repeat(64))).toBeUndefined();
  for (let i = 0; i < 5; i++) expect(await issue(5100, 456)).toBeUndefined();
  expect(await terminal.stop()).toEqual({ status: "stopped" });
  expect(output).not.toHaveBeenCalled();
  expect(connection.connected).toBe(true);
});

it.each(["legacy", "shell", "debug", "different target", "missing target"])(
  "preserves terminal access without dashboard authority on a %s session",
  async (kind) => {
    let script = withDashboard;
    if (kind === "legacy") script = started;
    if (kind === "different target") script = withDashboard.replace('"d"*64', '("%064x" % os.getpid())');
    if (kind === "missing target") script = withDashboard.replace('"d"*64', "None");
    const { connection } = setup(
      script +
        String.raw`
send({**update,"status":"exited","exitCode":0},3)
sys.stdin.read()
`,
    );
    await connection.connect();
    const input = kind === "shell" ? shell : kind === "debug" ? { ...run, mode: "debug" as const } : run;
    const terminal = await connection.startProcess(input, vi.fn());
    expect(terminal.dashboard).toBeUndefined();
    expect(await terminal.done).toEqual({ status: "exited", exitCode: 0 });
  },
);

it.each([
  [-32040, /^ROS 2 distribution unavailable/],
  [-32041, /^ROS 2 overlay missing or invalid/],
  [-32042, /^ROS 2 provider release unavailable/],
] as const)("reports ROS 2 launch error %i without exposing raw device output", async (code, message) => {
  const { connection } = setup(
    support +
      `
assert params["ros2"]=={"distribution":"humble","overlay":"merged install"}
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"private details"}}))
sys.stdin.read()
`,
  );
  await connection.connect();
  const ros2 = { distribution: "humble", overlay: "merged install" };
  await expect(connection.startProcess({ ...run, ros2 }, vi.fn())).rejects.toThrow(message);
  expect(connection.connected).toBe(true);
});

it("keeps the parent usable on a legacy Runner and rejects pre-cancelled launches locally", async () => {
  const legacy = setup(session);
  await legacy.connection.connect();
  await expect(legacy.connection.startProcess(run, vi.fn())).rejects.toThrow(/lacks/);
  expect(legacy.connection.connected).toBe(true);
  const { connection } = setup(support);
  await connection.connect();
  await expect(connection.startProcess(run, vi.fn(), AbortSignal.abort())).rejects.toThrow();
  expect(stub).toHaveBeenCalledTimes(2);
});

it("retries short writes, handles split UTF-8, coalesces resizes and bounds unacknowledged input", async () => {
  const { connection } = setup(
    started +
      String.raw`
import base64
def encode(b):
    return base64.b64encode(b).decode()
data=b"x"*4095+"é".encode()
out="好".encode()
send({**update,"output":encode(out[:1])},3)
part=read()["params"]
assert part=={"sessionId":identity["sessionId"],"cols":101,"rows":27,"input":encode(data[:4096])}
send({**update,"accepted":4094,"output":encode(out[1:2])},4)
last=read()["params"]
assert last=={"sessionId":identity["sessionId"],"input":encode(data[4094:])}
send({**update,"accepted":3,"output":encode(out[2:]),"status":"exited","exitCode":9},5)
sys.stdin.read()
`,
  );
  await connection.connect();
  const output = vi.fn();
  const terminal = await connection.startProcess(run, output);
  expect(() => terminal.write("x".repeat(1024 * 1024 + 1))).toThrow(/full/);
  expect(() => terminal.resize(1, 1)).toThrow();
  terminal.resize(100, 26);
  terminal.resize(101, 27);
  terminal.write("x".repeat(4095) + "é");
  await expect(terminal.done).resolves.toEqual({ status: "exited", exitCode: 9 });
  expect(terminal.stop()).toBe(terminal.done);
  expect(output.mock.calls).toEqual([["好"]]);
  expect(stub.mock.calls[1]?.slice(0, 2)).toEqual(stub.mock.calls[0]?.slice(0, 2));
  expect(connection.connected).toBe(true);
});

it.each(['"pid":0', '"sessionId":"bad"', '"mode":"shell"', '"releaseId":"b"*64'])(
  "rejects an unbound start acknowledgement with %s",
  async (invalid) => {
    const { connection } = setup(support + `send({**identity,${invalid}},2)\nsys.stdin.read()`);
    await connection.connect();
    await expect(connection.startProcess(run, vi.fn())).rejects.toThrow(/identity/);
    expect(connection.connected).toBe(true);
  },
);

it.each([
  '"sessionId":"d"*32',
  '"accepted":1',
  '"accepted":-1',
  '"output":"bad!"',
  '"output":"AAAA"*21846',
  '"exitCode":1',
  '"status":"exited"',
  '"status":"exited","exitCode":256',
  '"extra":"secret"',
])("fails closed on malformed terminal data with %s", async (invalid) => {
  const { connection } = setup(started + `send({**update,${invalid}},3)\nsys.stdin.read()`);
  await connection.connect();
  const output = vi.fn();
  const terminal = await connection.startProcess(shell, output);
  await expect(terminal.done).resolves.toMatchObject({ status: "lost" });
  expect(output).not.toHaveBeenCalled();
  expect(connection.connected).toBe(true);
});

it("does not assume a stop succeeded without a matching confirmation", async () => {
  const { connection } = setup(
    started +
      String.raw`
send(update,3)
assert read()["method"]=="process.stop"
send({"sessionId":"d"*32,"stopped":True},4)
sys.stdin.read()
`,
  );
  await connection.connect();
  const terminal = await connection.startProcess(shell, vi.fn());
  await expect(terminal.stop()).resolves.toMatchObject({ status: "lost" });
});

it("reserves a slot during startup and cancels a pending child handshake on parent close", async () => {
  const { connection, dir } = setup(
    support + 'open("starting","w").close()\nsys.stdin.read()\nopen("closed","w").close()',
  );
  await connection.connect();
  const pending = connection.startProcess(run, vi.fn());
  await expect(connection.startProcess(run, vi.fn())).rejects.toThrow(/already/);
  await vi.waitFor(() => expect(existsSync(join(dir, "starting"))).toBe(true), { timeout: 3000 });
  const canceled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await connection.close();
  await canceled;
  expect(existsSync(join(dir, "closed"))).toBe(true);
});

it("stops a dedicated session when the main connection fails unexpectedly", async () => {
  const { connection } = setup(
    started +
      String.raw`
while poll["method"]=="process.poll":
    send(update,poll["id"])
    poll=read()
assert poll["method"]=="process.stop"
send({"sessionId":identity["sessionId"],"stopped":True},poll["id"])
sys.stdin.read()
`,
  );
  await connection.connect();
  const terminal = await connection.startProcess(run, vi.fn());
  await expect(connection.inspect("local")).rejects.toThrow();
  await expect(terminal.done).resolves.toEqual({ status: "stopped" });
});

it("accepts a natural exit racing with stop and flushes the final terminal data", async () => {
  const { connection } = setup(
    started + 'send({**update,"output":"b2s=","status":"exited","exitCode":0},3)\nsys.stdin.read()',
  );
  await connection.connect();
  const output = vi.fn();
  const terminal = await connection.startProcess(run, output);
  await expect(terminal.stop()).resolves.toEqual({ status: "exited", exitCode: 0 });
  expect(output).toHaveBeenCalledWith("ok");
});

it("times out a stalled poll during stop without closing the main connection", async () => {
  const { connection } = setup(started + "sys.stdin.read()");
  await connection.connect();
  const terminal = await connection.startProcess(run, vi.fn());
  vi.useFakeTimers();
  terminal.stop();
  vi.advanceTimersByTime(5000);
  vi.useRealTimers();
  await expect(terminal.done).resolves.toMatchObject({ status: "lost" });
  expect(connection.connected).toBe(true);
});

async function deployed() {
  const { connection, dir } = setup();
  const root = join(dir, "local");
  mkdirSync(root);
  writeFileSync(
    join(root, "app.py"),
    String.raw`import os, sys
print("ready", os.environ["EXAMPLE"], sys.argv[2], os.path.basename(os.getcwd()))
line = input()
print("received", line, *os.get_terminal_size())
sys.exit(7)
`,
  );
  const transport = new ProjectTransport(connection, root);
  const sources = [{ source: "app.py", path: runtime.entry }];
  const signal = new AbortController().signal;
  await connection.connect();
  async function deploy(target: ProjectTarget) {
    const preview = await transport.preview(target, sources, signal);
    const result = await transport.sync(target, sources, preview, signal);
    return { ...run, ...target, releaseId: result.previous! };
  }
  return { connection, dir, deploy, transport, sources };
}

/** Cancel after the frame is written but before Node can deliver the real Runner's reply. */
function cancelDuring(method: string) {
  const control = new AbortController();
  const sent: string[] = [];
  const parent = stub.mock.results[0]!.value as ChildProcessWithoutNullStreams;
  const write = parent.stdin.write.bind(parent.stdin);
  vi.spyOn(parent.stdin, "write").mockImplementation((line) => {
    const result = write(line);
    const request = JSON.parse(line);
    sent.push(request.method);
    if (request.method === method) queueMicrotask(() => control.abort());
    return result;
  });
  return { signal: control.signal, sent };
}

it.each(["project.status", "project.begin", "project.chunk", "project.commit"])(
  "keeps another project's PTY alive when cancelling an in-flight %s",
  async (method) => {
    const { connection, deploy, transport, sources } = await deployed();
    let output = "";
    const peer = await connection.startProcess(await deploy(first), (text) => (output += text));
    const { signal, sent } = cancelDuring(method);
    const preview = transport.preview(second, sources, signal);
    const operation =
      method === "project.status" ? preview : transport.sync(second, sources, await preview, signal);
    if (method === "project.commit") {
      // A verified commit acknowledgement is final. There is no staging token left to abort.
      await expect(operation).resolves.toMatchObject({ current: true });
      expect(sent.at(-1)).toBe(method);
    } else {
      await expect(operation).rejects.toMatchObject({ name: "AbortError" });
      expect(sent.at(-1)).toBe(method === "project.status" ? method : "project.abort");
    }
    expect(signal.aborted).toBe(true);
    const next = await transport.preview(second, sources, new AbortController().signal);
    expect(next.current).toBe(method === "project.commit");
    peer.write("still running\r");
    await expect(peer.done).resolves.toEqual({ status: "exited", exitCode: 7 });
    expect(output).toContain("received still running");
  },
);

it("keeps the login when a canceled project request answers in time, even without other sessions", async () => {
  const { connection, transport, sources } = await deployed();
  const { signal, sent } = cancelDuring("project.status");
  await expect(transport.preview(second, sources, signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(sent).toEqual(["project.status"]);
  expect(connection.connected).toBe(true);
  const next = await transport.preview(second, sources, new AbortController().signal);
  expect(next).toMatchObject({ current: false, previous: null });
});

it("drains a canceled read-only inspection even without other sessions", async () => {
  const { connection } = await deployed();
  const { signal } = cancelDuring("project.inspect");
  await expect(connection.inspectProject(first, signal)).rejects.toMatchObject({ name: "AbortError" });
  await expect(connection.inspectProject(second)).resolves.toMatchObject({ ...second, integrity: "missing" });
});

it("inspects independent releases, detects another PTY and preserves it when the read is canceled", async () => {
  const { connection, deploy, dir } = await deployed();
  const a = await deploy(first);
  const b = await deploy(second);
  const process = await connection.startProcess(a, vi.fn());
  const { signal, sent } = cancelDuring("project.inspect");
  await expect(connection.inspectProject(second, signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(sent).toEqual(["project.inspect"]);
  expect(connection.connected).toBe(true);
  const [one, two] = await Promise.all([connection.inspectProject(first), connection.inspectProject(second)]);
  expect(one).toMatchObject({
    ...first,
    releaseId: a.releaseId,
    integrity: "verified",
    files: 1,
    busy: true,
  });
  expect(two).toMatchObject({
    ...second,
    releaseId: b.releaseId,
    integrity: "verified",
    files: 1,
    busy: false,
  });
  expect(one.bytes).toBeGreaterThan(0);
  expect(one.bytes).toBe(two.bytes);
  writeFileSync(join(dir, second.directory, "current", runtime.entry), "edited");
  await expect(connection.inspectProject(second)).resolves.toEqual({ ...two, integrity: "changed" });
  await expect(connection.inspectProject({ ...first, directory: second.directory })).rejects.toThrow(
    /ownership/,
  );
  await expect(connection.inspectProject(first)).resolves.toEqual(one);
  expect(await process.stop()).toEqual({ status: "stopped" });
  await expect(connection.inspectProject(first)).resolves.toEqual({ ...one, busy: false });
});

it("samples a real Runner while a PTY and a project transfer use their own channels", async () => {
  const { connection, deploy, transport, sources } = await deployed();
  const app = await connection.startProcess(await deploy(first), vi.fn());
  const signal = new AbortController().signal;
  const preview = await transport.preview(second, sources, signal);
  const monitor = await connection.openMonitor();
  expect((await monitor.sample()).cpuPercent).toBeNull();
  const transfer = transport.sync(second, sources, preview, signal);
  const reading = monitor.sample();
  expect((await transfer).current).toBe(true);
  await expect(reading).resolves.toHaveProperty("memoryTotalMiB");
  const interrupted = expect(monitor.sample()).rejects.toMatchObject({ name: "AbortError" });
  await monitor.close();
  await interrupted;
  expect(connection.connected).toBe(true);
  app.write("still running\r");
  await expect(app.done).resolves.toEqual({ status: "exited", exitCode: 7 });
});

it("controls two independent PTYs, restarts one project and keeps the parent available", async () => {
  const { connection, deploy } = await deployed();
  const a = await deploy(first);
  const b = await deploy(second);
  let output = "";
  const [app, peer] = await Promise.all([
    connection.startProcess(a, vi.fn()),
    connection.startProcess(b, (text) => (output += text)),
  ]);
  expect(app.sessionId).not.toBe(peer.sessionId);
  expect(app.pid).not.toBe(peer.pid);
  await expect(connection.startProcess({ ...a, mode: "debug" }, vi.fn())).rejects.toThrow(/already/);
  await expect(connection.inspect("orin-sample")).resolves.toMatchObject({ deviceId: "orin-sample" });
  await expect(app.stop()).resolves.toEqual({ status: "stopped" });
  const restarted = await connection.startProcess(a, vi.fn());
  expect(restarted.sessionId).not.toBe(app.sessionId);
  await vi.waitFor(() => expect(output).toContain("ready hello A $B lib"), { timeout: 3000 });
  peer.resize(122, 38);
  peer.write("test data\r");
  await expect(peer.done).resolves.toEqual({ status: "exited", exitCode: 7 });
  expect(output).toContain("received test data 122 38");
  await connection.close();
  await expect(restarted.done).resolves.toEqual({ status: "stopped" });
});

it("opens an independent shell beside pdb and aborts only the requested session", async () => {
  const { connection, deploy } = await deployed();
  const request = await deploy(first);
  const cancel = new AbortController();
  let interactive = "";
  let consoleText = "";
  const debug = await connection.startProcess(
    { ...request, mode: "debug" },
    (text) => (interactive += text),
    cancel.signal,
  );
  const terminal = await connection.startProcess(
    { ...shell, releaseId: request.releaseId },
    (text) => (consoleText += text),
  );
  await vi.waitFor(() => expect(interactive).toContain("(Pdb)"), { timeout: 3000 });
  debug.write("p 20+22\r");
  await vi.waitFor(() => expect(interactive).toContain("42"), { timeout: 3000 });
  cancel.abort();
  await expect(debug.done).resolves.toEqual({ status: "stopped" });
  terminal.write("test -f lib/app.py && exit 3\r");
  await expect(terminal.done).resolves.toEqual({ status: "exited", exitCode: 3 });
  expect(consoleText).toContain("exit");
});

it("rejects stale and modified releases before starting the application", async () => {
  const { connection, dir, deploy } = await deployed();
  const request = await deploy(first);
  await expect(connection.startProcess(run, vi.fn())).rejects.toThrow(/release/);
  writeFileSync(join(dir, first.directory, "current", runtime.entry), "");
  await expect(connection.startProcess(request, vi.fn())).rejects.toThrow(/release/);
  expect(connection.connected).toBe(true);
});
