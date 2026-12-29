import { projectBuildPlan, type ProjectBuildPlan } from "@jetanvil/core";
import { createHash } from "node:crypto";
import { constants as fs } from "node:fs";
import { access, mkdir, mkdtemp, open, opendir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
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
  sources: ProjectSource[];
  artifacts: ProjectFile[];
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
  const { commands, ...build } = plan;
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
  const validated = projectBuildPlan({ build: { ...build, command } });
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
) {
  signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const destination = await open(target, "wx", 0o600);
  try {
    const header = Buffer.alloc(20);
    let offset = 0;
    const input = await stream(
      root,
      { path, role: path },
      signal,
      undefined,
      undefined,
      true,
      async (chunk) => {
        if (architectures && offset < header.length) chunk.copy(header, offset);
        await destination.writeFile(chunk);
        offset += chunk.length;
      },
    );
    if (architectures && offset >= header.length && header.readUInt32BE() === 0x7f454c46) {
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
  const cwd = join(work, "source", plan.source);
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
  };
  const log = buildLog(onLog);
  const executor = new LocalExecutor();
  for (const [index, { argv }] of plan.commands.entries()) {
    signal.throwIfAborted();
    const [name, ...args] = argv;
    const command = await executable(name!, cwd, env.PATH);
    const expanded =
      plan.system === "custom"
        ? args
        : args.map((arg) => (arg === "@BUILD@" ? build : arg === "@OUTPUT@" ? output : arg));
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
): Promise<BuiltProject> {
  verifyProjectRoot(root);
  signal.throwIfAborted();
  const plan = validatePlan(input);
  const selected = selectProjectSources(sources);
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
      await execute(plan, work, active, onLog);

      const output = join(work, "output");
      const available = new Set(await tree(output, active));
      const outputs = plan.outputs.length ? [...plan.outputs].sort() : [...available];
      if (!outputs.length) throw Error("The build produced no files in JETANVIL_OUTPUT_DIR.");
      for (const path of outputs) {
        if (!available.has(path)) throw Error("Missing declared build output: " + path);
        if (path.split("/").some((part) => part.startsWith(".")))
          throw Error("Hidden build output. List the files to publish in build.outputs.");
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
      for (const path of outputs) {
        const target = plan.directory + "/" + path;
        const input = await copy(output, path, join(release, target), active, architectures);
        generated.push(input);
        artifacts.push(manifest(input, target));
      }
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
        sources: destinations.map((path) => ({ source: path, path })),
        artifacts: structuredClone(artifacts),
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
