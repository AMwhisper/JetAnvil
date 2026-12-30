import { expect, it, vi } from "vitest";
import type { TerminalOptions } from "vscode";
import { LoginTerminal } from "../src/login-terminal.ts";
import { RemoteSession, profile } from "../src/remote.ts";

const host = vi.hoisted(() => ({
  trusted: false,
  shared: "",
  lost: (_message: string) => {},
  closed: vi.fn((_listener: (terminal: unknown) => void) => ({ dispose: vi.fn() })),
  create: vi.fn((_options: TerminalOptions) => ({ show: vi.fn(), dispose: vi.fn() })),
}));
vi.mock("vscode", () => ({
  TerminalLocation: { Panel: 1 },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
  },
  window: { createTerminal: host.create, onDidCloseTerminal: host.closed },
}));
vi.mock("@jetanvil/controller", async (load) => ({
  ...(await load<typeof import("@jetanvil/controller")>()),
  SSHConnection: class {
    connected = true;
    constructor(
      _dir: string,
      private readonly profile: object,
      lost: typeof host.lost,
    ) {
      host.lost = lost;
    }
    shareLogin() {
      host.shared = "/run/user/1000/jetanvil-a1/s";
    }
    get route() {
      return { ...this.profile, ...(host.shared && { controlPath: host.shared }) };
    }
    async connect() {}
    async discover() {
      return [];
    }
    async close() {}
  },
}));

it("binds the login to the trusted connected route and clears it on exit, connection loss and disconnect", async () => {
  const remote = new RemoteSession("/runner", vi.fn(), undefined, new LoginTerminal());
  const route = profile("dev@board:2222", "/private/config", { "dev@board:2222": "lift" });
  const signal = new AbortController().signal;
  await remote.connect(route, signal);
  remote.openTerminal();
  expect(host.create).not.toHaveBeenCalled();
  host.trusted = true;
  route.host = "other";
  remote.openTerminal();
  remote.openTerminal();
  expect(host.create).toHaveBeenCalledOnce();
  const [options] = host.create.mock.calls[0]!;
  expect(options).toMatchObject({
    isTransient: true,
    strictEnv: true,
    location: 1,
    cwd: "/",
    shellPath: "/usr/bin/ssh",
    name: "SSH · dev@board:2222",
  });
  const args = options.shellArgs!;
  // The terminal opens inside the login that the connection shares. OpenSSH uses the first value it reads.
  expect(args.slice(0, 5)).toEqual(["-tt", "-J", "lift", "-o", "ControlPath=" + host.shared]);
  expect(args).toContain("ControlMaster=no");
  expect(args).toContain("StrictHostKeyChecking=yes");
  expect(args.slice(-6)).toEqual(["-F", "/private/config", "-p", "2222", "--", "dev@board"]);
  const first = host.create.mock.results[0]!.value;
  expect(first.show).toHaveBeenCalledTimes(2);
  host.closed.mock.calls[0]![0](first);
  remote.openTerminal();
  expect(host.create).toHaveBeenCalledTimes(2);
  host.lost("Disconnected");
  expect(host.create.mock.results[1]!.value.dispose).toHaveBeenCalledOnce();
  remote.openTerminal();
  await remote.connect(route, signal);
  expect(host.create).toHaveBeenCalledTimes(2);
  remote.openTerminal();
  await remote.close();
  expect(host.create.mock.results[2]!.value.dispose).toHaveBeenCalledOnce();
});
