import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseProject } from "@jetanvil/core";
import { expect, it } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import { PreviewClient } from "../src/client.ts";
import { executionHint, initialView, Inputs } from "../src/model.ts";
import { PreviewService } from "../src/preview.ts";
import type { PreviewRequest } from "../src/protocol.ts";

const yaml = readFileSync(
  new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url),
  "utf8",
);
const project = parseProject(yaml);
const dev = project.defaultEnvironment,
  release = "orin-nano-release";
const create = (env: string, inputs: Inputs) =>
  initialView(project, env, inputs, ["deploy"], 1, false, "plan");

it("starts unbound, chooses YAML defaults and recovers a valid request after editing", () => {
  const inputs = new Inputs();
  const state = create("renamed-or-removed", inputs);
  expect(state.environment).toBe(dev);
  expect(state.source.kind).toBe("none");
  expect(state.requested).toEqual(["configure"]);
  expect(state.environmentDetails?.[release]).toContain("Reuse engine");
  expect(initialView(project, dev, inputs, [], 2, true, "configuration")).toMatchObject({
    requested: ["configure"],
    dirty: true,
  });
});
it("retains an explicit simulation across environments but never borrows a device or exposes imported JSON", () => {
  const inputs = new Inputs();
  inputs.set(dev, { kind: "simulation", scenario: "repeat" });
  expect(create(release, inputs).source).toEqual({ kind: "simulation", scenario: "repeat" });
  inputs.set(release, {
    kind: "imported",
    label: "device.json",
    device: { installed: ["sensitive-pkg"] },
    inputs: { previous: "not-public" },
  });
  expect(create(release, inputs).source).toStrictEqual({ kind: "imported", label: "device.json" });
  expect(JSON.stringify(create(release, inputs))).not.toContain("sensitive-pkg");
  expect(create(dev, inputs).source.kind).toBe("simulation");
  inputs.invalidateImports();
  expect(create(release, inputs).source.kind).toBe("none");
  expect(create(release, new Inputs()).source.kind).toBe("none");
});
it("drops an unavailable Build on environment change without silently requesting Deploy", () => {
  const inputs = new Inputs();
  inputs.set(dev, { kind: "simulation", scenario: "first" });
  const build = initialView(project, dev, inputs, ["build"], 1, false, "plan");
  expect(build.requested).toEqual(["build"]);
  const switched = initialView(project, release, inputs, build.requested, 2, false, "plan");
  expect(switched.requested).toEqual(["configure"]);
  expect(switched.available).not.toContain("build");
});
it("accepts only known webview intents and never accepts a filesystem target or arbitrary command", () => {
  for (const bad of [
    null,
    { type: "install" },
    { type: "command", id: "jetanvil.deploy" },
    { type: "tasks", tasks: [] },
    { type: "tasks", tasks: ["prepare", "build"] },
    { type: "tasks", tasks: ["exec"] },
    { type: "tab", tab: "log" },
    { type: "cancel", id: "" },
    { type: "cancel", id: 42 },
    { type: "cancel" },
    { type: "openYaml", path: 42, revision: 7 },
    { type: "openYaml", path: "/target/l4t", revision: 6 },
    { type: "scenario", scenario: "constructor" },
  ])
    expect(parseMessage(bad && { revision: 7, ...bad }, 7)).toBeUndefined();
  expect(parseMessage({ type: "source", path: "file:///tmp/other", revision: 7 }, 7)).toEqual({
    type: "source",
  });
  expect(parseMessage({ type: "execute", command: "malicious", plan: {}, revision: 7 }, 7)).toEqual({
    type: "execute",
  });
  expect(parseMessage({ type: "tasks", tasks: ["run", "verify"], revision: 7 }, 7)).toEqual({
    type: "tasks",
    tasks: ["run", "verify"],
  });
  expect(parseMessage({ type: "openYaml", revision: 7, path: "/model/path", file: "other" }, 7)).toEqual({
    type: "openYaml",
    revision: 7,
    path: "/model/path",
  });
});
it("discards late worker results when switching environments and resolves canceled promises on disposal", async () => {
  const client = new PreviewClient(fileURLToPath(new URL("../dist", import.meta.url)));
  const input: PreviewRequest = {
    id: 1,
    environment: dev,
    yaml,
    binding: { kind: "simulation", scenario: "first" },
    tasks: ["deploy"],
  };
  try {
    const first = client.request(input);
    const last = client.request({ ...input, id: 2, environment: release });
    expect(await first).toBeUndefined();
    const latest = await last;
    expect(latest?.plan.environment).toBe(release);
    expect(latest?.plan.resolution?.ok && latest.plan.resolution.install).toHaveLength(39);
    await expect(client.request({ ...input, id: 3, yaml: "invalid" })).rejects.toThrow();
    expect((await client.request({ ...input, id: 4 }))?.plan.environment).toBe(dev);
    const final = client.request({ ...input, id: 5 });
    client.dispose();
    expect(await final).toBeUndefined();
  } finally {
    client.dispose();
  }
});

it("rejects late UI actions from the previous project or environment", () => {
  expect(parseMessage({ type: "ready" }, undefined)).toEqual({ type: "ready" });
  for (const intent of [
    { type: "execute" },
    { type: "showLogs" },
    { type: "cancel", id: "current-run" },
    { type: "tab", tab: "execution" },
    { type: "scenario", scenario: "first" },
    { type: "source" },
    { type: "tasks", tasks: ["deploy"] },
    { type: "tab", tab: "plan" },
  ]) {
    expect(parseMessage({ ...intent, revision: 4 }, 5)).toBeUndefined();
    expect(parseMessage(intent, 5)).toBeUndefined();
    expect(parseMessage({ ...intent, revision: 5 }, 5)).toEqual(intent);
  }
});

it("requires a clean simulated preview and workspace trust except for the bundled example", () => {
  const inputs = new Inputs();
  const binding = { kind: "simulation", scenario: "first" } as const;
  inputs.set(dev, binding);
  const service = new PreviewService(fileURLToPath(new URL("../dist/data", import.meta.url)));
  const preview = service.preview({ id: 1, yaml, environment: dev, tasks: ["deploy"], binding });
  const state = { ...create(dev, inputs), loading: false, preview };
  expect(executionHint(state, true, false)).toBeUndefined();
  expect(executionHint(state, false, true)).toBeUndefined();
  expect(executionHint(state, false, false)).toMatch(/Trust/);
  expect(executionHint({ ...state, dirty: true }, true, false)).toMatch(/Save/);
  expect(executionHint({ ...state, loading: true }, true, false)).toMatch(/Wait/);
  expect(executionHint({ ...state, source: { kind: "none" } }, true, false)).toMatch(/simulation/);
  expect(executionHint({ ...state, source: { kind: "imported", label: "facts" } }, true, true)).toMatch(
    /preview only/,
  );
  expect(executionHint({ ...state, preview: undefined }, true, false)).toMatch(/issues/);
});
