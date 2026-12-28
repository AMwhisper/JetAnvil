import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProject, type TaskName } from "@jetanvil/core";
import { expect, it } from "vitest";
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
