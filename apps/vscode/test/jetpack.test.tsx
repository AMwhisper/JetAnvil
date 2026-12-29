import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { parseObservation, parseProjectV2 } from "@jetanvil/core";
import { WorkspaceJetPack } from "../src/jetpack.ts";
import { parseMessage } from "../src/bridge.ts";
import { JetPackCompatibility } from "../webview-ui/jetpack.tsx";

const file = fileURLToPath(new URL("../../../examples/jetpack/jetanvil.workspace.yaml", import.meta.url));
const sample = parseObservation(
  JSON.parse(
    readFileSync(new URL("../../../examples/yolov8-tensorrt/orin-sample.json", import.meta.url), "utf8"),
  ),
  "orin-sample",
);
const observed = { ...sample, deviceId: "local" };
const signal = new AbortController().signal;
async function registry(profile = "development") {
  const catalog = await inspectWorkspace(file, { profile });
  const { project, environment } = catalog.plan.members.find((m) => m.alias === "runtime")!;
  return new WorkspaceJetPack(project, environment.name, catalog);
}
function render(report: WorkspaceJetPack["view"], connected = false) {
  return renderToStaticMarkup(
    <JetPackCompatibility
      report={report}
      connected={connected}
      disabled={false}
      send={() => {
        throw Error("Unexpected write");
      }}
    />,
  );
}

it.each([
  ["development", ["6.2.1"], "compatible"],
  ["legacy", ["6.0"], "incompatible"],
  ["portable", ["6.0", "6.1", "6.2", "6.2.1", "6.2.2", "6.2.3"], "compatible"],
  ["modern", ["7.2", "7.2.1", "7.2.2"], "incompatible"],
  ["conflict", [], "incompatible"],
] as const)(
  "previews the %s profile against every catalog release and against a fixed inventory",
  async (profile, expected, status) => {
    const host = await registry(profile);
    expect(host.view.candidates.map((r) => r.jetpack)).toEqual(expected);
    expect(host.view.status).toBe(expected.length ? "offline" : "incompatible");
    const html = render(host.view);
    expect(html).toContain("Try Orin sample");
    expect(html).toContain("Check workspace host");
    expect(html).not.toContain("Check SSH device");
    const report = await host.inspect({ inspect: async () => sample }, "sample", signal);
    expect(report.status).toBe(status);
    expect(render(report)).toContain("Simulated Orin Nano 8GB");
    expect(JSON.stringify(report)).not.toMatch(/"installed":|packageName|packageVersion|sha256|filePath/);
  },
);

it("uses fresh SSH evidence after a simulation and after each approved operation", async () => {
  const host = await registry();
  const inspect = vi
    .fn()
    .mockResolvedValueOnce(sample)
    .mockResolvedValueOnce(observed)
    .mockResolvedValueOnce({ ...observed, l4t: "36.2" });
  await host.inspect({ inspect }, "sample", signal);
  await host.requireMatch({ inspect }, signal);
  const html = render(host.view, true);
  expect(html).toContain("Check SSH device");
  expect(html).toContain("TensorRT");
  expect(html).toContain("Observed");
  expect(html).toContain("Inferred");
  expect(html).not.toContain("Try Orin sample");
  await expect(host.requireMatch({ inspect }, signal)).rejects.toThrow(/JetPack/);
  expect(host.view.status).toBe("incompatible");
  expect(inspect.mock.calls.map((call) => call[0])).toEqual(["orin-sample", "local", "local"]);
});

it("rejects a fabricated device ID, incomplete inventory or canceled check without retaining success", async () => {
  const host = await registry();
  await host.requireMatch({ inspect: async () => observed }, signal);
  await expect(host.requireMatch({ inspect: async () => sample }, signal)).rejects.toThrow(/observation/);
  expect(host.view.device).toBeUndefined();
  await expect(
    host.requireMatch({ inspect: async () => ({ ...observed, inventory: "partial" }) }, signal),
  ).rejects.toThrow(/unverified/);
  const cancel = new AbortController();
  await expect(
    host.requireMatch(
      {
        inspect: async () => {
          cancel.abort();
          return observed;
        },
      },
      cancel.signal,
    ),
  ).rejects.toThrow();
  expect(host.view.status).toBe("offline");
});

it("never turns the preview of a new APT package into installed evidence", async () => {
  const host = await registry();
  const client = { inspect: async () => observed };
  await host.requireMatch(client, signal, [{ name: "python3-pip", version: "22.0.2-1" }]);
  for (const item of [
    { name: "nvidia-jetpack", version: "6.0+b106" },
    { name: "cuda-cudart-12-2", version: "12.2.140-1" },
    { name: "libnvinfer8", version: "8.6.2-1" },
  ])
    await expect(host.requireMatch(client, signal, [item])).rejects.toThrow(/APT plan rejected/);
  expect(host.view.device?.inferred).toBe(true);
  await expect(
    host.requireMatch(
      {
        inspect: async () => ({
          ...observed,
          installed: observed.installed.filter((p) => !p.packageName.startsWith("cuda-cudart")),
        }),
      },
      signal,
      [{ name: "cuda-cudart-12-6", version: "12.6.68-1" }],
    ),
  ).rejects.toThrow(/unverified/);
});

it("does not query the SSH host when no NVIDIA target was declared", async () => {
  const generic = parseProjectV2(
    readFileSync(new URL("../../../examples/services/jetanvil.yaml", import.meta.url), "utf8"),
  );
  const host = new WorkspaceJetPack(generic, generic.defaultEnvironment);
  const inspect = vi.fn();
  await host.requireMatch({ inspect }, signal);
  expect(inspect).not.toHaveBeenCalled();
});

it("requires all members and binds the selected requirements to the profile", async () => {
  const dev = await registry();
  const portable = await registry("portable");
  expect(portable.signature).not.toBe(dev.signature);
  const catalog = await inspectWorkspace(file);
  const { project, environment } = catalog.plan.members[0]!;
  const partial = new WorkspaceJetPack(project, environment.name, {
    ...catalog,
    plan: {
      ...catalog.plan,
      issues: [{ code: "missing-project", message: "Locate project board", path: "/projects/board" }],
    },
  });
  expect(partial.view.status).toBe("incompatible");
  expect(partial.view.candidates).toEqual([]);
  expect(render(partial.view)).toContain("Locate project board");
});

it("takes no device evidence, host, or custom paths from a webview", () => {
  const message = {
    type: "registryAction",
    action: "ssh",
    revision: 5,
    observation: sample,
    host: "not-a-target",
    path: "./catalog.json",
  };
  expect(parseMessage(message, 5)).toEqual({ type: "registryAction", action: "ssh" });
  expect(parseMessage({ ...message, action: "deploy" }, 5)).toBeUndefined();
  expect(parseMessage(message, 6)).toBeUndefined();
});
