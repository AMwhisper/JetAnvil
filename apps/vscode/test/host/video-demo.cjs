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
  const selected = await command(api, "useSampleVideo");
  for (let i = 0; i < 150 && !api.isPanelReady(); i++) await delay(100);
  ensure(api.isPanelReady(), "JetAnvil Workspace did not finish loading.");
  const { deployment } = sample(api, environment);
  const clip = deployment.video;
  ensure(
    selected === videoSha &&
      clip?.sha256 === videoSha &&
      clip.frameCount === 17 &&
      clip.sourceFps === 6 &&
      clip.preview.width === 640 &&
      clip.preview.height === 426 &&
      deployment.actions.includes("run") &&
      api.getState().tab === "device",
    "The bundled 17-frame video is not ready on the Device tab.",
  );
  checks.push(environment + " · installed panel, simulated deployment and bundled 17-frame video ready");
}

async function runVideo(api, environment, verify) {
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
  if (!verify) return;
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
    if (expected.check) await runVideo(api, environment, true);
    else {
      const revision = api.getState().revision;
      void vscode.window
        .showInformationMessage(
          "JetAnvil · " +
            environment +
            " is ready. Run the sample video with simulated detections and live host readings.",
          "Run video",
        )
        .then((choice) => {
          if (choice === "Run video" && api.getState()?.revision === revision)
            void runVideo(api, environment, false).catch((error) =>
              vscode.window.showErrorMessage(error.message),
            );
        });
    }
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
