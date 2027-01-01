import { expect, it, vi } from "vitest";
import type { Pseudoterminal } from "vscode";
import type { SSHConnection, RemoteProcess, RemoteProcessExit } from "@jetanvil/controller";
import type { ProjectDelivery } from "../src/project-delivery.ts";
import { parseMessage } from "../src/bridge.ts";
import {
  binaryFileRequest,
  checkBinary,
  processControls,
  processRequest,
  waitingProblem,
} from "../src/process-request.ts";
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
    showInformationMessage: vi.fn(),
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

it("only hands a dashboard request to the matching live Run session", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const { client, handle } = clientFixture();
  handle.dashboard = vi.fn();
  const signal = new AbortController().signal;
  await sessions.launch(client, p.key, "shared", processRequest(p, "run"), signal);
  const { sessionId, pid } = handle;
  expect(sessions.dashboard(p.key, sessionId, pid)).toBe(handle.dashboard);
  expect(sessions.dashboard(p.key + "2", sessionId, pid)).toBeUndefined();
  expect(sessions.dashboard(p.key, "old", pid)).toBeUndefined();
  expect(sessions.dashboard(p.key, sessionId, pid + 1)).toBeUndefined();
  await sessions.get(p.key, "app")!.stop();
  expect(sessions.dashboard(p.key, sessionId, pid)).toBeUndefined();
  await sessions.close();
});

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
  host.choose.mockImplementationOnce((items) => items[0]).mockResolvedValueOnce("Close Shell");
  await sessions.manage();
  expect(shell.handle.stop).toHaveBeenCalledTimes(1);
  await sessions.close();
  expect(sessions.get(p.key, "shell")).toBeUndefined();
});

it("scopes actions to a single connection, launch and lane even when all remote IDs are reused", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const first = clientFixture();
  const second = clientFixture();
  const shell = clientFixture();
  const signal = new AbortController().signal;
  const request = processRequest(p, "run");
  await sessions.launch(first.client, p.key, "shared", request, signal);
  await sessions.launch(shell.client, p.key, "shared", processRequest(p, "shell"), signal);
  const [app, bash] = sessions.list();
  expect(app).toMatchObject({ key: p.key, label: "shared", lane: "app", view: { status: "running" } });
  expect(bash).toMatchObject({ key: p.key, lane: "shell" });
  expect(sessions.show(app!)).toBe(true);
  expect(sessions.show({ ...app!, key: projectId + "/release" })).toBe(false);
  expect(await sessions.stop({ ...app!, lane: "shell" })).toBeUndefined();
  expect((await sessions.stop(app!))?.status).toBe("stopped");
  expect(app!.view.status).toBe("running");
  expect(sessions.list()).toEqual([bash]);
  expect(shell.handle.stop).not.toHaveBeenCalled();
  await sessions.launch(second.client, p.key, "shared", request, signal);
  const replacement = sessions.list().find((row) => row.lane === "app")!;
  expect(app!.view).toEqual(replacement.view);
  expect(app!.token).not.toBe(replacement.token);
  expect(sessions.revalidate(app!)).toBe(false);
  expect(sessions.show(app!)).toBe(false);
  expect(await sessions.stop(app!)).toBeUndefined();
  expect(second.handle.stop).not.toHaveBeenCalled();
  const closing = sessions.close();
  expect(sessions.revalidate(replacement)).toBe(false);
  expect(sessions.list()).toEqual([]);
  await closing;
});

it("filters the session picker by lane and rejects stale picks and stop actions", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const first = clientFixture();
  const other = clientFixture();
  const shell = clientFixture();
  const signal = new AbortController().signal;
  const request = processRequest(p, "run");
  await sessions.launch(first.client, p.key, "shared", request, signal);
  await sessions.launch(shell.client, p.key, "shared", processRequest(p, "shell"), signal);
  await sessions.launch(
    other.client,
    projectId + "/release",
    "shared",
    { ...request, environment: "release" },
    signal,
  );
  host.choose.mockImplementationOnce((items, options) => {
    expect(items).toHaveLength(2);
    expect(options.title).toContain("orin-lab");
    expect(items[0].description).toContain("App · running · PID 17");
    expect(items[1].detail).toContain("release · Release " + request.releaseId);
    return items[1];
  });
  const selected = await sessions.pick("app", "orin-lab");
  expect(selected?.key).toBe(projectId + "/release");
  host.choose.mockImplementationOnce(async (items) => {
    expect(items).toHaveLength(1);
    expect(items[0].description).toContain("Shell");
    await sessions.stop(items[0].session);
    return items[0];
  });
  expect(await sessions.pick("shell")).toBeUndefined();
  const next = clientFixture();
  host.choose
    .mockImplementationOnce((items) => items[0])
    .mockImplementationOnce(async (options) => {
      expect(options).toEqual(["Show Terminal", "Stop Application"]);
      first.finished.resolve({ status: "exited", exitCode: 0 });
      await first.handle.done;
      await sessions.launch(next.client, p.key, "shared", request, signal);
      return "Stop Application";
    });
  await sessions.manage("orin-lab");
  expect(next.handle.stop).not.toHaveBeenCalled();
  expect(other.handle.stop).not.toHaveBeenCalled();
  await sessions.close();
});

it("keeps a lost stop acknowledgement visible but read-only and prevents duplicate stops", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const peer = clientFixture();
  vi.mocked(peer.handle.stop).mockImplementationOnce(() => peer.finished.promise);
  await sessions.launch(peer.client, p.key, "shared", processRequest(p, "run"), new AbortController().signal);
  const ref = sessions.list()[0]!;
  const pending = sessions.stop(ref);
  expect(sessions.list()[0]?.view.status).toBe("stopping");
  expect(await sessions.stop(ref)).toBeUndefined();
  peer.finished.resolve({ status: "lost", error: "stop acknowledgement lost" });
  expect((await pending)?.status).toBe("lost");
  expect(sessions.list()[0]?.view.status).toBe("lost");
  expect(sessions.revalidate(ref)).toBe(false);
  expect(sessions.show(ref)).toBe(false);
  expect(await sessions.stop(ref)).toBeUndefined();
  expect(await sessions.pick("app")).toBeUndefined();
  expect(peer.handle.stop).toHaveBeenCalledTimes(1);
  await sessions.close();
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

it("keeps argument values in the extension host and shows them without secrets in the terminal", async () => {
  const p = delivery();
  const sessions = new ProjectSessions(vi.fn());
  const { client } = clientFixture();
  const launch = { args: ["--source", "night.mp4", "--token", "abc123"], source: "own" as const };
  const request = processRequest(p, "run", undefined, launch.args);
  expect(request.runtime?.args).toEqual(launch.args);
  const { signal } = new AbortController();
  host.output.mockClear();
  await sessions.launch(client, p.key, "metrics", request, signal, undefined, undefined, launch);
  const app = sessions.get(p.key, "app")!;
  expect(app.view.launch).toEqual({ source: "own" });
  expect(sessions.list()[0]!.launch).toEqual(launch);
  host.terminals.at(-1)!.open(undefined);
  const shown = host.output.mock.calls.map(([text]) => text).join("");
  expect(shown).toContain("[JetAnvil] src/main.py --source night.mp4 --token •••");
  expect(shown).not.toContain("abc123");
  // The page and other extensions learn which arguments run, never their values.
  const state = sessions.decorate({ members: [] } as unknown as FoundationView, p);
  expect(state.process.app?.launch).toEqual({ source: "own" });
  expect(JSON.stringify(state)).not.toMatch(/night\.mp4|abc123/);
  // A preset saved meanwhile gives the running program its new name.
  sessions.describe(app, { args: launch.args, source: "preset", preset: "night" });
  expect(sessions.list()[0]!.view.launch).toEqual({ source: "preset", preset: "night" });
  await sessions.close();
});

it("tells a failure right after the start from a program that ran", async () => {
  const p = delivery();
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const ended = vi.fn();
  const run = async (
    after: number,
    exit: RemoteProcessExit,
    output = "",
    mode: "run" | "debug" | "shell" = "run",
    typed?: string,
  ) => {
    const sessions = new ProjectSessions(vi.fn(), undefined, undefined, ended);
    const { client, finished, startProcess } = clientFixture();
    now.mockReturnValue(1000);
    await sessions.launch(client, p.key, "metrics", processRequest(p, mode), new AbortController().signal);
    startProcess.mock.calls[0]![1](output);
    if (typed) host.terminals.at(-1)!.handleInput!(typed);
    now.mockReturnValue(1000 + after);
    finished.resolve(exit);
    const { view } = sessions.get(p.key, mode === "shell" ? "shell" : "app")!;
    await vi.waitFor(() => expect(view.status).toBe(exit.status));
    return view.failed;
  };
  const error = "\r\n\x1b[31mTraceback\x1b[0m\r\nAttributeError: sorce\r\n";
  expect(await run(400, { status: "exited", exitCode: 1 }, error)).toEqual({ seconds: 0.4 });
  expect(ended).toHaveBeenLastCalledWith({
    key: p.key,
    seconds: 0.4,
    output: "early output\r\nTraceback\r\nAttributeError: sorce\r\n",
  });
  // A finished script, a later crash and a stopped program are no failed start.
  expect(await run(400, { status: "exited", exitCode: 0 })).toBeUndefined();
  expect(await run(6000, { status: "exited", exitCode: 1 })).toBeUndefined();
  expect(await run(400, { status: "stopped" })).toBeUndefined();
  expect(ended).toHaveBeenCalledTimes(4);
  // A lost connection says nothing about the program, and neither does a user who presses Ctrl+C.
  expect(await run(400, { status: "lost" })).toBeUndefined();
  expect(ended).toHaveBeenCalledTimes(4);
  expect(await run(400, { status: "exited", exitCode: 130 }, "", "run", "\x03")).toBeUndefined();
  expect(ended).toHaveBeenCalledTimes(5);
  // Leaving a shell or a terminal debugger is no failure of the program either.
  for (const mode of ["shell", "debug"] as const)
    expect(await run(400, { status: "exited", exitCode: 1 }, "", mode)).toBeUndefined();
  expect(ended).toHaveBeenCalledTimes(5);
  now.mockRestore();
});

it("checks waiting files before a start would deploy them", () => {
  const p = delivery();
  const plan = { ...p.release!, current: false };
  const pending = { ...p, release: undefined, pending: plan } as unknown as ProjectDelivery;
  expect(processControls(pending)).toMatchObject({
    blocked: expect.stringContaining("Preview changes"),
    waiting: { blocked: undefined, debugBlocked: undefined, nativeBlocked: undefined },
  });
  expect(waitingProblem(pending, "run", ["x".repeat(5000)])).toBeTruthy();
  const missing = {
    ...pending,
    settings: { runtime: { type: "python", entry: "gone.py" } },
  } as ProjectDelivery;
  expect(processControls(missing).waiting?.blocked).toMatch(/runtime\.entry/);
  expect(processControls(pending, "Save first").waiting?.blocked).toBe("Save first");
  expect(waitingProblem(p, "run")).toBe("Preview changes first.");
});

it("checks only approved binary launches, including native debugging and service-only file deployments", async () => {
  const probe = vi.fn().mockResolvedValue("Missing libraries · libja.so.1.");
  const client = { checkLibraries: probe } as unknown as SSHConnection;
  const signal = new AbortController().signal;
  const runtime = { type: "binary", entry: "bin/worker" };
  const request = processRequest(delivery(runtime), "native");
  expect(binaryFileRequest(delivery({ ...runtime, terminal: false }))).toEqual(request);
  expect(binaryFileRequest(delivery())).toBeUndefined();
  await checkBinary(client, processRequest(delivery(), "run"), signal);
  await checkBinary(client, processRequest(delivery(runtime), "shell"), signal);
  expect(probe).not.toHaveBeenCalled();
  await expect(checkBinary(client, request, signal)).rejects.toThrow("libja.so.1");
  expect(probe).toHaveBeenCalledExactlyOnceWith(request, "launch", signal);
});
