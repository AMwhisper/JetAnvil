// Both applications are disposable diagnostic scripts, never the imported business entry points.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, writeFileSync, unlinkSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

module.exports = async function testRos({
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
};
