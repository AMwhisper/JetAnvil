// Validate the installed VSIX through the public commands and actual VS Code pseudoterminals.
const assert = require("node:assert/strict");
const { existsSync, readFileSync, realpathSync, writeFileSync } = require("node:fs");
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
  const secondRevision = String(api.getState().revision);
  await select("first");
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
  shell.term.dispose();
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
    assert.equal((await command("processStop")).status, "stopped");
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
  await command("sshDisconnect");
  await waitFor(() => !alive(runs.first.pid) && !alive(runs.second.pid), "both PTYs closed on disconnect");
  assert(!api.getState().ssh.connected);
  checks.push("Disconnect reaped both applications");
};
