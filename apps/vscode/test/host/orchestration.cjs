// All changes go through the packaged extension. Only observe the diagnostic
// timeline and trigger failures inside the two disposable application copies.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, writeFileSync, unlinkSync } = require("node:fs");
const { join } = require("node:path");

module.exports = async function orchestration({
  api,
  command,
  checks,
  waitFor,
  expected,
  confirm,
  preview,
  upstream: paths,
}) {
  const home = expected.loopbackHome;
  const events = join(home, "service-events");
  const timeline = () => (existsSync(events) ? readFileSync(events, "utf8").trim().split("\n") : []);
  const count = (event) => timeline().filter((line) => line.startsWith(event + " ")).length;
  const state = () => api.getState();
  const explorer = () => state().foundation.explorer;
  const row = (alias) => explorer().rows.find((r) => r.alias === alias);
  const status = (alias) => row(alias).service?.status;
  const msg = (alias, action, type = "serviceAction") => ({
    type,
    action,
    key: row(alias).key,
    revision: state().revision,
  });
  const group = (action) => ({ type: "orchestrationAction", action, revision: state().revision });
  const select = async (alias) =>
    assert.equal(await command("deviceExplorer", msg(alias, "select", "explorer")), true);
  const open = async (alias) => {
    if (state().foundation.alias !== alias) await command("selectMember", alias);
    assert.equal(await command("deviceExplorer"), true);
    await waitFor(() => api.isPanelReady(), "orchestration panel");
    await select(alias);
  };
  const control = async (alias, action, extra) => {
    const result = await confirm("deviceExplorer", { ...msg(alias, action), ...extra });
    assert(
      result,
      JSON.stringify({ alias, action, service: row(alias).service, group: explorer().orchestration }),
    );
    return result;
  };
  const execute = async (action, order) => {
    const result = await confirm("deviceExplorer", group(action));
    assert.deepEqual(
      result,
      { action, completed: order },
      JSON.stringify([explorer().orchestration, status("second"), status("first"), timeline()]),
    );
  };
  const order = ["second", "first"];
  await open("first");
  assert.deepEqual(
    explorer().orchestration.order,
    order.map((alias) => row(alias).key),
  );
  assert.match(row("first").service.installBlocked, /second/);
  assert.equal(await command("deviceExplorer", group("start")), undefined);
  for (const alias of order) {
    await open(alias);
    const proposal = await confirm("deviceExplorer", msg(alias, "resolve", "environmentAction"));
    assert(proposal?.target?.digest, JSON.stringify(row(alias).dependencies.versions));
    const environment = await confirm("deviceExplorer", {
      ...msg(alias, "apply", "environmentAction"),
      digest: proposal.target.digest,
    });
    assert.equal(environment?.status, "ready", JSON.stringify(row(alias).dependencies.versions));
    assert.equal(await command("deviceExplorer", msg(alias, "back", "explorer")), true);
    assert.equal((await preview()).needed.length, 0);
    assert((await confirm())?.current, state().foundation.delivery.error);
    await open(alias);
    const service = await control(alias, "install", {
      releaseId: row(alias).releaseId,
      restart: "on-failure",
      orchestration: { dependsOn: [], health: { type: "tcp", port: 1 } },
    });
    assert.equal(service.state, "inactive");
    assert.equal(service.health.state, "stopped");
    assert.equal(service.lockDigest, proposal.target.digest);
    if (alias === "second") assert.equal(service.orchestration.health.port, expected.groupPort);
    else {
      assert.equal(service.orchestration.health.type, expected.diagnostics ? "heartbeat" : "process");
      assert.equal(service.orchestration.dependsOn[0].projectId, row("second").projectId);
      assert.match(row("first").service.startBlocked, /second/);
      assert.equal(await command("deviceExplorer", msg("first", "start")), undefined);
    }
  }
  assert.equal(await command("deviceExplorer", { ...group("start"), revision: 0 }), undefined);
  await execute("start", order);
  const upstream = status("second");
  const downstream = status("first");
  assert.equal(upstream.health.state, "healthy");
  assert.equal(downstream.health.state, "healthy");
  assert.equal(upstream.restarts, 0);
  if (expected.diagnostics)
    return require("./diagnostics.cjs")({
      home,
      count,
      state,
      row,
      status,
      select,
      control,
      execute,
      command,
      checks,
      waitFor,
    });
  assert.deepEqual(
    timeline().map((line) => line.split(" ").slice(0, 2).join(" ")),
    ["second start", "second ready", "first start"],
  );
  assert.equal(await command("deviceExplorer", group("start")), undefined);
  checks.push(
    "Group started in dependency order, verified loopback TCP readiness before starting the consumer, rejected invalid and stale actions",
  );
  if (expected.workspaceRollback)
    return require("./workspace-rollback.cjs")({
      home,
      paths,
      state,
      row,
      status,
      explorer,
      timeline,
      msg,
      group,
      order,
      open,
      select,
      control,
      execute,
      preview,
      confirm,
      command,
      checks,
      waitFor,
    });

  const stale = group("stop");
  await command("sshDisconnect");
  assert.equal(state().ssh.connected, false);
  const offline = join(home, "offline");
  writeFileSync(offline, "close test listener", { flag: "wx" });
  await waitFor(
    () => count("second offline") && count("second start") === 2 && count("first stop") === 1,
    "unhealthy live process restart and consumer suspension",
  );
  assert.equal(count("first start"), 1);
  await new Promise((resolve) => setTimeout(resolve, 2600));
  assert.equal(count("first start"), 1, "consumer launched before its dependency was healthy");
  unlinkSync(offline);
  await waitFor(() => count("first start") === 2, "automatic recovery without SSH");
  assert.equal(count("second ready"), 2);
  const after = timeline();
  assert(
    after.findLastIndex((s) => s.startsWith("second ready ")) <
      after.findLastIndex((s) => s.startsWith("first start ")),
  );
  await command("sshReconnect");
  assert.equal(await command("deviceExplorer", stale), undefined);
  await waitFor(
    () => order.every((a) => status(a)?.health?.state === "healthy"),
    "healthy group after reconnect",
    200,
  );
  for (const alias of order) {
    const current = status(alias);
    assert.notEqual(current.pid, alias === "second" ? upstream.pid : downstream.pid);
    assert.equal(current.restarts, 1, JSON.stringify(current));
    assert(current.health.checkedAt > 0);
  }
  const recovered = status("second").pid;
  checks.push(
    "With SSH disconnected, closed listener kept its PID alive until health recovery. Consumer stopped, waited and resumed after the provider",
  );
  writeFileSync(join(home, "exit-once"), "crash only the consumer", { flag: "wx" });
  await waitFor(
    () => status("first")?.restarts === 2 && status("first")?.health?.state === "healthy",
    "downstream crash recovery in Device Explorer",
    200,
  );
  assert.equal(status("second").pid, recovered);
  assert.equal(count("second start"), 2);
  await select("second");
  const logs = await control("second", "logs");
  assert(logs.lineCount >= 5);
  assert.deepEqual(row("second").service.logs.lines, []);
  const output = readFileSync(
    join(home, ".jetanvil/services", row("second").projectId, row("second").environment, "output.log"),
    "utf8",
  );
  assert(output.includes("Service health: degraded") && output.includes("Service health: unhealthy"), output);
  const beforeStop = timeline().length;
  await execute("stop", ["first", "second"]);
  assert.deepEqual(
    timeline()
      .slice(beforeStop)
      .map((s) => s.split(" ").slice(0, 2).join(" ")),
    ["first stop", "second stop"],
    JSON.stringify(timeline()),
  );
  assert.equal(await command("deviceExplorer", msg("second", "remove")), undefined);
  for (const alias of ["first", "second"]) {
    await select(alias);
    assert.equal(status(alias).health.state, "stopped");
    assert.equal((await control(alias, "remove")).state, "absent");
  }
  checks.push(
    "Verified isolated consumer restart, persistent degraded and unhealthy events, reverse shutdown and dependent removal guard",
  );
  await command("sshDisconnect");
};
