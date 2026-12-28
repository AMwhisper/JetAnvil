import { session, setup, stub } from "./ssh-peer.ts";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  executeEngine,
  FileTransport,
  type ArtifactSource,
  type EngineLog,
  type EngineRequest,
} from "../src/index.ts";

const hash = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const build: EngineRequest = {
  projectKey: "a".repeat(32),
  environment: "orin-nano-dev",
  sha256: hash("dev"),
  operation: "build",
  mode: "simulation",
  fingerprint: hash("recipe"),
  files: [
    { role: "model", size: 4, sha256: hash("onnx") },
    { role: "application", size: 3, sha256: hash("app") },
  ],
};

const started =
  session +
  `
assert request["method"]=="engine.start"
job={"jobId":"b"*32}
send(job,2)
assert read()=={"jsonrpc":"2.0","id":3,"method":"engine.poll","params":job}
log={"sequence":1,"stream":"system","text":"Inspecting inputs"}
busy={**job,"status":"running","logs":[log]}
out={k:request["params"][k] for k in ["operation","mode","fingerprint"]}
out.update({"size":3,"sha256":"c"*64,"path":"build/"+"c"*64+".engine","cached":False})
done={**job,"status":"succeeded","logs":[],"result":out}
`;
const signal = new AbortController().signal;

it("rejects invalid or command-bearing requests before sending anything", async () => {
  const { connection } = setup(
    session +
      `assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()`,
  );
  await connection.connect();
  const source = { environment: build.environment, sha256: build.sha256, engineSha256: hash("source") };
  for (const bad of [
    { environment: "../dev" },
    { sha256: "a" },
    { projectKey: "name" },
    { mode: "local" },
    { operation: "run" },
    { command: "other" },
    { args: [] },
    { config: "{}" },
    { source },
    { operation: "reuse" },
    { operation: "reuse", source },
    { operation: "reuse", source: { ...source, environment: "other", engineSha256: "bad" } },
    { operation: "verify" },
    { fingerprint: "f".repeat(63) },
    { files: [] },
    { files: [{ ...build.files[0], path: "model.onnx" }, build.files[1]] },
  ])
    await expect(executeEngine(connection, { ...build, ...bad } as EngineRequest, signal)).rejects.toThrow();
  await expect(executeEngine(connection, build, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("finishes an outstanding poll before canceling and keeps the authenticated channel", async () => {
  const { connection } = setup(
    started +
      `
send(busy,3)
assert read()["method"]=="engine.poll"
time.sleep(0.08)
assert not select.select([sys.stdin],[],[],0)[0]
send({**busy,"logs":[]},4)
assert read()=={"jsonrpc":"2.0","id":5,"method":"engine.cancel","params":job}
send({"canceled":True},5)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},6)
sys.stdin.read()`,
  );
  await connection.connect();
  const abort = new AbortController();
  const task = executeEngine(connection, build, abort.signal, () => setTimeout(() => abort.abort(), 20));
  await expect(executeEngine(connection, build, signal)).rejects.toThrow(/in progress/);
  await expect(connection.discover()).rejects.toThrow(/in progress/);
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledOnce();
});

it("does not promise cancellation when the job finished before the cancel request", async () => {
  const { connection } = setup(
    started +
      `
send(busy,3)
assert read()["method"]=="engine.cancel"
send({"canceled":False},4)
sys.stdin.read()
`,
  );
  await connection.connect();
  const abort = new AbortController();
  await expect(executeEngine(connection, build, abort.signal, () => abort.abort())).rejects.toThrow(
    /cancellation was not confirmed/,
  );
  expect(connection.connected).toBe(true);
  expect(stub).toHaveBeenCalledOnce();
});

it("preserves a verified result if cancellation arrives with the final log", async () => {
  const { connection } = setup(
    started +
      `
send({**done,"logs":[log]},3)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},4)
sys.stdin.read()
`,
  );
  await connection.connect();
  const abort = new AbortController();
  await expect(executeEngine(connection, build, abort.signal, () => abort.abort())).resolves.toMatchObject({
    sha256: "c".repeat(64),
    cached: false,
  });
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it.each([
  ['send({**busy,"jobId":"a"*32},3)', /status/],
  ['send({**busy,"result":out},3)', /status/],
  ['send({**busy,"status":"succeeded"},3)', /status/],
  ['send({**busy,"logs":[{**log,"stream":"file"}]},3)', /log/],
  ['send({**busy,"logs":[{**log,"text":"x"*4097}]},3)', /log/],
  ['send({**busy,"logs":[{**log,"text":"a"+chr(27)}]},3)', /log/],
  ["send(busy,3);read();send(busy,4)", /sequence/],
  ['send({**done,"result":{**out,"mode":"native"}},3)', /identity/],
  ['send({**done,"result":{**out,"path":"build/other.engine"}},3)', /identity/],
  ['send({**done,"result":{**out,"fingerprint":"d"*64}},3)', /identity/],
  ['send({**done,"result":{**out,"size":0}},3)', /identity/],
  ["sys.exit(1)", /engine state is unknown/],
] as const)("rejects ambiguous or malformed engine replies without retry (%s)", async (script, reason) => {
  const { connection, notify } = setup(started + script + "\nsys.stdin.read()");
  await connection.connect();
  await expect(executeEngine(connection, build, signal)).rejects.toThrow(reason);
  expect(notify).toHaveBeenCalledOnce();
  expect(connection.connected).toBe(false);
  expect(stub).toHaveBeenCalledOnce();
});

it.each(["reuse", "verify"] as const)("binds %s results to the exact input digest", async (operation) => {
  const request: EngineRequest = { ...build, operation, environment: "release" };
  if (operation === "reuse")
    request.source = { environment: build.environment, sha256: build.sha256, engineSha256: hash("other") };
  else request.files = [build.files[1]!, { role: "engine", size: 3, sha256: hash("other") }];
  const { connection } = setup(
    started +
      `
if out["operation"]=="verify": out["path"]="inputs/objects/"+out["sha256"]
send(done,3)
sys.stdin.read()`,
  );
  await connection.connect();
  await expect(executeEngine(connection, request, signal)).rejects.toThrow(/digest/);
});

it.each([
  [-32007, /rejected/],
  [-32008, /trtexec/],
] as const)("sanitizes engine RPC error %s", async (code, reason) => {
  const { connection } = setup(
    session +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":${code},"message":"secret"}}))
sys.stdin.read()`,
  );
  await connection.connect();
  const result = executeEngine(connection, build, signal);
  await expect(result).rejects.toThrow(reason);
  await expect(result).rejects.not.toThrow(/secret/);
  expect(connection.connected).toBe(true);
});

async function engineWorkspace() {
  const { connection, dir } = setup();
  await connection.connect();
  const transport = new FileTransport(connection, dir);
  writeFileSync(join(dir, "model.onnx"), "onnx");
  writeFileSync(join(dir, "app"), "app");
  writeFileSync(join(dir, "external.engine"), "independent binary");
  const model: ArtifactSource = { role: "model", path: "model.onnx" };
  const app: ArtifactSource = { role: "application", path: "app" };
  const external: ArtifactSource = { role: "engine", path: "external.engine" };
  const prepare = async (engine: "build" | "existing") => {
    const environment = engine === "build" ? build.environment : "orin-nano-release";
    const config = JSON.stringify({
      version: 1,
      project: "yolov8",
      environment,
      configuration: {
        environment: { target: { architecture: "arm64" } },
        model: { path: model.path, format: "onnx" },
        inference: { engine, backend: "tensorrt", precision: "fp16", plugins: false },
      },
    });
    const target = { projectKey: build.projectKey, environment, sha256: hash(config) };
    await connection.workspace("workspace.prepare", { ...target, config });
    return target;
  };
  const dev = await prepare("build");
  const release = await prepare("existing");
  const sync = async (target: typeof dev, sources: ArtifactSource[]) => {
    const preview = await transport.preview(target, sources, signal);
    return (await transport.sync(target, sources, preview, signal)).files;
  };
  const files = await sync(dev, [model, app]);
  const request = { ...build, ...dev, files };
  const output = (env: string, path: string) =>
    readFileSync(join(dir, ".jetanvil", "workspaces", build.projectKey, env, path));
  return { connection, request, dev, release, output, existing: () => sync(release, [app, external]) };
}

it("builds and caches a simulated engine, reuses it in release, and verifies a separate external engine", async () => {
  const { connection, request, dev, release, output, existing } = await engineWorkspace();
  const logs: EngineLog[] = [];
  const result = await executeEngine(connection, request, signal, (log) => logs.push(log));
  expect(result).toMatchObject({ operation: "build", mode: "simulation", cached: false });
  expect(logs.length).toBeGreaterThan(1);
  expect(logs.map((e) => e.sequence)).toEqual(logs.map((_, i) => i + 1));
  const content = output(dev.environment, result.path);
  expect(hash(content)).toEqual(result.sha256);
  expect(content.length).toEqual(result.size);
  expect(await executeEngine(connection, request, signal)).toEqual({ ...result, cached: true });
  const reuse: EngineRequest = {
    ...request,
    ...release,
    operation: "reuse",
    source: { environment: dev.environment, sha256: dev.sha256, engineSha256: result.sha256 },
  };
  const reused = await executeEngine(connection, reuse, signal);
  expect(reused.sha256).toEqual(result.sha256);
  expect(output(release.environment, reused.path)).toEqual(content);
  const files = await existing();
  const checked = await executeEngine(
    connection,
    { ...request, ...release, files, operation: "verify", mode: "native" },
    signal,
  );
  expect(checked).toMatchObject({ sha256: hash("independent binary"), size: 18, cached: false });
  expect(output(release.environment, checked.path).toString()).toBe("independent binary");
  expect(stub).toHaveBeenCalledOnce();
});

it("cancels the real simulated process, releases workspace locks, and accepts new requests", async () => {
  const { connection, request, dev } = await engineWorkspace();
  const abort = new AbortController();
  await expect(executeEngine(connection, request, abort.signal, () => abort.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect((await connection.workspace("workspace.status", dev)).state).toBe("ready");
  expect(connection.connected).toBe(true);
});

it("observes a remote failure without reporting a build result or closing the channel", async () => {
  const { connection } = setup(
    started +
      `
send({**busy,"status":"failed","error":"Engine failed."},3)
sys.stdin.read()
`,
  );
  await connection.connect();
  const log = vi.fn();
  await expect(executeEngine(connection, build, signal, log)).rejects.toThrow(/^Engine failed\.$/);
  expect(log).toHaveBeenCalledOnce();
  expect(connection.connected).toBe(true);
});
