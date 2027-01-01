// VS Code loads this driver in development mode; JetAnvil must be a normal installed extension.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  statSync,
  unlinkSync,
} = require("node:fs");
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

// The terminal may receive keyboard focus. The active editor *tab*, file and
// both ends of this reversed selection must survive the remote operation.
async function editSource(file) {
  const editor = await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  const selection = new vscode.Selection(editor.document.positionAt(19), editor.document.positionAt(3));
  assert(selection.isReversed);
  editor.selection = selection;
  const activeFile = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri?.fsPath;
  await waitFor(() => activeFile() === file, "local source editor tab");
  return (action) => {
    assert.equal(activeFile(), file, action + " switched editor tabs");
    const visible = vscode.window.visibleTextEditors.find((e) => e.document.uri.fsPath === file);
    assert(visible?.selection.anchor.isEqual(selection.anchor), action + " lost the selection anchor");
    assert(visible.selection.active.isEqual(selection.active), action + " moved the cursor");
  };
}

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
  assert.equal(await command("addVisualizationSdk"), undefined);
  assert(!existsSync(join(dirname(__dirname), "workspace", "jetanvil_viz")));
  checks.push("Visualization SDK files cannot be added to v1 or untrusted projects");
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

const artifactPaths = {
  model: "models/yolov8.onnx",
  application: "bin/yolov8-onnx",
  engine: "engines/yolov8.engine",
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const wire = () => readFileSync(join(dirname(expected.loopbackHome), "chunks"), "utf8");

async function transferFiles(api, env, workspace) {
  const roles = env === dev ? ["model", "application"] : ["application", "engine"];
  const special = env === dev ? "model" : "engine";
  const projectDir = join(dirname(__dirname), "workspace");
  // Both the workspace and the SSH server's HOME are disposable directories.
  assert.match(expected.loopbackHome, /\/jetanvil-loopback-[^/]+\/remote-home$/);
  const inputs = join(expected.loopbackHome, workspace.path.slice(2), "inputs");
  const manifest = join(inputs, "artifacts.json");
  const readPlan = () => api.getState().ssh.artifacts;
  let position = wire().length;
  const projectFile = (role) => join(projectDir, artifactPaths[role]);
  const upload = async (changed) => {
    assert.equal(wire().length, position, "unexpected payload during a read-only operation");
    const updated = await command("artifactSync");
    assert(updated, readPlan()?.error ?? api.getState().ssh.error);
    assert.equal(updated.current, true);
    assert.deepEqual(updated.uploaded, changed);
    const chunks = wire().slice(position);
    const actual = {};
    for (const line of chunks.trim().split("\n")) {
      const [name, offset, length] = line.split(" ");
      assert.equal(Number(offset), actual[name] ?? 0);
      assert(Number(length) > 0 && Number(length) <= 256 * 1024);
      actual[name] = Number(offset) + Number(length);
    }
    assert.deepEqual(
      actual,
      Object.fromEntries(changed.map((role) => [role, statSync(projectFile(role)).size])),
    );
    position += chunks.length;
    const published = JSON.parse(readFileSync(manifest, "utf8"));
    assert.deepEqual(published, {
      version: 1,
      projectKey: workspace.path.split("/").at(-2),
      environment: env,
      sha256: workspace.sha256,
      files: updated.files,
    });
    for (const file of published.files) {
      const local = readFileSync(projectFile(file.role));
      const remote = readFileSync(join(inputs, "objects", file.sha256));
      assert.equal(digest(remote), file.sha256);
      assert.equal(file.size, local.length);
      assert(remote.equals(local));
    }
    return updated;
  };
  const expectedSources = roles.map((role) => ({ role, path: artifactPaths[role] }));
  assert.deepEqual(readPlan(), { sample: false, sources: expectedSources });
  assert.equal(await command("artifactSync", { files: [] }), undefined);
  const plan = await command("artifactPreview");
  assert(plan, readPlan()?.error);
  assert.equal(plan.current, false);
  assert.deepEqual(plan.needed, roles);
  assert.deepEqual(
    plan.files,
    roles.map((role) => {
      const bytes = readFileSync(projectFile(role));
      return { role, size: bytes.length, sha256: digest(bytes) };
    }),
  );
  assert(!existsSync(manifest));
  assert(!existsSync(join(inputs, "objects")));
  await upload(roles);
  const first = statSync(manifest, { bigint: true }).mtimeNs;
  const repeat = await command("artifactPreview");
  assert(repeat.current);
  assert.deepEqual(repeat.needed, []);
  assert.equal(await command("artifactSync"), undefined);
  assert.equal(statSync(manifest, { bigint: true }).mtimeNs, first);
  // Same size, different bytes. Mutating again after preview must leave
  // the already published generation intact.
  const file = projectFile(special);
  const local = readFileSync(file);
  local[local.length - 1] ^= 0xff;
  writeFileSync(file, local);
  assert.deepEqual((await command("artifactPreview")).needed, [special]);
  local[3] ^= 0xff;
  writeFileSync(file, local);
  assert.equal(await command("artifactSync"), undefined);
  assert.match(readPlan().error, /changed/i);
  assert.equal(statSync(manifest, { bigint: true }).mtimeNs, first);
  assert.deepEqual((await command("artifactPreview")).needed, [special]);
  const updated = await upload([special]);
  const app = updated.files.find((f) => f.role === "application");
  const bytes = readFileSync(projectFile("application"));
  bytes[0] ^= 0xff;
  // Only corrupt the disposable copy of our own synthetic test file.
  writeFileSync(join(inputs, "objects", app.sha256), bytes);
  assert.deepEqual((await command("artifactPreview")).needed, ["application"]);
  await upload(["application"]);
  assert.equal((await command("artifactPreview")).current, true);
  assert.equal(wire().length, position);
  checks.push(
    env +
      " · " +
      plan.files.reduce((v, f) => v + f.size, 0) +
      " bytes verified, repeat 0, changed " +
      special +
      " only, stale plan refused, remote app corruption repaired",
  );
}

// The loopback driver uses an isolated remote HOME. Read back bytes and
// receipts independently of the UI and Runner RPC responses.
function engineFolder(workspace) {
  assert.match(expected.loopbackHome, /\/jetanvil-loopback-[^/]+\/remote-home$/);
  assert.match(workspace.path, /^~\/\.jetanvil\/workspaces\/[a-f0-9]{32}\/orin-nano-(dev|release)$/);
  return join(expected.loopbackHome, workspace.path.slice(2));
}
async function testedEngine(api, commandName, operation) {
  const before = wire();
  const value = await command(commandName);
  const { ssh } = api.getState();
  const job = ssh.engine?.job;
  assert(value, JSON.stringify({ engine: ssh.engine, issue: ssh.error }));
  assert.equal(job.status, "succeeded");
  assert.deepEqual(value, job.result);
  assert.equal(value.mode, "simulation");
  assert.equal(value.operation, operation);
  assert.match(value.fingerprint, /^[0-9a-f]{64}$/);
  assert.match(value.sha256, /^[0-9a-f]{64}$/);
  assert(value.size > 0);
  const dir = engineFolder(ssh.workspace);
  assert.equal(
    value.path,
    operation === "verify" ? "inputs/objects/" + value.sha256 : "build/" + value.sha256 + ".engine",
  );
  const bytes = readFileSync(join(dir, value.path));
  assert.equal(bytes.length, value.size);
  assert.equal(digest(bytes), value.sha256);
  assert.equal(wire(), before);
  return value;
}

const deploymentCommands = ["checkCompatibility", "deployApplication", "runInference", "verifyResult"];
const imageCommands = ["useSampleImage", "chooseImage", "clearImage"];
const videoCommands = ["useSampleVideo", "chooseVideo", "clearVideo"];
const liveCommands = ["chooseLiveSource", "useSampleStream", "setStreamFps", "stopStream", "clearLiveSource"];
const videoSha = "58cdf5d28bbc9a31f24ad1df17328b5335a018d0f126e19803f33d96b40e2e78";
const videoWire = () => readFileSync(join(dirname(expected.loopbackHome), "video-wire"), "utf8");

function checkVideoWire(text, first, last) {
  const events = text.trim().split("\n");
  assert.equal(events.shift(), "start run " + videoSha);
  const frameDigests = new Set();
  let transcript;
  for (let index = 1; index <= 17; index++) {
    let frameSha;
    // Five chunks per RGB frame, followed by its own result before the next upload.
    const bytes = 640 * 640 * 3;
    for (let offset = 0; offset < bytes; offset += 262144) {
      const [event, id, pos, size, declared, actual] = events.shift().split(" ");
      assert.equal(event, "chunk");
      assert.deepEqual(
        [Number(id), Number(pos), Number(size)],
        [index, offset, Math.min(262144, bytes - offset)],
      );
      frameSha ??= declared;
      assert.equal(declared, frameSha);
      if (offset + Number(size) === bytes) assert.equal(actual, frameSha);
    }
    const [event, id, observed, digest] = events.shift().split(" ");
    assert.equal(event, "frame");
    assert.equal(Number(id), index);
    assert.equal(observed, frameSha);
    if (index === 1) assert.equal(observed, first);
    if (index === 17) assert.equal(observed, last);
    frameDigests.add(observed);
    transcript = digest;
  }
  assert(frameDigests.size > 1, "Decoded frames did not change");
  assert.deepEqual(events, ["finish"]);
  return transcript;
}

function checkLiveWire(text, video) {
  const events = text.trim().split("\n");
  assert.equal(events.shift(), "start run " + video.sha256);
  assert.equal(events.shift(), "capture sample");
  const hashes = new Set();
  let transcript;
  for (let index = 1; index <= video.frame.index; index++) {
    assert.equal(events.shift(), "next");
    const [kind, size, padded, dropped, reconnects, age] = events.shift().split(" ");
    assert.equal(kind, "live");
    assert.equal(Number(size), 640 * 360 * 3);
    const [event, id, observed, digest] = events.shift().split(" ");
    assert.equal(event, "frame");
    assert.equal(Number(id), index);
    assert.equal(observed, padded);
    hashes.add(observed);
    transcript = digest;
    if (index === video.frame.index) {
      assert.equal(observed, video.frame.imageSha256);
      assert.deepEqual(
        [Number(dropped), Number(reconnects), Number(age)],
        [video.live.dropped, video.live.reconnects, video.live.ageMs],
      );
    }
  }
  assert(hashes.size > 1, "The live test pattern did not change");
  assert.deepEqual(events, ["finish"]);
  return transcript;
}

async function testLiveInference(api, folder) {
  const env = api.getState().environment;
  const view = () => api.getState().ssh.deployment;
  const record = join(folder, "video.json");
  const fingerprint = view().fingerprint;
  const initial = videoWire();
  const forged = { kind: "rtsp", url: "rtsp://ignored:0/private", fps: 100, videoSha256: "forged" };
  const previous = await command("useSampleStream");
  const selected = await command("useSampleStream", forged);
  assert.match(previous, /^[0-9a-f]{64}$/);
  assert.match(selected, /^[0-9a-f]{64}$/);
  assert.notEqual(selected, previous);
  const first = view().video;
  assert.equal(first.sha256, selected);
  assert.deepEqual([first.live.kind, first.live.label, first.live.fps], ["sample", "Live test pattern", 10]);
  assert.deepEqual([first.preview.width, first.preview.height, first.preview.top], [640, 360, 140]);
  assert.equal(first.frame, undefined);
  assert.equal(view().image, undefined);
  assert.equal(await command("stopStream"), undefined);
  assert.equal(await command("verifyResult"), undefined);
  assert.equal(videoWire(), initial);

  const checkPrivacy = (video) => {
    assert.equal(video.preview.preview, "");
    assert.equal(video.preview.sha256, video.frame.imageSha256);
    assert(!("live" in video.frame), "Public frame exposes wire capture fields");
    assert(
      !/"(pixels|rgb|capture|url)":|rtsp:\/\/|data:image/.test(JSON.stringify(video)),
      "Public live preview contains private data",
    );
  };
  const stream = async (cancel) => {
    const pending = command("runInference", { capture: forged });
    try {
      const current = await waitFor(
        () => {
          const { job, video } = view();
          if (job?.status === "failed") throw new Error(job.error);
          return job?.status === "running" && video.frame?.index >= (cancel ? 1 : 2) && video;
        },
        "live capture frames",
        15,
      );
      checkPrivacy(current);
      assert.equal(current.result, undefined);
      assert.equal(await command("clearLiveSource"), undefined);
      assert.equal(await command("useSampleStream", forged), undefined);
      assert.equal(await command(cancel ? "cancelProbe" : "stopStream"), true);
      return await pending;
    } finally {
      if (view().job?.status === "running") await command("cancelProbe");
    }
  };
  if (env === dev) {
    assert.equal(await stream(true), undefined);
    assert.equal(view().job.status, "canceled");
    assert.equal(view().video.frame, undefined);
    assert.equal(view().video.result, undefined);
    assert.equal(await command("verifyResult"), undefined);
    assert.equal(JSON.parse(readFileSync(record, "utf8")).summary, undefined);
    assert(videoWire().slice(initial.length).endsWith("cancel\n"));
    assert(api.getState().ssh.connected);
    checks.push("Live capture canceled mid-stream · no published result, SSH connection preserved");
  }

  const before = videoWire();
  const result = await stream(false);
  assert(result, JSON.stringify(view().job));
  const final = view().video;
  checkPrivacy(final);
  assert.equal(result.operation, "run");
  assert.equal(result.mode, "simulation");
  assert.equal(result.videoSha256, selected);
  assert.equal(result.fingerprint, fingerprint);
  assert(result.frames >= 2 && result.frames === final.frame.index);
  assert.equal(result.detections, 2 * result.frames);
  assert.equal(result.meanLatencyMs, 1.5);
  assert.deepEqual(final.result, result);
  assert.equal(final.live.stopping, false);
  assert.equal(final.live.reconnecting, false);
  assert.equal(final.live.reconnects, 0);
  assert(Number.isInteger(final.live.dropped) && final.live.dropped >= 0);
  assert(Number.isInteger(final.live.ageMs) && final.live.ageMs >= 0);
  assert(final.fps > 0 && Number.isFinite(final.fps));
  assert.deepEqual(final.history.at(-1).telemetry, final.frame.telemetry);
  const sent = videoWire();
  const transcript = checkLiveWire(sent.slice(before.length), final);
  const bytes = readFileSync(record);
  assert.equal(digest(bytes), result.resultSha256);
  const saved = JSON.parse(bytes);
  assert.equal(saved.videoSha256, selected);
  assert.equal(saved.runId, result.runId);
  assert.equal(saved.transcriptSha256, transcript);
  assert.deepEqual(saved.summary, {
    frames: result.frames,
    detections: result.detections,
    meanLatencyMs: 1.5,
  });
  assert(!/rtsp:|"(capture|pixels|rgb|url|preview)":/.test(bytes.toString()));
  const verified = await command("verifyResult", { capture: forged });
  assert.deepEqual(verified, { ...result, operation: "verify" });
  assert.deepEqual(view().video.result, verified);
  assert.equal(videoWire().slice(sent.length), "start verify " + selected + "\n");
  assert.deepEqual(readFileSync(record), bytes);
  await command("clearLiveSource");
  assert.equal(view().video, undefined);
  assert.deepEqual(view().completed, ["check", "deploy"]);
  assert.equal(await command("verifyResult"), undefined);
  checks.push(
    env +
      " · live FFmpeg test pattern, " +
      result.frames +
      " frames, padded RGB hashes, graceful stop and receipt verification without reopening capture",
  );
}

async function testVideoInference(api, folder) {
  const env = api.getState().environment;
  const view = () => api.getState().ssh.deployment;
  const initial = videoWire();
  const record = join(folder, "video.json");
  const fingerprint = view().fingerprint;
  const selected = await command("useSampleVideo", { path: "/ignored", videoSha256: "forged" });
  assert.equal(selected, videoSha, api.getState().discovery.error);
  const first = view().video;
  assert.equal(first.sha256, videoSha);
  assert.equal(first.name, "Selected video");
  assert.equal(first.preview.name, "Selected video");
  assert.equal(first.preview.preview, "");
  assert.deepEqual(
    [first.preview.width, first.preview.height, first.sourceFps, first.frameCount],
    [640, 426, 6, 17],
  );
  assert.match(first.preview.sha256, /^[a-f0-9]{64}$/);
  assert.equal(view().image, undefined);
  assert.equal(view().fingerprint, fingerprint);
  assert.deepEqual(view().completed, ["check", "deploy"]);
  assert.equal(await command("verifyResult"), undefined);
  assert.equal(videoWire(), initial);

  if (env === dev) {
    const pending = command("runInference");
    const live = await waitFor(
      () => {
        const { video, job } = view();
        if (job?.status === "failed") throw new Error(job.error);
        return job?.status === "running" && video.frame?.index >= 1 && video;
      },
      "video frame during active inference",
      10,
    );
    assert.equal(live.preview.preview, "");
    assert.equal(live.frame.imageSha256, live.preview.sha256);
    assert.equal(live.result, undefined);
    assert.equal(await command("runInference"), undefined);
    assert.equal(await command("clearVideo"), undefined);
    assert.equal(await command("selectEnvironment", release), undefined);
    assert.equal(await command("cancelProbe"), true);
    await pending;
    assert.equal(view().job.status, "canceled");
    assert.equal(view().video.result, undefined);
    assert.equal(await command("verifyResult"), undefined);
    assert.equal(JSON.parse(readFileSync(record, "utf8")).summary, undefined);
    assert(videoWire().slice(initial.length).endsWith("cancel\n"));
    assert(api.getState().ssh.connected);
    checks.push("Live video canceled mid-stream · receipt unpublished, session still connected");
  }

  const before = videoWire();
  const run = await command("runInference", { path: "/ignored", videoSha256: "forged" });
  assert(run, JSON.stringify(view().job));
  assert.equal(run.operation, "run");
  assert.equal(run.mode, "simulation");
  assert.equal(run.fingerprint, fingerprint);
  assert.equal(run.engineSha256, view().engineSha256);
  assert.equal(run.applicationSha256, view().applicationSha256);
  assert.equal(run.videoSha256, videoSha);
  assert.match(run.runId, /^[a-f0-9]{32}$/);
  assert.deepEqual([run.frames, run.detections, run.meanLatencyMs], [17, 34, 1.5]);
  const final = view().video;
  assert.deepEqual(final.result, run);
  assert.equal(final.frame.index, 17);
  assert.equal(final.preview.sha256, final.frame.imageSha256);
  assert.equal(final.preview.preview, "");
  assert.deepEqual(
    final.frame.boxes.map((box) => box.classId),
    [41, 44],
  );
  assert.equal(final.history.length, 17);
  assert(final.fps > 0 && Number.isFinite(final.fps));
  assert(final.history.every((point) => point.latencyMs === 1.5));
  assert.deepEqual(final.history.at(-1).telemetry, final.frame.telemetry);
  assert.deepEqual(Object.keys(final.frame.telemetry).sort(), [
    "gpuPercent",
    "memoryTotalMiB",
    "memoryUsedMiB",
    "sensor",
    "temperatureC",
  ]);
  const { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor } = final.frame.telemetry;
  const total = Number(/^MemTotal:\s+(\d+)/m.exec(readFileSync("/proc/meminfo", "utf8"))[1]);
  assert.equal(memoryTotalMiB, Math.floor(total / 1024));
  assert(memoryUsedMiB > 0 && memoryUsedMiB <= memoryTotalMiB);
  assert.equal(sensor == null, temperatureC == null);
  checks.push(
    `${env} · ${final.fps.toFixed(2)} end-to-end FPS · ${memoryUsedMiB}/${memoryTotalMiB} MiB · GPU ${gpuPercent ?? "unavailable"} · ${sensor ?? "no sensor"} ${temperatureC ?? "unavailable"}`,
  );
  const sent = videoWire();
  const transcript = checkVideoWire(sent.slice(before.length), first.preview.sha256, final.preview.sha256);
  const bytes = readFileSync(record);
  assert.equal(digest(bytes), run.resultSha256);
  const saved = JSON.parse(bytes);
  assert.equal(saved.videoSha256, selected);
  assert.equal(saved.runId, run.runId);
  assert.equal(saved.transcriptSha256, transcript);
  assert.deepEqual(saved.summary, { frames: 17, detections: 34, meanLatencyMs: 1.5 });
  assert.equal(statSync(record).mode & 0o777, 0o600);
  assert.doesNotMatch(bytes.toString(), /\.mp4|pixels|data:image|preview|boxes/);
  const verified = await command("verifyResult", { runId: "forged" });
  assert.deepEqual(verified, { ...run, operation: "verify" });
  assert.deepEqual(view().video.result, verified);
  assert.equal(videoWire().slice(sent.length), "start verify " + videoSha + "\n");
  assert.deepEqual(readFileSync(record), bytes);
  if (env === release) {
    // Tampering with a valid digest leaves the counters plausible but invalidates the receipt.
    writeFileSync(record, bytes.toString().replace(transcript, "0".repeat(64)));
    assert.equal(await command("verifyResult"), undefined);
    assert.equal(view().job.status, "failed");
    assert.equal(view().video.result, undefined);
    assert.equal(view().video.frame, undefined);
    assert.deepEqual(view().actions, ["check"]);
    writeFileSync(record, bytes);
    checks.push("Modified video transcript rejected, stale frame and verification cleared");
  }
  await command("clearVideo");
  assert.equal(view().video, undefined);
  assert.deepEqual(view().completed, env === release ? [] : ["check", "deploy"]);
  assert.equal(await command("verifyResult"), undefined);
  checks.push(
    env +
      " · sample video, 17 decoded frames, 85 RGB chunks, telemetry, verified transcript and no re-upload",
  );
}

async function testImageInference(api, source, latest) {
  const view = () => api.getState().ssh.deployment;
  const frames = () => readFileSync(join(dirname(expected.loopbackHome), "frames"), "utf8");
  const initial = frames();
  const oldFingerprint = view().fingerprint;
  const selected = await command("useSampleImage", { path: "/ignored", imageSha256: "forged" });
  const image = view().image;
  assert(image, api.getState().discovery.error);
  assert.equal(image.sha256, selected);
  assert.match(selected, /^[a-f0-9]{64}$/);
  assert.equal(image.preview, ""); // Public API omits private pixels and names.
  assert.equal(image.name, "Selected image");
  assert.deepEqual(
    [image.width, image.height, image.scaledWidth, image.scaledHeight, image.left, image.top],
    [600, 400, 640, 427, 0, 106],
  );
  assert.equal(view().fingerprint, oldFingerprint);
  assert.deepEqual(view().completed, ["check", "deploy"]);
  assert.equal(await command("verifyResult"), undefined);
  assert.equal(frames(), initial);
  const run = await command("runInference", { pixels: "ignored", imageSha256: "forged" });
  assert(run, JSON.stringify(view().job));
  assert.equal(run.summary.imageSha256, selected);
  assert.deepEqual(run.summary.timingsMs, [1.3, 1.4, 1.5, 1.6, 1.7]);
  assert.equal(run.summary.latencyMs, 1.5);
  assert.deepEqual(run.summary.boxes, [
    { classId: 41, score: 0.94, x1: 184, y1: 125, x2: 436, y2: 436 },
    { classId: 44, score: 0.78, x1: 347, y1: 176, x2: 453, y2: 454 },
  ]);
  const sent = frames();
  const chunks = sent
    .slice(initial.length)
    .trim()
    .split("\n")
    .map((line) => line.split(" "));
  assert.equal(chunks.length, 5);
  let offset = 0;
  for (const [pos, size] of chunks) {
    assert.equal(Number(pos), offset);
    assert(Number(size) > 0 && Number(size) <= 256 * 1024);
    offset += Number(size);
  }
  assert.equal(offset, 640 * 640 * 3);
  assert.equal(chunks.at(-1)[2], selected);
  const bytes = readFileSync(latest);
  assert.equal(digest(bytes), run.resultSha256);
  const record = JSON.parse(bytes);
  assert.equal(record.imageSha256, selected);
  assert.deepEqual(record.summary, run.summary);
  assert(!bytes.toString().includes("coffee.png"));
  assert(!bytes.toString().includes("pixels"));
  const verified = await command("verifyResult");
  assert(verified, JSON.stringify(view().job));
  assert.deepEqual(verified.summary, run.summary);
  assert.equal(verified.runId, run.runId);
  assert.equal(frames(), sent);
  assert.equal(view().job.status, "succeeded");
  if (source === "verify") {
    writeFileSync(latest, bytes.toString().replace('"x1":184', '"x1":185'));
    assert.equal(await command("verifyResult"), undefined);
    assert.equal(view().job.status, "failed");
    assert(!view().job.result);
    writeFileSync(latest, bytes);
    checks.push("Changed detection coordinate rejected, stale visual result cleared");
  } else {
    await command("clearImage");
    assert.equal(view().image, undefined);
    assert(!view().job?.result);
    assert.deepEqual(view().completed, ["check", "deploy"]);
    assert.equal(await command("verifyResult"), undefined);
  }
  assert.equal(frames(), sent);
  checks.push(
    api.getState().environment +
      " · " +
      source +
      " · real PNG, five RGB chunks, two simulated boxes, five latency samples, verify without re-upload",
  );
}

async function testDeployment(api, source) {
  const { environment, ssh } = api.getState();
  const folder = join(engineFolder(ssh.workspace), "deploy");
  const view = () => api.getState().ssh.deployment;
  const before = wire();
  assert.equal(view().source, source);
  assert.equal(view().sourceEnvironment, source === "reuse" ? dev : environment);
  assert.deepEqual(view().actions, ["check"]);
  assert.equal(view().engineSha256, ssh.engine.job.result.sha256);
  for (const name of deploymentCommands.slice(1)) assert.equal(await command(name), undefined);
  const act = async (name, operation) => {
    const answer = await command(name, { mode: "native", command: "ignored", runId: "wrong" });
    assert(answer, JSON.stringify({ state: view(), error: api.getState().discovery.error }));
    assert.equal(answer.operation, operation);
    assert.equal(answer.mode, "simulation");
    assert.equal(answer.fingerprint, view().fingerprint);
    assert.equal(answer.engineSha256, view().engineSha256);
    assert.equal(answer.applicationSha256, view().applicationSha256);
    assert.equal(answer.compatible, true);
    assert.equal(view().job.status, "succeeded");
    assert.deepEqual(view().job.result, answer);
    assert.equal(wire(), before);
    return answer;
  };
  await act("checkCompatibility", "check");
  assert(existsSync(join(folder, "compatibility.json")));
  assert.deepEqual(view().actions, ["check", "deploy"]);
  assert.equal(await command("runInference"), undefined);
  const active = await act("deployApplication", "deploy");
  const record = readFileSync(join(folder, "active.json"), "utf8");
  assert(record.includes(active.fingerprint));
  for (const sha of [active.engineSha256, active.applicationSha256]) {
    const file = join(folder, "objects", sha);
    assert.equal(digest(readFileSync(file)), sha);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  assert.equal((await act("deployApplication", "deploy")).cached, true);
  assert.equal(readFileSync(join(folder, "active.json"), "utf8"), record);
  assert.equal(await command("verifyResult"), undefined);
  const latest = join(folder, "latest.json");
  if (source === "build" && !ssh.artifacts.sample) {
    const pending = command("runInference");
    await waitFor(
      () =>
        view().job?.operation === "run" &&
        view().job.status === "running" &&
        view().job.logs.some((l) => l.stream === "stdout"),
      "live inference stdout",
      5,
    );
    assert.equal(await command("selectEnvironment", release), undefined);
    assert.equal(await command("runInference"), undefined);
    assert.equal(await command("engineBuild"), undefined);
    assert.equal(await command("cancelProbe"), true);
    await pending;
    assert.equal(view().job.status, "canceled");
    assert.equal(JSON.parse(readFileSync(latest, "utf8")).summary, undefined);
    assert.equal(await command("verifyResult"), undefined);
    checks.push(
      "Live remote inference · cancellation leaves no success, duplicate and environment change rejected",
    );
  }
  const run = await act("runInference", "run");
  assert.equal(run.cached, false);
  assert.match(run.runId, /^[a-f0-9]{32}$/);
  const bytes = readFileSync(latest);
  assert.equal(run.resultSha256, digest(bytes));
  const result = JSON.parse(bytes);
  assert.equal(result.runId, run.runId);
  assert.deepEqual(result.summary, run.summary);
  assert.deepEqual(run.summary, { frames: 1, detections: 2, maxScore: 0.875, latencyMs: 1.5 });
  const verified = await act("verifyResult", "verify");
  assert.equal(verified.runId, run.runId);
  assert.equal(verified.resultSha256, run.resultSha256);
  assert.deepEqual(verified.summary, run.summary);
  assert.deepEqual(view().completed, ["check", "deploy", "run", "verify"]);
  assert.equal(api.getState().canExecute, false);
  assert.equal(wire(), before);
  checks.push(
    environment +
      " · " +
      source +
      " · simulated compatibility, remote pair, cached deploy, single frame and independently verified SHA-256",
  );
  if (source === "build" && !ssh.artifacts.sample) {
    // Leave valid canonical JSON but alter an otherwise plausible reported result.
    writeFileSync(latest, bytes.toString().replace('"detections":2', '"detections":3'));
    assert.equal(await command("verifyResult"), undefined);
    assert.equal(view().job.status, "failed");
    assert.deepEqual(view().actions, ["check"]);
    assert.equal(await command("runInference"), undefined);
    writeFileSync(latest, bytes);
    checks.push("Modified inference summary rejected, prior success cleared");
  } else {
    await testImageInference(api, source, latest);
    if (ssh.artifacts.sample) {
      await testLiveInference(api, folder);
      await testVideoInference(api, folder);
    }
    assert.equal(wire(), before);
  }
}

async function testRemoteBuild(api, prepared) {
  const job = () => api.getState().ssh.engine?.job;
  assert.deepEqual(api.getState().ssh.engine.actions, ["build"]);
  assert.equal(await command("engineReuse"), undefined);
  assert.equal(await command("engineVerify"), undefined);
  const pending = command("engineBuild", { mode: "native", executable: "ignored", args: ["ignored"] });
  await waitFor(
    () => job()?.status === "running" && job().logs.some((l) => l.stream === "stdout"),
    "live remote stdout before exit",
    5,
  );
  assert.equal(api.getState().discovery.busy, "engine");
  assert.equal(await command("engineBuild"), undefined);
  assert.equal(await command("selectEnvironment", release), undefined);
  assert.equal(await command("artifactSync"), undefined);
  assert.equal(await command("cancelProbe"), true);
  await pending;
  assert.equal(job()?.status, "canceled");
  assert.equal(api.getState().ssh.connected, true);
  const receipt = join(engineFolder(prepared), "build/engine.json");
  assert(!existsSync(receipt));
  checks.push("Live SSH stdout, locked environment, explicit cancellation, no partial build published");
  const built = await testedEngine(api, "engineBuild", "build");
  assert.equal(built.cached, false);
  assert(job().logs.some((l) => l.stream === "stdout"));
  const published = readFileSync(receipt, "utf8");
  assert(published.includes(built.sha256));
  assert(published.includes(built.fingerprint));
  const cached = await testedEngine(api, "engineBuild", "build");
  assert.equal(cached.cached, true);
  assert.equal(cached.sha256, built.sha256);
  assert.equal(cached.fingerprint, built.fingerprint);
  assert.equal(readFileSync(receipt, "utf8"), published);
  checks.push("Development FP16 simulation · actual output SHA-256, receipt and repeat cache hit checked");
  await testDeployment(api, "build");
  return built;
}

async function testRemoteReuse(api, built) {
  const before = api.getState().ssh;
  assert.equal(before.engine.sourceEnvironment, dev);
  assert.deepEqual(before.engine.actions, ["reuse"]);
  assert.equal(await command("engineBuild"), undefined);
  const releaseDir = engineFolder(before.workspace);
  const inputs = join(releaseDir, "inputs/artifacts.json");
  assert(!existsSync(inputs));
  const reused = await testedEngine(api, "engineReuse", "reuse");
  assert.equal(reused.sha256, built.sha256);
  assert.equal(reused.fingerprint, built.fingerprint);
  assert(!existsSync(inputs));
  assert.equal(api.getState().canExecute, false);
  await testDeployment(api, "reuse");
  assert(!existsSync(inputs));
  checks.push("Release reuse · deployed parent pair without a release upload or rebuild");
}

async function inspectProjectTransfers(api) {
  if (!expected.ssh || expected.restricted) return;
  let built;
  const project = join(dirname(__dirname), "workspace");
  for (const [role, size] of [
    ["model", 786469],
    ["application", 294913],
    ["engine", 1048579],
  ]) {
    const file = join(project, artifactPaths[role]);
    mkdirSync(dirname(file), { recursive: true });
    const bytes = Buffer.alloc(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 37 + role.length) % 256;
    bytes.write("JetAnvil binary fixture/" + role);
    writeFileSync(file, bytes);
  }
  await command("sshReconnect");
  await command("inspect", "orin-sample");
  for (const env of [dev, release]) {
    if (env !== dev) await command("selectEnvironment", env);
    if (env === release) {
      const state = api.getState();
      const match = state.preview.report.environments.find((e) => e.name === env);
      assert.equal(match.stagingOnly, true);
      assert.equal(match.matched, false);
      assert.equal(state.preview.device.engine, "unknown");
      assert.equal(state.preview.plan.ok, false);
      assert.equal(state.canExecute, false);
      checks.push("Unverified engine · file staging allowed, deployment still blocked");
    }
    assert.equal(await command("artifactPreview"), undefined);
    assert.equal(await command("artifactSync"), undefined);
    const prepared = await command("workspacePrepare");
    assert(prepared, api.getState().ssh.error);
    if (env === release) await testRemoteReuse(api, built);
    else assert.equal(await command("engineBuild"), undefined);
    await transferFiles(api, env, prepared);
    if (env === dev) {
      built = await testRemoteBuild(api, prepared);
      const appFile = join(project, artifactPaths.application);
      const bytes = readFileSync(appFile);
      bytes[2] ^= 0xff;
      writeFileSync(appFile, bytes);
      assert.deepEqual((await command("artifactPreview")).needed, ["application"]);
      assert.deepEqual((await command("artifactSync")).uploaded, ["application"]);
      const refreshed = await testedEngine(api, "engineBuild", "build");
      assert.equal(refreshed.cached, true);
      assert.equal(refreshed.fingerprint, built.fingerprint);
      assert.equal(refreshed.sha256, built.sha256);
      checks.push("Application-only change · refreshed inputs, no engine recompile");
    } else {
      const existing = await testedEngine(api, "engineVerify", "verify");
      assert.equal(existing.sha256, digest(readFileSync(join(project, artifactPaths.engine))));
      assert.notEqual(existing.sha256, built.sha256);
      await testDeployment(api, "verify");
      assert.equal(api.getState().preview.device.engine, "unknown");
      checks.push("External release results scoped to the uploaded pair, device observation unchanged");
    }
  }
  await command("sshDisconnect");
  assert.equal(api.getState().ssh.deployment, undefined);
  assert.equal(api.getState().ssh.artifacts, undefined);
  const beforeReconnect = wire();
  await command("sshReconnect");
  await command("inspect", "orin-sample");
  for (const env of [release, dev]) {
    if (env !== release) await command("selectEnvironment", env);
    assert.equal(api.getState().ssh.artifacts.plan, undefined);
    const recheck = await command("artifactPreview");
    assert.equal(recheck.current, true);
    assert.deepEqual(recheck.needed, []);
    if (env === dev) {
      assert.equal(await command("runInference"), undefined);
      const hit = await testedEngine(api, "engineBuild", "build");
      assert.equal(hit.cached, true);
      assert.equal(hit.sha256, built.sha256);
    } else {
      assert.equal(await command("engineReuse"), undefined);
    }
  }
  assert.equal(wire(), beforeReconnect);
  // Change the local model behind a successful preview. The build must fail
  // before launching trtexec. Re-sync and verify that the recipe changes.
  const model = join(project, artifactPaths.model);
  const changed = readFileSync(model);
  changed[1] ^= 0xff;
  writeFileSync(model, changed);
  assert.equal(await command("checkCompatibility"), undefined);
  assert.match(api.getState().ssh.deployment.job.error, /changed/);
  assert.equal(await command("engineBuild"), undefined);
  assert.equal(api.getState().ssh.engine.job.status, "failed");
  assert.equal(wire(), beforeReconnect);
  assert.deepEqual((await command("artifactPreview")).needed, ["model"]);
  await command("artifactSync");
  const rebuilt = await testedEngine(api, "engineBuild", "build");
  assert(!rebuilt.cached);
  assert.notEqual(rebuilt.fingerprint, built.fingerprint);
  assert.notEqual(rebuilt.sha256, built.sha256);
  const sourceFile = join(engineFolder(api.getState().ssh.workspace), rebuilt.path);
  const original = readFileSync(sourceFile);
  original[0] ^= 0xff;
  writeFileSync(sourceFile, original);
  await command("selectEnvironment", release);
  const releaseFolder = engineFolder(api.getState().ssh.workspace);
  const receipt = join(releaseFolder, "build/engine.json");
  const old = readFileSync(receipt);
  assert.equal(await command("engineReuse"), undefined);
  assert.equal(api.getState().ssh.engine.job.status, "failed");
  assert.deepEqual(readFileSync(receipt), old);
  checks.push("Changed ONNX rechecked and rebuilt, corrupt source rejected before replacing prior release");
  await command("sshDisconnect");
  checks.push("Remote manifests verified after reconnect · no additional payloads");
}

async function inspectSSH(api) {
  if (expected.restricted) {
    assert.equal(await command("sshConnect"), undefined);
    assert.equal(await command("sshReconnect"), undefined);
    assert.equal(await command("workspacePrepare"), undefined);
    for (const action of [
      "engineBuild",
      "engineReuse",
      "engineVerify",
      ...deploymentCommands,
      ...imageCommands,
      ...videoCommands,
      ...liveCommands,
    ])
      assert.equal(await command(action), undefined);
    assert.equal(await command("artifactPreview"), undefined);
    assert.equal(await command("artifactSync"), undefined);
    assert.equal(api.getState().ssh.connected, false);
    for (const op of [
      "projectBuild",
      "projectDeploy",
      "projectPreview",
      "projectDirectory",
      "projectLinkName",
      "remoteTerminal",
      "processStart",
      "processStop",
      "processDebug",
      "processShell",
      "processRestart",
      "processCloseShell",
      "processFocus",
      "processList",
      "deviceExplorer",
      "refreshDeviceExplorer",
    ])
      assert.equal(await command(op, { pid: 1, command: "ignored" }), undefined);
    checks.push("Restricted Mode · SSH, workspace writes, deployment and inference denied");
    return;
  }
  if (!expected.ssh) return;
  assert.equal(api.getState().ssh.connected, false);
  assert.equal(api.getState().ssh.host, "ja-loopback");
  assert.equal(await command("workspacePrepare"), undefined);
  const devices = await command("sshReconnect");
  assert(devices, api.getState().ssh.error ?? "No SSH devices");
  assert.equal(api.getState().ssh.connected, true);
  assert.deepEqual(
    devices.map((d) => d.id),
    ["local", "orin-sample"],
  );
  assert.equal(devices[0].label, "SSH host");
  const host = await command("inspect", "local");
  assert(host, api.getState().discovery.error);
  let state = api.getState();
  assert.equal(state.preview.device.source, "observed");
  assert.equal(state.source.sshHost, "ja-loopback");
  assert(state.preview.report.packageCount > 0);
  if (process.arch === "x64") {
    assert(!host.ok);
    assert(state.preview.report.environments.every((e) => !e.matched));
    assert.equal(await command("workspacePrepare"), undefined);
    for (const action of [
      "engineBuild",
      "engineReuse",
      "engineVerify",
      ...deploymentCommands,
      ...imageCommands,
      ...videoCommands,
      ...liveCommands,
    ])
      assert.equal(await command(action), undefined);
    assert.equal(await command("artifactPreview"), undefined);
    assert.equal(await command("artifactSync"), undefined);
  }
  checks.push("SSH host inspected via OpenSSH, native architecture checked, incompatible writes blocked");
  const devPlan = await command("inspect", "orin-sample");
  assert(devPlan?.ok, api.getState().discovery.error ?? api.getState().ssh.error);
  assert.equal(devPlan.resolution.install.length, 6);
  assert.equal(devPlan.resolution.reuse.length, 39);
  assert.equal(devPlan.resolution.source, "simulated");
  assert.equal(api.getState().source.sshHost, "ja-loopback");
  const paths = new Set();
  for (const env of [dev, release]) {
    const plan = env === dev ? devPlan : await command("selectEnvironment", env);
    assert.equal(plan.resolution.install.length, env === dev ? 6 : 0);
    assert.equal(plan.resolution.reuse.length, 39);
    state = api.getState();
    assert.equal(state.ssh.workspace?.state, "missing", state.ssh.error);
    assert.equal(state.ssh.canPrepare, true);
    assert.equal(state.canExecute, false);
    assert.equal(await command("execute"), undefined);
    const prepared = await command("workspacePrepare");
    assert(prepared, api.getState().ssh.error);
    assert(prepared.changed);
    assert.equal(prepared.state, "ready");
    assert.equal(prepared.environment, env);
    assert.match(prepared.path, /^~\/\.jetanvil\/workspaces\/[a-f0-9]{32}\//);
    assert(prepared.path.endsWith("/" + env));
    const config =
      JSON.stringify(
        { version: 1, project: state.project, environment: env, configuration: plan.configuration },
        null,
        2,
      ) + "\n";
    assert.equal(prepared.sha256, createHash("sha256").update(config).digest("hex"));
    paths.add(prepared.path);
    const checked = await command("workspaceStatus");
    assert.deepEqual(checked, { ...prepared, changed: false });
    assert.deepEqual(await command("workspacePrepare"), checked);
    assert.equal(api.getState().ssh.artifacts.sample, true);
    if (env === release) {
      await testedEngine(api, "engineReuse", "reuse");
      await testDeployment(api, "reuse");
    }
    const demo = await command("artifactPreview");
    assert(demo, api.getState().ssh.artifacts?.error);
    const roles = env === dev ? ["model", "application"] : ["application", "engine"];
    assert.deepEqual(demo.needed, roles);
    assert.deepEqual(
      demo.files.map((f) => f.sha256),
      roles.map((role) => digest("JetAnvil simulation/" + role)),
    );
    assert.deepEqual((await command("artifactSync")).uploaded, roles);
    assert.equal((await command("artifactPreview")).current, true);
    if (env === dev) {
      await testedEngine(api, "engineBuild", "build");
      await testDeployment(api, "build");
    }
    checks.push(
      env +
        " SSH sample · " +
        plan.resolution.install.length +
        " new, 39 reused, private workspace ready and idempotent",
    );
  }
  assert.equal(paths.size, 2);
  assert.equal(await command("sshDisconnect"), true);
  assert.equal(api.getState().ssh.connected, false);
  assert.equal(api.getState().source.kind, "none");
  assert.equal(api.getState().preview.report, undefined);
  assert.equal(api.getState().ssh.workspace, undefined);
  assert.equal(await command("workspacePrepare"), undefined);
  await command("sshReconnect");
  await command("inspect", "orin-sample");
  assert.equal(api.getState().ssh.workspace?.state, "ready");
  await command("selectEnvironment", dev);
  assert.equal(api.getState().ssh.workspace?.state, "ready");
  await command("simulate", "first");
  await command("sshDisconnect");
  assert.deepEqual(api.getState().source, { kind: "simulation", scenario: "first" });
  assert.equal(api.getState().ssh.connected, false);
  assert.equal(api.getState().ssh.workspace, undefined);
  checks.push("SSH reconnect · both workspaces verified without re-upload");
}

async function offlineSdk(extension, root) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function copy(language, preview) {
    const result = command("addVisualizationSdk");
    const accept = () => vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await pause(400);
    if (language === "cpp") await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
    await accept();
    await pause(500);
    await accept();
    await pause(450);
    if (preview === "cancel") {
      // A detail row must leave the list open and never approve a copy.
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
      await vscode.commands.executeCommand("workbench.action.quickOpenSelectNext");
      await accept();
      await pause(150);
      assert.equal(await Promise.race([result.then(() => true), pause(100).then(() => false)]), false);
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    }
    if (preview === "edit") {
      // A save guard must cover edits through the workspace link while confirmation is visible.
      const source = await vscode.workspace.openTextDocument(join(root, "dashboard", "src", "dashboard.py"));
      const edit = new vscode.WorkspaceEdit();
      edit.insert(source.uri, source.positionAt(0), "# pending edit\n");
      assert(await vscode.workspace.applyEdit(edit));
      assert(source.isDirty);
      await accept();
      await result;
      assert(source.isDirty && !existsSync(sdk));
      await vscode.window.showTextDocument(source);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    if (preview === "create") await accept();
    await Promise.race([
      result,
      pause(4000).then(() => {
        throw Error("Missing SDK picker result: " + language + " " + preview);
      }),
    ]);
  }
  const sdk = join(root, "dashboard", "jetanvil_viz");
  const bundle = join(extension.extensionPath, "dist", "sdk");
  const manifest = JSON.parse(readFileSync(join(bundle, "manifest.json"), "utf8"));
  const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  for (const [file, digest] of Object.entries(manifest)) assert.equal(hash(join(bundle, file)), digest, file);
  await copy("python", "cancel");
  await copy("python", "edit");
  assert(!existsSync(sdk));
  for (const language of ["python", "cpp"]) {
    const files = Object.keys(manifest)
      .filter((path) => path.startsWith(language + "/"))
      .map((path) => path.slice(language.length + 1));
    assert(files.length > 10);
    await copy(language, "create");
    assert.equal(
      vscode.window.activeTextEditor?.document.uri.toString(),
      "jetanvil-example:/visualization/dashboard." + (language === "cpp" ? "cpp" : "py"),
    );
    const times = new Map();
    for (const name of files) {
      const path = join(sdk, name);
      assert.equal(hash(path), manifest[language + "/" + name], name);
      times.set(path, statSync(path).mtimeMs);
    }
    await copy(language, "noop");
    for (const [path, t] of times) assert.equal(statSync(path).mtimeMs, t);
    const repair = join(sdk, files[0]);
    unlinkSync(repair);
    await copy(language, "create");
    assert.equal(hash(repair), manifest[language + "/" + files[0]]);
    for (const [path, t] of times) if (path !== repair) assert.equal(statSync(path).mtimeMs, t);
    const example = vscode.Uri.parse(
      "jetanvil-example:/visualization/dashboard." + (language === "cpp" ? "cpp" : "py"),
    );
    const doc = await vscode.workspace.openTextDocument(example);
    assert.equal(
      doc.getText(),
      readFileSync(join(bundle, "examples", example.path.split("/").pop()), "utf8"),
    );
  }
  const missing = join(sdk, "view.js");
  unlinkSync(missing);
  writeFileSync(join(sdk, "parameters.js"), "user change");
  await copy("python", "conflict");
  assert(!existsSync(missing));
  assert.equal(readFileSync(join(sdk, "parameters.js"), "utf8"), "user change");
  assert(!existsSync(join(root, "metrics", "jetanvil_viz")));
  checks.push(
    "Offline visualization SDK · installed files, cancel, both languages, no-op, repair, examples and conflict",
  );
}

async function test() {
  // VS Code can load the test module directly even if it rejected the driver manifest.
  const driver = vscode.extensions.getExtension("jetanvil-test.offline-driver");
  assert(driver, "VS Code did not register the development driver");
  assert.equal(driver.extensionPath, __dirname);
  const extension = vscode.extensions.getExtension("jetanvil.jetanvil");
  assert(extension, "Installed JetAnvil missing");
  assert.equal(dirname(extension.extensionPath), join(dirname(__dirname), "extensions"));
  assert.equal(extension.packageJSON.version, expected.version);
  const api = await extension.activate();
  const legacy = {
    "jetanvil.project": "Project and Environments",
    "jetanvil.tasks": "Project Tasks",
    "jetanvil.target": "Target",
    "jetanvil.inspect": "Inspect",
  };
  const titles = {
    "jetanvil.project": "Projects",
    "jetanvil.sessions": "Sessions",
    "jetanvil.target": "Device",
  };
  assert.deepEqual(api.getViewTitles(), expected.counts ? titles : legacy);
  assert.deepEqual(
    Object.fromEntries(extension.packageJSON.contributes.views.jetanvil.map((v) => [v.id, v.name])),
    { ...legacy, ...titles },
  );
  checks.push("English runtime sidebar titles and contribution names");
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const { command: id } of extension.packageJSON.contributes.commands) assert(registered.has(id), id);
  checks.push("installed extension commands");
  if (expected.counts)
    return require("./projects.cjs")({ api, command, checks, waitFor, expected, editSource });
  await inspectWorkspace(api);
  await inspectProjectTransfers(api);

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
  await inspectSSH(api);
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
  if (!expected.restricted) {
    const root = join(dirname(__dirname), "workspace");
    const manifest = join(root, "jetanvil.workspace.yaml");
    const source = join(dirname(__dirname), "lab.yaml");
    // Deliver the fixture's initial file events before switching profiles. Otherwise
    // a late create notification can invalidate an in-flight workspace inspection.
    const watcher = vscode.workspace.createFileSystemWatcher("**/jetanvil.workspace.yaml");
    let created = false;
    watcher.onDidCreate((uri) => {
      if (uri.fsPath === manifest) created = true;
    });
    try {
      cpSync(source, manifest);
      await waitFor(() => created, "workspace manifest creation");
    } finally {
      watcher.dispose();
    }
    await command("openWorkspace");
    await waitFor(() => api.getState()?.foundation, "Project v2 workspace");
    assert.deepEqual(api.getViewTitles(), titles);
    const kept = await editSource(join(root, "dashboard", "src", "dashboard.py"));
    let view = api.getState();
    assert.equal(view.foundation.profile, "development");
    assert.equal(view.foundation.members.length, 2);
    assert(view.foundation.members.find((m) => m.alias === "dashboard").environments.includes(release));
    const beforeSelection = view.revision;
    await command("selectEnvironment", view.environment);
    await command("setActiveTarget", { target: { alias: "metrics", environment: "default" } });
    assert.equal(api.getState().revision, beforeSelection);
    await vscode.commands.executeCommand("jetanvil.sessions.focus", { preserveFocus: true });
    await vscode.commands.executeCommand("jetanvil.project.focus");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(api.getState().foundation.alias, "dashboard");
    checks.push("Native V2 views, redundant selection and forged tree argument preserved the active project");
    // Exercise the actual TreeItem command converter and the target picker, not a synthetic node.
    await vscode.commands.executeCommand("workbench.action.focusSideBar");
    await vscode.commands.executeCommand("jetanvil.project.focus");
    await vscode.commands.executeCommand("list.focusLast");
    assert.equal(api.getState().foundation.alias, "dashboard");
    await vscode.commands.executeCommand("list.select");
    await waitFor(() => api.getState()?.foundation?.alias === "metrics", "activate the last Projects row");
    // VS Code is still redrawing the tree after the switch. If that takes the focus back, the list closes
    // without a choice. Open it again, as a user would.
    for (let attempt = 1; ; attempt++) {
      let open = true;
      const restore = command("selectTarget").then(() => (open = false));
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (!open && attempt < 3) continue;
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      await restore;
      break;
    }
    assert.equal(api.getState()?.foundation?.alias, "dashboard");
    const cancel = command("switchProfile", "interfaces-only");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await cancel;
    assert.equal(api.getState().foundation.alias, "dashboard");
    assert.equal(api.getState().foundation.profile, "development");
    kept("Projects keyboard selection and canceled profile replacement");
    checks.push(
      "Native keyboard activation, status target picker and cancellation of excluded target replacement",
    );
    assert.equal(view.foundation.alias, "dashboard");
    assert.equal(view.foundation.bindings[0].status, "resolved");
    assert.ok(view.foundation.dependencies.some((x) => x.status === "Isolated"));
    assert.equal(view.foundation.files.count, 2);
    assert.equal(view.canExecute, false);
    assert.equal(view.preview, undefined);
    await command("switchProfile", "release");
    assert.equal(api.getState().environment, release);
    kept("Switch profile");
    await command("selectMember", "metrics");
    assert.equal(api.getState().environment, "default");
    kept("Select another project");
    await command("switchProfile", "interfaces-only");
    view = api.getState();
    assert.equal(view.foundation.alias, "metrics");
    assert.equal(view.foundation.members.length, 1);
    assert.equal(view.foundation.bindings.length, 0);
    assert.equal(view.foundation.files.count, 3);
    await command("selectMember", "dashboard");
    assert.equal(api.getState().foundation.alias, "metrics");
    kept("Switch profile with a different project list");
    checks.push(
      "Project v2, interface review, isolated requirements and all three workspace profiles preserved the local source and selection",
    );
    const metrics = join(root, "metrics", "jetanvil.yaml");
    const contents = readFileSync(metrics);
    await command("switchProfile", "development");
    await waitFor(() => api.getState()?.foundation?.profile === "development", "return to development");
    await command("selectMember", "dashboard");
    await waitFor(() => api.getState()?.foundation?.alias === "dashboard", "active dashboard member");
    assert.equal(api.getState()?.foundation?.profile, "development");
    unlinkSync(metrics);
    await waitFor(() => api.getState()?.issues?.length && !api.getState().foundation, "deleted member");
    writeFileSync(metrics, contents);
    await waitFor(
      () => api.getState()?.foundation?.bindings[0]?.status === "resolved",
      "restored member",
    ).catch((error) => {
      const { revision, loading, issues, foundation } = api.getState() ?? {};
      throw Error(
        error.message + " " + JSON.stringify({ revision, loading, issues, member: foundation?.alias }),
      );
    });
    writeFileSync(
      manifest,
      readFileSync(manifest, "utf8").replace(/defaultProfile:[\s\S]*?bindings:/, "bindings:"),
    );
    await waitFor(() => api.getState()?.issues?.length, "removed profile");
    await command("openWorkspace");
    assert.equal(api.getState().foundation.profile, undefined);
    await command("selectEnvironment", release);
    assert.equal(api.getState().environment, release);
    kept("Change the unprofiled environment");
    await command("selectMember", "metrics");
    assert.equal(api.getState().foundation.members[0].environment, release);
    await command("selectMember", "dashboard");
    assert.equal(api.getState().environment, release);
    assert.ok(api.getState().foundation.pending.some((x) => x.includes("Frozen")));
    checks.push("member removal and recovery, unprofiled environment selection across projects");
    if (!expected.ssh) await offlineSdk(extension, root);
  }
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
