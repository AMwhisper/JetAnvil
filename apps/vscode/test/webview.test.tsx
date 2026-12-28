import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { parseProject, type TaskName } from "@jetanvil/core";
import type { Execution } from "@jetanvil/controller";
import { initialView, Inputs } from "../src/model.ts";
import { PreviewService } from "../src/preview.ts";
import type { DeviceReport, Discovery, Scenario, ViewState } from "../src/protocol.ts";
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
  expect(running).toContain("00:00:10.114");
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
    "2025-07-01 00:00:00 UTC",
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
