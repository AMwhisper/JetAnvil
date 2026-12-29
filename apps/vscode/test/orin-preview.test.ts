import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProject } from "@jetanvil/core";
import { expect, it } from "vitest";
import { dev, observed, original, release, yaml } from "../../../packages/core/test/orin-fixture.ts";
import { artifactSources } from "../src/artifacts.ts";
import { EngineSession } from "../src/engine.ts";
import { initialView, Inputs } from "../src/model.ts";
import { PreviewService } from "../src/preview.ts";
import type { PreviewRequest, ViewState } from "../src/protocol.ts";
import { workspaceParams } from "../src/remote.ts";

const service = new PreviewService(fileURLToPath(new URL("../dist/data", import.meta.url)));
const request: PreviewRequest = {
  id: 1,
  environment: dev,
  yaml,
  tasks: ["prepare"],
  binding: { kind: "runner", deviceId: "local", sshHost: "orin-lab", observation: observed() },
};

it("probes all five installed files and explains the build-only parser through the existing capability", () => {
  const { report, plan, explanations } = service.preview(request);
  const catalog = JSON.parse(readFileSync(new URL("../dist/runner/catalog.json", import.meta.url), "utf8"));
  expect(report?.capabilities).toHaveLength(5);
  for (const { state, packageName, path } of report!.capabilities) {
    expect(catalog).toContainEqual({ packageName, path });
    expect(state).toBe("verified");
    expect(explanations[packageName]?.action).toBe("reuse");
  }
  expect(explanations.libnvonnxparsers11?.chain).toContain("build:tensorrt.onnx.parse");
  expect(plan.resolution).toMatchObject({
    ok: true,
    source: "observed",
    install: [],
    cost: { count: 0, downloadBytes: 0, installedSizeBytes: 0 },
    snapshotId: expect.stringMatching(/^installed:sha256:[a-f0-9]{64}$/),
  });
  expect(plan.steps.at(-1)).toMatchObject({ id: "prepare", status: "up-to-date", reason: "installed" });
});

it("offers native builds only when the synchronized model and inspected trtexec match the plan", () => {
  const uri = "file:///project/jetanvil.yaml";
  const inputs = new Inputs();
  inputs.set(dev, request.binding);
  const preview = service.preview(structuredClone(request));
  const state = {
    ...initialView(parseProject(yaml), dev, inputs, ["prepare"], 1, false, "device"),
    loading: false,
    preview,
  };
  const sources = artifactSources(state);
  const files = sources.map(({ role }, index) => ({
    role,
    size: 512,
    sha256: (index ? "a" : "b").repeat(64),
  }));
  const ssh: NonNullable<ViewState["ssh"]> = {
    connected: true,
    host: "orin-lab",
    canPrepare: true,
    workspace: {
      state: "ready",
      path: "~/workspace",
      changed: false,
      environment: dev,
      sha256: workspaceParams(uri, state, false).sha256,
    },
    artifacts: { sample: false, sources, plan: { current: true, needed: [], files } },
  };
  const session = new EngineSession();
  expect(session.prepare(uri, state, ssh, "build")?.request).toMatchObject({
    mode: "native",
    operation: "build",
    environment: dev,
    files,
  });
  ssh.artifacts!.plan!.current = false;
  expect(session.prepare(uri, state, ssh, "build")).toBeUndefined();
  ssh.artifacts!.plan!.current = true;
  preview.report!.jetson!.tool!.sha256 = "a".repeat(64);
  expect(session.prepare(uri, state, ssh, "build")).toBeUndefined();
});

it("separates release staging from permission to run an unverified Engine", () => {
  const { plan, device, runtimePlan } = service.preview({ ...request, environment: release, tasks: ["run"] });
  expect(device).toMatchObject({ engine: "unknown", source: "observed" });
  expect(plan.ok).toBe(false);
  expect(plan.diagnostics.map((d) => d.code)).toContain("engine");
  expect(runtimePlan?.install).toEqual([]);
  expect(runtimePlan?.reuse.map((p) => p.packageName).sort()).toEqual(["cuda-cudart-13-2", "libnvinfer11"]);
});

it("does not substitute the 7.2.2 profile for the frozen JetPack 6.2.1 simulator", () => {
  const simulation = { kind: "simulation", scenario: "first" } as const;
  expect(service.preview({ ...request, binding: simulation }).plan.ok).toBe(false);
  expect(service.preview({ ...request, yaml: original }).plan.ok).toBe(false);
  const { resolution } = service.preview({ ...request, yaml: original, binding: simulation }).plan;
  if (!resolution?.ok) throw Error("Expected the original simulated plan");
  expect(resolution.install).toHaveLength(45);
  expect(resolution.capabilities.find((c) => c.capability === "tensorrt.engine.build")?.filePath).toBe(
    "/usr/src/tensorrt/bin/trtexec",
  );
});
