import { session, setup, stub } from "./ssh-peer.ts";
import { build, engineWorkspace, hash } from "./workspace.ts";
import { expect, it } from "vitest";
import {
  executeDeployment,
  executeEngine,
  type DeploymentRequest,
  type EngineRequest,
  type EngineLog,
} from "../src/index.ts";

const signal = new AbortController().signal;
const run: DeploymentRequest = {
  operation: "run",
  engine: build,
  engineSha256: hash("chosen engine"),
  engineSize: 42,
  fingerprint: hash("deployment"),
};
const receipt = { runId: "d".repeat(32), resultSha256: "c".repeat(64) };
const verify: DeploymentRequest = { ...run, operation: "verify", ...receipt };
const started =
  session +
  `
assert request["method"]=="deployment.start"
p=request["params"]
assert set(p)=={"operation","engine","fingerprint","engineSha256","engineSize"} | ({"runId","resultSha256"} if p["operation"]=="verify" else set())
job={"jobId":"b"*32}
send(job,2)
assert read()=={"jsonrpc":"2.0","id":3,"method":"deployment.poll","params":job}
log={"sequence":1,"stream":"system","text":"Checking artifacts"}
out={k:p[k] for k in ["operation","fingerprint","engineSha256"]}
app=next(f for f in p["engine"]["files"] if f["role"]=="application")
out.update({"mode":p["engine"]["mode"],"compatible":True,"applicationSha256":app["sha256"],"cached":p["operation"]=="verify"})
summary={"frames":1,"detections":8400,"maxScore":1,"latencyMs":300000}
if p["operation"] in ("run","verify"):
    out.update({"runId":"d"*32,"resultSha256":"c"*64,"summary":summary})
done={**job,"status":"succeeded","logs":[log],"result":out}
`;

it("validates the nested engine, deployment and verification receipt before transmitting any job", async () => {
  const { connection } = setup(
    session +
      `
assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()`,
  );
  await connection.connect();
  const source = { environment: build.environment, sha256: build.sha256, engineSha256: hash("other") };
  const external = {
    ...build,
    operation: "verify",
    files: [build.files[1], { role: "engine", size: 99, sha256: run.engineSha256 }],
  };
  for (const invalid of [
    { operation: "other" },
    { engineSize: 0 },
    { engineSize: 3.5 },
    { engineSize: 8 * 1024 ** 3 + 1 },
    { engineSha256: "a" },
    { fingerprint: "F".repeat(64) },
    { runId: receipt.runId },
    { resultSha256: receipt.resultSha256 },
    { operation: "verify" },
    { operation: "verify", ...receipt, runId: "bad" },
    { operation: "verify", ...receipt, resultSha256: "bad" },
    { command: "anything" },
    { engine: { ...build, args: ["--test"] } },
    { engine: { ...build, environment: "../outside" } },
    { engine: { ...build, environment: "release", operation: "reuse", source } },
    { engine: external },
    { engine: external, engineSize: 99, engineSha256: hash("other") },
  ])
    await expect(
      executeDeployment(connection, { ...run, ...invalid } as DeploymentRequest, signal),
    ).rejects.toThrow();
  await expect(executeDeployment(connection, run, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("accepts bounded summaries and pins the request even if a caller mutates its copy", async () => {
  const { connection } = setup(started + "send(done,3)\nsys.stdin.read()");
  await connection.connect();
  const input = structuredClone(verify);
  const logs: EngineLog[] = [];
  const task = connection.executeDeployment(input, signal, (log) => logs.push(log));
  input.engine.files[1]!.sha256 = hash("changed");
  input.runId = "a".repeat(32);
  expect(await task).toStrictEqual({
    operation: "verify",
    mode: "simulation",
    engineSha256: run.engineSha256,
    applicationSha256: hash("app"),
    fingerprint: run.fingerprint,
    compatible: true,
    cached: true,
    ...receipt,
    summary: { frames: 1, detections: 8400, maxScore: 1, latencyMs: 300000 },
  });
  expect(logs).toEqual([{ sequence: 1, stream: "system", text: "Checking artifacts" }]);
});

it.each([
  ['out["operation"]="check"', /identity/],
  ['out["mode"]="native"', /identity/],
  ['out["engineSha256"]="0"*64', /identity/],
  ['out["applicationSha256"]="0"*64', /identity/],
  ['out["fingerprint"]="0"*64', /identity/],
  ['out["compatible"]=False', /compatibility/],
  ['out["cached"]=1', /identity/],
  ['out["unknown"]=True', /identity/],
  ['out["runId"]="f"*32', /run ID/],
  ['out["resultSha256"]="a"*64', /digest/],
  ['del out["resultSha256"]', /digest/],
  ['del out["summary"]', /summary/],
  ['summary["frames"]=0', /summary/],
  ['summary["detections"]=2.5', /summary/],
  ['summary["detections"]=8401', /summary/],
  ['summary["latencyMs"]=300001', /summary/],
  ['summary["maxScore"]=-0.1', /summary/],
  ['summary["maxScore"]=1.01', /summary/],
  ['summary["frames"]=True', /summary/],
  ['summary["other"]=1', /summary/],
  ['log["sequence"]=2', /sequence/],
  ["sys.exit(1)", /deployment state is unknown/],
] as const)("rejects conflicting deployment evidence without a retry (%s)", async (mutation, reason) => {
  const { connection, notify } = setup(started + mutation + "\nsend(done,3)\nsys.stdin.read()");
  await connection.connect();
  await expect(executeDeployment(connection, verify, signal)).rejects.toThrow(reason);
  expect(connection.connected).toBe(false);
  expect(notify).toHaveBeenCalledOnce();
  expect(stub).toHaveBeenCalledOnce();
});

it.each(["check", "deploy"] as const)("rejects inference data attached to %s", async (operation) => {
  const { connection } = setup(started + 'out["summary"]=summary\nsend(done,3)\nsys.stdin.read()');
  await connection.connect();
  await expect(executeDeployment(connection, { ...run, operation }, signal)).rejects.toThrow(
    /inference result/,
  );
});

it("serializes deployment and engine jobs and keeps the channel after confirmed cancellation", async () => {
  const { connection } = setup(
    started +
      `
send({**job,"status":"running","logs":[log]},3)
assert read()=={"jsonrpc":"2.0","id":4,"method":"deployment.cancel","params":job}
send({"canceled":True},4)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},5)
sys.stdin.read()`,
  );
  await connection.connect();
  const controller = new AbortController();
  const pending = executeDeployment(connection, run, controller.signal, () => controller.abort());
  await expect(executeEngine(connection, build, signal)).rejects.toThrow(/in progress/);
  await expect(connection.discover()).rejects.toThrow(/deployment job/);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each([
  [-32009, /deployment rejected/],
  [-32010, /Unsupported native/],
] as const)("sanitizes rejection %i", async (code, reason) => {
  const { connection } = setup(
    session +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"secret"}}))
sys.stdin.read()`,
  );
  await connection.connect();
  const task = executeDeployment(connection, run, signal);
  await expect(task).rejects.toThrow(reason);
  await expect(task).rejects.not.toThrow(/secret/);
  expect(connection.connected).toBe(true);
});

it("checks, deploys, runs and verifies independent development and release workspaces", async () => {
  const { connection, request, dev, release, output } = await engineWorkspace();
  const first = await executeEngine(connection, request, signal);
  const inherited: EngineRequest = {
    ...request,
    ...release,
    operation: "reuse",
    source: {
      environment: dev.environment,
      sha256: dev.sha256,
      engineSha256: first.sha256,
    },
  };
  for (const engine of [request, inherited]) {
    const selected = engine === request ? first : await executeEngine(connection, engine, signal);
    const target: DeploymentRequest = {
      operation: "check",
      engine,
      engineSha256: selected.sha256,
      engineSize: selected.size,
      fingerprint: hash("deployment-" + engine.environment),
    };
    const checked = await executeDeployment(connection, target, signal);
    expect(checked).toMatchObject({
      compatible: true,
      operation: "check",
      mode: "simulation",
      applicationSha256: hash("app"),
    });
    const deploy = { ...target, operation: "deploy" as const };
    expect((await executeDeployment(connection, deploy, signal)).cached).toBe(false);
    expect((await executeDeployment(connection, deploy, signal)).cached).toBe(true);
    expect(hash(output(engine.environment, "deploy/objects/" + first.sha256))).toEqual(first.sha256);
    expect(hash(output(engine.environment, "deploy/objects/" + hash("app")))).toEqual(hash("app"));
    const logs: EngineLog[] = [];
    const executed = await executeDeployment(connection, { ...target, operation: "run" }, signal, (line) =>
      logs.push(line),
    );
    expect(logs.map((x) => x.sequence)).toEqual(logs.map((_, i) => i + 1));
    expect(executed.summary?.frames).toBe(1);
    const check: DeploymentRequest = {
      ...target,
      operation: "verify",
      runId: executed.runId,
      resultSha256: executed.resultSha256,
    };
    const verified = await executeDeployment(connection, check, signal);
    expect(verified).toEqual({ ...executed, operation: "verify", cached: true });
  }
  expect(stub).toHaveBeenCalledOnce();
}, 12000);

it("requires a checked external engine and invalidates the previous receipt after cancellation", async () => {
  const { connection, request, release, existing } = await engineWorkspace();
  const engine: EngineRequest = { ...request, ...release, operation: "verify", files: await existing() };
  const selected = await executeEngine(connection, engine, signal);
  const target: DeploymentRequest = {
    operation: "check",
    engine,
    engineSha256: selected.sha256,
    engineSize: selected.size,
    fingerprint: hash("external"),
  };
  const deploy: DeploymentRequest = { ...target, operation: "deploy" };
  await expect(executeDeployment(connection, deploy, signal)).rejects.toThrow(/deployment rejected/);
  expect((await executeDeployment(connection, target, signal)).cached).toBe(false);
  expect((await executeDeployment(connection, target, signal)).cached).toBe(true);
  await executeDeployment(connection, deploy, signal);
  const inference: DeploymentRequest = { ...target, operation: "run" };
  const { runId, resultSha256 } = await executeDeployment(connection, inference, signal);
  const abort = new AbortController();
  await expect(
    executeDeployment(connection, inference, abort.signal, () => abort.abort()),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  const old: DeploymentRequest = { ...target, operation: "verify", runId, resultSha256 };
  await expect(executeDeployment(connection, old, signal)).rejects.toThrow(/deployment rejected/);
  expect(connection.connected).toBe(true);
  expect(stub).toHaveBeenCalledOnce();
});
