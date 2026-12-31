/** Run window suites one after another or a few at a time. CI and contributors use the same groups. */
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const suites = {
  smoke: ["vscode:smoke"],
  restricted: ["vscode:smoke", [], { JETANVIL_TEST_RESTRICTED: "1" }],
  "ssh-smoke": ["vscode:ssh-smoke"],
  projects: ["vscode:projects"],
  "remote-files": ["vscode:remote-files"],
  web: ["vscode:web"],
  visualization: ["vscode:visualization"],
  run: ["vscode:run"],
  check: ["vscode:check"],
  processes: ["vscode:processes"],
  debug: ["vscode:debug"],
  builds: ["vscode:builds"],
  registry: ["vscode:registry"],
  services: ["vscode:services"],
  orchestration: ["vscode:orchestration"],
  diagnostics: ["vscode:diagnostics"],
  "workspace-rollback": ["vscode:workspace-rollback"],
  video: ["vscode:video", ["--check"]],
  "video-release": ["vscode:video", ["--release", "--check"]],
  live: ["vscode:live", ["--check"]],
  apt: ["vscode:apt"],
  "apt-check": ["vscode:apt-check"],
  ros2: ["vscode:ros2"],
};
/** Each group needs the same programs on the workstation. */
const groups = {
  editor: ["smoke", "restricted", "ssh-smoke", "projects", "remote-files", "web", "run", "check"],
  programs: ["processes", "debug", "builds", "registry"],
  services: ["services", "orchestration", "diagnostics", "workspace-rollback"],
  media: ["video", "video-release", "live", "visualization"],
  ros: ["ros2", "apt", "apt-check"],
};
const usage =
  "Usage: npm run vscode:suites -- [--jobs 2] [--show] [group or suite…]\nGroups: " +
  Object.entries(groups)
    .map(([name, list]) => name + " (" + list.join(", ") + ")")
    .join(", ");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { jobs: { type: "string", default: "1" }, show: { type: "boolean" }, help: { type: "boolean" } },
});
const chosen = positionals.length ? positionals.flatMap((name) => groups[name] ?? name) : Object.keys(suites);
const unknown = chosen.filter((name) => !Object.hasOwn(suites, name));
const jobs = Number(values.jobs);
if (values.help || unknown.length || !(jobs >= 1 && jobs <= 3)) {
  if (unknown.length) console.error("Unknown suite: " + unknown.join(", "));
  console.error(usage);
  process.exit(values.help ? 0 : 2);
}

const root = fileURLToPath(new URL("../../../../", import.meta.url));
// This suite uses the built files instead of the package. They can be missing or older than the sources.
if (chosen.includes("ssh-smoke")) {
  const build = spawnSync("npm", ["run", "--silent", "vscode:build"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) process.exit(1);
}

const github = process.env.GITHUB_ACTIONS === "true";
const running = new Set();
function run(name) {
  const [script, args = [], extra = {}] = suites[name];
  const started = Date.now();
  // Its own process group, so that nothing survives a suite that hangs.
  const child = spawn("npm", ["run", "--silent", script, "--", ...args], {
    cwd: root,
    env: { ...process.env, ...(!values.show && { JETANVIL_TEST_HEADLESS: "1" }), ...extra },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  running.add(child);
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => output.push(chunk));
  const timer = setTimeout(() => stop(child), 8 * 60_000);
  return new Promise((resolve) => {
    child.on("error", (error) => output.push(Buffer.from(String(error))));
    child.on("close", (code) => {
      clearTimeout(timer);
      running.delete(child);
      const text = Buffer.concat(output).toString().trimEnd();
      const title =
        (code === 0 ? "✓ " : "✗ ") + name + " · " + Math.round((Date.now() - started) / 1000) + " s";
      if (github) console.log("::group::" + title + "\n" + text + "\n::endgroup::");
      else console.log(code === 0 ? title : title + "\n" + text);
      resolve({ name, passed: code === 0 });
    });
  });
}
function stop(child) {
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // It has just ended by itself.
  }
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    for (const child of running) stop(child);
    process.exit(130);
  });

const queue = [...new Set(chosen)];
const results = [];
await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let name; (name = queue.shift());) results.push(await run(name));
  }),
);
const failed = results.filter(({ passed }) => !passed).map(({ name }) => name);
if (failed.length) {
  console.error((github ? "::error::" : "") + "Failed: " + failed.join(", "));
  process.exit(1);
}
console.log("All " + results.length + " suites passed.");
