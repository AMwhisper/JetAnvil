import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2, withPythonLock } from "@jetanvil/core";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import { ProjectEnvironments } from "../src/environments.ts";
import {
  binaryFileRequest,
  deployedProcessRequest,
  processRequest,
  unseenPackages,
} from "../src/process-request.ts";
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

const serial = { kind: "python", name: "pyserial", version: "==3.5" };
const template = { kind: "python", name: "setuptools" };
type Node = {
  packages?: object[];
  mode?: string;
  /** What the last build found in the program itself. */ script?: boolean;
};

/** A workspace with a Python package and a CMake package. Both are built and deployed. */
async function nodes(entry: string, { packages = [serial], mode, script = true }: Node = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ja-ros-node-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const yaml = JSON.stringify({
    version: 2,
    project: { id: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7", name: "lab" },
    environment: "dev",
    build: { system: "colcon", directory: "ros" },
    runtime: { type: "ros2", entry, args: ["--rate", "5"] },
    dependencies: { run: [{ kind: "ros2", name: "rclpy" }, ...packages] },
    ...(mode && { isolation: { python: { mode } } }),
  });
  const project = parseProjectV2(yaml);
  for (const [name, build] of [
    ["reader", "ament_python"],
    ["driver", "ament_cmake"],
  ] as const) {
    await mkdir(join(root, "src", name), { recursive: true });
    await writeFile(
      join(root, "src", name, "package.xml"),
      `<package format="3"><name>${name}</name><export><build_type>${build}</build_type></export></package>`,
    );
  }
  const file = join(root, "jetanvil.yaml");
  const { settings } = project.environments.get("dev")!;
  const ros = (await inspectProjectRos(root, project, "dev"))!;
  const environments = new ProjectEnvironments();
  environments.configure(project, "dev", file, undefined, undefined, ros.pythonNode);
  const program = "ros/lib/" + entry;
  const release = {
    projectId: project.id!,
    environment: "dev",
    directory: "projects/lab",
    previous: digest,
    current: true,
    files: [
      { path: program, executable: true },
      ...["reader", "driver"].map((name) => ({
        path: "ros/share/ament_index/resource_index/packages/" + name,
        executable: false,
      })),
    ],
  };
  const getter = Object.getOwnPropertyDescriptor(ProjectDelivery.prototype, "nodes")!.get!;
  const delivery = {
    key: project.id + "/dev",
    view: { directory: "projects/lab" },
    settings,
    ros,
    python: environments.get(project.id + "/dev"),
    release,
    build: { scripts: script ? [program] : [] },
    get nodes() {
      return getter.call(this);
    },
  };
  return delivery as unknown as ProjectDelivery & { release: typeof release };
}

/** A lock as another version or another setting of the project left it. */
async function lock(delivery: ProjectDelivery, mode: "isolated" | "system-site" | "ros2") {
  const [projectId, environment] = delivery.key.split("/") as [string, string];
  const packages = [{ name: "pyserial", version: "3.5", sha256: "c".repeat(64) }];
  const document = withPythonLock(undefined, projectId, environment, {
    mode,
    source: "pypi",
    requirements: ["pyserial==3.5"],
    lock: { platform: "linux-aarch64", pythonVersion: "3.10.12", packages },
  });
  const python = delivery.python!;
  await writeFile(python.versions!.path, JSON.stringify(document));
  await python.versions!.load({ get: () => undefined, update: async () => {} });
  python.bindLock();
  return document.python![environment]!;
}

it("starts a Python node with the environment that JetAnvil installed for it", async () => {
  const delivery = await nodes("reader/read", { packages: [template, serial] });
  const request = processRequest(delivery, "run");
  // The file that colcon generated names the system Python in its first line, which does not see the packages.
  expect(request.runtime).toEqual({
    type: "python",
    entry: "ros/lib/reader/read",
    args: ["--rate", "5"],
    env: {},
  });
  expect(request.pythonEnvironment).toEqual({
    mode: "ros2",
    source: "wheelhouse",
    requirements: ["pyserial==3.5", "setuptools"],
  });
  expect(request.ros2).toMatchObject({ distribution: "humble", overlay: "ros" });
  // There is no native program whose libraries could be missing, and nothing to point out.
  expect([binaryFileRequest(delivery), unseenPackages(delivery)]).toEqual([undefined, undefined]);
  // Without a network the user can still start it as before.
  const without = processRequest(delivery, "run", undefined, undefined, true);
  expect([without.runtime?.type, without.pythonEnvironment]).toEqual(["binary", undefined]);
});

it("believes the built program and not its name or its package", async () => {
  for (const [entry, node] of [
    // A wrapper without a suffix in a Python package, and a C++ program.
    ["reader/read", { script: false }],
    ["driver/drive", { script: false }],
    // Every ROS 2 package template asks for setuptools. Nothing has to be installed for that.
    ["reader/read", { packages: [template] }],
    ["reader/read", { packages: [] }],
  ] as const) {
    const delivery = await nodes(entry, { ...node } as Node);
    const request = processRequest(delivery, "run");
    expect([request.runtime?.type, request.pythonEnvironment]).toEqual(["binary", undefined]);
    expect(binaryFileRequest(delivery)?.runtime?.type).toBe("binary");
    expect(unseenPackages(delivery)).toBeUndefined();
  }
});

it("starts nodes of older locks and closed environments as before and says what changes that", async () => {
  const update = /Check for updates in Compare Projects/;
  const setting = /system-site in jetanvil\.yaml/;
  for (const [mode, kept, advice] of [
    // JetAnvil 0.2.58 wrote these. Its nodes never saw the environment, so nobody knows whether they get along.
    [undefined, "isolated", update],
    ["auto", "isolated", update],
    ["system-site", "system-site", update],
    ["isolated", "isolated", setting],
    ["isolated", undefined, setting],
  ] as const) {
    const delivery = await nodes("reader/read", { mode });
    if (kept) await lock(delivery, kept);
    expect(delivery.python!.blocked).toBeUndefined();
    const request = processRequest(delivery, "run");
    expect([request.runtime?.type, request.pythonEnvironment]).toEqual(["binary", undefined]);
    expect(unseenPackages(delivery)).toMatch(advice);
    // The terminal of the project always had this environment.
    expect(processRequest(delivery, "shell").pythonEnvironment?.mode).toBe(kept ?? "isolated");
  }
  // An update asks for an environment that is meant for the node. Only then the start changes.
  const updated = await nodes("reader/read", { mode: "system-site" });
  await lock(updated, "ros2");
  expect(processRequest(updated, "run").pythonEnvironment).toMatchObject({
    mode: "ros2",
    source: "wheelhouse",
  });
  expect(unseenPackages(updated)).toBeUndefined();
  // A script whose sources did not reveal it. jetanvil.yaml can say that it needs its packages.
  const generated = await nodes("driver/tool");
  expect([generated.python!.view.mode, unseenPackages(generated)]).toEqual([
    "isolated",
    expect.stringMatching(setting),
  ]);
  expect(processRequest(await nodes("driver/tool", { mode: "system-site" }), "run").runtime?.type).toBe(
    "python",
  );
});

it("starts a deployed release as that release was made, whatever the project is now", async () => {
  const delivery = await nodes("reader/read");
  const { previous, ...target } = delivery.release;
  const start = async (
    mode: "isolated" | "system-site" | "ros2" | undefined,
    programs?: string[],
    service?: boolean,
  ) => {
    const { digest: lockDigest, ...pythonEnvironment } = mode
      ? await lock(await nodes("reader/read", { mode: mode === "system-site" ? mode : undefined }), mode)
      : { digest: "" };
    const binding = mode ? { kind: "locked", lockDigest, pythonEnvironment } : { kind: "source" };
    const release = { ...target, releaseId: previous, current: previous, binding, nodes: programs };
    const request = deployedProcessRequest(delivery, release as never, service);
    return [request.runtime?.type, request.pythonEnvironment?.mode];
  };
  const program = "ros/lib/reader/read";
  for (const service of [false, true]) {
    expect(await start("ros2", ["ros/lib/reader/other", program], service)).toEqual(["python", "ros2"]);
    // The same path was a C++ program then. Python must never get it, although the sources say node today.
    expect(await start("ros2", ["ros/lib/reader/other"], service)).toEqual(["binary", undefined]);
    for (const mode of ["isolated", "system-site", undefined] as const)
      expect(await start(mode, undefined, service)).toEqual(["binary", undefined]);
  }
  // And the other way round. The project became a C++ one, the release still has its node.
  Object.assign(delivery, { build: { scripts: [] } });
  expect(processRequest(delivery, "run").runtime?.type).toBe("binary");
  expect(await start("ros2", [program])).toEqual(["python", "ros2"]);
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
