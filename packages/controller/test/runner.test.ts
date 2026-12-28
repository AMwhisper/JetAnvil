import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { RunnerClient } from "../src/index.ts";

const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

const handshake = String.raw`
import sys, os, json, time
assert sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode
assert os.getcwd() == os.path.dirname(__file__)
assert "HOME" not in os.environ and "PATH" not in os.environ
assert json.loads(sys.stdin.readline()) == {
    "jsonrpc": "2.0", "method": "initialize", "params": {"protocolVersion": 1}, "id": 1
}
def send(result, idx=2):
    print(json.dumps({"jsonrpc":"2.0","id":idx,"result":result}), flush=True)
hello = {"protocolVersion":1, "capabilities":["device.discover","device.inspect"], "runnerVersion":"0.2.9"}
`;

const session =
  handshake +
  String.raw`
send(hello, 1)
request = json.loads(sys.stdin.readline())
assert request["id"] == 2 and request["jsonrpc"] == "2.0"
assert sys.stdin.read() == ""
`;

function script(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "jetanvil runner-"));
  directories.push(dir);
  const path = join(dir, "runner script.py");
  writeFileSync(path, source);
  return { client: new RunnerClient(path), dir };
}

it("negotiates in each process, preserves split UTF-8, and exposes only candidate fields", async () => {
  const { client } = script(
    session +
      String.raw`
if request["method"] == "device.discover":
    assert request["params"] == {}
    value = {"jsonrpc":"2.0", "id":2, "result":{"devices":[
        {"id":"local", "label":"Local host", "architecture":"amd64", "ignored":"private"},
        {"id":"orin-sample", "label":"Orin sample", "architecture":"arm64", "model":"Jetson · 8GB"}
    ]}}
    frame = json.dumps(value, ensure_ascii=False).encode() + b"\r\n"
    split = frame.index("·".encode()) + 1
    sys.stdout.buffer.write(frame[:split])
    sys.stdout.buffer.flush()
    time.sleep(0.01)
    sys.stdout.buffer.write(frame[split:])
else:
    assert request["method"] == "device.inspect"
    assert request["params"] in ({"deviceId":"local"},{"deviceId":"orin-sample"})
    send({**request["params"], "inventory":"complete", "installed":["a"] * 100000})
`,
  );
  const signal = new AbortController().signal;
  expect(await client.discover(signal)).toEqual([
    { id: "local", label: "Local host", architecture: "amd64" },
    { id: "orin-sample", label: "Orin sample", architecture: "arm64", model: "Jetson · 8GB" },
  ]);
  for (const deviceId of ["local", "orin-sample"]) {
    const result = await client.inspect(deviceId, signal);
    expect(result).toMatchObject({ deviceId, inventory: "complete" });
    expect(result).toHaveProperty("installed.length", 100000);
  }
  expect(getEventListeners(signal, "abort")).toHaveLength(0);
});

it("rejects relative scripts, unknown devices and pre-canceled probes before starting Python", async () => {
  expect(() => new RunnerClient("./runner.py")).toThrow(/absolute/);
  const { client, dir } = script('open("started","w").close()');
  await expect(client.inspect("ssh:jetson")).rejects.toThrow(/Unknown Runner device/);
  await expect(client.discover(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(existsSync(join(dir, "started"))).toBe(false);
});

it.each([
  ['send({**hello, "protocolVersion":2}, 1)', /handshake/],
  ['send({**hello, "capabilities":["device.inspect"]}, 1)', /does not advertise/],
  ['send(hello, "1")', /request ID/],
  ['print(json.dumps({"jsonrpc":"2.0","result":{},"error":{},"id":1}))', /envelope/],
  ['print(json.dumps({"jsonrpc":"1.0","result":{},"id":1}))', /envelope/],
  [
    'print(json.dumps({"jsonrpc":"2.0","error":{"code":-32002,"message":"private path"},"id":1}))',
    /^Runner rejected the request \(RPC error -32002\)\.$/,
  ],
  ['print(json.dumps({"jsonrpc":"2.0","error":{"code":"invalid"},"id":1}))', /Invalid Runner error/],
  ['print("not JSON")', /Invalid UTF-8 JSON/],
  [String.raw`sys.stdout.buffer.write(b'{"id":1,"result":"\xff"}\n')`, /Invalid UTF-8 JSON/],
  ['print("x" * (8 * 1024 * 1024))', /exceeds 8 MiB/],
  ["pass", /Incomplete/],
] as const)("rejects invalid initialization before inspecting devices (%s)", async (source, message) => {
  const { client } = script(handshake + source);
  await expect(client.discover()).rejects.toThrow(message);
});

it.each([
  ['send({"deviceId":"local"}, 1)', /request ID/],
  ['send({"deviceId":"orin-sample"})', /wrong device/],
  ['send({"deviceId":"local"}); send({"deviceId":"local"})', /extra Runner output/],
  ['print("{}", end="")', /Incomplete/],
  [
    'send({"deviceId":"local"}); print("private path", file=sys.stderr); sys.exit(3)',
    /^Runner exited unexpectedly \(3\)\.$/,
  ],
] as const)(
  "rejects an unsuccessful inspection even after a good handshake (%s)",
  async (source, message) => {
    const { client } = script(session + source);
    await expect(client.inspect("local")).rejects.toThrow(message);
  },
);

it.each([
  "[]",
  "[sample]",
  "[local,local]",
  "[local,{'id':'ssh'}]",
  "[{**local,'model':123}]",
  "[{**local,'label':'bad\\nname'}]",
])("rejects an invalid local discovery result (%s)", async (devices) => {
  const { client } = script(
    session +
      `
local = {"id":"local","label":"Local host","architecture":"amd64"}
sample = {**local, "id":"orin-sample"}
send({"devices":${devices}})
`,
  );
  await expect(client.discover()).rejects.toThrow(/Runner/);
});

it("surfaces startup failures without including paths in the UI", async () => {
  const { dir } = script("");
  const client = new RunnerClient(join(dir, "missing", "private.py"));
  await expect(client.discover()).rejects.toThrow(
    /^Cannot start Runner\. Check \/usr\/bin\/python3 and the extension installation\.$/,
  );
});

it("cancels during inspection, waits for process exit and releases its signal listener", async () => {
  const { client, dir } = script(
    session +
      `
with open("ready", "w") as out:
    out.write(str(os.getpid()))
time.sleep(60)
`,
  );
  const abort = new AbortController();
  const pending = client.inspect("local", abort.signal);
  const marker = join(dir, "ready");
  try {
    await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toMatch(/^\d+$/));
  } finally {
    abort.abort();
  }
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const pid = Number(readFileSync(marker, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});

it("bounds a stalled handshake by an overall deadline", async () => {
  const { client } = script("import time; time.sleep(60)");
  const abort = new AbortController();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = client.discover(abort.signal);
  vi.advanceTimersByTime(30_000);
  vi.useRealTimers();
  await expect(pending).rejects.toThrow(/timed out/);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});
