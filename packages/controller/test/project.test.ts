import { prelude, session, setup } from "./ssh-peer.ts";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  LocalFilesChanged,
  ProjectTransport,
  type ProjectCommitHooks,
  type ProjectTarget,
  type ProjectProgress,
} from "../src/index.ts";

const projectId = "2b990ff4-f2c5-44da-82be-b4e451cf039f";
const secondId = "3bd091d2-ab4c-43b3-a3af-ba5a513cce31";
const target: ProjectTarget = {
  projectId,
  environment: "dev",
  directory: ".jetanvil/projects/" + projectId + "/dev",
};
const sources = [
  { source: "input", path: "运行 files/app.py" },
  { source: "empty", path: "lib/__init__.py" },
  { source: "data", path: "a.cfg" },
];
const signal = new AbortController().signal;
async function fixture(script?: string) {
  const { connection, dir } = setup(script);
  const root = join(dir, "local");
  mkdirSync(root);
  writeFileSync(join(root, "input"), Buffer.alloc(262145, 7), { mode: 0o700 });
  writeFileSync(join(root, "empty"), "");
  writeFileSync(join(root, "data"), "abc");
  await connection.connect();
  return { connection, dir, root, transport: new ProjectTransport(connection, root) };
}

const request =
  session +
  String.raw`
assert request["method"]=="project.status"
manifest=request["params"]
assert set(manifest)=={"projectId","environment","directory","files"}
assert [f["path"] for f in manifest["files"]]==["a.cfg","lib/__init__.py","运行 files/app.py"]
assert all(set(f)=={"path","size","sha256","executable"} for f in manifest["files"])
base={"directory":manifest["directory"],"current":False,"previous":"b"*64,"needed":[2],"removed":["old.txt"]}
`;
const begin =
  request +
  String.raw`
send(base,2)
start=read()
assert start["method"]=="project.begin" and start["params"]==manifest
`;
const chunk =
  begin +
  String.raw`
send({**base,"token":"a"*32},3)
first=read()
assert first["method"]=="project.chunk"
assert first["params"]["index"]==2 and first["params"]["offset"]==0
`;

it("pins a preview to its source mapping, SSH connection, target and exact reviewed file list", async () => {
  const peers = await Promise.all([
    fixture(request + "send(base,2)\nsys.stdin.read()"),
    fixture(session + "sys.stdin.read()"),
  ]);
  const [{ root, transport }, other] = peers;
  const plan = await transport.preview(target, sources, signal);
  await expect(other.transport.sync(target, sources, plan, signal)).rejects.toThrow(/Preview/);
  await expect(transport.sync(target, sources, structuredClone(plan), signal)).rejects.toThrow(/Preview/);
  await expect(transport.sync({ ...target, directory: "public" }, sources, plan, signal)).rejects.toThrow(
    /Preview/,
  );
  await expect(transport.sync(target, sources.slice(1), plan, signal)).rejects.toThrow(/Preview/);
  plan.needed.push(1);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow(/Preview/);
  plan.needed.pop();
  chmodSync(join(root, "input"), 0o600);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow(/Local project files changed/);
});

it("compares only a pending mapped text file and keeps approval bound to the original preview", async () => {
  const { root, connection, transport } = await fixture();
  const first = await transport.preview(target, sources, signal);
  const compare = (plan: typeof first, index: number) =>
    ProjectTransport.comparePreview(connection, plan, index, signal);
  await expect(compare(first, 0)).rejects.toThrow(/current release/);
  await transport.sync(target, sources, first, signal);
  writeFileSync(join(root, "data"), "更新\n");
  const plan = await transport.preview(target, sources, signal);
  expect(plan.needed).toEqual([0]);
  await expect(compare(plan, 1)).rejects.toThrow(/pending upload/);
  await expect(compare(structuredClone(plan), 0)).rejects.toThrow(/Preview/);
  await expect(compare(plan, 0)).resolves.toEqual({ path: "a.cfg", before: "abc", after: "更新\n" });
  writeFileSync(join(root, "data"), "changed");
  await expect(compare(plan, 0)).rejects.toThrow(/changed/);
  writeFileSync(join(root, "data"), "更新\n");
  await transport.sync(target, sources, plan, signal);
  await expect(compare(plan, 0)).rejects.toThrow(/Preview/);
  for (const input of [Buffer.alloc(256 * 1024 + 1), Buffer.from([0]), Buffer.from([0xff])]) {
    writeFileSync(join(root, "data"), input);
    await expect(compare(await transport.preview(target, sources, signal), 0)).rejects.toThrow();
  }
});

it("checks approval against the locked remote state and aborts before uploading to a stale release", async () => {
  const { transport, connection } = await fixture(
    begin +
      String.raw`
send({**base,"previous":"e"*64,"token":"a"*32},3)
assert read()["method"]=="project.abort"
send({"aborted":True},4)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},5)
sys.stdin.read()
`,
  );
  const plan = await transport.preview(target, sources, signal);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow(/Remote project changed/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it.each([
  request + 'send({**base,"directory":"unapproved"},2)',
  request + 'send({**base,"previous":None},2)',
  request + 'send({**base,"untracked":False},2)',
  request + 'send({**base,"untracked":1},2)',
  request + 'send({**base,"linkPending":True},2)',
  request + 'send({**base,"previous":None,"needed":[0,1,2],"removed":[],"untracked":True},2)',
  request + 'send({**base,"current":True,"needed":[],"removed":[],"untracked":True},2)',
  request + 'send({**base,"needed":[0,0]},2)',
  request + 'send({**base,"needed":[2,1]},2)',
  request + 'send({**base,"needed":[3]},2)',
  request + 'send({**base,"removed":["a.cfg"]},2)',
  request + 'send({**base,"removed":["../secret"]},2)',
  request + 'send({**base,"current":True},2)',
  request + 'send({**base,"token":"a"*32},2)',
  request + 'send({**base,"releaseId":"a"*64},2)',
  begin + 'send({**base,"token":"a"*32,"releaseId":"a"*32},3)',
  begin + 'send({**base,"token":"a"*32,"releaseId":base["previous"]},3)',
  begin + "send(base,3)",
  chunk + 'send({"index":1,"offset":262144},4)',
  chunk + 'send({"index":2,"offset":1},4)',
  chunk +
    String.raw`
send({"index":2,"offset":262144},4)
assert read()["method"]=="project.chunk"
send({"index":2,"offset":262145},5)
assert read()["method"]=="project.commit"
send({**base,"needed":[],"removed":[],"current":True},6)
`,
])("rejects a forged project reply and closes the connection %#", async (script) => {
  const { transport, connection } = await fixture(script + "\nsys.stdin.read()");
  const run = transport
    .preview(target, sources, signal)
    .then((plan) => transport.sync(target, sources, plan, signal));
  await expect(run).rejects.toThrow();
  expect(connection.connected).toBe(false);
});

it.each([
  'send({**pending,"linkPending":False},2)',
  "send(pending,2); read(); send(pending,3)",
  'send(pending,2); read(); send({**pending,"token":"a"*32,"releaseId":"d"*64},3)',
  "commit(); send(pending,4)",
  'commit(); send({**base,"previous":"e"*64},4)',
])("rejects malformed link-only transactions and unexpected release switches %#", async (script) => {
  const { transport, connection } = await fixture(
    session +
      String.raw`
assert request["method"] == "project.status" and request["params"]["linkName"] == "demo"
base={"directory":request["params"]["directory"],"current":True,"previous":"b"*64,"needed":[],"removed":[]}
pending={**base,"linkPending":True}
def commit():
    send(pending,2)
    assert read()["params"] == request["params"]
    send({**pending,"token":"a"*32},3)
    assert read()["params"] == {"token":"a"*32}
` +
      script +
      "\nsys.stdin.read()",
  );
  const run = transport
    .preview(target, sources, signal, undefined, undefined, "demo")
    .then((plan) => transport.sync(target, sources, plan, signal, undefined, undefined, "demo"));
  await expect(run).rejects.toThrow(/manifest response|release during a link update/);
  expect(connection.connected).toBe(false);
});

it("permits a v1-only Runner for legacy work but never sends project manifests", async () => {
  const { transport, connection } = await fixture(
    prelude +
      String.raw`
hello["capabilities"].remove("project.commit")
send(hello)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()
`,
  );
  await expect(transport.preview(target, sources, signal)).rejects.toThrow(/lacks/);
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("rejects invalid or ambiguous paths before any project RPC", async () => {
  const { transport, connection, root } = await fixture(
    session +
      String.raw`
assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()
`,
  );
  for (const directory of [
    "",
    ".",
    "..",
    "~/files",
    "/etc/files",
    "/root",
    "/tmp",
    "//x",
    "test/../a",
    ".ssh/app",
    ".jetanvil/projects/" + secondId + "/dev",
  ]) {
    await expect(transport.preview({ ...target, directory }, sources, signal)).rejects.toThrow();
  }
  await expect(transport.preview({ ...target, projectId: "invalid" }, sources, signal)).rejects.toThrow();
  for (const name of ["", ".", "..", ".ssh", "-test", "../x", "a/b", "~/x", "a\nb", "a".repeat(65)]) {
    await expect(transport.preview(target, sources, signal, undefined, undefined, name)).rejects.toThrow(
      /project link name/,
    );
  }
  await expect(transport.preview(target, [], signal)).rejects.toThrow();
  await expect(transport.preview(target, [sources[0]!, sources[0]!], signal)).rejects.toThrow(/Duplicate/);
  await expect(
    transport.preview(target, [...sources, { source: "data", path: "a.cfg/file" }], signal),
  ).rejects.toThrow(/shadow/);
  for (const path of [
    "",
    "../x",
    "abc/.",
    ".git/config",
    "a//b",
    "/tmp/app",
    "b\\c",
    "C:/a",
    "a\nb",
    "a".repeat(256),
  ]) {
    await expect(transport.preview(target, [{ source: "data", path }], signal)).rejects.toThrow();
    await expect(transport.preview(target, [{ source: path, path: "app" }], signal)).rejects.toThrow();
  }
  symlinkSync("data", join(root, "alias"));
  linkSync(join(root, "data"), join(root, "hard"));
  for (const source of ["alias", "hard"])
    await expect(transport.preview(target, [{ source, path: "app" }], signal)).rejects.toThrow();
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("deploys a real Runner tree, changes only one file, removes old paths and isolates two identities", async () => {
  const { transport, dir, root } = await fixture();
  const current = join(dir, target.directory, "current");
  const first = await transport.preview(target, sources, signal);
  expect(first.needed).toEqual([0, 1, 2]);
  expect(first.files.map((file) => file.path)).toEqual(["a.cfg", "lib/__init__.py", "运行 files/app.py"]);
  expect(first.previous).toBeNull();
  expect(existsSync(current)).toBe(false);
  const progress: ProjectProgress[] = [];
  const deployed = await transport.sync(target, sources, first, signal, (event) => progress.push(event));
  expect(deployed.uploaded).toEqual([0, 1, 2]);
  expect(
    progress.filter((e) => e.phase === "upload" && e.path.endsWith("app.py")).map((e) => e.bytes),
  ).toEqual([262144, 262145]);
  const upload = progress.filter((e) => e.phase === "upload");
  const total = first.files.reduce((sum, file) => sum + file.size, 0);
  expect(upload.at(-1)!.all).toEqual({ bytes: total, total });
  expect(upload.map((e) => e.all!.bytes)).toEqual(upload.map((e) => e.all!.bytes).sort((a, b) => a - b));
  expect(progress.some((e) => e.phase !== "upload" && e.all)).toBe(false);
  expect(readFileSync(join(current, "运行 files/app.py"))).toEqual(readFileSync(join(root, "input")));
  expect(statSync(join(current, "运行 files/app.py")).mode & 0o100).toBe(0o100);
  expect(statSync(join(current, "lib/__init__.py")).size).toBe(0);
  const unchanged = await transport.preview(target, sources, signal);
  expect(unchanged.current).toBe(true);
  expect((await transport.sync(target, sources, unchanged, signal)).uploaded).toEqual([]);
  const other = { ...target, projectId: secondId, directory: "work/other project" };
  const separate = await transport.preview(other, sources, signal);
  await transport.sync(other, sources, separate, signal);
  await expect(
    transport.preview({ ...other, directory: target.directory }, sources, signal),
  ).rejects.toThrow();
  await expect(transport.preview({ ...target, directory: other.directory }, sources, signal)).rejects.toThrow(
    /ownership/,
  );
  writeFileSync(join(root, "data"), "xyz");
  const next = [sources[0]!, sources[2]!];
  const preview = await transport.preview(target, next, signal);
  expect(preview.needed).toEqual([0]);
  expect(preview.removed).toEqual(["lib/__init__.py"]);
  const updated = await transport.sync(target, next, preview, signal);
  expect(updated.uploaded).toEqual([0]);
  expect(updated.previous).not.toBe(deployed.previous);
  expect(readFileSync(join(current, "a.cfg"), "utf8")).toBe("xyz");
  expect(existsSync(join(current, "lib/__init__.py"))).toBe(false);
  expect(readFileSync(join(dir, other.directory, "current/a.cfg"), "utf8")).toBe("abc");
  expect(existsSync(join(dir, other.directory, "current/lib/__init__.py"))).toBe(true);
});

it("keeps the friendly path on the active release across deployment and rollback", async () => {
  const { transport, dir, root, connection } = await fixture();
  const name = "Autoaim_2026";
  const link = join(dir, "JetAnvil", name);
  const current = join(dir, target.directory, "current");
  const binding = { kind: "source" } as const;
  const preview = () => transport.preview(target, sources, signal, undefined, binding, name);
  const first = await preview();
  expect(first).toMatchObject({ current: false, linkPending: true, linkName: name });
  expect(existsSync(join(dir, "JetAnvil"))).toBe(false);
  const initial = await transport.sync(target, sources, first, signal, undefined, binding, name);
  expect(initial).not.toHaveProperty("linkPending");
  expect(readlinkSync(link)).toBe(current);
  expect(readFileSync(join(link, "a.cfg"), "utf8")).toBe("abc");

  writeFileSync(join(root, "data"), "xyz");
  const next = await preview();
  expect(next).not.toHaveProperty("linkPending");
  const update = await transport.sync(target, sources, next, signal, undefined, binding, name);
  expect(update.uploaded).toEqual([0]);
  expect(readFileSync(join(link, "a.cfg"), "utf8")).toBe("xyz");
  await connection.rollbackRelease({
    ...target,
    releaseId: initial.previous!,
    expectedCurrent: update.previous!,
  });
  expect(readlinkSync(link)).toBe(current);
  expect(readFileSync(join(link, "a.cfg"), "utf8")).toBe("abc");
  expect((await connection.projectHistory(target)).releases).toHaveLength(2);
});

it("adds and renames links on an existing custom deployment without changing its release", async () => {
  const { transport, dir, connection } = await fixture();
  const direct = { ...target, directory: "work/my project" };
  const first = await transport.preview(direct, sources, signal);
  const deployed = await transport.sync(direct, sources, first, signal);
  const preview = (name: string) => transport.preview(direct, sources, signal, undefined, undefined, name);
  const old = join(dir, "JetAnvil", "comm_node");
  const custom = join(dir, "JetAnvil", "comm.v2-dev");
  const add = await preview("comm_node");
  expect(add).toMatchObject({ current: true, needed: [], linkPending: true });
  expect(existsSync(old)).toBe(false);
  for (const changed of ["not-approved", undefined]) {
    await expect(transport.sync(direct, sources, add, signal, undefined, undefined, changed)).rejects.toThrow(
      /Preview/,
    );
  }
  const linked = await transport.sync(direct, sources, add, signal, undefined, undefined, "comm_node");
  expect(linked).toMatchObject({ current: true, previous: deployed.previous, uploaded: [] });
  expect(await preview("comm_node")).not.toHaveProperty("linkPending");
  const rename = await preview("comm.v2-dev");
  expect(rename).toMatchObject({ current: true, linkPending: true });
  expect(readlinkSync(old)).toBe(join(dir, direct.directory, "current"));
  expect(existsSync(custom)).toBe(false);
  const renamed = await transport.sync(direct, sources, rename, signal, undefined, undefined, "comm.v2-dev");
  expect(renamed).toMatchObject({ previous: deployed.previous, uploaded: [] });
  expect(existsSync(old)).toBe(false);
  expect(readlinkSync(custom)).toBe(join(dir, direct.directory, "current"));
  expect((await connection.projectHistory(direct)).releases).toHaveLength(1);
});

it("protects a path claimed by another project between preview and approval", async () => {
  const { transport, dir } = await fixture();
  const name = "comm_node";
  const other = { ...target, projectId: secondId, directory: "work/other" };
  const preview = (dest: ProjectTarget) =>
    transport.preview(dest, sources, signal, undefined, undefined, name);
  const first = await preview(target);
  const next = await preview(other);
  await transport.sync(target, sources, first, signal, undefined, undefined, name);
  await expect(transport.sync(other, sources, next, signal, undefined, undefined, name)).rejects.toThrow(
    /Project link unavailable/,
  );
  await expect(preview(other)).rejects.toThrow(/Project link unavailable/);
  expect(readlinkSync(join(dir, "JetAnvil", name))).toBe(join(dir, target.directory, "current"));
  expect(existsSync(join(dir, other.directory, "current"))).toBe(false);
});

it.each(["cancel", "mutate"])(
  "cleans up a staged project after %s without changing the active release",
  async (action) => {
    const { transport, dir, root, connection } = await fixture();
    const first = await transport.preview(target, sources, signal);
    const active = await transport.sync(target, sources, first, signal);
    writeFileSync(join(root, "input"), Buffer.alloc(262145, 9));
    const next = await transport.preview(target, sources, signal);
    const control = new AbortController();
    const sync = transport.sync(target, sources, next, control.signal, (event) => {
      if (event.phase !== "upload") return;
      if (action === "cancel") control.abort();
      else writeFileSync(join(root, "data"), "changed during upload");
    });
    await expect(sync).rejects.toThrow(action === "cancel" ? /abort/i : /changed/);
    expect(connection.connected).toBe(true);
    expect((await transport.preview(target, sources, signal)).previous).toBe(active.previous);
    expect(readFileSync(join(dir, target.directory, "current/a.cfg"), "utf8")).toBe("abc");
  },
);

it("keeps unrelated device calls off the channel during a project transaction", async () => {
  const { connection, transport } = await fixture(request + "send(base,2)\nsys.stdin.read()");
  const pending = transport.preview(target, sources, signal);
  await expect(connection.inspect("local")).rejects.toThrow(/job is in progress/);
  await expect(transport.preview(target, sources, signal)).rejects.toThrow(/in progress/);
  expect((await pending).needed).toEqual([2]);
});

const waits = 'open("seen","w").close()\nwhile not os.path.exists("go"): time.sleep(.01)\n';
const inspected = (id: number) =>
  'assert read()["method"]=="device.inspect"\nsend({"deviceId":"local"},' + id + ")\nsys.stdin.read()";
const compareQuietly = (transport: ProjectTransport, signal: AbortSignal) =>
  transport.preview(target, sources, signal, undefined, undefined, undefined, undefined, true);

it("compares in the background without reserving the connection", async () => {
  const { connection, transport, dir } = await fixture(request + waits + "send(base,2)\n" + inspected(3));
  const pending = compareQuietly(transport, signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "seen"))).toBe(true), 4000);
  const other = connection.inspect("local");
  writeFileSync(join(dir, "go"), "");
  expect((await pending).needed).toEqual([2]);
  await expect(other).resolves.toEqual({ deviceId: "local" });
});

it("discards a background comparison without closing the connection", async () => {
  const { connection, transport, dir } = await fixture(request + waits + "send(base,2)\n" + inspected(3));
  const control = new AbortController();
  const pending = compareQuietly(transport, control.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "seen"))).toBe(true), 4000);
  control.abort();
  writeFileSync(join(dir, "go"), "");
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("tells a file that is written during a comparison from any other failure", async () => {
  const { transport, root } = await fixture();
  const events: string[] = [];
  const pending = transport.preview(target, sources, signal, ({ path, phase }) => {
    // The first file was read already. Another program writes it now.
    if (phase === "hash" && path === "运行 files/app.py" && !events.length) {
      events.push(path);
      writeFileSync(join(root, "data"), "written meanwhile");
    }
  });
  await expect(pending).rejects.toBeInstanceOf(LocalFilesChanged);
  await expect(transport.preview(target, sources, signal)).resolves.toMatchObject({ current: false });
});

it.each(["answers", "hangs"])("ends a canceled upload when the device %s", async (kind) => {
  const answer =
    'send({"index":2,"offset":len(__import__("base64").b64decode(first["params"]["data"]))},4)\n' +
    'assert read()["method"]=="project.abort"\nsend({"aborted":True},5)\n' +
    inspected(6);
  const { connection, transport, dir } = await fixture(
    chunk + (kind === "answers" ? waits + answer : 'open("seen","w").close()\nsys.stdin.read()'),
  );
  const plan = await transport.preview(target, sources, signal);
  const control = new AbortController();
  const sync = transport.sync(target, sources, plan, control.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "seen"))).toBe(true), 4000);
  if (kind === "answers") {
    // One upload block answers at once, so the login and everything else on it stay.
    control.abort();
    writeFileSync(join(dir, "go"), "");
    await expect(sync).rejects.toMatchObject({ name: "AbortError" });
    await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
    return;
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const failed = expect(sync).rejects.toMatchObject({ name: "AbortError" });
  control.abort();
  await vi.advanceTimersByTimeAsync(4900);
  expect(connection.connected).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  vi.useRealTimers();
  await failed;
  expect(connection.connected).toBe(false);
});

it("counts encoded manifest bytes and entries before sending a preview", async () => {
  const { transport, connection } = await fixture(
    session +
      String.raw`
assert request["method"]=="device.inspect"
send({"deviceId":"local"},2)
sys.stdin.read()
`,
  );
  const mapped = Array.from({ length: 2001 }, (_, i) => ({ source: "empty", path: String(i) }));
  await expect(transport.preview(target, mapped, signal)).rejects.toThrow(/2,000/);
  const prefix = ("层".repeat(80) + "/").repeat(4);
  const longPaths = mapped.slice(0, 500).map(({ source, path }) => ({ source, path: prefix + path }));
  await expect(transport.preview(target, longPaths, signal)).rejects.toThrow(/480 KiB/);
  expect(await connection.inspect("local")).toEqual({ deviceId: "local" });
});

it("rechecks remote content under the lock, repairs a corrupt file and publishes omission-only changes", async () => {
  const { transport, dir } = await fixture();
  const direct = { ...target, directory: join(dir, "absolute destination") };
  const initial = await transport.preview(direct, sources, signal);
  await transport.sync(direct, sources, initial, signal);
  const unchanged = await transport.preview(direct, sources, signal);
  const file = join(direct.directory, "current/a.cfg");
  writeFileSync(file, "bad");
  await expect(transport.sync(direct, sources, unchanged, signal)).rejects.toThrow(/Remote project changed/);
  expect(readFileSync(file, "utf8")).toBe("bad");
  const repair = await transport.preview(direct, sources, signal);
  expect(repair.needed).toEqual([0]);
  await transport.sync(direct, sources, repair, signal);
  expect(readFileSync(file, "utf8")).toBe("abc");
  const remaining = sources.slice(0, 2);
  const omit = await transport.preview(direct, remaining, signal);
  expect(omit).toMatchObject({ current: false, needed: [], removed: ["a.cfg"] });
  const verified = await transport.sync(direct, remaining, omit, signal);
  expect(verified.uploaded).toEqual([]);
  expect(existsSync(file)).toBe(false);
});

it("flags untracked paths in the approved preview and clears the flag after publication", async () => {
  const { transport, dir } = await fixture();
  const initial = await transport.preview(target, sources, signal);
  const old = await transport.sync(target, sources, initial, signal);
  const current = join(dir, target.directory, "current", "untracked");
  writeFileSync(current, "running process log");
  const plan = await transport.preview(target, sources, signal);
  expect(plan).toMatchObject({ untracked: true, needed: [], removed: [] });
  const result = await transport.sync(target, sources, plan, signal);
  expect(result).toMatchObject({ current: true, uploaded: [] });
  expect(result).not.toHaveProperty("untracked");
  expect(existsSync(current)).toBe(false);
  const retained = join(dir, target.directory, "releases", old.previous!, "files", "untracked");
  expect(readFileSync(retained, "utf8")).toBe("running process log");
});

it("aborts when untracked paths appear after a deployment preview", async () => {
  const { transport, connection } = await fixture(
    begin +
      String.raw`
send({**base,"untracked":True,"token":"a"*32},3)
assert read()["method"]=="project.abort"
send({"aborted":True},4)
assert read()["method"]=="device.inspect"
send({"deviceId":"local"},5)
sys.stdin.read()
`,
  );
  const plan = await transport.preview(target, sources, signal);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow(/Remote project changed/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("requires a fresh preview on an uncertain project.commit storage failure", async () => {
  const { transport } = await fixture(
    request +
      String.raw`
delta={**base,"needed":[]}
send(delta,2)
assert read()["method"]=="project.begin"
send({**delta,"token":"a"*32},3)
assert read()["method"]=="project.commit"
print(json.dumps({"jsonrpc":"2.0","id":4,"error":{"code":-32014,"message":"private path"}}))
assert read()["method"]=="project.abort"
send({"aborted":True},5)
assert read()["method"]=="project.status"
send({**delta,"previous":"c"*64,"current":True,"removed":[]},6)
sys.stdin.read()
`,
  );
  const plan = await transport.preview(target, sources, signal);
  const sync = transport.sync(target, sources, plan, signal);
  await expect(sync).rejects.toThrow(/active release is uncertain.*preview again/);
  await expect(sync).rejects.not.toThrow(/private path/);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow(/Preview/);
  expect((await transport.preview(target, sources, signal)).current).toBe(true);
});

it("reports the exact pending release before upload and skips hooks for a no-op", async () => {
  const { connection, transport, dir } = await fixture();
  expect(connection.setupTargetId).toMatch(/^[a-f0-9]{64}$/);
  const seen: string[] = [];
  const hooks: ProjectCommitHooks = {
    async onBegin(id) {
      expect(existsSync(join(dir, target.directory, "releases", id, "files"))).toBe(true);
      seen.push(id);
    },
    async beforeCommit() {
      seen.push("commit");
    },
  };
  const deploy = async (name?: string) => {
    const plan = await transport.preview(target, sources, signal, undefined, undefined, name);
    const track = (p: ProjectProgress) => {
      if (p.phase === "upload" && !seen.includes("upload")) seen.push("upload");
    };
    return transport.sync(target, sources, plan, signal, track, undefined, name, undefined, hooks);
  };
  const first = await deploy();
  expect(seen).toEqual([first.previous, "upload", "commit"]);
  expect(first).not.toHaveProperty("releaseId");
  expect(first).not.toHaveProperty("token");
  seen.length = 0;
  expect((await deploy()).previous).toBe(first.previous);
  expect(seen).toEqual([]);
  expect((await deploy("comm_node")).previous).toBe(first.previous);
  expect(seen).toEqual([first.previous, "commit"]);
  await connection.close();
  expect(connection.setupTargetId).toBeUndefined();
});

it.each(["onBegin", "beforeCommit", "edit"])("aborts an unpublished draft on %s", async (failure) => {
  const { connection, transport, root } = await fixture();
  const plan = await transport.preview(target, sources, signal);
  const events: string[] = [];
  const notSubmitted = vi.fn();
  const hooks: ProjectCommitHooks = {
    notSubmitted,
    async onBegin() {
      events.push("begin");
      if (failure === "onBegin") throw Error("Pending write failed");
    },
    async beforeCommit() {
      events.push("commit");
      if (failure === "beforeCommit") throw Error("Pending write failed");
      writeFileSync(join(root, "data"), "changed during pending write");
    },
  };
  const progress = (event: ProjectProgress) => {
    if (event.phase === "upload" && !events.includes("upload")) events.push("upload");
  };
  const sync = transport.sync(
    target,
    sources,
    plan,
    signal,
    progress,
    undefined,
    undefined,
    undefined,
    hooks,
  );
  if (failure === "edit") await expect(sync).rejects.toBeInstanceOf(LocalFilesChanged);
  else await expect(sync).rejects.toThrow("Pending write failed");
  expect(notSubmitted).toHaveBeenCalledTimes(failure === "onBegin" ? 0 : 1);
  expect(events).toEqual(failure === "onBegin" ? ["begin"] : ["begin", "upload", "commit"]);
  expect(await connection.projectHistory(target)).toMatchObject({
    current: null,
    releases: [],
    skipped: 0,
  });
});

it("aborts before invoking recovery hooks if an old peer supplies only a transfer token", async () => {
  const { transport, connection } = await fixture(
    begin +
      String.raw`
send({**base,"token":"a"*32},3)
assert read()["method"]=="project.abort"
send({"aborted":True},4)
sys.stdin.read()
`,
  );
  expect(connection.setupTargetId).toBeUndefined();
  const plan = await transport.preview(target, sources, signal);
  const hooks = { onBegin: vi.fn(), beforeCommit: vi.fn() };
  await expect(
    transport.sync(target, sources, plan, signal, undefined, undefined, undefined, undefined, hooks),
  ).rejects.toThrow("did not identify");
  expect(hooks.onBegin).not.toHaveBeenCalled();
  expect(hooks.beforeCommit).not.toHaveBeenCalled();
  expect(connection.connected).toBe(true);
});

it("rejects a commit reply for a different new release even without recovery hooks", async () => {
  const { transport, connection } = await fixture(
    request +
      String.raw`
delta={**base,"needed":[]}
send(delta,2)
assert read()["method"]=="project.begin"
send({**delta,"token":"a"*32,"releaseId":"c"*64},3)
assert read()["method"]=="project.commit"
send({**delta,"current":True,"previous":"d"*64,"removed":[]},4)
sys.stdin.read()
`,
  );
  const plan = await transport.preview(target, sources, signal);
  await expect(transport.sync(target, sources, plan, signal)).rejects.toThrow("different project release");
  expect(connection.connected).toBe(false);
});

it("blocks a foreground setup if a service appears before the exclusive deployment lock", async () => {
  const { connection, transport, dir } = await fixture();
  await connection.serviceStatus(target, signal, true);
  const plan = await transport.preview(target, sources, signal);
  const units = join(dir, ".config/systemd/user");
  mkdirSync(units, { recursive: true, mode: 0o700 });
  writeFileSync(join(units, "jetanvil-" + projectId + "-dev.service"), "");
  await expect(connection.serviceStatus(target, signal, true)).rejects.toThrow(/background service/);
  const hooks = { foregroundOnly: true as const, onBegin: vi.fn(), beforeCommit: vi.fn() };
  await expect(
    transport.sync(target, sources, plan, signal, undefined, undefined, undefined, undefined, hooks),
  ).rejects.toThrow(/background service/);
  expect(hooks.onBegin).not.toHaveBeenCalled();
  expect(hooks.beforeCommit).not.toHaveBeenCalled();
  expect((await transport.preview(target, sources, signal)).previous).toBeNull();
});
