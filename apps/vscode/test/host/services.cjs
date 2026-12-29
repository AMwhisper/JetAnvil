// The explicit --services fixture owns two random, temporary user units.
// All operations under test go through the installed extension's public commands.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, writeFileSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const { execFileSync } = require("node:child_process");

module.exports = async function services({
  api,
  command,
  checks,
  waitFor,
  expected,
  confirm,
  preview,
  upstream,
}) {
  const home = expected.loopbackHome;
  const state = () => api.getState();
  const row = (alias) => state().foundation.explorer.rows.find((r) => r.alias === alias);
  const status = (alias) => row(alias).service?.status;
  const msg = (alias, action, type = "serviceAction") => ({
    type,
    action,
    key: row(alias).key,
    revision: state().revision,
  });
  const action = (alias, act, extra = {}) => confirm("deviceExplorer", { ...msg(alias, act), ...extra });
  const send = (alias, act, type) => command("deviceExplorer", msg(alias, act, type));
  const select = async (alias) => assert.equal(await send(alias, "select", "explorer"), true);
  const open = async (alias) => {
    if (state().foundation.alias !== alias) await command("selectMember", alias);
    assert.equal(await command("deviceExplorer"), true);
    await waitFor(() => api.isPanelReady(), "service panel");
    await select(alias);
  };
  const checkAlive = (pid) => {
    assert(Number.isInteger(pid) && pid > 1);
    process.kill(pid, 0);
  };
  const sample = (alias, pid) =>
    waitFor(() => {
      const name = join(home, "service-" + alias);
      if (!existsSync(name)) return;
      const info = JSON.parse(readFileSync(name, "utf8"));
      return info.pid === pid && info;
    }, alias + " service ready");
  const control = async (alias, act, extra) => {
    const result = await action(alias, act, extra);
    assert(
      result,
      JSON.stringify({
        alias,
        act,
        service: row(alias).service,
        active: state().foundation.alias,
        tab: state().tab,
      }),
    );
    return result;
  };
  const units = {},
    pids = {},
    releases = {};
  for (const alias of ["first", "second"]) {
    await open(alias);
    const observed = status(alias);
    assert.equal(observed?.state, "absent", JSON.stringify(row(alias).service));
    assert.equal(await send(alias, "start"), undefined);
    assert.equal(
      await command("deviceExplorer", {
        ...msg(alias, "install"),
        restart: "on-failure",
        releaseId: row(alias).releaseId,
      }),
      undefined,
    );
    const proposal = await confirm("deviceExplorer", msg(alias, "resolve", "environmentAction"));
    assert(proposal?.target?.digest, JSON.stringify(row(alias).dependencies.versions));
    const installed = await confirm("deviceExplorer", {
      ...msg(alias, "apply", "environmentAction"),
      digest: proposal.target.digest,
    });
    assert.equal(installed?.status, "ready", JSON.stringify(row(alias).dependencies.versions));
    assert.equal(await send(alias, "back", "explorer"), true);
    assert.equal((await preview()).needed.length, 0);
    assert((await confirm())?.current, state().foundation.delivery.error);
    await open(alias);
    const releaseId = (releases[alias] = row(alias).releaseId);
    const created = await control(alias, "install", { releaseId, restart: "on-failure" });
    assert.equal(created.state, "inactive");
    assert.equal(created.enabled, false);
    assert.equal(created.lockDigest, proposal.target.digest);
    const unit = (units[alias] = created.unit);
    assert.equal(unit, "jetanvil-" + row(alias).projectId + "-orin-nano-dev.service");
    const enabled = await control(alias, "enable");
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.linger, observed.linger);
    const boot = execFileSync(
      "/usr/bin/systemctl",
      ["--user", "show", "default.target", "-p", "Wants", "--value"],
      { encoding: "utf8" },
    );
    assert(boot.trim().split(/\s+/).includes(unit), "Unit not in user manager default target");
    const started = await control(alias, "start");
    assert.equal(started.state, "active");
    assert(started.startedAt > 0 && started.pid > 1);
    const info = await sample(alias, started.pid);
    assert.equal(info.prefix, installed.directory);
    assert.equal(info.version, alias === "first" ? "1.0" : "2.0");
    assert.equal(info.cwd, join(realpathSync(upstream[alias]), "ja-probe"));
    pids[alias] = started.pid;
    assert.equal(
      row(alias).history.launchBlocked,
      "Stop the background service before launching an interactive application.",
    );
    assert.equal(await command("processStart"), undefined);
    assert.equal(await send(alias, "remove"), undefined);
    checkAlive(pids.first);
    checks.push(
      alias +
        " · pinned release and Python " +
        info.version +
        " verified, enabled in real user default.target, PID " +
        started.pid,
    );
  }
  // A later deployment must not silently change a unit, even during crash recovery.
  await open("first");
  const pinned = realpathSync(upstream.first);
  const local = join(__dirname, "../workspace/first/ja-probe/check.py");
  writeFileSync(local, readFileSync(local, "utf8") + "\n# updated service release\n");
  assert.equal(await send("first", "back", "explorer"), true);
  assert.equal((await preview()).needed.length, 1);
  const newer = await confirm();
  assert(newer?.current, state().foundation.delivery.error);
  assert.notEqual(newer.previous, releases.first);
  await open("second");
  assert.equal(status("first").releaseId, releases.first);
  assert.equal(row("first").releaseId, newer.previous);
  const second = status("second");
  assert.notEqual(second.unit, units.first);
  const stale = msg("second", "stop");
  await command("sshDisconnect");
  assert(!state().ssh.connected && !row("first").service && !row("second").service);
  checkAlive(pids.first);
  checkAlive(pids.second);
  await command("sshReconnect");
  for (const alias of ["first", "second"]) {
    assert.equal(status(alias)?.pid, pids[alias], JSON.stringify(row(alias).service));
    assert(status(alias).enabled);
  }
  assert.equal(await command("deviceExplorer", stale), undefined);
  assert.equal(await send("first", "stop"), undefined);
  await select("first");
  // The fixture requests its own failure. Never kill an external PID.
  writeFileSync(join(home, "service-first.crash"), "fail once", { flag: "wx" });
  await waitFor(
    () =>
      status("first")?.state === "active" &&
      status("first").restarts >= 1 &&
      status("first").pid &&
      status("first").pid !== pids.first,
    "automatic failure recovery in Device Explorer",
    200,
  );
  const recovered = await sample("first", status("first").pid);
  assert.equal(recovered.version, "1.0");
  assert.equal(recovered.cwd, join(pinned, "ja-probe"));
  assert.notEqual(pinned, realpathSync(upstream.first));
  checks.push("Pinned service survived a later deployment and restarted from its original release");
  checkAlive(pids.second);
  assert.equal(status("second").pid, pids.second);
  const read = await control("first", "logs");
  assert(read.lineCount >= 7, JSON.stringify(read));
  assert.deepEqual(row("first").service.logs.lines, []);
  assert(!JSON.stringify(state()).includes("simulated-failure"));
  assert.equal(await send("first", "clearLogs"), true);
  assert.equal(row("first").service.logs, undefined);
  const serviceDir = join(home, ".jetanvil/services", row("first").projectId, row("first").environment);
  const log = readFileSync(join(serviceDir, "output.log"), "utf8");
  assert(log.includes("simulated-failure") && log.includes("stderr-first") && !log.includes("ready-second"));
  assert(log.includes("ready-first " + pids.first) && log.includes("ready-first " + recovered.pid));
  checks.push(
    "SSH disconnect preserved both services, reconnect restored management, crash recovery and persistent logs verified",
  );
  const restarted = await control("first", "restart");
  assert.notEqual(restarted.pid, recovered.pid);
  await sample("first", restarted.pid);
  assert.equal((await control("first", "stop")).state, "inactive");
  assert.equal(await send("first", "remove"), undefined);
  await open("first");
  const prev = status("first");
  releases.first = newer.previous;
  const updated = await control("first", "install", { releaseId: releases.first, restart: "no" });
  assert.notEqual(updated.revision, prev.revision);
  assert.equal(updated.restart, "no");
  assert(updated.enabled);
  const once = await control("first", "start");
  assert.equal((await sample("first", once.pid)).cwd, join(realpathSync(upstream.first), "ja-probe"));
  writeFileSync(join(home, "service-first.crash"), "stop on failure", { flag: "wx" });
  await waitFor(() => status("first")?.state === "failed", "disabled restart policy", 200);
  assert.equal(status("first").restarts, 0);
  checkAlive(pids.second);
  assert.equal(status("second").pid, pids.second);
  for (const alias of ["first", "second"]) {
    await select(alias);
    if (alias === "second") assert.equal((await control(alias, "stop")).state, "inactive");
    assert.equal((await control(alias, "disable")).enabled, false);
    assert.equal((await control(alias, "remove")).state, "absent");
    assert.equal(row(alias).releaseId, releases[alias]);
  }
  assert(existsSync(join(serviceDir, "output.log")));
  checks.push(
    "Explicit restart, inactive member controls, stopped-only update, Never policy, disable and removal preserved logs and both releases",
  );
  await command("sshDisconnect");
};
