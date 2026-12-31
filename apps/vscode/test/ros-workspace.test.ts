import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2 } from "@jetanvil/core";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { processRequest } from "../src/process-request.ts";
import { ProjectDelivery } from "../src/project-delivery.ts";
import type { ExplorerRow } from "../src/protocol.ts";
import { inspectProjectRos, setupRosProblem } from "../src/ros-workspace.ts";

const sample = fileURLToPath(new URL("../../../examples/ros2/jetanvil.workspace.yaml", import.meta.url));
const digest = "a".repeat(64);
async function workspace() {
  const catalog = await inspectWorkspace(sample);
  const provider = catalog.plan.members.find((item) => item.alias === "sensors")!;
  const client = catalog.plan.members.find((item) => item.alias === "dashboard")!;
  const id = provider.project.id!;
  const overrides = new Map([[id + "/dev", "custom sensors"]]);
  return { catalog, provider, client, id, overrides };
}

it("pins a verified active member by alias, identity, environment and directory, then rechecks overrides", async () => {
  const { catalog, client, id, overrides } = await workspace();
  const ros = (await inspectProjectRos(
    catalog.roots.get("dashboard")!,
    client.project,
    "dev",
    catalog,
    overrides,
  ))!;
  const row: ExplorerRow = {
    key: id + "/dev",
    projectId: id,
    name: "sensor-workspace",
    alias: "sensors",
    environment: "dev",
    directory: "custom sensors",
    releaseId: digest,
    integrity: "verified",
    active: false,
    member: true,
  };
  expect(() => ros.runtime()).toThrow(/Deploy sensors/);
  ros.observe([row]);
  const pinned = ros.runtime();
  expect(pinned).toEqual({
    distribution: "humble",
    domainId: 42,
    provider: {
      projectId: id,
      environment: "dev",
      directory: row.directory,
      releaseId: digest,
      overlay: "ros",
    },
  });
  expect(ros.summary).toContain(digest.slice(0, 12));
  ros.observe([{ ...row, releaseId: "b".repeat(64) }]);
  expect(ros.runtime()?.provider?.releaseId).toBe("b".repeat(64));
  expect(pinned?.provider?.releaseId).toBe(digest);
  for (const patch of [
    { alias: "other" },
    { member: false },
    { environment: "prod" },
    { projectId: client.project.id! },
    { directory: "different" },
    { integrity: "changed" as const },
    { error: "Unavailable" },
    { releaseId: undefined },
  ]) {
    ros.observe([{ ...row, ...patch }]);
    expect(ros.view.releaseId).toBeUndefined();
    expect(() => ros.runtime()).toThrow(/refresh Compare Projects/);
  }
  ros.recheck(catalog, overrides);
  expect(() => ros.recheck(catalog, new Map())).toThrow(/provider changed/);
  const alone = (await inspectProjectRos(catalog.roots.get("dashboard")!, client.project, "dev"))!;
  expect(() => alone.runtime()).toThrow(/workspace member/);
});

it("resolves ROS 2 node executables only from the current release and carries ROS into the shell", async () => {
  const { catalog, provider, id } = await workspace();
  const ros = (await inspectProjectRos(catalog.roots.get("sensors")!, provider.project, "dev", catalog))!;
  expect(ros.view.workspace?.packages.map((p) => p.name)).toEqual([
    "telemetry_interfaces",
    "telemetry_reader",
  ]);
  const entry = "ros/lib/telemetry_reader/check_reading";
  const files = [{ path: entry, executable: true }];
  const delivery = {
    release: {
      projectId: id,
      environment: "dev",
      directory: "projects/test",
      previous: digest,
      current: true,
      files,
    },
    settings: provider.environment.settings,
    ros,
    view: {},
  } as unknown as ProjectDelivery;
  expect(() => processRequest(delivery, "run")).toThrow(/ament index/);
  files.push({ path: "ros/share/ament_index/resource_index/packages/telemetry_reader", executable: false });
  expect(processRequest(delivery, "run")).toMatchObject({
    runtime: { type: "binary", entry },
    ros2: { distribution: "humble", overlay: "ros", domainId: 42 },
  });
  expect(processRequest(delivery, "shell").ros2).toEqual(ros.runtime());
  expect(() => processRequest(delivery, "debug")).toThrow(/Python entry/);
  files[0]!.executable = false;
  expect(() => processRequest(delivery, "run")).toThrow(/executable permissions/);
});

it("rejects a changed package graph before executing any build code", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-ros-graph-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const yaml = JSON.stringify({
    version: 2,
    project: { id: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7", name: "lab" },
    environment: "dev",
    build: { system: "colcon" },
  });
  const project = parseProjectV2(yaml);
  const path = join(root, "jetanvil.yaml");
  await writeFile(path, yaml);
  await mkdir(join(root, "src", "reader"), { recursive: true });
  const writePackage = (name: string) =>
    writeFile(
      join(root, "src/reader/package.xml"),
      '<package format="3"><name>' +
        name +
        "</name><export><build_type>ament_python</build_type></export></package>",
    );
  await writePackage("before");
  const ros = await inspectProjectRos(root, project, "dev");
  const delivery = new ProjectDelivery(path, yaml, project, "dev", undefined, "Not created", undefined, ros);
  expect(delivery.build?.view.status).toBe("ready");
  await writePackage("after");
  const log = vi.fn();
  await expect(delivery.runBuild(new AbortController().signal, log)).rejects.toThrow(/package graph changed/);
  expect(log).not.toHaveBeenCalled();
  expect(delivery.build?.view.status).toBe("failed");
});

it("allows a system ROS 2 distribution and domain without approving builds or another member", () => {
  const ready = { there: ["jazzy"], lacks: {} };
  const system = { enabled: true, distribution: "jazzy", domainId: 0 };
  expect(setupRosProblem(system, ready)).toBeUndefined();
  expect(setupRosProblem({ ...system, domainId: 42 }, ready)).toBeUndefined();
  for (const patch of [{ overlay: "install" }, { provider: "sensors" }, { blocked: "Not ready" }])
    expect(setupRosProblem({ ...system, ...patch }, ready)).toMatch(/separate steps/);
  expect(setupRosProblem(system, { ...ready, there: ["humble"] })).toMatch(/Install/);
  expect(setupRosProblem(system, { ...ready, lacks: { jazzy: [{ name: "rclpy" }] } })).toMatch(/Install/);
});
