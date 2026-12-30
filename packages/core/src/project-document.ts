/** Editable project documents can be incomplete. Only an eligible projection reaches the v1 resolver. */
import { createHash } from "node:crypto";
import {
  validateProjectV2Structure,
  type EnvironmentPatchV2,
  type NamedEnvironmentV2,
  type ProjectV1,
  type ProjectV2,
} from "@jetanvil/contracts";
import { managedRosVariable, projectBuildPlan, rosDistributionName } from "./build.ts";
import { freeze, readonlyIndex } from "./immutable.ts";
import { expandProjectV1, parseProject, selectEnvironment, type ProjectEnvironment } from "./project.ts";
import { taskNames } from "./task-graph.ts";
import { webApps } from "./web.ts";
import { readYaml, ProjectConfigError } from "./yaml.ts";

export interface ExpandedEnvironment {
  name: string;
  settings: EnvironmentPatchV2;
  lineage: readonly string[];
  origins: Readonly<Record<string, string>>;
  /** Missing metadata or an unsupported backend never means zero dependencies. */
  pending: readonly string[];
  resolverInput?: ProjectEnvironment;
}
export interface ProjectDocument {
  version: 1 | 2;
  id?: string;
  name: string;
  source: ProjectV1 | ProjectV2;
  defaultEnvironment: string;
  environments: ReadonlyMap<string, ExpandedEnvironment>;
}

type Layer = Pick<ExpandedEnvironment, "lineage" | "origins" | "settings">;
type Fail = (path: string, message: string, code?: string) => never;
type Dict = Record<string, unknown>;
const record = (x: unknown): x is Dict => x !== null && typeof x === "object" && !Array.isArray(x);

function merge(base: Layer, patch: EnvironmentPatchV2, pointer: string, name?: string): Layer {
  const origins = { ...base.origins };
  function apply(before: Dict, extra: Dict, path: string): Dict {
    const next = { ...before };
    for (const [key, value] of Object.entries(extra)) {
      const field = path + "/" + key;
      if (record(value)) {
        const prev = before[key];
        next[key] = apply(record(prev) ? prev : {}, value, field);
      } else {
        next[key] = value;
        origins[field] = pointer + field;
      }
    }
    return next;
  }
  return {
    settings: apply(base.settings as Dict, patch as Dict, ""),
    origins,
    lineage: name ? [...base.lineage, name] : [],
  };
}

function expand(config: ProjectV2, fail: Fail) {
  const root: Layer = { settings: {}, origins: {}, lineage: [] };
  const layers = new Map<string, Layer>();
  if (!("environments" in config)) {
    const { version, project, adapters, interfaces, environment = "default", ...settings } = config;
    layers.set(environment, merge(root, settings, "", environment));
    return { layers, defaultEnvironment: environment };
  }
  const entries = new Map(Object.entries(config.environments));
  const names = [...entries.keys()].sort();
  const selected = config.defaultEnvironment ?? (names.length === 1 ? names[0] : undefined);
  if (!selected || !entries.has(selected))
    return fail("/defaultEnvironment", "Choose an existing default environment", "default-environment");
  const defaults = merge(root, config.defaults ?? {}, "/defaults");
  let budget = 100_000;
  function count(value: unknown): number {
    return (
      1 +
      (record(value) || Array.isArray(value)
        ? Object.values(value).reduce<number>((n, v) => n + count(v), 0)
        : 0)
    );
  }
  for (const name of names) {
    const chain = new Set<string>();
    let cursor: string | undefined = name;
    let previous = name;
    while (cursor && !layers.has(cursor)) {
      const path = "/environments/" + previous + "/extends";
      const entry: NamedEnvironmentV2 | undefined = entries.get(cursor);
      if (!entry) return fail(path, "Unknown parent " + cursor, "unknown-parent");
      if (chain.has(cursor)) return fail(path, "Circular environment inheritance", "inheritance-cycle");
      chain.add(cursor);
      previous = cursor;
      cursor = entry.extends;
    }
    let base = cursor ? layers.get(cursor)! : defaults;
    for (const id of [...chain].reverse()) {
      const { extends: parent, ...settings } = entries.get(id)!;
      const path = "/environments/" + id;
      base = merge(base, settings, path, id);
      budget -= base.lineage.length + count(base.settings);
      if (budget < 0) return fail(path, "Too many inherited entries", "expansion-limit");
      layers.set(id, base);
    }
  }
  return { layers, defaultEnvironment: selected };
}

function checkTasks(settings: EnvironmentPatchV2, fail: Fail) {
  const tasks = new Map(Object.entries(settings.tasks ?? {}));
  const done = new Set<string>();
  for (const name of tasks.keys()) {
    const pending = [{ name, edge: 0 }],
      visiting = new Set([name]);
    while (pending.length) {
      const top = pending.at(-1)!;
      const dep = tasks.get(top.name)?.dependsOn?.[top.edge++];
      if (!dep || done.has(top.name)) {
        done.add(top.name);
        visiting.delete(top.name);
        pending.pop();
        continue;
      }
      const path = "/tasks/" + top.name + "/dependsOn";
      if (!tasks.has(dep) && !taskNames.some((id) => id === dep))
        fail(path, "Unknown prerequisite " + dep, "unknown-task");
      if (visiting.has(dep)) fail(path, "Circular task dependency", "task-cycle");
      if (tasks.get(dep)?.enabled === false && tasks.get(top.name)?.enabled !== false)
        fail(path, "Disabled prerequisite " + dep, "disabled-task");
      if (!done.has(dep)) {
        pending.push({ name: dep, edge: 0 });
        visiting.add(dep);
      }
    }
  }
}

function assess(config: ProjectV2, name: string, layer: Layer, report: Fail): ExpandedEnvironment {
  const { build } = layer.settings;
  const adapterSource = config.adapters?.ros2?.sourceDirectory;
  const inheritSource = build?.system === "colcon" && build.source === undefined;
  const settings = inheritSource
    ? { ...layer.settings, build: { ...build, source: adapterSource ?? "src" } }
    : layer.settings;
  const origins =
    inheritSource && adapterSource !== undefined
      ? { ...layer.origins, "/build/source": "/adapters/ros2/sourceDirectory" }
      : layer.origins;
  const path = "environments" in config ? "/environments/" + name : "";
  const origin = (field: string) => origins[field] ?? path + field;
  const fail: Fail = (field, msg, code) => report(origin(field), msg, code);
  checkTasks(settings, fail);
  // Validate both hosts after inheritance, before any connection or build approval.
  try {
    webApps(settings);
    projectBuildPlan(settings);
  } catch (error) {
    const issue = error instanceof ProjectConfigError && error.issues[0];
    if (!issue) throw error;
    fail(issue.path, issue.message, issue.code);
  }
  const { target, capabilities, inference, models, isolation, deployment } = settings;
  const { runtime } = settings;
  if (runtime?.ros2 || runtime?.type === "ros2" || build?.system === "colcon") {
    if (target?.rosDistribution && !rosDistributionName.test(target.rosDistribution))
      fail("/target/rosDistribution", "Invalid ROS 2 distribution name.");
    if (runtime?.ros2?.provider && isolation?.ros2?.mode === "system")
      fail("/runtime/ros2/provider", "A ROS 2 provider requires an overlay. Change isolation.ros2.mode.");
    for (const key of Object.keys(runtime?.env ?? {})) {
      if (managedRosVariable.test(key))
        fail("/runtime/env/" + key, "JetAnvil manages this variable in the ROS 2 runtime.");
    }
  }
  const strategy = isolation?.strategy;
  if (target?.mode && strategy && strategy !== "auto" && strategy !== target.mode)
    fail("/isolation/strategy", "Isolation strategy conflicts with target mode");
  const container =
    target?.mode === "container" || strategy === "container" || deployment?.mode === "container";
  if (
    container &&
    (strategy === "native" || target?.mode === "native" || isolation?.container?.policy === "disabled")
  )
    fail("/deployment/mode", "Container mode conflicts with native-only settings");
  if (deployment?.directory?.startsWith("/") && deployment.mode !== "direct")
    fail("/deployment/directory", "Only a direct deployment may specify an absolute directory");
  for (const group of deployment?.groups ?? []) {
    if (!Object.hasOwn(settings.files?.groups ?? {}, group))
      fail("/deployment/groups", "Unknown file group " + group);
  }
  for (const [id, resource] of Object.entries(models ?? {})) {
    if (!resource.path) fail("/models/" + id + "/path", "A named model requires a path");
  }
  const model = inference?.model ? models?.[inference.model] : undefined;
  if (inference?.model && !model) fail("/inference/model", "Unknown model " + inference.model);
  if (inference?.engine === "build" && !model) fail("/inference/model", "Choose a model to build an engine");
  const planned = !!inference || Object.values(capabilities ?? {}).some((items) => items.length);
  const pending: string[] = [];
  if (!target?.hardware || !target.jetpack || !target.l4t) pending.push("Target required");
  // Registry packages are for arm64 Jetson devices. Ordinary projects also deploy to x86 SSH hosts.
  if ((planned && target?.architecture === "amd64") || container)
    pending.push("Unsupported execution target");
  if (
    inference &&
    (!inference.engine ||
      (inference.backend ?? "tensorrt") !== "tensorrt" ||
      (inference.engine === "build" &&
        ((model?.format && model.format !== "onnx") || !model?.path?.toLowerCase().endsWith(".onnx"))))
  )
    pending.push("Unsupported inference configuration");
  if (!planned) pending.push("No registry capabilities");
  let resolverInput: ProjectEnvironment | undefined;
  if (!pending.length) {
    // Project only the subset understood by the established capability planner.
    const { model: ref, ...options } = inference ?? {};
    const { os, osVersion, rosDistribution, ...platform } = target!;
    const projection = {
      version: 1,
      project: { name: config.project.name },
      environment: name,
      target: platform,
      capabilities,
      ...(inference ? { inference: options } : {}),
      ...(model && inference?.engine === "build" ? { model } : {}),
    };
    try {
      const parsed = selectEnvironment(parseProject(JSON.stringify(projection)));
      const mapOrigin = (p: string) => origin(p.startsWith("/model/") ? "/models/" + ref + p.slice(6) : p);
      resolverInput = {
        ...parsed,
        lineage: layer.lineage,
        origins,
        needOrigins: Object.fromEntries(
          Object.entries(parsed.needOrigins).map(([k, paths]) => [k, paths.map(mapOrigin)]),
        ),
      };
    } catch (error) {
      if (!(error instanceof ProjectConfigError)) throw error;
      const issue = error.issues[0]!;
      fail(issue.path, issue.message, issue.code);
    }
  }
  if (Object.values(settings.dependencies ?? {}).some((xs) => xs.length))
    pending.push("Package evidence required");
  if (config.interfaces?.requires && Object.keys(config.interfaces.requires).length)
    pending.push("Interface binding required");
  return { ...layer, settings, origins, name, pending, resolverInput };
}

/** Explicit upgrade proposal. The caller owns UUID allocation and user confirmation. */
export function upgradeProjectV1(input: ProjectV1, id: string): ProjectV2 {
  const source = structuredClone(input);
  const adapt = ({
    model,
    ...fields
  }: NonNullable<Extract<ProjectV1, { environments: unknown }>["defaults"]>): EnvironmentPatchV2 => {
    return { ...fields, ...(model ? { models: { primary: model } } : {}) };
  };
  const project = { ...source.project, id };
  let draft: ProjectV2;
  if ("environments" in source) {
    draft = {
      version: 2,
      project,
      ...(source.defaultEnvironment ? { defaultEnvironment: source.defaultEnvironment } : {}),
      ...(source.defaults ? { defaults: adapt(source.defaults) } : {}),
      environments: Object.fromEntries(
        Object.entries(source.environments).map(([name, patch]) => [name, adapt(patch)]),
      ),
    };
  } else {
    const { version, project: _, environment, ...patch } = source;
    draft = { version: 2, project, ...(environment ? { environment } : {}), ...adapt(patch) };
  }
  const v1 = parseProject(JSON.stringify(input));
  for (const [name, entry] of v1.environments) {
    if (entry.inference && entry.model) {
      const patch = "environments" in draft ? draft.environments[name]! : draft;
      patch.inference = { ...patch.inference, model: "primary" };
    }
  }
  parseProjectV2(JSON.stringify(draft));
  return draft;
}

export function parseProjectV2(text: string): ProjectDocument {
  const { value, locate } = readYaml(text);
  const checked = validateProjectV2Structure(value);
  if (!checked.ok)
    throw new ProjectConfigError(
      checked.issues.map((issue) => ({ ...issue, code: "schema", ...locate(issue.path) })),
    );
  const fail: Fail = (path, message, code = "invalid-project") => {
    throw new ProjectConfigError([{ path, message, code, ...locate(path) }]);
  };
  const source = checked.value;
  const { layers, defaultEnvironment } = expand(source, fail);
  const entries = [...layers.keys()].sort().map((name) => {
    const result = assess(source, name, layers.get(name)!, fail);
    freeze(result);
    return [name, result] as const;
  });
  freeze(source);
  return Object.freeze({
    version: 2,
    id: source.project.id,
    name: source.project.name,
    source,
    defaultEnvironment,
    environments: readonlyIndex(entries),
  });
}

/** Both generations share a read-only editing/inspection view. A legacy project has no persistent UUID. */
export function parseProjectDocument(text: string): ProjectDocument {
  const { value } = readYaml(text);
  if (record(value) && value.version === 2) return parseProjectV2(text);
  const original = parseProject(text);
  const source = value as ProjectV1;
  freeze(source);
  const { layers } = expandProjectV1(source, (code, path, message) => {
    throw new ProjectConfigError([{ code, path, message }]);
  });
  const entries = [...original.environments].map(([name, resolverInput]) => {
    const { model, inference } = resolverInput;
    const settings: EnvironmentPatchV2 = {
      target: layers.get(name)!.patch.target,
      capabilities: layers.get(name)!.patch.capabilities,
      ...(model ? { models: { primary: model } } : {}),
      ...(inference ? { inference: { ...inference, ...(model ? { model: "primary" } : {}) } } : {}),
    };
    const entry = {
      name,
      settings,
      lineage: resolverInput.lineage,
      origins: resolverInput.origins,
      pending: [],
      resolverInput,
    };
    freeze(entry);
    return [name, entry] as const;
  });
  return Object.freeze({
    version: 1,
    name: original.name,
    source,
    defaultEnvironment: original.defaultEnvironment,
    environments: readonlyIndex(entries),
  });
}

/** A rename or different local clone does not change the approved v2 device namespace. */
export function environmentKey(
  project: ProjectDocument,
  deviceId: string,
  name = project.defaultEnvironment,
): string {
  if (!project.id || !project.environments.has(name) || !deviceId.trim())
    throw new Error("Expected persistent project, device and environment identity");
  return createHash("sha256")
    .update(JSON.stringify(["jetanvil/env/v2", project.id, deviceId, name]))
    .digest("hex");
}
