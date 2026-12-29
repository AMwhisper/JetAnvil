import { expect, it, vi } from "vitest";
import type { Pseudoterminal } from "vscode";
import type { SSHConnection, RemoteProcess, RemoteProcessExit } from "@jetanvil/controller";
import type { ProjectDelivery } from "../src/project-delivery.ts";
import { parseMessage } from "../src/bridge.ts";
import { processControls, processRequest } from "../src/process-request.ts";
import { ProjectSessions } from "../src/processes.ts";
import { processActions, type FoundationView } from "../src/protocol.ts";

const host = vi.hoisted(() => ({
  output: vi.fn(),
  show: vi.fn(),
  dispose: vi.fn(),
  choose: vi.fn(),
  terminals: [] as Pseudoterminal[],
}));
vi.mock("vscode", () => ({
  TerminalLocation: { Panel: 1 },
  EventEmitter: class {
    fire = host.output;
    dispose() {}
  },
  window: {
    createTerminal({ pty, location }: { pty: Pseudoterminal; location: number }) {
      expect(location).toBe(1);
      host.terminals.push(pty);
      return { show: host.show, dispose: host.dispose };
    },
    showQuickPick: host.choose,
  },
}));

const projectId = "3466e4df-0dca-42cb-8e54-cbbc56efa5b7";
const delivery = (runtime: object = {}, debug?: object) =>
  ({
    key: projectId + "/dev",
    view: {},
    release: {
      projectId,
      environment: "dev",
      directory: "apps/metrics",
      previous: "a".repeat(64),
      current: true,
      files: [
        { path: "src/main.py", executable: false },
        { path: "bin/worker", executable: true },
      ],
    },
    settings: {
      runtime: { type: "python", entry: "src/main.py", args: ["a b"], env: { FLAG: "private" }, ...runtime },
      debug,
    },
  }) as unknown as ProjectDelivery;

it("ignores page-supplied PIDs, terminal data, options and stale process actions", () => {
  for (const action of processActions) {
    const raw = {
      type: "process",
      action,
      revision: 11,
      pid: 42,
      command: "ignored",
      shellPrompt: { host: "spoofed", project: "spoofed" },
      input: "private",
      confirmed: true,
    };
    expect(parseMessage(raw, 11)).toEqual({ type: "process", action });
    expect(parseMessage(raw, 12)).toBeUndefined();
  }
  expect(parseMessage({ type: "process", action: "write", revision: 11 }, 11)).toBeUndefined();
});

it("passes SSH and project labels from the host only to Bash", () => {
  const project = delivery();
  const labels = { host: "super-test", project: "comm-replay" };
  expect(processRequest(project, "shell", labels).shellPrompt).toEqual(labels);
  for (const mode of ["run", "debug", "native"] as const) {
    expect(processRequest(project, mode, labels)).not.toHaveProperty("shellPrompt");
  }
});

it("derives the entry, cwd, args and environment from the verified release and effective settings", () => {
  const project = delivery({ cwd: "src" });
  const request = processRequest(project, "debug");
  expect(request.runtime).toEqual({
    type: "python",
    entry: "src/main.py",
    cwd: "src",
    args: ["a b"],
    env: { FLAG: "private" },
  });
  expect(request.releaseId).toBe(project.release?.previous);
  request.runtime!.env.FLAG = "changed";
  expect(project.settings.runtime?.env?.FLAG).toBe("private");
  expect(processRequest(project, "shell").runtime).toBeUndefined();
  expect(JSON.stringify(processControls(project))).not.toMatch(/a b|private/);
  expect(processControls(project, "Save first").shellBlocked).toBe("Save first");
  project.release!.current = false;
  expect(() => processRequest(project, "shell")).toThrow(/verify/);
  project.view.blocked = "Frozen mode";
  expect(() => processRequest(project, "run")).toThrow(/Frozen/);
});

it.each([
  { entry: "missing" },
  { cwd: "missing" },
  { type: "binary" },
  { type: "ros2" },
  { terminal: false },
  { restart: "always" },
  { env: { LD_PRELOAD: "invalid" } },
  { entry: "../main.py" },
])("leaves the verified shell available when a runtime cannot launch %j", (runtime) => {
  const view = processControls(delivery(runtime));
  expect(view.blocked).toBeTruthy();
  expect(view.debugBlocked).toBeTruthy();
  expect(view.shellBlocked).toBeUndefined();
});

it("does not silently substitute pdb for an unsupported request", () => {
  for (const project of [
    delivery({ type: "binary", entry: "bin/worker" }),
    delivery({}, { mode: "attach" }),
    delivery({}, { type: "other" }),
    delivery({}, { terminal: false }),
  ]) {
    expect(processControls(project).blocked).toBeUndefined();
    expect(processControls(project).debugBlocked).toMatch(/pdb/);
  }
});

function clientFixture() {
  const finished = Promise.withResolvers<RemoteProcessExit>();
  const handle: RemoteProcess = {
    sessionId: "f".repeat(32),
    pid: 17,
    done: finished.promise,
    write: vi.fn(),
    resize: vi.fn(),
    stop: vi.fn(() => {
      finished.resolve({ status: "stopped" });
      return finished.promise;
    }),
  };
  const startProcess = vi.fn<SSHConnection["startProcess"]>(async (_, output) => {
    output("early output");
    return handle;
  });
  return { handle, finished, client: { startProcess } as unknown as SSHConnection, startProcess };
}

it("keeps I/O in the terminal and uses UUID plus environment even when labels are identical", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const { handle, client } = clientFixture();
  const signal = new AbortController().signal;
  const request = processRequest(p, "run");
  const launched = await sessions.launch(client, p.key, "shared", request, signal);
  expect(host.show).toHaveBeenLastCalledWith(true);
  const term = host.terminals.at(-1)!;
  term.open({ columns: 9999, rows: 0 });
  expect(host.output).toHaveBeenCalledWith("early output");
  expect(handle.resize).toHaveBeenCalledWith(1000, 1);
  term.handleInput!("private");
  expect(handle.write).toHaveBeenCalledWith("private");
  const members = ["dev", "release"].map((environment) => ({ projectId, environment, name: "shared" }));
  const state = sessions.decorate({ members } as FoundationView, p);
  expect(state.members.map((m) => m.status)).toEqual(["Running", undefined]);
  expect(JSON.stringify(state)).not.toMatch(/private|early output/);
  await expect(sessions.launch(client, p.key, "shared", processRequest(p, "debug"), signal)).rejects.toThrow(
    /already/,
  );
  const shell = clientFixture();
  await sessions.launch(shell.client, p.key, "shared", processRequest(p, "shell"), signal);
  expect(host.show).toHaveBeenLastCalledWith(false);
  term.close();
  await sessions.get(p.key, "app")!.stop();
  expect(handle.stop).toHaveBeenCalledTimes(1);
  expect(launched.status).toBe("running");
  expect(sessions.get(p.key, "app")!.view.status).toBe("stopped");
  expect(shell.handle.stop).not.toHaveBeenCalled();
  host.choose.mockImplementationOnce((items) => items[0]).mockResolvedValueOnce("Stop Session");
  await sessions.manage();
  expect(shell.handle.stop).toHaveBeenCalledTimes(1);
  await sessions.close();
  expect(sessions.get(p.key, "shell")).toBeUndefined();
});

it("cancels an unacknowledged launch when the terminal closes", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const { client, startProcess } = clientFixture();
  startProcess.mockImplementationOnce(
    (_, __, signal) =>
      new Promise((_, reject) => {
        signal!.addEventListener("abort", () => reject(Error("aborted")));
      }),
  );
  const pending = sessions.launch(
    client,
    p.key,
    "metrics",
    processRequest(p, "run"),
    new AbortController().signal,
  );
  host.terminals.at(-1)!.close();
  expect((await pending).status).toBe("stopped");
  await sessions.close();
});

it("preserves an exited process for inspection without signaling an old PID", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const { client, handle, finished } = clientFixture();
  await sessions.launch(client, p.key, "metrics", processRequest(p, "run"), new AbortController().signal);
  finished.resolve({ status: "exited", exitCode: 7 });
  await handle.done;
  expect(sessions.get(p.key, "app")!.view).toMatchObject({ status: "exited", exitCode: 7 });
  await sessions.close();
  expect(handle.stop).not.toHaveBeenCalled();
});

it("warns if a disconnect retires a terminal before stop is acknowledged", async () => {
  const p = delivery();
  const warn = vi.fn();
  const sessions = new ProjectSessions(vi.fn(), warn);
  const { client, handle, finished } = clientFixture();
  vi.mocked(handle.stop).mockImplementationOnce(() => {
    finished.resolve({ status: "lost", error: "Check the process." });
    return finished.promise;
  });
  await sessions.launch(client, p.key, "metrics", processRequest(p, "run"), new AbortController().signal);
  await sessions.close();
  expect(warn).toHaveBeenCalledExactlyOnceWith("metrics");
});

it("mirrors only future PTY output of the approved application, independently of names and PIDs", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const run = clientFixture();
  const other = clientFixture();
  const shell = clientFixture();
  const signal = new AbortController().signal;
  const request = processRequest(p, "run");
  const release = projectId + "/release";
  await expect(sessions.launch(run.client, release, "shared", request, signal)).rejects.toThrow(/identity/);
  await sessions.launch(run.client, p.key, "shared", request, signal);
  const term = host.terminals.at(-1)!;
  term.open(undefined);
  await sessions.launch(shell.client, p.key, "shared", processRequest(p, "shell"), signal);
  await sessions.launch(other.client, release, "shared", { ...request, environment: "release" }, signal);
  expect(sessions.keys()).toEqual([p.key, release]);
  const emit = run.startProcess.mock.calls[0]![1];
  const otherEmit = other.startProcess.mock.calls[0]![1];
  expect(sessions.follow(p.key, "stale")).toBe(false);
  emit("before approval");
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  expect(sessions.follow(p.key, run.handle.sessionId)).toBe(true);
  expect(sessions.logs.read(p.key).output).toEqual([]);
  term.handleInput!("private text");
  shell.startProcess.mock.calls[0]![1]("shell command");
  otherEmit("another project\n");
  emit("\x1b[33mhello\x1b[0m\n");
  expect(host.output).toHaveBeenCalledWith("\x1b[33mhello\x1b[0m\n");
  expect(sessions.logs.read(p.key).output).toEqual(["hello"]);
  expect(sessions.logs.read(release).output).toBeUndefined();
  expect(JSON.stringify(sessions.logs.read(p.key))).not.toMatch(
    /early output|private|shell command|before approval/,
  );
  expect(sessions.follow(release, other.handle.sessionId)).toBe(true);
  emit("late");
  otherEmit("second");
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  expect(sessions.logs.read(release).output).toEqual(["second"]);
  sessions.logs.unfollow();
  expect(sessions.logs.read(release).output).toBeUndefined();
  await sessions.close();
});

it.each(["debug", "shell"] as const)("never accepts a %s transcript", async (mode) => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const peer = clientFixture();
  await sessions.launch(peer.client, p.key, "shared", processRequest(p, mode), new AbortController().signal);
  expect(sessions.follow(p.key, peer.handle.sessionId)).toBe(false);
  peer.startProcess.mock.calls[0]![1]("sensitive");
  expect(JSON.stringify(sessions.logs.read(p.key))).not.toContain("sensitive");
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  await sessions.close();
});

it("clears a subscription on stop, restart, exit and reconnect even if the old PTY emits late data", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const request = processRequest(p, "run");
  async function launch() {
    const peer = clientFixture();
    await sessions.launch(peer.client, p.key, "sample", request, new AbortController().signal);
    expect(sessions.logs.read(p.key).output).toBeUndefined();
    expect(sessions.follow(p.key, peer.handle.sessionId)).toBe(true);
    peer.startProcess.mock.calls[0]![1]("visible\n");
    return peer;
  }
  const initial = await launch();
  const stopping = sessions.get(p.key, "app")!.stop();
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  await stopping;
  const next = await launch();
  initial.startProcess.mock.calls[0]![1]("previous\n");
  expect(sessions.logs.read(p.key).output).toEqual(["visible"]);
  next.finished.resolve({ status: "exited", exitCode: 1 });
  await next.handle.done;
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  expect(sessions.keys()).toEqual([p.key]);
  expect(sessions.follow(p.key, next.handle.sessionId)).toBe(false);
  const old = await launch();
  const closing = sessions.close();
  expect(sessions.logs.read(p.key)).toEqual({ events: [] });
  expect(sessions.keys()).toEqual([]);
  await launch();
  await closing;
  old.startProcess.mock.calls[0]![1]("old host");
  expect(sessions.logs.read(p.key).output).toEqual(["visible"]);
  expect(sessions.logs.read(p.key).events).toHaveLength(2);
  host.terminals.at(-1)!.close();
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  await sessions.close();
});

it("drops application output on session loss while preserving a diagnostic lifecycle event", async () => {
  const p = delivery();
  const peer = clientFixture();
  const sessions = new ProjectSessions(vi.fn());
  await sessions.launch(peer.client, p.key, "sample", processRequest(p, "run"), new AbortController().signal);
  expect(sessions.follow(p.key, peer.handle.sessionId)).toBe(true);
  peer.startProcess.mock.calls[0]![1]("before loss");
  peer.finished.resolve({ status: "lost", error: "private details" });
  await peer.handle.done;
  expect(sessions.logs.read(p.key).output).toBeUndefined();
  expect(sessions.logs.read(p.key).events.at(-1)).toContain("Application lost");
  expect(JSON.stringify(sessions.logs.read(p.key))).not.toMatch(/before loss|private/);
  await sessions.close();
});

it("validates native debugger types, symbol prefixes and application identity separately from pdb", () => {
  const python = delivery({ terminal: false }, { terminal: false, type: "debugpy" });
  expect(processControls(python).nativeBlocked).toBeUndefined();
  expect(processControls(python).debugBlocked).toBeTruthy();
  const binary = { type: "binary", entry: "bin/worker" };
  expect(
    processRequest(delivery(binary, { type: "lldb", sourceMap: { buildRoot: "/src/worker" } }), "native")
      .runtime,
  ).toMatchObject(binary);
  for (const invalid of [
    delivery({}, { mode: "attach" }),
    delivery({}, { type: "lldb" }),
    delivery(binary, { type: "debugpy" }),
    delivery(binary, { sourceMap: { buildRoot: "/build/../other" } }),
    delivery(binary, { sourceMap: { unknown: "/other" } }),
    delivery({ env: { DEBUGPY_LOG_DIR: "/tmp" } }),
    delivery({ type: "ros2" }),
  ])
    expect(processControls(invalid).nativeBlocked).toBeTruthy();
});
