import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type {
  EnvironmentView,
  PythonVersionView,
  ReleaseHistoryView,
  ServiceStatus,
  ServiceView,
  OrchestrationView,
  VersionsView,
  ExplorerRow,
  ExplorerView,
  RemoteFilesView,
  FoundationView,
  MonitorSample,
  MonitorView,
  ViewState,
} from "../src/protocol.ts";
import { Workspace } from "../webview-ui/workspace.tsx";

const clock = (at: number | string) => new Date(at).toTimeString().slice(0, 8);
const local = (at: number | string) => new Date(at).toLocaleDateString("sv-SE") + " " + clock(at);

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

// Render the same route requested by the sidebar or the corresponding detail button.
function section(name: NonNullable<ViewState["deviceSection"]>) {
  return (patch: Partial<ExplorerView> = {}, state: Partial<ViewState> = {}) =>
    render(patch, { deviceSection: name, ...state });
}
const logsPage = section("logs");
const monitorPage = section("monitor");
const historyPage = section("history");
const environmentPage = section("environment");
const filesPage = section("files");
const portsPage = section("ports");
const packagesPage = section("packages");

it("keeps the project view and explorer distinct, with a route in either direction", () => {
  const project = render({}, { tab: "plan" });
  expect(project).toContain("Compare Projects");
  expect(project).toContain("Open YAML");
  expect(project).not.toContain("Project logs");
  const device = render();
  expect(device).toContain("Release Review");
  expect(device).toContain("Project status comparison");
  expect(device).not.toContain("Open YAML");
  expect(render({}, { discovery: { devices: [], allowed: false } })).not.toMatch(
    /Compare Projects|demo-host|Project logs|Show terminal/,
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
    clock(first.checkedAt!) + "</time>",
    "Debugging",
    "Running",
    second.releaseId!.slice(0, 12),
    "Show terminal",
  ])
    expect(html).toContain(label);
  // The table already shows every session. Disconnecting asks and lists what it ends.
  expect(html).not.toMatch(/running application|open shell|Disconnect|>Refresh</);
  expect(html).not.toMatch(/Verified aaaaaaaaaaaa|Follow output|Pin logs/);
  const logs = logsPage();
  for (const item of ["Verified aaaaaaaaaaaa", "Follow output", "Pin logs"]) expect(logs).toContain(item);
  expect(html).not.toContain(second.app!.sessionId);
  expect(html).not.toContain("different release");
});

it("displays project events in local time without interpreting timestamps in application output", () => {
  const raw = explorer.events[0]!;
  const page = logsPage({ output: [raw] });
  const events = page.split('aria-label="Project events"')[1]!.split("<h4>")[0]!;
  expect(page).toContain("Local time");
  expect(events).toContain('dateTime="2026-04-16T12:05:32.123Z"');
  expect(events).toContain(clock(first.checkedAt!) + "</time>");
  expect(events).not.toContain(raw);
  expect(page.split('aria-label="Application output"')[1]).toContain(raw);
});

it("manages the inspected project while preserving the pinned source and its output", () => {
  const selected = { selected: second.key, pinned: true, output: ["clock ready"] };
  const details = render(selected);
  const logs = logsPage(selected);
  expect(details).toContain("Set Active Target");
  expect(details).not.toContain("clock ready");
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
  expect(logs).toMatch(/Pinned to.*clock.*PID 145/);
  expect(logs).not.toContain("PID 246");
  for (const label of ["Unpin logs", "Stop following", "Application output", "clock ready"])
    expect(logs).toContain(label);
});

it("never mirrors shell or debugger data, even if given stale output", () => {
  for (const app of [undefined, second.app, { ...first.app!, status: "exited" as const, exitCode: 1 }]) {
    const patch = { rows: [{ ...first, app, shell: second.shell }], output: ["private output"] };
    const html = logsPage(patch);
    expect(html).not.toMatch(/private output|Follow output|Application output|Stop following/);
    expect(render(patch)).toContain("Show shell");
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
  expect(hidden).not.toContain("Set Active Target");
});

it("hides stale sessions and observations offline, includes reconnect and login controls", () => {
  const html = render(
    { output: ["old data"] },
    { ssh: { connected: false, host: "last-host", error: "SSH failed" } },
  );
  expect(html).toContain("Last host · <code>last-host</code>");
  expect(html).toContain("SSH failed");
  expect(html).toContain('class="primary">Reconnect to last-host');
  expect(html).toContain('class="secondary">Connect another device');
  expect(render({}, { ssh: { connected: false } })).toContain('class="primary">Connect via SSH');
  expect(html).not.toMatch(/PID |amd64|Show terminal|Project logs|aaaaaaaaaaaa|old data|>Running</);
});

it("provides refresh cancellation and suppresses conflicting actions", () => {
  const html = render({}, { discovery: { allowed: true, devices: [], busy: "explorer" } });
  expect(html).toContain("Checking project releases");
  expect(html).toContain(">Cancel</button>");
  expect(html).toContain('disabled="">Stop</button>');
  expect(html).not.toContain(">Disconnect</button>");
});

const python: EnvironmentView = {
  requirements: ["demo-util>=2,<3"],
  source: "wheelhouse",
  mode: "isolated",
  status: "unchecked",
  assessments: [
    {
      key: "python:demo-util",
      status: "Isolated",
      reason: "Disjoint Python requirements use separate environments.",
      requirements: ["clock · run · ==1 · isolated", "counter · run · >=2,<3 · isolated"],
    },
  ],
};

function environment(patch: Partial<EnvironmentView>, state: Partial<ViewState> = {}) {
  return environmentPage({ rows: [{ ...first, dependencies: { ...python, ...patch } }] }, state);
}

it("shows the inspected project's Python requirements independently of editing and pinned logs", () => {
  const html = environmentPage({
    selected: second.key,
    pinned: true,
    rows: [
      { ...first, dependencies: { ...python, requirements: ["demo-util==1"] } },
      { ...second, dependencies: python },
    ],
  });
  for (const text of [
    "Python environment",
    "Isolated venv",
    "demo-util&gt;=2,&lt;3",
    "1 isolated",
    "clock · run · ==1",
    "counter · run · &gt;=2,&lt;3",
    "Check environment",
    "Install dependencies",
    '<option value="wheelhouse" selected="">Offline wheels',
    "~/.jetanvil/wheels",
    "after confirmation",
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(/demo-util==1|downloads from PyPI|[\u4e00-\u9fff]/);
  expect(html).toMatch(/Pinned to.*Clock/);
  expect(environmentPage({ rows: [{ ...first, dependencies: python }], selected: "absent" })).not.toContain(
    "Check environment",
  );
});

it("directs the active project to Compare Projects for installation separately from deployment", () => {
  const project = render(
    {},
    {
      tab: "plan",
      foundation: {
        ...foundation,
        delivery: { mode: "managed", directory: "apps/clock", override: false },
        explorer: { ...explorer, rows: [{ ...first, dependencies: python }] },
      },
    },
  );
  expect(project).toContain("Python environment");
  expect(project).not.toMatch(/Install dependencies|Check environment/);
});

it("distinguishes the inspected venv and installed packages from an expected path", () => {
  const observed = {
    directory: "/home/demo/.jetanvil/environments/clock/dev/abc",
    fingerprint: "e".repeat(64),
    pythonVersion: "3.12.3",
    packages: [{ name: "demo-util", version: "2.1.0" }],
    reused: true,
  };
  const html = environment({ ...observed, status: "ready" });
  for (const text of [
    "Ready · reused",
    "Python 3.12.3",
    "Reusable on next launch",
    observed.directory + "/bin/python",
    observed.fingerprint,
    "1 installed",
    "demo-util==2.1.0",
  ])
    expect(html).toContain(text);
  expect(html).toContain("Check environment");
  expect(html).not.toContain("Install dependencies");
  for (const status of ["missing", "changed"] as const) {
    const unverified = environment({ ...observed, status });
    expect(unverified).toContain("Expected interpreter");
    expect(unverified).not.toMatch(/Ready · reused|demo-util==2.1.0|1 installed/);
    if (status === "changed") {
      expect(unverified).toContain("preserves the changed environment");
      expect(unverified).toContain('disabled="">Install dependencies');
    }
  }
  const stale: EnvironmentView = { ...python, ...observed, status: "ready" };
  const offline = environment(stale, { ssh: { connected: false, host: "last-host" } });
  const other = environmentPage({ rows: [{ ...first, member: false, active: false, dependencies: stale }] });
  for (const page of [offline, other]) {
    expect(page).toContain("Dependency checks");
    expect(page).not.toMatch(
      /Check environment|Reusable on next launch|Package source|demo-util==2.1.0|bin\/python/,
    );
  }
});

it("keeps static conflicts, system Python and ROS 2 separate from automatic installation", () => {
  const blocked = environment({
    status: "blocked",
    error: "Inspect <unsafe> & retry.",
    assessments: [
      { ...python.assessments[0]!, status: "Conflict", reason: "Incompatible constraints." },
      { key: "ros2:rclcpp", status: "Blocked", reason: "Shared constraints conflict.", requirements: [] },
    ],
  });
  expect(blocked).toContain("2 conflicts");
  expect(blocked).toContain("Check system and ROS 2 packages separately in Compare Projects.");
  expect(blocked).toContain("Inspect &lt;unsafe&gt; &amp; retry.");
  const system = environment({ mode: "system" });
  expect(system).toContain("System Python · review only");
  const empty = environment({ requirements: [], assessments: [], status: "empty" });
  expect(empty).toContain("No Python requirements");
  expect(empty).not.toContain("Dependency checks");
  for (const page of [blocked, system, empty])
    expect(page).not.toMatch(/Check environment|Install dependencies|Package source|<unsafe>/);
});

it("labels remote downloads and installation failures, and keeps pending actions cancellable", () => {
  const html = environment({
    status: "error",
    source: "pypi",
    mode: "system-site",
    error: "No matching wheel.",
    assessments: [{ ...python.assessments[0]!, status: "Needs review" }],
  });
  expect(html).toContain("Venv with system packages");
  expect(html).toContain("1 for review");
  expect(html).toContain('<option value="pypi" selected="">PyPI');
  expect(html).toContain("The SSH host downloads from PyPI only after confirmation.");
  expect(html).toContain(
    "This workspace remembers the package source for each SSH target, project and environment.",
  );
  expect(html).toContain("No matching wheel.");
  expect(html).not.toContain("~/.jetanvil/wheels");
  for (const status of ["checking", "installing"] as const) {
    const busy = environment({ status }, { discovery: { allowed: true, devices: [], busy: "environment" } });
    expect(busy).toContain(status === "checking" ? "Checking…" : "Installing…");
    expect(busy).toContain(">Cancel</button>");
    expect(busy).toContain(status === "checking" ? "Cancel check" : "Cancel installation");
    expect(busy).not.toContain("Install dependencies");
    expect(busy).toContain('disabled="">Check environment');
    expect(busy).toContain('aria-label="Package source" disabled=""');
  }
  expect(environment({}, { dirty: true })).toContain('disabled="">Install dependencies');
});

it("escapes application output, events and names, and requires a matching log source", () => {
  const text = "<script>alert('unsafe')</script>";
  const html = logsPage({ rows: [{ ...first, name: text, alias: text }], output: [text], events: [text] });
  expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThanOrEqual(4);
  expect(html).not.toContain("<script>");
  expect(logsPage({ logKey: "removed", output: ["private"], events: ["private"] })).not.toMatch(
    /private|Project logs/,
  );
});

function sample(seconds: number, patch: Partial<MonitorSample> = {}): MonitorSample {
  return {
    at: Date.parse("2026-04-16T12:07:00Z") + seconds * 1000,
    cpuPercent: 13.2,
    gpuPercent: 0,
    gpuSource: "Tegra",
    memoryUsedMiB: 2574,
    memoryTotalMiB: 7550,
    temperatureC: 51,
    sensor: "gpu-thermal",
    cpuMHz: 1400,
    gpuMHz: 612,
    powerW: 8.6,
    powerSource: "VDD_IN",
    ...patch,
  };
}
const monitor: MonitorView = {
  status: "live",
  interval: 2,
  samples: [sample(0), sample(2), sample(4)],
};

it("shows one device monitor for all projects, distinct from the pinned source, even during release checks", () => {
  const html = monitorPage(
    { monitor, selected: second.key, pinned: true },
    { discovery: { allowed: true, devices: [], busy: "explorer" } },
  );
  expect(html.match(/class="device-monitor"/g)).toHaveLength(1);
  expect(html.match(/class="monitor-history"/g)).toHaveLength(7);
  for (const text of [
    "Device monitoring",
    "Live",
    clock(sample(4).at) + "</time>",
    "CPU usage",
    "13.2%",
    "GPU usage",
    "0.0%",
    "Tegra",
    "Memory",
    "2574 MiB",
    "of 7550 MiB",
    "Temperature",
    "51.0 °C",
    "gpu-thermal",
    "CPU clock",
    "1400 MHz",
    "Core average",
    "GPU clock",
    "612 MHz",
    "Power",
    "8.60 W",
    "VDD_IN",
    "Checking project releases",
  ])
    expect(html).toContain(text);
  expect(html).toMatch(/Pinned to.*Clock/);
  expect(html).not.toContain("PID 145");
  expect(html).toMatch(/aria-expanded="true"/);
  expect(html).toMatch(/<button class="secondary">Pause<\/button>/);
  expect(html).toMatch(/<option value="2" selected="">2 s/);
  expect(html).not.toMatch(/Unavailable|NaN|Infinity/);
});

it("keeps a host's metrics out of disconnected, untrusted, unsupported and project views", () => {
  for (const html of [
    monitorPage(),
    monitorPage({ monitor }, { ssh: { connected: false, host: "former-host" } }),
    monitorPage({ monitor }, { discovery: { allowed: false, devices: [] } }),
    monitorPage({ monitor }, { tab: "plan" }),
  ])
    expect(html).not.toMatch(/Device monitoring|VDD_IN|Sampling interval/);
  const empty = monitorPage({ monitor, rows: [] });
  expect(empty).toContain("VDD_IN");
  expect(empty).toContain("No projects");
});

it("distinguishes warming CPU counters, absent sensors and zero readings", () => {
  const missing = sample(1, {
    cpuPercent: null,
    gpuPercent: null,
    gpuMHz: null,
    gpuSource: null,
    powerW: null,
    powerSource: null,
    temperatureC: null,
    sensor: null,
  });
  const first = monitorPage({ monitor: { ...monitor, samples: [missing] } });
  expect(first).toContain("Warming up");
  expect(first.match(/Unavailable/g)).toHaveLength(4);
  const live = monitorPage({ monitor: { ...monitor, samples: [sample(0), missing] } });
  expect(live.match(/Unavailable/g)).toHaveLength(5);
  expect(live).not.toMatch(/Warming up|0\.0%|VDD_IN|gpu-thermal|Tegra|NaN|undefined/);
  expect(live.match(/class="monitor-history"/g)).toHaveLength(2);
});

it("uses actual timestamps after cadence changes and leaves gaps at missing readings", () => {
  const samples = [sample(0), sample(5), sample(6, { cpuPercent: null }), sample(7), sample(8)];
  const html = monitorPage({ monitor: { ...monitor, interval: 1, samples } });
  const cpu = html.split('class="monitor-cpu"')[1]!.split("</svg>")[0]!;
  expect(cpu).toMatch(/M20\.00 [\d.]+h0L70\.00 [\d.]+M90\.00 [\d.]+h0L100\.00 /);
  const delayed = monitorPage({ monitor: { ...monitor, samples: [sample(0), sample(12)] } });
  expect(delayed).toMatch(/M0\.00 [\d.]+h0M100\.00 /);
});

it("starts a fresh series when changing power domains, thermal zones or GPU sources", () => {
  const pc = {
    powerSource: "NVIDIA GPU 0",
    gpuSource: "NVIDIA GPU 0",
    powerW: 250,
    sensor: "x86_pkg_temp",
  } as const;
  const html = monitorPage({ monitor: { ...monitor, samples: [sample(0), sample(2, pc)] } });
  expect(html.match(/class="monitor-history"/g)).toHaveLength(3);
  expect(html).toContain("x86_pkg_temp");
  expect(html).toContain("NVIDIA GPU 0");
  expect(html).not.toMatch(/VDD_IN|Tegra|gpu-thermal/);
  const later = monitorPage({
    monitor: { ...monitor, samples: [sample(0), sample(2, pc), sample(4, { ...pc, powerW: 270 })] },
  });
  expect(later).toContain("Power · 2 readings · Min 250.00 W · Max 270.00 W");
});

it("keeps monitor lifecycle controls independent of release actions and marks stale values", () => {
  const connecting = monitorPage({ monitor: { ...monitor, status: "connecting", samples: [] } });
  expect(connecting).toContain("Waiting for the first sample");
  expect(connecting).toContain("Pause");
  expect(connecting).not.toContain("Unavailable");
  const paused = monitorPage({ monitor: { ...monitor, status: "paused" } });
  expect(paused).toContain("Paused");
  expect(paused).toContain("Last sample · " + clock(sample(4).at));
  expect(paused).toContain("Resume");
  const error = monitorPage({ monitor: { ...monitor, status: "error", error: "Failed <bad host>" } });
  expect(error).toContain("Failed &lt;bad host&gt;");
  expect(error).toContain("Retry");
  expect(error).toContain("Last sample · " + clock(sample(4).at));
  expect(error).toContain("Show · clock");
});

const current = {
  digest: "d".repeat(64),
  mode: "isolated",
  pythonVersion: "3.10.12",
  platform: "linux-aarch64",
  source: "pypi",
  packages: [{ name: "demo-util", version: "2.0", sha256: "e".repeat(64) }],
} satisfies PythonVersionView;
const prior = { digest: "1".repeat(64), label: "demo-util 1.9" };
const versions: VersionsView = { state: "locked", frozen: false, current, history: [prior] };
const proposal: NonNullable<VersionsView["proposal"]> = {
  kind: "update",
  target: {
    ...current,
    digest: "f".repeat(64),
    packages: [{ name: "demo-util", version: "2.1", sha256: "2".repeat(64) }],
  },
  changes: [
    { name: "demo-util", from: "2.0", to: "2.1" },
    { name: "new", to: "1.1" },
    { name: "old", from: "1.9" },
    { name: "rebuilt", from: "0.8", to: "0.8", repacked: true },
  ],
};

it("separates portable lock evidence, remote installation state and per-member history", () => {
  const html = environment({ versions, status: "missing" });
  for (const label of [
    "Missing",
    "jetanvil.lock",
    "Locked",
    "Current lock",
    "Python 3.10.12",
    "linux-aarch64",
    "PyPI",
    current.digest,
    current.packages[0]!.sha256,
    "demo-util==2.0",
    "Check for updates",
    "Previous locks · 1",
    prior.label,
    "Preview rollback",
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(/Apply update|Reusable on next launch/);
  const unlocked = environment({ versions: { state: "unlocked", frozen: false, history: [] } });
  expect(unlocked).toContain("Preview lock");
  expect(unlocked).not.toContain("Check for updates");
  const offline = environment({ versions }, { ssh: { connected: false } });
  expect(offline).toContain("Current lock");
  expect(offline).not.toMatch(/Check for updates|Preview rollback|Apply lock|Install dependencies/);
});

it.each([
  ["lock", "Lock preview", "Apply lock"],
  ["update", "Update preview", "Apply update"],
  ["rollback", "Rollback preview", "Roll back"],
] as const)("requires review and approval before %s", (kind, title, button) => {
  const html = environment({ versions: { ...versions, proposal: { ...proposal, kind } } });
  for (const label of [
    title,
    button,
    "Discard preview",
    "Proposed lock",
    proposal.target.digest,
    proposal.target.packages[0]!.sha256,
    "2.0 → 2.1",
    "Add 1.1",
    "Remove 1.9",
    "0.8 · Wheel hash changed",
    "Running sessions keep their current interpreter.",
  ])
    expect(html).toContain(label);
  expect(html).toContain('disabled="">Install dependencies');
  expect(html).not.toMatch(/Check for updates|Preview rollback/);
});

it("names the change when an updated lock is made for the nodes of ROS 2", () => {
  const same = { ...proposal, target: { ...proposal.target, packages: current.packages }, changes: [] };
  const open = { ...same, target: { ...same.target, mode: "ros2" as const } };
  const html = environment({ versions: { ...versions, proposal: open } });
  expect(html).toContain("Isolated venv → Venv for ROS 2 nodes");
  expect(html).toContain("Package versions and wheel hashes are unchanged.");
  for (const other of [
    { ...versions, proposal: same },
    { state: "unlocked" as const, frozen: false, history: [], proposal: open },
  ])
    expect(environment({ versions: other })).not.toContain("→");
});

it("blocks installation for mismatched locks but still allows an explicit update outside frozen mode", () => {
  const stale: VersionsView = { ...versions, state: "stale", blocked: "Review requirements." };
  const html = environment({ versions: stale });
  expect(html).toContain("Review requirements.");
  expect(html).toContain('disabled="">Check environment');
  expect(html).toContain('disabled="">Install dependencies');
  expect(html).toContain('class="secondary">Check for updates');
  for (const item of [
    { ...stale, frozen: true },
    { ...stale, state: "invalid" as const },
    { ...versions, frozen: true },
  ]) {
    const readOnly = environment({ versions: { ...item, proposal } });
    expect(readOnly).toContain(item.frozen ? "Frozen" : "Invalid");
    expect(readOnly).not.toMatch(/Check for updates|Preview rollback|Apply update|Discard preview/);
  }
  expect(environment({ versions: { ...versions, frozen: true } })).toContain(
    'class="primary">Install dependencies',
  );
  expect(environment({ versions }, { dirty: true })).toContain('disabled="">Check for updates');
});

it.each(["resolving", "applying", "restoring"] as const)("allows cancellation while %s", (busy) => {
  const html = environment(
    { versions: { ...versions, busy, proposal: busy === "resolving" ? undefined : proposal } },
    {
      discovery: { allowed: true, devices: [], busy: "environment" },
    },
  );
  expect(html).toContain('class="stop">Cancel</button>');
  expect(html).toContain('disabled="">Check environment');
  expect(html).not.toMatch(/Apply update|Discard preview|Check for updates/);
});

it("only requests restart for running Python sessions with a different selection", () => {
  const show = (appLock: string | undefined, shellLock: string, status: "running" | "exited" = "running") =>
    environmentPage({
      selected: second.key,
      pinned: true,
      rows: [
        first,
        {
          ...second,
          app: { ...second.app!, pythonLock: appLock, status },
          shell: { ...second.shell!, pythonLock: shellLock, status },
          dependencies: { ...python, versions },
        },
      ],
    });
  const html = show("unlocked", prior.digest);
  expect(html).toContain("Verify or deploy the local selection before restarting.");
  expect(html).toContain("Verify or deploy the local selection before reopening it.");
  for (const noChange of [
    show(undefined, current.digest),
    show(current.digest, current.digest),
    show("unlocked", prior.digest, "exited"),
  ])
    expect(noChange).not.toContain("different dependencies");
});
it("escapes errors and distinguishes source-only previews from package changes", () => {
  const html = environment({
    versions: {
      ...versions,
      error: "Failed <unexpected>",
      message: "Review <changes>",
      proposal: { ...proposal, changes: [] },
    },
  });
  expect(html).toContain("Package versions and wheel hashes are unchanged");
  expect(html).toContain("Failed &lt;unexpected&gt;");
  expect(html).toContain("Review &lt;changes&gt;");
});

const stored = {
  releaseId: "e".repeat(64),
  createdAt: Date.parse("2026-04-15T11:27:31Z"),
  kind: "locked",
  files: 2,
  bytes: 1024,
  pythonVersion: "3.10.12",
  packageCount: 1,
  lockDigest: prior.digest,
} as const;
const releases: ReleaseHistoryView = {
  current: first.releaseId!,
  releases: [
    {
      ...stored,
      releaseId: first.releaseId!,
      lockDigest: current.digest,
      createdAt: Date.parse(first.checkedAt!),
    },
    stored,
    { releaseId: "2".repeat(64), kind: "unlocked", createdAt: 1, files: 1, bytes: 2048 },
    { releaseId: "3".repeat(64), kind: "legacy", createdAt: 0, files: 2, bytes: 4096 },
  ],
  skipped: 1,
};
const review: NonNullable<ReleaseHistoryView["preview"]> = {
  releaseId: stored.releaseId,
  source: "pypi",
  packages: [{ name: "demo-util", version: "1.9" }],
  paths: ["lib/time.py", "assets/<icon>.svg"],
};
function historyView(
  patch: Partial<ReleaseHistoryView> = {},
  row: Partial<ExplorerRow> = {},
  state: Partial<ViewState> = {},
) {
  return historyPage({ rows: [{ ...first, history: { ...releases, ...patch }, ...row }, second] }, state);
}

it("shows deployment history only for a connected workspace member with a release path", () => {
  expect(historyPage()).toContain("View history");
  expect(historyView({ current: null, releases: [], skipped: 0 })).toContain("No releases found.");
  for (const html of [
    historyView({}, { member: false }),
    historyView({}, { directory: undefined }),
    historyView({}, {}, { ssh: { connected: false } }),
    historyPage({ rows: [{ ...first, history: releases }, second], selected: second.key, pinned: true }),
  ])
    expect(html).not.toMatch(/Refresh history|Preview rollback|Restart deployed|eeeeeeeeeeee/);
});

it("separates uninstall review from release actions and limits it to the active project's device", () => {
  const action = "Uninstall remote project…";
  const html = historyView();
  expect(html.indexOf(action)).toBeGreaterThan(html.lastIndexOf("Delete release…"));
  expect(html).toContain(
    "Review all environments and project data on this device. Local files stay in place.",
  );
  const absent = { ...first, app: undefined, releaseId: undefined, integrity: "missing" as const };
  expect(historyPage({ rows: [absent] })).toContain('aria-describedby="project-uninstall-scope">' + action);
  for (const unavailable of [
    historyPage({ selected: second.key }),
    historyView({}, { member: false }),
    historyView({}, { directory: undefined }),
    historyPage({}, { discovery: { allowed: false, devices: [] } }),
    historyPage({}, { ssh: { connected: false } }),
  ])
    expect(unavailable).not.toContain(action);
  for (const blocked of [
    historyPage({}, { dirty: true }),
    historyPage({}, { loading: true }),
    historyPage({}, { discovery: { allowed: true, devices: [], busy: "explorer" } }),
  ])
    expect(blocked).toContain('disabled="">' + action);
});

it("distinguishes current, running and local versions and leaves legacy and unnumbered unlocked records read-only", () => {
  const html = historyView(
    {},
    {
      app: { ...first.app!, releaseId: stored.releaseId, pythonLock: prior.digest },
      dependencies: { ...python, versions: { ...versions, history: [] } },
    },
  );
  for (const label of [
    "Deployment history",
    "Refresh history",
    local(stored.createdAt) + "</time>",
    "Date unknown",
    "2 files · 1.0 KiB",
    "Python 3.10.12 · 1 package",
    "Local project lock",
    current.digest.slice(0, 12),
    prior.digest,
    "Unlocked Python · View only",
    "Legacy release · View only",
    "Skipped 1 entry",
    "saved local runtime settings",
  ])
    expect(html).toContain(label);
  const session = render({ rows: [{ ...first, app: { ...first.app!, pythonLock: prior.digest } }] });
  expect(session).toContain("Session Python lock");
  expect(session).toContain(prior.digest);
  expect(environment({ versions })).toContain(current.digest);
  const list = html.split('aria-label="Remote releases"')[1]!.split("</ol>")[0]!;
  const [deployed, previous, unlocked, legacy] = list.split("</li>");
  expect(deployed).toMatch(/Current.*aaaaaaaaaaaa.*Restart deployed/);
  expect(previous).toMatch(/Running.*eeeeeeeeeeee.*Preview rollback/);
  expect(unlocked).not.toContain("<button");
  expect(legacy).not.toContain("<button");
  expect(html).not.toContain("Roll back deployment");
});

it("allows retention management for numbered unlocked deployments without granting rollback", () => {
  const html = historyView({
    releases: [
      { ...releases.releases[0]!, number: 2, metadata: { name: "Camera-free" } },
      { ...releases.releases[2]!, number: 1 },
    ],
  });
  expect(html).toContain("#002 · Camera-free");
  expect(html).toContain("Unlocked Python · Rollback unavailable");
  expect(html.match(/>Mark stable</g)).toHaveLength(2);
  expect(html.match(/>Delete release…</g)).toHaveLength(2);
  expect(html).not.toContain("Preview rollback");
});

it("offers next-deployment details only on the active project, even before history is loaded", () => {
  expect(historyPage()).toContain("Set release details…");
  expect(historyView({}, { active: false })).not.toContain("Set release details…");
  for (const html of [
    historyView({ busy: "history" }),
    historyView({}, { busy: true }),
    historyView({ preview: review }),
    historyView({}, {}, { dirty: true }),
  ])
    expect(html).toContain('disabled="">Set release details…');
});

it("shows numbered releases, saved notes and Git state without interpreting user text as markup", () => {
  const commit = "ca17".repeat(10);
  const html = historyView({
    releases: [
      { ...releases.releases[0]!, number: 1200 },
      {
        ...stored,
        number: 1,
        stable: true,
        metadata: { name: "Camera <v1>", notes: "<img src=x> & replay", commit, dirty: true },
      },
    ],
  });
  for (const value of [
    "#1200",
    "#001",
    "Camera &lt;v1&gt;",
    "&lt;img src=x&gt; &amp; replay",
    "Git commit",
    commit,
    "Uncommitted changes",
    stored.releaseId,
    ">Stable<",
    ">Mark stable<",
    ">Unmark stable<",
  ])
    expect(html).toContain(value);
  expect(html).not.toContain("<img src=x>");
});

it("shows each deployment's Git snapshot on its collapsed row, including older releases", () => {
  const commit = "abc123".repeat(6) + "abcd";
  const rows = [
    [{ commit, dirty: false }, "Git · abc123abc123"],
    [{ commit, dirty: true }, "Git · abc123abc123 · Uncommitted changes"],
    [{ git: "no-commits" }, "Git · No commits yet"],
    [{ git: "not-tracked" }, "Git · Not tracked at deployment"],
    [{ git: "unavailable" }, "Git · Status unavailable"],
    [{ name: "Existing release" }, "Git · Not tracked at deployment"],
    [undefined, "Git · Not tracked at deployment"],
  ] as const;
  for (const [metadata, text] of rows) {
    const target = { ...stored, metadata };
    const html = historyView({ releases: [releases.releases[0]!, target] });
    const collapsed = html
      .split('aria-label="Remote releases"')[1]!
      .split("</li>")[1]!
      .split("</details>")[1]!;
    expect(collapsed).toContain(">" + text + "<");
    expect(historyView({ releases: [releases.releases[0]!, target], preview: review })).toContain(
      ">" + text + "<",
    );
  }
});

it("protects current, stable, in-use and checkpoint releases and disables mutations while pending", () => {
  const normal = historyView();
  expect(normal).toContain("Deletion blocked · Current deployment");
  expect(normal.match(/disabled="">Delete release…/g)).toHaveLength(1);
  expect(normal.match(/>Delete release…/g)).toHaveLength(2);
  const protectedViews = [
    [
      historyView({ releases: [releases.releases[0]!, { ...stored, stable: true }] }),
      "Unmark stable before deleting",
    ],
    [historyView({}, { app: { ...first.app!, releaseId: stored.releaseId } }), "In use by the application"],
    [historyView({}, { shell: { ...second.shell!, releaseId: stored.releaseId } }), "In use by the terminal"],
    [historyView({}, { service: { status: stopped } }), "Pinned by the background service"],
    [historyView({}, { busy: true }), "Another session holds the application lock"],
    [
      historyView({ deleteBlocked: { [stored.releaseId]: "Checkpoint <latest>" } }),
      "Checkpoint &lt;latest&gt;",
    ],
  ] as const;
  for (const [html, reason] of protectedViews) {
    expect(html).toContain("Deletion blocked · " + reason);
    expect(html.match(/disabled="">Delete release…/g)).toHaveLength(2);
  }
  for (const html of [
    historyView({ busy: "delete" }),
    historyView({ busy: "markStable" }),
    historyView({ busy: "unmarkStable" }),
    historyView({}, {}, { dirty: true }),
    historyView({}, {}, { loading: true }),
  ]) {
    expect(html.match(/disabled="">Delete release…/g)).toHaveLength(2);
    expect(html.match(/disabled="">Mark stable/g)).toHaveLength(2);
  }
  expect(historyView({ current: null })).not.toMatch(/Mark stable|Delete release…/);
  expect(historyView({ preview: review })).not.toMatch(/Mark stable|Delete release…/);
});

it("separates local environment readiness from the deployed lock after rollback", () => {
  const html = historyView(
    { current: stored.releaseId },
    { dependencies: { ...python, status: "ready", versions } },
    { deviceSection: "environment" },
  );
  expect(html).toContain("The deployed release and the local project use different Python locks.");
  expect(html).toContain("Ready for deployment");
  expect(html).not.toContain("Reusable on next launch");
});

it("reviews verified paths and locked packages together before confirming a remote rollback", () => {
  const html = historyView({ preview: review });
  for (const label of [
    "Deployment rollback preview",
    "Verified files · 2",
    "lib/time.py",
    "assets/&lt;icon&gt;.svg",
    "Locked packages · 1 · PyPI",
    "demo-util==1.9",
    "locked Python environment",
    "Local files and <code>jetanvil.lock</code> stay unchanged",
    "No packages will be installed",
    "Running sessions keep their code",
    "Discard preview",
    "Roll back deployment",
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(/Restart deployed|Preview rollback|Refresh history|download/);
  const source = { releaseId: stored.releaseId, createdAt: 1, kind: "source", files: 1, bytes: 23 } as const;
  const plain = historyView({
    releases: [releases.releases[0]!, source],
    preview: { ...review, packages: [], source: undefined },
  });
  expect(plain).toContain("Restore the remote source only");
  expect(plain).not.toMatch(/Locked packages|Python lock|PyPI/);
  expect(historyView({ current: stored.releaseId, releases: [source] }, { app: undefined })).toContain(
    "Start deployed",
  );
});

it("compares current to target with separate executable-only changes and optional text comparisons", () => {
  const preview: typeof review = {
    ...review,
    diff: [
      { kind: "added", path: "assets/<icon>.svg" },
      { kind: "mode", path: "run.sh" },
      { kind: "removed", path: "output.dat" },
      { kind: "modified", path: "lib/time.py" },
    ],
  };
  const html = historyView({
    releases: [
      { ...releases.releases[0]!, number: 2 },
      { ...stored, number: 1 },
    ],
    preview,
  });
  expect(html).toMatch(/Current .*#002.*→ Restore .*#001/);
  expect(html).toContain("1 added · 1 removed · 1 modified · 1 executable bit only");
  expect(html).toContain("Executable bit changed");
  expect(html).toContain("run.sh");
  expect(html).not.toContain("Compare run.sh");
  for (const path of ["assets/&lt;icon&gt;.svg", "output.dat", "lib/time.py"])
    expect(html).toContain('aria-label="Compare ' + path + '"');
  expect(html).toContain("UTF-8 text up to 256 KiB per side");
  const busy = historyView({ preview, busy: "compare" });
  expect(busy).toContain("Opening comparison…");
  expect(busy.match(/disabled="">Compare</g)).toHaveLength(3);
  expect(busy).toContain('disabled="">Roll back deployment');
  expect(historyView({ preview: review })).toContain("File comparison unavailable");
  expect(historyView({ preview: { ...review, diff: [] } })).toContain("No file changes on rollback.");
});

it("gates deployment actions by selection, device state and pending work", () => {
  const blocked = historyView({ launchBlocked: "Open the active project first.", error: "Failed <read>" });
  expect(blocked).toContain("Open the active project first.");
  expect(blocked).toContain("Failed &lt;read&gt;");
  expect(blocked).not.toContain("Restart deployed");
  expect(historyView({}, { active: false })).not.toContain("Restart deployed");
  expect(historyView({ current: null })).not.toMatch(/Preview rollback|Restart deployed/);
  for (const releaseId of [first.releaseId!, releases.releases[2]!.releaseId, "f".repeat(64)]) {
    const stale = historyView({ preview: { ...review, releaseId } });
    expect(stale).toContain("Discard preview");
    expect(stale).not.toContain("Roll back deployment");
  }
  expect(historyView({ busy: "verify" })).toContain('disabled="">Preview rollback');
  expect(historyView({ busy: "rollback", preview: review })).toContain('disabled="">Roll back deployment');
  expect(historyView({ preview: review }, {}, { dirty: true })).toContain('disabled="">Roll back deployment');
  expect(historyView({}, {}, { loading: true })).toContain('disabled="">Restart deployed');
});

const installed: ServiceStatus = {
  projectId: first.projectId,
  environment: first.environment,
  directory: first.directory!,
  available: true,
  state: "active",
  unit: "jetanvil-" + first.projectId + "-dev.service",
  revision: "f".repeat(64),
  releaseId: stored.releaseId,
  lockDigest: prior.digest,
  pid: 8500,
  enabled: true,
  linger: true,
  restarts: 2,
  restart: "on-failure",
  startedAt: Date.parse(first.checkedAt!),
};
const stopped: ServiceStatus = { ...installed, state: "inactive", pid: null, startedAt: null };
const absent: ServiceStatus = {
  ...stopped,
  state: "absent",
  revision: null,
  releaseId: null,
  lockDigest: null,
  restarts: 0,
  enabled: false,
  restart: "no",
};
function serviceView(
  status: ServiceStatus,
  patch: Partial<ServiceView> = {},
  row: Partial<ExplorerRow> = {},
  state: Partial<ViewState> = {},
) {
  return section("service")(
    {
      rows: [{ ...first, app: undefined, history: releases, service: { status, ...patch }, ...row }, second],
      logKey: second.key,
      pinned: true,
    },
    state,
  );
}

it("distinguishes the running service from another connection and the current deployment", () => {
  const html = serviceView(installed, {}, { busy: true });
  for (const label of [
    "Service running",
    "Background service",
    "8500",
    "Restarts</dt><dd>2",
    local(installed.startedAt!) + "</time>",
    "On failure",
    installed.unit,
    "Pinned release",
    installed.releaseId!,
    installed.lockDigest!,
    "Restart keeps the pinned release",
    "Restart service",
    "Stop service",
    "View service logs",
    "Start at boot · Enabled",
    "Disable autostart",
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(
    /In use elsewhere|Another session holds|Install service|Update service|Remove service|Enable lingering/,
  );
  expect(html).not.toContain(installed.revision);
});

it("offers installation only for the active verified source or locked release with a saved runtime", () => {
  const html = serviceView(absent);
  expect(html).toContain('value="on-failure" selected="">On failure');
  expect(html).toContain("Install service");
  expect(html).toContain("Start and enable autostart separately.");
  expect(html).not.toMatch(/Start service|Stop service|View service logs|Enable autostart/);
  expect(serviceView(absent, { defaultRestart: "no" })).toContain('value="no" selected="">Never');
  expect(serviceView(absent, { installBlocked: "Review <entry>." })).toContain("Review &lt;entry&gt;.");
  for (const page of [
    serviceView(absent, { installBlocked: "Choose a runtime." }),
    serviceView(absent, {}, { active: false }),
    serviceView(absent, {}, { app: first.app }),
    serviceView(absent, {}, { busy: true }),
    serviceView(absent, {}, { integrity: "changed" }),
    serviceView(absent, {}, { history: undefined }),
    serviceView(absent, {}, { history: { ...releases, current: stored.releaseId } }),
    serviceView(absent, {}, {}, { dirty: true }),
  ])
    expect(page).not.toContain("Install service");
  for (const kind of ["legacy", "unlocked", "source"] as const) {
    const page = serviceView(
      absent,
      {},
      { history: { ...releases, releases: [{ ...releases.releases[0]!, kind }] } },
    );
    expect(page.includes("Install service")).toBe(kind === "source");
  }
});

it("updates only stopped services, retains existing policy, and requires disabling autostart before removal", () => {
  for (const state of ["inactive", "failed"] as const) {
    const html = serviceView({ ...stopped, state, restart: "no" });
    expect(html).toContain('value="no" selected="">Never');
    expect(html).toContain("Start service");
    expect(html).toContain("Update service");
    expect(html).toContain("Start uses the pinned release.");
    expect(html).toContain('disabled="">Remove service');
    expect(html).not.toContain("Restart service");
  }
  const disabled = serviceView({ ...stopped, enabled: false });
  expect(disabled).toContain('class="stop">Remove service');
  expect(disabled).toContain("Removal keeps releases and logs.");
  expect(serviceView(stopped, {}, { app: first.app })).toContain('disabled="">Start service');
  const inactive = serviceView(stopped, {}, { active: false }, { dirty: true });
  expect(inactive).toContain('class="primary">Start service');
  expect(inactive).toContain("Set this project as the active target to update its service.");
  expect(inactive).not.toContain("Update service");
  expect(serviceView({ ...installed, state: "activating" })).toContain("Stop service");
  const stopping = serviceView({ ...installed, state: "deactivating" });
  expect(stopping).not.toMatch(/Start service|Stop service|Remove service|Restart service|Update service/);
  expect(stopping).toContain('disabled="">Disable autostart');
});

it("distinguishes user login from boot and explains the account scope of lingering", () => {
  const off = serviceView({ ...installed, linger: false });
  expect(off).toContain("Start at login · Enabled");
  expect(off).toContain("entire SSH account");
  expect(off).toContain("Enable lingering");
  const unknown = serviceView({ ...installed, linger: null });
  expect(unknown).toContain("Lingering status unknown");
  expect(unknown).not.toMatch(/Start at boot|Enable lingering/);
  const unavailable = serviceView({ ...absent, state: "unavailable", available: false, linger: null });
  expect(unavailable).toContain("systemd user manager is unavailable");
  expect(unavailable).toContain("Refresh service");
  expect(unavailable).not.toMatch(/Install service|Start service|View service logs/);
});

it("isolates persistent log snapshots from pinned terminal output and hides them without a connection", () => {
  const logs = { lines: ["Hello <service>", "line two"], truncated: true };
  const html = serviceView(installed, { logs });
  const panel = html;
  const pinned = serviceView(installed, { logs }, {}, { deviceSection: "logs" });
  expect(panel).toContain("Service logs · Recent output only");
  expect(panel).toContain("Hello &lt;service&gt;\nline two");
  expect(panel).toContain("Clear view");
  expect(panel).toContain("Refresh logs");
  expect(pinned).not.toContain("Hello");
  expect(pinned).toContain("Pinned to");
  expect(serviceView(installed, { logs: { lines: [], truncated: false } })).toContain(
    "No service output recorded.",
  );
  expect(serviceView(installed)).not.toContain('aria-label="Service logs"');
  for (const page of [
    serviceView(installed, { logs }, { member: false }),
    serviceView(installed, { logs }, {}, { ssh: { connected: false } }),
    serviceView(installed, { logs }, {}, { discovery: { devices: [], allowed: false } }),
  ])
    expect(page).not.toMatch(/Background service|8500|Hello|Stop service|Refresh logs|Service running/);
});

it("prevents overlapping requests and escapes service errors", () => {
  const page = serviceView(installed, { busy: "restart", error: "Invalid <service>." });
  expect(page).toContain("Restarting service…");
  expect(page).toContain('disabled="">Restart service');
  expect(page).toContain("Invalid &lt;service&gt;.");
  expect(page).not.toContain("Refresh service");
  const loading = serviceView(absent, {}, {}, { discovery: { devices: [], allowed: true, busy: "service" } });
  expect(loading).toContain('disabled="">Install service');
  expect(loading).toContain('disabled="">Refresh service');
});

const clockPlan: NonNullable<ServiceView["plan"]> = {
  dependsOn: [],
  health: { type: "process", intervalSeconds: 2, timeoutSeconds: 20, retries: 3 },
};
const counterPlan: NonNullable<ServiceView["plan"]> = {
  dependsOn: [{ projectId: first.projectId, environment: first.environment, directory: first.directory! }],
  health: { type: "tcp", port: 8812, intervalSeconds: 3, timeoutSeconds: 25, retries: 2 },
};
const runningClock: ServiceStatus = {
  ...installed,
  orchestration: clockPlan,
  health: { state: "healthy", failures: 0, checkedAt: Date.parse(first.checkedAt!) },
};
const idleCounter: ServiceStatus = {
  ...stopped,
  projectId: second.projectId,
  environment: second.environment,
  directory: second.directory!,
  unit: "jetanvil-" + second.projectId + "-dev.service",
  orchestration: counterPlan,
  health: { state: "stopped", failures: 0, checkedAt: null },
};
function groupView(
  group: Partial<OrchestrationView> = {},
  counter: Partial<ServiceView> = {},
  state: Partial<ViewState> = {},
) {
  return section("group")(
    {
      orchestration: { order: [first.key, second.key], ...group },
      rows: [
        {
          ...second,
          app: undefined,
          service: { status: idleCounter, plan: counterPlan, dependencies: ["clock"], ...counter },
        },
        { ...first, app: undefined, service: { status: runningClock, plan: clockPlan } },
      ],
      selected: second.key,
    },
    state,
  );
}

it("renders startup order independently of project order and explains readiness gates", () => {
  const html = groupView();
  const service = groupView({}, {}, { deviceSection: "service" });
  const list = html.split('<ol aria-label="Service startup order">')[1]!.split("</ol>")[0]!;
  expect(list.indexOf("Inspect Clock")).toBeLessThan(list.indexOf("Inspect Counter"));
  expect(list).toContain('aria-pressed="true" title="Inspect Counter');
  for (const label of [
    "No dependencies",
    "Process",
    "Healthy",
    "After clock",
    "TCP 127.0.0.1:8812",
    "Stopped",
  ])
    expect(list).toContain(label);
  for (const label of [
    "Workspace orchestration",
    "1 of 2 ready",
    "Stop runs in reverse order",
    'class="primary">Start group',
    'class="stop">Stop group',
  ])
    expect(html).toContain(label);
  for (const label of [
    "Requires healthy services · clock",
    "Startup deadline 25s",
    "check every 3s",
    "Unhealthy after 2 consecutive failures",
    "No check recorded",
  ])
    expect(service).toContain(label);
  const missing = groupView({ startBlocked: "Install Counter first." }, { status: absent });
  expect(missing).toContain("Install required");
  expect(missing).toContain("Install Counter first.");
  expect(missing).toContain('disabled="">Start group');
  expect(missing).toContain('class="stop">Stop group');
  const absentMember = groupView({ order: [first.key, "another member"] });
  expect(absentMember).toContain("Refresh Compare Projects to check missing services.");
  expect(absentMember).toContain('disabled="">Stop group');
});

it("shows the current group step in either direction and disables conflicting actions", () => {
  for (const busy of ["start", "stop"] as const) {
    const page = groupView({ busy, current: second.key, message: "Previous group result" });
    expect(page).toContain(
      busy === "start" ? "Starting Counter… · Step 2 of 2" : "Stopping Counter… · Step 1 of 2",
    );
    expect(page).toContain('aria-current="step"');
    expect(page).not.toContain("Previous group result");
    const service = groupView({ busy }, {}, { deviceSection: "service" });
    expect(service).toMatch(/<button [^>]*disabled=""[^>]*>Set Active Target/);
    for (const action of ["Start group", "Stop group"]) expect(page).toContain('disabled="">' + action);
    for (const action of ["Start service", "Refresh service"])
      expect(service).toContain('disabled="">' + action);
  }
  const page = groupView({ error: "Failed <service>", stopBlocked: "Stop individually." });
  expect(page).toContain("Failed &lt;service&gt;");
  expect(page).toContain('disabled="">Stop group');
  expect(page).toContain("Stop individually.");
  expect(groupView({ message: "Group stopped." })).toContain('role="status">Group stopped.');
  const dirty = groupView({}, {}, { dirty: true });
  expect(dirty).toContain("Save the project configuration before managing the group.");
  expect(dirty).toContain('disabled="">Start group');
  expect(dirty).toContain('disabled="">Stop group');
});

it("separates a live supervisor from application health, even outside a group profile", () => {
  for (const state of ["waiting", "starting", "healthy", "degraded", "unhealthy"] as const) {
    const page = serviceView({
      ...runningClock,
      health: { state, checkedAt: Date.parse(first.checkedAt!), failures: 1 },
    });
    for (const label of [
      "Unit active",
      "Service " + state,
      "Supervisor PID",
      "8500",
      "Checked " + clock(first.checkedAt!),
      "Consecutive failures 1",
      "systemd retries",
    ])
      expect(page).toContain(label);
    expect(page).not.toMatch(/Service running|Start group|Planned health check/);
  }
  const failed = serviceView({ ...idleCounter, state: "failed", restart: "no" });
  expect(failed).toContain("Automatic recovery is off.");
  expect(failed).toContain("Review service logs");
  expect(failed).toContain("Updating from this profile removes");
});

it("previews planned checks before installation and distinguishes them from the device policy", () => {
  const plan = { ...counterPlan, health: { ...counterPlan.health, retries: 1 } };
  const page = serviceView(absent, { plan, dependencies: ["timer"] });
  for (const label of [
    "Planned health check",
    "Requires healthy services · timer",
    "TCP 127.0.0.1:8812",
    "Unhealthy after 1 failure",
    "Install service",
  ])
    expect(page).toContain(label);
  expect(page).not.toMatch(/Supervisor PID|Checked \d{2}:\d{2}:\d{2}|Consecutive failures/);
  const changed = groupView(
    { startBlocked: "Update Counter." },
    { status: runningClock, mismatch: true },
    { deviceSection: "service" },
  );
  const group = groupView({ startBlocked: "Update Counter." }, { status: runningClock, mismatch: true });
  expect(group).toContain("1 of 2 ready");
  expect(group).toContain("Update required");
  expect(changed).toContain("Stop and update the service");
  expect(changed).toContain("Planned health check</strong><span>TCP");
  expect(changed).toContain("Health check</strong><span>Process");
});

it("blocks unsafe individual controls while retaining stop and log access", () => {
  const blockers = {
    startBlocked: "Clock is unavailable.",
    removeBlocked: "Remove dependent services first.",
  };
  const active = serviceView(runningClock, blockers);
  expect(active).toContain('disabled="">Restart service');
  expect(active).toContain('class="stop">Stop service');
  expect(active).toContain("View service logs");
  expect(active).toContain(blockers.startBlocked);
  expect(active).toContain("can interrupt dependent services.");
  const idle = serviceView({ ...idleCounter, enabled: false }, blockers);
  expect(idle).toContain('disabled="">Start service');
  expect(idle).toContain('disabled="">Remove service');
  expect(idle).toContain(blockers.removeBlocked);
});

it("does not leak orchestration from an offline, untrusted or unconfigured workspace", () => {
  for (const page of [
    groupView({}, {}, { ssh: { connected: false } }),
    groupView({}, {}, { discovery: { allowed: false, devices: [] } }),
    serviceView(installed),
  ])
    expect(page).not.toMatch(/Workspace orchestration|Start group|Health check|Supervisor PID|8812/);
});

const httpPlan: NonNullable<ServiceView["plan"]> = {
  ...counterPlan,
  health: { ...counterPlan.health, type: "http", path: "/ready", jsonField: "state", expected: "online" },
};
const heartbeatPlan: NonNullable<ServiceView["plan"]> = {
  ...clockPlan,
  health: { ...clockPlan.health, type: "heartbeat", maxAgeSeconds: 7 },
};
const incident = {
  id: "edcb1234567890ef",
  at: Date.parse(first.checkedAt!),
  severity: "error" as const,
  title: "Heartbeat expired",
  detail: "No heartbeat from <timer>.",
  hint: "Inspect the main loop.",
};
const failure = { ...incident, state: "unhealthy", failures: 3 };
const alarm: ServiceView = {
  status: {
    ...runningClock,
    orchestration: heartbeatPlan,
    health: { state: "unhealthy", checkedAt: incident.at, failures: 3 },
  },
  diagnostics: { alert: { ...incident, acknowledged: false }, events: [failure] },
};

it("shows HTTP response requirements and heartbeat deadlines in planned and installed checks", () => {
  const page = groupView({}, { plan: httpPlan, status: { ...idleCounter, orchestration: httpPlan } });
  expect(page).toContain("HTTP 127.0.0.1:8812");
  for (const html of [
    groupView(
      {},
      { plan: httpPlan, status: { ...idleCounter, orchestration: httpPlan } },
      { deviceSection: "service" },
    ),
    serviceView(absent, { plan: httpPlan }),
  ]) {
    expect(html).toContain("HTTP GET 127.0.0.1:8812/ready");
    expect(html).toContain("Requires HTTP 200");
    expect(html).toContain("top-level JSON field <code>state</code>");
    expect(html).toContain("&quot;online&quot;");
    expect(html).not.toContain("JETANVIL_HEARTBEAT_FD");
  }
  for (const html of [serviceView(absent, { plan: heartbeatPlan }), serviceView(runningClock, alarm)]) {
    expect(html).toContain("Heartbeat · 7s max age");
    expect(html).toContain("JETANVIL_HEARTBEAT_FD");
    expect(html).not.toContain("127.0.0.1");
  }
});

it("lists alerts across projects and keeps event details in the selected project", () => {
  const page = render({
    rows: [{ ...first, app: undefined, service: alarm }, second],
    selected: second.key,
  });
  expect(page).toContain("Service alerts");
  expect(page).toContain("1 unacknowledged");
  expect(page).toContain('title="Show diagnostics for Clock · dev"');
  expect(page).toContain(incident.title);
  expect(page).not.toMatch(/Acknowledge alert|Health timeline|Inspect the main loop|JETANVIL_HEARTBEAT_FD/);
  const selected = serviceView(runningClock, alarm);
  expect(selected).toContain("Service diagnostics");
  expect(selected).toContain("No heartbeat from &lt;timer&gt;.");
  expect(selected).toContain(incident.hint);
  expect(selected).toContain("Acknowledge alert");
  expect(selected).toContain("Health timeline · 1 event");
  expect(selected).not.toContain(incident.id);
  expect(serviceView(runningClock, { ...alarm, busy: "refresh" })).toMatch(
    /<button [^>]*disabled=""[^>]*>Acknowledge alert/,
  );
});

it("retains an acknowledged warning and presents recovery first in the device timeline", () => {
  const warning = { ...incident, severity: "warning" as const, acknowledged: true };
  const acknowledged = serviceView(runningClock, { diagnostics: { alert: warning, events: [failure] } });
  expect(acknowledged).toContain("All acknowledged");
  expect(acknowledged).toContain("Warning");
  expect(acknowledged).toContain(incident.title);
  expect(acknowledged).not.toContain("Acknowledge alert");
  const recovered = {
    id: "a".repeat(16),
    at: incident.at + 2000,
    severity: "info" as const,
    state: "healthy",
    failures: 0,
    title: "Service recovered",
    detail: "The latest check passed.",
    hint: "",
  };
  const page = serviceView(runningClock, { diagnostics: { events: [recovered, failure] } });
  expect(page).not.toMatch(/Service alerts|Acknowledge alert/);
  expect(page).toContain("Health timeline · 2 events");
  expect(page).toContain(recovered.title);
  const timeline = page.split('<ol aria-label="Health events, newest first">')[1]!;
  expect(timeline).toContain(local(recovered.at) + "</time>");
  expect(timeline).toContain(local(incident.at) + "</time>");
  expect(timeline.indexOf(recovered.title)).toBeLessThan(timeline.indexOf(incident.title));
  expect(timeline).toContain("Consecutive failures 3");
});

it("hides alerts without a live, trusted service and keeps older services unchanged", () => {
  for (const page of [
    serviceView(runningClock),
    serviceView(runningClock, alarm, { member: false }),
    serviceView(runningClock, { ...alarm, status: undefined }),
    serviceView(runningClock, alarm, {}, { ssh: { connected: false } }),
    serviceView(runningClock, alarm, {}, { discovery: { allowed: false, devices: [] } }),
  ])
    expect(page).not.toMatch(/Service alerts|Health timeline|Heartbeat expired|Acknowledge alert/);
});

const listing: RemoteFilesView = {
  key: first.key,
  root: "current",
  path: "",
  entries: [
    { kind: "directory", name: "configs", size: 0 },
    { kind: "file", name: "record <1>.bin", size: 1536 },
    { kind: "file", name: "archive.tar", size: 9 * 1024 ** 3 },
  ],
};

it("keeps web apps in the inspected session and headless checks in the device section", () => {
  const patch = { rows: [{ ...first, webApps: [] }, second], headless: {} };
  const project = render(patch);
  expect(project).toContain("Add Web Application…");
  expect(project).not.toContain("Check headless environment");
  const device = render(patch, { deviceSection: "headless" });
  expect(device).toContain('id="device-headless"');
  expect(device).toContain("Check headless environment");
  expect(device).not.toContain("Add Web Application…");
  expect(render(patch, { deviceSection: "logs" })).not.toContain("Add Web Application…");
  expect(render(patch, { ssh: { connected: false } })).not.toContain("Add Web Application…");
});

it("targets the active member's file controls or the shared host ports from the sidebar", () => {
  const tools = { forwarding: { ports: [] } };
  for (const deviceSection of ["files", "ports"] as const) {
    const html = render(tools, { deviceSection, deviceSectionRequest: 4 });
    expect(html).toMatch(new RegExp("<(details|section) id=.device-" + deviceSection + "."));
    const shown = deviceSection === "files" ? "Refresh to load this folder." : "No active ports";
    const hidden = deviceSection === "files" ? "No active ports" : "Refresh to load this folder.";
    expect(html).toContain(shown);
    expect(html).not.toContain(hidden);
    expect(html).not.toMatch(/Reading folder|Updating ports|notice.*id="device-/);
  }
});

it("provides one focus target for each sidebar request without triggering an action", () => {
  const tools: ExplorerView = {
    ...explorer,
    rows: [{ ...first, dependencies: python }, second],
    monitor,
    jetpack: { status: "offline", candidates: [], checks: [], diagnostics: [], matrix: [] },
    rosInstall: { distribution: "jazzy", member: "clock" },
    apt: { declarations: [], status: "empty" },
    userManager: { state: "available", reason: "standard", remainingSeconds: null, change: null },
    orchestration: { order: [first.key] },
  };
  for (const deviceSection of [
    "project",
    "environment",
    "history",
    "service",
    "logs",
    "uninstall",
    "monitor",
    "manager",
    "group",
    "jetpack",
    "packages",
    "ros",
  ] as const) {
    const html = render(tools, { deviceSection, deviceSectionRequest: 5 });
    const anchor = 'id="device-' + deviceSection + '"';
    expect(html.split(anchor)).toHaveLength(2);
    expect(html).not.toContain('class="notice" ' + anchor);
    if (["packages", "jetpack", "ros"].includes(deviceSection)) expect(html).toContain("<details " + anchor);
    else expect(html).toContain(anchor + ' tabindex="-1"');
    if (deviceSection === "uninstall") {
      expect(html).toContain('aria-labelledby="project-uninstall-scope" ' + anchor);
      expect(html).toContain("Uninstall remote project…");
    }
  }
});

it("uses the requested section as the fallback when inspection cannot show the corresponding controls", () => {
  for (const deviceSection of [
    "project",
    "monitor",
    "manager",
    "packages",
    "ros",
    "group",
    "jetpack",
    "environment",
    "uninstall",
    "history",
    "service",
    "logs",
  ] as const) {
    const html = render({ rows: [] }, { deviceSection, deviceSectionRequest: 6 });
    expect(html).toContain('class="notice" id="device-' + deviceSection + '" tabindex="-1" role="status"');
  }
  const request = { deviceSection: "uninstall" as const, deviceSectionRequest: 7 };
  const other = render({ selected: second.key }, request);
  expect(other).toContain("Set this project as the active target first.");
  expect(other).not.toContain("Uninstall remote project…");
  const offline = render({}, { ...request, ssh: { connected: false } });
  expect(offline).toContain("Connect via SSH to inspect this device section.");
  expect(offline).not.toContain("Uninstall remote project…");
});

it("explains unavailable sidebar tools without exposing stale controls or directories", () => {
  const files = { deviceSection: "files" as const, deviceSectionRequest: 5 };
  const ports = { ...files, deviceSection: "ports" as const };
  const missing = { ...first, releaseId: undefined, integrity: "missing" as const };
  const absent = render({ rows: [missing], files: listing }, files);
  expect(absent).toContain("Deploy this project before browsing remote files.");
  expect(absent).not.toMatch(/archive.tar|class="remote-files"/);
  expect(render({ rows: [] }, files)).toContain("Select a workspace project");
  expect(render({ rows: [{ ...first, directory: undefined }] }, files)).toContain(
    "Set a deployment directory",
  );
  expect(render({ rows: [{ ...missing, integrity: undefined }] }, files)).toContain(
    "Refresh Compare Projects",
  );
  expect(render({}, ports)).toContain("Reconnect via SSH to enable port forwarding.");
  for (const request of [files, ports]) {
    const offline = render(
      { files: listing, forwarding: { ports: [] } },
      { ...request, ssh: { connected: false } },
    );
    expect(offline).toContain('id="device-' + request.deviceSection + '"');
    expect(offline).toContain("Connect via SSH to");
    expect(offline).not.toMatch(/archive.tar|Start forwarding/);
  }
});

it("browses the current release read-only, even when deployed files changed", () => {
  const html = filesPage({ rows: [{ ...first, integrity: "changed" }], files: listing }, { dirty: true });
  for (const label of [
    "Remote files",
    "3 items",
    "~/apps/clock/current",
    "Read-only",
    "Open folder configs",
    "record &lt;1&gt;.bin",
    "1.5 KiB",
    "9.00 GiB",
    'disabled="">Up',
    "No overwrites",
  ])
    expect(html).toContain(label);
  expect(html).toMatch(/title="Download record &lt;1&gt;.bin">Download/);
  expect(html).toMatch(/title="Exceeds the 8 GiB transfer limit" disabled="">Download/);
  expect(html).not.toContain("Upload file");
});

it("offers first upload in a missing shared root and navigates existing folders", () => {
  const files: RemoteFilesView = { key: second.key, root: "shared", path: "", entries: [], exists: false };
  const start = filesPage({ files, selected: second.key });
  expect(start).toContain("Your first upload creates the shared folder.");
  expect(start).toContain('class="primary">Upload file');
  expect(start).toContain("Persistent across releases");
  const opened = filesPage({
    files: { ...files, exists: true, path: "data/fixtures" },
    selected: second.key,
  });
  expect(opened).toContain("/srv/edge/counter/shared/data/fixtures");
  expect(opened).toContain('class="secondary">Up');
  expect(opened).toContain("This folder is empty.");
  expect(opened).not.toContain("Your first upload");
});

it("isolates listings across workspace members and hides files without a deployed SSH target", () => {
  const files: RemoteFilesView = { ...listing, root: "shared", path: "private" };
  const switched = filesPage({ files, selected: second.key });
  expect(switched).toContain("Remote files");
  expect(switched).not.toMatch(/record &lt;|archive.tar|private|Upload file/);
  for (const row of [
    { ...first, releaseId: undefined },
    { ...first, directory: undefined },
    { ...first, member: false },
  ])
    expect(filesPage({ files, rows: [row] })).not.toMatch(/Remote files|private|archive.tar/);
});

it("shows transfer progress and escaped errors and prevents overlapping file requests", () => {
  const busy = filesPage(
    {
      files: { ...listing, root: "shared", busy: "upload", progress: { done: 512, total: 2048 } },
    },
    { discovery: { devices: [], allowed: true, busy: "files" } },
  );
  expect(busy).toContain("Accessing remote files…");
  expect(busy).toContain("Uploading…");
  expect(busy).toContain("512 B of 2.0 KiB");
  expect(busy).toContain('aria-label="File transfer progress"');
  for (const label of ["Upload file", "Download", "Refresh", "Shared files"])
    expect(busy).toContain('disabled="">' + label);
  const failed = filesPage({ files: { ...listing, error: "File <report> exists." } });
  expect(failed).toContain('role="alert">File &lt;report&gt; exists.');
  expect(filesPage({ files: { ...listing, message: "File saved." } })).toContain('role="status">File saved.');
});

const port = { localPort: 8080, remotePort: 8081, connections: 2 };
it("shares loopback forwarding across projects and rejects a duplicate local port", () => {
  for (const selected of [first.key, second.key]) {
    const html = portsPage({ selected, forwarding: { ports: [port] } });
    for (const value of [
      "Port forwarding",
      "Local port",
      "Device port",
      "127.0.0.1:8080",
      "127.0.0.1:8081",
      "2 of 8 connections",
      "Local port 8080 is already forwarded",
      'disabled="">Start forwarding',
      'title="Stop forwarding local port 8080">Stop',
      "Disconnecting closes all forwards.",
    ])
      expect(html).toContain(value);
  }
  expect(portsPage({ forwarding: { ports: [] } })).toContain('class="primary">Start forwarding');
});

it("keeps listeners stoppable on channel errors, caps forwards and locks pending changes", () => {
  const ports = [{ ...port, error: "Device <offline>" }];
  const page = portsPage({ forwarding: { ports, error: "Cannot bind <port>." } });
  expect(page).toContain("Device &lt;offline&gt;");
  expect(page).toContain("Cannot bind &lt;port&gt;.");
  expect(page).toContain('title="Stop forwarding local port 8080">Stop');
  const busy = portsPage({ forwarding: { ports, busy: true } });
  expect(busy).toContain("Updating ports…");
  expect(busy).toContain('disabled="">Stop');
  const full = portsPage({
    forwarding: { ports: Array.from({ length: 8 }, (_, i) => ({ ...port, localPort: 8100 + i })) },
  });
  expect(full).toContain("All 8 ports are in use.");
  expect(full).not.toContain("Start forwarding");
});

it("does not expose file or port snapshots in untrusted or disconnected views", () => {
  for (const state of [{ ssh: { connected: false } }, { discovery: { allowed: false, devices: [] } }]) {
    expect(portsPage({ files: listing, forwarding: { ports: [port] } }, state)).not.toMatch(
      /Remote files|archive.tar|Port forwarding|127.0.0.1:8080/,
    );
  }
  expect(portsPage()).not.toContain("Port forwarding");
});

const aptPreview: NonNullable<ExplorerView["apt"]> = {
  status: "missing",
  declarations: [
    { name: "libdemo", owner: "clock · dev", phase: "run", version: ">=1", allowChanges: true },
    { name: "libdemo", owner: "counter · dev", phase: "deploy", version: "<<2", allowChanges: true },
    { name: "cmake", owner: "counter · dev", phase: "build", allowChanges: false },
  ],
  plan: {
    status: "missing",
    architecture: "amd64",
    digest: "d".repeat(64),
    packages: [{ name: "libdemo", candidate: "1.2-1", status: "missing" }],
    install: [
      { name: "libdemo", version: "1.2-1" },
      { name: "libbase", version: "2:3.0~rc1" },
    ],
  },
};

it("shows a single device APT plan with both owners, indirect pins and build host scope", () => {
  const html = packagesPage({ apt: aptPreview });
  for (const label of [
    "System packages",
    "Shared across active projects",
    "counter · dev · deploy",
    "clock · dev · run",
    "Build host only",
    "cmake",
    "libbase=2:3.0~rc1",
    "Indirect dependency",
    "Install missing (2)",
    "Package scripts can run as root",
  ])
    expect(html).toContain(label);
  expect(html.match(/id="device-packages"/g)).toHaveLength(1);
  expect(html).not.toContain(aptPreview.plan!.digest);
  expect(packagesPage({ apt: aptPreview }, { discovery: { allowed: false, devices: [] } })).not.toContain(
    "System packages",
  );
});

it("keeps device-wide APT installs out of unavailable, busy and read-only states", () => {
  const policy = packagesPage({ apt: { ...aptPreview, installBlocked: "Require both projects to opt in." } });
  expect(policy).toContain("Require both projects to opt in.");
  expect(policy).not.toContain("Install missing");
  const blocked = packagesPage({
    apt: { ...aptPreview, status: "blocked", plan: undefined, error: "Conflicting <versions>" },
  });
  expect(blocked).toContain("Conflicting &lt;versions&gt;");
  expect(blocked).not.toContain("Install missing");
  expect(packagesPage({ apt: aptPreview }, { dirty: true })).toContain('disabled="">Install missing');
  expect(packagesPage({ apt: aptPreview }, { ssh: { connected: false } })).toContain(
    'disabled="">Install missing',
  );
  const busy = packagesPage(
    { apt: { ...aptPreview, status: "installing" } },
    { discovery: { busy: "apt", allowed: true, devices: [] } },
  );
  expect(busy).toContain("Waiting for APT to finish");
  expect(busy).not.toMatch(/>Cancel<|Install missing/);
});

it("scopes native launches to the active member and shows paused peers independently", () => {
  const rows: ExplorerRow[] = [
    { ...first, app: undefined },
    { ...second, app: { ...second.app!, native: "cpp", paused: true } },
  ];
  const page = (selected: string, current: boolean) =>
    render(
      {},
      {
        foundation: {
          ...foundation,
          process: { type: "python" },
          explorer: { ...explorer, rows, selected },
          delivery: {
            directory: first.directory!,
            mode: "managed",
            override: false,
            plan: { current, previous: first.releaseId!, files: [], needed: [], removed: [] },
          },
        },
      },
    );
  expect(page(first.key, true)).toContain('class="secondary">Debug in VS Code</button>');
  expect(page(first.key, false)).toContain('disabled="">Debug in VS Code</button>');
  const other = page(second.key, true);
  for (const text of ["C++ · VS Code debugger", "Paused", "Show Run and Debug", "Adapter PID 246"])
    expect(other).toContain(text);
  expect(other).not.toContain("Debug in VS Code");
});

it("compares deployed, pinned and checkpoint versions before exposing the joint rollback action", () => {
  const checkpoint = {
    createdAt: Date.parse("2026-05-03T05:04:00Z"),
    members: [
      { key: first.key, releaseId: "e".repeat(64), lockDigest: null },
      { key: second.key, releaseId: "f".repeat(64), lockDigest: "9".repeat(64) },
    ],
  };
  const empty = groupView({ checkpointBlocked: "Wait for Counter." });
  expect(empty).toContain("Check health");
  expect(empty).toContain('disabled="">Save checkpoint');
  expect(empty).not.toContain("Preview rollback");
  const saved = groupView({ checkpoint });
  for (const text of [
    "Workspace orchestration",
    "Replace checkpoint",
    "Preview rollback",
    "Workspace release comparison",
    local(checkpoint.createdAt) + "</time>",
    "eeeeeeeeee",
    "ffffffffff",
    "99999999",
  ])
    expect(saved).toContain(text);
  expect(saved).not.toContain("Roll back workspace");
  const preview = groupView({ checkpoint, preview: true });
  expect(preview).toContain("Roll back workspace");
  expect(preview).toContain("Local files stay unchanged.");
  expect(groupView({ checkpoint, preview: true, busy: "rollback" })).toContain(
    'disabled="">Roll back workspace',
  );
  expect(groupView({ checkpoint, rollbackBlocked: "Service version changed." })).toContain(
    'disabled="">Preview rollback',
  );
});

it("offers private debugpy installation only on the verified active Python member", () => {
  const page = (selected: string, current: boolean) =>
    render(
      {},
      {
        foundation: {
          ...foundation,
          process: { type: "python", debugpy: { status: "missing", provider: null } },
          explorer: {
            ...explorer,
            selected,
            rows: [
              { ...first, app: undefined },
              { ...second, app: undefined },
            ],
          },
          delivery: {
            directory: first.directory!,
            mode: "managed",
            override: false,
            plan: { current, previous: first.releaseId!, files: [], needed: [], removed: [] },
          },
        },
      },
    );
  const ready = page(first.key, true);
  expect(ready).toContain(">Install debugpy</button>");
  expect(ready).toContain('disabled="">Debug in VS Code</button>');
  expect(page(first.key, false)).not.toContain("Install debugpy");
  expect(page(second.key, true)).not.toContain(">Install debugpy</button>");
});

it("renders only the requested detail and keeps the inspected project separate from the target and logs", () => {
  const rows = [first, { ...second, dependencies: python, history: releases }];
  const patch = {
    rows,
    selected: second.key,
    pinned: true,
    output: ["private line"],
    files: { ...listing, key: second.key },
  };
  for (const deviceSection of ["project", "history", "files", "logs", "environment", "service"] as const) {
    const html = render(patch, { deviceSection });
    expect(html).toContain("Clock · dev");
    expect(html).toContain("Counter · dev");
    expect(html).toContain("Set Active Target");
    expect(html).toContain("Pinned to");
    expect(html).not.toMatch(/Open Release Review|Uninstall remote project|>Deploy Files</);
    for (const [id, text] of Object.entries({
      project: "PID 246",
      history: 'id="device-history"',
      files: "archive.tar",
      logs: "private line",
      environment: "Check environment",
      service: "Background service",
    }))
      expect(html.includes(text), id).toBe(id === deviceSection);
  }
});

it("never offers a stale native debug launch when the observed release changed", () => {
  const html = render(
    {},
    {
      foundation: {
        ...foundation,
        explorer: { ...explorer, rows: [{ ...first, app: undefined }] },
        delivery: {
          mode: "managed",
          directory: first.directory!,
          override: false,
          plan: { current: true, previous: second.releaseId!, files: [], needed: [], removed: [] },
        },
        process: { type: "python" },
      },
    },
  );
  expect(html).toContain('disabled="">Debug in VS Code</button>');
});
