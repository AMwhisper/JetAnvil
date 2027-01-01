import { namesPython, programHead, projectBuildPlan, type ProjectBuildPlan } from "@jetanvil/core";
import { createHash } from "node:crypto";
import { constants as fs } from "node:fs";
import { access, mkdir, mkdtemp, open, opendir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import type { SSHConnection } from "./ssh.ts";
import { LocalExecutor } from "./executor.ts";
import { checkInputs, stream, verifyProjectRoot, type LocalInput } from "./local-input.ts";
import {
  checkFilePaths,
  filePath,
  maxManifestBytes,
  maxProjectFiles,
  selectProjectSources,
  type ProjectFile,
  type ProjectSource,
} from "./project.ts";

export type BuiltProject = {
  root: string;
  /** Original DWARF prefix only. This temporary source tree is gone after the build. */
  compiledSourceRoot: string;
  sources: ProjectSource[];
  artifacts: ProjectFile[];
  /** Published executables whose first line names Python. */
  scripts: string[];
  architectures: string[];
  fingerprint: string;
  verify(currentSources: ProjectSource[], signal: AbortSignal): Promise<void>;
  dispose(): Promise<void>;
};

const remove = (root: string) => rm(root, { recursive: true, force: true, maxRetries: 2 });
const changed = () => Error("Build inputs or published files changed. Build the project again.");
const byPath = (a: ProjectFile, b: ProjectFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function validatePlan(input: ProjectBuildPlan) {
  const plan = structuredClone(input);
  const { commands, workspace, rosDistribution, ...build } = plan;
  if (build.system === "colcon" && (!workspace || !rosDistribution))
    throw Error("Inspect the ROS 2 workspace before building.");
  if (build.system !== "colcon" && (workspace !== undefined || rosDistribution !== undefined))
    throw Error("Only colcon builds accept a ROS 2 workspace.");
  if (
    !Array.isArray(commands) ||
    !commands.length ||
    commands.some(
      ({ argv }) =>
        !Array.isArray(argv) || !argv.length || argv.some((s) => typeof s !== "string" || s.includes("\0")),
    )
  )
    throw Error("Expected a build command and its arguments.");
  // Apply the same path and environment rules at the public execution boundary.
  const command = build.system === "custom" ? (commands[0]!.argv as [string, ...string[]]) : undefined;
  const validated = projectBuildPlan(
    { build: { ...build, command }, target: { rosDistribution } },
    workspace,
  );
  if (!validated || !isDeepStrictEqual(validated.commands, commands))
    throw Error("Build commands do not match the selected adapter.");
  return validated;
}

function publicationPaths(inputs: string[], directory: string, outputs: string[]) {
  const destinations = [...inputs, ...outputs.map((path) => filePath(directory + "/" + path))].sort();
  checkFilePaths(destinations);
  if (destinations.length > maxProjectFiles) throw Error("The built project exceeds 2,000 files.");
  return destinations;
}

function manifest(input: LocalInput<string>, path = input.source.path): ProjectFile {
  const { size, sha256 } = input.file;
  return { path, size, sha256, executable: !!(input.stat.mode & 0o111n) };
}

/** Copy bytes from a pinned local input, never a link into the user's source tree. */
async function copy(
  root: string,
  path: string,
  target: string,
  signal: AbortSignal,
  architectures?: Set<string>,
  privatePath?: Buffer,
  scripts?: Set<string>,
) {
  signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const destination = await open(target, "wx", 0o600);
  try {
    const header = Buffer.alloc(programHead);
    let offset = 0;
    let tail = Buffer.alloc(0);
    const input = await stream(
      root,
      { path, role: path },
      signal,
      undefined,
      undefined,
      true,
      async (chunk) => {
        if (architectures && offset < header.length) chunk.copy(header, offset);
        // Detect stale absolute paths, including a RUNPATH in a generated native module.
        if (privatePath) {
          const bytes = Buffer.concat([tail, chunk]);
          if (bytes.includes(privatePath))
            throw Error("ROS 2 output refers to a temporary build path: " + path);
          tail = bytes.subarray(1 - privatePath.length);
        }
        await destination.writeFile(chunk);
        offset += chunk.length;
      },
    );
    if (scripts && input.stat.mode & 0o111n && namesPython(header.toString("latin1", 0, offset)))
      scripts.add(path);
    if (architectures && offset >= 20 && header.readUInt32BE() === 0x7f454c46) {
      const machine = header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18);
      if (machine === 62) architectures.add("amd64");
      if (machine === 183) architectures.add("arm64");
    }
    if (input.stat.mode & 0o111n) await destination.chmod(0o700);
    return input;
  } finally {
    await destination.close();
  }
}

// The Runner sets the merged prefix explicitly. Generated setup entry points contain
// paths into a deleted workspace, and Python caches also record the build directory.
function rosPayload(path: string) {
  return (
    !/^(?:COLCON_IGNORE|\.colcon_install_layout|_local_setup_util_\w+\.py)$/.test(path) &&
    !/^(?:setup|local_setup|share\/[^/]+\/(?:package|local_setup))\.(?:dsv|sh|bash|zsh|ps1)$/.test(path) &&
    !/(?:^|\/)__pycache__\/|\.py[co]$/.test(path)
  );
}

function verifyOverlay(workspace: NonNullable<ProjectBuildPlan["workspace"]>, available: Set<string>) {
  const prefix = "share/ament_index/resource_index/packages/";
  const expected = new Set(workspace.packages.map(({ name }) => name));
  for (const name of expected) {
    if (!available.has(prefix + name) || !available.has("share/" + name + "/package.xml"))
      throw Error("Incomplete ROS 2 install. Missing ament marker or package.xml for " + name + ".");
  }
  for (const path of available) {
    if (path.startsWith(prefix) && !expected.has(path.slice(prefix.length)))
      throw Error("Unexpected ROS 2 package in the merged install: " + path);
  }
}

async function tree(root: string, signal: AbortSignal) {
  const paths: string[] = [];
  let folders = 0;
  async function walk(directory: string, prefix: string) {
    signal.throwIfAborted();
    const handle = await open(directory, fs.O_DIRECTORY | fs.O_NOFOLLOW | fs.O_RDONLY);
    try {
      const pinned = "/proc/self/fd/" + handle.fd;
      for await (const entry of await opendir(pinned)) {
        signal.throwIfAborted();
        const path = filePath(prefix + entry.name);
        if (entry.isDirectory()) {
          if (++folders > maxProjectFiles * 64) throw Error("Too many build output directories.");
          await walk(join(pinned, entry.name), path + "/");
        } else {
          if (!entry.isFile()) throw Error("Build outputs must be regular files without symbolic links.");
          if (paths.length >= maxProjectFiles) throw Error("Build outputs exceed the project file limit.");
          paths.push(path);
        }
      }
    } finally {
      await handle.close();
    }
  }
  await walk(root, "");
  return paths.sort();
}

async function executable(name: string, cwd: string, search: string) {
  if (name.includes("/")) return resolve(cwd, name);
  for (const directory of search.split(":").filter(isAbsolute)) {
    const candidate = join(directory, name);
    try {
      await access(candidate, fs.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next host tool directory.
    }
  }
  throw Error("Cannot find build executable " + name + " on PATH.");
}

/** Use only the selected system underlay. Never source shell hooks from the checkout or host profile. */
async function rosEnvironment(distribution: string, work: string, custom: Record<string, string>) {
  const prefix = "/opt/ros/" + distribution;
  const python = [];
  for (const base of ["lib", "local/lib"]) {
    const names = await readdir(join(prefix, base)).catch(() => []);
    for (const name of names.sort()) {
      if (!/^python3\.\d+$/.test(name)) continue;
      for (const type of ["site-packages", "dist-packages"]) {
        const dir = join(prefix, base, name, type);
        if ((await stat(dir).catch(() => undefined))?.isDirectory()) python.push(dir);
      }
    }
  }
  if (!python.length) throw Error("Cannot find the ROS 2 Python environment under " + prefix + ".");
  const multiarch = process.arch === "arm64" ? "aarch64-linux-gnu" : "x86_64-linux-gnu";
  const map = "-ffile-prefix-map=" + work + "=.";
  return {
    PATH: prefix + "/bin:/usr/bin:/bin",
    ROS_DISTRO: distribution,
    ROS_VERSION: "2",
    ROS_PYTHON_VERSION: "3",
    AMENT_PREFIX_PATH: prefix,
    CMAKE_PREFIX_PATH: prefix,
    COLCON_PREFIX_PATH: prefix,
    LD_LIBRARY_PATH: [
      prefix + "/lib",
      prefix + "/lib/" + multiarch,
      prefix + "/opt/rviz_ogre_vendor/lib",
    ].join(":"),
    PYTHONPATH: python.join(":"),
    PYTHONNOUSERSITE: "1",
    CFLAGS: [custom.CFLAGS, map].filter(Boolean).join(" "),
    CXXFLAGS: [custom.CXXFLAGS, map].filter(Boolean).join(" "),
    MAKEFLAGS: custom.MAKEFLAGS ?? "-j2",
    CMAKE_BUILD_PARALLEL_LEVEL: custom.CMAKE_BUILD_PARALLEL_LEVEL ?? "2",
    HOME: join(work, "home"),
    TMPDIR: join(work, "tmp"),
  };
}

function buildLog(onLog: (line: string) => void) {
  let lines = 0;
  let bytes = 0;
  let truncated = false;
  return (line: string) => {
    if (truncated) return;
    const plain = stripVTControlCharacters(line).replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ");
    bytes += Buffer.byteLength(plain) + 1;
    if (++lines > 1000 || bytes > 256 * 1024) {
      truncated = true;
      onLog("[Build log truncated. The build is still running.]");
    } else onLog(plain);
  };
}

async function execute(
  plan: ProjectBuildPlan,
  work: string,
  signal: AbortSignal,
  onLog: (line: string) => void,
) {
  const cwd = join(work, "source", plan.workspace ? "." : plan.source);
  const output = join(work, "output");
  const build = join(work, "build");
  if (!(await stat(cwd).catch(() => undefined))?.isDirectory())
    throw Error("Build source directory is not in the selected project files.");
  const env = {
    HOME: join(work, "home"),
    TMPDIR: join(work, "tmp"),
    LC_ALL: "C.UTF-8",
    PYTHONDONTWRITEBYTECODE: "1",
    PIP_NO_INPUT: "1",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    ...plan.env,
    PATH: (plan.env.PATH ?? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
      .split(":")
      .filter(isAbsolute)
      .join(":"),
    JETANVIL_BUILD_DIR: build,
    JETANVIL_OUTPUT_DIR: output,
    ...(plan.rosDistribution && (await rosEnvironment(plan.rosDistribution, work, plan.env))),
  };
  const log = buildLog(onLog);
  const executor = new LocalExecutor();
  const directories = new Map([
    ["@BUILD@", build],
    ["@OUTPUT@", output],
    ["@LOG@", join(work, "log")],
  ]);
  for (const [index, { argv }] of plan.commands.entries()) {
    signal.throwIfAborted();
    const [name, ...args] = argv;
    const command = await executable(name!, cwd, env.PATH);
    const expanded = plan.system === "custom" ? args : args.map((arg) => directories.get(arg) ?? arg);
    log("Running build command " + (index + 1) + " of " + plan.commands.length + ".");
    const result = await executor.run(
      { executable: command, args: expanded, env, cwd },
      (_, line) => log(line),
      signal,
    );
    signal.throwIfAborted();
    if (result.status !== "succeeded") {
      const reason =
        result.error ?? (result.signal ? "signal " + result.signal : "exit code " + result.exitCode);
      throw Error("Build command " + (index + 1) + " failed (" + reason + ").");
    }
  }
}

async function verifyFiles(root: string, expected: ProjectFile[], signal: AbortSignal) {
  const checked = [];
  for (const file of expected) {
    const input = await stream(
      root,
      { path: file.path, role: file.path },
      signal,
      undefined,
      undefined,
      true,
    );
    if (!isDeepStrictEqual(manifest(input), file)) throw changed();
    checked.push(input);
  }
  return checked;
}

/** Build a trusted plan from selected files only. The host account still runs the chosen tools. */
export async function buildProject(
  root: string,
  sources: ProjectSource[],
  input: ProjectBuildPlan,
  signal: AbortSignal,
  onLog: (line: string) => void,
  target?: Pick<SSHConnection, "executeTargetBuild">,
): Promise<BuiltProject> {
  verifyProjectRoot(root);
  signal.throwIfAborted();
  const plan = validatePlan(input);
  if (plan.location === "target" && !target) throw Error("Connect to the ARM64 SSH device before building.");
  const selected = selectProjectSources(sources);
  if (plan.workspace) {
    const inputs = new Set(selected.map(({ path }) => path));
    for (const pkg of plan.workspace.packages) {
      if (!inputs.has(join(pkg.path, "package.xml")))
        throw Error("Missing selected package.xml for " + pkg.name + ". Refresh the ROS 2 workspace.");
    }
  }
  const paths = selected.map(({ role }) => role);
  // Catch known source/output conflicts before executing a command.
  const declared = plan.outputs.length ? publicationPaths(paths, plan.directory, plan.outputs) : undefined;
  const timeout = AbortSignal.timeout(plan.timeoutSeconds * 1000);
  const active = AbortSignal.any([signal, timeout]);
  const work = await mkdtemp(join(tmpdir(), "jetanvil-build-"));
  let publication: string | undefined;
  try {
    try {
      for (const name of ["source", "build", "output", "home", "tmp"])
        await mkdir(join(work, name), { mode: 0o700 });
      const frozen = new Map<string, LocalInput<string>>();
      for (const { path } of selected) {
        if (!frozen.has(path)) frozen.set(path, await copy(root, path, join(work, "source", path), active));
      }
      const inputs = [...frozen.values()];
      await checkInputs(root, inputs, active);
      // Both routes publish from the same pinned inputs. Target builds never execute on this host.
      let buildRoot = work;
      if (plan.location === "target") {
        buildRoot = await target!.executeTargetBuild(plan, work, active, buildLog(onLog));
      } else {
        await execute(plan, work, active, onLog);
      }

      const output = join(work, "output");
      const available = new Set(await tree(output, active));
      if (plan.workspace) {
        verifyOverlay(plan.workspace, available);
        for (const path of available) if (!rosPayload(path)) available.delete(path);
      }
      const outputs = plan.outputs.length ? [...plan.outputs].sort() : [...available];
      if (!outputs.length) throw Error("The build produced no files in JETANVIL_OUTPUT_DIR.");
      for (const path of outputs) {
        if (!available.has(path)) throw Error("Missing declared build output: " + path);
        if (path.split("/").some((part) => part.startsWith("."))) {
          if (plan.workspace) throw Error("Remove the hidden file from the ROS 2 install: " + path);
          throw Error("Hidden build output. List the files to publish in build.outputs.");
        }
      }
      const destinations = declared ?? publicationPaths(paths, plan.directory, outputs);

      // The build can edit its own inputs. Publish only the original verified
      // bytes under the requested deployment paths, never a generated source tree.
      const release = (publication = await mkdtemp(join(tmpdir(), "jetanvil-publish-")));
      const files: ProjectFile[] = [];
      for (const { path, role } of selected) {
        const input = await copy(root, path, join(release, role), active);
        if (!isDeepStrictEqual(manifest(input), manifest(frozen.get(path)!))) throw changed();
        files.push(manifest(input, role));
      }
      const generated = [];
      const artifacts: ProjectFile[] = [];
      const architectures = new Set<string>();
      const scripts = new Set<string>();
      const privatePath = plan.workspace ? Buffer.from(buildRoot) : undefined;
      for (const path of outputs) {
        const target = plan.directory + "/" + path;
        const input = await copy(
          output,
          path,
          join(release, target),
          active,
          architectures,
          privatePath,
          scripts,
        );
        generated.push(input);
        artifacts.push(manifest(input, target));
      }
      if (plan.location === "target" && architectures.has("amd64"))
        throw Error("The ARM64 build produced an amd64 ELF. Check the target toolchain.");
      await checkInputs(output, generated, active);
      await checkInputs(root, inputs, active);
      const published = [...files, ...artifacts].sort(byPath);
      if (Buffer.byteLength(JSON.stringify(published)) > maxManifestBytes)
        throw Error("Built project manifest exceeds 480 KiB.");
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            system: plan.system,
            location: plan.location,
            source: plan.source,
            directory: plan.directory,
            profile: plan.profile,
            rosDistribution: plan.rosDistribution,
            workspace: plan.workspace,
            commands: plan.commands.map(({ argv }) => argv),
            timeoutSeconds: plan.timeoutSeconds,
            env: Object.entries(plan.env).sort(),
            outputs,
            selected,
            published,
          }),
        )
        .digest("hex");
      let cleanup: Promise<void> | undefined;
      return {
        root: release,
        compiledSourceRoot: join(buildRoot, "source"),
        sources: destinations.map((path) => ({ source: path, path })),
        artifacts: structuredClone(artifacts),
        scripts: [...scripts].map((path) => plan.directory + "/" + path),
        architectures: [...architectures].sort(),
        fingerprint,
        async verify(current, check) {
          check.throwIfAborted();
          if (cleanup || !isDeepStrictEqual(selectProjectSources(current), selected)) throw changed();
          const originals = await verifyFiles(
            root,
            inputs.map((input) => manifest(input)),
            check,
          );
          if (!isDeepStrictEqual(await tree(release, check), destinations)) throw changed();
          const copies = await verifyFiles(release, published, check);
          await checkInputs(release, copies, check);
          await checkInputs(root, originals, check);
          if (cleanup) throw changed();
          check.throwIfAborted();
        },
        dispose: () => (cleanup ??= remove(release)),
      };
    } finally {
      await remove(work);
      active.throwIfAborted();
    }
  } catch (error) {
    if (publication) await remove(publication);
    if (signal.aborted) throw Error("Project build canceled.");
    if (timeout.aborted) throw Error("Project build timed out after " + plan.timeoutSeconds + " seconds.");
    throw error;
  }
}
