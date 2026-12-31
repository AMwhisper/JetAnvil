import { beforeEach, expect, it, vi } from "vitest";
import type { Memento } from "vscode";
import { renderToStaticMarkup } from "react-dom/server";
import { parseProjectV2 } from "@jetanvil/core";
import { LocalPortBusy } from "@jetanvil/controller";
import type { ExplorerRow, ExplorerView } from "../src/protocol.ts";
import { parseMessage } from "../src/bridge.ts";
import { bindApp, localAddress } from "../src/web-policy.ts";
import { sameAddress, WebApplications } from "../src/web-apps.ts";
import { WebApplications as WebSection, Headless } from "../webview-ui/web-apps.tsx";
import type { RemoteSession } from "../src/remote.ts";

const host = vi.hoisted(() => ({
  remote: undefined as string | undefined,
  kind: 1,
  pick: vi.fn(),
  warning: vi.fn(),
  external: vi.fn(),
  resolve: vi.fn(),
  open: vi.fn(),
  copy: vi.fn(),
  commands: vi.fn(),
}));
vi.mock("vscode", () => ({
  workspace: { isTrusted: true },
  window: { showWarningMessage: host.warning, showQuickPick: host.pick },
  commands: { executeCommand: host.open, getCommands: host.commands },
  UIKind: { Desktop: 1, Web: 2 },
  env: {
    get remoteName() {
      return host.remote;
    },
    get uiKind() {
      return host.kind;
    },
    openExternal: host.external,
    asExternalUri: host.resolve,
    clipboard: { writeText: host.copy },
  },
  ViewColumn: { Beside: 2 },
  Uri: { parse: (s: string) => s },
}));

const uuid = "0194c12a-2d17-4c88-b827-93a0c93bb840",
  key = uuid + "/dev";
const request = {
  type: "webApp" as const,
  action: "start" as const,
  key,
  id: "monitor",
};
function setup(path = "/video", open: "manual" | "browser" | "vscode" = "manual", protocol = "http") {
  const config = parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id: uuid, name: "Replay" },
      environment: "dev",
      web: {
        apps: {
          monitor: {
            port: 5000,
            path,
            open,
            protocol,
            readiness: "http",
            forward: "onRun",
            routes: { stats: "/stats" },
          },
          other: { port: 6000 },
        },
      },
    }),
  );
  const storage = new Map<string, unknown>();
  const store = {
    keys: () => [...storage.keys()],
    get: (key: string) => storage.get(key),
    update: async (key: string, v: unknown) => {
      storage.set(key, v);
    },
  } as Memento;
  const probe = vi.fn().mockResolvedValue({
    status: "verified",
    pid: 451,
    httpStatus: 200,
    wildcard: false,
  });
  const port = { localPort: 15000, remotePort: 5000, connections: 0 };
  const forward = new AbortController();
  const forwards = {
    ports: [] as (typeof port)[],
    lifetime: (local: number, remote: number) =>
      local === port.localPort && remote === port.remotePort ? forward.signal : undefined,
    startAvailable: vi.fn(async () => {
      forwards.ports.push(port);
      return port;
    }),
    start: vi.fn(async () => {
      forwards.ports.push(port);
      return port;
    }),
    stop: vi.fn(async (n: number) => {
      forwards.ports = forwards.ports.filter((x) => x.localPort !== n);
      return true;
    }),
  };
  const remote = {
    forwards,
    client: { probeWebApp: probe },
    checkpointScope: "host",
    label: "jetson",
  };
  const row: ExplorerRow = {
    key,
    name: "Replay",
    active: true,
    member: true,
    environment: "dev",
    projectId: uuid,
    app: {
      pid: 451,
      mode: "run",
      status: "running",
      releaseId: "a",
      sessionId: "s1",
    },
  };
  const refresh = () => manager.decorate({ rows: [row] } as ExplorerView);
  const dashboard = vi.fn();
  const lookup = vi.fn(() => dashboard);
  const manager = new WebApplications(remote as unknown as RemoteSession, store, refresh, lookup);
  manager.configure(config, "dev", "/src/jetanvil.yaml");
  refresh();
  return {
    manager,
    storage,
    row,
    forwards,
    forward,
    dashboard,
    lookup,
    probe,
    refresh,
    remote,
    start: () => manager.launched(key, "s1", manager.onRun(key)),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  host.remote = undefined;
  host.kind = 1;
  host.pick.mockImplementation(async (list) => list[0]);
  host.resolve.mockResolvedValue({
    scheme: "https",
    toString: () => "https://forward.test/workspace",
  });
  host.external.mockResolvedValue(true);
  host.commands.mockResolvedValue([]);
});

it("only accepts revision-bound host lookups, ignores supplied URLs and PIDs", () => {
  expect(parseMessage({ ...request, revision: 1, url: "file:///etc", pid: 2, port: 42 }, 1)).toEqual(request);
  for (const invalid of [
    { revision: 2 },
    { action: "openUri" },
    { id: "__proto__" },
    { key: "x" },
    { id: "monitor/alias" },
  ])
    expect(parseMessage({ ...request, revision: 1, ...invalid }, 1)).toBeUndefined();
});
it("allocates on approved launch, reuses for declared routes and tears down at exit", async () => {
  const { manager, start, forwards, row, refresh, storage } = setup();
  const approved = manager.onRun(key);
  expect(approved.map((x) => x.id)).toEqual(["monitor"]);
  expect(localAddress(approved[0]!, 15001, "stats")).toBe("http://127.0.0.1:15001/stats");
  expect(() => localAddress(approved[0]!, 15001, "constructor")).toThrow();
  await manager.launched(key, "expired", approved);
  expect(forwards.ports).toHaveLength(0);
  await start();
  expect(forwards.ports).toHaveLength(1);
  expect([...storage.values()]).toEqual([15000]);
  host.pick.mockImplementationOnce(async (list) => list[1]);
  await manager.execute({ ...request, action: "browser" });
  expect(host.external).toHaveBeenCalledWith("http://127.0.0.1:15000/stats");
  expect(host.resolve).not.toHaveBeenCalled();
  await manager.execute({ ...request, action: "copy" });
  expect(host.copy).toHaveBeenCalledWith("https://forward.test/workspace");
  await manager.execute({ ...request, action: "vscode" });
  expect(host.open).toHaveBeenCalledWith(
    "simpleBrowser.api.open",
    expect.objectContaining({ scheme: "https" }),
    expect.any(Object),
  );
  expect(host.resolve).toHaveBeenCalledTimes(2);
  expect(forwards.startAvailable).toHaveBeenCalledTimes(1);
  row.active = false;
  refresh();
  expect(forwards.stop).not.toHaveBeenCalled();
  row.app!.status = "exited";
  refresh();
  expect(forwards.stop).toHaveBeenCalledWith(15000);
  // The same synchronous render must publish an empty port list.
  expect(forwards.ports).toEqual([]);
  expect(row.webApps?.[0]?.local).toBeUndefined();
  expect(row.webApps?.[0]?.preferred).toBe(15000);
});
const main = "http://127.0.0.1:15000/";
const grant = { session: "a".repeat(32), ticket: "e".repeat(64) };
const address = main + "#ja-v1-" + grant.session + "-" + grant.ticket;
const browser = { ...request, action: "browser" as const };
it("grants only the explicit browser main page and never copies or displays the ticket", async () => {
  const { start, manager, row, storage, lookup, dashboard, probe, refresh } = setup("/", "browser");
  probe.mockResolvedValue({ status: "verified", pid: 657, wildcard: false });
  dashboard.mockResolvedValue(grant);
  await start();
  expect(host.external).toHaveBeenCalledWith(main);
  await manager.open(key, request.id);
  expect(await manager.execute({ ...request, action: "copy" })).toBe(true);
  await manager.execute({ ...request, action: "check" });
  host.pick.mockImplementationOnce(async (list) => list[1]);
  await manager.execute(browser);
  expect(host.external).toHaveBeenLastCalledWith(main + "stats");
  expect(dashboard).not.toHaveBeenCalled();
  await manager.execute(browser);
  expect(lookup).toHaveBeenCalledWith(key, "s1", 451);
  expect(dashboard).toHaveBeenCalledWith(5000, 657);
  expect(host.external).toHaveBeenLastCalledWith(address);
  const displayed = [
    row,
    [...storage],
    host.warning.mock.calls,
    host.resolve.mock.calls,
    host.copy.mock.calls,
    host.open.mock.calls,
  ];
  expect(JSON.stringify(displayed)).not.toContain(grant.ticket);
  row.active = false;
  refresh();
  expect(dashboard).toHaveBeenCalledTimes(1);
});

it.each(["ordinary Web", "debug", "wildcard", "https", "subpath", "unmanaged", "remote SSH", "web host"])(
  "keeps a %s browser URL free of credentials",
  async (kind) => {
    const { manager, row, dashboard, probe, refresh } = setup(
      kind === "subpath" ? "/video" : "/",
      "manual",
      kind === "https" ? "https" : "http",
    );
    dashboard.mockResolvedValue(kind === "ordinary Web" ? undefined : grant);
    if (kind === "remote SSH") host.remote = "ssh-remote";
    if (kind === "web host") host.kind = 2;
    if (kind === "debug") row.app!.mode = "debug";
    if (kind === "wildcard") probe.mockResolvedValue({ status: "verified", pid: 657, wildcard: true });
    if (kind === "unmanaged") {
      row.app = undefined;
      probe.mockResolvedValue({ status: "unverified", wildcard: false });
      host.warning.mockResolvedValueOnce("Continue");
    }
    refresh();
    await manager.execute(browser);
    expect(dashboard).toHaveBeenCalledTimes(kind === "ordinary Web" ? 1 : 0);
    expect(host.external).toHaveBeenCalledWith(
      (kind === "https" ? main.replace("http:", "https:") : main) + (kind === "subpath" ? "video" : ""),
    );
  },
);

it.each(["cancel", "browser error"])(
  "revokes an unredeemed ticket on %s and hides the address",
  async (fault) => {
    const { start, manager, row, dashboard } = setup("/");
    dashboard.mockResolvedValue(grant);
    await start();
    if (fault === "cancel") host.external.mockResolvedValueOnce(false);
    else host.external.mockRejectedValueOnce(Error("open failed " + address));
    await manager.execute(browser);
    expect(host.external).toHaveBeenCalledWith(address);
    expect(dashboard).toHaveBeenLastCalledWith(5000, 451, grant.ticket);
    expect(row.webApps?.[0]?.error).toMatch(/Unable to open/);
    expect(JSON.stringify([host.warning.mock.calls, row])).not.toContain(grant.ticket);
  },
);

it("preserves the clicked session across active-project changes and reuses the clean editor address", async () => {
  const { start, manager, row, dashboard, refresh } = setup("/", "vscode");
  host.resolve.mockResolvedValue({ scheme: "http", toString: () => main });
  const integrated = "workbench.action.browser.open";
  host.commands.mockResolvedValue([integrated]);
  await start();
  expect(dashboard).not.toHaveBeenCalled();
  expect(host.open).toHaveBeenCalledWith(integrated, {
    url: main,
    reuseUrlFilter: main + "*",
    openToSide: true,
  });
  const pending = Promise.withResolvers<typeof grant>();
  const issuing = Promise.withResolvers<void>();
  dashboard.mockImplementationOnce(() => {
    issuing.resolve();
    return pending.promise;
  });
  const opening = manager.open(key, request.id);
  await issuing.promise;
  row.active = false;
  refresh();
  pending.resolve(grant);
  expect(await opening).toBe(true);
  expect(dashboard).toHaveBeenCalledTimes(1);
  expect(host.open).toHaveBeenLastCalledWith(integrated, {
    url: address,
    reuseUrlFilter: main + "*",
    openToSide: true,
  });
  expect(JSON.stringify(host.resolve.mock.calls)).not.toContain(grant.ticket);
  expect(host.external).not.toHaveBeenCalled();
});

it("uses the external browser for a signed dashboard if the editor only has an iframe", async () => {
  const { manager, dashboard } = setup("/");
  dashboard.mockResolvedValue(grant);
  host.resolve.mockResolvedValue({ scheme: "http", toString: () => main });
  await manager.open(key, request.id);
  expect(host.external).toHaveBeenCalledWith(address);
  expect(host.open).not.toHaveBeenCalled();
});

it("cancels a failed integrated browser open without exposing the ticket", async () => {
  const { manager, dashboard, row } = setup("/");
  dashboard.mockResolvedValueOnce(grant).mockResolvedValue(undefined);
  host.commands.mockResolvedValue(["workbench.action.browser.open"]);
  host.resolve.mockResolvedValue({ scheme: "http", toString: () => main });
  host.open.mockRejectedValueOnce(Error(address));
  await manager.open(key, request.id);
  expect(dashboard).toHaveBeenLastCalledWith(5000, 451, grant.ticket);
  expect(JSON.stringify([host.warning.mock.calls, row])).not.toContain(grant.ticket);
  expect(host.external).not.toHaveBeenCalled();
});

it.each(["stop", "replace", "forward", "reset"])(
  "revokes a late ticket on the original Run channel after %s",
  async (change) => {
    const { start, manager, row, dashboard, refresh, forward } = setup("/");
    const issuing = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<typeof grant>();
    dashboard
      .mockImplementationOnce(() => {
        issuing.resolve();
        return answer.promise;
      })
      .mockResolvedValue(undefined);
    await start();
    const action = manager.execute(browser);
    await issuing.promise;
    if (change === "stop") row.app!.status = "stopping";
    if (change === "replace") row.app!.sessionId = "s2";
    if (change === "forward") forward.abort();
    if (change === "reset") manager.reset();
    refresh();
    answer.resolve(grant);
    await action;
    expect(dashboard).toHaveBeenLastCalledWith(5000, 451, grant.ticket);
    expect(host.external).not.toHaveBeenCalled();
  },
);

it("keeps the integrated browser beside the source and reuses the tab of an open page", async () => {
  const { manager, start } = setup();
  await start();
  const browser = "workbench.action.browser.open";
  const url = "https://forward.test/workspace";
  host.commands.mockResolvedValue([browser]);
  expect(await manager.execute({ ...request, action: "vscode" })).toBe(true);
  expect(host.open).toHaveBeenLastCalledWith(browser, {
    url,
    reuseUrlFilter: url,
    openToSide: true,
  });
  expect(host.open).not.toHaveBeenCalledWith("simpleBrowser.api.open", expect.anything(), expect.anything());
  // The most common main page ends with a slash, which VS Code would not match with itself.
  expect(sameAddress("http://127.0.0.1:15000/")).toBe("http://127.0.0.1:15000/*");
  expect(sameAddress("http://127.0.0.1:15000/time")).toBe("http://127.0.0.1:15000/time");
});
it("invalidates a pending probe on session replacement and a pending picker on disconnect", async () => {
  const { start, manager, forwards, refresh, row, probe } = setup();
  const pending = Promise.withResolvers<unknown>();
  probe.mockReturnValueOnce(pending.promise);
  const opening = start();
  row.app!.sessionId = "another";
  refresh();
  pending.resolve({ status: "verified", pid: 451 });
  await opening;
  host.pick.mockImplementationOnce(async (items) => {
    manager.reset();
    return items[0];
  });
  await manager.execute(request);
  expect(forwards.startAvailable).not.toHaveBeenCalled();
});
it.each(["wrong-owner", "unverified"])("does not auto-forward a %s listener", async (status) => {
  const { probe, start, forwards, row } = setup();
  probe.mockResolvedValue({ status });
  await start();
  expect(forwards.ports).toHaveLength(0);
  expect(row.webApps?.[0]?.error).toBeTruthy();
});
it("retires an active forward if a manual check loses proof of ownership", async () => {
  const { start, manager, probe, forwards, row } = setup();
  await start();
  expect(forwards.ports).toHaveLength(1);
  probe.mockResolvedValue({ status: "unverified", wildcard: false });
  await manager.execute({ ...request, action: "check" });
  expect(forwards.ports).toEqual([]);
  expect(row.webApps?.[0]?.error).toMatch(/Cannot verify/);
  expect(host.external).not.toHaveBeenCalled();
});
it("requires explicit consent for an external service and never borrows a managed port", async () => {
  const { start, manager, refresh, probe, forwards, row } = setup();
  await start();
  row.app = undefined;
  refresh();
  expect(forwards.ports).toEqual([]);
  probe.mockResolvedValue({ status: "unverified", wildcard: false });
  await manager.execute(request);
  expect(forwards.ports).toEqual([]);
  expect(host.warning).toHaveBeenCalledWith(
    expect.stringContaining("Unverified"),
    expect.objectContaining({ modal: true }),
    "Continue",
  );
  host.warning.mockResolvedValueOnce("Continue");
  await manager.execute(request);
  expect(forwards.start).toHaveBeenCalledWith(15000, 5000);
  expect(forwards.ports).toHaveLength(1);
});
it("remembers the port across reconnects without reopening any connection", async () => {
  const { start, manager, forwards, refresh } = setup();
  await start();
  manager.reset();
  refresh();
  expect(forwards.ports).toHaveLength(0);
  await manager.execute(request);
  expect(forwards.start).toHaveBeenCalledWith(15000, 5000);
});
it("distinguishes a temporary conflict, a permanent change and cancel", async () => {
  const { forwards } = setup();
  forwards.start.mockRejectedValue(new LocalPortBusy("busy"));
  for (const choice of ["once", "save", undefined] as const) {
    const result = await bindApp(forwards, 5000, 15001, new Set([15002]), async () => choice);
    expect(result?.save).toBe(choice === undefined ? undefined : choice === "save");
  }
  expect(forwards.startAvailable).toHaveBeenCalledTimes(2);
  expect(forwards.startAvailable).toHaveBeenCalledWith(5000, new Set([15002, 15001]));
});
it("renders project-scoped actions and keeps display checks independent from service status", async () => {
  const { row, start } = setup();
  await start();
  const dom = renderToStaticMarkup(
    <>
      <WebSection row={row} disabled={false} send={vi.fn()} />
      <Headless
        disabled={false}
        send={vi.fn()}
        view={{
          result: {
            display: "disconnected",
            session: "unknown",
            virtualDisplay: false,
            userManager: false,
            ssh: true,
          },
        }}
      />
    </>,
  );
  for (const label of [
    "Open in VS Code",
    "Copy URL",
    "Open in Browser",
    "Stop forwarding",
    "Ready",
    "Forwarded on 15000",
    "Physical display · disconnected",
  ])
    expect(dom).toContain(label);
  expect(dom).not.toContain("<iframe");
});
