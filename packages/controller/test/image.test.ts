import { session, setup, stub } from "./ssh-peer.ts";
import { build, engineWorkspace, hash } from "./workspace.ts";
import { expect, it } from "vitest";
import { executeDeployment, executeEngine, type DeploymentRequest } from "../src/index.ts";

const signal = new AbortController().signal;
const pixels = Buffer.alloc(640 * 640 * 3, 37);
const imageSha256 = hash(pixels);
const run: DeploymentRequest = {
  operation: "run",
  engine: build,
  engineSha256: hash("engine"),
  engineSize: 100,
  fingerprint: hash("deploy"),
  imageSha256,
};
const verify: DeploymentRequest = {
  ...run,
  operation: "verify",
  runId: "a".repeat(32),
  resultSha256: "c".repeat(64),
};

const ready = `
assert request["method"]=="deployment.start"
p=request["params"]
assert ("pixels" not in p and p["imageSha256"]=="${imageSha256}")
job={"jobId":"a"*32}
send(job,request["id"])
poll=read()
assert poll["method"]=="deployment.poll" and poll["params"]==job
box={"classId":79,"score":0.8,"x1":0,"x2":640,"y1":0.5,"y2":640}
summary={"imageSha256":p["imageSha256"],"frames":1,"detections":1,"maxScore":0.8,"latencyMs":3,"boxes":[box],"timingsMs":[1,2,3,4,5]}
out={k:p[k] for k in ("operation","fingerprint","engineSha256")}
out.update({"mode":p["engine"]["mode"],"applicationSha256":p["engine"]["files"][1]["sha256"],"compatible":True,"cached":p["operation"]=="verify","runId":"a"*32,"resultSha256":"c"*64,"summary":summary})
`;
const done = `
send({**job,"status":"succeeded","logs":[],"result":out},poll["id"])
sys.stdin.read()
`;

it("sends exactly five bounded RGB chunks from a snapshot under one exclusive deployment lock", async () => {
  const { connection } = setup(
    session +
      `
import hashlib,base64
data=bytearray()
for offset in range(0,640*640*3,262144):
    assert request["method"]=="deployment.frame"
    p=request["params"]
    assert set(p)=={"offset","data","imageSha256"}
    assert p["offset"]==offset and p["imageSha256"]=="${imageSha256}"
    chunk=base64.b64decode(p["data"],validate=True)
    assert base64.b64encode(chunk).decode()==p["data"]
    assert len(chunk)==min(262144,640*640*3-offset)
    data.extend(chunk)
    send({"imageSha256":p["imageSha256"],"offset":len(data)},request["id"])
    request=read()
assert hashlib.sha256(data).hexdigest()=="${imageSha256}"
assert set(request["params"])=={"operation","engine","engineSha256","engineSize","fingerprint","imageSha256"}
` +
      ready +
      done,
  );
  await connection.connect();
  const input = { ...run, pixels: new Uint8Array(pixels) };
  const task = executeDeployment(connection, input, signal);
  input.pixels.fill(0);
  input.imageSha256 = hash("new");
  await expect(executeEngine(connection, build, signal)).rejects.toThrow(/in progress/);
  await expect(connection.discover()).rejects.toThrow(/in progress/);
  const result = await task;
  expect(result.summary).toEqual({
    imageSha256,
    frames: 1,
    detections: 1,
    maxScore: 0.8,
    latencyMs: 3,
    timingsMs: [1, 2, 3, 4, 5],
    boxes: [{ classId: 79, score: 0.8, x1: 0, x2: 640, y1: 0.5, y2: 640 }],
  });
  expect(stub).toHaveBeenCalledOnce();
});

it("rejects missing, mis-sized, changed or unwanted pixels before issuing any RPC", async () => {
  const { connection } = setup(
    session +
      `
assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()`,
  );
  await connection.connect();
  for (const input of [
    run,
    { ...run, pixels: pixels.subarray(1) },
    { ...run, pixels: new Uint16Array((640 * 640 * 3) / 2) },
    { ...run, pixels, imageSha256: hash("different") },
    { ...run, pixels, imageSha256: "bad" },
    { ...run, operation: "check" },
    { ...run, operation: "deploy" },
    { ...verify, pixels },
    { ...run, pixels, imageSha256: undefined },
    { ...verify, imageSha256: "invalid" },
  ])
    await expect(executeDeployment(connection, input as DeploymentRequest, signal)).rejects.toThrow();
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each(["cancel", "reject"] as const)(
  "discards the partial frame on %s and preserves SSH",
  async (reason) => {
    const { connection } = setup(
      session +
        `
assert request["method"]=="deployment.frame"
` +
        (reason === "cancel"
          ? 'send({"imageSha256":request["params"]["imageSha256"],"offset":262144},2)'
          : 'print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32011,"message":"private"}}))') +
        `
assert read()=={"jsonrpc":"2.0","id":3,"method":"deployment.frame","params":{"abort":True}}
send({"aborted":True},3)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},4)
sys.stdin.read()`,
    );
    await connection.connect();
    const abort = new AbortController();
    const task = executeDeployment(connection, { ...run, pixels }, abort.signal);
    if (reason === "cancel") {
      abort.abort();
      await expect(task).rejects.toMatchObject({ name: "AbortError" });
    } else {
      await expect(task).rejects.toThrow(/image upload rejected/);
      await expect(task).rejects.not.toThrow(/private/);
    }
    expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
    expect(stub).toHaveBeenCalledOnce();
  },
);

it.each([
  '{"imageSha256":request["params"]["imageSha256"],"offset":1}',
  '{"imageSha256":"0"*64,"offset":262144}',
  '{"imageSha256":request["params"]["imageSha256"],"offset":262144,"path":"/tmp"}',
])("closes on a mismatched frame acknowledgement %s", async (ack) => {
  const { connection } = setup(session + "send(" + ack + ",2)\nsys.stdin.read()");
  await connection.connect();
  await expect(executeDeployment(connection, { ...run, pixels }, signal)).rejects.toThrow(
    /image digest or offset/,
  );
  expect(connection.connected).toBe(false);
  expect(stub).toHaveBeenCalledOnce();
});

it.each([
  'summary["imageSha256"]="b"*64',
  'del summary["boxes"]',
  'del summary["timingsMs"]',
  'summary["detections"]=0',
  "summary.update(detections=101,boxes=[box]*101)",
  'box["classId"]=80',
  'box["classId"]=0.1',
  'box["score"]=0.81',
  'box["x2"]=641',
  'box["x1"]=-1',
  'box["x2"]=0',
  'box["y1"]=641',
  'box["y2"]=0',
  'box["label"]="arbitrary text"',
  'summary["latencyMs"]=3.002',
  'summary["timingsMs"]=[1,2,3,4]',
  'summary["timingsMs"]=[1,2,3,4,0]',
  'summary["timingsMs"]=[300001]*5',
  'out["imageSha256"]=p["imageSha256"]',
])(
  "rejects stale image identity or invalid annotations without uploading during Verify (%s)",
  async (mutation) => {
    const { connection } = setup(session + ready + mutation + done);
    await connection.connect();
    await expect(executeDeployment(connection, verify, signal)).rejects.toThrow(/image|detection|identity/);
    expect(connection.connected).toBe(false);
  },
);

it("round-trips a real RGB upload through the bundled simulation and rejects a different verification image", async () => {
  const { connection, request, release, existing } = await engineWorkspace();
  const engine = { ...request, ...release, operation: "verify" as const, files: await existing() };
  const selected = await executeEngine(connection, engine, signal);
  const target = {
    engine,
    engineSha256: selected.sha256,
    engineSize: selected.size,
    fingerprint: hash("deployment"),
  };
  await executeDeployment(connection, { ...target, operation: "check" }, signal);
  await executeDeployment(connection, { ...target, operation: "deploy" }, signal);
  const image = { ...target, operation: "run" as const, pixels, imageSha256 };
  const abort = new AbortController();
  const first = executeDeployment(connection, image, abort.signal);
  abort.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  const { summary, runId, resultSha256 } = await executeDeployment(connection, image, signal);
  expect(summary?.imageSha256).toBe(imageSha256);
  expect(summary?.boxes).toHaveLength(summary!.detections);
  expect(summary?.timingsMs).toHaveLength(5);
  const check = { ...target, operation: "verify" as const, runId, resultSha256, imageSha256 };
  await expect(
    executeDeployment(connection, { ...check, imageSha256: hash("other") }, signal),
  ).rejects.toThrow();
  expect((await executeDeployment(connection, check, signal)).summary).toEqual(summary);
  const legacy = await executeDeployment(connection, { ...target, operation: "run" }, signal);
  expect(legacy.summary).not.toHaveProperty("imageSha256");
  expect(legacy.summary).not.toHaveProperty("boxes");
  await expect(executeDeployment(connection, check, signal)).rejects.toThrow();
  expect(connection.connected).toBe(true);
});
