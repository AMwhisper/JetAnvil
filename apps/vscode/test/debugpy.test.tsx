import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { DebugpyStatus, RemoteProcessRequest } from "@jetanvil/controller";
import { DebugpySetup } from "../src/debugpy.ts";
import { parseMessage } from "../src/bridge.ts";
import type { DebugpyView, ViewState } from "../src/protocol.ts";
import { ProjectProcesses } from "../webview-ui/project-process.tsx";

const request: RemoteProcessRequest = {
  mode: "run",
  projectId: "12fe3b33-24ed-4214-b7b4-dbd4bca05ba9",
  environment: "dev",
  directory: "app",
  releaseId: "a".repeat(64),
  rows: 24,
  cols: 80,
  runtime: { type: "python", entry: "main.py", args: [], env: {} },
};
const client = () => ({
  inspectDebugpy: vi.fn().mockResolvedValue({ status: "missing", provider: null }),
  installDebugpy: vi.fn().mockResolvedValue({ status: "ready", provider: "private" }),
});
function render(debugpy: DebugpyView, verified = true) {
  const state = {
    project: "comm-replay",
    environment: "default",
    discovery: { allowed: true },
    ssh: { connected: true, host: "edge" },
    foundation: {
      delivery: { plan: verified ? { current: true, previous: request.releaseId, needed: [] } : undefined },
    },
  } as unknown as ViewState;
  return renderToStaticMarkup(
    <ProjectProcesses
      state={state}
      process={{ entry: "main.py", type: "python", debugpy }}
      send={() => {}}
    />,
  );
}

it("names the running release by its number and keeps the full ID one click away", () => {
  const releaseId = request.releaseId;
  const row = { active: true, history: { releases: [{ releaseId, number: 7 }] } };
  const app = { mode: "run", status: "running", pid: 41, releaseId, sessionId: "session" };
  const page = (explorer?: object) =>
    renderToStaticMarkup(
      <ProjectProcesses
        state={
          {
            discovery: { allowed: true },
            ssh: { connected: true, host: "edge" },
            foundation: { explorer },
          } as unknown as ViewState
        }
        process={{ entry: "main.py", type: "python", app } as never}
        send={() => {}}
      />,
    );
  expect(page({ rows: [row] })).toMatch(/Release <code>#007<\/code>/);
  expect(page({ rows: [row] })).toContain(`<code>${releaseId}</code>`);
  expect(page()).toContain(`Release <code>${releaseId.slice(0, 12)}</code>`);
});

it("reports when no check uses the project any more, a superseded one included", async () => {
  const tool = new DebugpySetup(),
    a = client(),
    b = client();
  const slow = Promise.withResolvers<DebugpyStatus>();
  a.inspectDebugpy.mockReturnValue(slow.promise);
  let idle = false;
  const pending = tool.update(a, request, () => {});
  await tool.update(b, request, () => {});
  tool.clear();
  void tool.idle.then(() => (idle = true));
  await new Promise((done) => setTimeout(done));
  expect(idle).toBe(false);
  slow.reject(new Error("Canceled"));
  await pending;
  // Nothing of a finished check may stay behind, or every check would keep all the earlier ones in memory.
  expect(await tool.idle).toBeUndefined();
  expect(idle).toBe(true);
});

it("inspects without installing and drops late results from superseded sessions", async () => {
  const tool = new DebugpySetup(),
    a = client(),
    b = client(),
    notify = vi.fn();
  const stale = Promise.withResolvers<DebugpyStatus>();
  a.inspectDebugpy.mockReturnValue(stale.promise);
  const pending = tool.update(a, request, notify);
  expect(tool.view(a, request)?.status).toBe("checking");
  await tool.update(b, request, notify);
  expect(a.inspectDebugpy.mock.calls[0]![1].aborted).toBe(true);
  stale.resolve({ status: "ready", provider: "interpreter" });
  await pending;
  expect(tool.view(a, request)).toBeUndefined();
  expect(tool.view(b, request)?.status).toBe("missing");
  expect(tool.view(b, { ...request, releaseId: "b".repeat(64) })).toBeUndefined();
  expect(
    tool.view(b, {
      ...request,
      pythonEnvironment: { mode: "isolated", source: "pypi", requirements: ["six"] },
    }),
  ).toBeUndefined();
  expect(a.installDebugpy).not.toHaveBeenCalled();
  expect(b.installDebugpy).not.toHaveBeenCalled();
});

it("installs only from the host-selected source, surfaces a failed attempt and permits retry", async () => {
  const tool = new DebugpySetup(),
    remote = client();
  remote.installDebugpy.mockRejectedValueOnce(Error("Invalid offline wheel"));
  const signal = new AbortController().signal;
  await tool.update(remote, request, vi.fn(), { source: "wheelhouse", signal });
  expect(tool.view(remote, request)).toMatchObject({ status: "error", retryInstall: true });
  expect(render(tool.view(remote, request)!)).toContain("Invalid offline wheel");
  await tool.update(remote, request, vi.fn(), { source: "pypi", signal });
  expect(remote.installDebugpy.mock.calls.map((call) => call[1])).toEqual(["wheelhouse", "pypi"]);
  expect(tool.view(remote, request)).toEqual({ status: "ready", provider: "private" });
  tool.clear();
  expect(tool.view(remote, request)).toBeUndefined();
});

it("keeps Start, pdb and Bash independent of the native adapter", () => {
  const html = render({ status: "missing", provider: null });
  expect(html).toContain(">Install debugpy</button>");
  expect(html).toContain('disabled="">Debug in VS Code</button>');
  expect(html).toContain('class="secondary start">');
  for (const action of ["Debug with pdb", "Open project shell"])
    expect(html).toContain('class="secondary">' + action + "</button>");
  expect(render({ status: "damaged", provider: null })).toContain("Reinstall debugpy");
  expect(render({ status: "ready", provider: "private" })).toContain(
    'class="secondary">Debug in VS Code</button>',
  );
  const unchecked = render({ status: "missing", provider: null }, false);
  expect(unchecked).not.toContain("Install debugpy");
  expect(unchecked).toContain("Preview changes");
});

it("ignores page-supplied package sources, paths and installation approval", () => {
  expect(
    parseMessage(
      {
        type: "explorer",
        action: "installDebugpy",
        key: request.projectId + "/dev",
        source: "pypi",
        path: "/tmp",
        confirmed: true,
        revision: 5,
      },
      5,
    ),
  ).toEqual({ type: "explorer", action: "installDebugpy", key: request.projectId + "/dev" });
});

it("cancels a foreground probe and does not turn a failed check into installation", async () => {
  const tool = new DebugpySetup(),
    remote = client(),
    abort = new AbortController();
  const pending = Promise.withResolvers<DebugpyStatus>();
  remote.inspectDebugpy.mockReturnValueOnce(pending.promise);
  const job = tool.update(remote, request, vi.fn(), { signal: abort.signal });
  abort.abort();
  expect(remote.inspectDebugpy.mock.calls[0]![1].aborted).toBe(true);
  pending.resolve({ status: "ready", provider: "private" });
  expect(await job).toBeUndefined();
  expect(tool.view(remote, request)?.status).toBe("error");
  expect(render(tool.view(remote, request)!)).not.toContain("Install debugpy");
  expect(remote.installDebugpy).not.toHaveBeenCalled();
});

it("does not inspect shells or non-Python applications", async () => {
  const tool = new DebugpySetup(),
    remote = client();
  await tool.update(remote, { ...request, mode: "shell", runtime: undefined }, vi.fn());
  await tool.update(remote, { ...request, runtime: { ...request.runtime!, type: "binary" } }, vi.fn());
  expect(remote.inspectDebugpy).not.toHaveBeenCalled();
});
