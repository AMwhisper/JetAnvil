import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FoundationView, ProjectBuildView, ProjectDeliveryView, ViewState } from "../src/protocol.ts";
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

it("keeps keyboard focus targets for Advanced within the project overview", () => {
  const files = render(view, { tab: "configuration" });
  expect(files).toContain('id="files-title" tabindex="-1">File preview');
  const review = render(view, { tab: "dependencies" });
  expect(review).toContain('id="isolation-title" tabindex="-1">Isolation plan');
  expect(review).toContain("Interface bindings");
  expect(review).toContain("Workspace dependencies");
  expect(render({ ...view, files: undefined }, { tab: "configuration" })).not.toContain('id="files-title"');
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

it("shows local Git in the preview even when a new commit alone would not create a release", () => {
  const commit = "a1b2".repeat(10);
  for (const [metadata, text] of [
    [{ commit, dirty: false }, "Git · a1b2a1b2a1b2"],
    [{ commit, dirty: true }, "Git · a1b2a1b2a1b2 · Uncommitted changes"],
    [{ git: "no-commits" }, "Git · No commits yet"],
    [{ git: "not-tracked" }, "Git · Not tracked"],
    [{ git: "unavailable" }, "Git · Status unavailable"],
  ] as const) {
    const preview = { ...plan, metadata };
    expect(deployPage({ plan: preview })).toContain(">Local " + text + "<");
    const current = { ...preview, current: true, needed: [], removed: [] };
    for (const result of [
      current,
      { ...current, linkPending: true as const },
      { ...current, linkUpdated: true as const, uploaded: [] },
    ]) {
      const html = deployPage({ plan: result });
      expect(html).toContain(">Local " + text + "<");
      expect(html).toContain("Release history unchanged");
      expect(html).not.toContain("Not tracked at deployment");
    }
    expect(deployPage({ plan: { ...current, uploaded: [0] } })).not.toContain("Release history unchanged");
  }
});

it("hides stale local Git information as soon as a deployment preview becomes unavailable", () => {
  const patch = { plan: { ...plan, metadata: { commit: "a".repeat(40) } } };
  for (const html of [
    deployPage(),
    deployPage(patch, { ssh: { ...ssh, connected: false } }),
    deployPage(patch, { dirty: true }),
    deployPage(patch, { discovery: { ...discovery, allowed: false } }),
    deployPage({ ...patch, error: "SSH session changed" }),
  ])
    expect(html).not.toContain("Local Git");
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
const build: ProjectBuildView = {
  system: "cmake",
  location: "local",
  host: "linux/x64",
  source: "native",
  directory: "artifacts",
  commands: [
    ["cmake", "-S", ".", "-B", "@BUILD@", "-DLABEL=two words"],
    ["cmake", "--install", "@BUILD@", "--prefix", "@OUTPUT@"],
  ],
  outputs: ["bin/counter"],
  status: "ready",
  log: [],
};

it("previews local build commands and output paths without SSH or an available deployment path", () => {
  const html = deployPage({ build, blocked: "Choose a directory." }, { ssh: undefined });
  for (const label of [
    "Project build",
    "Ready to build",
    "CMake",
    "Extension host",
    "linux/x64",
    "native",
    "artifacts",
    "cmake -S . -B @BUILD@ &quot;-DLABEL=two words&quot;",
    "cmake --install @BUILD@ --prefix @OUTPUT@",
    "Expected outputs",
    "bin/counter",
    "Cross-compiling",
    "Build Project",
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(/disabled="">Build Project|Preview changes|Deploy Files|Connect via SSH/);
  expect(deployPage()).not.toContain("Project build");
  const hidden = deployPage({ build }, { discovery: { ...discovery, allowed: false } });
  expect(hidden).not.toMatch(/Project build|Build Project|linux\/x64|bin\/counter/);
});

it("blocks stale previews until local build success and requires saved settings", () => {
  const page = deployPage({ plan, build });
  expect(page).toContain('disabled="">Preview changes');
  expect(page).not.toMatch(/Deploy Files|bin\/show-metrics/);
  expect(deployPage({ build }, { dirty: true })).toContain('disabled="">Build Project');
  expect(deployPage({ build }, { discovery: { ...discovery, busy: "connect" } })).toContain(
    'disabled="">Build Project',
  );
  const invalid = deployPage({
    build: { ...build, status: "failed", commands: [], error: "Invalid build." },
  });
  expect(invalid).toContain("Invalid build.");
  expect(invalid).toContain('disabled="">Build Project');
});

it("identifies generated Python outputs and the custom build destination", () => {
  const wheel = deployPage({
    build: { ...build, system: "python", outputs: [], commands: [["python3", "-m", "pip", "wheel", "."]] },
  });
  expect(wheel).toContain("python3 -m pip wheel .");
  expect(wheel).toContain("All generated files");
  const custom = deployPage({
    build: { ...build, system: "custom", commands: [["./compile", "app directory", ""]] },
  });
  expect(custom).toContain("JETANVIL_OUTPUT_DIR");
  expect(custom).toContain("./compile &quot;app directory&quot; &quot;&quot;");
});

it("locks controls during a build while retaining cancellation and access to recent output", () => {
  const html = deployPage(
    {
      plan,
      build: { ...build, status: "building", log: ["step 1", "<linking>"] },
    },
    { discovery: { ...discovery, busy: "build" } },
  );
  expect(html).toContain("Building…");
  expect(html).toContain("Cancel build");
  expect(html).toContain('role="log" aria-label="Build log"');
  expect(html).toContain("step 1\n&lt;linking&gt;");
  expect(html).toContain("Open Output");
  for (const action of ["Change directory", "Preview changes", "Disconnect"])
    expect(html).toContain('disabled="">' + action);
  expect(html).not.toMatch(/Build Project|Deploy Files|config\/old.ini/);
  const starting = deployPage(
    { build: { ...build, status: "failed", error: "Previous failure", log: ["Old log"] } },
    { discovery: { ...discovery, busy: "build" } },
  );
  expect(starting).toContain("Waiting for build output…");
  expect(starting).not.toMatch(/Previous failure|Old log/);
});

it("publishes build results with file digests only after success and offers a separate deployment", () => {
  const completed: ProjectBuildView = {
    ...build,
    status: "built",
    fingerprint: "f".repeat(64),
    artifacts: [{ path: "artifacts/bin/counter", size: 512, sha256: "d".repeat(64) }],
    log: ["Installed"],
  };
  const built = deployPage({ build: completed });
  for (const label of [
    "Build succeeded",
    "Build artifacts · 1",
    "artifacts/bin/counter",
    "SHA-256",
    "d".repeat(64),
    "Fingerprint",
    "f".repeat(64),
    'class="primary">Preview changes',
  ])
    expect(built).toContain(label);
  expect(built).not.toMatch(/Expected outputs|Deploy Files/);
  expect(deployPage({ build: completed, plan })).toContain("Deploy Files");
  const failed = deployPage({
    plan,
    build: {
      ...completed,
      system: "custom",
      status: "failed",
      error: "Build <failed>",
      commands: [["tool", "<script>"]],
    },
  });
  expect(failed).toContain("Build &lt;failed&gt;");
  expect(failed).toContain("&lt;script&gt;");
  expect(failed).toContain("Build Project");
  expect(failed).not.toMatch(
    /<script>|disabled="">Build Project|Deploy Files|Fingerprint|artifacts\/bin\/counter/,
  );
});

it("target builds need SSH and never bypass the artifact check with a source-only deployment", () => {
  for (const system of ["colcon", "cmake"]) {
    const target = { ...build, system, location: "target" as const };
    const disconnected = deployPage({ build: target }, { ssh: undefined });
    expect(disconnected).toContain("ARM64 · SSH required");
    expect(disconnected).toContain('disabled="">Build Project');
    const page = deployPage({ plan, build: target });
    expect(page).toContain('disabled="">Preview changes');
    expect(page).toContain("Rebuild after reconnecting");
    expect(page).not.toMatch(/Source-only preview|Deploy Files|disabled="">Build Project/);
  }
});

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

it("requires a fresh build before using a stale deployment plan for a new process", () => {
  const page = processPage({}, {}, { ...deployed, build });
  expect(page).toContain('class="primary start" disabled=""');
  expect(page).toContain('disabled="">Open project shell');
  const live = processPage({ app: running }, {}, { ...deployed, build });
  expect(live).toContain('disabled="">Restart');
  expect(live).toContain('class="stop">Stop');
});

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
  for (const label of ["Show terminal", "Restart", "Stop", "Show project shell", "Close shell"])
    expect(html).toContain(">" + label + "</button>");
  expect(html).not.toMatch(/>Start<|>Debug<|>Open project shell</);
});

it("keeps remote launch, Python debugging and shell permissions independent", () => {
  const ready = processPage({});
  expect(ready).toMatch(/class="primary start"><svg[^]*?Start<\/button>/);
  expect(ready).toContain('class="secondary">Debug with pdb</button>');
  expect(ready).toContain('class="secondary">Open project shell</button>');
  const missing = processPage({
    entry: undefined,
    blocked: "Set runtime.entry",
    debugBlocked: "Set runtime.entry",
  });
  expect(missing.match(/Set runtime.entry/g)).toHaveLength(1);
  expect(missing).toContain('class="primary start" disabled=""');
  expect(missing).toContain('disabled="">Debug with pdb</button>');
  expect(missing).toContain('class="secondary">Open project shell</button>');
  const native = processPage({
    type: "binary",
    debugBlocked: "Python only",
    shellBlocked: "Shell is disabled",
  });
  expect(native).toContain('class="primary start"><svg');
  expect(native).toContain('disabled="">Debug with pdb</button>');
  expect(native).toContain('disabled="">Open project shell</button>');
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
    expect(html).toContain('disabled="">Open project shell</button>');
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
  for (const label of ["Show terminal", "Restart", "Stop", "Show project shell", "Close shell"])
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
  expect(lost).not.toMatch(/PID 4312|>Debug<|>Start<|>Restart<|>Stop<|>Open project shell</);
  const restricted = processPage({ app: running }, { discovery: { ...discovery, allowed: false } });
  expect(restricted).not.toMatch(/member-process|Remote processes|PID 4312|Project shell|>Start<|>Stop</);
});

it("provides progress and cancellation while rechecking a process request", () => {
  const html = processPage({}, { discovery: { ...discovery, busy: "process" } });
  expect(html).toContain("Checking release and process…");
  expect(html).toContain(">Cancel</button>");
});

it("shows the reviewed ROS package order offline and the verified provider release only in a trusted workspace", () => {
  const ros = { enabled: true, distribution: "humble", domainId: 42 };
  const html = deployPage(
    {
      ros: {
        ...ros,
        overlay: "ros",
        workspace: {
          source: "src",
          packages: [
            {
              name: "types",
              path: "src/types",
              buildType: "ament_cmake",
              dependencies: [],
              external: ["rosidl_default_generators"],
            },
            {
              name: "reader",
              path: "src/reader",
              buildType: "ament_python",
              dependencies: ["types"],
              external: ["rclpy"],
            },
          ],
        },
      },
    },
    { ssh: undefined },
  );
  for (const label of [
    "Package build order",
    "src/types",
    "src/reader",
    "rosidl_default_generators",
    "After types",
    "Domain ID",
    "/opt/ros/humble",
    "Release overlay",
  ])
    expect(html).toContain(label);
  const client = { ...ros, provider: "sensors", releaseId: "c".repeat(64) };
  const dashboard = deployPage({ ros: client });
  expect(dashboard).toContain("ROS 2 client");
  expect(dashboard).toContain("sensors");
  expect(dashboard).toContain(client.releaseId);
  expect(deployPage({ ros: client }, { discovery: { ...discovery, allowed: false } })).not.toMatch(
    /ROS 2 client|sensors/,
  );
});

it("separates VS Code debugging and terminal debugging", () => {
  const binary = processPage({ type: "binary", debugBlocked: "Python only" });
  expect(binary).toContain('class="secondary">Debug in VS Code</button>');
  expect(binary).toContain('disabled="">Debug with pdb</button>');
  const debug = processPage({ app: { ...running, mode: "debug", native: "cpp", paused: true } });
  for (const text of ["Paused", "C++ · VS Code debugger", "Adapter PID", "Show Run and Debug", "Call Stack"])
    expect(debug).toContain(text);
  expect(debug).not.toContain("(Pdb)");
});

it("offers link-only updates on previously verified deployments", () => {
  const current = { ...plan, current: true, needed: [], removed: [] };
  const link = deployPage({ linkName: "comm_node", plan: { ...current, linkPending: true } });
  expect(link).toContain("~/JetAnvil/comm_node");
  expect(link).toContain("Change link name");
  expect(link).toContain("Update Project Link");
  expect(link).not.toContain("Deploy Files");
  expect(deployPage({ plan: { ...current, linkUpdated: true, uploaded: [] } })).toContain(
    "Project link updated",
  );
});
