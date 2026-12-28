import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2 } from "@jetanvil/core";
import type { SSHConnection } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { directoryError, ProjectDelivery } from "../src/project-delivery.ts";

const metadata = { id: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7", name: "metrics" };
const yaml = JSON.stringify({ version: 2, project: metadata, environment: "dev" });
const project = parseProjectV2(yaml);

it("checks directory overrides in the host and never accepts paths or approvals from the Webview", () => {
  expect(directoryError("")).toBeUndefined();
  expect(directoryError("deploy/metrics")).toBeUndefined();
  expect(directoryError("/etc/metrics")).toBeTruthy();
  expect(directoryError("a/../b")).toBeTruthy();
  for (const type of ["projectDirectory", "projectPreview", "projectDeploy"]) {
    const request = { type, revision: 2, confirmed: true, directory: "/some/path", files: [".env"] };
    expect(parseMessage(request, 1)).toBeUndefined();
    expect(parseMessage(request, 2)).toEqual({ type });
  }
  const original = new ProjectDelivery(
    "/tmp/p/jetanvil.yaml",
    yaml,
    project,
    "dev",
    undefined,
    "Not created",
  );
  const override = new ProjectDelivery(
    "/tmp/p/jetanvil.yaml",
    yaml,
    project,
    "dev",
    "apps/dashboard",
    "Not created",
  );
  expect(override.key).toBe(original.key);
  expect(original.view.mode).toBe("managed");
  expect(override.view).toMatchObject({ mode: "direct", directory: "apps/dashboard", override: true });
});

it("rejects frozen deployments without evidence and invalidates an approval if the YAML changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-delivery-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "jetanvil.yaml");
  const frozen = JSON.stringify({ ...JSON.parse(yaml), lock: { mode: "frozen" } });
  const guarded = new ProjectDelivery(file, frozen, parseProjectV2(frozen), "dev", undefined, "Not created");
  const call = vi
    .fn()
    .mockResolvedValue({ current: false, files: [], needed: [], removed: [], previous: null });
  const client = { transferProject: call } as unknown as SSHConnection;
  const signal = new AbortController().signal;
  const progress = vi.fn();
  expect(guarded.view.blocked).toMatch(/lock/);
  await expect(guarded.transfer(client, false, signal, progress)).rejects.toThrow(/lock/);
  await writeFile(file, yaml);
  await writeFile(join(root, "config.ini"), "enabled=1");
  const delivery = new ProjectDelivery(file, yaml, project, "dev", undefined, "Not created");
  await expect(delivery.transfer(client, true, signal, progress)).rejects.toThrow(/Preview/);
  expect(call).not.toHaveBeenCalled();
  const plan = await delivery.transfer(client, false, signal, progress);
  expect(plan).toBe(delivery.pending);
  expect(delivery.view.plan).not.toBe(plan);
  await writeFile(file, yaml + "\n");
  await expect(delivery.transfer(client, true, signal, progress)).rejects.toThrow(/changed/);
  expect(delivery.pending).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(1);
});
