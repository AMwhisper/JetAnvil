// VS Code loads this driver in development mode; JetAnvil must be a normal installed extension.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const vscode = require("vscode");
const expected = require("./expected.json");

async function waitFor(get, description, interval = 80) {
  const end = Date.now() + 20_000;
  do {
    const value = get();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + description);
}

const command = (name, ...args) => vscode.commands.executeCommand("jetanvil." + name, ...args);
const dev = "orin-nano-dev";
const release = "orin-nano-release";
const checks = [];

async function inspectWorkspace(api) {
  await waitFor(() => api.getState()?.preview, "workspace configuration preview");
  assert.equal(api.getState().environment, dev);
  assert.equal(api.getState().source.kind, "none");
  assert(!api.getState().canExecute);
  assert.equal(await command("execute"), undefined);
  assert.equal(api.getState().execution, undefined);
  await command("openYaml");
  const file = join(dirname(__dirname), "workspace", "jetanvil.yaml");
  const editor = await waitFor(() => {
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.fsPath === file && active;
  }, "editable workspace YAML");
  const doc = editor.document;
  const text = doc.getText();
  const errors = () =>
    vscode.languages.getDiagnostics(doc.uri).filter((d) => /jetanvil/i.test(d.source || ""));
  assert(await editor.edit((edit) => edit.insert(doc.positionAt(text.length), "\nversion: 1\n")));
  await waitFor(() => errors().length && api.getState()?.issues?.length, "live duplicate-key diagnostics");
  assert(
    await editor.edit((edit) =>
      edit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text),
    ),
  );
  await doc.save();
  await waitFor(
    () => !errors().length && api.getState()?.preview && !api.getState()?.issues?.length,
    "diagnostic recovery",
  );
  assert.equal(readFileSync(file, "utf8"), text);
  checks.push("unbound workspace, edit diagnostics and recovery");
}

async function inspectCancellation(api) {
  assert(api.getState().canExecute, api.getState().executionHint);
  const pending = command("execute");
  // The first child can exit quickly. Observe its output while the graph is
  // still running, before the command has returned its final snapshot.
  const live = await waitFor(
    () => {
      const { execution } = api.getState();
      if (!execution) return;
      assert.equal(execution.status, "running", execution.error ?? "No live stdout before completion");
      return execution.logs.some((line) => line.stream === "stdout" && line.task && line.text) && execution;
    },
    "live rehearsal stdout",
    5,
  );
  assert(!api.getState().canExecute);
  assert.equal(await command("execute"), undefined);
  assert.equal(await command("selectEnvironment", release), undefined);
  assert.equal(await command("simulate", "first"), undefined);
  assert.equal(await command("verify"), undefined);
  assert.equal(api.getState().environment, dev);
  assert.equal(api.getState().source.scenario, "after-release");
  assert.deepEqual(api.getState().requested, ["deploy"]);
  assert.equal(api.getState().execution.id, live.id);
  assert.equal(await command("cancel"), true);
  const stopped = await pending;
  assert.equal(stopped.id, live.id);
  assert.equal(stopped.status, "canceled");
  assert.equal(stopped.tasks.at(-1).status, "canceled");
  assert.deepEqual(stopped.logs.slice(0, live.logs.length), live.logs);
  assert.equal(api.getState().execution.status, "canceled");
  await command("showLogs");
  checks.push("live stdout, duplicate and plan changes rejected, cancellation and output command");
}

async function rehearse(api, environment, target, skipped = []) {
  const state = api.getState();
  assert(state.canExecute, state.executionHint);
  const requested = Array.isArray(target) ? target : [target];
  assert.deepEqual(state.requested, requested);
  const result = await command("execute");
  assert(result, "No rehearsal result for " + environment + " " + target);
  assert.notEqual(result.id, state.execution?.id);
  assert.equal(result.status, "succeeded", result.error);
  assert.equal(result.environment, environment);
  assert.deepEqual(result.requested, requested);
  const order = ["configure", "prepare"];
  if (environment === dev) order.push("build");
  order.push("deploy");
  if (target !== "deploy") order.push(...requested);
  assert.deepEqual(
    result.tasks.map((task) => task.id),
    order,
  );
  for (const task of result.tasks) {
    const skip = skipped.includes(task.id);
    assert.equal(task.status, skip ? "skipped" : "succeeded", task.id);
    assert.equal(task.exitCode, skip ? undefined : 0, task.id);
    const stdout = result.logs.some((line) => line.task === task.id && line.stream === "stdout" && line.text);
    assert.equal(stdout, !skip, "Unexpected stdout presence for " + task.id);
  }
  assert.deepEqual(api.getState().execution, result);
  checks.push(environment + " " + state.source.scenario + " " + target + " succeeded");
}

async function inspectDevices(api) {
  await command("device");
  assert.equal(api.getState().tab, "device");
  assert.equal(await command("inspect", "not-an-endpoint"), undefined);
  const devices = await command("discover");
  assert(devices, api.getState().discovery?.error);
  if (expected.restricted) {
    assert(!api.getState().discovery.allowed);
    assert.deepEqual(
      devices.map((d) => d.id),
      ["orin-sample"],
    );
    assert.equal(await command("inspect", "local"), undefined);
    assert.equal(api.getState().preview.report, undefined);
    const sample = await command("inspect", "orin-sample");
    assert(sample?.ok, api.getState().discovery.error);
    assert.equal(sample.resolution.source, "simulated");
    assert.equal(sample.resolution.install.length, 6);
    checks.push("Restricted Mode · no host inventory access, bundled sample inspected");
    return;
  }
  assert.deepEqual(
    devices.map((d) => d.id),
    ["local", "orin-sample"],
  );
  assert.deepEqual(api.getState().discovery.devices, devices);
  assert(!api.getState().discovery.busy);
  const plan = await command("inspect", "local");
  const local = api.getState();
  assert(plan, local.discovery?.error ?? local.error);
  assert.deepEqual(local.source, { kind: "runner", deviceId: "local" });
  const report = local.preview.report;
  assert.equal(report.deviceId, "local");
  assert.equal(report.architecture, devices[0].architecture);
  assert.equal(local.preview.device.source, "observed");
  assert(report.packageCount > 0);
  assert(!local.canExecute);
  assert(!JSON.stringify(local).includes('"installed":['));
  assert(!JSON.stringify(local).includes('"debProvides":'));
  if (process.arch === "x64") {
    assert.equal(report.architecture, "amd64");
    assert(!plan.ok);
    assert(report.environments.every((e) => !e.matched && e.diagnostics[0].includes("amd64")));
    assert(report.capabilities.every((c) => c.state === "unsupported"));
  }
  checks.push(
    "read-only local Runner · " +
      report.architecture +
      " · " +
      report.packageCount +
      " packages · " +
      report.inventory,
  );
  const pending = command("inspect", "local");
  await waitFor(() => api.getState().discovery.busy === "inspect", "inspection start", 1);
  assert.equal(await command("execute"), undefined);
  assert.equal(await command("selectEnvironment", release), undefined);
  assert.equal(await command("cancelProbe"), true);
  await pending;
  assert.match(api.getState().discovery.error, /canceled/);
  assert.equal(api.getState().preview.report.capturedAt, report.capturedAt);
  checks.push("probe cancellation, operation lock and previous snapshot retained");
  const prepare = await command("inspect", "orin-sample");
  const sample = api.getState();
  assert(prepare?.ok, sample.discovery.error ?? sample.error);
  assert.deepEqual(prepare.requested, ["prepare"]);
  assert.deepEqual(sample.source, { kind: "runner", deviceId: "orin-sample" });
  const ready = sample.preview.report;
  assert.equal(ready.nominalMemoryMiB, 8192);
  assert.equal(ready.jetpack, "6.2.1");
  assert.equal(ready.l4t, "36.4.4");
  assert.deepEqual(
    ready.environments.map((e) => [e.name, e.matched, e.install, e.reuse]),
    [
      [dev, true, 6, 39],
      [release, true, 0, 39],
    ],
  );
  assert.equal(ready.capabilities.filter((c) => c.state === "verified").length, 5);
  assert.equal(ready.capabilities.filter((c) => c.state === "missing-package").length, 3);
  assert.equal(prepare.resolution.install.length, 6);
  assert.equal(prepare.resolution.reuse.length, 39);
  assert.equal(prepare.resolution.source, "simulated");
  assert(
    prepare.resolution.capabilities.some(
      (c) => c.capability === "tensorrt.engine.build" && c.precision === "fp16",
    ),
  );
  assert(!sample.canExecute);
  assert.equal(await command("execute"), undefined);
  checks.push("simulated Runner · orin-nano-dev matched, 6 new, 39 reused, 5 file digests verified");
  const reused = await command("selectEnvironment", release);
  assert.deepEqual(api.getState().preview.report, ready);
  assert.equal(reused.resolution.install.length, 0);
  assert.equal(reused.resolution.reuse.length, 39);
  assert.equal(reused.steps.at(-1).status, "up-to-date");
  assert(reused.resolution.capabilities.every((c) => c.fileState === "digest-match"));
  const deployment = await command("deploy");
  assert(deployment.ok);
  assert(!deployment.steps.some((s) => s.id === "build"));
  assert.equal(await command("execute"), undefined);
  checks.push("simulated Runner · orin-nano-release matched, 0 new, 39 reused, no build");
}

async function test() {
  const extension = vscode.extensions.getExtension("jetanvil.jetanvil");
  assert(extension, "Installed JetAnvil missing");
  assert.equal(dirname(extension.extensionPath), join(dirname(__dirname), "extensions"));
  assert.equal(extension.packageJSON.version, expected.version);
  const api = await extension.activate();
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const { command: id } of extension.packageJSON.contributes.commands) assert(registered.has(id), id);
  checks.push("installed extension commands");
  await inspectWorkspace(api);

  async function compare(scenario, env, name, ...args) {
    const plan = await command(name, ...args);
    assert(plan, name + " did not return a plan: " + api.getState()?.error);
    assert.equal(plan.environment, env);
    const digest = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    assert.equal(
      digest,
      expected[scenario][env],
      name + " differs from P2.6 (" + scenario + ", " + env + ")",
    );
    assert.equal(api.getState().environment, env);
    checks.push(env + " " + scenario);
  }
  await compare("after", dev, "openExample");
  await waitFor(() => api.isPanelReady(), "Webview ready handshake");
  checks.push("Webview ready");
  await inspectDevices(api);
  await compare("after", dev, "openExample");
  await inspectCancellation(api);
  await command("run");
  await rehearse(api, dev, "run");
  const combined = ["run", "verify"];
  await compare("combined", dev, "preview", combined);
  await rehearse(api, dev, combined);
  await compare("after", dev, "deploy");
  await compare("after", release, "selectEnvironment", release);
  assert(!api.getState().available.includes("build"));
  await command("run");
  await rehearse(api, release, "run", ["prepare"]);
  await compare("combined", release, "preview", combined);
  await rehearse(api, release, combined, ["prepare"]);
  await compare("after", release, "deploy");
  await compare("first", release, "simulate", "first");
  await compare("verify", release, "preview", "verify");
  await rehearse(api, release, "verify");
  await compare("first", release, "deploy");
  await compare("repeat", release, "simulate", "repeat");
  await rehearse(api, release, "deploy", ["prepare", "deploy"]);
  await compare("changed", release, "simulate", "model-changed");
  const blocked = api.getState();
  assert.equal(blocked.preview.plan.diagnostics[0].code, "engine");
  assert(!blocked.canExecute);
  assert.equal(await command("execute"), undefined);
  assert.deepEqual(api.getState().execution, blocked.execution);
  checks.push("incompatible release engine blocked before execution");
  await compare("changed", dev, "selectEnvironment", dev);
  assert(api.getState().available.includes("build"));
  await rehearse(api, dev, "deploy", ["prepare"]);
  await compare("repeat", dev, "simulate", "repeat");
  await rehearse(api, dev, "deploy", ["prepare", "build", "deploy"]);
  await compare("first", dev, "simulate", "first");
  await compare("verify", dev, "verify");
  await rehearse(api, dev, "verify");
  const build = await command("build");
  assert.equal(build.resolution.install.length, 41);
  assert.deepEqual(build.requested, ["build"]);
  const fallback = await command("selectEnvironment", release);
  assert.deepEqual(fallback.requested, ["configure"]);
  assert.equal(fallback.resolution, undefined);
  checks.push("standalone build and release fallback");
  await command("configuration");
  assert.equal(api.getState().tab, "configuration");
  await command("openYaml", "/inference/engine");
  const yamlEditor = await waitFor(() => {
    const e = vscode.window.activeTextEditor;
    return e?.document.uri.scheme === "jetanvil-example" && e;
  }, "read-only release source");
  assert.equal(yamlEditor.selection.active.line, 35);
  assert.match(yamlEditor.document.lineAt(35).text, /engine: existing/);
  assert.equal(yamlEditor.document.isDirty, false);
  checks.push("release source navigation to YAML line 36");
}

exports.activate = () => {};
exports.run = async () => {
  const report = join(__dirname, "report.json");
  try {
    await test();
    writeFileSync(report, JSON.stringify({ checks }));
  } catch (err) {
    writeFileSync(report, JSON.stringify({ checks, error: err.stack || String(err) }));
    throw err;
  }
};
