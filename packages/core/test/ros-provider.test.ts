import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";
import { parseProjectV2, parseWorkspace, resolveRosProvider, resolveWorkspace } from "../src/index.ts";

const examples = fileURLToPath(new URL("../../../examples/", import.meta.url));
const lab = join(examples, "ros2");
const file = "jetanvil.workspace.yaml";
const workspace = parseWorkspace(readFileSync(join(lab, file), "utf8"));
const provider = parse(readFileSync(join(lab, "workspace/jetanvil.yaml"), "utf8"));
const client = parse(readFileSync(join(lab, "client/jetanvil.yaml"), "utf8"));
function members(clientPatch = {}, providerPatch = {}) {
  return new Map([
    ["dashboard", parseProjectV2(JSON.stringify({ ...client, ...clientPatch }))],
    ["sensors", parseProjectV2(JSON.stringify({ ...provider, ...providerPatch }))],
  ]);
}

it("selects only the named active colcon provider, with Humble as the default", () => {
  const plan = resolveWorkspace(workspace, members({ target: {} }));
  expect(plan.ok).toBe(true);
  const [dashboard, sensors] = plan.members;
  expect(resolveRosProvider(dashboard!.environment.settings, client.project.id, plan.members)).toBe(sensors);
  expect(
    resolveRosProvider(sensors!.environment.settings, provider.project.id, plan.members),
  ).toBeUndefined();
  const unbound = resolveWorkspace(workspace, members({ runtime: { type: "python" } }));
  expect(unbound.bindings[0]?.status).toBe("resolved");
  expect(
    resolveRosProvider(unbound.members[0]!.environment.settings, client.project.id, unbound.members),
  ).toBeUndefined();
});

it("accepts a verified target colcon provider", () => {
  const plan = resolveWorkspace(workspace, members({}, { build: { system: "colcon", location: "target" } }));
  expect(plan.ok).toBe(true);
  expect(
    resolveRosProvider(plan.members[0]!.environment.settings, client.project.id, plan.members)?.alias,
  ).toBe("sensors");
});

it.each([
  [{ runtime: { ros2: { provider: "missing" } } }, {}, "different active workspace member"],
  [{ runtime: { ros2: { provider: "dashboard" } } }, {}, "different active workspace member"],
  [{}, { build: { system: "python" } }, "colcon build"],
  [{}, { target: { rosDistribution: "jazzy" } }, "distribution must match"],
])(
  "surfaces invalid providers as issues even with a valid interface binding %#",
  (consumer, owner, reason) => {
    const plan = resolveWorkspace(workspace, members(consumer, owner));
    expect(plan.ok).toBe(false);
    expect(plan.bindings[0]?.status).toBe("resolved");
    expect(plan.issues).toEqual([
      {
        path: "/profiles/lab/members/dashboard",
        code: "invalid-ros-provider",
        message: expect.stringContaining(reason),
      },
    ]);
  },
);

it("does not use another profile's provider or follow its own overlay reference", () => {
  const selection = parseWorkspace(
    JSON.stringify({
      ...workspace,
      profiles: { only: { members: { dashboard: "dev" } } },
      defaultProfile: "only",
    }),
  );
  expect(resolveWorkspace(selection, members()).issues).toContainEqual(
    expect.objectContaining({ code: "invalid-ros-provider" }),
  );
  const noProfiles = parseWorkspace(
    JSON.stringify({ ...workspace, profiles: undefined, defaultProfile: undefined }),
  );
  const plan = resolveWorkspace(noProfiles, members({}, { runtime: { ros2: { provider: "absent" } } }));
  expect(plan.issues).toMatchObject([{ path: "/projects/sensors", code: "invalid-ros-provider" }]);
  expect(
    resolveRosProvider(plan.members[0]!.environment.settings, client.project.id, plan.members)?.alias,
  ).toBe("sensors");
});

function inspect(mode: "--workspace" | "--project", path: string, status: number) {
  const cli = join(examples, "workspace/inspect.ts");
  const temp = mkdtempSync(join(tmpdir(), "jetanvil-inspect-"));
  onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
  const output = join(temp, "result.json");
  const fd = openSync(output, "wx");
  try {
    const result = spawnSync(process.execPath, [cli, mode, path], { stdio: ["ignore", fd, "inherit"] });
    if (result.error) throw result.error;
    expect(result.status).toBe(status);
    return JSON.parse(readFileSync(output, "utf8"));
  } finally {
    closeSync(fd);
  }
}

it("prints the selected package graph and keeps inspection errors visible in CLI output", () => {
  const plan = inspect("--workspace", join(lab, file), 0);
  expect(plan.ok).toBe(true);
  expect(plan.members).toMatchObject([
    { alias: "dashboard", rosProvider: "sensors" },
    {
      alias: "sensors",
      rosWorkspace: {
        source: "src",
        packages: [
          { name: "telemetry_interfaces", dependencies: [] },
          { name: "telemetry_reader", dependencies: ["telemetry_interfaces"], external: ["rclpy"] },
        ],
      },
    },
  ]);
  expect(plan.members[0]).not.toHaveProperty("rosWorkspace");
  const project = inspect("--project", join(lab, "workspace/jetanvil.yaml"), 0);
  expect(project.environments[0].rosWorkspace).toEqual(plan.members[1].rosWorkspace);
  const copy = mkdtempSync(join(tmpdir(), "jetanvil-ros-"));
  onTestFinished(() => rmSync(copy, { recursive: true, force: true }));
  mkdirSync(join(copy, "client"));
  mkdirSync(join(copy, "workspace/src"), { recursive: true });
  writeFileSync(join(copy, file), JSON.stringify(workspace));
  writeFileSync(join(copy, "workspace/jetanvil.yaml"), JSON.stringify(provider));
  writeFileSync(join(copy, "client/jetanvil.yaml"), JSON.stringify(client));
  writeFileSync(join(copy, "workspace/src/COLCON_IGNORE"), "");
  const invalid = inspect("--workspace", join(copy, file), 1);
  expect(invalid.ok).toBe(false);
  expect(invalid.issues).toMatchObject([{ path: "/projects/sensors", code: "ros-workspace" }]);
  expect(invalid.members[1].rosIssue).toMatch(/No selected ROS 2/);
  const standalone = inspect("--project", join(copy, "workspace/jetanvil.yaml"), 1);
  expect(standalone.environments[0].rosIssue).toBe(invalid.members[1].rosIssue);
}, 15000);
