// This driver runs only in a disposable Code profile connected to the fixed loopback server.
const assert = require("node:assert/strict");
const { readFileSync, existsSync, statSync, writeFileSync, unlinkSync, readlinkSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

module.exports = async function testProjects({ api, command, checks, waitFor, expected }) {
  const home = expected.loopbackHome;
  assert.match(home, /\/jetanvil-loopback-[^/]+\/remote-home$/);
  const workspace = join(dirname(__dirname), "workspace");
  const wire = () =>
    readFileSync(join(dirname(home), "project-wire"), "utf8")
      .trim()
      .split("\n")
      .reduce((n, s) => n + Number(s), 0);
  const state = () => api.getState();
  const view = () => state()?.foundation?.delivery;
  await waitFor(() => view(), "multi-project workspace");
  assert.equal(state().foundation.device, "edge");
  assert.equal(state().foundation.members.length, 2);
  assert.equal(state().ssh.host, "ja-loopback");
  assert.equal(await command("projectDeploy"), undefined);
  const registryTest =
    expected.registry && require("./registry.cjs")({ state, command, checks, home, wire, confirm, view });
  if (registryTest) await registryTest.offline();
  if (expected.builds) {
    assert.equal(state().foundation.alias, "first");
    assert.equal(view().build.status, "ready");
    await confirm("projectBuild");
    assert.equal(view().build.status, "built", JSON.stringify(view().build));
    assert(!state().ssh.connected, "a local build must not connect to SSH");
    checks.push("Local build before connecting to SSH");
  }
  await command("sshReconnect");
  assert(state().ssh.connected, state().ssh.error);
  assert.equal(state().ssh.host, "ja-loopback");
  if (!expected.processes) {
    // Exercise the imported declarations before any file transfer. Never fetch the user's packages.
    await command("deviceExplorer");
    const explorer = state().foundation.explorer;
    assert.equal(explorer.rows.length, 2);
    for (const row of explorer.rows) {
      const config = JSON.parse(readFileSync(join(workspace, row.alias, "jetanvil.yaml"), "utf8"));
      const python = Object.values(config.dependencies ?? config.defaults?.dependencies ?? {})
        .flat()
        .filter((item) => item.kind === "python");
      const plan = row.dependencies;
      assert.equal(plan.source, "wheelhouse");
      if (plan.status !== "blocked") {
        assert.equal(plan.status, python.length ? "missing" : "empty", JSON.stringify(plan));
        const names = python.map((item) => item.name.toLowerCase().replace(/[-_.]+/g, "-"));
        assert.deepEqual(
          plan.requirements.map((r) => r.split(/[<>=]/, 1)[0]).sort(),
          [...new Set(names)].sort(),
        );
      }
      checks.push(row.alias + " · imported Python requirements " + python.length + " · " + plan.status);
    }
    assert(!existsSync(join(home, ".jetanvil/environments")));
    assert.equal(
      await command("deviceExplorer", { type: "explorer", action: "back", revision: state().revision }),
      true,
    );
  }
  const aptTest = expected.apt && require("./apt.cjs")({ state, command, expected, checks, home, waitFor });
  if (aptTest) await aptTest.check();
  const preview = async () => {
    const before = wire();
    const plan = await command("projectPreview", { directory: "/ignored" });
    assert(plan, JSON.stringify(view()));
    assert.equal(wire(), before);
    assert.equal(plan.directory, view().directory);
    return plan;
  };
  async function confirm(name = "projectDeploy", ...args) {
    const request = command(name, ...args);
    // Accept the extension's regular Quick Pick in the isolated test window.
    await new Promise((r) => setTimeout(r, 400));
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    return request;
  }
  const upstream = {};
  const verify = (key, plan) => {
    const active = upstream[key];
    assert.match(readlinkSync(active), /^releases\/[a-f0-9]{64}\/files$/);
    for (const item of plan.files) {
      const file = join(active, item.path);
      const local = join(workspace, key, item.path);
      assert.equal(statSync(file).size, item.size);
      assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), item.sha256);
      if (expected.debug && key === "second" && item.path === "artifacts/bin/probe") {
        assert(item.executable && statSync(file).mode & 0o111);
        continue;
      }
      assert.equal(createHash("sha256").update(readFileSync(local)).digest("hex"), item.sha256);
      assert.equal(!!(statSync(file).mode & 0o111), item.executable);
    }
  };
  const deploy = async (key, plan) => {
    const bytes = plan.needed.reduce((n, i) => n + plan.files[i].size, 0);
    const before = wire();
    const result = await (aptTest && key === "first" ? aptTest.deploy(confirm) : confirm());
    assert(result?.current, JSON.stringify(view()));
    assert.equal(wire() - before, bytes);
    assert.deepEqual(result.uploaded, plan.needed);
    verify(key, result);
    checks.push(
      state().project +
        " · " +
        result.files.length +
        " files verified · " +
        result.uploaded.length +
        " uploaded · " +
        bytes +
        " bytes",
    );
    return result;
  };
  async function select(key) {
    if (state().foundation.alias !== key) await command("selectMember", key);
    assert.equal(state().foundation.alias, key);
    assert.equal(state().ssh.connected, true);
    assert.equal(view().plan, undefined);
    assert.equal(await command("projectDeploy"), undefined);
  }
  if (registryTest) await registryTest.check(preview);
  if (expected.builds)
    return require("./builds.cjs")({
      waitFor,
      command,
      checks,
      expected,
      select,
      state,
      view,
      preview,
      confirm,
      wire,
      workspace,
      home,
    });
  const published = {};
  for (const key of ["first", "second"]) {
    await select(key);
    if (expected.debug && key === "second") {
      await confirm("projectBuild");
      assert.equal(view().build.status, "built", JSON.stringify(view().build));
      checks.push("CMake Debug build for the fixed C++ probe");
    }
    const plan = await preview();
    assert.equal(plan.files.length, expected.counts[key]);
    assert.equal(plan.files.length, plan.needed.length);
    const folder =
      key === "first"
        ? join(home, ".jetanvil", "projects", plan.projectId, plan.environment)
        : join(home, "custom projects", "second");
    upstream[key] = join(folder, "current");
    assert.equal(existsSync(folder), false, "preview must be read-only");
    published[key] = await deploy(key, plan);
    assert.equal((await preview()).current, true);
    assert.equal(await command("projectDeploy"), undefined);
  }
  if (aptTest) return aptTest.verify();
  if (registryTest) return registryTest.verify();
  if (expected.debug)
    return require("./debug.cjs")({
      api,
      home,
      command,
      checks,
      waitFor,
      workspace,
      select,
      preview,
      confirm,
    });
  if (expected.echoPort)
    return require("./remote-files.cjs")({
      api,
      command,
      checks,
      waitFor,
      expected,
      confirm,
      upstream,
      published,
    });
  if (expected.processes)
    return require(
      expected.groupPort ? "./orchestration.cjs" : expected.services ? "./services.cjs" : "./processes.cjs",
    )({
      api,
      command,
      checks,
      waitFor,
      expected,
      confirm,
      preview,
      upstream,
    });
  const previous = readlinkSync(upstream.first);
  const second = readlinkSync(upstream.second);
  await select("first");
  const sample = published.first.files.toSorted((a, b) => a.size - b.size)[0].path;
  const local = join(workspace, "first", sample);
  writeFileSync(local, "one");
  assert.equal((await preview()).needed.length, 1);
  writeFileSync(local, "two");
  const count = wire();
  assert.equal(await confirm(), undefined);
  assert.match(view().error, /changed/i);
  assert.equal(wire(), count);
  assert.equal(readlinkSync(upstream.first), previous);
  const changed = await preview();
  assert.equal(changed.needed.length, 1);
  await deploy("first", changed);
  assert.notEqual(readlinkSync(upstream.first), previous);
  if (changed.files.length > 1) {
    unlinkSync(local);
    const omitted = await preview();
    assert.deepEqual(omitted.removed, [sample]);
    assert.deepEqual(omitted.needed, []);
    await deploy("first", omitted);
    assert(!existsSync(join(upstream.first, sample)));
  }
  assert.equal(readlinkSync(upstream.second), second);
  verify("second", published.second);
  await command("sshDisconnect");
  assert(!view().plan);
  await command("sshReconnect");
  await select("second");
  assert.equal((await preview()).current, true);
  checks.push(
    "SSH · independent managed and custom roots, zero repeat bytes, stale approval refused, isolated updates and reconnect",
  );
  await command("sshDisconnect");
};
