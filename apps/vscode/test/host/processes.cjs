// Validate the installed VSIX through the public commands and actual VS Code pseudoterminals.
const assert = require("node:assert/strict");
const {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { dirname, join } = require("node:path");
const vscode = require("vscode");
const sha256 = (text) => require("node:crypto").createHash("sha256").update(text).digest("hex");

module.exports = async function processes({
  api,
  command,
  checks,
  waitFor,
  expected,
  confirm,
  preview,
  upstream,
  edit,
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
    const plan = await preview();
    if (!plan.current) {
      assert.deepEqual(plan.needed, []);
      assert.deepEqual(plan.removed, []);
      assert.equal(current().delivery.plan.version.kind, "locked");
      const next = await confirm();
      assert(next?.current, current().delivery.error);
      assert.deepEqual(next.uploaded, []);
      assert.notEqual(next.previous, plan.previous);
      assert.equal((await preview()).current, true);
    }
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
    const revision = api.getState().revision;
    const session = await confirm(action);
    assert.equal(
      session?.status,
      "running",
      JSON.stringify({
        action,
        before: revision,
        after: api.getState().revision,
        focused: vscode.window.state.focused,
        app: app()?.status,
        shell: current().process.shell?.status,
        error: current().process.error ?? current().delivery.error,
      }),
    );
    assert.equal(session.mode, mode);
    assert.equal(session.releaseId, current().delivery.plan.previous);
    const term = await terminal(current().alias, mode);
    assert(alive(session.pid));
    return { ...session, term };
  }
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
  const envIntent = (action, alias, source) => ({
    revision: api.getState().revision,
    type: "environmentAction",
    action,
    key: row(alias).key,
    ...(source && { source }),
  });
  const deps = (alias) => row(alias).dependencies;
  await open();
  assert(explorer().rows.every((r) => r.dependencies.status === "missing"));
  assert(deps("first").assessments.some((a) => a.key === "python:ja-fixture" && a.status === "Isolated"));
  assert.equal(await act("select", "first"), true);
  assert.equal(current().alias, "second");
  assert.equal(await command("deviceExplorer", envIntent("check", "second")), undefined);
  const staleInstall = envIntent("install", "first");
  assert.equal(await command("deviceExplorer", envIntent("source", "first", "pypi")), true);
  assert.equal(deps("first").status, "unchecked");
  assert.equal(await command("deviceExplorer", staleInstall), undefined);
  assert.equal(await command("deviceExplorer", envIntent("source", "first", "wheelhouse")), true);
  assert.equal((await command("deviceExplorer", envIntent("check", "first"))).status, "missing");
  const installed = await confirm("deviceExplorer", envIntent("install", "first"));
  assert.equal(installed?.status, "ready", JSON.stringify(deps("first")));
  assert.equal(installed.reused, false);
  assert.deepEqual(
    installed.packages.map((p) => p.name),
    ["ja-fixture", "ja-leaf"],
  );
  const lockFile = (key) => join(__dirname, "../workspace", key, "jetanvil.lock");
  const versions = (key) => deps(key).versions;
  const resolve = async (key) => {
    await confirm("deviceExplorer", envIntent("resolve", key));
    assert.equal(versions(key).error, undefined, JSON.stringify(versions(key)));
    return versions(key).proposal;
  };
  const apply = async (key, digest = versions(key).proposal.target.digest) =>
    confirm("deviceExplorer", { ...envIntent("apply", key), digest });
  async function lock(key) {
    const proposal = await resolve(key);
    assert.equal(proposal.kind, "lock");
    assert(!existsSync(lockFile(key)));
    assert.equal(
      await command("deviceExplorer", { ...envIntent("apply", key), digest: "0".repeat(64) }),
      undefined,
    );
    assert.equal((await apply(key))?.status, "ready", JSON.stringify(versions(key)));
    const current = versions(key).current;
    assert.equal(versions(key).state, "locked");
    const doc = JSON.parse(readFileSync(lockFile(key), "utf8"));
    assert.equal(doc.projectId, row(key).projectId);
    assert.equal(doc.python[row(key).environment].digest, current.digest);
    assert.deepEqual(
      current.packages.map((p) => p.name),
      ["ja-fixture", "ja-leaf"],
    );
    assert(current.packages.every((p) => /^[a-f0-9]{64}$/.test(p.sha256)));
    return current.digest;
  }
  const initialLock = await lock("first");
  assert.notEqual(deps("first").directory, installed.directory);
  assert.equal(deps("second").status, "missing");
  assert.equal(await act("back"), true);
  const starting = await edit();
  const prefixes = {};
  const runs = {};
  for (const key of ["first", "second"]) {
    await select(key);
    await verify();
    if (key === "second") {
      // No matching wheel. The first PTY and environment must survive the failed launch.
      const file = join(home, ".jetanvil/wheels/ja_fixture-2.0-py3-none-any.whl");
      const held = join(home, "unavailable.whl");
      renameSync(file, held);
      try {
        assert.equal(await confirm("processStart"), undefined);
        assert.equal(deps(key).status, "error", JSON.stringify(deps(key)));
        assert(alive(runs.first.pid) && existsSync(prefixes.first));
      } finally {
        renameSync(held, file);
      }
    }
    // Packages are installed after a confirmation of their own, before the program is reviewed.
    const run = (runs[key] = await launch(key === "second" ? ["processStart", 2] : "processStart", "run"));
    const report = await phase(key, run.pid, "ready");
    starting("Start " + key);
    assert.equal(report.version, key === "first" ? "1.0" : "2.0");
    assert.equal(report.prefix, deps(key).directory);
    assert.equal(deps(key).status, "ready");
    prefixes[key] = report.prefix;
    // Starting again offers a restart. Leaving that review keeps the program.
    for (const action of ["processStart", "processDebug"]) {
      const offered = command(action);
      await waitFor(() => api.isReviewOpen(), "restart review of a running program");
      await new Promise((resolve) => setTimeout(resolve, 250));
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      assert.equal(await offered, undefined);
      assert.equal(app().pid, run.pid);
      assert(alive(run.pid));
    }
    checks.push(key + " · Python files checked " + report.checked + " · syntax errors " + report.errors);
  }
  assert.notEqual(prefixes.first, prefixes.second);
  checks.push(
    "Python environments · explicit install and automatic launch with 1.0 and 2.0, transitive wheel, failed install preserved first PID, different verified prefixes",
  );
  assert.notEqual(runs.first.pid, runs.second.pid);
  assert.notEqual(runs.first.sessionId, runs.second.sessionId);
  assert(current().members.every((m) => m.status === "Running"));
  const monitoring = () => explorer().monitor;
  const monitor = (action, interval, revision = api.getState().revision) =>
    command("deviceExplorer", { type: "monitor", action, interval, revision });
  const samples = (count) =>
    waitFor(() => {
      const view = monitoring();
      if (view?.status === "error") throw Error(view.error);
      return view?.status === "live" && view.samples.length >= count && view.samples;
    }, "independent SSH telemetry");
  const wire = () =>
    readFileSync(join(dirname(home), "monitor-wire"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean);
  const earlier = new Set(wire()).size;
  await open();
  const revision = api.getState().revision;
  const readings = await samples(3);
  const latest = readings.at(-1);
  assert.equal(readings[0].cpuPercent, null);
  assert(Number.isFinite(latest.cpuPercent) && latest.cpuPercent >= 0 && latest.cpuPercent <= 100);
  assert(latest.memoryTotalMiB > 0 && latest.memoryUsedMiB <= latest.memoryTotalMiB);
  assert(latest.at > readings[0].at);
  assert.equal(api.getState().revision, revision);
  assert.equal(monitoring().interval, 1);
  assert.equal(new Set(wire()).size, earlier + 1);
  assert.equal(await monitor("interval", 0), undefined);
  assert.equal(await monitor("pause", undefined, revision - 1), undefined);
  assert.equal(await monitor("interval", 2), true);
  assert.equal(monitoring().interval, 2);
  assert.equal(await monitor("pause"), true);
  assert.equal(monitoring().status, "paused");
  const frozen = monitoring();
  const count = wire().length;
  await new Promise((resolve) => setTimeout(resolve, 2200));
  assert.deepEqual(monitoring(), frozen);
  assert.equal(wire().length, count);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  assert.equal(await monitor("interval", 1), true);
  assert.equal(await monitor("resume"), true);
  const restarted = await samples(2);
  assert(restarted[0].at > latest.at && restarted[0].cpuPercent === null);
  assert.equal(new Set(wire()).size, earlier + 2);
  assert.equal(api.getState().revision, revision);
  checks.push("Device monitoring · real SSH host sample " + JSON.stringify(latest));
  checks.push(
    "Single persistent monitor for both applications, interval change, pause without wire traffic and resume on a fresh channel",
  );
  for (const key of ["first", "second"]) {
    const member = row(key);
    assert.equal(member.integrity, "verified", JSON.stringify(member));
    assert.equal(member.releaseId, runs[key].releaseId);
    assert.equal(member.app.sessionId, runs[key].sessionId);
    assert.equal(member.app.pid, runs[key].pid);
    assert.equal(member.files, expected.counts[key]);
    assert(member.bytes > 0 && member.checkedAt && !member.busy);
  }
  const rowControl = (alias, lane, action) => ({
    type: "rowSession",
    key: row(alias).key,
    lane,
    action,
    revision: api.getState().revision,
  });
  const stale = intent("stop", "second");
  const staleRow = rowControl("first", "app", "stop");
  assert.equal(await act("select", "first"), true);
  assert.equal(api.getState().deviceSection, "project");
  assert(api.getState().deviceSectionRequest);
  assert.equal(current().alias, "second");
  assert(row("second").active && !row("first").active);
  assert.equal(await command("deviceExplorer", stale), undefined);
  assert.equal(await act("stop", "second"), undefined);
  assert.equal(await command("deviceExplorer", staleRow), undefined);
  assert.equal(await command("deviceExplorer", rowControl("second", "shell", "stop")), undefined);
  assert.equal(await command("deviceExplorer", rowControl("second", "app", "show")), true);
  assert.equal(explorer().selected, row("first").key);
  assert.equal(current().alias, "second");
  assert.equal(await command("deviceExplorer", { ...intent("select", "first"), section: "logs" }), true);
  assert.equal(api.getState().deviceSection, "logs");
  const hasEvent = (key) => explorer().events.some((e) => e.includes("PID " + runs[key].pid + " ·"));
  assert(hasEvent("first") && !hasEvent("second"));
  assert.equal(explorer().output, undefined);
  assert.equal(await confirm("deviceExplorer", intent("follow", "first")), true);
  assert.equal(await act("pin", "first"), true);
  assert.equal(await act("select", "second"), true);
  assert.equal(explorer().logKey, row("first").key);
  assert.equal(api.getState().deviceSection, "logs");
  assert(explorer().pinned && hasEvent("first") && !hasEvent("second"));
  runs.first.term.sendText("ping");
  await phase("first", runs.first.pid, "pong");
  await waitFor(() => explorer().outputLines > 0, "followed output line count");
  assert.deepEqual(explorer().output, []);
  assert(!JSON.stringify(api.getState()).includes("first pong"));
  await samples(3);
  assert.equal(monitoring().samples[0].at, restarted[0].at);
  assert.equal(new Set(wire()).size, earlier + 2);
  assert.equal(await command("deviceExplorer", { ...intent("select", "second"), section: "files" }), true);
  assert.equal(api.getState().deviceSection, "files");
  assert.equal(explorer().output, undefined);
  assert.equal(explorer().logKey, row("first").key);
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
  assert.equal(monitoring(), undefined);
  checks.push(
    "Device Explorer · verified both releases and PIDs, rejected stale and cross-project stops, pinned private logs, focused a terminal and switched projects",
  );
  assert.equal(await command("processStop", secondRevision), undefined);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  const editing = await edit();
  await command("processFocus");
  assert.equal(await terminal("first", "run"), runs.first.term);
  runs.first.term.sendText("ping");
  await phase("first", runs.first.pid, "pong");
  assert(alive(runs.second.pid));
  await verify();
  const shell = await launch("processShell", "shell");
  shell.term.sendText('printf "%s" "$VIRTUAL_ENV" > "$HOME/shell-env"');
  await waitFor(
    () =>
      existsSync(join(home, "shell-env")) && readFileSync(join(home, "shell-env"), "utf8") === prefixes.first,
    "shell virtual environment",
  );
  shell.term.sendText('pwd -P > "$HOME/shell-marker"');
  const marker = join(home, "shell-marker");
  await waitFor(
    () => existsSync(marker) && readFileSync(marker, "utf8").trim() === realpathSync(upstream.first),
    "interactive Bash in the pinned release",
  );
  // Ask Bash to render its prompt after cd, without exposing PTY output to the Webview.
  const prompt = join(home, "shell-prompt");
  shell.term.sendText('printf "%s" "${PS1@P}" > "$HOME/shell-root"');
  const rootPrompt = join(home, "shell-root");
  await waitFor(
    () => existsSync(rootPrompt) && /:\.\r?\n/.test(readFileSync(rootPrompt, "utf8")),
    "short project prompt",
  );
  assert(!readFileSync(rootPrompt, "utf8").includes("/releases/"));
  shell.term.sendText('cd /tmp && printf "%s" "${PS1@P}" > "$HOME/shell-prompt"');
  await waitFor(
    () => existsSync(prompt) && readFileSync(prompt, "utf8").includes(":/tmp"),
    "Bash prompt follows the current directory",
  );
  const rendered = readFileSync(prompt, "utf8");
  assert(rendered.startsWith("[ja-loopback | ") && rendered.includes(" · orin-nano-dev] "));
  const project = api.getState().project;
  if (/^[\w .+@-]{1,64}$/.test(project)) assert(rendered.includes(" | " + project.trim() + " · "));
  assert(!JSON.stringify(api.getState()).includes("shell-marker"));
  assert(!JSON.stringify(api.getState()).includes("shell-prompt"));
  editing("Focus a process terminal and open a remote shell");
  await open();
  assert.equal(row("first").shell.pid, shell.pid);
  assert.equal(await act("shell", "first"), true);
  assert.equal(await terminal("first", "shell"), shell.term);
  assert.equal(await act("closeShell", "first"), true);
  assert.equal(await act("back"), true);
  await waitFor(() => current().process.shell.status === "stopped" && !alive(shell.pid), "shell cleanup");
  checks.push(
    "Two live applications, independent PTYs, shell prompt with SSH host, project, environment and live path",
  );

  // Detect changes after the last observation and before stopping the original process.
  const unexpected = join(prefixes.first, "unexpected");
  writeFileSync(unexpected, "drift", { flag: "wx" });
  assert.equal(await confirm("processRestart"), undefined);
  assert.equal(deps("first").status, "changed");
  assert.equal(app().pid, runs.first.pid);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  await open();
  assert.equal(await command("deviceExplorer", envIntent("install", "first")), undefined);
  assert.equal(readFileSync(unexpected, "utf8"), "drift");
  unlinkSync(unexpected);
  assert.equal((await command("deviceExplorer", envIntent("check", "first"))).status, "ready");
  assert.equal(await act("back"), true);
  checks.push(
    "Python environment drift blocked restart, both application PIDs survived, restored contents verified",
  );

  // Change only the diagnostic copy. A refused restart must preserve the two active PIDs.
  const copy = join(__dirname, "../workspace/first/ja-probe/check.py");
  const original = readFileSync(copy, "utf8");
  await verify();
  writeFileSync(copy, original + "\n# changed\n");
  assert.equal(await confirm("processRestart"), undefined);
  assert.match(current().process.error, /changed/);
  assert.equal(app().pid, runs.first.pid);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  writeFileSync(copy, original);
  checks.push("Stale restart refused before stopping either process");

  await open();
  const bothLive = () => assert(alive(runs.first.pid) && alive(runs.second.pid));
  assert.equal(await act("select", "second"), true);
  const secondLock = await lock("second");
  prefixes.second = deps("second").directory;
  const secondBytes = readFileSync(lockFile("second"), "utf8");
  bothLive();
  assert.equal(await act("select", "first"), true);
  assert.equal(await resolve("first"), undefined);
  assert.match(versions("first").message, /up to date/);
  const firstBytes = readFileSync(lockFile("first"), "utf8");
  const nextWheel = join(home, ".jetanvil/wheels/ja_fixture-1.1-py3-none-any.whl");
  const held = join(home, "next.whl");
  renameSync(held, nextWheel);
  const candidate = await resolve("first");
  assert.equal(candidate.kind, "update");
  assert.deepEqual(
    candidate.changes.map((c) => [c.name, c.from, c.to]),
    [["ja-fixture", "1.0", "1.1"]],
  );
  // A reviewed wheel can disappear before installation. Never select a different version.
  renameSync(nextWheel, held);
  assert.equal(await apply("first"), undefined);
  assert(versions("first").error);
  assert.equal(readFileSync(lockFile("first"), "utf8"), firstBytes);
  bothLive();
  renameSync(held, nextWheel);
  const newer = await apply("first");
  assert.equal(newer?.status, "ready", JSON.stringify(versions("first")));
  assert.notEqual(newer.directory, prefixes.first);
  assert.equal(row("first").app.pythonLock, initialLock);
  assert.equal(versions("first").current.digest, candidate.target.digest);
  assert.equal(versions("first").history[0].digest, initialLock);
  bothLive();
  const revised = original + "\n# second deployment\n";
  const restartFirst = async (version, prefix, digest) => {
    assert.equal(await act("back"), true);
    if (version === "1.1") {
      writeFileSync(copy, revised);
      assert.equal((await preview()).needed.length, 1);
      assert((await confirm())?.current, current().delivery.error);
    }
    await verify();
    const prior = runs.first;
    runs.first = await launch("processRestart", "run");
    const report = await phase("first", runs.first.pid, "ready");
    assert.equal(report.version, version);
    assert.equal(report.source, sha256(version === "1.1" ? revised : original));
    assert.equal(report.prefix, prefix);
    assert.equal(app().pythonLock, digest);
    assert(!alive(prior.pid));
    bothLive();
    await open();
  };
  await restartFirst("1.1", newer.directory, candidate.target.digest);
  const history = (alias = "first") => row(alias).history;
  const newRelease = runs.first.releaseId;
  const oldRelease = history().releases.find((r) => r.lockDigest === initialLock)?.releaseId;
  assert(oldRelease && oldRelease !== newRelease);
  assert.equal(history().current, newRelease);
  assert.equal(
    history().releases.find((r) => r.releaseId === newRelease).lockDigest,
    candidate.target.digest,
  );
  assert(history().releases.some((r) => r.kind === "unlocked"));
  const secondPath = realpathSync(upstream.second);
  const newerLock = readFileSync(lockFile("first"), "utf8");
  const releaseIntent = (action, releaseId = oldRelease) => ({
    ...intent(action, "first"),
    type: "releaseAction",
    releaseId,
  });
  const releaseAction = (action, id) => command("deviceExplorer", releaseIntent(action, id));
  const restore = () => confirm("deviceExplorer", releaseIntent("rollback"));
  const summary = (id) => history().releases.find((release) => release.releaseId === id);
  assert.equal(Math.min(...history().releases.map((release) => release.number)), 1);
  assert.equal(Math.min(...history("second").releases.map((release) => release.number)), 1);
  assert.equal(summary(newRelease).number, summary(oldRelease).number + 1);
  assert.deepEqual(summary(newRelease).metadata, { commit: expected.counts.commit, dirty: true });
  assert.equal(await releaseAction("delete", newRelease), undefined);
  assert.equal(await confirm("deviceExplorer", releaseIntent("markStable")), true, history().error);
  assert(summary(oldRelease).stable);
  assert.equal(await releaseAction("delete", oldRelease), undefined);
  checks.push("Independent release numbers, Git provenance, stable and current deletion guards");
  assert.equal(await releaseAction("rollback"), undefined);
  assert.equal(await releaseAction("verify", history("second").current), undefined);
  assert.equal(await releaseAction("verify", newRelease), undefined);
  const verifyOld = async () => {
    assert.equal(await releaseAction("verify"), true, history().error);
    assert.equal(history().preview.releaseId, oldRelease);
    assert(history().preview.paths.includes("ja-probe/check.py"));
    assert.deepEqual(history().preview.diff, [{ path: "ja-probe/check.py", kind: "modified" }]);
    assert(history().preview.packages.some((p) => p.name === "ja-fixture" && p.version === "1.0"));
  };
  await verifyOld();
  assert.equal(
    await command("deviceExplorer", { ...releaseIntent("compare"), index: 0, path: "ignored" }),
    true,
    history().error,
  );
  const comparison = await waitFor(() => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputTextDiff && input;
  }, "native release diff");
  for (const [uri, expectedText] of [
    [comparison.original, revised],
    [comparison.modified, original],
  ]) {
    assert.equal(uri.scheme, "jetanvil-release");
    const document = await vscode.workspace.openTextDocument(uri);
    assert.equal(document.getText(), expectedText);
    assert(!document.isDirty);
  }
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  assert.equal(await releaseAction("discard"), true);
  checks.push("Native read-only rollback diff · current on the left and verified older source on the right");
  const oldPath = join(dirname(upstream.first), "releases", oldRelease, "files");
  for (const marker of [join(oldPath, "ja-probe", "untracked.py"), join(prefixes.first, "drift")]) {
    await verifyOld();
    writeFileSync(marker, "unexpected", { flag: "wx" });
    try {
      assert.equal(await restore(), undefined);
      assert(explorer().error && !history() && !row("first").releaseId);
      await command("refreshDeviceExplorer");
      assert.equal(history().current, newRelease);
      assert.equal(
        realpathSync(upstream.first),
        join(dirname(upstream.first), "releases", newRelease, "files"),
      );
      bothLive();
    } finally {
      unlinkSync(marker);
    }
  }
  await verifyOld();
  assert.equal(await restore(), true, history().error);
  assert.equal(history().current, oldRelease);
  assert.equal(row("first").releaseId, oldRelease);
  assert.equal(row("first").app.releaseId, newRelease);
  assert.equal(row("first").app.pythonLock, candidate.target.digest);
  assert.equal(current().delivery.plan, undefined);
  assert.equal(realpathSync(upstream.first), oldPath);
  assert.equal(readFileSync(join(upstream.first, "ja-probe/check.py"), "utf8"), original);
  assert.equal(readFileSync(copy, "utf8"), revised);
  assert.equal(readFileSync(lockFile("first"), "utf8"), newerLock);
  bothLive();
  const running = runs.first;
  const started = await confirm("deviceExplorer", releaseIntent("launch", oldRelease));
  assert.equal(started?.status, "running", history().error);
  runs.first = { ...started, term: await terminal("first", "run") };
  const restored = await phase("first", started.pid, "ready");
  assert.equal(restored.version, "1.0");
  assert.equal(restored.prefix, prefixes.first);
  assert.equal(restored.source, sha256(original));
  assert.equal(app().pythonLock, initialLock);
  assert.equal(app().releaseId, oldRelease);
  assert(!alive(running.pid));
  bothLive();
  assert.equal(realpathSync(upstream.second), secondPath);
  assert.equal(row("second").app.pid, runs.second.pid);
  assert.equal(readFileSync(lockFile("second"), "utf8"), secondBytes);
  assert.equal(readFileSync(lockFile("first"), "utf8"), newerLock);
  assert.equal(await releaseAction("history"), true);
  assert.equal(history().current, oldRelease);
  assert(history().releases.some((r) => r.releaseId === newRelease));
  writeFileSync(copy, original);
  checks.push(
    "Deployment history · zero-upload lock version, changed source and environment rejected, joint rollback, explicit restart verified old source hash and 1.0 prefix, second PID and local locks preserved",
  );
  const rollback = (digest) => command("deviceExplorer", { ...envIntent("rollback", "first"), digest });
  assert.equal(await rollback(secondLock), undefined);
  assert.equal(await rollback(initialLock), true);
  assert.equal(versions("first").proposal.kind, "rollback");
  const changed = join(prefixes.first, "drift-test");
  writeFileSync(changed, "unexpected", { flag: "wx" });
  assert.equal(await apply("first"), undefined);
  assert.equal(versions("first").current.digest, candidate.target.digest);
  bothLive();
  unlinkSync(changed);
  // Remove the original archive: rollback must verify and reuse the original prefix.
  unlinkSync(join(home, ".jetanvil/wheels/ja_fixture-1.0-py3-none-any.whl"));
  assert.equal((await apply("first"))?.directory, prefixes.first, JSON.stringify(versions("first")));
  assert.equal(row("first").app.pythonLock, initialLock);
  assert.equal(readFileSync(lockFile("first"), "utf8"), firstBytes);
  await restartFirst("1.0", prefixes.first, initialLock);
  assert.equal(readFileSync(lockFile("second"), "utf8"), secondBytes);
  assert.equal(row("second").app.pid, runs.second.pid);
  assert.equal(await act("back"), true);
  checks.push(
    "Python locks · direct and transitive hashes, failed update, 1.0 → 1.1, damaged rollback refused, offline 1.1 → 1.0, independent member preserved",
  );

  for (const key of ["first", "second"]) {
    const other = key === "first" ? "second" : "first";
    const kept = await edit();
    await select(key);
    await verify();
    const previous = runs[key];
    const next = (runs[key] = await launch("processRestart", "run"));
    await phase(key, next.pid, "ready");
    kept("Restart " + key);
    assert(!alive(previous.pid));
    assert.notEqual(next.sessionId, previous.sessionId);
    assert(alive(runs[other].pid));
    if (key === "first") {
      await open();
      assert.equal(await act("select", other), true);
      assert.equal(await command("deviceExplorer", staleRow), undefined);
      assert(alive(next.pid));
      assert.equal(await command("deviceExplorer", rowControl(key, "app", "stop")), true);
      assert.equal(explorer().selected, row(other).key);
      assert.equal(current().alias, key);
      checks.push("Comparison row stopped the exact replacement session without changing inspection or target");
      assert.equal(row(key).app.status, "stopped");
      assert.equal(row(other).app.status, "running");
      assert.equal(await act("back"), true);
    } else {
      const cancel = command("processStop");
      await new Promise((r) => setTimeout(r, 400));
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      assert.equal(await cancel, undefined);
      assert(alive(next.pid) && alive(runs[other].pid));
      const request = command("processStop");
      await new Promise((r) => setTimeout(r, 400));
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      assert.equal((await request).status, "stopped");
      kept("Stop " + key);
    }
    assert(!alive(next.pid));
    assert(alive(runs[other].pid));

    const debug = await launch("processDebug", "debug");
    const source = readFileSync(join(upstream[key], "ja-probe/check.py"), "utf8");
    const line = source.split("\n").indexOf('    mark("ready")') + 1;
    assert(line > 0);
    debug.term.sendText("break " + line);
    debug.term.sendText("continue");
    debug.term.sendText('p mark("breakpoint")');
    assert.equal((await phase(key, debug.pid, "breakpoint")).prefix, prefixes[key]);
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
  checks.push("Local source, cursor and selection retained across Start, Project Shell, Restart and Stop");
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
  // Roll back a selected member without changing the editor's target or its approval.
  assert.equal(current().alias, "second");
  assert.equal(await act("select", "first"), true);
  for (const id of [newRelease, oldRelease]) {
    assert.equal(await releaseAction("verify", id), true, history().error);
    assert.equal(await confirm("deviceExplorer", releaseIntent("rollback", id)), true, history().error);
    assert.equal(history().current, id);
    assert.equal(realpathSync(join(home, "JetAnvil/first")), realpathSync(upstream.first));
    assert(realpathSync(join(home, "JetAnvil/first")).endsWith("/releases/" + id + "/files"));
    assert.equal(row("first").app.releaseId, oldRelease);
    assert.equal(current().alias, "second");
    assert.equal(current().delivery.plan.previous, replacement.previous);
    assert.equal(row("second").releaseId, replacement.previous);
    bothLive();
  }
  assert.equal(await act("select", "second"), true);
  checks.push("Inactive member rollback · both PIDs, editing target and active member approval preserved");
  // An out-of-band change invalidates launch approval. Read-only checks
  // can restore integrity status, but cannot grant that approval again.
  const extra = join(upstream.second, "ja-probe/untracked.py");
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
  // Hide the panel with another editor. A hidden panel must not collect more data.
  await samples(2);
  await vscode.window.showTextDocument(vscode.Uri.file(join(__dirname, "package.json")), { preview: false });
  await waitFor(() => !monitoring(), "monitor stopped on hidden panel");
  const hiddenCount = wire().length;
  await new Promise((resolve) => setTimeout(resolve, 1250));
  assert.equal(wire().length, hiddenCount);
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  const visibleAgain = await samples(2);
  assert.equal(visibleAgain[0].cpuPercent, null);
  assert(alive(runs.first.pid) && alive(runs.second.pid));
  const loginEvents = () => readFileSync(join(dirname(home), "login-wire"), "utf8");
  const login = vscode.window.terminals.find((term) => term.name === "SSH · ja-loopback");
  assert(login);
  assert.equal(loginEvents(), "open\ninput\n");
  assert.equal(await confirm("openExample"), undefined);
  assert.equal(await confirm("sshDisconnect"), undefined);
  assert(api.getState().ssh.connected && alive(runs.first.pid) && alive(runs.second.pid));
  assert(vscode.window.terminals.includes(login));
  const manifest = join(__dirname, "../workspace", current().alias, "jetanvil.yaml");
  const saved = readFileSync(manifest);
  try {
    writeFileSync(manifest, "version: [invalid");
    await waitFor(() => api.getState()?.issues?.length, "invalid project with live sessions");
    assert.equal(api.getState().foundation, undefined);
    assert.equal(api.getViewTitles()["jetanvil.sessions"], "Sessions");
    assert.equal(await command("projectDeploy"), undefined);
    const picker = command("processStop");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    assert.equal(await picker, undefined);
    assert(alive(runs.first.pid) && alive(runs.second.pid));
  } finally {
    writeFileSync(manifest, saved);
  }
  await waitFor(() => current()?.explorer?.rows.every((r) => r.app?.status === "running"), "session recovery");
  assert.equal(current().delivery.plan, undefined);
  checks.push("Invalid configuration kept both sessions, disabled deployment and restored no approval");
  const closing = command("sshDisconnect");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  assert.equal(await closing, true);
  checks.push("Workspace replacement and disconnect default to Cancel with both applications and login intact");
  await waitFor(
    () => !vscode.window.terminals.includes(login) && loginEvents() === "open\ninput\nclosed\n",
    "device login closed with the SSH connection",
  );
  assert.equal(monitoring(), undefined);
  await waitFor(() => !alive(runs.first.pid) && !alive(runs.second.pid), "both PTYs closed on disconnect");
  assert(!api.getState().ssh.connected);
  assert.equal(explorer().events.length, 0);
  assert(explorer().rows.every((r) => !r.app && !r.shell && !r.releaseId));
  await command("sshReconnect");
  assert(!vscode.window.terminals.some((term) => term.name === "SSH · ja-loopback"));
  checks.push(
    "One login survived project switches and isolated launches, closed on disconnect and stayed closed",
  );
  assert.equal(row("first").releaseId, runs.first.releaseId);
  assert.equal(row("second").releaseId, replacement.previous);
  assert.equal(versions("first").current.digest, initialLock);
  assert.equal(versions("first").history[0].digest, candidate.target.digest);
  assert.equal(versions("second").current.digest, secondLock);
  assert.equal(history().current, oldRelease);
  assert(history().releases.some((r) => r.releaseId === newRelease));
  for (const key of ["first", "second"]) assert.equal(deps(key).directory, prefixes[key]);
  assert(explorer().rows.every((r) => r.integrity === "verified" && !r.app && !r.busy));
  assert.equal(current().delivery.plan, undefined);
  await command("refreshDeviceExplorer");
  assert.equal(explorer().events.length, 1);
  const idle = await samples(2);
  assert(idle[0].at > visibleAgain.at(-1).at && idle[0].cpuPercent === null);
  assert(idle.at(-1).cpuPercent !== null);
  checks.push(
    "Monitoring stopped while hidden, resumed on reveal and sampled the idle host after disconnect and reconnect",
  );
  assert.equal(await act("select", "first"), true);
  assert(summary(oldRelease).stable);
  assert.equal(await confirm("deviceExplorer", releaseIntent("unmarkStable")), true, history().error);
  assert(!summary(oldRelease).stable);
  assert.equal(await confirm("deviceExplorer", releaseIntent("delete", newRelease)), undefined);
  assert(summary(newRelease));
  const deletion = releaseAction("delete", newRelease);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
  await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  assert.equal(await deletion, true, history().error);
  assert(!summary(newRelease));
  assert(!existsSync(join(dirname(upstream.first), "releases", newRelease)));
  assert.equal(realpathSync(upstream.first), oldPath);
  assert.equal(realpathSync(upstream.second), realpathSync(join(home, "JetAnvil/second")));
  assert(existsSync(newer.directory));
  checks.push(
    "Stable mark survived reconnect · Cancel by default · explicit single release deletion preserved both links and venv",
  );
  // Inspect a different source without resolving, installing or downloading packages.
  assert.equal(await command("deviceExplorer", envIntent("source", "first", "pypi")), true);
  await command("sshDisconnect");
  await command("sshReconnect");
  assert.equal(deps("first").source, "pypi");
  assert.equal(deps("first").status, "missing");
  assert.equal(deps("second").source, "wheelhouse");
  assert.equal(deps("second").directory, prefixes.second);
  assert.equal(await act("select", "first"), true);
  assert.equal(await command("deviceExplorer", envIntent("source", "first", "wheelhouse")), true);
  assert.equal((await command("deviceExplorer", envIntent("check", "first"))).directory, prefixes.first);
  checks.push("Reconnect restored each member's package source and rechecked the locked environment");

  {
    // Another program may end while a review is open. The confirmation still counts.
    await select("first");
    await verify();
    const ending = await launch("processStart", "run");
    await select("second");
    await verify();
    const review = command("processStart");
    await new Promise((resolve) => setTimeout(resolve, 400));
    process.kill(ending.pid);
    await waitFor(() => row("first").app?.status !== "running", "the first program ends during the review");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    const kept = await review;
    assert.equal(kept?.status, "running", "The confirmation was dropped: " + JSON.stringify(current().process));
    assert(alive(kept.pid));
    checks.push("A program of another project ended during the review and the confirmed start still ran");

    // Saving the program under review changes what would run. Nothing may start, and JetAnvil says why.
    await command("processStop", String(api.getState().revision));
    await waitFor(() => !alive(kept.pid), "the second program stopped");
    await verify();
    const written = () =>
      readdirSync(expected.logs, { recursive: true })
        .filter((name) => /JetAnvil\.log$/.test(name))
        .map((name) => readFileSync(join(expected.logs, name), "utf8"))
        .join("");
    const explained = () => written().split("Nothing was done because").length - 1;
    const earlier = explained();
    const outdated = command("processStart");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const program = await vscode.workspace.openTextDocument(join(__dirname, "../workspace/second/ja-probe/check.py"));
    const change = new vscode.WorkspaceEdit();
    change.insert(program.uri, program.positionAt(program.getText().length), "# saved during the review\n");
    assert(await vscode.workspace.applyEdit(change));
    assert(await program.save());
    await waitFor(() => !current().delivery.plan, "the save withdraws the reviewed release");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    assert.equal(await outdated, undefined);
    assert.notEqual(row("second").app?.status, "running");
    await waitFor(() => explained() === earlier + 1, "an explanation for the dropped confirmation");
    checks.push("A save during the review withdrew the start and the output says why");

    // A list of projects stays open while the user reads. What ends meanwhile must not undo the choice.
    await select("first");
    await verify();
    const brief = await launch("processStart", "run");
    await select("second");
    const choosing = command("selectTarget");
    await new Promise((resolve) => setTimeout(resolve, 400));
    process.kill(brief.pid);
    await waitFor(() => row("first").app?.status !== "running", "a program ends while the list is open");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await choosing;
    assert.equal(current().alias, "first", "The chosen project was dropped");
    checks.push("A program ended while the project list was open and the chosen project still became active");

    // A listed program may end while the disconnect review is open. Closing the rest needs no second look.
    await select("first");
    await verify();
    const leaving = await launch("processStart", "run");
    await command("remoteTerminal");
    const closing = command("sshDisconnect");
    await new Promise((resolve) => setTimeout(resolve, 400));
    process.kill(leaving.pid);
    await waitFor(() => row("first").app?.status !== "running", "the listed program ends during the review");
    await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    assert.equal(await closing, true);
    assert(!api.getState().ssh.connected);
    checks.push("A listed program ended during the disconnect review and the connection still closed");
  }
  await command("sshDisconnect");
  checks.push(
    "Disconnect reaped both applications and cleared logs. Reconnect restored both versions without launch approval.",
  );
};
