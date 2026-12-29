import { expect, it, vi } from "vitest";
import { DebugProtocol } from "../src/debug-protocol.ts";

function fixture(adapter: "debugpy" | "lldb" = "debugpy") {
  const send = vi.fn(),
    emit = vi.fn();
  const root = "/home/device/release with spaces/files";
  const python = "/opt/project env/bin/python";
  const protocol = new DebugProtocol(
    { root, python, adapter },
    {
      type: adapter === "debugpy" ? "python" : "binary",
      entry: "bin/main",
      cwd: "bin",
      args: ["argument with spaces", "$HOME"],
      env: { PRIVATE: "unshared" },
    },
    {
      root: "/projects/one",
      compiledSourceRoot: "/tmp/build/source",
      files: [{ source: "src/main", path: "bin/main" }],
    },
    send,
    emit,
  );
  let seq = 0;
  const request = (command: string, args: object = {}) =>
    protocol.request({ seq: ++seq, type: "request", command, arguments: args });
  request("initialize", { supportsRunInTerminalRequest: true });
  request("launch", { program: "unauthorized", cwd: "/tmp", initCommands: ["other"], env: { X: "y" } });
  return { protocol, request, send, emit, root, python };
}

it("derives the sole launch from the pinned release and rejects reverse execution", () => {
  const { request, send, root, python, protocol, emit } = fixture();
  expect(send.mock.calls[0]![0].arguments).toMatchObject({ supportsRunInTerminalRequest: false });
  const args = send.mock.calls[1]![0].arguments;
  expect(args).toMatchObject({
    program: root + "/bin/main",
    cwd: root + "/bin",
    python: [python],
    args: ["argument with spaces", "$HOME"],
    console: "internalConsole",
    subProcess: false,
  });
  expect(args).not.toHaveProperty("initCommands");
  expect(args).not.toHaveProperty("env");
  for (const name of ["launch", "attach", "restart", "runInTerminal", "customLLDBCommand"]) {
    request(name);
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ success: false, command: name }));
  }
  expect(send).toHaveBeenCalledTimes(2);
  emit.mockClear();
  protocol.receive({ seq: 25, type: "request", command: "runInTerminal", arguments: { args: ["other"] } });
  expect(emit).not.toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ request_seq: 25, success: false }));
});

it.each(["debugpy", "lldb"] as const)(
  "maps %s breakpoints and stack frames only for this member",
  (adapter) => {
    const { request, protocol, send, emit, root } = fixture(adapter);
    const path = adapter === "debugpy" ? root + "/bin/main" : "/tmp/build/source/src/main";
    const breakpoints = [{ line: 5, condition: "i > 1" }];
    request("setBreakpoints", { source: { path: "/projects/two/src/main" }, breakpoints });
    expect(send).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[0]![0].body.breakpoints).toMatchObject([{ verified: false }]);
    request("setBreakpoints", {
      source: { path: "/projects/one/src/main", sourceReference: 123 },
      breakpoints,
    });
    expect(send.mock.calls[2]![0].arguments).toEqual({ source: { path, name: "main" }, breakpoints });
    protocol.receive({
      type: "response",
      command: "stackTrace",
      body: {
        stackFrames: [
          { source: { path, sourceReference: 5 } },
          { source: { path: "/projects/two/src/main", adapterData: {} } },
        ],
      },
    });
    expect(emit.mock.calls[1]![0].body.stackFrames).toEqual([
      { source: { path: "/projects/one/src/main" } },
      { source: {} },
    ]);
    protocol.receive({ type: "event", event: "breakpoint", body: { breakpoint: { source: { path } } } });
    expect(emit.mock.calls[2]![0].body.breakpoint.source.path).toBe("/projects/one/src/main");
    for (const name of [
      "scopes",
      "variables",
      "next",
      "stepIn",
      "stepOut",
      "continue",
      "pause",
      "evaluate",
    ]) {
      request(name, { threadId: 12 });
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({ command: name, arguments: { threadId: 12 } }),
      );
    }
  },
);
