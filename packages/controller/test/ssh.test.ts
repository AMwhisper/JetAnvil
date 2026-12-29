import { stub, setup, prelude, session, profile } from "./ssh-peer.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  FileTransport,
  type ArtifactSource,
  type TransferProgress,
  SSHConnection,
  validateSSHProfile,
} from "../src/index.ts";

const projectKey = "b".repeat(32);
const environment = "orin-nano-dev";
const config = JSON.stringify({
  version: 1,
  project: "edge model",
  environment,
  configuration: { file: "a'\n·b" },
});
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const status = { projectKey, environment, sha256: hash(config) };
const prepare = { ...status, config };
const path = "~/.jetanvil/workspaces/" + projectKey + "/" + environment;

it("accepts only one profile with a single OpenSSH destination and a trusted absolute config", () => {
  for (const host of ["orin", "host.lan", "192.0.2.10", "user@host", "user_name@lab-box"]) {
    expect(validateSSHProfile({ host })).toStrictEqual({ host });
  }
  for (const bad of [
    null,
    [],
    {},
    ...[
      "",
      "-F",
      "-oProxyCommand=sh",
      "a@-x",
      "a@b@c",
      "user@",
      "bad host",
      "1:22",
      "$HOME",
      "a\n",
      "a;pwd",
      "a/b",
      "a|b",
    ].map((host) => ({ host })),
    ...["22", 0, -1, 2.1, 65536, null].map((port) => ({ host: "h", port })),
    ...["config", "~/file", "/path\0", "/path\n"].map((configFile) => ({ host: "h", configFile })),
    { ...profile, password: "secret" },
    { ...profile, args: ["command"] },
  ])
    expect(() => validateSSHProfile(bad)).toThrow();
  expect(() => new SSHConnection("relative", profile)).toThrow(/absolute/);
});

it("restricts a jump to one trusted destination and an OpenSSH proxy-safe config path", () => {
  const host = "robot@edge";
  for (const jumpHost of ["relay", "operator@control-box", "192.0.2.8", "user@relay.example"]) {
    const route = { host, jumpHost, configFile: "/home/operator/.ssh/router_1+2" };
    expect(validateSSHProfile(route)).toEqual(route);
  }
  for (const jumpHost of [
    null,
    0,
    "",
    "none",
    "NONE",
    "user@none",
    "a,b",
    "a:22",
    "a b",
    "-F",
    "user@-F",
    "user@@relay",
    "host\n",
    "host\0",
    "a;command",
    "ssh://relay",
    "%h",
    "a|b",
  ])
    expect(() => validateSSHProfile({ host, jumpHost })).toThrow(/jump host/);
  for (const configFile of ["/trusted config", "/ssh/a;b", "/ssh/$PATH", "/ssh/%h", "/ssh/'a'", "/ssh/a|b"]) {
    expect(validateSSHProfile({ host, configFile })).toEqual({ host, configFile });
    expect(() => validateSSHProfile({ host, configFile, jumpHost: "relay" })).toThrow(/config path/);
  }
});

it("uses the explicit jump for control and dedicated channels while suppressing configuration-only jumps", async () => {
  const { dir } = setup();
  const temp = mkdtempSync(join(tmpdir(), "jetanvil-ssh-"));
  const configFile = join(temp, "config");
  const direct = { host: "robot@edge", port: 2222, configFile };
  const routed = { ...direct, jumpHost: "gate@relay" };
  const a = new SSHConnection(dir, direct);
  const b = new SSHConnection(dir, routed);
  try {
    writeFileSync(configFile, "Host edge\n  HostName 192.0.2.123\n  ProxyJump implicit\n");
    await a.connect();
    await b.connect();
    await b.openMonitor();
    expect(stub).toHaveBeenCalledTimes(3);
    for (const [index, [, args]] of stub.mock.calls.entries()) {
      // Evaluate only our generated argv and temporary config. -G prints and exits without connecting.
      const { stdout: config } = await promisify(execFile)("/usr/bin/ssh", ["-G", ...args.slice(0, -1)], {
        encoding: "utf8",
      });
      expect(config).toMatch(/^hostname 192\.0\.2\.123$/m);
      expect(config).toMatch(/^port 2222$/m);
      expect(config).not.toMatch(/^proxycommand /m);
      if (index === 0) {
        expect(args).not.toContain("-J");
        expect(config).not.toMatch(/^proxyjump /m);
      } else {
        expect(args.slice(0, 3)).toEqual(["-T", "-J", routed.jumpHost]);
        expect(args.indexOf("ProxyCommand=none")).toBeGreaterThan(2);
        expect(config).toMatch(/^proxyjump gate@relay$/m);
      }
    }
  } finally {
    await Promise.all([a.close(), b.close()]);
    rmSync(temp, { recursive: true, force: true });
  }
});

it("starts one direct, strictly verified OpenSSH channel for discovery, inspection and workspace verification", async () => {
  const { connection: c, dir, notify, bootstrap } = setup();
  const events = new AbortController();
  await c.connect(events.signal);
  expect(c.connected).toBe(true);
  await expect(c.connect()).rejects.toThrow(/already/);
  const [exe, args, opts] = stub.mock.calls[0]!;
  expect(exe).toBe("/usr/bin/ssh");
  expect(opts).toMatchObject({ cwd: dir, detached: true, shell: false });
  expect(Object.keys(opts.env)).toEqual(["PATH", "LC_ALL", "HOME", "SSH_AUTH_SOCK"]);
  expect(args.slice(-7)).toEqual([
    "-F",
    profile.configFile,
    "-p",
    "2222",
    "--",
    profile.host,
    "/usr/bin/python3 -I -B -S -u -c '" + bootstrap + "'",
  ]);
  expect(args).toEqual(
    expect.arrayContaining([
      "-T",
      "BatchMode=yes",
      "StrictHostKeyChecking=yes",
      "UpdateHostKeys=no",
      "ForwardAgent=no",
      "ClearAllForwardings=yes",
      "ControlPath=none",
      "PermitLocalCommand=no",
      "PreferredAuthentications=publickey",
      "ProxyCommand=none",
    ]),
  );
  expect((await c.discover()).map((d) => d.id)).toEqual(["local", "orin-sample"]);
  expect(await c.inspect("orin-sample", events.signal)).toMatchObject({
    deviceId: "orin-sample",
    architecture: "arm64",
  });
  expect(await c.workspace("workspace.status", status)).toStrictEqual({
    path,
    environment,
    state: "missing",
    changed: false,
  });
  expect(existsSync(join(dir, ".jetanvil"))).toBe(false);
  const ready = { path, environment, state: "ready", sha256: status.sha256, changed: true };
  expect(await c.workspace("workspace.prepare", prepare)).toStrictEqual(ready);
  expect(await c.workspace("workspace.prepare", prepare)).toStrictEqual({ ...ready, changed: false });
  expect(await c.workspace("workspace.status", { ...status, sha256: hash("different") })).toStrictEqual({
    ...ready,
    state: "stale",
    changed: false,
  });
  expect(
    await c.workspace("workspace.status", { ...status, environment: "orin-nano-release" }),
  ).toMatchObject({ state: "missing" });
  await Promise.all([c.close(), c.close()]);
  expect(getEventListeners(events.signal, "abort")).toHaveLength(0);
  expect(c.connected).toBe(false);
  expect(notify).not.toHaveBeenCalled();
  await expect(c.inspect("local")).rejects.toThrow(/Connect/);
  expect(stub).toHaveBeenCalledOnce();
});

it("queues requests on one channel, decodes split UTF-8, and discards unsolicited metadata", async () => {
  const { connection: c } = setup(
    session +
      String.raw`
assert request["method"]=="device.discover"
assert not select.select([sys.stdin],[],[],0.02)[0]
local={"id":"local","label":"Local · host","architecture":"arm64","secret":"private"}
packet=json.dumps({"jsonrpc":"2.0","id":2,"result":{"devices":[local]}},ensure_ascii=False).encode()+b"\r\n"
part=packet.index("·".encode())+1
os.write(1,packet[:part])
time.sleep(0.01)
os.write(1,packet[part:])
assert read()=={"jsonrpc":"2.0","id":3,"method":"device.inspect","params":{"deviceId":"local"}}
send({"deviceId":"local"},3)
sys.stdin.read()
`,
  );
  await c.connect();
  const [devices, observation] = await Promise.all([c.discover(), c.inspect("local")]);
  expect(devices).toEqual([{ id: "local", label: "Local · host", architecture: "arm64" }]);
  expect(observation).toEqual({ deviceId: "local" });
});

it("validates target, config hash, path segments and frame size before sending data", async () => {
  const { connection: c } = setup();
  await expect(c.connect(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(stub).not.toHaveBeenCalled();
  await c.connect();
  await expect(c.inspect("another-device")).rejects.toThrow(/Unknown/);
  for (const bad of [
    { environment: "../x" },
    { environment: "-x" },
    { environment: "x".repeat(65) },
    { projectKey: "bad" },
    { sha256: "a".repeat(63) },
  ])
    await expect(c.workspace("workspace.status", { ...status, ...bad })).rejects.toThrow(/identity/);
  await expect(c.workspace("workspace.status", prepare)).rejects.toThrow(/cannot send/);
  await expect(c.workspace("workspace.prepare", status)).rejects.toThrow(/digest/);
  await expect(c.workspace("workspace.prepare", { ...prepare, config: "changed" })).rejects.toThrow(/digest/);
  const oversized = "x".repeat(512 * 1024);
  await expect(
    c.workspace("workspace.prepare", { ...prepare, config: oversized, sha256: hash(oversized) }),
  ).rejects.toThrow(/512 KiB/);
  await expect(c.workspace("workspace.status", status)).resolves.toMatchObject({ state: "missing" });
});

it.each([
  ['send({**hello,"protocolVersion":2})', /handshake/],
  ['send({**hello,"capabilities":["device.inspect"]})', /lacks/],
  ["send(hello,2)", /request ID/],
  ['print("not JSON")', /Invalid UTF/],
  [String.raw`os.write(1,b"\xff\n")`, /Invalid UTF/],
  ['print("x"*(8*1024*1024))', /exceeds 8 MiB/],
  ['print(json.dumps({"jsonrpc":"2.0","id":1,"result":hello,"error":{}}))', /envelope/],
  ['print("redacted host: REMOTE HOST IDENTIFICATION HAS CHANGED!",file=sys.stderr)', /host key/],
  ['print("redacted user: Permission denied (publickey).",file=sys.stderr)', /authentication/],
  ['print("redacted host: Connection refused",file=sys.stderr)', /unreachable/],
  ['print("Could not resolve hostname redacted",file=sys.stderr)', /resolve/],
  ["sys.exit(127)", /Python/],
] as const)("fails safely on invalid SSH handshakes or authentication (%s)", async (source, pattern) => {
  const { connection, notify } = setup(prelude + source);
  const failed = connection.connect();
  await expect(failed).rejects.toThrow(pattern);
  await expect(failed).rejects.not.toThrow(/redacted/);
  expect(notify).not.toHaveBeenCalled();
  expect(connection.connected).toBe(false);
});

it.each([
  ["device.discover", "send({'devices':[]},2)"],
  ["device.inspect", "send({'deviceId':'orin-sample'},2)"],
  ["device.inspect", "send({},1)"],
  ["device.inspect", "print('{}\\n{}')"],
  ["workspace.status", "send({**reply,'path':'/tmp'},2)"],
  ["workspace.status", "send({**reply,'changed':True},2)"],
  ["workspace.status", "send({**reply,'sha256':'a'*64},2)"],
  ["workspace.status", "send({**reply,'environment':'other'},2)"],
  ["workspace.status", "send({**reply,'state':'unknown'},2)"],
  ["workspace.prepare", "send({**reply,'state':'stale'},2)"],
] as const)("validates each response and closes on protocol violations (%s %s)", async (method, source) => {
  const { connection: c, notify } = setup(
    session +
      `
reply={"path":"${path}","environment":"${environment}","state":"ready","changed":False,"sha256":"${status.sha256}"}
` +
      source,
  );
  await c.connect();
  const pending =
    method === "device.discover"
      ? c.discover()
      : method === "device.inspect"
        ? c.inspect("local")
        : c.workspace(method, method === "workspace.status" ? status : prepare);
  await expect(pending).rejects.toThrow();
  expect(notify).toHaveBeenCalledOnce();
  expect(c.connected).toBe(false);
});

it("reports uncertainty after a write disconnect without replaying the request", async () => {
  const { connection: c, notify } = setup(
    session + "assert request['method']=='workspace.prepare'\nsys.exit(1)",
  );
  await c.connect();
  const active = c.workspace("workspace.prepare", prepare);
  const later = c.inspect("local");
  const results = await Promise.allSettled([active, later]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(notify).toHaveBeenCalledWith(expect.stringMatching(/state is unknown/));
  expect(stub).toHaveBeenCalledOnce();
  expect(c.connected).toBe(false);
});

it("reports a sanitized RPC failure without closing a healthy channel", async () => {
  const { connection: c } = setup(
    session +
      `
print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":-32004,"message":"secret path"}}))
send({"deviceId":"local"},read()["id"])
sys.stdin.read()
`,
  );
  await c.connect();
  await expect(c.workspace("workspace.status", status)).rejects.toThrow(
    /^Remote workspace is inaccessible or unsafe\. Check its ownership and permissions\.$/,
  );
  await expect(c.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("aborts queued work independently and ends the connection on active cancellation", async () => {
  const { connection: c, notify } = setup(session + "time.sleep(60)");
  await c.connect();
  const first = new AbortController(),
    second = new AbortController();
  const active = c.discover(first.signal);
  const later = c.inspect("local", second.signal);
  second.abort();
  await expect(later).rejects.toMatchObject({ name: "AbortError" });
  expect(c.connected).toBe(true);
  first.abort();
  await expect(active).rejects.toMatchObject({ name: "AbortError" });
  for (const signal of [first.signal, second.signal])
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  expect(notify).toHaveBeenCalledOnce();
});

it("times out a stalled SSH handshake and reaps the process", async () => {
  const { connection: c } = setup("import time; time.sleep(60)");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = c.connect();
  vi.advanceTimersByTime(30_000);
  vi.useRealTimers();
  await expect(pending).rejects.toThrow(/timed out/);
  expect(stub.mock.results[0]!.value.signalCode).toBe("SIGKILL");
});

async function artifacts(mode: "build" | "existing" = "build", script?: string) {
  const { dir, connection } = setup(script);
  const environment = "orin-nano-" + (mode === "build" ? "dev" : "release");
  const config = JSON.stringify({
    version: 1,
    project: "yolov8",
    environment,
    configuration: { inference: { engine: mode } },
  });
  const workspace = { projectKey, environment, sha256: hash(config) };
  const sources: ArtifactSource[] =
    mode === "build"
      ? [
          { role: "model", path: "files/foo.onnx" },
          { role: "application", path: "app" },
        ]
      : [
          { role: "application", path: "app" },
          { role: "engine", path: "files/foo.engine" },
        ];
  const root = join(dir, "project");
  mkdirSync(join(root, "files"), { recursive: true });
  for (const f of sources)
    writeFileSync(join(root, f.path), f.role === "application" ? "app" : Buffer.alloc(524289, 0xfd));
  await connection.connect();
  if (!script) await connection.workspace("workspace.prepare", { ...workspace, config });
  return {
    client: connection,
    objects: join(dir, ".jetanvil", "workspaces", projectKey, environment, "inputs", "objects"),
    root,
    sources,
    workspace,
    transport: new FileTransport(connection, root),
    signal: new AbortController().signal,
  };
}

it.each(["build", "existing"] as const)(
  "verifies and incrementally publishes %s artifacts in bounded chunks",
  async (mode) => {
    const { client, workspace, sources, transport, signal, root } = await artifacts(mode);
    const progress: TransferProgress[] = [];
    const report = (e: TransferProgress) => progress.push(e);
    const plan = await transport.preview(workspace, sources, signal, report);
    expect(plan).toStrictEqual({
      files: sources.map(({ role, path }) => {
        const bytes = readFileSync(join(root, path));
        return { role, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
      }),
      needed: sources.map((s) => s.role),
      current: false,
    });
    expect(progress.some((e) => e.phase === "upload")).toBe(false);
    const synced = await transport.sync(workspace, sources, plan, signal, report);
    expect(synced).toStrictEqual({ ...plan, current: true, needed: [], uploaded: plan.needed });
    expect(
      progress.filter((e) => e.phase === "upload" && e.role !== "application").map((e) => e.bytes),
    ).toEqual([262144, 524288, 524289]);
    expect(progress.some((e) => e.phase === "verify" && e.bytes === e.total)).toBe(true);
    const unchanged = await transport.preview(workspace, sources, signal);
    expect(unchanged).toEqual({ ...plan, current: true, needed: [] });
    expect((await transport.sync(workspace, sources, unchanged, signal)).uploaded).toEqual([]);
    writeFileSync(join(root, "app"), "v02");
    const begin = vi.spyOn(client, "artifactPlan");
    await expect(transport.sync(workspace, sources, unchanged, signal)).rejects.toThrow(
      /Local artifacts changed/,
    );
    expect(begin).not.toHaveBeenCalled();
    const next = await transport.preview(workspace, sources, signal);
    expect(next.needed).toEqual(["application"]);
    expect((await transport.sync(workspace, sources, next, signal)).uploaded).toEqual(["application"]);
    writeFileSync(join(root, "app"), "app");
    const reuse = await transport.preview(workspace, sources, signal);
    expect(reuse).toEqual({ ...plan, current: false, needed: [] });
    expect(await transport.sync(workspace, sources, reuse, signal)).toEqual({ ...synced, uploaded: [] });
    expect(client.connected).toBe(true);
    expect(stub).toHaveBeenCalledOnce();
  },
);

it("detects a corrupted remote blob and repairs only that role after a fresh preview", async () => {
  const { workspace, sources, transport, signal, objects } = await artifacts();
  const first = await transport.preview(workspace, sources, signal);
  await transport.sync(workspace, sources, first, signal);
  const current = await transport.preview(workspace, sources, signal);
  const blob = join(objects, hash("app"));
  writeFileSync(blob, "bad");
  await expect(transport.sync(workspace, sources, current, signal)).rejects.toThrow(
    /Remote artifacts changed/,
  );
  expect(readFileSync(blob, "utf8")).toBe("bad");
  const repair = await transport.preview(workspace, sources, signal);
  expect(repair.needed).toEqual(["application"]);
  expect((await transport.sync(workspace, sources, repair, signal)).uploaded).toEqual(["application"]);
  expect(readFileSync(blob, "utf8")).toBe("app");
});

it.each([
  [-32005, /verification or storage/],
  [-32006, /hard links/],
] as const)(
  "sanitizes staging error %i without replaying or aborting an already rejected transaction",
  async (code, reason) => {
    const { client, workspace, sources, transport, signal } = await artifacts(
      "build",
      session +
        `
base={"files":request["params"]["files"],"needed":["model","application"],"current":False}
send(base,2)
assert read()["method"]=="artifact.begin"
send({**base,"token":"a"*32},3)
assert read()["method"]=="artifact.chunk"
print(json.dumps({"jsonrpc":"2.0","id":4,"error":{"code":${code},"message":"sensitive remote path"}}))
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},5)
sys.stdin.read()
`,
    );
    const plan = await transport.preview(workspace, sources, signal);
    const sync = transport.sync(workspace, sources, plan, signal);
    await expect(sync).rejects.toThrow(reason);
    await expect(sync).rejects.not.toThrow(/sensitive/);
    expect(await client.inspect("local")).toEqual({ deviceId: "local" });
  },
);

it.each(["abort", "replace", "expand"] as const)("cleans up the open transaction on %s", async (failure) => {
  const { client, workspace, sources, transport, signal, root } = await artifacts();
  const plan = await transport.preview(workspace, sources, signal);
  const controller = new AbortController();
  const abort = vi.spyOn(client, "artifactAbort");
  const commit = vi.spyOn(client, "artifactCommit");
  const chunk = vi.spyOn(client, "artifactChunk");
  if (failure === "expand") plan.needed = ["application"];
  const pending = transport.sync(workspace, sources, plan, controller.signal, (p) => {
    if (p.phase !== "upload") return;
    if (failure === "abort") controller.abort();
    if (failure === "replace") writeFileSync(join(root, sources[0]!.path), "different");
  });
  if (failure === "abort") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  else await expect(pending).rejects.toThrow(/artifacts changed/);
  expect(abort).toHaveBeenCalledOnce();
  expect(chunk).toHaveBeenCalledTimes(failure === "expand" ? 0 : 1);
  expect(commit).not.toHaveBeenCalled();
  expect((await transport.preview(workspace, sources, signal)).needed).toEqual(["model", "application"]);
  expect(client.connected).toBe(true);
});

it("rejects local traversal, symlinks, hard links, special paths, and invalid file sizes without any RPC", async () => {
  const { client, workspace, sources, transport, signal, root } = await artifacts();
  const requests = vi.spyOn(client, "artifactPlan");
  const model = join(root, sources[0]!.path);
  symlinkSync("files", join(root, "alias"));
  symlinkSync(model, join(root, "link"));
  const check = (path: string) =>
    transport.preview(workspace, [{ role: "model", path }, sources[1]!], signal);
  for (const file of [
    "",
    "/etc/hosts",
    "../app",
    "files//foo.onnx",
    "./app",
    "a\\b",
    "C:/app",
    "a\0b",
    "files",
    "link",
    "alias/foo.onnx",
  ])
    await expect(check(file)).rejects.toThrow();
  linkSync(model, join(root, "hard"));
  await expect(check("hard")).rejects.toThrow(/hard link/);
  writeFileSync(join(root, "empty"), "");
  await expect(check("empty")).rejects.toThrow(/8 GiB/);
  truncateSync(join(root, "empty"), 8 * 1024 ** 3 + 1);
  await expect(check("empty")).rejects.toThrow(/8 GiB/);
  await expect(transport.preview(workspace, sources.reverse(), signal)).rejects.toThrow(/order/);
  expect(requests).not.toHaveBeenCalled();
});

it.each([
  'send({**base,"files":files[::-1]},2)',
  'send({**base,"needed":["application","model"]},2)',
  'send({**base,"needed":["model","model"]},2)',
  'send({**base,"needed":["engine"]},2)',
  'send({**base,"current":True},2)',
  'send({**base,"token":"b"*32},2)',
  "send(base,2);read();send(base,3)",
  'send(base,2);read();send({**base,"token":"a"*32},3);read();send({"role":"model","offset":1},4)',
])("closes on a bad artifact acknowledgement (%s)", async (reply) => {
  const { client, workspace, sources, transport, signal } = await artifacts(
    "build",
    session +
      `
assert request["method"]=="artifact.status"
assert set(request["params"])=={"projectKey","environment","sha256","files"}
files=request["params"]["files"]
assert all(set(item)=={"role","size","sha256"} for item in files)
base={"files":files,"needed":["model","application"],"current":False}
` +
      reply +
      "\nsys.stdin.read()",
  );
  const task = transport
    .preview(workspace, sources, signal)
    .then((plan) => transport.sync(workspace, sources, plan, signal));
  await expect(task).rejects.toThrow(/artifact/);
  expect(client.connected).toBe(false);
});
