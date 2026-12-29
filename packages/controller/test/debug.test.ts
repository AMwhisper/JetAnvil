import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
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
    const app = await connection.startProcess(request, vi.fn());
    await expect(peer.startDebug(request, vi.fn())).rejects.toThrow(/already running/);
    await expect(app.stop()).resolves.toEqual({ status: "stopped" });
    expect(peer.connected).toBe(true);
  } finally {
    await peer.close();
  }
});
