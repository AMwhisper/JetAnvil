import { prelude, session, setup, stub } from "./ssh-peer.ts";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  ProjectTransport,
  validateRemotePath,
  type RemoteFileProgress,
  type RemoteFileTarget,
} from "../src/index.ts";
import { maxChunk } from "../src/artifacts.ts";
import { remoteFileMethods } from "../src/remote-files.ts";

const project = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  directory: "apps/demo",
  environment: "dev",
};
const target: RemoteFileTarget = { ...project, root: "shared", releaseId: "a".repeat(64), path: "data.bin" };
const signal = new AbortController().signal;
const peer =
  prelude + '\nhello["capabilities"].extend(' + JSON.stringify(remoteFileMethods) + ")\nsend(hello)\n";

it("moves multiple chunks and empty files with the bundled Runner, pinning both roots to the active release", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const local = join(dir, "local");
  mkdirSync(local);
  const path = "models/data.bin";
  const filename = join(local, "source");
  const sources = [{ source: "source", path }];
  const transport = new ProjectTransport(connection, local);
  const deploy = async () => {
    const plan = await transport.preview(project, sources, signal);
    return (await transport.sync(project, sources, plan, signal)).previous!;
  };
  const bytes = randomBytes(2 * maxChunk + 3);
  const digest = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  writeFileSync(filename, bytes);
  const releaseId = await deploy();
  const current = { ...target, root: "current" as const, releaseId, path };
  const shared = { ...target, releaseId, path: "共享/one file.bin" };
  await expect(connection.listFiles({ ...current, path: "" })).resolves.toEqual({
    ...current,
    path: "",
    exists: true,
    entries: [{ kind: "directory", name: "models", size: 0 }],
  });
  await expect(connection.listFiles({ ...shared, path: "" })).resolves.toMatchObject({
    exists: false,
    entries: [],
  });
  const downloaded = join(local, "copy");
  const progress: RemoteFileProgress[] = [];
  const collect = (e: RemoteFileProgress) => progress.push(e);
  await expect(connection.downloadFile(current, downloaded, signal, collect)).resolves.toEqual({
    ...current,
    ...digest,
  });
  expect(readFileSync(downloaded).equals(bytes)).toBe(true);
  await expect(connection.uploadFile(shared, downloaded, signal, collect)).resolves.toEqual({
    ...shared,
    ...digest,
  });
  for (const phase of ["hash", "upload", "download"])
    expect(progress.filter((e) => e.phase === phase).map((e) => e.bytes)).toEqual([
      maxChunk,
      2 * maxChunk,
      bytes.length,
    ]);
  await expect(connection.uploadFile(shared, filename)).rejects.toThrow(/already exists/);
  await expect(connection.listFiles({ ...shared, path: "共享" })).resolves.toEqual({
    ...shared,
    path: "共享",
    exists: true,
    entries: [{ name: "one file.bin", size: bytes.length, kind: "file" }],
  });
  writeFileSync(filename, "");
  const next = await deploy();
  expect(next).not.toBe(releaseId);
  await expect(connection.listFiles({ ...shared, path: "" })).rejects.toThrow(/busy or changed/);
  await expect(
    connection.downloadFile({ ...shared, releaseId: next }, join(local, "second")),
  ).resolves.toMatchObject(digest);
  const empty = { ...shared, releaseId: next, path: "empty" };
  await expect(connection.uploadFile(empty, filename)).resolves.toMatchObject({ size: 0 });
  await connection.downloadFile(empty, join(local, "empty"));
  expect(readFileSync(join(local, "empty"))).toHaveLength(0);
  expect(readdirSync(local).sort()).toEqual(["copy", "empty", "second", "source"]);
});

it("reads only verified UTF-8 from the selected current release, up to 256 KiB in memory", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const local = join(dir, "source");
  mkdirSync(local);
  const prefix = "\ufeff示例\n";
  const text = prefix + "x".repeat(256 * 1024 - Buffer.byteLength(prefix));
  const files = {
    "test.txt": text,
    "empty.txt": "",
    "large.txt": text + "a",
    "binary.dat": "abc\0",
    "broken.txt": Buffer.from([0xc0, 0x80]),
  };
  const sources = Object.entries(files).map(([path, bytes]) => {
    writeFileSync(join(local, path), bytes);
    return { source: path, path };
  });
  const transport = new ProjectTransport(connection, local);
  const plan = await transport.preview(project, sources, signal);
  const { previous } = await transport.sync(project, sources, plan, signal);
  const read = (path: string) =>
    connection.readCurrentText({ ...target, root: "current", releaseId: previous!, path }, signal);
  await expect(read("test.txt")).resolves.toBe(text);
  await expect(read("empty.txt")).resolves.toBe("");
  await expect(read("large.txt")).rejects.toThrow(/256 KiB/);
  await expect(read("binary.dat")).rejects.toThrow(/binary/);
  await expect(read("broken.txt")).rejects.toThrow(/utf-8/i);
  await expect(connection.readCurrentText({ ...target, root: "current" }, signal)).rejects.toThrow(
    /busy or changed/,
  );
  expect(readdirSync(local).sort()).toEqual(Object.keys(files).sort());
});

it("rejects unsafe paths and release writes before starting a transfer and still supports older peers", async () => {
  const { connection } = setup(session + "send(request['params'],2)\nsys.stdin.read()");
  await connection.connect();
  for (const path of [
    "",
    ".",
    "/absolute",
    "root/./file",
    "..",
    "a/../b",
    "a//b",
    "a:b",
    "a\\b",
    "a/ key",
    "a /key",
    "b/",
    "x/.hidden",
    "a\u200b",
    "a\u2028",
    "a\u2029",
    "a\u0085",
    "a\ud800",
    "a\n",
    "a".repeat(256),
    "a/".repeat(64) + "b",
    "🎉".repeat(64),
    ("b".repeat(199) + "/").repeat(5) + "c".repeat(25),
  ])
    expect(() => validateRemotePath(path)).toThrow();
  expect(validateRemotePath("", true)).toBe("");
  expect(validateRemotePath("数据集/模型 v1.2.onnx")).toBe("数据集/模型 v1.2.onnx");
  await expect(connection.uploadFile({ ...target, root: "current" }, "/tmp/file")).rejects.toThrow(
    /read-only/,
  );
  await expect(connection.downloadFile({ ...target, path: "" }, "/tmp/file")).rejects.toThrow(/path/);
  await expect(connection.readCurrentText(target, signal)).rejects.toThrow(/current release/);
  await expect(connection.readCurrentText({ ...target, root: "current" }, signal)).rejects.toThrow(/lacks/);
  for (const extra of [{ directory: "/etc" }, { releaseId: "xyz" }, { environment: "?" }, { size: 1 }])
    await expect(connection.listFiles({ ...target, ...extra })).rejects.toThrow(/deploy|path|directory/i);
  await expect(connection.listFiles(target)).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("does not trust directory entries, mismatched selections or error text from a remote peer", async () => {
  const { connection } = setup(
    peer +
      String.raw`
for line in sys.stdin.buffer:
    req=json.loads(line)
    p=req["params"]
    name=p["path"]
    item=dict(kind="file",size=1,name="one")
    result=dict(p,exists=True,entries=[item])
    if name=="duplicate": result["entries"].append(item)
    if name=="size": item["size"]=8*1024**3+1
    if name=="link": item["kind"]="symlink"
    if name=="root": result["root"]="current"
    if name=="unknown": result["secret"]="password"
    if name=="missing": result["exists"]=False
    if name=="nested": item["name"]="folder/file"
    if name=="hidden": item["name"]=".secret"
    if name=="unsafe":
        print(json.dumps(dict(jsonrpc="2.0",id=req["id"],error=dict(code=-32034,message="sensitive"))))
    else: send(result,req["id"])
`,
  );
  await connection.connect();
  for (const path of ["duplicate", "size", "link", "root", "unknown", "missing", "nested", "hidden"])
    await expect(connection.listFiles({ ...target, path })).rejects.toThrow(/response|hidden/);
  await expect(connection.listFiles({ ...target, path: "unsafe" })).rejects.toThrow(
    /^Remote file unavailable, unsafe or changed\.$/,
  );
});

// The peer serves one byte. Each fault is selected by the requested remote path.
const transfer =
  peer +
  String.raw`
import hashlib
token="b"*32
for line in sys.stdin.buffer:
    req=json.loads(line)
    p,method=req["params"],req["method"]
    if method=="device.inspect":
        send(p,req["id"])
        continue
    if method=="files.begin":
        mode=p.pop("mode")
        sha=p.pop("sha256",hashlib.sha256(b"x").hexdigest())
        size=p.pop("size",1)
        name=p["path"]
        target=p
        result=dict(p,token=token,size=size)
        if name=="overflow": result["size"]=8*1024**3+1
        if name=="wrong-release": result["releaseId"]="f"*64
    else:
        assert p["token"]==token
        if method=="files.chunk":
            assert p["offset"]==0
            if name=="pending":
                open("started","w").close()
                sys.stdin.buffer.read()
                open("cleaned","w").close()
                break
            result=dict(token=token,offset=size)
            if mode=="download": result["data"]="eA=="
            if name=="base64": result["data"]="eB=="
            if name=="ack": result["offset"]=0
            if name=="token": result["token"]="a"*32
        if method=="files.commit":
            if name=="disconnect": break
            result=dict(target,size=size,sha256=sha if name!="digest" else "0"*64)
        if method=="files.abort":
            open("aborted","w").close()
            result=dict(aborted=True)
    send(result,req["id"])
`;

it("rejects invalid or cancelled current text reads and keeps the SSH connection usable", async () => {
  const { connection, dir } = setup(transfer);
  await connection.connect();
  const read = (path: string, cancel = signal) =>
    connection.readCurrentText({ ...target, root: "current", path }, cancel);
  for (const path of ["wrong-release", "base64", "ack", "token", "digest"])
    await expect(read(path)).rejects.toThrow(path === "digest" ? /SHA-256 mismatch/ : /remote file response/);
  await expect(read("test", AbortSignal.abort())).rejects.toThrow(/cancel|abort/i);
  const cancel = new AbortController();
  const pending = expect(read("pending", cancel.signal)).rejects.toThrow(/cancel|abort/i);
  await vi.waitFor(() => expect(existsSync(join(dir, "started"))).toBe(true));
  cancel.abort();
  await pending;
  expect(existsSync(join(dir, "cleaned"))).toBe(true);
  await expect(read("test")).resolves.toBe("x");
});

it("discards partial downloads on malformed data, bad SHA-256 and lost commit acknowledgements", async () => {
  const { connection, dir } = setup(transfer);
  await connection.connect();
  const original = readdirSync(dir);
  for (const path of ["overflow", "wrong-release", "base64", "ack", "token", "digest", "disconnect"]) {
    await expect(connection.downloadFile({ ...target, path }, join(dir, "copy"))).rejects.toThrow(
      path === "digest"
        ? /SHA-256 mismatch/
        : path === "disconnect"
          ? /state is unknown/
          : /remote file response/,
    );
    expect(readdirSync(dir)).toEqual(original);
  }
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("protects local destinations from replacement, symlinks and directory swaps", async () => {
  const { connection, dir } = setup(transfer);
  await connection.connect();
  const local = join(dir, "local");
  const folder = join(dir, "folder");
  mkdirSync(local);
  symlinkSync(local, folder);
  const path = join(local, "file");
  const download = (destination: string, action?: () => void) =>
    connection.downloadFile(target, destination, signal, (e) => {
      if (e.phase === "verify") action?.();
    });
  await expect(download(join(folder, "file"))).rejects.toThrow(/symbolic links/);
  await expect(download(path, () => writeFileSync(path, "ours"))).rejects.toThrow(/already exists/);
  await expect(download(path)).rejects.toThrow(/already exists/);
  expect(readFileSync(path, "utf8")).toBe("ours");
  symlinkSync(path, join(local, "link"));
  await expect(download(join(local, "link"))).rejects.toThrow(/already exists/);
  const moved = join(dir, "moved");
  await expect(
    download(join(local, "other"), () => {
      renameSync(local, moved);
      mkdirSync(local);
    }),
  ).rejects.toThrow(/destination changed/);
  expect(readdirSync(local)).toEqual([]);
  expect(readdirSync(moved).sort()).toEqual(["file", "link"]);
});

it("rejects linked, changing and incorrectly acknowledged uploads", async () => {
  const { connection, dir } = setup(transfer);
  await connection.connect();
  const file = join(dir, "source");
  writeFileSync(file, "x");
  symlinkSync(file, join(dir, "link"));
  await expect(connection.uploadFile(target, join(dir, "link"))).rejects.toThrow(/symlinks/);
  for (const path of ["ack", "digest"])
    await expect(connection.uploadFile({ ...target, path }, file)).rejects.toThrow(/remote file response/);
  await expect(
    connection.uploadFile(target, file, signal, (e) => {
      if (e.phase === "upload") writeFileSync(file, "changed");
    }),
  ).rejects.toThrow(/artifacts changed/);
  expect(existsSync(join(dir, "aborted"))).toBe(true);
  linkSync(file, join(dir, "other"));
  await expect(connection.uploadFile(target, file)).rejects.toThrow(/hard links/);
});

it("cancels only the file channel, closes pending transfers on disconnect, and never publishes incomplete files", async () => {
  for (const close of [false, true]) {
    const { connection, dir } = setup(transfer);
    await connection.connect();
    const cancel = new AbortController();
    const path = join(dir, "file");
    const pending = expect(
      connection.downloadFile({ ...target, path: "pending" }, path, cancel.signal),
    ).rejects.toThrow(/cancel|abort/i);
    await vi.waitFor(() => expect(existsSync(join(dir, "started"))).toBe(true));
    await expect(connection.listFiles(target)).rejects.toThrow(/already active/);
    if (close) await connection.close();
    else cancel.abort();
    await pending;
    expect(existsSync(join(dir, "cleaned"))).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(readdirSync(dir).filter((n) => n.startsWith(".jetanvil-"))).toEqual([]);
    if (!close) {
      await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
      await expect(connection.downloadFile(target, path)).resolves.toMatchObject({ size: 1 });
    }
  }
});
