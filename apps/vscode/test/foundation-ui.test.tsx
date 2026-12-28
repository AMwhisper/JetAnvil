import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FoundationView, ProjectDeliveryView, ViewState } from "../src/protocol.ts";
import { Workspace } from "../webview-ui/workspace.tsx";

const view: FoundationView = {
  projectId: "9b94dc8d-0553-4bc9-870a-7c0a0010e41b",
  workspace: "Metrics lab",
  profile: "development",
  profiles: ["development", "release"],
  device: "edge",
  alias: "dashboard",
  members: [
    { alias: "dashboard", name: "sample-dashboard", environment: "dev" },
    { alias: "metrics", name: "metrics", environment: "default" },
  ],
  bindings: [
    { consumer: "dashboard.metric", provider: "metrics.metric", status: "resolved", candidates: [] },
  ],
  adapters: ["python", "ros2"],
  isolation: ["native", "Python · isolated", "System changes disabled"],
  lock: "Not created",
  dependencies: [
    {
      key: "python:packaging",
      status: "Isolated",
      reason: "Disjoint Python requirements use separate environments.",
      requirements: ["dashboard · run · >=23,<24", "metrics · verify · >=24"],
    },
  ],
  pending: ["Package evidence required"],
  files: {
    selected: [{ path: "src/dashboard.py", size: 512, groups: ["source"] }],
    excluded: [{ path: "build", reason: "Generated files" }],
    count: 1,
    excludedCount: 1,
    totalBytes: 512,
  },
};

function render(foundation: FoundationView, overrides: Partial<ViewState> = {}) {
  const state: ViewState = {
    revision: 42,
    project: "sample-dashboard",
    environment: "dev",
    environments: ["dev", "release"],
    foundation,
    source: { kind: "none" },
    available: [],
    requested: [],
    tab: "plan",
    dirty: false,
    loading: false,
    ...overrides,
  };
  return renderToStaticMarkup(
    <Workspace
      state={state}
      send={() => {
        throw Error("Unexpected message during render");
      }}
    />,
  );
}

it("selects a profile and member while keeping the environment bound to the profile", () => {
  const html = render(view);
  expect(html).toContain("Metrics lab");
  expect(html).toContain('aria-label="Workspace profile"');
  expect(html).toContain('<option value="development" selected="">');
  expect(html).toContain('aria-pressed="true"><strong>sample-dashboard');
  expect(html).toContain('aria-pressed="false"><strong>metrics');
  expect(html).not.toContain('aria-label="Environment"');
  expect(html).toContain("Device · edge");
  expect(html).toContain("Open YAML");
  expect(html).toContain("Refresh preview");
});

it("permits switching environments in an independent project and keeps v1 actions out", () => {
  const html = render(
    { ...view, profile: undefined, profiles: [], workspace: undefined, members: [], bindings: [] },
    {
      tab: "device",
      canExecute: true,
      available: ["run"],
      requested: ["run"],
      dirty: true,
      ssh: { connected: true, host: "host", canPrepare: true },
    },
  );
  expect(html).toContain('aria-label="Environment"');
  expect(html).toContain("Unsaved changes");
  expect(html).toContain("Read-only preview");
  expect(html).not.toMatch(
    /Workspace profile|Workspace projects|Interface bindings|Run rehearsal|Preview task|Connect via SSH|Prepare workspace|Discover devices|Device inspection/,
  );
});

it("distinguishes policy, dependency status, pending evidence and file selection", () => {
  const html = render(view);
  for (const text of [
    "Python · isolated",
    "Lock · Not created",
    "Package evidence required",
    "Resolved",
    "dashboard.metric → metrics.metric",
    "Isolated",
    "dashboard · run · &gt;=23,&lt;24",
    "metrics · verify · &gt;=24",
    "src/dashboard.py",
    "Generated files",
    "1 selected · 1 excluded · 512 B",
  ])
    expect(html).toContain(text);
});

it("labels truncated file previews with their true totals", () => {
  const html = render({
    ...view,
    files: { ...view.files!, count: 311, excludedCount: 478, totalBytes: 2048 },
  });
  expect(html).toContain("311 selected · 478 excluded · 2.0 KiB");
  expect(html).toContain("Showing the first 1 selected");
  expect(html).toContain("Showing the first 1 excluded");
  expect(html).toContain('aria-label="Filter preview by path"');
});

it("escapes untrusted names, file paths, evidence, candidates and diagnostics", () => {
  const bad = "<script>throw 42</script>";
  const html = render({
    ...view,
    workspace: bad,
    pending: [bad],
    bindings: [{ consumer: "dashboard.metric", candidates: [bad], status: "candidate" }],
    dependencies: [{ key: bad, reason: bad, requirements: [bad], status: bad }],
    files: { ...view.files!, selected: [{ path: bad, size: 5, groups: [bad] }] },
  });
  expect(html).not.toContain("<script>");
  expect(html).toContain("Candidates · &lt;script&gt;");
  expect(html).toContain("Unbound");
  expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThan(5);
});

it("hides stale file results while refreshing or displaying a host error", () => {
  const busy = render(view, { loading: true });
  expect(busy).toContain("Inspecting project");
  expect(busy).toContain('disabled="" aria-label="Refresh preview"');
  expect(busy).not.toContain("src/dashboard.py");
  const error = render(view, {
    error: "Cannot inspect files",
    issues: [{ line: 18, path: "/files", code: "input", message: "Check <files>" }],
  });
  expect(error).toContain('role="alert"');
  expect(error).toContain("Line 18");
  expect(error).toContain("Check &lt;files&gt;");
  expect(error).not.toContain("src/dashboard.py");
});

const delivery: ProjectDeliveryView = {
  mode: "managed",
  directory: ".jetanvil/projects/" + view.projectId + "/dev",
  override: false,
};
const plan: NonNullable<ProjectDeliveryView["plan"]> = {
  current: false,
  files: [
    { path: "bin/show-metrics", executable: true, size: 2048, sha256: "a".repeat(64) },
    { path: "config/values.ini", executable: false, size: 31, sha256: "b".repeat(64) },
  ],
  needed: [0],
  removed: ["config/old.ini"],
  previous: "c".repeat(64),
};
const ssh = { connected: true, host: "lab@edge:2222" };
const discovery = { allowed: true, devices: [] };

function deployPage(patch: Partial<ProjectDeliveryView> = {}, state: Partial<ViewState> = {}) {
  return render({ ...view, delivery: { ...delivery, ...patch } }, { ssh, discovery, ...state });
}

it("scopes file deployment to the selected project, environment and SSH host", () => {
  const html = deployPage();
  expect(html).toContain("Project deployment");
  expect(html).toContain("dashboard · sample-dashboard · dev");
  expect(html).toContain("lab@edge:2222");
  expect(html).toContain("~/" + delivery.directory + "/current");
  expect(html).toContain("Change directory");
  expect(html).toContain("Disconnect");
  expect(html).toContain("Preview changes");
  expect(html).toContain("does not install packages or start services");
  expect(html).not.toMatch(/Read-only preview|Deploy Files|Prepare workspace|Deploy application/);
  const local = deployPage({ mode: "direct", directory: "/srv/lab metrics", override: true });
  expect(local).toContain("Direct · Local override");
  expect(local).toContain("/srv/lab metrics/current");
  expect(local).not.toContain("~//srv");
});

it("keeps remote actions out of Restricted Mode and never shows a stale preview after disconnect", () => {
  const restricted = deployPage({ plan }, { discovery: { allowed: false, devices: [] } });
  expect(restricted).toContain("Read-only preview");
  expect(restricted).not.toMatch(/Deploy Files|Project deployment|Change directory|lab@edge|bin\/show/);
  const offline = deployPage({ plan }, { ssh: { ...ssh, connected: false } });
  expect(offline).toContain("Reconnect");
  expect(offline).toContain("Connect via SSH");
  expect(offline).toContain("Change directory");
  expect(offline).not.toMatch(/Deploy Files|Preview changes|bin\/show/);
});

it("shows the exact upload, reuse and omission sets before confirmation, including removal-only changes", () => {
  const html = deployPage({ plan });
  for (const text of [
    "To upload · 1",
    "2.0 KiB",
    "To reuse · 1",
    "31 B",
    "Executable",
    "SHA-256",
    "Omit from next release · 1",
    "config/old.ini",
    "Active release",
    plan.previous!,
    "Deploy Files",
    ...plan.files.flatMap((file) => [file.path, file.sha256]),
  ])
    expect(html).toContain(text);
  expect(deployPage({ plan: { ...plan, untracked: true } })).toContain("Untracked files on the host");
  const removal = deployPage({ plan: { ...plan, needed: [] } });
  expect(removal).toContain("To reuse · 2");
  expect(removal).not.toContain("To upload");
  expect(removal).toContain("Deploy Files");
});

it("distinguishes an unchanged target from a completed upload", () => {
  const current = { ...plan, current: true, needed: [], removed: [] };
  const unchanged = deployPage({ plan: current });
  expect(unchanged).toContain("Up to date · 2 verified");
  expect(unchanged).not.toMatch(/Deploy Files|Uploaded|To upload/);
  const done = deployPage({ plan: { ...current, uploaded: [0] } });
  expect(done).toContain("Files deployed · 2 verified");
  expect(done).toContain("Uploaded · 1");
  expect(done).toContain("Reused · 1");
  expect(done).not.toContain("Deploy Files");
});

it("locks project and destination controls during transfers and offers cancellation", () => {
  const html = deployPage(
    { plan, progress: { phase: "upload", path: "src/<script>.py", bytes: 1, total: 40 } },
    { discovery: { ...discovery, busy: "project" } },
  );
  expect(html).toContain("Uploading");
  expect(html).toContain("src/&lt;script&gt;.py");
  expect(html).toContain('value="1" max="40"');
  expect(html).toContain("Cancel");
  expect(html).toMatch(/aria-label="Workspace profile" disabled/);
  expect(html).toMatch(/aria-pressed="false" disabled/);
  expect(html).toMatch(/disabled="">Change directory/);
  expect(html).not.toMatch(/Deploy Files|Preview changes|config\/old.ini/);
});

it("suppresses deployment of failed or unsaved previews and still lets the user change a blocked path", () => {
  const failed = deployPage({ plan, error: "Unsafe <directory>" });
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Unsafe &lt;directory&gt;");
  expect(failed).toContain("Preview changes");
  expect(failed).not.toMatch(/Deploy Files|bin\/show/);
  for (const html of [
    deployPage({ plan, blocked: "Select an empty directory" }),
    deployPage({ plan }, { dirty: true }),
  ]) {
    expect(html).toMatch(/disabled="">Preview changes/);
    expect(html).toContain("Change directory");
    expect(html).not.toMatch(/Deploy Files|bin\/show|disabled="">Change directory/);
  }
});

const deployed = { ...delivery, plan: { ...plan, current: true, needed: [], removed: [] } };
const running = {
  mode: "run" as const,
  status: "running" as const,
  pid: 4312,
  releaseId: "b".repeat(64),
  sessionId: "3".repeat(32),
};
function processPage(
  process: NonNullable<FoundationView["process"]>,
  state: Partial<ViewState> = {},
  selected: ProjectDeliveryView = deployed,
) {
  return render(
    {
      ...view,
      delivery: selected,
      members: view.members.map((item, i) => ({ ...item, status: i ? "Debugging" : "Running" })),
      process: { type: "python", entry: "src/dashboard.py", ...process },
    },
    { ssh, discovery, ...state },
  );
}

it("distinguishes workspace member status, shell and application identities, and release drift", () => {
  const shell = {
    ...running,
    mode: "shell" as const,
    pid: 4387,
    releaseId: plan.previous!,
    sessionId: "4".repeat(32),
  };
  const html = processPage({ app: running, shell });
  expect(html).toMatch(/<strong>sample-dashboard<\/strong>[^]*?member-process">Running/);
  expect(html).toMatch(/<strong>metrics<\/strong>[^]*?member-process">Debugging/);
  expect(html).toContain("Remote processes");
  expect(html).toContain("PID 4312");
  expect(html).toContain("PID 4387");
  expect(html).toContain(running.sessionId);
  expect(html).toContain(shell.sessionId);
  expect(html).toContain(running.releaseId);
  expect(html.match(/using an earlier release/g)).toHaveLength(1);
  for (const label of ["Show terminal", "Restart", "Stop", "Show remote terminal", "Close shell"])
    expect(html).toContain(">" + label + "</button>");
  expect(html).not.toMatch(/>Start<|>Debug<|>Open remote terminal</);
});

it("keeps remote launch, Python debugging and shell permissions independent", () => {
  const ready = processPage({});
  expect(ready).toMatch(/class="primary start"><svg[^]*?Start<\/button>/);
  expect(ready).toContain('class="secondary">Debug</button>');
  expect(ready).toContain('class="secondary">Open remote terminal</button>');
  const missing = processPage({
    entry: undefined,
    blocked: "Set runtime.entry",
    debugBlocked: "Set runtime.entry",
  });
  expect(missing.match(/Set runtime.entry/g)).toHaveLength(1);
  expect(missing).toContain('class="primary start" disabled=""');
  expect(missing).toContain('disabled="">Debug</button>');
  expect(missing).toContain('class="secondary">Open remote terminal</button>');
  const native = processPage({
    type: "binary",
    debugBlocked: "Python only",
    shellBlocked: "Shell is disabled",
  });
  expect(native).toContain('class="primary start"><svg');
  expect(native).toContain('disabled="">Debug</button>');
  expect(native).toContain('disabled="">Open remote terminal</button>');
});

it("requires a fresh release for a new launch but retains the controls for active sessions", () => {
  for (const html of [
    processPage({ app: running }, {}, delivery),
    processPage({ app: running }, {}, { ...delivery, plan }),
    processPage({ app: running }, {}, { ...deployed, error: "Preview failed" }),
    processPage({ app: running }, {}, { ...deployed, blocked: "No release directory" }),
    processPage({ app: running }, { dirty: true }),
  ]) {
    expect(html).toContain('disabled="">Restart</button>');
    expect(html).toContain('disabled="">Open remote terminal</button>');
    expect(html).toContain('class="secondary">Show terminal</button>');
    expect(html).toContain('class="stop">Stop</button>');
  }
  const debug = processPage({ app: { ...running, mode: "debug" } });
  expect(debug).toContain("Python debugger");
  expect(debug).toContain("(Pdb)");
});

it("handles exits, startup, SSH loss and busy controls without posting a terminal command", () => {
  const busy = processPage(
    { app: running, shell: { ...running, mode: "shell" } },
    { discovery: { ...discovery, busy: "project" } },
  );
  for (const label of ["Show terminal", "Restart", "Stop", "Show remote terminal", "Close shell"])
    expect(busy).toContain('disabled="">' + label + "</button>");
  const starting = processPage({ app: { ...running, status: "starting" } });
  expect(starting).toContain("Starting");
  expect(starting).not.toContain("PID 4312");
  expect(starting).toContain('disabled="">Restart</button>');
  const done = processPage({ app: { ...running, status: "exited", exitCode: 1, error: "Bad <entry>" } });
  expect(done).toContain("Exit code 1");
  expect(done).toContain("Bad &lt;entry&gt;");
  expect(done).not.toContain("PID 4312");
  const lost = processPage(
    { app: { ...running, status: "lost" }, error: "Host lost" },
    { ssh: { ...ssh, connected: false } },
  );
  expect(lost).toContain("Connection lost");
  expect(lost).not.toMatch(/PID 4312|>Debug<|>Start<|>Restart<|>Stop<|>Open remote terminal</);
  const restricted = processPage({ app: running }, { discovery: { ...discovery, allowed: false } });
  expect(restricted).not.toMatch(/member-process|Remote processes|PID 4312|Remote shell|>Start<|>Stop</);
});

it("provides progress and cancellation while rechecking a process request", () => {
  const html = processPage({}, { discovery: { ...discovery, busy: "process" } });
  expect(html).toContain("Checking release and process…");
  expect(html).toContain(">Cancel</button>");
});
