import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { WorkspaceMember, WorkspacePin } from "../src/index.ts";
import { recoveryMethods, recoveryRequest, recoveryResult } from "../src/workspace-recovery.ts";
import { prelude, setup, stub } from "./ssh-peer.ts";

const provider: WorkspacePin = {
  projectId: "acec9631-bfaa-43ce-bf27-21d9205a8d26",
  environment: "dev",
  directory: "apps/clock",
  releaseId: "a".repeat(64),
  lockDigest: "b".repeat(64),
  definition: "c".repeat(64),
};
const consumer: WorkspacePin = {
  projectId: "2b990ff4-f2c5-44da-82be-b4e451cf039f",
  environment: "dev",
  directory: "/srv/data/reader copy",
  releaseId: "d".repeat(64),
  lockDigest: null,
  definition: "e".repeat(64),
};
const pins = [provider, consumer];
const capture: WorkspaceMember[] = pins.map(({ definition: _, ...pin }, index) => ({
  ...pin,
  expected: String(index).repeat(64),
  expectedCurrent: pin.releaseId,
  state: "active",
}));
const restore: WorkspaceMember[] = pins.map((pin, index) => ({
  ...pin,
  expected: String(index + 2).repeat(64),
  expectedCurrent: String(index + 4).repeat(64),
  state: index ? "failed" : "inactive",
}));
const peer = prelude + 'hello["capabilities"].extend(' + JSON.stringify(recoveryMethods) + ")\n";
const reply = "    send(json.loads('" + JSON.stringify({ members: pins }) + "'),2)\n";
const transaction =
  peer +
  String.raw`
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="device.inspect":
        send(req["params"],req["id"])
        continue
    assert req["id"]==2
    assert req["method"] in ("workspace.verify","workspace.rollback")
    assert req["params"]==json.loads('${JSON.stringify({ members: restore })}')
`;

it("takes a copy of the ordered scope and returns verified pins without mutable state or commands", () => {
  const request = recoveryRequest("workspace.verify", capture);
  expect(request.members).toEqual(capture);
  expect(request.members[0]).not.toBe(capture[0]);
  const result = recoveryResult(request, { members: pins });
  expect(result).toEqual(pins);
  expect(result[0]).not.toBe(provider);
  expect(recoveryRequest("workspace.verify", restore)).toEqual({ members: restore });
  expect(recoveryRequest("workspace.rollback", restore)).toEqual({ members: restore });
});

it("accepts the complete Workspace v1 service limit", () => {
  const group = Array.from({ length: 32 }, (_, i) => ({
    ...restore[0]!,
    environment: "dev_" + i,
    directory: "apps/" + i,
  }));
  expect(recoveryRequest("workspace.rollback", group).members).toHaveLength(32);
});

it("rejects partial captures and pin-free rollbacks", () => {
  expect(() => recoveryRequest("workspace.rollback", capture)).toThrow();
  for (const members of [
    [capture[0]!, restore[1]!],
    [restore[0]!, capture[1]!],
    [{ ...capture[0]!, state: "inactive" as const }],
    [{ ...capture[0]!, expectedCurrent: consumer.releaseId }],
    [{ ...capture[0]!, definition: undefined }],
  ])
    expect(() => recoveryRequest("workspace.verify", members)).toThrow();
});

it("rejects unbounded, ambiguous, unsafe or malformed selections before opening a management channel", async () => {
  const { connection } = setup(peer + "send(hello)\nsys.stdin.read()");
  await expect(connection.verifyWorkspace(capture)).rejects.toThrow(/Connect/);
  await connection.connect();
  for (const members of [
    [],
    Array(2),
    Array.from({ length: 33 }, (_, i) => ({
      ...restore[0]!,
      environment: "dev_" + i,
      directory: "apps/" + i,
    })),
    [restore[0], { ...restore[1], directory: provider.directory }],
    [restore[0], { ...restore[0], directory: consumer.directory }],
    ...[
      { projectId: "alias" },
      { unit: "foreign" },
      { command: "untrusted" },
      { directory: "../apps" },
      { environment: ".hidden" },
      { releaseId: "" },
      { lockDigest: undefined },
      { lockDigest: "abc" },
      { definition: null },
      { expected: 123 },
      { expectedCurrent: "A".repeat(64) },
      { state: "activating" },
    ].map((patch) => [{ ...restore[0], ...patch }]),
  ]) {
    await expect(connection.verifyWorkspace(members)).rejects.toThrow();
    await expect(connection.rollbackWorkspace(members)).rejects.toThrow();
  }
  await expect(connection.rollbackWorkspace(restore, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stub).toHaveBeenCalledTimes(1);
});

it("verifies the size, order, scope, locks and service definitions of every returned pin", () => {
  const request = recoveryRequest("workspace.rollback", restore);
  for (const response of [
    null,
    [],
    { members: pins, output: "untrusted" },
    { members: [provider] },
    { members: [...pins, consumer] },
    { members: [consumer, provider] },
    { members: [provider, provider] },
    ...[
      { definition: "a".repeat(64) },
      { definition: undefined },
      { releaseId: provider.releaseId },
      { lockDigest: provider.lockDigest },
      { directory: "apps/another" },
      { environment: "release" },
      { projectId: provider.projectId },
      { state: "active" },
      { runtime: {} },
    ].map((patch) => ({ members: [provider, { ...consumer, ...patch }] })),
  ])
    expect(() => recoveryResult(request, response)).toThrow(/checkpoint response/);
  expect(() =>
    recoveryResult({ members: capture }, { members: [provider, { ...consumer, definition: "x" }] }),
  ).toThrow();
});

it("negotiates workspace recovery separately from the required legacy workspace methods", async () => {
  const legacy = setup(prelude + 'send(hello)\nsend(read()["params"],2)\nsys.stdin.read()');
  await legacy.connection.connect();
  await expect(legacy.connection.verifyWorkspace(capture)).rejects.toThrow(/lacks workspace/);
  await expect(legacy.connection.rollbackWorkspace(restore)).rejects.toThrow(/lacks workspace/);
  await expect(legacy.connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  const { connection } = setup(
    peer +
      String.raw`
if os.path.exists("init"):
    hello["capabilities"].remove("workspace.rollback")
open("init","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.verifyWorkspace(capture)).rejects.toThrow(/lacks workspace/);
  await expect(connection.rollbackWorkspace(restore)).rejects.toThrow(/lacks workspace/);
  expect(connection.connected).toBe(true);
});

it("sends only pinned metadata to the dedicated Runner and preserves the parent", async () => {
  const { connection } = setup(transaction + reply);
  await connection.connect();
  await expect(connection.verifyWorkspace(restore)).resolves.toEqual(pins);
  const selection = structuredClone(restore);
  const pending = connection.rollbackWorkspace(selection);
  selection[0]!.releaseId = consumer.releaseId;
  await expect(pending).resolves.toEqual(pins);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(3);
});

it.each([
  [-32058, /preflight failed.*No changes/],
  [-32059, /previous deployments.*restored/],
  [-32060, /recovery is unconfirmed/],
] as const)("sanitizes error %s and never retries a failed rollback", async (code, reason) => {
  const { connection } = setup(
    transaction +
      '    print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":' +
      code +
      ',"message":"private host details"}}))\n',
  );
  await connection.connect();
  const error = await connection.rollbackWorkspace(restore).catch((error: Error) => error);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toMatch(reason);
  expect(String(error)).not.toContain("private");
  expect(stub).toHaveBeenCalledTimes(2);
  expect(connection.connected).toBe(true);
});

it.each(["    sys.exit(1)", '    send({"members":[]},2)'])(
  "marks an interrupted or malformed write as uncertain",
  async (failure) => {
    const { connection } = setup(transaction + failure);
    await connection.connect();
    await expect(connection.rollbackWorkspace(restore)).rejects.toThrow(/rollback state is unknown/);
    await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
    expect(stub).toHaveBeenCalledTimes(2);
  },
);

it("cancels read-only verification but drains a dispatched write, even on caller cancellation", async () => {
  const { connection, dir } = setup(
    transaction +
      String.raw`
    open(req["method"],"w").close()
    while not os.path.exists("release"):
        time.sleep(0.01)
` +
      reply,
  );
  await connection.connect();
  const read = new AbortController();
  const checking = expect(connection.verifyWorkspace(restore, read.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  await vi.waitFor(() => expect(existsSync(join(dir, "workspace.verify"))).toBe(true));
  read.abort();
  await checking;
  const write = new AbortController();
  const pending = connection.rollbackWorkspace(restore, write.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "workspace.rollback"))).toBe(true));
  write.abort();
  await expect(connection.rollbackWorkspace(restore)).rejects.toThrow(/already active/);
  writeFileSync(join(dir, "release"), "");
  await expect(pending).resolves.toEqual(pins);
  expect(stub).toHaveBeenCalledTimes(3);
  expect(connection.connected).toBe(true);
});
