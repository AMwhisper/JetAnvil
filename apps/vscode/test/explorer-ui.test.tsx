import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ExplorerRow, ExplorerView, FoundationView, ViewState } from "../src/protocol.ts";
import { Workspace } from "../webview-ui/workspace.tsx";

const first: ExplorerRow = {
  projectId: "f448823b-3136-43d9-aeaa-c7460e23dd5d",
  key: "f448823b-3136-43d9-aeaa-c7460e23dd5d/dev",
  name: "Clock",
  alias: "clock",
  environment: "dev",
  active: true,
  member: true,
  directory: "apps/clock",
  target: "jetson-orin-nano-series · JetPack 6.2.1 · arm64",
  releaseId: "a".repeat(64),
  integrity: "verified",
  files: 3,
  bytes: 1432,
  checkedAt: "2026-04-16T12:05:32.000Z",
  app: { status: "running", mode: "run", pid: 145, releaseId: "a".repeat(64), sessionId: "4".repeat(32) },
};
const second: ExplorerRow = {
  projectId: "aaed31ef-6fb6-490a-8ee0-aa4d04859e99",
  key: "aaed31ef-6fb6-490a-8ee0-aa4d04859e99/dev",
  name: "Counter",
  environment: "dev",
  active: false,
  member: true,
  directory: "/srv/edge/counter",
  releaseId: "b".repeat(64),
  integrity: "verified",
  files: 1,
  bytes: 408,
  app: { status: "running", mode: "debug", pid: 246, releaseId: "c".repeat(64), sessionId: "5".repeat(32) },
  shell: { status: "running", mode: "shell", pid: 307, releaseId: "b".repeat(64), sessionId: "6".repeat(32) },
};
const explorer: ExplorerView = {
  rows: [first, second],
  selected: first.key,
  logKey: first.key,
  pinned: false,
  architecture: "amd64",
  events: ["2026-04-16T12:05:32.123Z · Verified aaaaaaaaaaaa · 3 files"],
};
const foundation: FoundationView = {
  workspace: "Time tools",
  profile: "development",
  profiles: ["development"],
  device: "lab-slot",
  projectId: first.projectId,
  members: [],
  bindings: [],
  pending: [],
  dependencies: [],
  isolation: [],
  adapters: [],
  lock: "Not created",
};
function render(patch: Partial<ExplorerView> = {}, state: Partial<ViewState> = {}) {
  const view: ViewState = {
    project: first.name,
    environment: "dev",
    environments: ["dev"],
    source: { kind: "none" },
    tab: "device",
    revision: 3,
    dirty: false,
    loading: false,
    available: [],
    requested: [],
    discovery: { allowed: true, devices: [] },
    ssh: { connected: true, host: "demo-host" },
    foundation: { ...foundation, explorer: { ...explorer, ...patch } },
    ...state,
  };
  return renderToStaticMarkup(
    <Workspace
      state={view}
      send={() => {
        throw Error("Unexpected operation");
      }}
    />,
  );
}

it("keeps the project view and explorer distinct, with a route in either direction", () => {
  const project = render({}, { tab: "plan" });
  expect(project).toContain("Device Explorer");
  expect(project).toContain("Open YAML");
  expect(project).not.toContain("Project logs");
  const device = render();
  expect(device).toContain("Back to project");
  expect(device).not.toContain("Open YAML");
  expect(render({}, { discovery: { devices: [], allowed: false } })).not.toMatch(
    /Device Explorer|demo-host|Project logs|Show terminal/,
  );
});

it("separates the observed host, configured target and deployed release for each member", () => {
  const html = render();
  for (const label of [
    "demo-host",
    "amd64",
    "Logical target · lab-slot",
    first.target!,
    first.projectId,
    first.releaseId!,
    first.app!.sessionId!,
    "~/apps/clock/current",
    "3 files · 1.4 KiB",
    "12:05:32 UTC",
    "2 running applications",
    "1 open shell",
    "Debugging",
    "Running",
    second.releaseId!.slice(0, 12),
    "Verified aaaaaaaaaaaa",
    "Show terminal",
    "Follow output",
    "Pin logs",
    "Disconnecting ends",
  ])
    expect(html).toContain(label);
  expect(html).not.toContain(second.app!.sessionId);
  expect(html).not.toContain("different release");
});

it("manages the inspected project while preserving the pinned source and its output", () => {
  const html = render({ selected: second.key, pinned: true, output: ["clock ready"] });
  const [details, logs] = html.split('<section class="explorer-logs"');
  for (const label of [
    "Python debugger",
    "PID 246",
    "PID 307",
    "/srv/edge/counter/current",
    "Show shell",
    "Close shell",
    "different release",
    second.app!.sessionId!,
    second.shell!.sessionId!,
    second.releaseId!,
    second.app!.releaseId!,
  ])
    expect(details).toContain(label);
  expect(details).not.toContain("PID 145");
  expect(logs).toMatch(/Pinned to.*Clock.*PID 145/);
  expect(logs).not.toContain("PID 246");
  for (const label of ["Unpin logs", "Stop following", "Application output", "clock ready"])
    expect(logs).toContain(label);
});

it("never mirrors shell or debugger data, even if given stale output", () => {
  for (const app of [undefined, second.app, { ...first.app!, status: "exited" as const, exitCode: 1 }]) {
    const html = render({ rows: [{ ...first, app, shell: second.shell }], output: ["private output"] });
    expect(html).not.toMatch(/private output|Follow output|Application output|Stop following/);
    expect(html).toContain("Show shell");
  }
});

it("keeps project-specific release errors, missing deployments and unknown results distinct", () => {
  const absent = { ...first, app: undefined, releaseId: undefined, integrity: undefined };
  expect(render({ rows: [absent] })).toContain("Not checked");
  expect(render({ rows: [{ ...absent, integrity: "missing", busy: false }] })).toMatch(/Not deployed.*Idle/);
  expect(render({ rows: [{ ...first, integrity: "changed" }] })).toContain("remote files differ");
  const failure = render({ rows: [{ ...absent, error: "Host rejected &lt;root&gt;" }, second] });
  expect(failure).toContain("Check failed");
  expect(failure).toContain(second.releaseId!.slice(0, 12));
});

it("does not offer control of other connections or deployment of a session-only environment", () => {
  const busy = render({ rows: [{ ...first, app: undefined, busy: true }] });
  expect(busy).toContain("In use elsewhere");
  expect(busy).not.toMatch(/Show terminal|Follow output|>Stop</);
  const hidden = render({ rows: [{ ...first, member: false, active: false }] });
  expect(hidden).toContain("Session only");
  expect(hidden).toContain("Show terminal");
  expect(hidden).not.toContain("Open project");
});

it("hides stale sessions and observations offline, includes reconnect and login controls", () => {
  const html = render(
    { output: ["old data"] },
    { ssh: { connected: false, host: "last-host", error: "SSH failed" } },
  );
  expect(html).toContain("Last host · <code>last-host</code>");
  expect(html).toContain("SSH failed");
  expect(html).toContain("Connect via SSH");
  expect(html).toContain("Reconnect");
  expect(html).not.toMatch(/PID |amd64|Show terminal|Project logs|aaaaaaaaaaaa|old data|>Running</);
});

it("provides refresh cancellation and suppresses conflicting actions", () => {
  const html = render({}, { discovery: { allowed: true, devices: [], busy: "explorer" } });
  expect(html).toContain("Checking project releases");
  expect(html).toContain(">Cancel</button>");
  expect(html).toContain('disabled="">Stop</button>');
  expect(html).not.toContain(">Disconnect</button>");
});

it("escapes application output, events and names, and requires a matching log source", () => {
  const text = "<script>alert('unsafe')</script>";
  const html = render({ rows: [{ ...first, name: text }], output: [text], events: [text] });
  expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThanOrEqual(4);
  expect(html).not.toContain("<script>");
  expect(render({ logKey: "removed", output: ["private"], events: ["private"] })).not.toMatch(
    /private|Project logs/,
  );
});
