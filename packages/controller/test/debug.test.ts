import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { debugpyStatus } from "../src/debug.ts";
import { prelude, profile, session, setup, stub } from "./ssh-peer.ts";
import { ProjectTransport, SSHConnection, type RemoteProcessRequest } from "../src/index.ts";

const python: RemoteProcessRequest = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  environment: "dev",
  directory: "work/first project",
  releaseId: "a".repeat(64),
  mode: "run",
  cols: 80,
  rows: 24,
  runtime: { type: "python", entry: "main.py", args: [], env: {} },
};
const binary: RemoteProcessRequest = {
  ...python,
  projectId: "3bd091d2-ab4c-43b3-a3af-ba5a513cce31",
  directory: "/srv/second",
  runtime: { type: "binary", entry: "bin/app", args: [], env: {} },
};
const support =
  prelude +
  String.raw`
import base64
hello["capabilities"].extend(["debug.start","debug.poll","debug.stop","process.start","process.poll","process.stop"])
send(hello)
request=read()
assert request["method"]=="debug.start"
params=request["params"]
assert params["mode"]=="run"
py=params["runtime"]["type"]=="python"
root=os.path.join(os.environ["HOME"], params["directory"], "releases", params["releaseId"], "files")
identity={"sessionId":("a" if py else "b")*32,"pid":123,"releaseId":params["releaseId"],"root":root,"adapter":"debugpy" if py else "lldb"}
if py: identity["python"]="/usr/bin/python3"
`;

const started =
  support +
  String.raw`
def encode(data):
    return base64.b64encode(data).decode()
def frame(obj):
    data=json.dumps(obj, ensure_ascii=False).encode()
    return b"Content-Length: %d\r\n\r\n"%len(data)+data
send(identity,2)
update={"sessionId":identity["sessionId"],"status":"running","accepted":0,"output":""}
poll=read()
assert poll["method"]=="debug.poll" and poll["params"]=={"sessionId":identity["sessionId"]}
`;

it("requires debug methods and validated run parameters before opening the child channel", async () => {
  const legacy = setup(session);
  await legacy.connection.connect();
  await expect(legacy.connection.startDebug(python, vi.fn())).rejects.toThrow(/lacks/);
  const { connection } = setup(support);
  await connection.connect();
  await expect(connection.startDebug(python, vi.fn(), AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(connection.startDebug({ ...python, mode: "debug" }, vi.fn())).rejects.toThrow(
    /run configuration/,
  );
  for (const name of ["LLDB_DEBUGSERVER_PATH", "PYDEVD_DEBUG", "DEBUGPY_LOG_DIR"]) {
    const runtime = { ...python.runtime!, env: { [name]: "value" } };
    await expect(connection.startDebug({ ...python, runtime }, vi.fn())).rejects.toThrow(/Reserved/);
  }
  expect(stub).toHaveBeenCalledTimes(2);
});

it.each([
  [-32055, /^debugpy is unavailable/],
  [-32056, /^LLVM debugger unavailable/],
  [-32057, /^The debug adapter could not start/],
] as const)("maps adapter failure %i without leaking remote output", async (code, reason) => {
  const { connection } = setup(
    support +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"private details"}}))
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.startDebug(code === -32056 ? binary : python, vi.fn())).rejects.toThrow(reason);
  expect(connection.connected).toBe(true);
});

it.each([
  [python, '"sessionId":"bad"'],
  [python, '"pid":0'],
  [python, '"releaseId":"b"*64'],
  [python, '"root":root+"/../files"'],
  [python, '"adapter":"lldb"'],
  [python, '"python":"../bin/python"'],
  [binary, '"root":"/another"+root'],
  [binary, '"python":"/usr/bin/python3"'],
] as const)("rejects unbound debug.start metadata $1", async (target, invalid) => {
  const { connection } = setup(support + `send({**identity,${invalid}},2)\nsys.stdin.read()`);
  await connection.connect();
  await expect(connection.startDebug(target, vi.fn())).rejects.toThrow(/identity/);
  expect(connection.connected).toBe(true);
});

it("retries short pipe writes and parses DAP frames split across headers, UTF-8 and poll boundaries", async () => {
  const { connection, dir } = setup(
    started +
      String.raw`
event=frame({"type":"event","event":"output","seq":0,"body":{"output":"你"}})
split=event.index("你".encode())+1
response=frame({"type":"response","request_seq":1,"seq":0,"success":True,"command":"initialize"})
send({**update,"output":encode(event[:8])},3)
part=base64.b64decode(read()["params"]["input"])
assert len(part)==65536
send({**update,"accepted":65000,"output":encode(event[8:split])},4)
rest=base64.b64decode(read()["params"]["input"])
assert rest.startswith(part[65000:])
raw=part[:65000]+rest
header,data=raw.split(b"\r\n\r\n",1)
assert header==b"Content-Length: %d"%len(data)
assert json.loads(data)=={"seq":1,"type":"request","command":"initialize","arguments":{"test":"界"*24000}}
send({**update,"accepted":len(rest),"output":encode(event[split:]+response),"status":"exited","exitCode":0},5)
sys.stdin.read()
`,
  );
  await connection.connect();
  const output = vi.fn();
  const debug = await connection.startDebug(python, output);
  expect(debug).toMatchObject({
    pid: 123,
    adapter: "debugpy",
    root: `${dir}/${python.directory}/releases/${python.releaseId}/files`,
    python: "/usr/bin/python3",
  });
  const request = { seq: 1, type: "request", command: "initialize" };
  expect(() => debug.send({})).toThrow(/Invalid DAP/);
  expect(() => debug.send({ ...request, arguments: { test: "x".repeat(8 * 1024 * 1024) } })).toThrow(/8 MiB/);
  debug.send({ ...request, arguments: { test: "界".repeat(24000) } });
  await expect(debug.done).resolves.toEqual({ status: "exited", exitCode: 0 });
  expect(debug.stop()).toBe(debug.done);
  expect(output.mock.calls).toEqual([
    [{ type: "event", event: "output", seq: 0, body: { output: "你" } }],
    [{ type: "response", request_seq: 1, seq: 0, success: true, command: "initialize" }],
  ]);
  expect(stub.mock.calls[1]?.slice(0, 2)).toEqual(stub.mock.calls[0]?.slice(0, 2));
  expect(connection.connected).toBe(true);
});

it.each([
  'b"x"*4097',
  'b"Content-Length: 8388609\\r\\n\\r\\n"',
  'b"Content-Length: 1\\r\\nContent-Length: 2\\r\\n\\r\\n{}"',
  'b"Content-Length: 100\\r\\n\\r\\n{}"',
  'b"Content-Length: 2\\r\\n\\r\\n\\xff\\xff"',
  'b"Content-Length: 2\\r\\n\\r\\n!?"',
  'frame(["not a message"])',
  'frame({"seq":1,"type":"response","command":"initialize"})',
])("drops malformed adapter output %s without dropping the SSH parent", async (invalid) => {
  const { connection } = setup(
    started +
      `
send({**update,"status":"exited","exitCode":0,"output":encode(${invalid})},3)
sys.stdin.read()
`,
  );
  await connection.connect();
  const output = vi.fn();
  const debug = await connection.startDebug(binary, output);
  await expect(debug.done).resolves.toEqual({
    status: "lost",
    error: "Remote debug adapter disconnected or returned invalid data.",
  });
  expect(output).not.toHaveBeenCalled();
  expect(connection.connected).toBe(true);
});

it("isolates Python and C++ debuggers, shares each app slot and stops live adapters on disconnect", async () => {
  const { connection } = setup(
    started +
      String.raw`
while poll["method"]=="debug.poll":
    assert poll["params"]["sessionId"]==identity["sessionId"]
    send(update,poll["id"])
    poll=read()
assert poll["method"]=="debug.stop" and poll["params"]=={"sessionId":identity["sessionId"]}
send({"sessionId":identity["sessionId"],"stopped":True},poll["id"])
sys.stdin.read()
`,
  );
  await connection.connect();
  const abort = new AbortController();
  const pending = connection.startDebug(python, vi.fn(), abort.signal);
  await expect(connection.startProcess(python, vi.fn())).rejects.toThrow(/already/);
  const [first, second] = await Promise.all([pending, connection.startDebug(binary, vi.fn())]);
  expect(first.adapter).toBe("debugpy");
  expect(second.adapter).toBe("lldb");
  expect(first.sessionId).not.toBe(second.sessionId);
  abort.abort();
  await expect(first.done).resolves.toEqual({ status: "stopped" });
  await expect(connection.startDebug(binary, vi.fn())).rejects.toThrow(/already/);
  const replacement = await connection.startDebug(python, vi.fn());
  await connection.close();
  await expect(second.done).resolves.toEqual({ status: "stopped" });
  await expect(replacement.done).resolves.toEqual({ status: "stopped" });
});

it("checks the real Runner's release and cross-connection app lock before adapter discovery", async () => {
  const { connection, dir } = setup();
  const peer = new SSHConnection(dir, profile);
  const { projectId, environment, directory } = python;
  const target = { projectId, environment, directory };
  const transport = new ProjectTransport(connection, dir);
  const files = [{ source: "main.py", path: "main.py" }];
  const signal = new AbortController().signal;
  writeFileSync(join(dir, "main.py"), "input()\n");
  try {
    await Promise.all([connection.connect(), peer.connect()]);
    const plan = await transport.preview(target, files, signal);
    const release = await transport.sync(target, files, plan, signal);
    const request = { ...python, releaseId: release.previous! };
    await expect(peer.startDebug(python, vi.fn())).rejects.toThrow(/release/);
    await expect(peer.inspectDebugpy(python)).rejects.toThrow(/release/);
    const app = await connection.startProcess(request, vi.fn());
    expect(["ready", "missing"]).toContain((await connection.inspectDebugpy(request)).status);
    await expect(peer.startDebug(request, vi.fn())).rejects.toThrow(/already running/);
    await expect(app.stop()).resolves.toEqual({ status: "stopped" });
    expect(peer.connected).toBe(true);
  } finally {
    await peer.close();
  }
});

const tools =
  prelude +
  String.raw`
hello["capabilities"].extend(["debug.start","debug.poll","debug.stop","debugpy.inspect","debugpy.install",
                              "environment.inspect","environment.install"])
send(hello)
request=read()
if request["method"]=="device.inspect":
    send(request["params"],2)
    sys.stdin.read()
    sys.exit()
`;

it("requires debugpy support on both channels without removing older Runner features", async () => {
  const { connection } = setup(support);
  await connection.connect();
  await expect(connection.inspectDebugpy(python)).rejects.toThrow(/lacks debugpy.inspect/);
  await expect(connection.installDebugpy(python, "pypi")).rejects.toThrow(/lacks debugpy.install/);
  expect(stub).toHaveBeenCalledTimes(1);
  expect(connection.connected).toBe(true);

  const changed = setup(
    tools.replace(
      "send(hello)",
      String.raw`
if os.path.exists("parent"):
    hello["capabilities"].remove("debugpy.install")
open("parent","w").close()
send(hello)
`,
    ),
  );
  await changed.connection.connect();
  await expect(changed.connection.installDebugpy(python, "pypi")).rejects.toThrow(/lacks debugpy.install/);
  await expect(changed.connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("rejects invalid or canceled debugpy requests before opening any SSH child", async () => {
  const { connection } = setup(tools);
  await connection.connect();
  const env = { DEBUGPY_LOG_DIR: "unexpected" };
  for (const input of [
    binary,
    { ...python, mode: "debug" as const },
    { ...python, runtime: { ...python.runtime!, env } },
    { ...python, source: "pypi" },
  ]) {
    await expect(connection.inspectDebugpy(input)).rejects.toThrow();
    await expect(connection.installDebugpy(input, "pypi")).rejects.toThrow();
  }
  await expect(connection.installDebugpy(python, "other" as "pypi")).rejects.toThrow(/offline wheel/);
  await expect(connection.inspectDebugpy(python, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(connection.installDebugpy(python, "wheelhouse", AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("sends copied Python and ROS launch parameters, exposing a source only for installation", async () => {
  const input: RemoteProcessRequest = {
    ...python,
    pythonEnvironment: { mode: "isolated", source: "wheelhouse", requirements: ["demo"] },
    ros2: { distribution: "humble", domainId: 74 },
  };
  const { connection } = setup(
    tools +
      String.raw`
expected=json.loads('${JSON.stringify(input)}')
if request["method"]=="debugpy.inspect":
    assert request["params"]==expected
    send({"status":"missing","provider":None},2)
else:
    assert request["method"]=="debugpy.install"
    source=request["params"].pop("source")
    assert request["params"]==expected and source in ("wheelhouse","pypi")
    send({"status":"ready","provider":"private" if source=="wheelhouse" else "interpreter"},2)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.inspectDebugpy(input)).resolves.toEqual({ status: "missing", provider: null });
  await expect(connection.installDebugpy(input, "pypi")).resolves.toEqual({
    status: "ready",
    provider: "interpreter",
  });
  const pending = connection.installDebugpy(input, "wheelhouse");
  input.pythonEnvironment!.requirements.push("modified");
  input.ros2!.domainId = 2;
  await expect(pending).resolves.toEqual({ status: "ready", provider: "private" });
  expect(stub).toHaveBeenCalledTimes(4);
  for (const child of stub.mock.results.slice(1)) expect(child.value.exitCode).toBe(0);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("cancels checks and installations without ending the parent connection", async () => {
  const { connection, dir } = setup(
    tools +
      String.raw`
open(request["method"],"w").close()
sys.stdin.read()
`,
  );
  await connection.connect();
  for (const action of ["inspect", "install"]) {
    const control = new AbortController();
    const pending = expect(
      action === "inspect"
        ? connection.inspectDebugpy(python, control.signal)
        : connection.installDebugpy(python, "wheelhouse", control.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(existsSync(join(dir, "debugpy." + action))).toBe(true));
    if (action === "install")
      await expect(connection.installDebugpy(python, "pypi")).rejects.toThrow(/already/);
    control.abort();
    await pending;
    expect(connection.connected).toBe(true);
  }
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("keeps debugpy status and provider values consistent and rejects unexpected fields", () => {
  for (const status of ["missing", "damaged", "environment-missing"]) {
    expect(debugpyStatus({ status, provider: null })).toEqual({ status, provider: null });
    expect(() => debugpyStatus({ status, provider: "private" })).toThrow();
  }
  for (const value of [
    null,
    {},
    { status: "ready", provider: null },
    { status: "ready", provider: "global" },
    { status: "missing" },
    { status: "unknown", provider: null },
    { status: "ready", provider: "private", path: "untrusted" },
  ])
    expect(() => debugpyStatus(value)).toThrow(/Invalid SSH Runner debugpy status/);
});

it.each([
  [-32062, /offline wheel/],
  [-32063, /PyPI/],
  [-32064, /private debugpy/],
] as const)("maps debugpy installation failure %i without exposing remote logs", async (code, reason) => {
  const { connection } = setup(
    tools +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"sensitive"}}))
sys.stdin.read()
`,
  );
  await connection.connect();
  const failure = await connection.installDebugpy(python, "wheelhouse").catch((err: Error) => err);
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toMatch(reason);
  expect(String(failure)).not.toContain("sensitive");
  expect(connection.connected).toBe(true);
});
