// Only the two short-lived user units and probe files created by the loopback
// fixture are touched. Use public commands for every deployment and service action.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

module.exports = async function workspaceRollback({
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
}) {
  const panel = () => explorer().orchestration;
  const read = (action) => command("deviceExplorer", group(action));
  const snapshot = () =>
    order.map((alias) => ({
      key: row(alias).key,
      releaseId: row(alias).releaseId,
      lockDigest: status(alias).lockDigest,
    }));
  const binding = () =>
    order.map((alias) => ({
      path: realpathSync(paths[alias]),
      revision: status(alias).revision,
      pid: status(alias).pid,
      enabled: status(alias).enabled,
    }));
  const events = (offset) =>
    timeline()
      .slice(offset)
      .map((s) => s.split(" ").slice(0, 2).join(" "));
  const check = async (healthy) => {
    assert.deepEqual(await read("check"), { action: "check", healthy }, JSON.stringify(panel()));
  };
  const verifyRunning = async (expected) => {
    await command("refreshDeviceExplorer");
    await check(true);
    assert.deepEqual(snapshot(), expected);
    for (const alias of order) {
      const service = status(alias);
      assert.equal(service.state, "active");
      assert.equal(service.health.state, "healthy");
      assert.equal(service.releaseId, row(alias).releaseId);
      assert.equal(row(alias).history.current, service.releaseId);
      assert(realpathSync(paths[alias]).endsWith("/releases/" + service.releaseId + "/files"));
    }
  };
  const original = snapshot();
  const initial = binding();
  await check(true);
  await execute("checkpoint", order);
  const checkpoint = panel().checkpoint;
  assert(checkpoint.createdAt > 0);
  assert.deepEqual(checkpoint.members, original);
  assert.deepEqual(binding(), initial);
  await execute("stop", order.toReversed());
  await check(false);

  // Exercise a real lock transition on the consumer as well as changing both
  // source trees. Only this fixture's offline wheelhouse is used.
  const local = (alias, file) => join(__dirname, "../workspace", alias, file);
  for (const alias of order) {
    await open(alias);
    const source = local(alias, "ja-probe/check.py");
    let text = readFileSync(source, "utf8");
    if (alias === "first") {
      renameSync(join(home, "next.whl"), join(home, ".jetanvil/wheels/ja_fixture-1.1-py3-none-any.whl"));
      const proposal = await confirm("deviceExplorer", msg(alias, "resolve", "environmentAction"));
      assert.equal(proposal?.kind, "update", JSON.stringify(row(alias).dependencies.versions));
      const result = await confirm("deviceExplorer", {
        ...msg(alias, "apply", "environmentAction"),
        digest: proposal.target.digest,
      });
      assert.equal(result?.status, "ready", JSON.stringify(row(alias).dependencies.versions));
      // Only the old release will observe exit-once during rollback.
      text = text.replace('("1.0" if member', '("1.1" if member').replaceAll('"exit-once"', '"next-exit"');
      assert(text.includes('("1.1" if member') && text.includes('"next-exit"'));
    }
    writeFileSync(source, text + "\n# Second coordinated deployment\n");
    assert.equal(await command("deviceExplorer", msg(alias, "back", "explorer")), true);
    assert.equal((await preview()).needed.length, 1);
    const deployed = await confirm();
    assert(deployed?.current, state().foundation.delivery.error);
    await open(alias);
    const installed = await control(alias, "install", {
      releaseId: row(alias).releaseId,
      restart: "on-failure",
    });
    assert.equal(installed.releaseId, deployed.previous);
    assert.notEqual(installed.releaseId, original.find((member) => member.key === row(alias).key).releaseId);
  }
  await execute("start", order);
  const current = snapshot();
  const updated = binding();
  const localLock = readFileSync(local("first", "jetanvil.lock"), "utf8");
  assert.notEqual(current[1].lockDigest, original[1].lockDigest);
  await verifyRunning(current);
  const review = async () => {
    assert.deepEqual(
      await read("previewRollback"),
      { action: "previewRollback", completed: order },
      JSON.stringify(panel()),
    );
    assert(panel().preview);
  };
  await review();
  const stale = group("rollback");
  const transferred = () => readFileSync(join(home, "..", "project-wire"), "utf8");
  const uploads = transferred();
  await command("sshDisconnect");
  assert(!state().ssh.connected);
  await command("sshReconnect");
  await waitFor(
    () => panel()?.checkpoint && order.every((alias) => status(alias)?.health?.state === "healthy"),
    "workspace checkpoint after reconnect",
  );
  assert.deepEqual(panel().checkpoint, checkpoint);
  assert(!panel().preview);
  assert.equal(await command("deviceExplorer", stale), undefined);
  assert.equal(await command("deviceExplorer", group("rollback")), undefined);
  assert.deepEqual(binding(), updated);
  checks.push(
    "Healthy workspace checkpoint persisted across two new releases, a Python lock change and SSH reconnect",
  );

  const refuse = async () => {
    assert.equal(await confirm("deviceExplorer", group("rollback")), undefined);
    assert(panel().error, JSON.stringify(panel()));
    assert(!panel().preview);
  };
  // Damage the last member after reviewing the entire plan. Even the first
  // provider must retain its process, pin and current link on verification failure.
  const marker = join(initial[1].path, "ja-probe/unexpected.py");
  const before = timeline().length;
  await review();
  writeFileSync(marker, "drift", { flag: "wx" });
  try {
    await refuse();
    await verifyRunning(current);
    assert.deepEqual(binding(), updated);
    assert.deepEqual(events(before), []);
  } finally {
    unlinkSync(marker);
  }
  checks.push("Changed checkpoint content after preview rejected before touching either running service");

  await review();
  const failedAt = timeline().length;
  const fault = join(home, "exit-once");
  writeFileSync(fault, "interrupt the old consumer before readiness", { flag: "wx" });
  try {
    await refuse();
    assert(events(failedAt).includes("first crash"), JSON.stringify(events(failedAt)));
    await verifyRunning(current);
    assert(!existsSync(fault));
    checks.push(
      "A failed consumer startup restored both newer releases, service pins, Python locks and healthy processes",
    );
  } finally {
    if (existsSync(fault)) unlinkSync(fault);
  }

  const start = timeline().length;
  await review();
  const log = join(initial[1].path, "ja-probe/camera_web.log");
  writeFileSync(log, "runtime output", { flag: "wx" });
  await execute("rollback", order);
  assert.equal(readFileSync(log, "utf8"), "runtime output");
  assert.deepEqual(events(start), [
    "first stop",
    "second stop",
    "second start",
    "second ready",
    "first start",
  ]);
  await verifyRunning(original);
  assert.equal(transferred(), uploads, "restoring retained releases must not upload new sources");
  assert.equal(readFileSync(local("first", "jetanvil.lock"), "utf8"), localLock);
  for (const alias of order) {
    assert.equal(realpathSync(paths[alias]), initial[order.indexOf(alias)].path);
    assert(
      !readFileSync(join(paths[alias], "ja-probe/check.py"), "utf8").includes(
        "Second coordinated deployment",
      ),
    );
    assert(readFileSync(local(alias, "ja-probe/check.py"), "utf8").includes("Second coordinated deployment"));
  }
  checks.push(
    "Joint rollback stopped consumers first, restored both current links and unit pins, reused the previous Python environment and restarted in health order",
  );
  await execute("stop", order.toReversed());
  for (const alias of order.toReversed()) {
    await select(alias);
    assert.equal((await control(alias, "remove")).state, "absent");
  }
  await command("sshDisconnect");
};
