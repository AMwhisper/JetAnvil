import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildFingerprint, deployFingerprint, parseProject, type TaskName } from "@jetanvil/core";
import { expect, it } from "vitest";
import { EngineSession } from "../src/engine.ts";
import { parseMessage } from "../src/bridge.ts";
import { Inputs, initialView } from "../src/model.ts";
import { ArtifactSelection, artifactSources, pickedSource, transferBytes } from "../src/artifacts.ts";
import { PreviewService } from "../src/preview.ts";
import type { ViewState } from "../src/protocol.ts";
import { endpoint, profile, rememberedEndpoint, workspaceParams } from "../src/remote.ts";

it("normalizes user input without including SSH configuration paths in the label", () => {
  expect(profile(" orin-lab ")).toEqual({ host: "orin-lab" });
  const settings = profile("dev@orin-lab:2222", "/private/config");
  expect(settings).toEqual({ host: "dev@orin-lab", port: 2222, configFile: "/private/config" });
  expect(endpoint(settings)).toBe("dev@orin-lab:2222");
  expect(rememberedEndpoint(" dev@orin-lab:022 ")).toBe("dev@orin-lab:22");
  expect(rememberedEndpoint({ host: "alias" })).toBeUndefined();
  expect(() => profile("orin", "./.ssh/config")).toThrow();
});

it.each([
  "ssh://host",
  "dev:password@host",
  "host:",
  "host:0",
  "host:65536",
  "host:22:22",
  "-oBatchMode=no",
  "host\nport",
  "host -p 22",
])("rejects unsafe or malformed connection input %s", (value) => {
  expect(() => profile(value)).toThrow();
  expect(rememberedEndpoint(value)).toBeUndefined();
});

it.each([
  "sshConnect",
  "sshReconnect",
  "sshDisconnect",
  "workspaceStatus",
  "workspacePrepare",
  "artifactPreview",
  "artifactSync",
])("accepts only a current %s intent, discarding supplied connection and write parameters", (type) => {
  const raw = {
    type,
    revision: 4,
    host: "untrusted",
    configFile: "/other",
    path: "/tmp",
    command: "other",
    config: "abc",
  };
  expect(parseMessage(raw, 5)).toBeUndefined();
  expect(parseMessage(raw, 4)).toStrictEqual({ type });
});

const yaml =
  "# private-comment\n" + readFileSync(new URL("../dist/data/jetanvil.yaml", import.meta.url), "utf8");
const observation = JSON.parse(
  readFileSync(new URL("../dist/runner/orin-sample.json", import.meta.url), "utf8"),
);
const service = new PreviewService(fileURLToPath(new URL("../dist/data", import.meta.url)));
const uri = "file:///local/absolute/project/jetanvil.yaml";
const dev = "orin-nano-dev";
const release = "orin-nano-release";
function inspected(
  environment: string,
  task: TaskName = "prepare",
  deviceId: "local" | "orin-sample" = "orin-sample",
): ViewState {
  const inputs = new Inputs();
  inputs.set(environment, {
    kind: "runner",
    deviceId,
    sshHost: "orin-lab",
    observation: { ...observation, deviceId },
  });
  const state = initialView(parseProject(yaml), environment, inputs, [task], 1, false, "device");
  const preview = service.preview({
    id: 1,
    environment,
    yaml,
    tasks: [task],
    binding: inputs.get(environment),
  });
  return { ...state, loading: false, preview };
}

it("sends only an identity and digest on status, and only the selected configuration on prepare", () => {
  const state = inspected(dev);
  const { config, ...status } = workspaceParams(uri, state, true);
  expect(workspaceParams(uri, state, false)).toStrictEqual(status);
  expect(status).toStrictEqual({
    projectKey: expect.stringMatching(/^[a-f0-9]{32}$/),
    environment: dev,
    sha256: createHash("sha256").update(config!).digest("hex"),
  });
  expect(JSON.parse(config!)).toEqual({
    version: 1,
    project: state.project,
    environment: dev,
    configuration: state.preview!.plan.configuration,
  });
  expect(config).not.toMatch(
    /private-comment|orin-lab|local\/absolute|orin-nano-release|capturedAt|installed/,
  );
  expect(workspaceParams(uri, inspected(dev, "deploy"), false)).toEqual(status);
});

it("separates observed devices, samples, projects and environment directories", () => {
  const sample = inspected(dev);
  const a = workspaceParams(uri, sample, false);
  const b = workspaceParams(uri, inspected(release), false);
  expect(a.projectKey).toBe(b.projectKey);
  expect(a.environment).not.toBe(b.environment);
  expect(a.sha256).not.toBe(b.sha256);
  expect(workspaceParams(uri, inspected(dev, "prepare", "local"), false).projectKey).not.toBe(a.projectKey);
  expect(workspaceParams(uri + ".other", sample, false).projectKey).not.toBe(a.projectKey);
});

it("refuses stale selections and local-only inputs", () => {
  const state = inspected(dev);
  for (const change of [
    { project: "another" },
    { environment: release },
    { source: { kind: "none" } },
    { source: { kind: "runner", deviceId: "orin-sample" } },
    { source: { kind: "runner", deviceId: "local", sshHost: "orin-lab" } },
  ] as Partial<ViewState>[]) {
    expect(() => workspaceParams(uri, { ...state, ...change }, true)).toThrow(/Inspect the SSH device/);
  }
});

it("only accepts picker roles, never paths or stale selection messages", () => {
  for (const role of ["model", "application", "engine"]) {
    const raw = { type: "artifactSelect", role, revision: 3, path: "/untrusted/file", host: "wrong" };
    expect(parseMessage(raw, 3)).toStrictEqual({ type: "artifactSelect", role });
    expect(parseMessage(raw, 4)).toBeUndefined();
  }
  expect(parseMessage({ type: "artifactSelect", role: "other", revision: 5 }, 5)).toBeUndefined();
});

it("uses only the declared ONNX file for builds and substitutes an Engine for release", () => {
  expect(artifactSources(inspected(dev))).toEqual([
    { role: "model", path: "models/yolov8.onnx" },
    { role: "application", path: "bin/yolov8-onnx" },
  ]);
  expect(artifactSources(inspected(release))).toEqual([
    { role: "application", path: "bin/yolov8-onnx" },
    { role: "engine", path: "engines/yolov8.engine" },
  ]);
  expect(artifactSources({ ...inspected(dev), preview: undefined })).toEqual([]);
  expect(artifactSources({ ...inspected(dev), project: "../../name" })[1]?.path).toBe("bin/app");
});

it("rejects picker results outside the project and mismatched or hidden inputs", () => {
  const root = "/tmp/project";
  for (const path of [
    "/tmp/project-b/file.onnx",
    "/tmp/file.onnx",
    "/tmp/project/.hidden/file.onnx",
    "/tmp/project/.file.onnx",
    "/tmp/project/artifact.engine",
    "/tmp/project/bin/app",
  ]) {
    expect(() => pickedSource(root, path, "model")).toThrow();
  }
  expect(() => pickedSource(root, "/tmp/project/jetanvil.yaml", "application")).toThrow();
  expect(() => pickedSource(root, "/tmp/project/model.onnx", "engine")).toThrow();
  expect(pickedSource(root, "/tmp/project/engines/a b.plan", "engine")).toEqual({
    role: "engine",
    path: "engines/a b.plan",
  });
});

it("isolates file choices and clears the reviewed plan on selection, workspace or configuration changes", () => {
  const selection = new ArtifactSelection();
  const state = inspected(dev);
  const ready = (environment: string): NonNullable<ViewState["ssh"]> => ({
    connected: true,
    host: "orin-lab",
    canPrepare: true,
    workspace: { state: "ready", path: "~/workspace", changed: false, environment },
  });
  selection.result.plan = { current: false, needed: [], files: [] };
  selection.set(dev, { role: "application", path: "build/custom" });
  expect(selection.result.plan).toBeUndefined();
  const src = (env: string, sample = false) =>
    selection.view(inspected(env), ready(env), sample)?.sources.find((s) => s.role === "application")?.path;
  expect(src(dev)).toBe("build/custom");
  expect(src(release)).toBe("bin/yolov8-onnx");
  expect(src(dev, true)).toBe("bin/yolov8-onnx");
  expect(selection.view(inspected(dev, "prepare", "local"), ready(dev), true)).toBeUndefined();
  for (const ssh of [
    { ...ready(dev), host: "other" },
    { ...ready(dev), connected: false },
    { ...ready(dev), canPrepare: false },
    ready(release),
    { ...ready(dev), workspace: undefined },
  ])
    expect(selection.view(state, ssh, false)).toBeUndefined();
  expect(selection.view({ ...state, dirty: true }, ready(dev), false)).toBeUndefined();
  selection.clear();
  expect(src(dev)).toBe("build/custom");
  selection.clear(true);
  expect(src(dev)).toBe("bin/yolov8-onnx");
});

it("reports file payload size only for requested roles", () => {
  const files = [
    { role: "model" as const, size: 321, sha256: "a".repeat(64) },
    { role: "application" as const, size: 128, sha256: "b".repeat(64) },
  ];
  expect(transferBytes({ files, current: false, needed: ["model"] })).toBe(321);
  expect(transferBytes({ files, current: true, needed: [] })).toBe(0);
});

function engineSSH(state: ViewState): NonNullable<ViewState["ssh"]> {
  const sources = artifactSources(state);
  const files = sources.map(({ role }, i) => ({ role, size: 1024 + i, sha256: (i ? "a" : "b").repeat(64) }));
  return {
    connected: true,
    host: "orin-lab",
    canPrepare: true,
    workspace: {
      state: "ready",
      path: "~/workspace",
      changed: false,
      environment: state.environment,
      sha256: workspaceParams(uri, state, false).sha256,
    },
    artifacts: { sample: false, sources, plan: { current: true, needed: [], files } },
  };
}

it("permits only current, fixed engine intents without caller-selected modes, files or flags", () => {
  for (const operation of ["build", "reuse", "verify"]) {
    const raw = {
      type: "engineTask",
      operation,
      revision: 5,
      mode: "native",
      source: "other",
      file: "/tmp/model",
      args: ["--foo"],
    };
    expect(parseMessage(raw, 5)).toStrictEqual({ type: "engineTask", operation });
    expect(parseMessage(raw, 6)).toBeUndefined();
  }
  for (const operation of ["start", "run", "shell", null, ["build"], "constructor"])
    expect(parseMessage({ type: "engineTask", operation, revision: 2 }, 2)).toBeUndefined();
});

it("uses the Core build fingerprint with actual file digests, independent of the application bytes", () => {
  const session = new EngineSession();
  const state = inspected(dev);
  const ssh = engineSSH(state);
  const work = session.prepare(uri, state, ssh, "build")!;
  const resolved = state.preview!.plan.resolution!;
  if (!resolved.ok) throw new Error("Expected a usable sample");
  expect(work.request).toMatchObject({ mode: "simulation", operation: "build", environment: dev });
  const expected = buildFingerprint(
    parseProject(yaml).environments.get(dev)!,
    resolved,
    "b".repeat(64),
    "orin-sample",
  );
  expect(work.request.fingerprint).toBe(expected);
  expect(JSON.stringify(work.request)).not.toMatch(
    /jetanvil.yaml|local\/absolute|orin-lab|models\/yolov8|bin\/yolov8|private-comment/,
  );
  ssh.artifacts!.plan!.files[1]!.sha256 = "d".repeat(64);
  expect(session.prepare(uri, state, ssh, "build")!.request.fingerprint).toBe(expected);
  ssh.artifacts!.plan!.files[0]!.sha256 = "c".repeat(64);
  expect(session.prepare(uri, state, ssh, "build")!.request.fingerprint).not.toBe(expected);
});

it("requires the inspected native tool, with no fallback from missing dependencies to simulation", () => {
  const state = inspected(dev, "prepare", "local");
  const session = new EngineSession();
  const ssh = engineSSH(state);
  expect(session.view(state, ssh)).toMatchObject({
    mode: "native",
    actions: [],
    hint: expect.stringContaining("trtexec"),
  });
  expect(session.prepare(uri, state, ssh, "build")).toBeUndefined();
  const resolved = state.preview!.plan.resolution!;
  if (!resolved.ok) throw new Error("Expected a complete plan");
  const installed = resolved.install.map(({ packageName, packageVersion, architecture }) => ({
    packageName,
    packageVersion,
    architecture,
    files: resolved.capabilities
      .filter((c) => c.packageName === packageName)
      .map((c) => ({ path: c.filePath, present: true, sha256: c.fileSha256 })),
  }));
  const full = service.preview({
    id: 2,
    environment: dev,
    yaml,
    tasks: ["prepare"],
    binding: {
      kind: "runner",
      deviceId: "local",
      sshHost: "orin-lab",
      observation: { ...observation, deviceId: "local", installed: [...observation.installed, ...installed] },
    },
  });
  const complete = { ...state, preview: full };
  expect(session.view(complete, ssh)?.actions).toEqual(["build"]);
  expect(session.prepare(uri, complete, ssh, "build")?.request.mode).toBe("native");
  expect(session.prepare(uri, complete, ssh, "reuse")).toBeUndefined();
});

it("never runs engine tasks against a stale, dirty, unprepared or different workspace", () => {
  const state = inspected(dev);
  const session = new EngineSession();
  const ssh = engineSSH(state);
  const workspace = ssh.workspace!;
  for (const variant of [
    { ...ssh, canPrepare: false },
    { ...ssh, host: "other" },
    { ...ssh, connected: false },
    { ...ssh, workspace: undefined },
    { ...ssh, workspace: { ...workspace, sha256: "1".repeat(64) } },
    { ...ssh, workspace: { ...workspace, state: "stale" as const } },
    { ...ssh, workspace: { ...workspace, environment: release } },
    { ...ssh, artifacts: undefined },
    { ...ssh, artifacts: { ...ssh.artifacts!, plan: undefined } },
  ])
    expect(session.prepare(uri, state, variant, "build")).toBeUndefined();
  expect(session.prepare(uri, { ...state, dirty: true }, ssh, "build")).toBeUndefined();
  expect(session.prepare(uri, { ...state, loading: true }, ssh, "build")).toBeUndefined();
  const releaseState = inspected(release);
  const releaseSSH = engineSSH(releaseState);
  expect(session.view(releaseState, releaseSSH)?.actions).toEqual(["verify"]);
  expect(session.prepare(uri, releaseState, releaseSSH, "build")).toBeUndefined();
  expect(session.prepare(uri, releaseState, releaseSSH, "reuse")).toBeUndefined();
  expect(session.prepare(uri, releaseState, releaseSSH, "verify")?.request.files.map((f) => f.role)).toEqual([
    "application",
    "engine",
  ]);
});

it("accepts only reviewed deployment intents at the live revision", () => {
  const data = {
    type: "deploymentTask",
    revision: 7,
    mode: "native",
    runId: "forged",
    path: "/tmp/target",
    args: ["--run"],
    fingerprint: "forged",
    engine: { mode: "native" },
  };
  for (const operation of ["check", "deploy", "run", "verify"]) {
    expect(parseMessage({ ...data, operation }, 7)).toStrictEqual({ type: data.type, operation });
    expect(parseMessage({ ...data, operation }, 8)).toBeUndefined();
  }
  for (const operation of ["execute", "start", "build", "cancel", null, ["deploy"]])
    expect(parseMessage({ ...data, operation }, 7)).toBeUndefined();
});

function deploymentFixture(state: ViewState) {
  const engines = new EngineSession();
  const ssh = engineSSH(state);
  const original = engines.prepare(uri, state, ssh, "verify")!;
  const external = original.request.files[1]!;
  const result = {
    operation: original.request.operation,
    mode: original.request.mode,
    fingerprint: original.request.fingerprint,
    cached: false,
    sha256: external.sha256,
    size: external.size,
    path: "inputs/objects/" + external.sha256,
  };
  ssh.engine = engines.view(state, ssh);
  engines.deployment.bind(state, original, result);
  return { engines, ssh, deployment: engines.deployment, original, result };
}

it("resolves native release runtime providers before checking one pair, preserving original observation", () => {
  const state = inspected(release, "prepare", "local");
  const { ssh, deployment, original, result } = deploymentFixture(state);
  const runtime = state.preview!.runtimePlan!;
  expect(runtime.install).toHaveLength(0);
  expect(runtime.capabilities.every((c) => c.fileState === "digest-match")).toBe(true);
  expect(runtime.capabilities.some((c) => c.capability === "tensorrt.engine.build")).toBe(false);
  const expected = deployFingerprint(
    parseProject(yaml).environments.get(release)!,
    runtime,
    result.sha256,
    original.request.files[0]!.sha256,
    "local",
  );
  expect(deployment.view(state, ssh)).toMatchObject({
    actions: ["check"],
    completed: [],
    mode: "native",
    fingerprint: expected,
  });
  expect(state.preview!.device!.engine).toBe("unknown");
  expect(state.preview!.plan.ok).toBe(false);
  expect(deployment.prepare(uri, state, ssh, "check")!.request).toStrictEqual({
    operation: "check",
    engine: original.request,
    engineSize: result.size,
    engineSha256: result.sha256,
    fingerprint: expected,
  });
  for (const op of ["run", "deploy", "verify"] as const)
    expect(deployment.prepare(uri, state, ssh, op)).toBeUndefined();
  runtime.capabilities[0]!.fileState = "unmeasured";
  deployment.bind(state, original, result);
  expect(deployment.view(state, ssh)?.actions).toEqual([]);
  expect(deployment.view(state, ssh)?.hint).toMatch(/runtime providers/);
});

it("invalidates deployment candidates across hosts, environments, projects, modes and engine changes", () => {
  const state = inspected(release);
  const { engines, ssh, deployment } = deploymentFixture(state);
  expect(deployment.prepare(uri, state, ssh, "check")).toBeDefined();
  expect(deployment.prepare(uri + ".other", state, ssh, "check")).toBeUndefined();
  for (const variant of [
    { ...ssh, connected: false },
    { ...ssh, host: "other" },
    { ...ssh, canPrepare: false },
    { ...ssh, engine: { ...ssh.engine!, mode: "native" as const } },
    { ...ssh, workspace: { ...ssh.workspace!, sha256: "0".repeat(64) } },
  ])
    expect(deployment.prepare(uri, state, variant, "check")).toBeUndefined();
  expect(deployment.view(inspected(dev), ssh)).toBeUndefined();
  expect(deployment.view({ ...state, dirty: true }, ssh)).toBeUndefined();
  engines.clear();
  expect(deployment.view(state, ssh)).toBeUndefined();
});

it("binds deployment to the actual application, engine and static input shape", () => {
  const state = structuredClone(inspected(release));
  const { ssh, deployment, original, result } = deploymentFixture(state);
  const fingerprint = () => deployment.view(state, ssh)?.fingerprint;
  const first = fingerprint();
  original.request.files[0]!.sha256 = "d".repeat(64);
  deployment.bind(state, original, result);
  expect(fingerprint()).not.toBe(first);
  const changed = fingerprint();
  original.request.files[1]!.sha256 = "e".repeat(64);
  deployment.bind(state, original, { ...result, sha256: "e".repeat(64) });
  expect(fingerprint()).not.toBe(changed);
  const model = state.preview!.plan.configuration.model!;
  state.preview!.plan.configuration.model = { ...model, inputShape: [1, 3, 320, 320] };
  deployment.bind(state, original, result);
  expect(deployment.view(state, ssh)?.hint).toMatch(/640/);
  expect(deployment.view(state, ssh)?.actions).toEqual([]);
});

it("matches a trusted jump host only to the exact normalized target", () => {
  const routes = { "edge:2222": "lab@gateway" };
  expect(profile(" edge:02222 ", undefined, routes)).toEqual({
    host: "edge",
    port: 2222,
    jumpHost: "lab@gateway",
  });
  expect(profile("edge", undefined, routes)).toEqual({ host: "edge" });
  expect(profile("other@edge:2222", undefined, routes)).toEqual({ host: "other@edge", port: 2222 });
  expect(profile("edge", undefined, Object.create({ edge: "gateway" }))).toEqual({ host: "edge" });
  for (const value of ["edge", "--arg", "jump:22", "x,y", false, "", "none"])
    expect(() => profile("edge", undefined, { edge: value })).toThrow();
  expect(parseMessage({ type: "sshReconnect", revision: 7, jumpHost: "other" }, 7)).toEqual({
    type: "sshReconnect",
  });
});
