// Observe the installed VSIX through VS Code's own debug API and DAP tracker.
const assert = require("node:assert/strict");
const { existsSync, realpathSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

module.exports = async function ({
  api,
  home,
  command,
  checks,
  waitFor,
  workspace,
  select,
  preview,
  confirm,
}) {
  const state = () => api.getState();
  const row = (alias) => state().foundation.explorer.rows.find((r) => r.alias === alias);
  const intent = (alias, action) => ({
    type: "explorer",
    action,
    key: row(alias).key,
    revision: state().revision,
  });
  const sessions = new Map();
  const tracker = vscode.debug.registerDebugAdapterTrackerFactory("jetanvil", {
    createDebugAdapterTracker(session) {
      const record = { session, stops: [], failures: [] };
      sessions.set(session.id, record);
      return {
        onDidSendMessage(message) {
          if (message.event === "stopped") record.stops.push(message.body);
          if (message.type === "response" && !message.success)
            record.failures.push([message.command, message.message]);
        },
      };
    },
  });
  const termination = vscode.debug.onDidTerminateDebugSession(({ id }) => {
    const record = sessions.get(id);
    if (record) record.ended = true;
  });
  const source = (alias) => join(workspace, alias, "ja-debug", alias === "first" ? "probe.py" : "probe.cpp");
  const breakpoints = ["first", "second"].map(
    (alias) =>
      new vscode.SourceBreakpoint(
        new vscode.Location(vscode.Uri.file(source(alias)), new vscode.Position(2, 0)),
      ),
  );
  async function stopped(record, count) {
    return waitFor(
      () => {
        assert(
          !record.ended,
          JSON.stringify([record.session.name, record.failures, state().foundation.process]),
        );
        return record.stops[count - 1];
      },
      record.session.name + " stop " + count,
    );
  }
  async function inspect(record, line, value) {
    const { session, alias } = record;
    const threadId = record.stops.at(-1).threadId;
    const stack = await session.customRequest("stackTrace", { threadId, startFrame: 0, levels: 1 });
    const frame = stack.stackFrames[0];
    assert.equal(frame.source?.path, source(alias));
    assert.equal(frame.line, line);
    const { scopes } = await session.customRequest("scopes", { frameId: frame.id });
    const locals = scopes.find((scope) => /^locals$/i.test(scope.name));
    assert(locals, JSON.stringify(scopes));
    const { variables } = await session.customRequest("variables", {
      variablesReference: locals.variablesReference,
    });
    assert.equal(variables.find((v) => v.name === "value")?.value, String(value));
  }
  async function launch(alias, language, before) {
    await select(alias);
    const plan = await preview();
    assert(plan.current);
    assert.equal(state().foundation.process.nativeBlocked, undefined);
    if (alias === "first") {
      const tool = () => state().foundation.process.debugpy;
      await waitFor(() => tool() && tool().status !== "checking", "automatic debugpy inspection");
      const wheel = "debugpy-1.8.20-py2.py3-none-any.whl";
      if (existsSync(join(home, ".jetanvil", "wheels", wheel))) {
        // Only select the offline action, on the disposable loopback host.
        assert.equal(state().ssh.host, "ja-loopback");
        assert.equal(tool().status, "missing", JSON.stringify(tool()));
        assert.equal(state().foundation.process.blocked, undefined);
        const canceled = command("installDebugpy");
        await new Promise((resolve) => setTimeout(resolve, 400));
        await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
        await canceled;
        assert(!existsSync(join(home, ".jetanvil", "tools", wheel)));
        const request = command("installDebugpy");
        await new Promise((resolve) => setTimeout(resolve, 400));
        await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
        await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
        await request;
        assert.equal(tool().provider, "private", JSON.stringify(tool()));
        assert(existsSync(join(home, ".jetanvil", "tools", wheel)));
        assert.equal((await command("checkDebugpy")).provider, "private");
        assert.equal(state().foundation.delivery.plan.previous, plan.previous);
        checks.push("Missing debugpy · cancel · offline install · verified private adapter without redeploy");
      }
      assert.equal(tool().status, "ready", JSON.stringify(tool()));
      await confirm("nativeDebug");
    } else {
      assert.equal(await command("deviceExplorer"), true);
      await waitFor(() => api.isPanelReady(), "Device Explorer");
      assert.equal(await command("deviceExplorer", intent(alias, "select")), true);
      assert.equal(await command("deviceExplorer", { ...intent(alias, "native"), revision: 0 }), undefined);
      await confirm("deviceExplorer", intent(alias, "native"));
    }
    const record = await waitFor(() => {
      const view = state().foundation.process;
      assert.equal(view.error ?? view.app?.error, undefined);
      return [...sessions.values()].find((item) => item.session.name.includes(alias));
    }, alias + " debug session");
    record.alias = alias;
    assert(record.session.name.includes(language), record.session.name);
    assert.equal((await stopped(record, 1)).reason, "breakpoint");
    await inspect(record, 3, before);
    if (alias === "first") {
      await waitFor(() => {
        const editor = vscode.window.activeTextEditor;
        return editor?.document.uri.fsPath === source(alias) && editor.selection.active.line === 2;
      }, "the Python breakpoint to reveal local line 3");
      const tabs = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          (tab) =>
            tab.input instanceof vscode.TabInputText &&
            tab.input.uri.scheme === "file" &&
            existsSync(tab.input.uri.fsPath) &&
            realpathSync(tab.input.uri.fsPath) === realpathSync(source(alias)),
        );
      assert.equal(tabs.length, 1, "A stop must not open a second copy of the Python source");
      checks.push("The debugger navigated from the open C++ file to the local Python breakpoint");
    }
    const app = await waitFor(() => row(alias).app?.paused && row(alias).app, alias + " paused in Explorer");
    assert.equal(app.mode, "debug");
    assert.equal(app.status, "running");
    assert.equal(app.native, alias === "first" ? "python" : "cpp");
    assert.equal(app.releaseId, plan.previous);
    assert(existsSync("/proc/" + app.pid));
    record.app = app;
    checks.push(alias + " · " + language + " breakpoint on line 3 · local value = " + before);
    return record;
  }
  async function step(record, value) {
    await record.session.customRequest("next", { threadId: record.stops.at(-1).threadId });
    assert.equal((await stopped(record, 2)).reason, "step");
    await inspect(record, 4, value);
    checks.push(record.alias + " · stepped to line 4 · local value = " + value);
  }
  async function ended(record) {
    await waitFor(
      () =>
        record.ended &&
        !existsSync("/proc/" + record.app.pid) &&
        // The exit code arrives after "stopping", when the remote adapter has reported its end.
        (!["running", "stopping"].includes(row(record.alias).app?.status) ||
          row(record.alias).app.sessionId !== record.app.sessionId),
      record.alias + " debug session and remote adapter cleanup",
    );
  }
  try {
    vscode.debug.addBreakpoints(breakpoints);
    await vscode.window.showTextDocument(vscode.Uri.file(source("second")), { preview: false });
    const python = await launch("first", "Python", 40);
    const cpp = await launch("second", "C++", 7);
    assert.notEqual(python.session.id, cpp.session.id);
    assert.notEqual(python.app.sessionId, cpp.app.sessionId);
    assert.notEqual(python.app.pid, cpp.app.pid);
    assert(row("first").app.paused && row("second").app.paused);
    await confirm("processRestart");
    await ended(cpp);
    const next = await waitFor(
      () =>
        [...sessions.values()].find(
          (item) => item.session.name.includes("second") && item.session.id !== cpp.session.id,
        ),
      "restarted C++ session",
    );
    next.alias = "second";
    assert.equal((await stopped(next, 1)).reason, "breakpoint");
    next.app = await waitFor(
      () => row("second").app?.paused && row("second").app,
      "restarted C++ breakpoint",
    );
    assert.notEqual(next.app.sessionId, cpp.app.sessionId);
    assert(row("first").app.paused);
    checks.push("Restarted C++ through JetAnvil while Python stayed paused");
    await step(python, 42);
    await inspect(next, 3, 7);
    await vscode.debug.stopDebugging(python.session);
    await ended(python);
    assert(!next.ended && row("second").app.paused);
    await step(next, 10);
    await next.session.customRequest("continue", { threadId: next.stops.at(-1).threadId });
    await ended(next);
    assert.equal(row("second").app.exitCode, 0);
    checks.push("Concurrent debug sessions · Python stop preserved C++ state · both remote adapters exited");

    // The debugger takes a preset in the same way as a plain start.
    await select("first");
    assert((await preview()).current);
    const known = new Set(sessions.keys());
    const choosing = command("debugArguments");
    await waitFor(() => api.isReviewOpen(), "arguments for the debugger");
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (let i = 0; i < 2; i++) await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await choosing;
    const extra = await waitFor(
      () => [...sessions.values()].find(({ session }) => !known.has(session.id)),
      "debug session with arguments",
    );
    extra.alias = "first";
    assert.equal((await stopped(extra, 1)).reason, "breakpoint");
    const stack = await extra.session.customRequest("stackTrace", {
      threadId: extra.stops[0].threadId,
      levels: 1,
    });
    const { result } = await extra.session.customRequest("evaluate", {
      expression: "__import__('sys').argv[1:]",
      frameId: stack.stackFrames[0].id,
      context: "watch",
    });
    assert.equal(result, "['--source', 'night run.mp4']");
    extra.app = row("first").app;
    assert.deepEqual(extra.app.launch, { source: "preset", preset: "night" });
    await vscode.debug.stopDebugging(extra.session);
    await ended(extra);
    checks.push("Debug with Arguments · the preset reached the paused program unchanged");
  } finally {
    for (const record of sessions.values())
      if (!record.ended) await vscode.debug.stopDebugging(record.session);
    vscode.debug.removeBreakpoints(breakpoints);
    tracker.dispose();
    termination.dispose();
    // A failed step can leave a session behind. Accept that prompt so the original error is reported.
    const closing = command("sshDisconnect");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await closing;
  }
};
