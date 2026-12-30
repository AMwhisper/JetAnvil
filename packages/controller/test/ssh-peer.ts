import type { SpawnOptions } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { SSHConnection } from "../src/index.ts";

// Run a real persistent Python peer in a private HOME. Only the network hop is mocked.
const stub = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: stub,
}));
const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
const sessions: SSHConnection[] = [];
const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((c) => c.close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  stub.mockReset();
});
const profile = { host: "dev@orin-nano", port: 2222, configFile: "/private SSH/config" };

function setup(script?: string) {
  const dir = mkdtempSync(join(tmpdir(), "jetanvil ssh-"));
  dirs.push(dir);
  for (const name of ["bootstrap.py", "runner.py"]) {
    copyFileSync(new URL("../../../python/runner/" + name, import.meta.url), join(dir, name));
  }
  writeFileSync(join(dir, "catalog.json"), "[]");
  copyFileSync(
    new URL("../../../examples/yolov8-tensorrt/orin-sample.json", import.meta.url),
    join(dir, "orin-sample.json"),
  );
  const bootstrap = readFileSync(join(dir, "bootstrap.py"), "utf8");
  const notify = vi.fn();
  const connection = new SSHConnection(dir, profile, notify);
  sessions.push(connection);
  stub.mockImplementation((_exe: string, _args: string[], opts: SpawnOptions) =>
    real.spawn("/usr/bin/python3", ["-I", "-B", "-S", "-u", "-c", script ?? bootstrap], {
      ...opts,
      env: { HOME: dir, LC_ALL: "C.UTF-8" },
    }),
  );
  return { connection, notify, dir, bootstrap };
}

const prelude = String.raw`
import base64,json,sys,os,time,select,zlib
def read():
    return json.loads(sys.stdin.buffer.readline())
def send(result,idx=1):
    print(json.dumps({"jsonrpc":"2.0","id":idx,"result":result}))
bundle=json.loads(zlib.decompress(base64.b64decode(sys.stdin.buffer.readline())))
assert set(bundle)=={"runner","catalog","sample"}
assert bundle["sample"]["deviceId"]=="orin-sample"
assert read()=={"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}
hello={"protocolVersion":1,"runnerVersion":"0.2.18","capabilities":["device.discover","device.inspect","workspace.status","workspace.prepare","artifact.status","artifact.begin","artifact.chunk","artifact.commit","artifact.abort","engine.start","engine.poll","engine.cancel","deployment.start","deployment.poll","deployment.cancel","deployment.frame","video.start","video.frame","video.poll","video.finish","video.cancel","video.next","project.status","project.begin","project.chunk","project.commit","project.abort"]}
`;
const session = prelude + "\nsend(hello)\nrequest=read()\n";

export { stub, setup, prelude, session, profile };
