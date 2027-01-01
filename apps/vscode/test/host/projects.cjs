// This driver runs only in a disposable Code profile connected to the fixed loopback server.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  mkdirSync,
  readFileSync,
  existsSync,
  statSync,
  writeFileSync,
  unlinkSync,
  readlinkSync,
  symlinkSync,
} = require("node:fs");
const { createHash } = require("node:crypto");
const { dirname, join } = require("node:path");
const vscode = require("vscode");

module.exports = async function testProjects({ api, command, checks, waitFor, expected, editSource }) {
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
  const entry = expected.debug
    ? join(workspace, "first", "ja-debug/probe.py")
    : expected.processes && !expected.services
      ? join(workspace, "first", "ja-probe/check.py")
      : undefined;
  const edit = entry && (() => editSource(entry));
  const noPanel = () => {
    assert(!api.isPanelReady());
    assert(
      !vscode.window.tabGroups.all.some((group) =>
        group.tabs.some((tab) => tab.input instanceof vscode.TabInputWebview),
      ),
      "Unexpected Webview during a native project operation",
    );
  };
  if (expected.run)
    return require("./continuous.cjs")({ api, command, checks, waitFor, expected, confirm, workspace, wire });
  if (expected.jetson)
    return require("./jetson.cjs")({ api, command, checks, waitFor, expected, workspace, wire });
  let kept;
  if (entry) {
    noPanel();
    await command("openEntry");
    await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === entry, "local Python entry");
    kept = await edit();
  }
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
  if (kept) {
    kept("SSH connection");
    await command("refreshDevice");
    kept("Refresh Device");
    assert(state().foundation.explorer.rows.every((row) => row.checkedAt));
    noPanel();
    checks.push("Open Local Entry and connect over SSH with the local Python editor in place");
  }
  if (expected.processes && !expected.services) {
    const marker = join(dirname(home), "login-wire");
    const login = () => vscode.window.terminals.find((term) => term.name === "SSH · ja-loopback");
    assert.equal(view().plan, undefined);
    await command("remoteTerminal");
    const term = await waitFor(login, "native SSH terminal before deployment");
    await waitFor(() => existsSync(marker) && readFileSync(marker, "utf8") === "open\n", "SSH login PTY");
    assert.equal(term.creationOptions.shellPath, "/usr/bin/ssh");
    assert.deepEqual(term.creationOptions.shellArgs.slice(-2), ["--", "ja-loopback"]);
    assert(term.creationOptions.isTransient);
    term.sendText("JetAnvil-login-check");
    await waitFor(() => readFileSync(marker, "utf8") === "open\ninput\n", "SSH terminal input");
    await command("remoteTerminal");
    await waitFor(() => vscode.window.activeTerminal === term, "reuse the device terminal");
    assert.equal(view().plan, undefined);
    kept("Open SSH login terminal");
    noPanel();
    checks.push("Device login before preview · native OpenSSH PTY, no remote command, input and reuse");
  }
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
    // The debug suite keeps a hidden panel. The process suite has no panel yet.
    if (edit) kept = await edit();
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
  /** Accept one or more reviews, each as soon as it is open. A command that asks nothing just returns. */
  async function confirm(name = "projectDeploy", ...args) {
    const count = Array.isArray(name) ? name[1] : 1;
    let settled = false;
    const request = Promise.resolve(command(Array.isArray(name) ? name[0] : name, ...args)).finally(
      () => (settled = true),
    );
    for (let i = 0; i < count; i++) {
      await waitFor(
        () => settled || api.isReviewOpen(),
        "review " + (i + 1) + " of " + count + " for " + name,
      );
      if (settled) break;
      await new Promise((r) => setTimeout(r, 250));
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await waitFor(() => settled || !api.isReviewOpen(), "an answer to review " + (i + 1) + " for " + name);
    }
    return request;
  }
  const upstream = {};
  const verify = (key, plan) => {
    const active = upstream[key];
    assert.equal(readlinkSync(join(home, "JetAnvil", plan.linkName)), active);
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
      api,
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
    kept?.("Switch to " + key);
    if (expected.debug && key === "second") {
      await confirm("projectBuild");
      assert.equal(view().build.status, "built", JSON.stringify(view().build));
      kept("Build C++ from a Python editor");
      checks.push("CMake Debug build for the fixed C++ probe");
    }
    const plan = await preview();
    kept?.("Preview " + key);
    assert.equal(plan.files.length, expected.counts[key]);
    assert.equal(plan.files.length, plan.needed.length);
    const folder =
      key === "first"
        ? join(home, ".jetanvil", "projects", plan.projectId, plan.environment)
        : join(home, "custom projects", "second");
    upstream[key] = join(folder, "current");
    assert.equal(plan.linkName, key);
    assert(plan.linkPending && !existsSync(join(home, "JetAnvil", key)));
    assert.equal(existsSync(folder), false, "preview must be read-only");
    published[key] = await deploy(key, plan);
    kept?.("Deploy " + key);
    assert.equal((await preview()).current, true);
    assert.equal(await command("projectDeploy"), undefined);
    if (entry && key === "first") {
      const stamp = String(state().revision);
      await command("selectMember", key, stamp);
      await command("selectMember", "second", "0");
      await command("openEntry", "0");
      await command("projectPreview", "0");
      assert.equal(state().foundation.alias, key);
      assert.equal(String(state().revision), stamp, "stale and redundant clicks must keep the approval");
      assert(view().plan.current);
      kept("Ignore obsolete commands");
      if (expected.processes) {
        const editor = vscode.window.activeTextEditor;
        const doc = editor.document;
        assert.equal(doc.uri.fsPath, entry);
        const text = doc.getText();
        assert(await editor.edit((edit) => edit.insert(doc.positionAt(text.length), "# saved locally\n")));
        assert(await doc.save());
        await waitFor(() => !view().plan, "source save invalidates the deployment approval");
        assert.equal((await preview()).needed.length, 1);
        assert(
          await editor.edit((edit) =>
            edit.delete(new vscode.Range(doc.positionAt(text.length), doc.positionAt(doc.getText().length))),
          ),
        );
        const refresh = command("refreshDevice");
        await waitFor(() => state().discovery?.busy === "explorer", "refresh during a source save");
        assert(await doc.save());
        await refresh;
        await waitFor(() => !view().plan, "save during a refresh invalidates a pending plan");
        assert.equal(doc.getText(), text);
        assert.equal((await preview()).current, true);
        kept("Editing and saving a source file");
        checks.push("Saved changes invalidated both verified and pending plans without uploading files");
      }
    }
  }
  if (kept) {
    kept("Repeat preview");
    if (expected.processes) noPanel();
    checks.push("Both deployments preserved the source tab, cursor and selection across project changes");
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
  if (expected.web)
    return require("./web.cjs")({ api, command, checks, waitFor, expected, confirm, preview, workspace });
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
      edit,
    });
  const previous = readlinkSync(upstream.first);
  const second = readlinkSync(upstream.second);
  await select("first");
  // A verified pre-link release needs only a new pointer, never another file upload.
  const link = join(home, "JetAnvil/first");
  unlinkSync(link);
  const repair = await preview();
  assert(repair.linkPending && repair.current && !repair.needed.length);
  assert(!existsSync(link));
  const repaired = await deploy("first", repair);
  assert.equal(repaired.previous, published.first.previous);
  assert.equal(readlinkSync(link), upstream.first);
  assert.equal(readlinkSync(upstream.first), previous);
  checks.push("Missing project link restored without creating a release or uploading files");
  const sample = published.first.files.toSorted((a, b) => a.size - b.size)[0].path;
  const local = join(workspace, "first", sample);
  // Exercise git init and a first commit in the disposable copy, never in either source repository.
  assert.equal(repair.metadata.git, "not-tracked");
  const git = (...args) =>
    execFileSync("/usr/bin/git", args, {
      cwd: join(workspace, "first"),
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    }).trim();
  git("init", "-q", "--template=");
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
  assert.equal(changed.metadata.git, "no-commits");
  await command("plan");
  await waitFor(() => api.isPanelReady(), "Release Review panel");
  const diff = { type: "projectDiff", revision: state().revision, index: changed.needed[0], path: "ignored" };
  assert.equal(await command("deviceExplorer", { ...diff, revision: diff.revision - 1 }), undefined);
  assert.equal(await command("deviceExplorer", diff), true);
  const comparison = await waitFor(() => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputTextDiff && input;
  }, "pending upload diff");
  for (const [uri, text] of [
    [comparison.original, readFileSync(join(upstream.first, sample), "utf8")],
    [comparison.modified, "two"],
  ]) {
    assert.equal(uri.scheme, "jetanvil-release");
    assert.equal((await vscode.workspace.openTextDocument(uri)).getText(), text);
  }
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  assert.deepEqual(view().plan.needed, changed.needed);
  assert.equal(wire(), count);
  assert.equal(readlinkSync(upstream.first), previous);
  checks.push("Native pending upload diff displayed current and local text without consuming approval");
  const editDetails = command("projectDeploy");
  for (let step = 0; step < 3; step++) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (step === 0) await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  }
  assert.equal(await editDetails, true, view().error);
  assert.equal(wire(), count);
  assert.equal(readlinkSync(upstream.first), previous);
  assert.deepEqual(view().plan.needed, changed.needed);
  checks.push("Release name and notes prompts returned to preview without publishing");
  await deploy("first", changed);
  assert.notEqual(readlinkSync(upstream.first), previous);
  git("add", "-f", "--", "jetanvil.yaml", sample);
  git("-c", "user.name=JetAnvil Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Snapshot");
  const commit = git("rev-parse", "HEAD");
  mkdirSync(join(workspace, "first", ".git/info"), { recursive: true });
  writeFileSync(join(workspace, "first", ".git/info/exclude"), "*\n");
  const same = await preview();
  assert.equal(same.current, true);
  assert.equal(same.metadata.commit, commit);
  assert.equal(same.metadata.dirty, false);
  if (changed.files.length > 1) {
    unlinkSync(local);
    const omitted = await preview();
    assert.equal(omitted.metadata.commit, commit);
    assert.equal(omitted.metadata.dirty, true);
    assert.deepEqual(omitted.removed, [sample]);
    assert.deepEqual(omitted.needed, []);
    // Simulate another client changing current after the review, in the disposable SSH home.
    const pointer = readlinkSync(upstream.first);
    unlinkSync(upstream.first);
    symlinkSync(previous, upstream.first);
    try {
      await command("refreshDevice");
      assert.equal(view().plan, undefined);
      assert.match(view().error, /release baseline/);
      assert.equal(await command("projectDeploy"), undefined);
      assert.equal(readlinkSync(upstream.first), previous);
    } finally {
      unlinkSync(upstream.first);
      symlinkSync(pointer, upstream.first);
    }
    checks.push("An external release change invalidated a pending zero-upload review");
    await deploy("first", await preview());
    assert(!existsSync(join(upstream.first, sample)));
  }
  assert.equal(readlinkSync(upstream.second), second);
  verify("second", published.second);
  assert.equal(await command("deviceExplorer"), true);
  const explorer = () => state().foundation.explorer;
  const member = (alias) => explorer().rows.find((r) => r.alias === alias);
  const firstKey = member("first").key;
  if (explorer().selected !== firstKey)
    await command("deviceExplorer", {
      type: "explorer",
      action: "select",
      key: firstKey,
      revision: state().revision,
    });
  const beforeNavigation = wire();
  const active = state().foundation.alias;
  const approval = view().plan;
  const inspect = (section) =>
    command("deviceExplorer", {
      type: "explorer",
      action: "select",
      section,
      key: firstKey,
      revision: state().revision,
    });
  assert.equal(await inspect("history"), true);
  assert.equal(state().deviceSection, "history");
  const requestId = state().deviceSectionRequest;
  assert.equal(await inspect("projectDeploy"), undefined);
  assert.equal(await inspect("files"), true);
  assert.notEqual(state().deviceSectionRequest, requestId);
  assert.equal(await inspect("history"), true);
  assert.equal(state().foundation.alias, active);
  assert.deepEqual(view().plan, approval);
  assert.equal(wire(), beforeNavigation);
  checks.push("Section navigation and unknown intents left deployment approval and target untouched");
  const history = () => member("first").history;
  assert.deepEqual(
    history().releases.map((r) => r.number),
    changed.files.length > 1 ? [3, 2, 1] : [2, 1],
  );
  assert.deepEqual(
    member("second").history.releases.map((r) => r.number),
    [1],
  );
  assert.equal(history().releases.find((r) => r.number === 1).metadata.git, "not-tracked");
  assert.equal(history().releases.find((r) => r.number === 2).metadata.git, "no-commits");
  if (changed.files.length > 1) {
    assert.equal(history().releases[0].metadata.commit, commit);
    assert.equal(history().releases[0].metadata.dirty, true);
  }
  checks.push("Local Git observations and unchanged history after git init and first commit");
  const id = published.first.previous;
  const intent = (action) => ({
    type: "releaseAction",
    key: firstKey,
    action,
    releaseId: id,
    revision: state().revision,
  });
  if (history().releases.find((r) => r.releaseId === id).kind === "unlocked") {
    assert.equal(await command("deviceExplorer", intent("verify")), undefined);
    assert.equal(await confirm("deviceExplorer", intent("markStable")), true, history().error);
    assert.equal(await command("deviceExplorer", intent("delete")), undefined);
    assert(history().releases.find((r) => r.releaseId === id).stable);
    checks.push("Unlocked deployment protected without granting rollback");
  }
  assert.equal(readlinkSync(upstream.second), second);
  assert.equal(
    await command("deviceExplorer", { type: "explorer", action: "back", revision: state().revision }),
    true,
  );
  checks.push("Numbered history for each project · link repair and stale approval consumed no numbers");
  await command("sshDisconnect");
  assert(!view().plan);
  await command("sshReconnect");
  assert.equal(view().linkName, "first");
  await select("second");
  assert.equal((await preview()).current, true);
  assert(
    member("second").labels?.find((release) => release.releaseId === view().plan.previous)?.number,
    "a comparison after reconnecting names the release by its number",
  );
  checks.push(
    "SSH · independent managed and custom roots, zero repeat bytes, stale approval refused, isolated updates and reconnect",
  );
  assert.equal(await command("deviceExplorer"), true);
  const key = member("second").key;
  if (explorer().selected !== key)
    await command("deviceExplorer", { type: "explorer", action: "select", key, revision: state().revision });
  const request = () =>
    command("deviceExplorer", {
      type: "projectUninstall",
      key,
      revision: state().revision,
      confirmed: true,
      directory: "/",
    });
  const action = (name) => vscode.commands.executeCommand("workbench.action." + name);
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // Direct deployment + verified shortcut. A webview cannot authorize even one item.
  const review = async (approve) => {
    const before = state().revision;
    const pending = request();
    await delay(750);
    assert(!explorer().error, explorer().error);
    assert(state().revision > before, "uninstall preview must run");
    await action("quickOpenSelectNext");
    await action("quickPickManyToggle");
    if (approve) {
      await action("quickOpenSelectNext");
      await action("quickPickManyToggle");
    }
    await action("acceptSelectedQuickOpenItem");
    if (approve) {
      await delay(450);
      await action("quickOpenSelectNext");
      await action("acceptSelectedQuickOpenItem");
    }
    return pending;
  };
  assert.equal(await review(false), undefined);
  verify("second", published.second);
  const other = readlinkSync(upstream.first);
  assert.equal(await review(true), true, explorer().error);
  assert(!existsSync(dirname(upstream.second)));
  assert(!existsSync(join(home, "JetAnvil/second")));
  assert.equal(member("second").integrity, "missing");
  assert.equal(readlinkSync(upstream.first), other);
  assert.equal(readlinkSync(link), upstream.first);
  for (const { path, sha256 } of published.second.files)
    assert.equal(
      createHash("sha256")
        .update(readFileSync(join(workspace, "second", path)))
        .digest("hex"),
      sha256,
    );
  checks.push(
    "Uninstall remote project · partial approval canceled, direct root and shortcut removed, local files and sibling deployment retained",
  );
  await command("sshDisconnect");
};
