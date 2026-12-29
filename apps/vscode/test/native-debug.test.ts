import { expect, it, vi } from "vitest";
import type { DebugSession } from "vscode";
import type { RemoteProcessExit, RemoteProcessRequest, SSHConnection } from "@jetanvil/controller";
import { NativeDebugger, NativeSession } from "../src/native-debug.ts";

const host = vi.hoisted(() => ({
  output: vi.fn(),
  start: vi.fn(),
  workspace: { isTrusted: true, getWorkspaceFolder: () => undefined },
}));
vi.mock("vscode", () => ({
  EventEmitter: class {
    fire = host.output;
    dispose() {}
  },
  DebugAdapterInlineImplementation: class {
    constructor(readonly adapter: unknown) {}
  },
  debug: { startDebugging: host.start },
  workspace: host.workspace,
  Uri: { file: (path: string) => ({ path }) },
}));

function fixture() {
  const factory = new NativeDebugger();
  const request: RemoteProcessRequest = {
    mode: "run",
    projectId: "a",
    environment: "dev",
    directory: "apps/sensor",
    releaseId: "c".repeat(64),
    cols: 80,
    rows: 24,
    runtime: { type: "python", entry: "probe.py", args: ["private-arg"], env: { KEY: "private-value" } },
  };
  const completion = Promise.withResolvers<RemoteProcessExit>();
  const send = vi.fn();
  const stop = vi.fn(async () => {
    completion.resolve({ status: "stopped" });
    return completion.promise;
  });
  const client = {
    startDebug: vi.fn(async () => ({
      adapter: "debugpy",
      root: "/release",
      python: "/bin/python",
      pid: 75,
      sessionId: "d".repeat(32),
      send,
      done: completion.promise,
      stop,
    })),
  } as unknown as SSHConnection;
  const session = new NativeSession("JetAnvil sensor Python", request, vi.fn(), factory, {
    root: "/projects/sensor",
    files: [{ source: "probe.py", path: "probe.py" }],
  });
  const start = () => session.start(client, request, new AbortController().signal);
  return { session, factory, completion, stop, start };
}

it("binds one opaque launch to one trusted VS Code session and closes only once", async () => {
  const { factory, session, stop, start } = fixture();
  host.start.mockImplementationOnce(async (_, configuration) => {
    expect(Object.keys(configuration).sort()).toEqual(["name", "request", "ticket", "type"]);
    expect(JSON.stringify(configuration)).not.toMatch(/private|probe.py/);
    const bind = () => factory.createDebugAdapterDescriptor({ configuration } as DebugSession);
    host.workspace.isTrusted = false;
    try {
      expect(bind).toThrow(/expired/);
    } finally {
      host.workspace.isTrusted = true;
    }
    expect(bind()).toHaveProperty("adapter", session);
    expect(bind).toThrow(/expired/);
    return true;
  });
  await start();
  expect(session.view).toMatchObject({ native: "python", status: "running", pid: 75 });
  session.handleMessage({ seq: 7, type: "request", command: "disconnect" });
  session.dispose();
  await session.stop();
  expect(session.view.status).toBe("stopped");
  expect(stop).toHaveBeenCalledTimes(1);
});

it("revokes the ticket and stops the Runner if VS Code cancels the launch", async () => {
  const { factory, session, stop, start } = fixture();
  host.start.mockResolvedValueOnce(false);
  await start();
  expect(stop).toHaveBeenCalledOnce();
  expect(session.view.status).toBe("stopped");
  expect(session.view.error).toMatch(/could not start/);
  const configuration = host.start.mock.lastCall![1];
  expect(() => factory.createDebugAdapterDescriptor({ configuration } as DebugSession)).toThrow(/expired/);
});

it("ends the VS Code session on unexpected SSH loss without claiming a successful exit", async () => {
  const { factory, session, completion, start } = fixture();
  host.start.mockImplementationOnce(async (_, configuration) => {
    factory.createDebugAdapterDescriptor({ configuration } as DebugSession);
    return true;
  });
  await start();
  host.output.mockClear();
  completion.resolve({ status: "lost", error: "SSH disconnected" });
  await completion.promise;
  await session.stop();
  expect(session.view).toMatchObject({ status: "lost", paused: false, error: "SSH disconnected" });
  expect(host.output).toHaveBeenCalledExactlyOnceWith({ type: "event", seq: 0, event: "terminated" });
});
