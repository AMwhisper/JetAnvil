import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { parseProject, type TaskName } from "@jetanvil/core";
import type { Execution, InferenceSummary } from "@jetanvil/controller";
import { initialView, Inputs } from "../src/model.ts";
import { PreviewService } from "../src/preview.ts";
import type {
  ArtifactView,
  DeploymentView,
  DeviceReport,
  Discovery,
  EngineView,
  Scenario,
  VideoView,
  ViewState,
} from "../src/protocol.ts";
import { Workspace } from "../webview-ui/workspace.tsx";

const resource = join(import.meta.dirname, "../dist/data");
const service = new PreviewService(resource);
const yaml = readFileSync(join(resource, "jetanvil.yaml"), "utf8");
const project = parseProject(yaml);
const dev = project.defaultEnvironment;
const release = "orin-nano-release";

function stateFor(environment: string, scenario: Scenario, tasks: TaskName[] = ["deploy"]): ViewState {
  const inputs = new Inputs();
  const binding = { kind: "simulation" as const, scenario };
  inputs.set(environment, binding);
  return {
    ...initialView(project, environment, inputs, tasks, 1, false, "plan"),
    loading: false,
    preview: service.preview({ id: 1, yaml, environment, tasks, binding }),
  };
}

const render = (state: ViewState) =>
  renderToStaticMarkup(
    <Workspace
      state={state}
      send={() => {
        throw new Error("Render should be read-only");
      }}
    />,
  );

it("distinguishes standalone builds from deployment and preserves dependency evidence", () => {
  const build = render(stateFor(dev, "first", ["build"]));
  expect(build).toContain("Add 41 packages");
  expect(build).toContain("/usr/src/tensorrt/bin/trtexec");
  expect(build).not.toContain("Waiting for the new engine");
  const state = stateFor(dev, "after-release");
  const plan = render(state);
  expect(plan).toContain("Simulation");
  expect(plan).toContain("Add 6 packages");
  expect(plan).toContain("Waiting for the new engine digest");
  const inspector = render({ ...state, tab: "dependencies" });
  expect(inspector).toContain("provider:nvidia:trtexec");
  expect(inspector).toContain("depends_on(libnvinfer-lean10)");
});

it("shows only the release tasks and the corresponding inherited source lines", () => {
  const state = stateFor(release, "model-changed");
  const blocked = render(state);
  expect(blocked).toContain("Plan blocked");
  expect(blocked).toContain("incompatible");
  expect(blocked).not.toContain("Build");
  expect(blocked).not.toContain("New <b>0");
  const config = render({ ...state, tab: "configuration" });
  expect(config).toContain("orin-nano-release · line 36");
  expect(config).toContain("defaults · line 23");
});

it("keeps Run and Verify independent and distinguishes reusable outputs from new work", () => {
  const combined = render(stateFor(dev, "repeat", ["run", "verify"]));
  expect(combined.match(/>Reuse</g)).toHaveLength(3);
  expect(combined.match(/Explicit request/g)).toHaveLength(2);
  expect(combined.match(/<dd>Deploy<\/dd>/g)).toHaveLength(2);
  expect(combined).toContain('class="sibling"');
});

it("offers explicit inputs and escapes untrusted labels and diagnostics", () => {
  const state = initialView(project, dev, new Inputs(), ["configure"], 1, true, "plan");
  const unbound = render({ ...state, loading: false });
  expect(unbound).toContain("Select a device input");
  expect(unbound).not.toContain("First deployment");
  const unsafe = "<script>throw 42</script>";
  const error = render({ ...state, loading: false, project: unsafe, error: unsafe });
  expect(error).toContain("&lt;script&gt;");
  expect(error).not.toContain("<script>");
});

const active: Execution = {
  id: "tracking-123",
  project: project.name,
  environment: dev,
  requested: ["deploy"],
  startedAt: 10000,
  status: "running",
  tasks: [
    { id: "configure", status: "succeeded", startedAt: 10000, finishedAt: 10055, exitCode: 0 },
    { id: "prepare", status: "skipped" },
    { id: "build", status: "running", startedAt: 10090 },
    { id: "deploy", status: "pending" },
  ],
  logs: [
    { sequence: 3, timestamp: 10004, stream: "system", text: "Rehearsal started" },
    { sequence: 4, timestamp: 10114, task: "build", stream: "stdout", text: "<script>Test</script>" },
    { sequence: 5, timestamp: 10117, task: "build", stream: "stderr", text: "Warning" },
  ],
  droppedLogs: 2,
};

it("offers local rehearsal only for an enabled, valid plan", () => {
  const state = stateFor(dev, "after-release");
  const ready = render({ ...state, canExecute: true });
  expect(ready).toContain("Run rehearsal");
  expect(ready).toContain("simulated artifacts");
  expect(ready).not.toContain("Rehearsal started");
  const disabled = render({ ...state, canExecute: false, executionHint: "Trust the workspace first." });
  expect(disabled).toContain("Trust the workspace first.");
  expect(disabled).not.toContain("Run rehearsal");
  const blocked = render({ ...stateFor(release, "model-changed"), canExecute: true });
  expect(blocked).not.toContain("Run rehearsal");
  const unavailable = render({ ...state, tab: "execution", canExecute: false });
  expect(unavailable).toContain("No rehearsal yet");
  expect(unavailable).not.toContain("Run rehearsal");
});

it("streams timestamped, escaped output, separates task outcomes and locks input changes during execution", () => {
  const state = stateFor(dev, "first");
  const running = render({ ...state, tab: "execution", execution: active, canExecute: false });
  expect(running).toContain("Running");
  expect(running).toContain("Skipped");
  expect(running).toContain("Cancel");
  expect(running).not.toContain("Run rehearsal");
  expect(running).toMatch(/<select disabled="" aria-label="Preview task"/);
  expect(running).toMatch(/<select disabled="" aria-label="Simulation scenario"/);
  expect(running).toMatch(/<button disabled="" aria-label="Refresh preview"/);
  expect(running).toMatch(/<button class="link" disabled="" title="Switch environment"/);
  expect(running).toContain('role="log"');
  expect(running).toContain("Local time");
  expect(running).toContain(new Date(10114).toTimeString().slice(0, 8) + ".114</time>");
  expect(running).toContain("2 earlier lines omitted");
  expect(running).toContain("Open Output");
  expect(running).toContain("&lt;script&gt;Test&lt;/script&gt;");
  expect(running).not.toContain("<script>");
  for (const stream of ["system", "stdout", "stderr"])
    expect(running).toContain('class="log-row ' + stream + '"');
  const canceling = render({ ...state, tab: "execution", execution: { ...active, status: "canceling" } });
  expect(canceling).toContain("Canceling…");
  expect(canceling).toMatch(/class="stop" disabled=""/);
  const canceled = render({
    ...state,
    tab: "execution",
    execution: { ...active, status: "canceled" },
    canExecute: true,
  });
  expect(canceled).toContain("Canceled");
  expect(canceled).toContain("Run rehearsal");
  expect(canceled).not.toContain('class="stop"');
  expect(canceled).not.toContain("<select disabled");
});

it("explains skipped release tasks without exposing internal reason codes", () => {
  const state = stateFor(release, "repeat");
  const execution: Execution = {
    ...active,
    environment: release,
    status: "succeeded",
    finishedAt: 10055,
    tasks: [
      active.tasks[0]!,
      { id: "prepare", status: "skipped", reason: "installed" },
      { id: "deploy", status: "skipped", reason: "verified-output" },
    ],
    logs: [],
    droppedLogs: 0,
  };
  const done = render({ ...state, tab: "execution", execution, canExecute: true });
  expect(done).toContain("Succeeded");
  expect(done).toContain("All required packages are present.");
  expect(done).toContain("Fingerprint and output digest match.");
  expect(done).not.toContain("verified-output");
  expect(done).not.toContain("Build");
});

it("keeps failures visible with the exit code, blocked dependents and a separate preview", () => {
  const state = stateFor(dev, "first");
  const execution: Execution = {
    ...active,
    status: "failed",
    finishedAt: 10420,
    error: "Local task failed",
    tasks: [
      ...active.tasks.slice(0, 2),
      { id: "build", status: "failed", exitCode: 7 },
      { id: "deploy", status: "blocked", reason: "Build failed" },
    ],
  };
  const failed = render({ ...state, tab: "execution", execution, canExecute: true });
  expect(failed).toContain("Exit code 7");
  expect(failed).toContain("Build failed");
  expect(failed).toContain("420 ms");
  expect(failed).toContain("Run rehearsal");
  expect(failed).not.toContain("Cancel");
  const plan = render({ ...state, tab: "plan", execution });
  expect(plan).toContain("Waiting for the new engine digest");
  expect(plan).not.toContain("Exit code 7");
});

const discovery: Discovery = {
  allowed: true,
  devices: [
    { id: "local", label: "Local host", architecture: "amd64" },
    { id: "orin-sample", label: "Orin Nano 8GB sample", architecture: "arm64" },
  ],
};

function inspected(report: Partial<DeviceReport> = {}, tasks: TaskName[] = ["prepare"]): ViewState {
  const observation = JSON.parse(readFileSync(join(resource, "../runner/orin-sample.json"), "utf8"));
  const binding = { kind: "runner", deviceId: "orin-sample", observation } as const;
  const inputs = new Inputs();
  inputs.set(dev, binding);
  const preview = service.preview({ id: 1, yaml, environment: dev, tasks, binding });
  const device: DeviceReport = { ...preview.report!, ...report };
  return {
    ...initialView(project, dev, inputs, tasks, 1, false, "device"),
    loading: false,
    source: { kind: "runner", deviceId: device.deviceId },
    discovery,
    preview: { ...preview, report: device },
  };
}

it("shows explicit discovery and inspection even on a blocked plan or in Restricted Mode", () => {
  const blocked = stateFor(release, "model-changed");
  const page = render({
    ...blocked,
    tab: "device",
    discovery: { allowed: false, devices: [discovery.devices[1]!] },
  });
  expect(page).toContain("Device inspection");
  expect(page).toContain("Read-only");
  expect(page).toContain("Discover devices");
  expect(page).toContain("Restricted Mode");
  expect(page).toContain('aria-label="Inspect Orin Nano 8GB sample"');
  expect(page).not.toContain('aria-label="Inspect Local host"');
  expect(page).not.toContain("Plan blocked");
  const unbound = initialView(project, dev, new Inputs(), ["configure"], 9, false, "plan");
  expect(render({ ...unbound, loading: false })).toContain("Discover devices");
});

it("compares both environments, differentiates usable from nominal memory and labels simulated evidence", () => {
  const state = inspected();
  const page = render(state);
  for (const text of [
    "Simulated",
    "Project target",
    new Date("2025-07-01T00:00:00Z").toLocaleString("sv-SE") + "</time>",
    "36.4.4",
    "7620 MiB",
    "8192 MiB",
    "12.0 GiB",
    "39 · complete",
    "Inspection notes",
    "5 of 8 providers verified",
    "New <b>6</b>",
    "New <b>0</b>",
    "Reuse <b>39</b>",
    "Inspect dependencies",
    "Digest match",
    "Package missing",
    "libnvinfer10",
    "10.3.0.30-1+cuda12.5",
    "/usr/src/tensorrt/bin/trtexec",
  ])
    expect(page).toContain(text);
  expect(page).toContain('aria-label="Refresh Orin Nano 8GB sample"');
  expect(page).toContain('title="Switch to orin-nano-release"');
  expect(page).not.toContain("Run rehearsal");
  const plan = render({ ...state, tab: "plan", canExecute: true });
  expect(plan).toContain("Simulated Orin Nano");
  expect(plan).not.toContain("Run rehearsal");
});

it("keeps the full comparison separate from a narrower task scope", () => {
  const state = inspected({}, ["configure"]);
  const page = render(state);
  expect(page).toContain("New <b>6</b>");
  expect(page).toContain("Preview Prepare");
  expect(page).not.toContain("Inspect dependencies");
  expect(render({ ...state, tab: "plan" })).not.toContain("New <b>6</b>");
});

it("keeps host diagnostics visible and escapes runner-controlled strings without exposing the package inventory", () => {
  const unsafe = "<script>bad()</script>";
  const state = inspected({
    deviceId: "local",
    model: unsafe,
    architecture: "amd64",
    inventory: "partial",
    warnings: [unsafe],
    environments: [{ name: dev, matched: false, diagnostics: ["Expected arm64, found amd64", unsafe] }],
    capabilities: [],
  });
  const page = render({ ...state, discovery: { ...discovery, error: unsafe } });
  for (const text of [
    "Local observation",
    "Blocked",
    "39 · partial",
    "Expected arm64, found amd64",
    "1 more issue",
    "&lt;script&gt;",
    "No matching provider evidence",
  ])
    expect(page).toContain(text);
  expect(page).not.toContain("<script>");
  expect(page).not.toContain("New <b>");
  expect(page).not.toContain("libnvinfer10");
  const stale = render({ ...state, source: { kind: "runner", deviceId: "orin-sample" } });
  expect(stale).not.toContain("Local observation");
  expect(stale).not.toContain("Expected arm64");
});

it("offers cancellation and locks inputs while discovering or inspecting a device", () => {
  const state = inspected();
  const probing = render({ ...state, discovery: { ...discovery, busy: "inspect" } });
  expect(probing).toContain("Inspecting device…");
  expect(probing).toContain("Cancel");
  expect(probing).toMatch(/aria-label="Inspect Local host" disabled/);
  expect(probing).toMatch(/class="link" disabled="" title="Switch to orin-nano-release"/);
  const plan = render({
    ...stateFor(dev, "first"),
    canExecute: true,
    discovery: { ...discovery, busy: "discover" },
  });
  expect(plan).toContain("Discovering devices…");
  expect(plan).not.toContain("Run rehearsal");
  expect(plan).toMatch(/<select disabled="" aria-label="Preview task"/);
  expect(plan).toMatch(/<button disabled="" aria-label="Refresh preview"/);
});

const host = "jetson-lab";
const path = "~/.jetanvil/workspaces/00000000000000000000000000000000/" + dev;
const remote = (deviceId: DeviceReport["deviceId"] = "orin-sample"): ViewState => ({
  ...inspected({ deviceId }),
  source: { kind: "runner", deviceId, sshHost: host },
  ssh: {
    connected: true,
    host,
    workspace: { environment: dev, path, state: "missing", changed: false },
    canPrepare: true,
  },
});

it("uses native prompts for SSH and hides host information in Restricted Mode", () => {
  const state = inspected();
  const before = render({ ...state, ssh: { connected: false } });
  expect(before).toContain("Connect via SSH");
  expect(before).not.toContain("Reconnect");
  expect(before).not.toContain("Remote workspace");
  expect(before).not.toContain("<input");
  const previous = render({ ...state, ssh: { connected: false, host, error: "<script>bad()</script>" } });
  expect(previous).toContain("Reconnect");
  expect(previous).toContain("Disconnected");
  expect(previous).toContain("&lt;script&gt;");
  expect(previous).not.toContain("<script>");
  const restricted = render({
    ...state,
    ssh: { connected: false, host },
    discovery: { allowed: false, devices: [] },
  });
  expect(restricted).not.toContain("Connect via SSH");
  expect(restricted).not.toContain("Reconnect");
  expect(restricted).not.toContain(host);
});

it("identifies real SSH observations and simulated samples across tabs", () => {
  const state = remote("local");
  const page = render(state);
  expect(page).toContain("SSH observation");
  expect(page).toContain("Discover over SSH");
  expect(page).toContain("Disconnect");
  expect(page).toContain('aria-label="Refresh SSH host"');
  expect(page).not.toContain("Local host");
  expect(page).not.toContain("Local observation");
  const sample = remote();
  const simulated = render(sample);
  expect(simulated).toContain("Simulated over SSH");
  expect(simulated).toContain("even for this simulated device");
  expect(simulated).toContain("Source files and model data stay local.");
  expect(simulated).toContain("Prepare workspace");
  expect(simulated).toContain("Check status");
  expect(simulated).toContain(path);
  expect(simulated).not.toContain("Run rehearsal");
  for (const tab of ["plan", "dependencies", "configuration"] as const) {
    const page = render({ ...sample, tab });
    expect(page).toContain("Simulated Orin Nano over SSH");
    expect(page).toContain(host);
  }
});

it("reflects verified workspace state and prevents stale or mismatched writes", () => {
  const state = remote();
  const sha256 = "a".repeat(64);
  const stale = render({
    ...state,
    ssh: { ...state.ssh!, workspace: { environment: dev, path, state: "stale", changed: false, sha256 } },
  });
  expect(stale).toContain("Out of date");
  expect(stale).toContain("Update workspace");
  expect(stale).toContain(sha256);
  const ready = render({
    ...state,
    ssh: { ...state.ssh!, workspace: { environment: dev, path, state: "ready", changed: true, sha256 } },
  });
  expect(ready).toContain("Ready");
  expect(ready).toContain(sha256);
  expect(ready).not.toContain("Prepare workspace");
  expect(ready).not.toContain("Update workspace");
  for (const changed of [
    { ...state, dirty: true },
    { ...state, ssh: { ...state.ssh!, canPrepare: false } },
    { ...state, ssh: { ...state.ssh!, workspace: undefined } },
    { ...state, environment: release },
    {
      ...state,
      preview: {
        ...state.preview!,
        report: {
          ...state.preview!.report!,
          environments: [{ name: dev, matched: false, diagnostics: ["Blocked"] }],
        },
      },
    },
  ])
    expect(render(changed)).not.toContain("Prepare workspace");
  const hidden = render({ ...state, ssh: { ...state.ssh!, host: "different-host" } });
  expect(hidden).not.toContain(path);
  expect(hidden).not.toContain("Environment match");
  expect(hidden).not.toContain("Remote workspace");
  const blocked = render({
    ...state,
    ssh: { ...state.ssh!, canPrepare: false, workspaceHint: "Save the project first." },
  });
  expect(blocked).toContain("Save the project first.");
});

it("locks SSH actions and supports cancellation while a connection or workspace operation is in flight", () => {
  const state = remote();
  for (const busy of ["connect", "workspace"] as const) {
    const page = render({ ...state, discovery: { ...discovery, busy } });
    expect(page).toContain("Cancel");
    expect(page).toMatch(/disabled="">Disconnect/);
    expect(page).toMatch(/disabled="">Prepare workspace/);
    expect(page).toMatch(/disabled="">Check status/);
    expect(page).not.toContain("Run rehearsal");
  }
});

const devArtifacts: ArtifactView = {
  sample: false,
  sources: [
    { role: "model", path: "models/yolov8.onnx" },
    { role: "application", path: "bin/yolov8-onnx" },
  ],
};
const delta: NonNullable<ArtifactView["plan"]> = {
  current: false,
  needed: ["model"],
  files: [
    { role: "model", size: 8192, sha256: "c".repeat(64) },
    { role: "application", size: 256, sha256: "d".repeat(64) },
  ],
};

function withArtifacts(artifacts: ArtifactView, environment = dev): ViewState {
  const state = remote();
  return {
    ...state,
    environment,
    ssh: {
      ...state.ssh!,
      workspace: { environment, path: path.replace(dev, environment), state: "ready", changed: false },
      artifacts,
    },
  };
}

it("shows project file pickers only for an eligible workspace and discloses writes to a simulated target", () => {
  const state = withArtifacts(devArtifacts);
  const page = render(state);
  expect(page).toContain('aria-label="Choose file for ONNX model"');
  expect(page).toContain('aria-label="Choose file for Application"');
  expect(page).toContain("Preview changes");
  expect(page).toContain("even for this simulated device");
  expect(page).not.toContain("Demo files");
  expect(page).not.toContain("Sync artifacts");
  for (const changed of [
    { ...state, dirty: true },
    { ...state, environment: release },
    { ...state, discovery: { ...discovery, allowed: false } },
    { ...state, ssh: { ...state.ssh!, connected: false } },
    { ...state, ssh: { ...state.ssh!, workspace: { ...state.ssh!.workspace!, state: "stale" as const } } },
  ])
    expect(render(changed)).not.toContain("Artifact sync");
});

it("identifies release demo files, with no file picker or implicit sync", () => {
  const page = render(
    withArtifacts(
      {
        sample: true,
        sources: [
          { role: "application", path: "bin/yolov8-onnx" },
          { role: "engine", path: "engines/yolov8.engine" },
        ],
      },
      release,
    ),
  );
  expect(page).toContain("Demo files");
  expect(page).toContain("cannot run inference");
  expect(page).toContain("TensorRT engine");
  expect(page).toContain("engines/yolov8.engine");
  expect(page).not.toContain("ONNX model");
  expect(page).not.toContain("Choose file");
  expect(page).not.toContain("Sync artifacts");
});

it("reports per-file digests, deltas, manifest-only changes and the verified sync result", () => {
  const plan = (changes: Partial<typeof delta>) =>
    render(withArtifacts({ ...devArtifacts, plan: { ...delta, ...changes } }));
  const preview = plan({});
  expect(preview).toContain("8.0 KiB to upload");
  expect(preview).toContain("256 B verified");
  expect(preview).toContain("Sync artifacts");
  for (const file of delta.files) expect(preview).toContain(file.sha256);
  const manifest = plan({ needed: [] });
  expect(manifest).toContain("Manifest update only");
  expect(manifest).toContain("Sync artifacts");
  const synced = plan({ current: true, needed: [], uploaded: ["model"] });
  expect(synced).toContain("Up to date");
  expect(synced).toContain("8.0 KiB uploaded · 256 B skipped");
  expect(synced).not.toContain("Sync artifacts");
  const checked = plan({ current: true, needed: [] });
  expect(checked).not.toContain("uploaded");
  expect(checked).not.toContain("Sync artifacts");
});

it("offers cancellation during transfers, locks file selection and never syncs a failed preview", () => {
  for (const [phase, label] of [
    ["hash", "Hashing"],
    ["upload", "Uploading"],
    ["verify", "Verifying"],
  ] as const) {
    const state = withArtifacts({
      ...devArtifacts,
      plan: delta,
      progress: { phase, role: "model", bytes: 4096, total: 8192 },
    });
    const page = render({ ...state, discovery: { ...discovery, busy: "artifacts" } });
    expect(page).toContain(label + " ONNX model");
    expect(page).toContain("4.0 KiB / 8.0 KiB");
    expect(page).toContain("<progress");
    expect(page).toContain("Cancel");
    expect(page).toMatch(/disabled="">Preview changes/);
    expect(page).toMatch(/disabled="">Choose file/);
    expect(page).not.toContain("Sync artifacts");
  }
  const failed = render(withArtifacts({ ...devArtifacts, plan: delta, error: "<script>retry</script>" }));
  expect(failed).toContain("&lt;script&gt;retry&lt;/script&gt;");
  expect(failed).not.toContain("Sync artifacts");
  expect(failed).toContain("Preview changes");
});

it("permits staging files while keeping engine compatibility visibly unresolved", () => {
  const state = withArtifacts(
    {
      sample: false,
      sources: [
        { role: "application", path: "bin/app" },
        { role: "engine", path: "engines/model.engine" },
      ],
    },
    release,
  );
  const report = structuredClone(state.preview!.report!);
  Object.assign(
    report.environments.find((e) => e.name === release)!,
    { matched: false, stagingOnly: true, diagnostics: ["Engine not yet verified."] },
  );
  const page = render({ ...state, preview: { ...state.preview!, report } });
  expect(page).toContain("Check required");
  expect(page).toContain("Check compatibility with the application");
  expect(page).toContain("Preview changes");
});

function withEngine(engine: EngineView, environment = dev): ViewState {
  const state = withArtifacts(
    environment === dev
      ? devArtifacts
      : {
          sample: engine.mode === "simulation",
          sources: [
            { role: "application", path: "bin/yolov8-onnx" },
            { role: "engine", path: "engines/yolov8.engine" },
          ],
        },
    environment,
  );
  const deviceId = engine.mode === "simulation" ? "orin-sample" : "local";
  return {
    ...state,
    source: { kind: "runner", deviceId, sshHost: host },
    preview: { ...state.preview!, report: { ...state.preview!.report!, deviceId } },
    discovery: { ...discovery, busy: engine.job?.status === "running" ? "engine" : undefined },
    ssh: { ...state.ssh!, engine },
  };
}

it("distinguishes native and simulated builds and leaves unavailable actions hidden", () => {
  const state = withEngine({ mode: "native", actions: ["build"] });
  const page = render(state);
  expect(page).toContain("Build FP16 engine");
  expect(page).toContain("trtexec --fp16 --skipInference");
  expect(page).toContain("Use only trusted files");
  expect(page).not.toContain("Simulate build");
  expect(page).not.toContain("Verify digest");
  expect(page).not.toContain("<input");
  const sample = render(withEngine({ mode: "simulation", actions: ["build"] }));
  expect(sample).toContain("Simulate build");
  expect(sample).toContain("Simulated engines cannot run inference");
  expect(sample).not.toContain("Build FP16 engine");
  const blocked = render(withEngine({ mode: "native", actions: [], hint: "Sync the ONNX model first." }));
  expect(blocked).toContain("Sync the ONNX model first.");
  expect(blocked).not.toContain("Build FP16 engine");
  expect(render({ ...state, dirty: true })).not.toContain("Remote engine");
  expect(render({ ...state, environment: release })).not.toContain("Remote engine");
  expect(render({ ...state, discovery: { ...discovery, allowed: false } })).not.toContain("Remote engine");
});

it("offers reuse and external verification separately and discloses the limits of a digest match", () => {
  const page = render(
    withEngine({ mode: "native", actions: ["reuse", "verify"], sourceEnvironment: dev }, release),
  );
  expect(page).toContain("Reuse engine");
  expect(page).toContain("from <code>" + dev + "</code>");
  expect(page).toContain("without recompiling");
  expect(page).toContain("Verify digest");
  expect(page).toContain("does not confirm runtime compatibility");
  expect(page).not.toContain("Build FP16 engine");
  expect(page).not.toContain("trtexec --fp16");
});

const engineJob: NonNullable<EngineView["job"]> = {
  operation: "build",
  status: "running",
  dropped: 1,
  logs: [
    { sequence: 2, stream: "system", text: "Launching compiler" },
    { sequence: 3, stream: "stdout", text: "Reading model" },
    { sequence: 4, stream: "stderr", text: "<script>do not run</script>" },
  ],
};

it("streams engine logs without inventing timestamps, exposes cancellation and locks concurrent operations", () => {
  const page = render(withEngine({ mode: "native", actions: ["build"], job: engineJob }));
  expect(page).toContain("Build · Running");
  expect(page).toContain("Cancel");
  expect(page).toContain("1 earlier line omitted");
  expect(page).toContain("Reading model");
  expect(page).toContain("&lt;script&gt;");
  expect(page).not.toContain("<script>");
  expect(page).toContain('aria-label="Engine log"');
  expect(page).toContain("Open Output");
  expect(page).toMatch(/disabled=""[^>]*>Build FP16 engine/);
  expect(page).toMatch(/disabled="">Preview changes/);
  expect(page).toMatch(/disabled="">Disconnect/);
});

it("shows verified result metadata only after success and keeps failures and cancellations visible", () => {
  const result = {
    operation: "build",
    mode: "simulation",
    cached: true,
    sha256: "a".repeat(64),
    fingerprint: "b".repeat(64),
    path: "engines/dev.engine",
    size: 67,
  } as const;
  const renderJob = (status: "succeeded" | "failed" | "canceled", error?: string) =>
    render(
      withEngine({ mode: "simulation", actions: ["build"], job: { ...engineJob, status, result, error } }),
    );
  const page = renderJob("succeeded");
  for (const text of [
    "Build · Succeeded",
    "Simulated result",
    "Cache hit",
    "SHA-256 verified",
    result.sha256,
    result.fingerprint,
    result.path,
    "67 B",
  ])
    expect(page).toContain(text);
  const failed = renderJob("failed", "<b>Input changed</b>");
  expect(failed).toContain("Build · Failed");
  expect(failed).toContain("&lt;b&gt;Input changed&lt;/b&gt;");
  expect(failed).not.toContain(result.sha256);
  const canceled = renderJob("canceled");
  expect(canceled).toContain("Build · Canceled");
  expect(canceled).not.toContain("SHA-256 verified");
  expect(canceled).not.toContain('class="stop"');
});

const deployCandidate: DeploymentView = {
  source: "reuse",
  sourceEnvironment: dev,
  mode: "simulation",
  completed: [],
  actions: ["check"],
  engineSha256: "5".repeat(64),
  applicationSha256: "6".repeat(64),
  fingerprint: "7".repeat(64),
};

function withDeployment(changes: Partial<DeploymentView> = {}): ViewState {
  const deployment = { ...deployCandidate, ...changes };
  const state = withEngine(
    { mode: deployment.mode, actions: ["reuse", "verify"], sourceEnvironment: dev },
    release,
  );
  return {
    ...state,
    ssh: { ...state.ssh!, deployment },
    discovery: { ...discovery, busy: deployment.job?.status === "running" ? "deployment" : undefined },
  };
}

const deployResult = {
  mode: "simulation",
  operation: "verify",
  engineSha256: deployCandidate.engineSha256!,
  applicationSha256: deployCandidate.applicationSha256!,
  fingerprint: deployCandidate.fingerprint!,
  compatible: true,
  cached: false,
  runId: "f".repeat(32),
  resultSha256: "8".repeat(64),
  summary: { frames: 1, detections: 0, latencyMs: 3.25, maxScore: 0 },
} as const;

it("shows the selected engine and parent application, and gates repeated deployment steps independently", () => {
  const page = render(withDeployment());
  expect(page).toContain("Remote deployment");
  expect(page).toContain("Reused engine");
  expect(page).toContain("Application from <code>" + dev + "</code>");
  expect(page).toContain("never executes the uploaded application");
  expect(page).toContain(deployResult.applicationSha256);
  expect(page).toContain(deployResult.engineSha256);
  expect(page).toContain(deployResult.fingerprint);
  expect(page).toMatch(/<button aria-current="step"[^>]*>[^<]*<span[^>]*>1<\/span><span>Check compatibility/);
  expect(page.match(/disabled="" aria-describedby="deployment-scope"/g)).toHaveLength(3);
  const repeat = render(
    withDeployment({ completed: ["check", "deploy"], actions: ["check", "deploy", "run"] }),
  );
  expect(repeat.match(/disabled="" aria-describedby="deployment-scope"/g)).toHaveLength(1);
  expect(repeat).toContain("Run inference");
  expect(repeat).toContain("Verify result");
  expect(repeat).not.toContain("Result verified");
  const blocked = render(withDeployment({ actions: [], hint: "Verify the runtime providers." }));
  expect(blocked).toContain("Verify the runtime providers.");
  expect(blocked.match(/disabled="" aria-describedby="deployment-scope"/g)).toHaveLength(4);
  const state = withDeployment();
  expect(render({ ...state, dirty: true })).not.toContain("Remote deployment");
  expect(render({ ...state, environment: dev })).not.toContain("Remote deployment");
  expect(render({ ...state, discovery: { allowed: false, devices: [] } })).not.toContain("Remote deployment");
});

it("separates native compatibility from an external engine digest and keeps initial inspection evidence", () => {
  const state = withDeployment({
    mode: "native",
    source: "verify",
    sourceEnvironment: release,
    actions: ["check", "deploy"],
    completed: ["check"],
  });
  const report = structuredClone(state.preview!.report!);
  Object.assign(
    report.environments.find((e) => e.name === release)!,
    { matched: false, stagingOnly: true, diagnostics: ["Engine was unknown."] },
  );
  const page = render({ ...state, preview: { ...state.preview!, report } });
  expect(page).toContain("Uploaded engine");
  expect(page).toContain("asks for confirmation");
  expect(page).toContain("YOLOv8 tensor shapes");
  expect(page).toContain("Checked");
  expect(page).toContain("At inspection · Engine was unknown.");
  expect(page).not.toContain("Check required");
  expect(page).not.toContain("Deployment stays blocked");
});

it("keeps deployment logs and cancellation distinct from engine actions and hides stale successful results", () => {
  for (const status of ["running", "failed", "canceled"] as const) {
    const page = render(
      withDeployment({
        actions: ["check", "deploy", "run"],
        completed: ["check", "deploy"],
        job: {
          operation: "run",
          status,
          logs: engineJob.logs,
          dropped: 1,
          result: deployResult,
          error: status === "failed" ? "<b>run failed</b>" : undefined,
        },
      }),
    );
    expect(page).toContain('aria-label="Deployment log"');
    expect(page).toContain("1 earlier line omitted");
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain(deployResult.runId);
    if (status === "running") {
      expect(page).toContain("Run inference · Running");
      expect(page).toContain("Cancel");
      expect(page).toMatch(/disabled=""[^>]*>Reuse engine/);
      expect(page).toMatch(/disabled="">Preview changes/);
    } else {
      expect(page).not.toContain('class="stop"');
      if (status === "failed") expect(page).toContain("&lt;b&gt;run failed&lt;/b&gt;");
    }
  }
});

it("reports one synthetic frame, preserves zero scores and distinguishes running from result verification", () => {
  for (const operation of ["run", "verify"] as const) {
    const actions: DeploymentView["actions"] = ["check", "deploy", "run", "verify"];
    const page = render(
      withDeployment({
        actions,
        completed: operation === "run" ? actions.slice(0, 3) : actions,
        job: {
          operation,
          status: "succeeded",
          logs: [],
          dropped: 0,
          result: { ...deployResult, operation },
        },
      }),
    );
    for (const text of [
      "Simulated inference",
      "1 synthetic frame",
      "Detections</dt><dd>0",
      "3.25 ms",
      "Max score</dt><dd>0",
      deployResult.runId,
      deployResult.resultSha256,
    ])
      expect(page).toContain(text);
    if (operation === "run") {
      expect(page).toContain("Awaiting verification");
      expect(page).not.toContain("Result verified");
    } else expect(page).toContain("Result verified");
  }
});

const image: NonNullable<DeploymentView["image"]> = {
  name: "coffee.png",
  width: 600,
  height: 400,
  scaledWidth: 640,
  scaledHeight: 427,
  left: 0,
  top: 106,
  sha256: "9".repeat(64),
  preview: "data:image/png;base64,iVBORw0KGgo=",
};
const imageSummary: InferenceSummary = {
  frames: 1,
  detections: 2,
  maxScore: 0.94,
  latencyMs: 1.5,
  imageSha256: image.sha256,
  boxes: [
    { classId: 41, score: 0.94, x1: 184, y1: 125, x2: 436, y2: 436 },
    { classId: 44, score: 0.78, x1: 347, y1: 176, x2: 453, y2: 454 },
  ],
  timingsMs: [1.4, 1.7, 1.5, 1.3, 1.6],
};
function withImage(summary: InferenceSummary = imageSummary, changes: Partial<DeploymentView> = {}) {
  const actions: DeploymentView["actions"] = ["check", "deploy", "run", "verify"];
  return withDeployment({
    image,
    actions,
    completed: actions,
    job: {
      operation: "verify",
      status: "succeeded",
      logs: [],
      dropped: 0,
      result: { ...deployResult, summary },
    },
    ...changes,
  });
}
it("offers explicit image selection, shows the preview before a run, and locks changes during execution", () => {
  const synthetic = render(withDeployment());
  expect(synthetic).toContain("Synthetic frame");
  expect(synthetic).toContain("Choose image");
  expect(synthetic).toContain("Use sample");
  expect(synthetic).not.toContain('type="file"');
  expect(synthetic).not.toContain(">Clear<");
  const chosen = render(withDeployment({ image: { ...image, name: "<script>coffee.png</script>" } }));
  expect(chosen).toContain('viewBox="0 106 640 427"');
  expect(chosen).toContain(image.preview);
  expect(chosen).toContain(image.sha256);
  expect(chosen).toContain("600 × 400 px");
  expect(chosen).toContain("&lt;script&gt;coffee.png");
  expect(chosen).toContain("640 × 640 RGB");
  expect(chosen).not.toContain("object-outline");
  const running = render(
    withDeployment({ image, job: { operation: "run", status: "running", logs: [], dropped: 0 } }),
  );
  for (const action of ["Choose image", "Use sample", "Clear"])
    expect(running).toMatch(new RegExp('disabled=""[^>]*>' + action));
});

it("aligns COCO boxes with the unpadded preview and computes latency statistics from all five samples", () => {
  const page = render(withImage());
  expect(page).toContain("fixed demo data");
  expect(page).toContain("Result verified");
  expect(page).toContain('viewBox="0 106 640 427"');
  expect(page).toContain('class="object-outline" x="184" y="125" width="252" height="311"');
  expect(page).toContain("2 of 2 shown");
  expect(page).toContain("cup 94%");
  expect(page).toContain("spoon 78%");
  expect(page).toContain('aria-label="Minimum display confidence"');
  for (const text of ["1.50 ms", "1.70 ms", "1.30 ms", "666.7", "5 samples after 1 warm-up"])
    expect(page).toContain(text);
  expect(page).not.toContain("1 synthetic frame");
  expect(page).not.toContain('style="');
});

it("clips partial boxes to a portrait image and excludes detections wholly in the padding", () => {
  const summary = {
    ...imageSummary,
    boxes: [
      { classId: 79, score: 0.65, x1: 10, y1: 10, x2: 580, y2: 270 },
      { classId: 67, score: 0.87, x1: 4, y1: 105, x2: 80, y2: 205 },
    ],
  };
  const page = render(
    withImage(summary, {
      image: { ...image, width: 400, height: 600, left: 106, top: 0, scaledWidth: 427, scaledHeight: 640 },
    }),
  );
  expect(page).toContain('viewBox="106 0 427 640"');
  expect(page).toContain('class="object-outline" x="106" y="10" width="427" height="260"');
  expect(page).toContain("toothbrush 65%");
  expect(page).not.toContain("cell phone");
  expect(page).toContain("1 of 2 shown");
  expect(page).toContain("Boxes entirely in padding are hidden.");
  expect(render(withImage({ ...imageSummary, detections: 0, boxes: [], maxScore: 0 }))).toContain(
    "No objects detected.",
  );
});

it("suppresses detections, timing and verification when the current image no longer matches", () => {
  for (const state of [
    withImage({ ...imageSummary, imageSha256: "0".repeat(64) }),
    withImage(imageSummary, { image: undefined }),
    withImage(deployResult.summary),
  ]) {
    const page = render(state);
    expect(page).toContain("previous result does not match");
    for (const text of ["Result verified", "object-outline", "Mean latency", deployResult.resultSha256])
      expect(page).not.toContain(text);
  }
});

const videoTelemetry = {
  gpuPercent: 0,
  memoryUsedMiB: 2951,
  memoryTotalMiB: 7620,
  temperatureC: 46.5,
  sensor: "CPU-therm",
};
const video: VideoView = {
  name: "coffee-pan.mp4",
  sha256: "e".repeat(64),
  sourceFps: 12,
  frameCount: 48,
  durationMs: 4000,
  preview: image,
  frame: {
    index: 16,
    latencyMs: 4.2,
    boxes: imageSummary.boxes!,
    imageSha256: image.sha256,
    telemetry: videoTelemetry,
  },
  timeMs: 1250,
  fps: 11.86,
  history: [
    { fps: null, latencyMs: 3.2, telemetry: { ...videoTelemetry, gpuPercent: 15 } },
    { fps: 11, latencyMs: 3.9, telemetry: { ...videoTelemetry, gpuPercent: null } },
    { fps: 11.86, latencyMs: 4.2, telemetry: videoTelemetry },
  ],
};
const videoResult = {
  operation: "verify",
  mode: "simulation",
  videoSha256: video.sha256,
  engineSha256: deployResult.engineSha256,
  applicationSha256: deployResult.applicationSha256,
  fingerprint: deployResult.fingerprint,
  runId: deployResult.runId,
  resultSha256: deployResult.resultSha256,
  frames: 48,
  detections: 96,
  meanLatencyMs: 3.75,
} as const;
function withVideo(changes: Partial<VideoView> = {}, overrides: Partial<DeploymentView> = {}) {
  return withDeployment({
    actions: ["check", "deploy", "run"],
    completed: ["check", "deploy"],
    video: { ...video, ...changes },
    job: { operation: "run", status: "running", logs: [], dropped: 0 },
    ...overrides,
  });
}

it("offers video inputs alongside still images and previews the selected source before running", () => {
  const empty = render(withDeployment());
  expect(empty).toContain("Choose video");
  expect(empty).toContain("Sample video");
  expect(empty).not.toContain("Run video");
  const page = render(withVideo({ frame: undefined, timeMs: 0, fps: null, history: [] }, { job: undefined }));
  for (const text of [
    "coffee-pan.mp4",
    "12 FPS source",
    "Video SHA-256",
    video.sha256,
    "Run video",
    "Clear",
    image.preview,
    "Audio stays local",
  ])
    expect(page).toContain(text);
  expect(page).not.toContain("object-outline");
  expect(page).not.toContain("Result verified");
  expect(page).not.toContain("Cancel video");
});

it("tracks source time, real throughput and SSH readings independently from simulated detections", () => {
  const page = render(withVideo());
  for (const text of [
    "Video simulation",
    "Live",
    "Run video · Running",
    "Cancel video",
    "Frame 16 / 48",
    "Source time ≈ 00:01.250 / 00:04.000",
    "End-to-end FPS",
    "11.9",
    "Demo latency",
    "4.20 ms",
    "cup 94%",
    "spoon 78%",
    "SSH host telemetry",
    "GPU usage</dt><dd>0%",
    "2951 / 7620 MiB",
    "CPU-therm",
    "46.5 °C",
    "3 samples",
  ])
    expect(page).toContain(text);
  expect(page).toContain('aria-label="Video progress"');
  expect(page).not.toContain("Estimated FPS");
  expect(page).not.toContain("5 samples after 1 warm-up");
  expect(page).not.toContain("1 synthetic frame");
  for (const label of ["Choose image", "Choose video", "Sample video", "Use sample", "Clear"])
    expect(page).toMatch(new RegExp('disabled=""[^>]*>' + label));
  expect(page).toMatch(/M0\.00 [\d.]+\s+M200\.00 /);
  expect(page).not.toContain('style="');
});

it("uses explicit missing data labels and never overlays stale video boxes", () => {
  const telemetry = {
    gpuPercent: null,
    memoryUsedMiB: null,
    memoryTotalMiB: null,
    temperatureC: null,
    sensor: null,
  };
  const noData = render(
    withVideo(
      {
        sourceFps: null,
        frameCount: null,
        durationMs: null,
        fps: null,
        history: [],
        frame: { ...video.frame!, telemetry },
      },
      { mode: "native" },
    ),
  );
  expect(noData).toContain("Source time unavailable");
  expect(noData).toContain("Sensor unavailable");
  expect(noData.match(/>Unavailable</g)).toHaveLength(4);
  expect(noData).toContain("Inference latency");
  expect(noData).not.toContain("Demo latency");
  expect(noData).not.toContain("video-trend");
  const divergent = render(withVideo({ preview: { ...image, sha256: "a".repeat(64) } }));
  expect(divergent).toContain("Waiting for a matching frame preview.");
  expect(divergent).not.toContain("object-outline");
  const untrusted = render(
    withVideo({
      name: "<script>bad</script>",
      frame: { ...video.frame!, telemetry: { ...videoTelemetry, sensor: "<em>Sensor</em>" } },
    }),
  );
  expect(untrusted).toContain("&lt;script&gt;");
  expect(untrusted).toContain("&lt;em&gt;Sensor&lt;/em&gt;");
  expect(untrusted).not.toContain("<script>");
});

it("separates live frame metrics from the full video receipt and requires a matching verification", () => {
  for (const operation of ["run", "verify"] as const) {
    const page = render(
      withVideo(
        { result: { ...videoResult, operation } },
        {
          actions: ["check", "deploy", "run", "verify"],
          completed: ["check", "deploy", "run"],
          job: { operation, status: "succeeded", logs: [], dropped: 0 },
        },
      ),
    );
    expect(page).toContain("48 frames · 96 detections");
    expect(page).toContain("Mean demo latency · 3.75 ms");
    expect(page).toContain(videoResult.runId);
    expect(page).toContain(videoResult.resultSha256);
    expect(page).toContain(operation === "verify" ? "Video result verified" : "Awaiting verification");
    expect(page).not.toContain("Cancel video");
  }
  const stale = render(
    withVideo(
      { result: { ...videoResult, videoSha256: "0".repeat(64) } },
      {
        job: { operation: "verify", status: "succeeded", logs: [], dropped: 0 },
      },
    ),
  );
  expect(stale).toContain("previous result does not match");
  expect(stale).not.toContain(videoResult.resultSha256);
  expect(stale).not.toContain("Video result verified");
});

const stream: NonNullable<VideoView["live"]> = {
  kind: "sample",
  label: "Live test pattern",
  fps: 10,
  ageMs: 93,
  dropped: 6,
  reconnects: 2,
  reconnecting: false,
  stopping: false,
};

const pendingStream: Partial<VideoView> = {
  live: { ...stream, ageMs: null, dropped: 0, reconnects: 0 },
  preview: { ...image, sha256: "", preview: "" },
  frame: undefined,
  fps: null,
  history: [],
};

it("offers camera and test-pattern sources and reveals a stream without loading an empty preview", () => {
  const entry = render(withDeployment());
  expect(entry).toContain("Camera or RTSP");
  expect(entry).toContain("Sample stream");
  expect(entry).not.toContain("Start stream");
  const chosen = render(withVideo(pendingStream, { job: undefined }));
  for (const text of [
    "Live test pattern",
    "Start stream",
    "Stream ID",
    "Preview frames return to VS Code over SSH.",
    "Ready to stream",
    "Change target FPS",
    "30 minutes or 100,000 frames",
  ])
    expect(chosen).toContain(text);
  for (const text of [
    "Video SHA-256",
    "Source time",
    "Run video",
    "Stop &amp; save",
    "detection-frame",
    "0 × 0",
    "Audio stays local",
  ])
    expect(chosen).not.toContain(text);
  const waiting = render(withVideo(pendingStream));
  expect(waiting).toContain("Waiting for frames…");
  expect(waiting).toMatch(/disabled=""[^>]*>Stop &amp; save/);
  expect(waiting).toContain("Cancel &amp; discard");
  expect(waiting).not.toContain("Change target FPS");
});

it("separates live host and transport measurements from simulated detections", () => {
  const active = render(withVideo({ live: stream }));
  for (const text of [
    "Live stream monitor",
    "Test pattern",
    "Simulated detection",
    "Start stream · Running",
    "Frame 16",
    "End-to-end FPS",
    "Target FPS</dt><dd>10",
    "Frames skipped</dt><dd>6",
    "Frame age on host</dt><dd>93 ms",
    "Reconnects</dt><dd>2",
    "Demo latency",
    "SSH host telemetry",
    "cup 94%",
    "Stop &amp; save",
    "Cancel &amp; discard",
  ])
    expect(active).toContain(text);
  for (const label of ["Camera or RTSP", "Sample stream", "Clear"])
    expect(active).toMatch(new RegExp('disabled=""[^>]*>' + label));
  expect(active).not.toMatch(/disabled=""[^>]*>Stop &amp; save/);
  expect(active).not.toContain('aria-label="Video progress"');
  expect(active).not.toContain("Source time");
  const stopping = render(withVideo({ live: { ...stream, stopping: true } }));
  expect(stopping).toContain("Saving…");
  expect(stopping).toMatch(/disabled=""[^>]*>Stop &amp; save/);
  expect(stopping).not.toContain("Stream result verified");
});

it("uses device labels without rendering a source URL or credential fields", () => {
  for (const [kind, title] of [
    ["usb", "USB camera"],
    ["csi", "CSI camera"],
    ["rtsp", "RTSP stream"],
  ] as const) {
    const page = render(
      withVideo(
        { live: { ...stream, kind, label: title }, name: "rtsp://private.invalid/source" },
        { mode: "native" },
      ),
    );
    expect(page).toContain(title);
    expect(page).toContain("Native inference");
    expect(page).toContain("Inference latency");
    for (const text of ["Simulated detection", "Demo latency", "private.invalid", 'type="password"'])
      expect(page).not.toContain(text);
  }
});

it("hides the last live frame, detections and telemetry during reconnect, after cancel and on mismatched pixels", () => {
  const retry = render(withVideo({ live: { ...stream, reconnecting: true } }));
  expect(retry).toContain("Reconnecting…");
  expect(retry).toContain("The previous frame is hidden.");
  const canceled = render(
    withVideo(
      { live: stream },
      {
        job: { operation: "run", status: "canceled", logs: [], dropped: 0 },
      },
    ),
  );
  expect(canceled).toContain("Stream ended");
  const mismatch = render(withVideo({ live: stream, preview: { ...image, sha256: "1".repeat(64) } }));
  expect(mismatch).toContain("Waiting for a matching frame preview.");
  for (const page of [retry, canceled, mismatch]) {
    for (const stale of [image.preview, "object-outline", "cup 94%", "SSH host telemetry", ">Live<"])
      expect(page).not.toContain(stale);
  }
});

it("requires separate verification of the saved stream result and rejects another stream's receipt", () => {
  for (const operation of ["run", "verify"] as const) {
    const page = render(
      withVideo(
        { live: stream, result: { ...videoResult, operation } },
        {
          actions: ["check", "deploy", "run", "verify"],
          completed: ["check", "deploy", "run"],
          job: { operation, status: "succeeded", logs: [], dropped: 0 },
        },
      ),
    );
    expect(page).toContain(operation === "run" ? "Awaiting verification" : "Stream result verified");
    expect(page).toContain(videoResult.resultSha256);
    expect(page).not.toContain("Stop &amp; save");
    expect(page).not.toContain("Cancel &amp; discard");
  }
  const stale = render(
    withVideo(
      { live: stream, result: { ...videoResult, videoSha256: "0".repeat(64) } },
      { job: { operation: "verify", status: "succeeded", logs: [], dropped: 0 } },
    ),
  );
  expect(stale).toContain("Start the stream again.");
  expect(stale).not.toContain("Stream result verified");
  expect(stale).not.toContain(videoResult.resultSha256);
});
