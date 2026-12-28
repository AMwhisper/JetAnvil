import { session, setup, stub } from "./ssh-peer.ts";
import { build, engineWorkspace, hash } from "./workspace.ts";
import { expect, it, vi } from "vitest";
import {
  executeVideo,
  executeDeployment,
  executeEngine,
  type VideoRequest,
  type VideoFrame,
  type EngineLog,
} from "../src/index.ts";

const signal = new AbortController().signal;
const pixels = Buffer.alloc(640 * 640 * 3, 33);
async function* source() {
  yield pixels;
}
const run: VideoRequest = {
  operation: "run",
  engine: build,
  engineSha256: hash("engine"),
  engineSize: 42,
  fingerprint: hash("deploy"),
  videoSha256: hash("clip"),
};
const verify: VideoRequest = {
  ...run,
  operation: "verify",
  runId: "c".repeat(32),
  resultSha256: "d".repeat(64),
};

const started =
  session +
  `
import hashlib,base64
assert request["method"]=="video.start"
p=request["params"]
assert set(p)=={"operation","engine","engineSha256","engineSize","fingerprint","videoSha256"} | ({"runId","resultSha256"} if p["operation"]=="verify" else set())
job={"jobId":"b"*32}
send(job,2)
def receive(method):
    call=read()
    assert call["method"]=="video."+method and call["params"]==job
    return call["id"]
def poll(status,**extra):
    send({**job,"status":status,"logs":[],**extra},receive("poll"))
result={k:p[k] for k in ("operation","fingerprint","engineSha256","videoSha256")}
result.update({"mode":"simulation","applicationSha256":p["engine"]["files"][1]["sha256"],"runId":"c"*32,"resultSha256":"d"*64,"frames":1,"detections":1,"meanLatencyMs":3})
`;
const ready =
  started +
  `
poll("ready",logs=[{"sequence":1,"stream":"system","text":"Decoder ready"}])
`;
const uploaded =
  ready +
  `
data=bytearray()
identity={**job,"imageSha256":"${hash(pixels)}","index":1}
for pos in range(0,640*640*3,262144):
    call=read()
    assert call["method"]=="video.frame"
    block=call["params"].pop("data")
    assert call["params"]=={**identity,"offset":pos}
    rgb=base64.b64decode(block,validate=True)
    assert len(rgb)==min(262144,640*640*3-pos)
    data.extend(rgb)
    send({**identity,"offset":len(data)},call["id"])
assert hashlib.sha256(data).hexdigest()==identity["imageSha256"]
t={"memoryUsedMiB":0,"memoryTotalMiB":8192,"gpuPercent":42.5,"temperatureC":45,"sensor":"GPU"}
box={"classId":79,"score":1,"x1":0,"y1":1,"x2":640,"y2":640}
frame={"index":1,"imageSha256":identity["imageSha256"],"latencyMs":3,"telemetry":t,"boxes":[box]}
`;
const finished =
  uploaded +
  `
poll("frame",frame=frame)
send({"finishing":True},receive("finish"))
`;
const end = '\npoll("succeeded",result=result)\nsys.stdin.read()';

it("streams one acknowledged frame before finishing and binds the final output", async () => {
  const { connection } = setup(finished + end);
  await connection.connect();
  let consumed = false;
  async function* decode() {
    yield pixels;
    expect(consumed).toBe(true);
  }
  const events: EngineLog[] = [];
  const task = executeVideo(
    connection,
    run,
    decode(),
    signal,
    (frame) => {
      expect(frame.telemetry).toMatchObject({ memoryUsedMiB: 0, gpuPercent: 42.5, sensor: "GPU" });
      expect(frame.imageSha256).toBe(hash(pixels));
      consumed = true;
      frame.boxes.length = 0; // Observers cannot alter accumulated totals.
    },
    (log) => events.push(log),
  );
  await expect(connection.discover()).rejects.toThrow(/video job/);
  await expect(executeEngine(connection, build, signal)).rejects.toThrow(/in progress/);
  const result = await task;
  expect(result).toMatchObject({
    operation: "run",
    frames: 1,
    detections: 1,
    meanLatencyMs: 3,
    runId: verify.runId,
  });
  expect(events).toEqual([{ sequence: 1, stream: "system", text: "Decoder ready" }]);
  expect(stub).toHaveBeenCalledOnce();
});

it("rejects nonvideo parameters, unbound sources or a Verify decoder before transmitting", async () => {
  const { connection } = setup(
    session +
      `
assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()`,
  );
  await connection.connect();
  for (const bad of [
    { operation: "check" },
    { engine: { ...build, environment: "../x" } },
    { videoSha256: "x" },
    { imageSha256: hash("other") },
    { pixels },
    { runId: verify.runId },
    { path: "local.mp4" },
    { operation: "verify" },
  ])
    await expect(
      executeVideo(connection, { ...run, ...bad } as VideoRequest, source(), signal),
    ).rejects.toThrow();
  await expect(executeVideo(connection, run, undefined, signal)).rejects.toThrow();
  await expect(executeVideo(connection, verify, source(), signal)).rejects.toThrow();
  await expect(executeVideo(connection, run, source(), AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each([
  't["gpuPercent"]=101',
  't["gpuPercent"]=True',
  't["temperatureC"]=None',
  't["temperatureC"]=251',
  't["sensor"]=""',
  't["sensor"]="GPU/temperature"',
  't["memoryUsedMiB"]=8193',
  't["memoryTotalMiB"]=1.2',
  'del t["sensor"]',
  't["extra"]=0',
  'box["classId"]=80',
  'frame["boxes"]=[box]*101',
  'frame["latencyMs"]=0',
  'frame["index"]=2',
  'frame["imageSha256"]="b"*64',
])("rejects malformed or stale frame evidence (%s)", async (mutation) => {
  const { connection } = setup(uploaded + mutation + '\npoll("frame",frame=frame)\nsys.stdin.read()');
  await connection.connect();
  const seen = vi.fn();
  await expect(executeVideo(connection, run, source(), signal, seen)).rejects.toThrow();
  expect(seen).not.toHaveBeenCalled();
  expect(connection.connected).toBe(false);
});

it.each([
  'result["frames"]=2',
  'result["detections"]=0',
  'result["meanLatencyMs"]=3.01',
  'result["videoSha256"]="f"*64',
  'result["applicationSha256"]="a"*64',
])("rejects totals or identity inconsistent with the acknowledged frames (%s)", async (mutation) => {
  const { connection } = setup(finished + mutation + end);
  await connection.connect();
  await expect(executeVideo(connection, run, source(), signal)).rejects.toThrow(
    /video (frame totals|result identity)/,
  );
  expect(connection.connected).toBe(false);
});

it.each([
  [run, started + end, /transition/],
  [verify, ready + "sys.stdin.read()", /transition/],
  [verify, started + 'result["runId"]="f"*32' + end, /receipt/],
  [verify, started + 'result["resultSha256"]="f"*64' + end, /receipt/],
  [run, uploaded + 'poll("ready")\nsys.stdin.read()', /transition/],
  [
    run,
    ready + 'read();send({**job,"index":1,"imageSha256":"f"*64,"offset":262144},4)\nsys.stdin.read()',
    /digest/,
  ],
] as const)("enforces the video state machine and receipt on %o", async (request, script, error) => {
  const { connection } = setup(script);
  await connection.connect();
  await expect(
    executeVideo(connection, request, request === run ? source() : undefined, signal),
  ).rejects.toThrow(error);
  expect(connection.connected).toBe(false);
});

const cancel =
  ready +
  `
send({"canceled":True},receive("cancel"))
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},5)
sys.stdin.read()`;

it("accepts absent hardware readings as null and never substitutes synthetic telemetry", async () => {
  const { connection } = setup(
    uploaded +
      `
frame["telemetry"]={key:None for key in t}
poll("frame",frame=frame)
send({"finishing":True},receive("finish"))
` +
      end,
  );
  await connection.connect();
  const seen: VideoFrame[] = [];
  await executeVideo(connection, run, source(), signal, (frame) => seen.push(frame));
  expect(seen[0]?.telemetry).toEqual({
    gpuPercent: null,
    temperatureC: null,
    sensor: null,
    memoryUsedMiB: null,
    memoryTotalMiB: null,
  });
});

it("sanitizes rejected video requests without pulling frames or retrying", async () => {
  const { connection } = setup(
    session +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32012,"message":"private"}}))
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},3)
sys.stdin.read()`,
  );
  await connection.connect();
  const pulled = vi.fn();
  async function* decode() {
    pulled();
    yield pixels;
  }
  const task = executeVideo(connection, run, decode(), signal);
  await expect(task).rejects.toThrow(/video request rejected/);
  await expect(task).rejects.not.toThrow(/private/);
  expect(pulled).not.toHaveBeenCalled();
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each(["empty", "bad", "failed"] as const)("cancels on an %s decoder before any frame", async (reason) => {
  const { connection } = setup(cancel);
  await connection.connect();
  async function* decode() {
    if (reason === "bad") yield pixels.subarray(1);
    if (reason === "failed") throw new Error("decoder failure");
  }
  await expect(executeVideo(connection, run, decode(), signal)).rejects.toThrow(/frames|RGB|decoder failure/);
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each(["abort", "disconnect"] as const)("releases a stalled source on %s", async (reason) => {
  const { connection } = setup(reason === "abort" ? cancel : ready + "time.sleep(0.05)\nsys.exit(1)");
  await connection.connect();
  const abort = new AbortController();
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  const waiting = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          if (reason === "abort") abort.abort();
          return new Promise<IteratorResult<Uint8Array>>(() => {});
        },
        return: close,
      };
    },
  };
  const task = executeVideo(connection, run, waiting, abort.signal);
  if (reason === "abort") {
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
  } else await expect(task).rejects.toThrow(/video state is unknown/);
  expect(close).toHaveBeenCalledOnce();
  expect(stub).toHaveBeenCalledOnce();
});

it("uses the bundled video Runner for multiple frames and verifies the same receipt without resending", async () => {
  const { connection, request, release, existing } = await engineWorkspace();
  const engine = { ...request, ...release, operation: "verify" as const, files: await existing() };
  const chosen = await executeEngine(connection, engine, signal);
  const target = {
    engine,
    engineSha256: chosen.sha256,
    engineSize: chosen.size,
    fingerprint: hash("deployment"),
  };
  await executeDeployment(connection, { ...target, operation: "check" }, signal);
  await executeDeployment(connection, { ...target, operation: "deploy" }, signal);
  const req: VideoRequest = { ...target, operation: "run", videoSha256: run.videoSha256 };
  const seen: VideoFrame[] = [];
  async function* decode() {
    for (let i = 0; i < 3; i++) {
      expect(seen).toHaveLength(i);
      yield Buffer.alloc(pixels.length, i);
    }
  }
  const result = await executeVideo(connection, req, decode(), signal, (f) => seen.push(f));
  expect(seen.map((f) => f.index)).toEqual([1, 2, 3]);
  expect(result.frames).toBe(3);
  expect(result.detections).toBe(seen.reduce((n, f) => n + f.boxes.length, 0));
  const receipt = {
    ...req,
    operation: "verify" as const,
    runId: result.runId,
    resultSha256: result.resultSha256,
  };
  expect(await executeVideo(connection, receipt, undefined, signal)).toEqual({
    ...result,
    operation: "verify",
  });
  await expect(
    executeVideo(connection, { ...receipt, videoSha256: hash("other") }, undefined, signal),
  ).rejects.toThrow();
  const abort = new AbortController();
  await expect(
    executeVideo(connection, req, source(), abort.signal, () => abort.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(connection.connected).toBe(true);
  expect(stub).toHaveBeenCalledOnce();
}, 12000);
