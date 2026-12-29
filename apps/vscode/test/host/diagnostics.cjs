// Only the disposable probes read these switches. Exercise real status polling,
// installation, acknowledgment and cleanup through the packaged extension.
const assert = require("node:assert/strict");
const { writeFileSync, unlinkSync } = require("node:fs");
const { join } = require("node:path");

module.exports = async function diagnostics({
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
}) {
  const view = (alias) => row(alias)?.service?.diagnostics;
  const healthy = (alias) => status(alias)?.health?.state === "healthy";
  const provider = status("second").pid;
  assert.equal(status("second").orchestration.health.type, "http");
  assert.equal(status("second").orchestration.health.path, "/health");
  assert.equal(count("second ready"), 1);
  const fault = join(home, "fault");
  await select("first");
  writeFileSync(fault, "return HTTP 200 with a failing JSON status", { flag: "wx" });
  const alert = await waitFor(() => view("second")?.alert, "unselected provider alert");
  assert.equal(alert.severity, "warning");
  assert.equal(alert.acknowledged, false);
  assert.equal(status("second").pid, provider);
  assert.equal(count("second start"), 1);
  assert.equal(status("second").health.state, "degraded");
  assert(healthy("first"));
  assert(!view("first").alert);
  assert.equal(status("second").diagnostics.at(-1).code, "json-mismatch");
  assert.equal(status("second").diagnostics.at(-1).httpStatus, 200);
  assert(!JSON.stringify(state()).includes("private-response-marker"));
  const ack = () => ({
    type: "acknowledgeAlert",
    key: row("second").key,
    id: alert.id,
    revision: state().revision,
  });
  assert.equal(await command("deviceExplorer", ack()), undefined);
  await select("second");
  assert.equal(await command("deviceExplorer", { ...ack(), revision: 0 }), undefined);
  assert.equal(await command("deviceExplorer", { ...ack(), id: "0000000000000000" }), undefined);
  assert.equal(await command("deviceExplorer", ack()), true);
  assert.equal(view("second").alert.acknowledged, true);
  assert.equal(await command("deviceExplorer", ack()), undefined);
  unlinkSync(fault);
  await waitFor(() => healthy("second") && !view("second").alert, "HTTP recovery");
  assert.equal(status("second").pid, provider);
  assert.equal(status("second").diagnostics.at(-1).code, "recovered");
  assert.equal(view("second").events[0].severity, "info");
  checks.push(
    "Detected HTTP 200 with wrong JSON on an unselected project, isolated alert acknowledgment, recovered without restart or leaking the response",
  );

  // Normal device telemetry pauses on the project page. Known supervised
  // services remain observable with health notifications enabled.
  assert.equal(
    await command("deviceExplorer", { type: "explorer", action: "back", revision: state().revision }),
    true,
  );
  assert.notEqual(state().tab, "device");
  writeFileSync(fault, "repeat the incident", { flag: "wx" });
  const repeat = await waitFor(() => view("second")?.alert, "background alert");
  unlinkSync(fault);
  assert.notEqual(repeat.id, alert.id);
  assert.equal(repeat.acknowledged, false);
  assert.equal(await command("deviceExplorer", ack()), undefined);
  await waitFor(() => healthy("second") && !view("second").alert, "background recovery");
  assert.equal(status("second").pid, provider);
  assert.equal(await command("deviceExplorer"), true);
  checks.push("Background health polling caught a fresh incident and recovery away from Device Explorer");

  // A missed heartbeat should still be diagnosed when the workstation is offline.
  await command("sshDisconnect");
  assert.equal(state().ssh.connected, false);
  const stall = join(home, "stall");
  writeFileSync(stall, "keep consumer alive but stop reporting progress", { flag: "wx" });
  await waitFor(() => count("first start") === 2, "consumer restart while disconnected");
  unlinkSync(stall);
  await command("sshReconnect");
  await waitFor(() => healthy("first") && healthy("second"), "healthy pair on reconnect", 200);
  const history = status("first").diagnostics;
  for (const state of ["degraded", "unhealthy"])
    assert(
      history.some((e) => e.state === state && e.code === "heartbeat-stale"),
      JSON.stringify(history),
    );
  assert.equal(history.at(-1).code, "recovered");
  assert.equal(view("first").events[0].id, history.at(-1).id);
  assert(!view("first").alert);
  assert.equal(status("first").restarts, 1);
  assert.equal(status("second").pid, provider);
  assert.equal(count("second start"), 1);
  assert(!JSON.stringify(state()).includes("private-response-marker"));
  checks.push(
    "Stalled main-process heartbeat caused an isolated restart offline. Retained failure and recovery timeline survived SSH reconnect",
  );
  await execute("stop", ["first", "second"]);
  for (const alias of ["first", "second"]) {
    await select(alias);
    assert(!view(alias)?.alert);
    assert.equal((await control(alias, "remove")).state, "absent");
    assert(!view(alias)?.events?.length);
  }
  await command("sshDisconnect");
};
