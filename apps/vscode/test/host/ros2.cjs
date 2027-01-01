// Both applications are disposable diagnostic scripts, never the imported business entry points.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, rmSync, writeFileSync, unlinkSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

module.exports = async function testRos({
  api,
  command,
  checks,
  expected,
  select,
  state,
  view,
  preview,
  confirm,
  published,
  publish,
  waitFor,
  home,
  workspace,
}) {
  const ros = () => view().ros;
  const packages = ros().workspace?.packages;
  assert(packages?.length > 1, JSON.stringify(ros()));
  assert(packages.some((p) => p.dependencies.length));
  const earlier = new Set();
  for (const pkg of packages) {
    assert(
      pkg.dependencies.every((name) => earlier.has(name)),
      "Invalid package order for " + pkg.name,
    );
    earlier.add(pkg.name);
  }
  checks.push("Workspace order · " + [...earlier].join(" → "));
  await publish("second", "colcon");
  const root = realpathSync(join(published[1].current, "ros"));
  assert.match(root, /\/releases\/[a-f0-9]{64}\/files\/ros$/);
  for (const pkg of packages)
    assert(existsSync(join(root, "share/ament_index/resource_index/packages", pkg.name)));
  writeFileSync(join(home, "probe-message"), expected.counts.message);
  const release = view().plan.previous;
  const running = [];
  try {
    for (const member of ["second", "first"]) {
      if (member === "first") {
        await select(member);
        assert.equal((await preview()).current, true);
        assert.equal(ros().provider, "second");
        assert.equal(ros().releaseId, release);
      }
      assert.equal(ros().blocked, undefined);
      assert.equal(state().foundation.process.blocked, undefined);
      const result = await confirm("processStart");
      assert.equal(result?.status, "running", JSON.stringify(state().foundation.process));
      running.push(member);
      const report = join(home, "ros-" + member + ".json");
      await waitFor(() => existsSync(report), "ROS 2 runtime probe " + member);
      const data = JSON.parse(readFileSync(report, "utf8"));
      assert(!data.error, data.error);
      assert.equal(data.pid, result.pid);
      assert.equal(data.prefix, root);
      assert.equal(data.distribution, "humble");
      assert.equal(data.domain, "42");
      assert.equal(data.message, expected.counts.message);
      assert(data.size > 0);
      checks.push(member + " · ROS 2 Humble · domain 42 · " + data.message + " serialized and decoded");
    }
    assert(state().foundation.explorer.rows.every((row) => row.app?.status === "running"));
    const shell = await confirm("processShell");
    assert.equal(shell?.status, "running", JSON.stringify(state().foundation.process));
    const terminal = await waitFor(() => {
      const t = vscode.window.activeTerminal;
      return t?.name.includes(" · first · orin-nano-dev · shell · ") && t;
    }, "ROS 2 terminal");
    const pkg = expected.counts.message.split("/")[0];
    assert(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(pkg));
    terminal.sendText("ros2 pkg prefix " + pkg + ' > "$HOME/ros-prefix"');
    const path = join(home, "ros-prefix");
    await waitFor(() => existsSync(path) && readFileSync(path, "utf8").trim() === root, "ROS CLI overlay");
    await command("processCloseShell");
    checks.push("Concurrent applications and shell verified the same pinned ROS 2 provider");

    // Drift in the provider invalidates future client launches, not already running processes.
    const extra = join(root, "unexpected-test-file");
    writeFileSync(extra, "changed", { flag: "wx" });
    try {
      await command("refreshDeviceExplorer");
      assert.match(ros().blocked, /Deploy second/);
      assert.equal(ros().releaseId, undefined);
      assert(state().foundation.explorer.rows.every((row) => row.app?.status === "running"));
    } finally {
      unlinkSync(extra);
    }
    await command("refreshDeviceExplorer");
    assert.equal(ros().releaseId, release);
    checks.push("Missing or changed ROS 2 provider blocked new launches until verified");
  } finally {
    for (const key of running.reverse()) {
      if (state().foundation.alias !== key) await command("selectMember", key);
      await command("processStop", String(state().revision));
    }
  }
  assert.equal((await preview()).current, true, "the ROS environment must not modify the release");
  checks.push("Both probes stopped · merged install unchanged");

  // The same workspace starts a node of its own. Its package exists in no other place than the environment.
  const manifest = join(workspace, "second", "jetanvil.yaml");
  const config = JSON.parse(readFileSync(manifest, "utf8"));
  config.runtime = { type: "ros2", entry: "ja_node/probe", args: ["node"], ros2: { domainId: 42 } };
  config.dependencies = { run: [{ kind: "python", name: "ja_fixture", version: ">=1.0,<2" }] };
  writeFileSync(manifest, JSON.stringify(config));
  await waitFor(() => state().foundation?.process?.type === "ros2" && !state().loading, "the saved node");
  const row = () => state().foundation.explorer.rows.find((r) => r.alias === "second");
  const environments = join(home, ".jetanvil/environments", row().projectId);
  const report = join(home, "ros-node.json");
  const read = async () => {
    await waitFor(() => existsSync(report), "ROS 2 node");
    return JSON.parse(readFileSync(report, "utf8"));
  };
  const start = async (action, reviews) => {
    rmSync(report, { force: true });
    const result = await confirm([action, reviews]);
    assert.equal(result?.status, "running", JSON.stringify(state().foundation.process));
    const data = await read();
    assert(!data.error, data.error);
    assert.equal(data.pid, result.pid);
    assert.equal(data.fixture, "1.0");
    assert(data.python.startsWith(environments + "/"), data.python);
    // The environment adds to the ROS 2 of the system and replaces nothing that the project did not ask for.
    assert(!data.numpy.startsWith(environments), data.numpy);
    assert.equal(data.message, expected.counts.message);
    await command("processStop", String(state().revision));
    return data.python;
  };
  if (view().build.status !== "built") await confirm("projectBuild");
  assert.equal(view().build.status, "built", view().build.error);
  await preview();
  await confirm();
  // Without a network the node can still start as it did before it had an environment. It misses its package then.
  const pressed = command("processStart");
  for (const key of ["quickOpenSelectNext", undefined]) {
    // The second question follows at once, so the box never looks closed in between.
    await new Promise((resolve) => setTimeout(resolve, 800));
    await waitFor(() => api.isReviewOpen(), "the packages or the start");
    if (key) await vscode.commands.executeCommand("workbench.action." + key);
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  }
  assert((await pressed)?.pid, JSON.stringify(state().foundation.process));
  assert.match((await read()).error, /No module named 'ja_fixture'/);
  assert(!existsSync(environments));
  await waitFor(() => state().foundation.process.app?.status === "exited", "the node that ended");
  // The packages are installed after a confirmation of their own, before the node is reviewed.
  const first = await start("processStart", 2);
  const act = (type, action, digest) =>
    confirm("deviceExplorer", {
      revision: state().revision,
      type,
      action,
      key: row().key,
      ...(digest && { digest }),
    });
  await command("deviceExplorer");
  await act("explorer", "select");
  await act("environmentAction", "resolve");
  const { proposal } = row().dependencies.versions;
  assert.equal(proposal?.target.mode, "ros2", JSON.stringify(row().dependencies.versions));
  await act("environmentAction", "apply", proposal.target.digest);
  assert.equal(row().dependencies.status, "ready", JSON.stringify(row().dependencies));
  await preview();
  await confirm();
  await command("refreshDeviceExplorer");
  // The device found them in the release itself.
  assert(row().nodes?.includes("ros/lib/ja_node/probe"), JSON.stringify(row()));
  assert.notEqual(await start("runDeployed", 1), first);
  checks.push("ROS 2 node · starts with the package that JetAnvil installed, before and after the lock");
};
