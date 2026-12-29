import type { BuildOptions, EnvironmentPatchV2 } from "@jetanvil/contracts";
import { ProjectConfigError } from "./yaml.ts";

/** Declarative local commands. The executor owns the private work and output directories. */
export type ProjectBuildPlan = {
  system: "python" | "cmake" | "custom";
  location: "local";
  source: string;
  directory: string;
  profile: string;
  options?: BuildOptions["options"];
  commands: { argv: string[] }[];
  outputs: string[];
  env: Record<string, string>;
  timeoutSeconds: number;
};

const buildKeys = new Set([
  "system",
  "location",
  "source",
  "directory",
  "profile",
  "env",
  "command",
  "outputs",
  "options",
  "timeoutSeconds",
]);
const reserved = new Set(["__proto__", "prototype", "constructor"]);
const cmakeManaged = new Set([
  "CMAKE_BUILD_TYPE",
  "CMAKE_SOURCE_DIR",
  "CMAKE_BINARY_DIR",
  "CMAKE_INSTALL_PREFIX",
  "CMAKE_STAGING_PREFIX",
]);
const record = (v: unknown) =>
  v !== null && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const value = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 4096 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(v);

function invalid(field: string, message: string): never {
  const path = field ? "/build/" + field : "/build";
  throw new ProjectConfigError([{ code: "invalid-build", path, message }]);
}

function path(field: string, input: string) {
  const parts = value(input) ? input.split("/") : [];
  if (
    !parts.length ||
    parts.length > 64 ||
    input.length > 1024 ||
    input.startsWith("~") ||
    /[:\\*?[\]{}]/.test(input) ||
    parts.some((p) => !p || p.startsWith(".") || p.trim() !== p || Buffer.byteLength(p) > 255)
  )
    invalid(field, "Use a relative file or folder name without hidden components, traversal or globs.");
}

function publishedFiles(directory: string, paths: string[]) {
  if (!Array.isArray(paths) || paths.length > 1024)
    invalid("outputs", "Specify up to 1024 files in build.outputs.");
  const files = new Set(paths);
  for (const file of paths) {
    path("outputs", file);
    path("outputs", directory + "/" + file);
    // A file cannot also be a parent directory, regardless of the declaration order.
    for (let i = file.indexOf("/"); i >= 0; i = file.indexOf("/", i + 1))
      if (files.has(file.slice(0, i)))
        invalid("outputs", "Overlapping file and directory paths in build.outputs.");
  }
  if (files.size !== paths.length) invalid("outputs", "Duplicate file in build.outputs.");
  return [...files];
}

function environment(env: Record<string, string>) {
  if (!record(env) || Object.keys(env).length > 128)
    invalid("env", "Specify up to 128 environment variables in build.env.");
  for (const [name, content] of Object.entries(env)) {
    if (name.startsWith("JETANVIL_")) invalid("env", "JETANVIL_* variables are reserved in build.env.");
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(name) || reserved.has(name))
      invalid("env", "Invalid variable name in build.env.");
    if (!value(content)) invalid("env/" + name, "Invalid variable value in build.env.");
  }
  return { ...env };
}

function definitions(options: NonNullable<BuildOptions["options"]>) {
  if (!record(options) || Object.keys(options).length > 128)
    invalid("options", "Specify up to 128 CMake definitions in build.options.");
  return Object.keys(options)
    .sort()
    .map((name) => {
      const item = options[name];
      if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/.test(name) || reserved.has(name))
        invalid("options", "Invalid CMake definition name in build.options.");
      if (cmakeManaged.has(name))
        invalid("options/" + name, "JetAnvil manages " + name + ". Remove it from build.options.");
      if (typeof item === "boolean") return "-D" + name + "=" + (item ? "ON" : "OFF");
      if (
        typeof item === "number"
          ? !Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item))
          : !value(item)
      )
        invalid("options/" + name, "Invalid CMake definition value in build.options.");
      return "-D" + name + "=" + item;
    });
}

function customCommand(command: BuildOptions["command"]) {
  if (!Array.isArray(command) || !command.length || command.length > 128 || !Array.from(command).every(value))
    invalid("command", "A custom build requires build.command as an array of 1 to 128 arguments.");
  const exe = command[0];
  const parts = exe.replace(/^(?:\.\/|\/)/, "").split("/");
  if (
    exe.trim() !== exe ||
    exe.startsWith("-") ||
    exe.includes("\\") ||
    (!exe.includes("/") && /\s/.test(exe)) ||
    parts.some((p) => !p || p === "." || p === "..")
  )
    invalid("command", "Use an executable name or path as the first build.command argument.");
  return [...command];
}

/** Plan one expanded environment. Unsupported backends stay readable in Project v2. */
export function projectBuildPlan(settings: EnvironmentPatchV2): ProjectBuildPlan | undefined {
  const build = settings.build;
  if (build === undefined) return;
  if (!record(build) || Object.keys(build).some((key) => !buildKeys.has(key)))
    invalid("", "Invalid or unknown build configuration.");
  const {
    system,
    location = "local",
    source = ".",
    directory = "artifacts",
    profile = "Release",
    timeoutSeconds = 600,
    outputs = [],
    options = {},
    env = {},
    command,
  } = build;
  if (system === "none" || !Object.keys(build).length) return;
  if (system === "colcon")
    invalid("system", "Colcon builds are not supported yet. Choose a local custom build.");
  if (location !== "local")
    invalid("location", "Target builds are not supported yet. Set build.location to local.");
  if (system !== "python" && system !== "cmake" && system !== "custom")
    invalid("system", "Choose a supported build.system.");
  if (source !== ".") path("source", source);
  path("directory", directory);
  if (typeof profile !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,63}$/.test(profile))
    invalid("profile", "Invalid build.profile. Use a configuration name such as Release or Debug.");
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600)
    invalid("timeoutSeconds", "Set build.timeoutSeconds to an integer from 1 to 3600.");

  const files = publishedFiles(directory, outputs);
  const flags = definitions(options);
  if (system !== "custom" && command !== undefined)
    invalid("command", "Only custom builds accept build.command.");
  if (system !== "cmake" && flags.length)
    invalid("options/" + Object.keys(options)[0], "Only CMake builds accept build.options.");
  if (system === "custom" && !files.length)
    invalid("outputs", "A custom build requires at least one file in build.outputs.");
  const plan = {
    system,
    location,
    source,
    directory,
    profile,
    outputs: files,
    env: environment(env),
    timeoutSeconds,
  } as const;

  // Placeholders occupy entire arguments in generated commands only. Custom arguments stay literal.
  if (system === "custom") return { ...plan, commands: [{ argv: customCommand(command) }] };
  if (system === "python")
    return {
      ...plan,
      commands: [
        {
          argv: [
            "python3",
            "-m",
            "pip",
            "wheel",
            "--no-deps",
            "--no-build-isolation",
            "--no-index",
            "--disable-pip-version-check",
            "--wheel-dir",
            "@OUTPUT@",
            ".",
          ],
        },
      ],
    };
  return {
    ...plan,
    options: { ...options },
    commands: [
      { argv: ["cmake", "-S", ".", "-B", "@BUILD@", "-DCMAKE_BUILD_TYPE=" + profile, ...flags] },
      { argv: ["cmake", "--build", "@BUILD@", "--config", profile, "--parallel", "2"] },
      { argv: ["cmake", "--install", "@BUILD@", "--config", profile, "--prefix", "@OUTPUT@"] },
    ],
  };
}
