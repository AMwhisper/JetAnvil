/** Exercise the installed VSIX in the user's existing Ubuntu Code binary, in a disposable profile. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, value) => writeFileSync(path, JSON.stringify(value));
const { version } = read(join(root, "apps/vscode/package.json"));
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
const restricted = process.env.JETANVIL_TEST_RESTRICTED === "1";
const sshConfig = process.env.JETANVIL_SSH_TEST_CONFIG;
const dir = (name) => join(temp, name);
try {
  for (const folder of ["workspace", "driver", "extensions", "profile/User", "home"]) {
    mkdirSync(dir(folder), { recursive: true });
  }
  copyFileSync(join(example, "jetanvil.yaml"), dir("workspace/jetanvil.yaml"));
  if (sshConfig && !restricted) {
    // Exercise staging on a project which cannot inherit the example's
    // compatibility assumption. The built-in example is verified separately.
    const file = dir("workspace/jetanvil.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("opset: 17", "opset: 16"));
  }
  copyFileSync(new URL("./run.cjs", import.meta.url), dir("driver/run.cjs"));
  save(dir("driver/package.json"), {
    name: "offline-driver",
    publisher: "jetanvil-test",
    version: "0.0.1",
    engines: { vscode: "*" },
    main: "./run.cjs",
    capabilities: { untrustedWorkspaces: { supported: true } },
  });
  save(dir("driver/expected.json"), {
    version,
    restricted,
    ssh: !!sshConfig,
    loopbackHome: process.env.JETANVIL_LOOPBACK_HOME,
    after: plans("after-release"),
    combined: plans("after-release", ["run", "verify"]),
    first: plans("first"),
    verify: plans("first", "verify"),
    repeat: plans("repeat"),
    changed: plans("model-changed"),
  });
  save(dir("profile/User/settings.json"), {
    ...(sshConfig && { "jetanvil.ssh.configFile": sshConfig, "jetanvil.ssh.defaultHost": "ja-loopback" }),
    "extensions.autoCheckUpdates": false,
    "extensions.autoUpdate": false,
    "extensions.ignoreRecommendations": true,
    "telemetry.telemetryLevel": "off",
    "update.mode": "none",
    "workbench.startupEditor": "none",
    "workbench.enableExperiments": false,
    "security.workspace.trust.startupPrompt": "never",
    "chat.disableAIFeatures": true,
    "window.restoreWindows": "none",
  });
  const env = {
    ...process.env,
    HOME: dir("home"),
    XDG_CACHE_HOME: dir("home/.cache"),
    XDG_CONFIG_HOME: dir("home/.config"),
    XDG_DATA_HOME: dir("home/.local/share"),
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("VSCODE_") || key === "ELECTRON_RUN_AS_NODE") delete env[key];
  }
  function code(...args) {
    const result = spawnSync(
      process.env.CODE_BIN || "code",
      [
        "--user-data-dir",
        dir("profile"),
        "--extensions-dir",
        dir("extensions"),
        "--disable-telemetry",
        "--disable-updates",
        ...args,
      ],
      { cwd: temp, env, stdio: "inherit", timeout: 120_000 },
    );
    if (result.error) throw result.error;
    return result.status;
  }
  if (code("--install-extension", vsix) !== 0) throw new Error("Local VSIX installation failed");
  const status = code(
    "--new-window",
    ...(restricted ? [] : ["--disable-workspace-trust"]),
    "--wait",
    "--disable-gpu",
    "--skip-welcome",
    "--skip-release-notes",
    "--extensionDevelopmentPath=" + dir("driver"),
    "--extensionTestsPath=" + dir("driver/run.cjs"),
    dir("workspace"),
  );
  const report = dir("driver/report.json");
  if (!existsSync(report)) throw new Error("Code exited without a test result (status " + status + ")");
  const { error, checks } = read(report);
  if (error) throw new Error(error);
  if (status !== 0) throw new Error("VS Code host exited with status " + status);
  console.log("JetAnvil " + version + " · isolated VSIX smoke test passed", checks);
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
}
