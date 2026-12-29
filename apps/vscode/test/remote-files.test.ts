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
