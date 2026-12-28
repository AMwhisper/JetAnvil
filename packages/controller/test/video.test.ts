import { session, setup, stub } from "./ssh-peer.ts";
import { build, engineWorkspace, hash } from "./workspace.ts";
import { expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import {
  executeVideo,
  validateCaptureSource,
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
const live: VideoRequest = { ...run, capture: { kind: "sample", fps: 10 } };

const started =
  session +
  `
import hashlib,base64
assert request["method"]=="video.start"
p=request["params"]
assert set(p)=={"operation","engine","engineSha256","engineSize","fingerprint","videoSha256"} | ({"runId","resultSha256"} if p["operation"]=="verify" else set()) | ({"capture"} if "capture" in p else set())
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
  await expect(executeVideo(connection, live, source(), signal)).rejects.toThrow();
  await expect(
    executeVideo(connection, { ...verify, capture: live.capture }, undefined, signal),
  ).rejects.toThrow();
  await expect(
    executeVideo(connection, { ...run, capture: { kind: "usb", device: -1, fps: 1 } }, undefined, signal),
  ).rejects.toThrow();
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
  'frame["live"]=None',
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

async function deployedVideo() {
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
  return { connection, req };
}

it("uses the bundled video Runner for multiple frames and verifies the same receipt without resending", async () => {
  const { connection, req } = await deployedVideo();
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

it("accepts only bounded capture devices, rates and credential-free, unambiguous RTSP URLs", () => {
  const rtsp = (url: string) => ({ kind: "rtsp", fps: 10, url });
  for (const source of [
    { kind: "usb", device: 0, fps: 1 },
    { kind: "csi", device: 63, fps: 30 },
    live.capture,
    rtsp("rtsp://192.168.1.200:65535/cam/~A-b_1.1"),
    rtsp("rtsp://cam-4.box"),
    rtsp("rtsp://a/" + "a".repeat(1015)),
  ])
    expect(validateCaptureSource(source)).toEqual(source);
  for (const bad of [
    null,
    {},
    { kind: "sample", fps: 0 },
    { kind: "sample", fps: 31 },
    { kind: "sample", fps: 1.5 },
    { kind: "sample", fps: true },
    { kind: "sample", fps: 1, device: 0 },
    { kind: "usb", fps: 1, device: 64 },
    { kind: "csi", fps: 1, device: "0" },
    { kind: "csi", fps: 1, device: 1.1 },
    { kind: "unknown", fps: 1 },
    { ...rtsp("rtsp://cam"), device: 0 },
    { ...rtsp("rtsp://cam"), secret: "private" },
    ...[
      "rtsp://a/" + "a".repeat(1016),
      "file:///video",
      "rtsp://private:token@cam/1",
      "rtsp://cam/a?private",
      "rtsp://cam/a#private",
      "rtsp://cam/a%20b",
      "rtsp://cam:0",
      "rtsp://cam:65536",
      "rtsp://cam:080",
      "rtsp://cam.-a",
      "rtsp://cam..a",
      "rtsp://cam.",
      "rtsp://999.1.1.1",
      "rtsp://01.2.3.4",
      "rtsp://cam\n",
      "rtsp://cam/å",
      "rtsp://[::1]/a",
      "rtsp://cam/;cmd",
    ].map(rtsp),
  ]) {
    const validate = () => validateCaptureSource(bad);
    expect(validate).toThrow(/Invalid capture source/);
    expect(validate).not.toThrow(/private|rtsp:\/\//);
  }
});

const requested =
  ready +
  `
assert p["capture"]=={"kind":"sample","fps":10}
send({"requested":True},receive("next"))
raw=b"x"*(640*360*3)
pad=b"r"*(640*140*3)
live={"rgb":base64.b64encode(raw).decode("ascii"),"dropped":2,"reconnects":1,"ageMs":33}
telemetry={"gpuPercent":0,"memoryUsedMiB":42,"memoryTotalMiB":8192,"temperatureC":None,"sensor":None}
frame={"index":1,"imageSha256":hashlib.sha256(pad+raw+pad).hexdigest(),"latencyMs":3,"telemetry":telemetry,"boxes":[],"live":live}
`;

it("rejects an ambiguous video.next acknowledgement without pulling another frame", async () => {
  const { connection } = setup(ready + 'send({"requested":1},receive("next"))\nsys.stdin.read()');
  await connection.connect();
  await expect(executeVideo(connection, live, undefined, signal)).rejects.toThrow(/acknowledgement/);
  expect(connection.connected).toBe(false);
});

it("allows immediate cancellation during a reconnect while a graceful stop is pending", async () => {
  const { connection } = setup(
    requested +
      `
poll("running",logs=[{"sequence":2,"stream":"system","text":"Live capture reconnecting"}])
send({"canceled":True},receive("cancel"))
sys.stdin.read()`,
  );
  await connection.connect();
  const stop = new AbortController();
  const task = executeVideo(
    connection,
    live,
    undefined,
    stop.signal,
    undefined,
    (log) => {
      if (log.sequence === 2) stop.abort();
    },
    AbortSignal.abort(),
  );
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(connection.connected).toBe(true);
});

it("waits for an asynchronous preview before finishing the in-flight live frame", async () => {
  const { connection } = setup(
    requested +
      `
poll("running")
poll("frame",frame=frame)
send({"finishing":True},receive("finish"))
result["detections"]=0
` +
      end,
  );
  await connection.connect();
  const finish = new AbortController();
  const result = await executeVideo(
    connection,
    live,
    undefined,
    signal,
    async (frame) => {
      expect(frame.telemetry.memoryUsedMiB).toBe(42);
      expect(frame.live).toMatchObject({ dropped: 2, reconnects: 1, ageMs: 33 });
      expect(Buffer.from(frame.live!.pixels).equals(Buffer.alloc(640 * 360 * 3, 120))).toBe(true);
      await delay(15);
      finish.abort();
    },
    undefined,
    finish.signal,
  );
  expect(result.frames).toBe(1);
  expect(result).not.toHaveProperty("capture");
});

it.each([
  'del frame["live"]',
  'frame["imageSha256"]=hashlib.sha256(raw).hexdigest()',
  'live["rgb"]="smaller"',
  'live["rgb"]="!"+live["rgb"][1:]',
  'live["ageMs"]=-1',
  'live["reconnects"]=0.1',
  'live["dropped"]=9007199254740992',
  'live["device"]=0',
])("rejects invalid capture evidence before rendering (%s)", async (mutation) => {
  const { connection } = setup(requested + mutation + '\npoll("frame",frame=frame)\nsys.stdin.read()');
  await connection.connect();
  const seen = vi.fn();
  await expect(executeVideo(connection, live, undefined, signal, seen)).rejects.toThrow(/live|Live/);
  expect(seen).not.toHaveBeenCalled();
  expect(connection.connected).toBe(false);
});

it.each(["dropped", "reconnects"])("rejects decreasing cumulative %s across frames", async (field) => {
  const { connection } = setup(
    requested +
      `
poll("frame",frame=frame)
send({"requested":True},receive("next"))
live["${field}"]=0
poll("frame",frame={**frame,"index":2})
sys.stdin.read()`,
  );
  await connection.connect();
  const seen = vi.fn((frame: VideoFrame) => {
    frame.live!.dropped = 0;
    frame.live!.reconnects = 0;
  });
  await expect(executeVideo(connection, live, undefined, signal, seen)).rejects.toThrow(/capture counters/);
  expect(seen).toHaveBeenCalledOnce();
});

it("cancels a live job even while an asynchronous preview is blocked", async () => {
  const { connection } = setup(
    requested +
      `
poll("frame",frame=frame)
send({"canceled":True},receive("cancel"))
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},7)
sys.stdin.read()`,
  );
  await connection.connect();
  const stop = new AbortController();
  const task = executeVideo(
    connection,
    live,
    undefined,
    stop.signal,
    async () => {
      stop.abort();
      await new Promise(() => {});
    },
    undefined,
    AbortSignal.abort(),
  );
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("does not expose RTSP URLs echoed in failure events or logs", async () => {
  const { connection } = setup(
    started +
      `
url=p["capture"]["url"]
poll("failed",error="Failed "+url,logs=[{"sequence":1,"stream":"stderr","text":"Opening "+url}])
sys.stdin.read()`,
  );
  await connection.connect();
  const logs: EngineLog[] = [];
  const input: VideoRequest = {
    ...run,
    capture: { kind: "rtsp", url: "rtsp://private.example/internal", fps: 1 },
  };
  const task = executeVideo(connection, input, undefined, signal, undefined, (log) => logs.push(log));
  await expect(task).rejects.toThrow(/RTSP/);
  await expect(task).rejects.not.toThrow(/private/);
  expect(JSON.stringify(logs)).not.toContain("private");
});

it("streams real Runner sample previews, stops, verifies without capture and cancels cleanly", async () => {
  const { connection, req } = await deployedVideo();
  const capture: VideoRequest = { ...req, capture: live.capture, videoSha256: hash("stream-id") };
  const finish = new AbortController();
  const seen: number[] = [];
  const result = await executeVideo(
    connection,
    capture,
    undefined,
    signal,
    (frame) => {
      seen.push(frame.index);
      expect(frame.live!.pixels.byteLength).toBe(640 * 360 * 3);
      expect(frame.live!.ageMs).toBeGreaterThanOrEqual(0);
      expect(frame.live!.reconnects).toBe(0);
      if (frame.index === 3) finish.abort();
    },
    undefined,
    finish.signal,
  );
  expect(seen).toEqual([1, 2, 3]);
  expect(result.frames).toBe(3);
  const receipt: VideoRequest = {
    ...req,
    operation: "verify",
    videoSha256: capture.videoSha256,
    resultSha256: result.resultSha256,
    runId: result.runId,
  };
  expect(await executeVideo(connection, receipt, undefined, signal)).toEqual({
    ...result,
    operation: "verify",
  });
  const stop = new AbortController();
  await expect(
    executeVideo(connection, { ...capture, videoSha256: hash("another-id") }, undefined, stop.signal, () =>
      stop.abort(),
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(connection.connected).toBe(true);
  expect(stub).toHaveBeenCalledOnce();
}, 12000);
