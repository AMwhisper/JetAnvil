import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi, beforeEach } from "vitest";
import { LocalPortBusy, PortForwards } from "../src/forward.ts";

const { listen, spawn } = vi.hoisted(() => ({ listen: vi.fn(), spawn: vi.fn() }));
vi.mock("node:net", async (original) => ({
  ...(await original<typeof import("node:net")>()),
  createServer: listen,
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

class Server extends EventEmitter {
  listening = false;
  listen = vi.fn((options: { signal: AbortSignal }, ready: () => void) => {
    options.signal.addEventListener("abort", () => {
      this.listening = false;
      this.emit("close");
    });
    this.listening = true;
    queueMicrotask(ready);
  });
}
class Child extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode = null;
  signalCode = null;
  kill = vi.fn(() => queueMicrotask(() => this.emit("close", null)));
}
const client = (remoteAddress = "127.0.0.1") => Object.assign(new PassThrough(), { remoteAddress });
const profile = { host: "developer@edge", configFile: "/trusted config", port: 2222 };
beforeEach(() => {
  listen.mockReset().mockImplementation(() => new Server());
  spawn.mockReset().mockImplementation(() => new Child());
});

it("owns only loopback listeners and independent stdio channels with the authenticated profile", async () => {
  const manager = new PortForwards(profile);
  await manager.start(9090, 8080);
  const server = listen.mock.results[0]!.value as Server;
  expect(server.listen).toHaveBeenCalledWith(
    expect.objectContaining({ host: "127.0.0.1", port: 9090, exclusive: true }),
    expect.any(Function),
  );
  const outsider = client("10.0.0.1");
  server.emit("connection", outsider);
  expect(outsider.destroyed).toBe(true);
  expect(spawn).not.toHaveBeenCalled();
  const connection = client();
  server.emit("connection", connection);
  const [command, args, options] = spawn.mock.calls[0]!;
  expect(command).toBe("/usr/bin/ssh");
  expect(args.slice(0, 3)).toEqual(["-T", "-W", "127.0.0.1:8080"]);
  expect(args).toEqual(
    expect.arrayContaining([
      "StrictHostKeyChecking=yes",
      "ClearAllForwardings=yes",
      "BatchMode=yes",
      "ForwardAgent=no",
      "ProxyCommand=none",
      "ControlMaster=no",
    ]),
  );
  expect(args.slice(-6)).toEqual(["-F", profile.configFile, "-p", "2222", "--", profile.host]);
  expect(options.shell).toBe(false);
  expect(manager.ports).toEqual([{ localPort: 9090, remotePort: 8080, connections: 1 }]);
  await manager.close();
  expect(connection.destroyed).toBe(true);
  expect(server.listening).toBe(false);
  expect(manager.ports).toEqual([]);
  await expect(manager.start(9090, 8080)).rejects.toThrow(/closed/);
});

it("expires the original grant even when both ports are reused by a replacement", async () => {
  const manager = new PortForwards(profile);
  await manager.start(15000, 5100);
  expect(manager.lifetime(15000, 5101)).toBeUndefined();
  const before = manager.lifetime(15000, 5100)!;
  expect(before.aborted).toBe(false);
  await manager.stop(15000);
  await manager.start(15000, 5100);
  expect(before.aborted).toBe(true);
  expect(manager.lifetime(15000, 5100)?.aborted).toBe(false);
  await manager.close();
});

it("uses the same explicit jump and forwarding policy for each stdio channel", async () => {
  const manager = new PortForwards({ ...profile, jumpHost: "operator@relay", configFile: "/dev/null" });
  await manager.start(9090, 8080);
  try {
    const server = listen.mock.results[0]!.value as Server;
    server.emit("connection", client());
    const [, args, options] = spawn.mock.calls[0]!;
    expect(args.slice(0, 5)).toEqual(["-T", "-W", "127.0.0.1:8080", "-J", "operator@relay"]);
    expect(args.indexOf("ProxyCommand=none")).toBeGreaterThan(4);
    expect(options.shell).toBe(false);
    const { stdout: config } = await promisify(execFile)("/usr/bin/ssh", ["-G", ...args], {
      encoding: "utf8",
    });
    expect(config).toMatch(/^proxyjump operator@relay$/m);
    expect(config).toMatch(/^clearallforwardings yes$/m);
  } finally {
    await manager.close();
  }
});

it("rejects malformed values, duplicate listeners and requests beyond the per-device limits", async () => {
  const manager = new PortForwards(profile);
  for (const [local, remote] of [
    [0, 1],
    [1023, 1],
    [8080, 0],
    [65536, 1],
    [8080, 65536],
    [8080, 1.2],
    [NaN, 8080],
  ] as const)
    await expect(manager.start(local, remote)).rejects.toThrow(/port/);
  expect(listen).not.toHaveBeenCalled();
  for (let n = 0; n < 8; n++) await manager.start(1024 + n, 65535);
  await expect(manager.start(1024, 1)).rejects.toThrow(/already/);
  await expect(manager.start(1033, 1)).rejects.toThrow(/Stop/);
  const server = listen.mock.results[0]!.value as Server;
  const viewers = Array.from({ length: 16 }, () => client());
  for (const socket of viewers) server.emit("connection", socket);
  const extra = client();
  server.emit("connection", extra);
  expect(extra.destroyed).toBe(true);
  expect(spawn).toHaveBeenCalledTimes(16);
  expect(viewers.every((socket) => !socket.destroyed)).toBe(true);
  expect(await manager.stop(1024)).toBe(true);
  expect(await manager.stop(1024)).toBe(false);
  expect(manager.ports).toHaveLength(7);
  await manager.close();
});

it("keeps a failed channel isolated, never returns OpenSSH stderr and allows a retry", async () => {
  const changed = vi.fn();
  const manager = new PortForwards(profile, changed);
  await manager.start(12345, 80);
  const server = listen.mock.results[0]!.value as Server;
  const connection = client();
  server.emit("connection", connection);
  const proc = spawn.mock.results[0]!.value as Child;
  proc.stderr.write("private key path");
  proc.emit("close", 255);
  expect(connection.destroyed).toBe(true);
  expect(manager.ports[0]?.error).toMatch(/SSH forwarding policy/);
  expect(JSON.stringify(manager.ports)).not.toContain("private");
  // A page can retry several times a second. The state recovers with the first answer and reports it once.
  server.emit("connection", client());
  expect(manager.ports[0]?.error).toMatch(/SSH forwarding policy/);
  changed.mockClear();
  const retry = spawn.mock.results[1]!.value as Child;
  retry.stdout.write("HTTP/1.1 200 OK");
  await vi.waitFor(() => expect(manager.ports[0]?.error).toBeUndefined());
  retry.stdout.write("more");
  await new Promise((resolve) => setImmediate(resolve));
  expect(changed).toHaveBeenCalledOnce();
  await manager.close();
});

it("cancels a pending bind when SSH disconnects", async () => {
  const manager = new PortForwards(profile);
  const start = manager.start(4040, 8080);
  await manager.close();
  await expect(start).rejects.toThrow(/canceled/);
  expect(manager.ports).toEqual([]);
});

it("reserves simultaneous ports, skipping pinned preferences and in-flight or occupied listeners", async () => {
  const manager = new PortForwards(profile);
  const excluded = new Set([15001, 15003]);
  const occupied = new Server();
  occupied.listen.mockImplementationOnce(() => {
    queueMicrotask(() => occupied.emit("error", { code: "EADDRINUSE" }));
  });
  listen.mockReturnValueOnce(occupied);
  const first = manager.startAvailable(5000, excluded);
  const second = manager.startAvailable(5001, excluded);
  expect((await second).localPort).toBe(15002);
  expect((await first).localPort).toBe(15004);
  expect(occupied.listen).toHaveBeenCalledWith(
    expect.objectContaining({ port: 15000, exclusive: true }),
    expect.any(Function),
  );
  expect(manager.ports).toHaveLength(2);
  await expect(manager.start(15002, 5002)).rejects.toBeInstanceOf(LocalPortBusy);
  await manager.close();
});

it("never retries permission or capacity failures and respects the allocation range", async () => {
  const manager = new PortForwards(profile);
  const denied = new Server();
  denied.listen.mockImplementationOnce(() => {
    queueMicrotask(() => denied.emit("error", { code: "EACCES" }));
  });
  listen.mockReturnValueOnce(denied);
  await expect(manager.startAvailable(9000)).rejects.toThrow(/unavailable/);
  expect(listen).toHaveBeenCalledTimes(1);
  expect(manager.ports).toEqual([]);
  const reserved = new Set(Array.from({ length: 4999 }, (_, i) => 15000 + i));
  expect((await manager.startAvailable(9000, reserved)).localPort).toBe(19999);
  await expect(manager.startAvailable(9001, reserved)).rejects.toBeInstanceOf(LocalPortBusy);
  for (let i = 0; i < 7; i++) await manager.start(21000 + i, 9000);
  await expect(manager.startAvailable(9002)).rejects.toThrow(/Stop/);
  await manager.close();
});
