/** Exercise the installed VSIX in the user's existing Ubuntu Code binary, in a disposable profile. */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, value) => writeFileSync(path, JSON.stringify(value));
const { version, engines } = read(join(root, "apps/vscode/package.json"));
const vsix = join(root, "dist", "jetanvil-" + version + ".vsix");
if (!existsSync(vsix)) throw new Error("Build the VSIX first: " + vsix);
const example = join(root, "examples/yolov8-tensorrt");

// Keep just hashes of the original P2.6 output in the test driver. No project
// package, runtime module, or workspace extension is loaded from the checkout.
function plans(scenario, task = "deploy") {
  const result = spawnSync(
    process.execPath,
    [
      join(example, "lifecycle.ts"),
      "--all",
      "--json",
      "--scenario",
      scenario,
      ...[task].flat().flatMap((id) => ["--task", id]),
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== (scenario === "model-changed" ? 1 : 0))
    throw new Error("P2.6 fixture failed: " + result.stderr);
  return Object.fromEntries(
    Object.entries(JSON.parse(result.stdout).plans).map(([name, plan]) => [
      name,
      createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
    ]),
  );
}

const temp = mkdtempSync(join(tmpdir(), "jetanvil-host-"));
// Test only our own disposable fixture and separate user data. The second
// profile exercises Restricted Mode without exposing the host inventory.
const video = process.argv.includes("--video");
const check = video && process.argv.includes("--check");
const live = video && process.argv.includes("--live");
const release = video && process.argv.includes("--release");
const restricted = !video && process.env.JETANVIL_TEST_RESTRICTED === "1";
const projects = process.env.JETANVIL_PROJECT_TEST;
const run = process.env.JETANVIL_RUN_TEST === "1";
const jetson = process.env.JETANVIL_JETSON_TEST === "1";
const sshConfig = process.env.JETANVIL_SSH_TEST_CONFIG;
const dir = (name) => join(temp, name);
async function prepareSmoke() {
  if (process.env.LINKED === "1") {
    mkdirSync(dir("workspace-real"));
    symlinkSync(dir("workspace-real"), dir("workspace"));
  } else mkdirSync(dir("workspace"));
  let counts;
  const services = process.env.JETANVIL_SERVICE_TEST;
  const apt = process.env.JETANVIL_APT_TEST;
  const registry = process.env.JETANVIL_REGISTRY_TEST === "1";
  const debug = process.env.JETANVIL_DEBUG_TEST === "1";
  const ros2 = process.env.JETANVIL_BUILD_TEST === "ros2";
  const builds = ros2 || process.env.JETANVIL_BUILD_TEST === "1";
  const echoPort = Number(process.env.JETANVIL_FILE_ECHO) || undefined;
  const diagnostics = process.env.JETANVIL_DIAGNOSTIC_TEST === "1";
  const workspaceRollback = process.env.JETANVIL_WORKSPACE_ROLLBACK_TEST === "1";
  const groupPort = services && Number(process.env.JETANVIL_GROUP_PORT);
  const processes = !!process.env.JETANVIL_PROCESS_TEST;
  const web = process.env.JETANVIL_WEB_TEST && JSON.parse(process.env.JETANVIL_WEB_TEST);
  if (projects) {
    if (!sshConfig || restricted) throw Error("Use the trusted SSH loopback fixture.");
    const { prepareProjects } = await import("./projects.mjs");
    const roots = JSON.parse(projects);
    counts = await prepareProjects(
      dir("workspace"),
      process.env.JETANVIL_LOOPBACK_HOME,
      roots.length
        ? roots
        : ros2
          ? ["client", "workspace"].map((name) => join(root, "examples/ros2", name))
          : builds
            ? ["reporter", "native"].map((name) => join(root, "examples/builds", name))
            : ["dashboard", "metrics"].map((name) => join(root, "examples/workspace", name)),
      processes,
      services && JSON.parse(services),
      groupPort,
      diagnostics,
      builds,
      ros2,
      apt,
      registry,
      debug,
      web,
      run,
      jetson,
    );
    if (run) copyFileSync(new URL("./continuous.cjs", import.meta.url), dir("driver/continuous.cjs"));
    if (jetson) copyFileSync(new URL("./jetson.cjs", import.meta.url), dir("driver/jetson.cjs"));
    if (web) copyFileSync(new URL("./web.cjs", import.meta.url), dir("driver/web.cjs"));
    if (debug) copyFileSync(new URL("./debug.cjs", import.meta.url), dir("driver/debug.cjs"));
    if (apt) copyFileSync(new URL("./apt.cjs", import.meta.url), dir("driver/apt.cjs"));
    if (registry) copyFileSync(new URL("./registry.cjs", import.meta.url), dir("driver/registry.cjs"));
    if (ros2) copyFileSync(new URL("./ros2.cjs", import.meta.url), dir("driver/ros2.cjs"));
    if (builds) copyFileSync(new URL("./builds.cjs", import.meta.url), dir("driver/builds.cjs"));
    if (echoPort)
      copyFileSync(new URL("./remote-files.cjs", import.meta.url), dir("driver/remote-files.cjs"));
    if (diagnostics)
      copyFileSync(new URL("./diagnostics.cjs", import.meta.url), dir("driver/diagnostics.cjs"));
    if (workspaceRollback)
      copyFileSync(
        new URL("./workspace-rollback.cjs", import.meta.url),
        dir("driver/workspace-rollback.cjs"),
      );
    if (groupPort)
      copyFileSync(new URL("./orchestration.cjs", import.meta.url), dir("driver/orchestration.cjs"));
    if (services) copyFileSync(new URL("./services.cjs", import.meta.url), dir("driver/services.cjs"));
    if (processes) copyFileSync(new URL("./processes.cjs", import.meta.url), dir("driver/processes.cjs"));
    copyFileSync(new URL("./projects.cjs", import.meta.url), dir("driver/projects.cjs"));
  } else {
    // Stage the members before VS Code starts watching. Recursive directory
    // creation can deliver member events after the workspace manifest event.
    const lab = join(root, "examples/workspace");
    for (const member of ["dashboard", "metrics"])
      cpSync(join(lab, member), dir("workspace/" + member), { recursive: true });
    copyFileSync(join(lab, "jetanvil.workspace.yaml"), dir("lab.yaml"));
    copyFileSync(join(example, "jetanvil.yaml"), dir("workspace/jetanvil.yaml"));
    if (sshConfig && !restricted) {
      // Exercise staging on a project which cannot inherit the example's
      // compatibility assumption. The built-in example is verified separately.
      const file = dir("workspace/jetanvil.yaml");
      writeFileSync(file, readFileSync(file, "utf8").replace("opset: 17", "opset: 16"));
    }
  }
  copyFileSync(new URL("./run.cjs", import.meta.url), dir("driver/run.cjs"));
  save(dir("driver/package.json"), {
    name: "offline-driver",
    publisher: "jetanvil-test",
    version: "0.0.1",
    engines: { vscode: engines.vscode },
    main: "./run.cjs",
    capabilities: { untrustedWorkspaces: { supported: true } },
  });
  save(dir("driver/expected.json"), {
    version,
    restricted,
    counts,
    builds,
    ros2,
    apt,
    registry,
    debug,
    web,
    visualization: !!web && process.env.JETANVIL_VIZ_TEST === "1",
    run,
    jetson,
    services: !!services,
    echoPort,
    diagnostics,
    workspaceRollback,
    groupPort,
    processes,
    ssh: !!sshConfig,
    loopbackHome: process.env.JETANVIL_LOOPBACK_HOME,
    logs: dir("profile/logs"),
    after: plans("after-release"),
    combined: plans("after-release", ["run", "verify"]),
    first: plans("first"),
    verify: plans("first", "verify"),
    repeat: plans("repeat"),
    changed: plans("model-changed"),
  });
}

// Keep the interactive and automated video paths identical through normal
// VS Code startup. --extensionTestsPath can run a file from a rejected extension.
function prepareVideo() {
  if (!sshConfig || !process.env.JETANVIL_LOOPBACK_HOME)
    throw new Error("Launch the isolated demo with npm run vscode:video.");
  copyFileSync(new URL("./video-demo.cjs", import.meta.url), dir("driver/video-demo.cjs"));
  save(dir("driver/package.json"), {
    name: "video-demo",
    publisher: "jetanvil-local",
    version: "0.0.1",
    engines: { vscode: engines.vscode },
    main: "./video-demo.cjs",
    activationEvents: ["onStartupFinished"],
  });
  save(dir("driver/expected.json"), { version, sshConfig, check, release, live });
}

try {
  for (const folder of ["driver", "extensions", "profile/User", "home"]) {
    mkdirSync(dir(folder), { recursive: true });
  }
  if (video) prepareVideo();
  else await prepareSmoke();
  save(dir("profile/User/settings.json"), {
    ...(sshConfig && { "jetanvil.ssh.configFile": sshConfig, "jetanvil.ssh.defaultHost": "ja-loopback" }),
    // The other suites check every manual step, which must keep working without the automatic comparison.
    "jetanvil.checkFilesAutomatically": run || jetson,
    "extensions.autoCheckUpdates": false,
    "extensions.autoUpdate": false,
    "extensions.ignoreRecommendations": true,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "workbench.startupEditor": "none",
    // The isolated project driver accepts regular Quick Picks. Keep them open
    // if the desktop gives focus back to a different window during a long test.
    ...(projects && { "workbench.quickOpen.closeOnFocusLost": false }),
    "workbench.enableExperiments": false,
    ...(video
      ? { "window.title": live ? "JetAnvil · Local live stream" : "JetAnvil · Local video demo" }
      : { "security.workspace.trust.startupPrompt": "never" }),
    "chat.disableAIFeatures": true,
    "window.restoreWindows": "none",
  });
  const env = {
    ...process.env,
    HOME: dir("home"),
    // A failed or forcibly terminated driver may skip extension deactivation.
    ...(process.env.JETANVIL_BUILD_TEST && { TMPDIR: dir("home") }),
    XDG_CACHE_HOME: dir("home/.cache"),
    XDG_CONFIG_HOME: dir("home/.config"),
    XDG_DATA_HOME: dir("home/.local/share"),
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("VSCODE_") || key === "ELECTRON_RUN_AS_NODE") delete env[key];
  }
  // The Snap wrapper expects a normal user home. Use the desktop CLI directly
  // when running it with a disposable HOME and an isolated extensions folder.
  const snap = "/snap/code/current/usr/share/code/bin/code";
  const binary = process.env.CODE_BIN || (existsSync(snap) && !existsSync("/usr/bin/code") ? snap : "code");
  const profile = [
    "--user-data-dir",
    dir("profile"),
    "--extensions-dir",
    dir("extensions"),
    "--disable-telemetry",
    "--disable-updates",
  ];
  const options = { cwd: temp, env, stdio: "inherit", timeout: projects ? 360_000 : 120_000 };
  const install = spawnSync(binary, [...profile, "--install-extension", vsix], options);
  if (install.error) throw install.error;
  if (install.status !== 0) throw new Error("Local VSIX installation failed");

  const interactive = video && !check;
  const report = dir("driver/report.json");
  const ready = dir("driver/ready.json");
  if (interactive) console.log("Keep this terminal open. Close the demo window to stop the local Runner.");
  const child = spawn(
    binary,
    [
      ...profile,
      "--new-window",
      // Keep the native keyboard navigation test focused even when another desktop window is active. The
      // other suites run without a desktop on request, for example in CI.
      ...(process.platform === "linux" &&
      (process.env.JETANVIL_TEST_HEADLESS === "1" || (!video && !projects))
        ? ["--ozone-platform=headless"]
        : []),
      "--wait",
      "--skip-welcome",
      "--skip-release-notes",
      "--extensionDevelopmentPath=" + dir("driver"),
      ...(video
        ? []
        : [
            ...(restricted ? [] : ["--disable-workspace-trust"]),
            "--disable-gpu",
            "--extensionTestsPath=" + dir("driver/run.cjs"),
            dir("workspace"),
          ]),
    ],
    { ...options, timeout: interactive ? 0 : options.timeout },
  );
  const monitor =
    interactive &&
    setInterval(() => {
      if (existsSync(ready)) {
        console.log(
          "JetAnvil ready · " +
            (release ? "orin-nano-release" : "orin-nano-dev") +
            " · Device → Remote deployment → " +
            (live ? "Start stream" : "Run video"),
        );
        clearInterval(monitor);
      } else if (existsSync(report)) {
        console.error("Demo preparation failed. See the message in the isolated VS Code window.");
        clearInterval(monitor);
      }
    }, 300);
  let status;
  try {
    [status] = await once(child, "exit");
  } finally {
    if (monitor) clearInterval(monitor);
  }
  if (existsSync(report)) {
    const { error, checks } = read(report);
    if (error) throw new Error(error);
    if (status !== 0) throw new Error("VS Code host exited with status " + status);
    console.log(
      "JetAnvil " +
        version +
        (live
          ? " · live stream check passed"
          : video
            ? " · video demo check passed"
            : " · isolated VSIX smoke test passed"),
      checks,
    );
  } else if (!interactive || !existsSync(ready) || status !== 0) {
    throw new Error(
      "VS Code closed before the driver completed (status " +
        status +
        "). Check the VS Code version and extension host log.",
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}
