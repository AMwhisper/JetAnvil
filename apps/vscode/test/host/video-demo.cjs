// Copied into the launcher's private onStartupFinished development extension.
// JetAnvil itself must run as the installed VSIX, including on Reload Window.
const vscode = require("vscode");
const fs = require("node:fs");
const { dirname, isAbsolute, join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const expected = require("./expected.json");

const dev = "orin-nano-dev";
const release = "orin-nano-release";
const host = "ja-loopback";
const videoSha = "58cdf5d28bbc9a31f24ad1df17328b5335a018d0f126e19803f33d96b40e2e78";
const checks = [];

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function emptyWindow() {
  const { workspaceFolders, workspaceFile } = vscode.workspace;
  return !vscode.env.remoteName && !workspaceFile && !workspaceFolders?.length;
}

function isolated() {
  ensure(emptyWindow() && vscode.workspace.isTrusted, "Open the demo in an empty, trusted local window.");
  const settings = vscode.workspace.getConfiguration("jetanvil.ssh");
  ensure(
    isAbsolute(expected.sshConfig) &&
      settings.inspect("configFile")?.globalValue === expected.sshConfig &&
      settings.inspect("defaultHost")?.globalValue === host,
    "The isolated loopback SSH configuration is missing. Restart the video demo.",
  );
}

function sample(api, environment) {
  const state = api.getState();
  const { ssh, source } = state;
  ensure(
    state.project === "yolov8-onnx" &&
      state.environment === environment &&
      source.kind === "runner" &&
      source.deviceId === "orin-sample" &&
      source.sshHost === host &&
      ssh?.connected &&
      ssh.host === host &&
      ssh.artifacts?.sample,
    "The built-in Orin Nano sample is no longer active on " + host + ".",
  );
  return ssh;
}

async function command(api, name, ...args) {
  isolated();
  const result = await vscode.commands.executeCommand("jetanvil." + name, ...args);
  if (result) return result;
  const state = api.getState();
  const ssh = state?.ssh;
  const reason =
    state?.discovery?.error ||
    ssh?.error ||
    ssh?.deployment?.job?.error ||
    ssh?.engine?.job?.error ||
    ssh?.artifacts?.error ||
    state?.error ||
    "Check the Device tab and JetAnvil Output.";
  throw new Error(name + " failed. " + reason);
}

async function prepareEngine(api, environment, parent) {
  if (environment === release) await command(api, "selectEnvironment", release);
  const workspace = await command(api, "workspacePrepare");
  const ssh = sample(api, environment);
  ensure(
    workspace.state === "ready" && workspace.environment === environment && ssh.engine?.mode === "simulation",
    "Expected a simulated workspace for " + environment + ".",
  );
  if (environment === dev) {
    const plan = await command(api, "artifactPreview");
    if (!plan.current) {
      sample(api, dev);
      ensure((await command(api, "artifactSync")).current, "Demo input synchronization failed.");
    }
  }
  const build = environment === dev;
  const view = sample(api, environment).engine;
  ensure(
    view?.mode === "simulation" && (build || view.sourceEnvironment === dev),
    "Expected the simulated development engine.",
  );
  const engine = await command(api, build ? "engineBuild" : "engineReuse");
  ensure(
    engine.mode === "simulation" &&
      engine.operation === (build ? "build" : "reuse") &&
      (build || engine.sha256 === parent.sha256),
    "Engine identity mismatch for " + environment + ".",
  );
  checks.push(environment + (build ? " · simulated FP16 build" : " · reused verified development engine"));
  return engine;
}

async function prepareVideo(api, environment, engine) {
  for (const task of ["checkCompatibility", "deployApplication"]) {
    ensure(sample(api, environment).deployment?.mode === "simulation", "Expected a simulated deployment.");
    const result = await command(api, task);
    ensure(
      result.mode === "simulation" && result.compatible && result.engineSha256 === engine.sha256,
      "Unexpected " + task + " result.",
    );
  }
  const selected = await command(api, expected.live ? "useSampleStream" : "useSampleVideo");
  for (let i = 0; i < 150 && !api.isPanelReady(); i++) await delay(100);
  ensure(api.isPanelReady(), "JetAnvil Workspace did not finish loading.");
  const { deployment } = sample(api, environment);
  const clip = deployment.video;
  const ready = expected.live
    ? clip?.live?.kind === "sample" && clip.live.fps === 10 && !clip.frame && /^[0-9a-f]{64}$/.test(selected)
    : selected === videoSha &&
      clip?.frameCount === 17 &&
      clip.sourceFps === 6 &&
      clip.preview.width === 640 &&
      clip.preview.height === 426;
  ensure(
    ready &&
      clip.sha256 === selected &&
      deployment.actions.includes("run") &&
      api.getState().tab === "device",
    "The simulated deployment did not prepare the selected input.",
  );
  checks.push(
    environment + " · " + (expected.live ? "Live test pattern" : "Bundled 17-frame video") + " ready",
  );
}

async function checkStream(api, environment) {
  const before = sample(api, environment).deployment;
  const running = command(api, "runInference");
  const stop = async () => {
    for (let i = 0; i < 200; i++) {
      await delay(75);
      const { video, job } = sample(api, environment).deployment;
      if (job?.status === "failed") throw new Error(job.error);
      if (video.frame?.index >= 5 && video.fps > 0 && video.live?.ageMs != null) {
        await command(api, "stopStream");
        return;
      }
    }
    throw new Error("Timed out waiting for five live frames.");
  };
  const [result] = await Promise.all([running, stop()]);
  ensure(
    result.frames >= 5 &&
      result.detections === 2 * result.frames &&
      result.mode === "simulation" &&
      result.videoSha256 === before.video.sha256 &&
      result.engineSha256 === before.engineSha256,
    "Unexpected live results.",
  );
  const receipt = await command(api, "verifyResult");
  ensure(
    receipt.operation === "verify" &&
      receipt.runId === result.runId &&
      receipt.resultSha256 === result.resultSha256,
    "Live stream receipt verification failed.",
  );
  checks.push(environment + " · stopped and verified " + result.frames + " live frames");
}

async function checkVideo(api, environment) {
  const { deployment } = sample(api, environment);
  ensure(
    deployment?.mode === "simulation" &&
      deployment.video?.sha256 === videoSha &&
      deployment.actions.includes("run"),
    "The selected video or deployment changed.",
  );
  const result = await command(api, "runInference");
  const clip = sample(api, environment).deployment.video;
  ensure(
    result.mode === "simulation" &&
      result.operation === "run" &&
      result.videoSha256 === videoSha &&
      result.engineSha256 === deployment.engineSha256 &&
      result.applicationSha256 === deployment.applicationSha256 &&
      result.frames === 17 &&
      result.detections === 34 &&
      result.meanLatencyMs === 1.5 &&
      clip.frame?.index === 17 &&
      clip.history.length === 17 &&
      clip.frame.imageSha256 === clip.preview.sha256,
    "Unexpected simulated video result in " + environment + ".",
  );
  const receipt = await command(api, "verifyResult");
  const final = sample(api, environment).deployment;
  ensure(
    api.isPanelReady() &&
      receipt.operation === "verify" &&
      /^[a-f0-9]{64}$/.test(result.resultSha256) &&
      receipt.resultSha256 === result.resultSha256 &&
      receipt.runId === result.runId &&
      receipt.videoSha256 === videoSha &&
      final.video.result?.operation === "verify" &&
      final.job?.status === "succeeded",
    "Video receipt verification failed in " + environment + ".",
  );
  checks.push(environment + " · verified 17 frames, 34 simulated detections and matching result SHA-256");
}

async function launch() {
  isolated();
  const extension = vscode.extensions.getExtension("jetanvil.jetanvil");
  ensure(
    extension &&
      dirname(extension.extensionPath) === join(dirname(__dirname), "extensions") &&
      extension.packageJSON.version === expected.version,
    "The expected JetAnvil VSIX is missing from this demo.",
  );
  const api = await extension.activate();
  await command(api, "openExample");
  if (api.getState()?.environment !== dev) await command(api, "selectEnvironment", dev);
  ensure(api.getState()?.ssh?.host === host, "The remembered SSH host is not ja-loopback.");
  await command(api, "sshReconnect");
  const plan = await command(api, "inspect", "orin-sample");
  ensure(
    plan.resolution?.source === "simulated" && api.getState()?.source?.sshHost === host,
    "The simulated Orin Nano is not connected over loopback SSH.",
  );
  checks.push("Installed JetAnvil " + expected.version + " · " + host + " · simulated Orin Nano 8GB");

  const parent = await prepareEngine(api, dev);
  const environments = expected.check ? [dev, release] : [expected.release ? release : dev];
  for (const environment of environments) {
    const engine = environment === dev ? parent : await prepareEngine(api, release, parent);
    await prepareVideo(api, environment, engine);
    if (environment === environments[0])
      fs.writeFileSync(join(__dirname, "ready.json"), JSON.stringify({ environment }));
    if (expected.check) {
      if (expected.live) await checkStream(api, environment);
      else await checkVideo(api, environment);
      continue;
    }
    const revision = api.getState().revision;
    const label = expected.live ? "Start stream" : "Run video";
    void vscode.window
      .showInformationMessage(
        "JetAnvil · " + environment + " is ready. Detections are simulated. Host readings are live.",
        label,
      )
      .then((choice) => {
        if (choice !== label || api.getState()?.revision !== revision) return;
        isolated();
        const deployment = sample(api, environment).deployment;
        if (
          deployment?.mode === "simulation" &&
          (expected.live ? deployment.video?.live?.kind === "sample" : deployment.video?.sha256 === videoSha)
        )
          return vscode.commands.executeCommand("jetanvil.runInference");
      })
      .then(undefined, (error) => vscode.window.showErrorMessage(error.message));
  }
}

async function start() {
  try {
    await launch();
    if (expected.check) fs.writeFileSync(join(__dirname, "report.json"), JSON.stringify({ checks }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fs.writeFileSync(join(__dirname, "report.json"), JSON.stringify({ checks, error: message }));
    if (!expected.check) void vscode.window.showErrorMessage("JetAnvil demo · " + message);
  } finally {
    if (expected.check === true && emptyWindow())
      await vscode.commands.executeCommand("workbench.action.closeWindow");
  }
}

exports.activate = () => {
  // Never restart the demo when a user opens a different project in this window.
  if (emptyWindow()) void start();
};
