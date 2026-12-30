import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ExplorerRow, ProcessView, ServiceStatus, ViewState } from "../src/protocol.ts";
import { ProjectComparison } from "../webview-ui/project-comparison.tsx";

const first: ExplorerRow = {
  key: "clock/dev",
  projectId: "clock",
  name: "Clock",
  environment: "dev",
  member: true,
  active: true,
  busy: false,
};
const deployed = "d".repeat(64);
// Release display prefixes can be identical. Only the full IDs decide whether a process differs.
const running = deployed.slice(0, 63) + "a";
const app: ProcessView = {
  status: "running",
  mode: "debug",
  paused: true,
  native: "cpp",
  sessionId: "s".repeat(32),
  releaseId: running,
};
const second: ExplorerRow = {
  ...first,
  key: "counter/cuda",
  projectId: "counter",
  name: "Counter",
  alias: "timing",
  environment: "cuda",
  active: false,
  releaseId: deployed,
  integrity: "verified",
  history: {
    current: deployed,
    skipped: 0,
    releases: [running, deployed].map((releaseId, index) => ({
      releaseId,
      number: 12 + index,
      kind: "source",
      createdAt: index,
      files: 2,
      bytes: 100,
    })),
  },
  app,
};

function render(rows: ExplorerRow[], overrides: Partial<ViewState> = {}, filter = "") {
  const state: ViewState = {
    revision: 2,
    project: first.name,
    environment: first.environment,
    environments: [first.environment],
    source: { kind: "none" },
    tab: "device",
    dirty: false,
    loading: false,
    available: [],
    requested: [],
    ssh: { connected: true, host: "demo" },
    discovery: { allowed: true, devices: [] },
    foundation: {
      projectId: first.projectId,
      profiles: [],
      members: [],
      adapters: [],
      bindings: [],
      pending: [],
      dependencies: [],
      isolation: [],
      lock: "Not created",
      delivery: { mode: "managed", directory: "apps/clock", override: false },
    },
    ...overrides,
  };
  const explorer = { rows, selected: second.key, logKey: first.key, pinned: true, events: [] };
  const unexpected = () => {
    throw Error("Rendering must not post a command or change the filter");
  };
  return renderToStaticMarkup(
    <ProjectComparison
      state={state}
      explorer={explorer}
      filter={filter}
      onFilter={unexpected}
      disabled={!!state.discovery?.busy}
      send={unexpected}
    />,
  );
}

it("shows target readiness independently of the inspected session and its different deployed release", () => {
  const html = render([first, second]);
  expect(html).toMatch(/clock\/dev" aria-pressed="false".*dev · Target.*Preview/);
  expect(html).toMatch(/counter\/cuda" aria-pressed="true".*cuda.*Inspecting.*Paused.*#012.*Differs.*#013/);
  expect(html).toContain("Stop · timing · cuda · C++ · VS Code debugger · #012");
  expect(html).not.toContain(app.sessionId);
  // One short name everywhere. The tooltip still tells which jetanvil.yaml it is.
  expect(html).toContain("<strong>timing</strong>");
  expect(html).toContain('title="Inspect timing · Counter · cuda · counter"');
  // A handful of projects needs no filter.
  expect(html).not.toContain("Filter projects");
  const many = Array.from({ length: 6 }, (_, index) => ({ ...second, key: "counter/" + index }));
  expect(render(many)).toContain("Filter projects");
  const active = render([{ ...first, app }]);
  expect(active).toMatch(/Paused.*Preview/);
});

it("offers one pair of actions for a live application or a standalone shell, including hidden profile members", () => {
  const shell: ProcessView = {
    mode: "shell",
    status: "running",
    sessionId: "c".repeat(32),
    releaseId: deployed,
  };
  const both = render([{ ...second, shell }]);
  expect(both).toContain(">Stop</button>");
  expect(both).not.toContain("Close shell");
  const alone = render([{ ...second, member: false, app: undefined, shell }]);
  expect(alone).toContain("Session only");
  expect(alone).toContain("Close shell · timing · cuda · Project shell · #013");
  expect(alone).not.toMatch(/>Stop<|Target|#012/);
  expect(render([second], { discovery: { allowed: true, devices: [], busy: "explorer" } })).toMatch(
    /disabled=""[^>]*aria-label="Stop/,
  );
});

it("withholds session controls when ownership is missing, transitional or lost", () => {
  for (const patch of [
    { sessionId: undefined },
    { status: "lost" },
    { status: "starting" },
    { status: "stopping" },
    { status: "exited" },
  ] as const) {
    expect(render([{ ...second, app: { ...app, ...patch } }])).not.toMatch(/>Show<|>Stop</);
  }
  for (const state of [{ ssh: { connected: false } }, { discovery: { allowed: false, devices: [] } }]) {
    const html = render([second], state);
    expect(html).toContain("Offline");
    expect(html).not.toMatch(/#012|#013|Paused|Stop|Show/);
  }
});

it("keeps service health and running versions separate from file integrity and stopped pins", () => {
  const status: ServiceStatus = {
    projectId: second.projectId,
    environment: second.environment,
    directory: "apps/counter",
    available: true,
    linger: true,
    unit: "counter",
    revision: "r",
    releaseId: running,
    lockDigest: null,
    state: "active",
    enabled: true,
    restart: "no",
    pid: 123,
    restarts: 0,
    startedAt: 1,
    health: { state: "degraded", failures: 1, checkedAt: 2 },
  };
  const row = { ...second, app: undefined };
  const html = render([{ ...row, service: { status } }]);
  expect(html).toMatch(/Service.*#012.*Differs.*#013.*Degraded/);
  expect(html).not.toMatch(/>Stop<|>Show<|Healthy/);
  const stopped = render([
    { ...row, service: { status: { ...status, state: "inactive", health: undefined } } },
  ]);
  expect(stopped).not.toMatch(/#012|Differs/);
});

it("filters by name, alias or environment without changing inspection and escapes project text", () => {
  const rows = [first, { ...second, name: "Counter <em>" }];
  for (const query of [" COUNTER ", "timing", "cuDa"]) {
    const html = render(rows, {}, query);
    expect(html).toContain("1 of 2 projects");
    expect(html).toContain("Counter &lt;em&gt;");
    expect(html).not.toMatch(/Clock|<em>/);
  }
  expect(render(rows, {}, "missing")).toContain("No matching projects.");
});
