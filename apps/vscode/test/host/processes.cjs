// Validate the installed VSIX through the public commands and actual VS Code pseudoterminals.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

module.exports = async function processes({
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
  const current = () => api.getState().foundation;
  const app = () => current().process.app;
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      return false;
    }
  };
  const select = async (key) => {
    if (current().alias !== key) await command("selectMember", key);
    assert.equal(current().alias, key);
  };
  const verify = async () => {
    assert.equal((await preview()).current, true);
    assert.equal(current().process.blocked, undefined);
    assert.equal(current().process.debugBlocked, undefined);
  };
  const terminal = (key, mode) =>
    waitFor(
      () => {
        const t = vscode.window.activeTerminal;
        return t?.name === ["JetAnvil", key, "orin-nano-dev", mode, "ja-loopback"].join(" · ") && t;
      },
      key + " " + mode + " terminal",
    );
  const phase = (key, pid, name) =>
    waitFor(
      () => {
        const path = join(home, "probe-" + key + ".json");
        if (!existsSync(path)) return;
        const value = JSON.parse(readFileSync(path, "utf8"));
        return value.pid === pid && value.phase === name && value;
      },
      key + " " + name,
    );
  async function launch(action, mode) {
    const session = await confirm(action);
    assert.equal(session?.status, "running", JSON.stringify(current().process));
    assert.equal(session.mode, mode);
    assert.equal(session.releaseId, current().delivery.plan.previous);
    const term = await terminal(current().alias, mode);
    assert(alive(session.pid));
    return { ...session, term };
  }
  const runs = {};
  for (const key of ["first", "second"]) {
    await select(key);
    await verify();
    const run = (runs[key] = await launch("processStart", "run"));
    const report = await phase(key, run.pid, "ready");
    assert.equal(await command("processStart"), undefined);
    assert.equal(await command("processDebug"), undefined);
    checks.push(key + " · Python files checked " + report.checked + " · syntax errors " + report.errors);
  }
  assert.notEqual(runs.first.pid, runs.second.pid);
  assert.notEqual(runs.first.sessionId, runs.second.sessionId);
  assert(current().members.every((m) => m.status === "Running"));
  const explorer = () => current().explorer;
  const row = (alias) => explorer().rows.find((r) => r.alias === alias);
  const intent = (action, alias) => ({
    revision: api.getState().revision,
    type: "explorer",
    action,
    key: alias && row(alias).key,
  });
  const act = (action, alias) => command("deviceExplorer", intent(action, alias));
  const open = async () => {
    assert.equal(await command("deviceExplorer"), true);
    await waitFor(() => api.isPanelReady(), "Device Explorer Webview ready");
    assert.equal(api.getState().tab, "device");
    assert.equal(explorer().rows.length, 2);
    assert(explorer().architecture);
    assert.equal(explorer().error, undefined);
  };
  await open();
  for (const key of ["first", "second"]) {
    const member = row(key);
    assert.equal(member.integrity, "verified", JSON.stringify(member));
    assert.equal(member.releaseId, runs[key].releaseId);
    assert.equal(member.app.sessionId, runs[key].sessionId);
    assert.equal(member.app.pid, runs[key].pid);
    assert.equal(member.files, expected.counts[key]);
    assert(member.bytes > 0 && member.checkedAt && !member.busy);
  }
  const stale = intent("stop", "second");
  assert.equal(await act("select", "first"), true);
  assert.equal(current().alias, "second");
  assert(row("second").active && !row("first").active);
  assert.equal(await command("deviceExplorer", stale), undefined);
  assert.equal(await act("stop", "second"), undefined);
  const hasEvent = (key) => explorer().events.some((e) => e.includes("PID " + runs[key].pid + " ·"));
  assert(hasEvent("first") && !hasEvent("second"));
  assert.equal(explorer().output, undefined);
  assert.equal(await confirm("deviceExplorer", intent("follow", "first")), true);
  assert.equal(await act("pin", "first"), true);
  assert.equal(await act("select", "second"), true);
  assert.equal(explorer().logKey, row("first").key);
  assert(explorer().pinned && hasEvent("first") && !hasEvent("second"));
  runs.first.term.sendText("ping");
  await phase("first", runs.first.pid, "pong");
  await waitFor(() => explorer().outputLines > 0, "followed output line count");
  assert.deepEqual(explorer().output, []);
  assert(!JSON.stringify(api.getState()).includes("first pong"));
  assert.equal(await act("pin", "first"), true);
  assert.equal(explorer().output, undefined);
  assert(hasEvent("second") && !hasEvent("first"));
  assert.equal(await act("select", "first"), true);
  assert.equal(await act("focus", "first"), true);
  assert.equal(await terminal("first", "run"), runs.first.term);
  const secondRevision = String(api.getState().revision);
  assert.equal(await act("project", "first"), true);
  assert.equal(current().alias, "first");
  assert.equal(api.getState().tab, "plan");
  checks.push(
    "Device Explorer · verified both releases and PIDs, rejected stale and cross-project stops, pinned private logs, focused a terminal and switched projects",
  );
  assert.equal(await command("processStop", secondRevision), undefined);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  await command("processFocus");
  assert.equal(await terminal("first", "run"), runs.first.term);
  runs.first.term.sendText("ping");
  await phase("first", runs.first.pid, "pong");
  assert(alive(runs.second.pid));
  await verify();
  const shell = await launch("processShell", "shell");
  shell.term.sendText('pwd -P > "$HOME/shell-marker"');
  const marker = join(home, "shell-marker");
  await waitFor(
    () => existsSync(marker) && readFileSync(marker, "utf8").trim() === realpathSync(upstream.first),
    "interactive Bash in the pinned release",
  );
  assert(!JSON.stringify(api.getState()).includes("shell-marker"));
  await open();
  assert.equal(row("first").shell.pid, shell.pid);
  assert.equal(await act("shell", "first"), true);
  assert.equal(await terminal("first", "shell"), shell.term);
  assert.equal(await act("closeShell", "first"), true);
  assert.equal(await act("back"), true);
  await waitFor(() => current().process.shell.status === "stopped" && !alive(shell.pid), "shell cleanup");
  checks.push("Two live applications, independent terminal input, concurrent shell, terminal close");

  // Change only the diagnostic copy. A refused restart must preserve the two active PIDs.
  const copy = join(__dirname, "../workspace/first/ja-probe/check.py");
  const original = readFileSync(copy, "utf8");
  writeFileSync(copy, original + "\n# changed\n");
  assert.equal(await confirm("processRestart"), undefined);
  assert.match(current().process.error, /changed/);
  assert.equal(app().pid, runs.first.pid);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  writeFileSync(copy, original);
  checks.push("Stale restart refused before stopping either process");

  for (const key of ["first", "second"]) {
    const other = key === "first" ? "second" : "first";
    await select(key);
    await verify();
    const previous = runs[key];
    const next = (runs[key] = await launch("processRestart", "run"));
    await phase(key, next.pid, "ready");
    assert(!alive(previous.pid));
    assert.notEqual(next.sessionId, previous.sessionId);
    assert(alive(runs[other].pid));
    if (key === "first") {
      await open();
      assert.equal(await act("stop", key), true);
      assert.equal(row(key).app.status, "stopped");
      assert.equal(row(other).app.status, "running");
      assert.equal(await act("back"), true);
    } else assert.equal((await command("processStop")).status, "stopped");
    assert(!alive(next.pid));
    assert(alive(runs[other].pid));

    const debug = await launch("processDebug", "debug");
    const source = readFileSync(join(upstream[key], "ja-probe/check.py"), "utf8");
    const line = source.split("\n").indexOf('    mark("ready")') + 1;
    assert(line > 0);
    debug.term.sendText("break " + line);
    debug.term.sendText("continue");
    debug.term.sendText('p mark("breakpoint")');
    await phase(key, debug.pid, "breakpoint");
    debug.term.sendText("next");
    await phase(key, debug.pid, "ready");
    debug.term.sendText("quit");
    await waitFor(() => app().status === "exited" && !alive(debug.pid), "pdb exit");
    assert.equal(app().exitCode, 0);
    assert(alive(runs[other].pid));
    checks.push(key + " · isolated restart, stop, pdb breakpoint, next and clean exit");
    runs[key] = await launch("processStart", "run");
    await phase(key, runs[key].pid, "ready");
  }
  // Publish a new release without changing the process that owns the old one.
  const updated = join(__dirname, "../workspace/second/ja-probe/check.py");
  writeFileSync(updated, readFileSync(updated, "utf8") + "\n# new release\n");
  assert.equal((await preview()).needed.length, 1);
  const replacement = await confirm();
  assert(replacement?.current);
  await open();
  assert.equal(row("first").releaseId, runs.first.releaseId);
  assert.equal(row("second").releaseId, replacement.previous);
  assert.notEqual(row("second").releaseId, row("second").app.releaseId);
  assert.equal(row("second").app.releaseId, runs.second.releaseId);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  checks.push(
    "Device Explorer · a one-file update changed only the deployed release, both original PIDs survived",
  );
  // An out-of-band change invalidates launch approval. Read-only checks
  // can restore integrity status, but cannot grant that approval again.
  const extra = join(upstream.second, "ja-probe/untracked.txt");
  writeFileSync(extra, "unexpected", { flag: "wx" });
  await command("refreshDeviceExplorer");
  assert.equal(row("second").integrity, "changed");
  assert.equal(row("first").integrity, "verified");
  assert.equal(current().delivery.plan, undefined);
  unlinkSync(extra);
  await command("refreshDeviceExplorer");
  assert.equal(row("second").integrity, "verified");
  assert.equal(current().delivery.plan, undefined);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  checks.push("Remote drift invalidated launch approval without stopping either session");
  await command("sshDisconnect");
  await waitFor(() => !alive(runs.first.pid) && !alive(runs.second.pid), "both PTYs closed on disconnect");
  assert(!api.getState().ssh.connected);
  assert.equal(explorer().events.length, 0);
  assert(explorer().rows.every((r) => !r.app && !r.shell && !r.releaseId));
  await command("sshReconnect");
  assert.equal(row("first").releaseId, runs.first.releaseId);
  assert.equal(row("second").releaseId, replacement.previous);
  assert(explorer().rows.every((r) => r.integrity === "verified" && !r.app && !r.busy));
  assert.equal(current().delivery.plan, undefined);
  await command("refreshDeviceExplorer");
  assert.equal(explorer().events.length, 1);
  await command("sshDisconnect");
  checks.push(
    "Disconnect reaped both applications and cleared logs. Reconnect restored both versions without launch approval.",
  );
};
