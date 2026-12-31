// The adaptation check in the installed VSIX, with a simulated Jetson and a package index in memory.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

/** Name → version → what a wheel for ARM64 requires. All extensions of a window share this fetch. */
const published = {
  numpy: { "1.26.4": [], "2.6.0": [] },
  torch: { "2.7.1": ["numpy"], "2.16.0": ["numpy", 'cuda-toolkit==13.2.2; platform_system == "Linux"'] },
  "cuda-toolkit": { "13.2.2": [] },
  "ja-fixture": { "1.0": ["ja-leaf==1.0"] },
  "ja-leaf": { "1.0": [] },
};
function packageIndex() {
  const original = globalThis.fetch;
  const requests = [];
  let held;
  const files = "https://files.pythonhosted.org/packages/";
  globalThis.fetch = async (input, options) => {
    const url = String(input);
    if (!url.startsWith("https://pypi.org/") && !url.startsWith(files)) return original(input, options);
    requests.push(url);
    if (held)
      await new Promise((resolve, reject) => {
        held.push(resolve);
        options?.signal?.addEventListener("abort", () => reject(options.signal.reason));
      });
    const name = /^https:\/\/pypi\.org\/simple\/([^/]+)\/$/.exec(url)?.[1];
    if (name) {
      const versions = published[name];
      if (!versions) return new Response("", { status: 404 });
      const list = Object.keys(versions).map((version) => {
        const tags = name.startsWith("ja-") ? "py3-none-any" : "cp312-cp312-manylinux_2_28_aarch64";
        const filename = name.replaceAll("-", "_") + "-" + version + "-" + tags + ".whl";
        return { filename, url: files + name + "/" + filename, size: 1_000_000 };
      });
      return new Response(JSON.stringify({ files: list }));
    }
    const [, project, version] = /\/packages\/([^/]+)\/[^/-]+-([^-]+)-[^/]+\.metadata$/.exec(url);
    const lines = published[project][version].map((line) => "Requires-Dist: " + line);
    return new Response(["Metadata-Version: 2.1", ...lines, "", ""].join("\n"));
  };
  return {
    requests,
    hold: () => (held = []),
    release: () => {
      const waiting = held ?? [];
      held = undefined;
      for (const resolve of waiting) resolve();
    },
    restore: () => (globalThis.fetch = original),
  };
}

module.exports = async function jetson({ api, command, checks, waitFor, expected, workspace, wire }) {
  const home = expected.loopbackHome;
  const root = join(workspace, "first");
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const accept = () => vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  /** Press Enter until the list is answered. It opens only after a look at every Python of this computer. */
  const answer = async (done) => {
    for (const end = Date.now() + 20_000; !done() && Date.now() < end; await pause(150)) await accept();
  };
  const explained = () =>
    readdirSync(expected.logs, { recursive: true })
      .filter((name) => /JetAnvil\.log$/.test(name))
      .map((name) => readFileSync(join(expected.logs, name), "utf8"))
      .join("")
      .split("Nothing was done because").length - 1;
  const state = () => api.getState();
  const check = () => state().foundation.check;
  const items = () => check().view.items.map((item) => (item.done ? "done " : "") + item.id);
  const act = (action, item, index) =>
    command("deviceExplorer", { type: "check", action, item, index, revision: state().revision });
  const preview = () =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(({ input }) => [input?.uri, input?.modified].some((uri) => uri?.scheme === "jetanvil-check"));
  const index = packageIndex();
  const nothingWritten = () => {
    assert.equal(wire(), 0, "the check must not upload");
    assert(!existsSync(join(home, "JetAnvil")), "the check must not create a deployment");
    assert(!existsSync(join(home, ".jetanvil/environments")), "the check must not install");
  };
  try {
    // A new project with packages of its own gets the check as its next step.
    await command("sshReconnect");
    assert(state().ssh.connected, state().ssh.error);
    await waitFor(() => check()?.suggested && !state().foundation.delivery.checking, "suggested check");
    assert.equal(check().view, undefined);
    assert.equal(index.requests.length, 0, "PyPI is asked only after the user started the check");
    const file = join(root, "jetanvil.yaml");
    const before = readFileSync(file, "utf8");
    // Hold the first uncached request while both projects receive late watcher echoes.
    const watcher = vscode.workspace.createFileSystemWatcher("**/jetanvil.yaml");
    let first;
    index.hold();
    try {
      first = command("nextStep");
      await waitFor(() => api.isReviewOpen(), "choice of a Python");
      await answer(() => index.requests.length > 0);
      await waitFor(() => index.requests.length > 0, "first uncached package request");
      await pause(1500);
      const pending = new Set([file, join(workspace, "second/jetanvil.yaml")]);
      watcher.onDidChange((uri) => pending.delete(uri.fsPath));
      // VS Code can miss a change now and then. This test needs a notice of both files, whichever write it is for.
      for (let i = 0; pending.size && i < 10; i++) {
        for (const path of pending) writeFileSync(path, readFileSync(path));
        for (let j = 0; pending.size && j < 20; j++) await pause(100);
      }
      assert(!pending.size, "VS Code reported no change of " + [...pending].join(", "));
      await pause(400);
      assert.equal(state().discovery.busy, "check", "identical contents must not cancel a check");
    } finally {
      watcher.dispose();
      index.release();
    }
    await first;
    const { view } = check();
    assert.equal(check().error, undefined);
    assert.equal(view.python, ".venv");
    assert.deepEqual(view.facts, ["JetPack 7.2.2", "Python 3.12", "CUDA 13.2"]);
    assert.deepEqual(items(), ["omitted", "sdk:gxipy"]);
    assert.deepEqual(view.items[0].rows, [
      { name: "torch", at: "main.py:3", note: "2.7.1+cu128 on this computer" },
    ]);
    assert.equal(state().deviceSection, "check");
    await waitFor(() => api.isPanelReady(), "page of the check");
    assert(
      index.requests.every((url) => /\/(?:simple|packages)\/(?:numpy|torch|gxipy|cuda-toolkit)\//.test(url)),
    );
    nothingWritten();
    checks.push("Connect and check · one missing package and one SDK, nothing written to the device");

    // The first list is shown before it is written.
    const list = join(root, "requirements.txt");
    await act("list", "omitted");
    await waitFor(preview, "preview of requirements.txt");
    assert(!existsSync(list));
    await act("discard");
    await waitFor(() => !preview(), "closed preview");
    assert(!existsSync(list));
    await act("list", "omitted");
    await waitFor(preview, "second preview");
    await act("saveList", "omitted");
    assert.equal(
      readFileSync(list, "utf8"),
      '# Versions of ".venv" on this computer\nnumpy==1.26.4\ntorch==2.7.1\n# gxipy is installed by hand, see jetanvil.yaml.\n',
    );
    assert.match(readFileSync(join(root, "setup.py"), "utf8"), /'numpy', 'gxipy'/);
    assert.deepEqual(items(), ["done created", "sdk:gxipy"]);
    const torch = check().view.packages.find((item) => item.name === "torch");
    assert.deepEqual(
      [torch.here, torch.there, torch.why],
      ["2.7.1+cu128", "2.16.0", "2.7.1 for ARM64 has no GPU support"],
    );
    assert(!preview());
    checks.push(
      "Preview, discard and save of requirements.txt · the next check ran by itself with the new list",
    );

    // Installing the SDK happens outside of JetAnvil. The device decides whether it worked.
    await act("run");
    assert.match(check().view.items.find((item) => item.id === "sdk:gxipy").tried, /No module named 'gxipy'/);
    await act("leaveOut", "sdk:gxipy");
    assert.deepEqual(items(), ["done created", "done sdk:gxipy"]);
    await act("restore", "sdk:gxipy");
    writeFileSync(join(dirname(home), "jetson-scenario"), "ready");
    await act("run");
    assert.equal(check().view.items.at(-1).title, "gxipy 2.0 works on ja-loopback");
    checks.push("SDK missing, set aside, taken back and recognized after its installation");

    // The result goes into jetanvil.yaml after one more look.
    assert.equal(check().view.saved, false);
    await act("project");
    await waitFor(preview, "preview of jetanvil.yaml");
    assert.equal(readFileSync(file, "utf8"), before);
    await act("saveProject");
    await waitFor(() => !state().loading && check()?.view?.saved, "saved result");
    assert.equal(state().deviceSection, "check", "saving must not leave the page");
    const after = readFileSync(file, "utf8");
    assert(after.startsWith(before.trimEnd()), "existing lines must stay");
    assert.match(after, /name: torch\n\s+version: ==2\.16\.0/);
    assert.match(after, /kind: sdk\n\s+name: gxipy\n\s+import: gxipy\n\s+page: https:/);
    const { requirements, source } = state().foundation.explorer.rows.find((row) => row.active).dependencies;
    assert.deepEqual(requirements, ["numpy==1.26.4", "torch==2.16.0"]);
    // The versions come from PyPI, so the packages do too.
    assert.equal(source, "pypi");
    nothingWritten();
    checks.push(
      "jetanvil.yaml asks for the versions of the device, requirements.txt keeps those of this computer",
    );

    // Closing a document that is saved changes nothing. It used to reload the project and cancel an operation.
    // A document that an extension asked for stays open for minutes. This one is opened as the user does.
    const other = vscode.Uri.file(join(workspace, "second/jetanvil.yaml"));
    const content = readFileSync(other.fsPath, "utf8");
    const show = async () => {
      await vscode.commands.executeCommand("vscode.open", other, { preview: false });
      return waitFor(() => {
        const editor = vscode.window.activeTextEditor;
        return editor?.document.uri.fsPath === other.fsPath && editor;
      }, "jetanvil.yaml of the other project");
    };
    // Every change of the project ends with a comparison in the background, which counts as one more change.
    const settled = () => !state().loading && !state().foundation.delivery.checking;
    const { document: shown } = await show();
    await waitFor(settled, "comparison after the save");
    const known = state().revision;
    await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    await waitFor(() => shown.isClosed, "closed jetanvil.yaml");
    await pause(600);
    assert.equal(state().revision, known, "closing a saved file must not reload the project");
    const edited = await show();
    assert(await edited.edit((change) => change.insert(new vscode.Position(0, 0), "# not saved\n")));
    await waitFor(() => state().revision > known && settled(), "unsaved change");
    const typed = state().revision;
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await waitFor(() => state().revision > typed && settled(), "discarded change");
    assert.equal(readFileSync(other.fsPath, "utf8"), content);
    checks.push("Closing jetanvil.yaml reloads the project only when changes were discarded");

    // The project is read again while the list of Pythons is open. The answer starts nothing, and JetAnvil says why.
    const told = explained();
    const asked = act("python");
    await waitFor(() => api.isReviewOpen(), "list of Pythons");
    const draft = await show();
    const opened = state().revision;
    assert(await draft.edit((change) => change.insert(new vscode.Position(0, 0), "# not saved\n")));
    await waitFor(() => state().revision > opened && !state().loading, "project read again behind the list");
    await answer(() => !api.isReviewOpen());
    await asked;
    await waitFor(() => explained() === told + 1, "an explanation for the dropped choice");
    await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
    await waitFor(settled, "comparison after the dropped choice");
    checks.push(
      "The project was read again behind the list of Pythons · nothing started and the output says why",
    );

    // A changed list makes the result old. A canceled check keeps it.
    const document = await vscode.workspace.openTextDocument(list);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, document.positionAt(document.getText().length), "# later\n");
    assert(await vscode.workspace.applyEdit(edit));
    assert(await document.save());
    await waitFor(() => check()?.stale, "old result after a change of the list");
    const items2 = items();
    writeFileSync(join(root, "extra.py"), "import private_thing\n");
    index.hold();
    published.numpy["2.7.0"] = [];
    const running = act("run");
    await waitFor(() => state().discovery.busy === "check", "running check");
    await command("cancelProbe");
    index.release();
    await running;
    await waitFor(() => !state().discovery.busy, "canceled check");
    assert.deepEqual(items(), items2);
    nothingWritten();
    checks.push("Changed list marks the result as old · cancel keeps the last result");

    // A project that was deployed needs no check before that. After an uninstall it starts over.
    const next = (name) => vscode.commands.executeCommand("workbench.action." + name);
    await waitFor(() => !state().foundation.delivery.checking, "comparison");
    await command("projectPreview");
    const deployed = command("projectDeploy");
    await waitFor(() => api.isReviewOpen(), "deployment review");
    await pause(400);
    await accept();
    await deployed;
    assert(state().foundation.delivery.plan.current, state().foundation.delivery.error);
    assert.equal(check().suggested, undefined);
    const key = state().foundation.explorer.rows.find((row) => row.active).key;
    await command("deviceExplorer", { type: "explorer", action: "select", key, revision: state().revision });
    const removal = command("deviceExplorer", {
      type: "projectUninstall",
      key,
      revision: state().revision,
    });
    await waitFor(() => api.isReviewOpen(), "uninstall review");
    await pause(500);
    // Tick the deployment and its shortcut, then confirm. Cancel is the default there.
    for (let i = 0; i < 2; i++) {
      await next("quickOpenSelectNext");
      await next("quickPickManyToggle");
    }
    await accept();
    await pause(500);
    await next("quickOpenSelectNext");
    await accept();
    assert.equal(await removal, true, state().foundation.explorer.error);
    assert(!existsSync(join(home, "JetAnvil/first")));
    await waitFor(() => check()?.suggested, "suggested check after the uninstall");
    assert.equal(check().view, undefined);
    checks.push("Deployed project needs no check · after an uninstall it is suggested again");
    const previous = state().revision;
    writeFileSync(other.fsPath, content + "\n# edited externally\n");
    await waitFor(() => state().revision > previous && !state().loading, "external edit of inactive member");
    writeFileSync(file, after.replace(/^  name: .*$/m, "  name: edited-externally"));
    await waitFor(() => !state().loading && state().project === "edited-externally", "external edit");
    checks.push("A delayed save echo keeps the check running · an external edit reloads the project");
    assert.deepEqual(
      readdirSync(root).sort(),
      [".venv", "extra.py", "jetanvil.yaml", "main.py", "requirements.txt", "setup.py"].sort(),
    );
    await setupAndRun({
      api,
      command,
      checks,
      waitFor,
      workspace,
      home,
      wire,
      state,
      check,
      pause,
      next,
      accept,
    });
  } finally {
    index.restore();
  }
};

/** The first member checked simulated Jetson metadata. This one runs the real local Python over SSH. */
async function setupAndRun({
  api,
  command,
  checks,
  waitFor,
  workspace,
  home,
  wire,
  state,
  check,
  pause,
  next,
  accept,
}) {
  const scenario = (name) => writeFileSync(join(dirname(home), "jetson-scenario"), name);
  const member = join(workspace, "second");
  const entry = join(member, "ja-probe/check.py");
  const lock = join(member, "jetanvil.lock");
  const manifest = readFileSync(join(member, "jetanvil.yaml"), "utf8");
  const published = join(home, "custom projects/second/current");
  const marker = join(home, "probe-second.json");
  const log = () =>
    readFileSync(join(dirname(home), "setup-wire"), "utf8")
      .trim()
      .split("\n");
  const app = () => state().foundation.process.app;
  const ready = () => !state().loading && !state().discovery.busy && !state().foundation.delivery.checking;
  const request = (action) =>
    command("deviceExplorer", { type: "check", action, revision: state().revision });
  const review = async (action, choice) => {
    let ended = false;
    const pending = request(action).finally(() => {
      ended = true;
    });
    await waitFor(() => api.isReviewOpen() || ended, action + " review");
    assert(
      api.isReviewOpen(),
      "No " +
        action +
        " review · " +
        JSON.stringify({
          check: check(),
          status: state().discovery,
          delivery: state().foundation.delivery.error,
        }),
    );
    await pause(400);
    if (choice === "cancel" || choice === "arguments") {
      await next("quickOpenSelectNext");
      if (choice === "cancel") await next("quickOpenSelectNext");
      else {
        await accept();
        await pause(400);
        // Choose the video preset instead of editing jetanvil.yaml or launching the camera default.
        await next("quickOpenSelectNext");
        await next("quickOpenSelectNext");
        await accept();
        await pause(400);
      }
    }
    if (choice === "service") scenario("service");
    try {
      await accept();
      await pending;
    } finally {
      if (choice === "service") scenario("local");
    }
    await waitFor(ready, "operation complete");
  };
  const started = async () => {
    assert.equal(app()?.status, "running", JSON.stringify(state().foundation.process));
    const { pid, releaseId } = app();
    const record = await waitFor(() => {
      if (!existsSync(marker)) return;
      const data = JSON.parse(readFileSync(marker, "utf8"));
      return data.pid === pid && data.phase === "ready" && data;
    }, "isolated Python probe");
    assert.equal(record.version, "1.0");
    assert.equal(record.source, createHash("sha256").update(readFileSync(entry)).digest("hex"));
    assert.equal(readFileSync(join(published, "ja-probe/check.py"), "utf8"), readFileSync(entry, "utf8"));
    assert.match(releaseId, /^[a-f0-9]{64}$/);
    assert.equal(check()?.recovery, undefined);
    return { ...record, releaseId };
  };
  const invitations = () => readFileSync(join(dirname(home), "dashboard-wire"), "utf8");
  const memberRow = () => state().foundation.explorer.rows.find((row) => row.alias === "second");
  const dashboard = () => memberRow().webApps[0];
  const snapshot = async () => {
    const response = await fetch("http://127.0.0.1:" + dashboard().local + "/api/snapshot", {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const readOnly = async (pid) => {
    const page = dashboard();
    assert(page.local && page.status?.status === "verified", JSON.stringify(page));
    assert.equal(page.status.httpStatus, 200);
    assert(page.status.pid && page.status.pid !== pid);
    let data = await snapshot();
    // A successful HTTP readiness probe can precede the first sample from the new Python process.
    for (let attempt = 0; !data.samples.length && attempt < 30; attempt++) {
      await pause(100);
      data = await snapshot();
    }
    assert.equal(data.port, page.devicePort);
    assert.equal(data.samples.find((sample) => sample.stream === "pid")?.value, pid);
    assert.equal(data.parameters.items[0].name, "display");
    assert.equal(data.parameters.grant, 0, "Automatic opening must be read-only");
    return data.session;
  };

  await command("sshDisconnect");
  scenario("local");
  await command("selectMember", "second");
  await command("sshReconnect");
  assert(state().ssh.connected, state().ssh.error);
  await waitFor(() => state().foundation.alias === "second" && ready(), "second project");
  await review("run");
  assert(check().setup && check().view.saved, JSON.stringify(check()));
  const before = wire();
  await review("setup", "cancel");
  assert.deepEqual(log(), ["preview 0"]);
  assert(!existsSync(lock) && !existsSync(published) && !existsSync(marker));
  assert(!existsSync(join(home, ".jetanvil/environments")));
  assert.equal(wire(), before);
  checks.push("Set Up and Run · cancel after wheel preview leaves no lock, environment, upload or process");

  // Lose the connection while the second package is on its way. VS Code stays open and cleans up by itself.
  const hold = join(dirname(home), "setup-hold");
  writeFileSync(hold, "");
  const interrupted = review("setup");
  await waitFor(() => log().filter((line) => line === "fetch 2").length === 2, "second package");
  for (const line of execFileSync("/usr/bin/ps", ["-o", "pid=,comm=", "--ppid", String(process.pid)], {
    encoding: "utf8",
  }).split("\n")) {
    const [pid, name] = line.trim().split(/\s+/);
    if (name === "ssh") process.kill(Number(pid), "SIGKILL");
  }
  await interrupted;
  await waitFor(() => !state().ssh.connected, "lost connection");
  rmSync(hold);
  assert.equal(check().recovery, undefined);
  assert(!existsSync(lock) && !existsSync(published));
  await command("sshReconnect");
  await waitFor(() => state().ssh.connected && ready(), "connection after the loss");
  assert(check().recheck && !check().setup, JSON.stringify(check()));
  await request("run");
  await waitFor(ready, "check on the new connection");
  assert(check().setup && !check().recheck, JSON.stringify(check()));
  checks.push("Set Up and Run · a connection lost while packages download leaves nothing to clean up");

  const lost = log().length;
  await review("setup", "arguments");
  const first = await started();
  assert.deepEqual(first.args, ["second", "--video", "night run.mp4"]);
  const bytes = readFileSync(lock, "utf8");
  const pins = JSON.parse(bytes).python["orin-nano-dev"];
  assert.equal(pins.source, "wheelhouse");
  assert.equal(pins.mode, "isolated");
  assert.deepEqual(
    pins.lock.packages.map((p) => p.name),
    ["ja-fixture", "ja-leaf"],
  );
  assert(pins.lock.packages.every((p) => /^[a-f0-9]{64}$/.test(p.sha256)));
  assert.deepEqual(log().slice(lost), ["preview 0", "fetch 2", "fetch 2", "install 2"]);
  const reused = readFileSync(join(dirname(home), "setup-reused"), "utf8")
    .trim()
    .split("\n");
  assert.deepEqual(reused, ["false", "true", "false"], "The first package must not be read again");
  assert(wire() > before);
  checks.push(
    "Set Up and Run · choose a video preset, install two verified wheels, publish, save the lock and run",
  );

  // In headless Code a hidden tab can suspend polling. Check its script request on the SSH relay instead.
  assert(dashboard()?.local, JSON.stringify(dashboard()));
  await waitFor(
    () => existsSync(join(dirname(home), "dashboard-loaded")),
    "automatically opened setup dashboard",
  );
  const session = await readOnly(first.pid);
  assert.equal(invitations(), "", "Setup must not request a dashboard invitation");
  // Explicitly open this session's dashboard, independent of terminal or sidebar keyboard focus.
  const send = (message) => command("deviceExplorer", { ...message, revision: state().revision });
  const { key } = memberRow();
  assert.equal(await send({ type: "explorer", action: "select", key }), true);
  assert.equal(await send({ type: "webApp", action: "vscode", key, id: dashboard().id }), true);
  assert.equal(invitations(), "request\n", "Manual dashboard invitation");
  for (let attempt = 0; attempt < 100 && !(await snapshot()).parameters.grant; attempt++) await pause(100);
  const claimed = await snapshot();
  assert.equal(claimed.session, session);
  assert.equal(claimed.parameters.grant, 1);
  assert.equal(invitations(), "request\n");
  checks.push("Setup opened a read-only dashboard. Explicitly opening it in VS Code granted control once");

  const uploaded = wire();
  writeFileSync(entry, readFileSync(entry, "utf8") + "\n# updated source\n");
  await command("projectPreview");
  assert.equal(state().foundation.delivery.plan?.current, false);
  await review("setup", "service");
  assert(
    existsSync(join(dirname(home), "jetson-service")),
    "The service must be checked again after approval",
  );
  assert.equal(app().pid, first.pid);
  assert(process.kill(first.pid, 0));
  assert.equal(wire(), uploaded);
  assert.equal(readFileSync(lock, "utf8"), bytes);
  assert.equal(log().length, lost + 4);
  checks.push(
    "A service appearing after review blocks setup and keeps the previous foreground process alive",
  );

  await review("setup");
  const second = await started();
  const replacement = await readOnly(second.pid);
  assert.notEqual(replacement, session);
  assert.notEqual(first.pid, second.pid);
  assert.notEqual(first.releaseId, second.releaseId);
  assert.equal(first.prefix, second.prefix);
  assert.notEqual(first.source, second.source);
  assert.equal(readFileSync(lock, "utf8"), bytes);
  assert(wire() > uploaded);
  const updated = wire();
  await review("setup");
  const again = await started();
  assert.notEqual(await readOnly(again.pid), replacement);
  assert.equal(invitations(), "request\n", "Restart must not reissue dashboard control");
  assert.notEqual(again.pid, second.pid);
  assert.equal(again.releaseId, second.releaseId);
  assert.equal(again.prefix, second.prefix);
  assert.deepEqual(again.args, first.args);
  assert.deepEqual(log().slice(lost + 4), ["install 0", "install 0"]);
  assert.equal(wire(), updated);
  assert.equal(readFileSync(lock, "utf8"), bytes);
  assert.equal(readFileSync(join(member, "jetanvil.yaml"), "utf8"), manifest);
  assert(!existsSync(join(workspace, "first/jetanvil.lock")));
  await command("processStop");
  await waitFor(() => !dashboard().local, "setup dashboard forward cleanup");
  await command("sshDisconnect");
  checks.push("Source update and unchanged restart · same lock, verified environment, no repeated transfers");
}
