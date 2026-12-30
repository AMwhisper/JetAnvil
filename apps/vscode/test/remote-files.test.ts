import { expect, it, vi } from "vitest";
import type { RemoteFileList, RemoteFileTarget } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { RemoteFiles } from "../src/remote-files.ts";
import type { RemoteFilesMessage, ExplorerRow } from "../src/protocol.ts";

const projectId = "bd5bb6dd-25ec-471a-9580-c8b3726c2ce2";
const key = projectId + "/dev";
const releaseId = "a".repeat(64);
const row: ExplorerRow = {
  key,
  projectId,
  environment: "dev",
  name: "Example",
  directory: "projects/example",
  member: true,
  active: false,
  releaseId,
};
const list: RemoteFilesMessage = { type: "remoteFiles", action: "list", key, root: "current", path: "" };
const upload: RemoteFilesMessage = { type: "remoteFiles", action: "upload", key };
const download: RemoteFilesMessage = { type: "remoteFiles", action: "download", key, name: "file.bin" };
const local = "/tmp/file.bin";
const signal = new AbortController().signal;
function setup() {
  const files = new RemoteFiles();
  const client = {
    listFiles: vi.fn(async (target: RemoteFileTarget): Promise<RemoteFileList> => ({
      ...target,
      exists: true,
      entries: [
        { kind: "file", name: "file.bin", size: 17 },
        { kind: "directory", name: "logs", size: 0 },
      ],
    })),
    uploadFile: vi.fn(async (target: RemoteFileTarget) => ({ ...target, size: 17, sha256: "b".repeat(64) })),
    downloadFile: vi.fn(async (target: RemoteFileTarget) => ({
      ...target,
      size: 17,
      sha256: "c".repeat(64),
    })),
  };
  const run = (msg: RemoteFilesMessage) =>
    files.perform(client, key, files.prepare(client, row, msg, local)!, signal, vi.fn());
  return { files, client, run };
}

it("shows a verified release from its own file list and reads the device for everything else", async () => {
  const { files, client, run } = setup();
  const manifest = [
    { path: "src/app/main.py", size: 40 },
    { path: "src/util.py", size: 12 },
    { path: "run.py", size: 7 },
    { path: ".env", size: 3 },
    { path: "src/.cache/x", size: 1 },
  ];
  const verified: ExplorerRow = { ...row, integrity: "verified" };
  const browse = (msg: RemoteFilesMessage, target = verified) =>
    files.browse(client, target, files.prepare(client, target, msg)!);
  // Without a remembered list, or for another release, only the device knows the files.
  expect(browse(list)).toBeUndefined();
  files.remember(key, releaseId, manifest);
  expect(browse(list, row)).toBeUndefined();
  expect(browse(list, { ...verified, releaseId: "e".repeat(64) })).toBeUndefined();
  const view = () => files.view(client, row);
  expect(browse(list)).toEqual({ count: 2, exists: true });
  expect(view()).toMatchObject({
    root: "current",
    path: "",
    entries: [
      { kind: "directory", name: "src", size: 0 },
      { kind: "file", name: "run.py", size: 7 },
    ],
  });
  expect(browse({ ...list, path: "src" })).toEqual({ count: 2, exists: true });
  expect(view()?.entries?.map((entry) => entry.name)).toEqual(["app", "util.py"]);
  expect(client.listFiles).not.toHaveBeenCalled();
  // The listed file can be downloaded. The device still verifies the bytes.
  const file = files.prepare(client, row, { ...download, name: "util.py" }, local);
  expect(file?.target.path).toBe("src/util.py");
  // The same release keeps its list when a later plan describes local edits.
  files.remember(key, releaseId, []);
  expect(browse({ ...list, path: "src/app" })).toEqual({ count: 1, exists: true });
  expect(browse({ ...list, path: "src" })).toEqual({ count: 2, exists: true });
  // Asking again for the folder on screen, a missing folder or shared files goes to the device.
  expect(browse({ ...list, path: "src" })).toBeUndefined();
  expect(browse({ ...list, root: "shared" })).toBeUndefined();
  await run({ ...list, path: "src" });
  expect(client.listFiles).toHaveBeenCalledOnce();
});

it("accepts only versioned relative paths, strips local hints and cannot address another host", () => {
  for (const good of [list, upload, download, { ...list, path: "资料 1/inputs" }]) {
    const raw = {
      ...good,
      revision: 1,
      localUri: "/tmp/other",
      directory: "/tmp",
      releaseId: "b".repeat(64),
      target: "root",
    };
    expect(parseMessage(raw, 1)).toEqual(good);
    expect(parseMessage(raw, 2)).toBeUndefined();
  }
  for (const bad of [
    "..",
    "a/../secret",
    "a/.hidden",
    ".ssh",
    "/tmp",
    "a\\b",
    "a\u202eb",
    "a\n",
    "a//file",
    "a/",
  ]) {
    expect(parseMessage({ ...list, path: bad, revision: 1 }, 1)).toBeUndefined();
  }
  for (const bad of [
    { ...download, name: "logs/file.bin" },
    { ...list, root: "home" },
    { ...upload, key: "other" },
  ])
    expect(parseMessage({ ...bad, revision: 1 }, 1)).toBeUndefined();
});
it("binds navigation and downloads to the selected release and listed entries", async () => {
  const { files, client, run } = setup();
  expect(files.prepare(client, row, download, local)).toBeUndefined();
  expect(files.prepare(client, row, { ...list, path: "logs" })).toBeUndefined();
  expect(await run(list)).toEqual({ count: 2, exists: true });
  expect(files.prepare(client, row, upload, local)).toBeUndefined();
  expect(files.prepare(client, row, { ...download, name: "logs" }, local)).toBeUndefined();
  expect(files.prepare(client, row, { ...list, path: "unknown" })).toBeUndefined();
  await run({ ...list, path: "logs" });
  await run(download);
  expect(client.downloadFile).toHaveBeenCalledWith(
    expect.objectContaining({ directory: row.directory, path: "logs/file.bin", root: "current", releaseId }),
    local,
    signal,
    expect.any(Function),
  );
  expect(files.view(client, { ...row, releaseId: "d".repeat(64) })).toBeUndefined();
  expect(files.prepare(client, row, download, local)).toBeUndefined();
});
it("isolates Shared files and preserves evidence when reload fails after a successful upload", async () => {
  const { files, client, run } = setup();
  await run({ ...list, root: "shared" });
  expect(files.prepare(client, { ...row, member: false }, upload, local)).toBeUndefined();
  expect(files.prepare(client, row, upload)).toBeUndefined();
  client.listFiles.mockRejectedValueOnce(Error("busy"));
  expect(await run(upload)).toEqual({ size: 17, sha256: "b".repeat(64) });
  expect(client.uploadFile).toHaveBeenCalledWith(
    expect.objectContaining({ path: "file.bin", root: "shared" }),
    local,
    signal,
    expect.any(Function),
  );
  expect(files.view(client, row)).toMatchObject({
    message: expect.stringContaining("SHA-256 verified"),
    error: expect.stringContaining("Refresh"),
  });
  expect(files.prepare(client, row, upload, local)).toBeUndefined();
  expect(files.view({ ...client }, row)).toBeUndefined();
});
it("ignores a late directory read after switching member", async () => {
  const { files, client, run } = setup();
  const pending = run(list);
  expect(files.view(client, { ...row, key: projectId + "/other" })).toBeUndefined();
  expect(await pending).toBeUndefined();
  expect(files.view(client, row)).toBeUndefined();
});
it("reads folders in the background, one channel at a time, and stops when the selection changes", async () => {
  const { files, client } = setup();
  const update = vi.fn();
  const other = { ...row, key: projectId + "/other", environment: "other" };
  const replies: ((value?: unknown) => void)[] = [];
  const signals: AbortSignal[] = [];
  client.listFiles.mockImplementation((async (target: RemoteFileTarget, stop: AbortSignal) => {
    signals.push(stop);
    await new Promise((resolve) => replies.push(resolve));
    return { ...target, exists: true, entries: [{ kind: "file", name: "file.bin", size: 17 }] };
  }) as never);
  const read = (target: ExplorerRow) => {
    const msg = { ...list, key: target.key };
    return files.read(client, target.key, files.prepare(client, target, msg)!, update);
  };
  const first = read(row);
  await vi.waitFor(() => expect(client.listFiles).toHaveBeenCalledOnce());
  // The page shows the folder as loading and refuses a second request for it.
  expect(files.view(client, row)).toMatchObject({ busy: "list" });
  expect(files.prepare(client, row, list)).toBeUndefined();
  // Selecting another project cancels the first listing. The next one waits until its channel is closed.
  expect(files.view(client, other)).toBeUndefined();
  expect(signals[0]!.aborted).toBe(true);
  const second = read(other);
  let idle = false;
  void files.idle.then(() => (idle = true));
  await Promise.resolve();
  expect(client.listFiles).toHaveBeenCalledOnce();
  replies[0]!();
  expect(await first).toBeUndefined();
  await vi.waitFor(() => expect(client.listFiles).toHaveBeenCalledTimes(2));
  expect(idle).toBe(false);
  update.mockClear();
  replies[1]!();
  expect(await second).toEqual({ count: 1, exists: true });
  await files.idle;
  // The last update carries the finished list, because no other operation publishes it.
  expect(update).toHaveBeenCalled();
  expect(files.view(client, other)).toMatchObject({ entries: [{ name: "file.bin" }] });
  expect(files.view(client, other)).not.toHaveProperty("busy");
});
it("accepts only numeric loopback port requests within bounds", () => {
  const start = { type: "forwardPort", action: "start", localPort: 1024, remotePort: 1 };
  for (const good of [
    start,
    { ...start, localPort: 65535, remotePort: 65535 },
    { type: "forwardPort", action: "stop", localPort: 8080 },
  ])
    expect(parseMessage({ ...good, revision: 1, host: "other", bind: "0.0.0.0" }, 1)).toEqual(good);
  for (const bad of [
    { localPort: 1023 },
    { remotePort: 0 },
    { localPort: "8080" },
    { remotePort: 1.2 },
    { remotePort: 65536 },
    { action: "open" },
    { revision: 2 },
  ])
    expect(parseMessage({ ...start, revision: 1, ...bad }, 1)).toBeUndefined();
});
