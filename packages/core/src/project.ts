/** Expand a JetAnvil project without reading files, consulting a registry or probing a device. */
import {
  validateProjectStructure,
  type EnvironmentPatch,
  type InferencePatch,
  type ModelPatch,
  type NamedEnvironment,
  type ProjectV1,
} from "@jetanvil/contracts";
import type { Environment } from "./device.ts";
import { canonicalL4T } from "./jetpack-version.ts";
import { freeze, readonlyIndex } from "./immutable.ts";
import type { Need, Target } from "./registry.ts";
import { ProjectConfigError, readYaml } from "./yaml.ts";

type Model = ModelPatch & { path: string; format: "onnx" };
type Inference = InferencePatch & { backend: "tensorrt"; engine: "build" | "existing"; plugins: boolean };

export type ProjectEnvironment = {
  environment: Environment;
  model?: Model;
  inference?: Inference;
  /** Named layers in application order, including this environment. */
  lineage: readonly string[];
  /** Effective field -> source JSON Pointer, or a named option. */
  origins: Readonly<Record<string, string>>;
  /** Phase and capability -> declarations contributing to that request. */
  needOrigins: Readonly<Record<string, readonly string[]>>;
};

export type Project = {
  version: 1;
  name: string;
  defaultEnvironment: string;
  environments: ReadonlyMap<string, ProjectEnvironment>;
};

type Layer = {
  patch: EnvironmentPatch;
  origins: Record<string, string>;
  lineage: string[];
};
type Fail = (code: string, path: string, message: string) => never;

const sections = ["target", "model", "inference", "capabilities"] as const;
const phases = ["build", "deploy", "run", "verify"] as const;

// All v1 sections are maps with scalar or array leaves. Replace entire arrays,
// including [], and never replace false with an inherited truthy value.
function overlay(base: Layer, patch: EnvironmentPatch, path: string, name?: string): Layer {
  const fields = { ...base.patch };
  const origins = { ...base.origins };
  for (const section of sections) {
    const values = patch[section];
    if (!values) continue;
    Object.assign(fields, { [section]: { ...fields[section], ...values } });
    for (const key of Object.keys(values)) origins[`/${section}/${key}`] = `${path}/${section}/${key}`;
  }
  return { patch: fields, origins, lineage: name ? [...base.lineage, name] : [] };
}

export function expandProjectV1(config: ProjectV1, fail: Fail) {
  const start: Layer = { patch: {}, origins: {}, lineage: [] };
  const layers = new Map<string, Layer>();
  if (!("environments" in config)) {
    const name = config.environment ?? "default";
    layers.set(name, overlay(start, config, "", name));
    return { layers, defaultEnvironment: name, multi: false };
  }

  const entries = new Map<string, NamedEnvironment>(Object.entries(config.environments));
  const names = [...entries.keys()].sort();
  const selected = config.defaultEnvironment ?? (names.length === 1 ? names[0] : undefined);
  if (!selected || !entries.has(selected)) {
    fail(
      "default-environment",
      "/defaultEnvironment",
      selected
        ? `Unknown default environment ${selected}`
        : "Specify defaultEnvironment when declaring multiple environments",
    );
  }

  const defaults = overlay(start, config.defaults ?? {}, "/defaults");
  // Resolve forward references iteratively. Each parent is expanded exactly once.
  let expandedSize = 0;
  for (const name of names) {
    const pending: string[] = [];
    const visiting = new Set<string>();
    let current: string | undefined = name;
    while (current && !layers.has(current)) {
      const pointer = `/environments/${pending.at(-1)}/extends`;
      if (visiting.has(current)) {
        fail("inheritance-cycle", pointer, `Circular inheritance: ${[...pending, current].join(" -> ")}`);
      }
      const entry = entries.get(current);
      if (!entry) fail("unknown-parent", pointer, `Unknown parent environment ${current}`);
      visiting.add(current);
      pending.push(current);
      current = entry.extends;
    }
    let base = current ? layers.get(current)! : defaults;
    for (const id of pending.reverse()) {
      const path = "/environments/" + id;
      base = overlay(base, entries.get(id)!, path, id);
      // A small YAML document can multiply a large shared list across many children.
      expandedSize +=
        base.lineage.length +
        (base.patch.model?.inputShape?.length ?? 0) +
        phases.reduce((n, phase) => n + (base.patch.capabilities?.[phase]?.length ?? 0), 0);
      if (expandedSize > 100_000) fail("expansion-limit", path, "Too many inherited entries");
      layers.set(id, base);
    }
  }
  return { layers, defaultEnvironment: selected, multi: true };
}

function materialize(
  name: string,
  layer: Layer,
  path: string,
  plugins: boolean | undefined,
  fail: Fail,
): ProjectEnvironment {
  const { patch, origins, lineage } = layer;
  const source = (key: string) => origins[key] ?? path + key;
  function required<T>(value: T | undefined, field: string): T {
    if (value === undefined)
      fail("missing-field", source(field), `${name} requires ${field} after inheritance`);
    return value;
  }
  const t = patch.target;
  const hardware = required(t?.hardware, "/target/hardware");
  const jetpack = required(t?.jetpack, "/target/jetpack");
  const l4t = required(t?.l4t, "/target/l4t");
  const target: Target = {
    releaseRef: `release:nvidia:jetpack:${jetpack}:${t?.channel ?? "ga"}`,
    platformRef: `platform:nvidia:l4t:${canonicalL4T(l4t)}`,
    hardwareRef: `hw:nvidia:${hardware}`,
    architecture: t?.architecture ?? "arm64",
    mode: t?.mode ?? "native",
  };

  let model: Model | undefined;
  if (patch.model) {
    const file = required(patch.model.path, "/model/path");
    if (
      file.trim() !== file ||
      /[:\\\u0000-\u001f]/.test(file) ||
      file.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
      !/\.onnx$/i.test(file)
    ) {
      fail("model-path", source("/model/path"), "Expected a relative project path ending in .onnx");
    }
    model = { ...patch.model, path: file, format: "onnx" };
  }

  let inference: Inference | undefined;
  if (patch.inference) {
    const engine = required(patch.inference.engine, "/inference/engine");
    if (engine === "build" && !model) {
      fail("model-required", source("/inference/engine"), `${name} needs an ONNX model to build an engine`);
    }
    inference = {
      ...patch.inference,
      engine,
      backend: "tensorrt",
      plugins: plugins ?? patch.inference.plugins ?? false,
    };
    if (plugins !== undefined) origins["/inference/plugins"] = "option:plugins";
  }

  // Derive roots only after resolving inheritance. Changing the engine policy
  // therefore cannot retain an automatically inferred build tool from a parent.
  const needs = new Map<string, Need>();
  const needOrigins: Record<string, string[]> = {};
  const precisionOrigins = new Map<string, string>();
  function add(
    phase: Need["phase"],
    capability: string,
    location: string,
    precision?: string,
    precisionPath = location + "/precision",
  ) {
    const key = phase + ":" + capability;
    const previous = needs.get(key);
    if (previous?.precision && precision && previous.precision !== precision) {
      fail(
        "precision-conflict",
        precisionPath,
        `${name} requests ${precision} for ${key}, conflicting with ${previous.precision} at ${precisionOrigins.get(key)}`,
      );
    }
    if (!previous?.precision) needs.set(key, { phase, capability, ...(precision ? { precision } : {}) });
    if (precision && !previous?.precision) precisionOrigins.set(key, precisionPath);
    (needOrigins[key] ??= []).push(location);
    if (precision) needOrigins[key].push(precisionPath);
  }

  for (const phase of phases) {
    const explicit = patch.capabilities?.[phase] ?? [];
    for (const [index, spec] of explicit.entries()) {
      const location = source("/capabilities/" + phase) + "/" + index;
      const { capability, precision } =
        typeof spec === "string" ? { capability: spec, precision: undefined } : spec;
      if (inference?.engine === "existing" && capability === "tensorrt.engine.build") {
        fail(
          "engine-conflict",
          location,
          `${name} requires an existing engine but also requests engine construction`,
        );
      }
      add(phase, capability, location, precision);
    }
    if (!inference) continue;
    const build = phase === "build" && inference.engine === "build";
    if (build) {
      add(
        phase,
        "tensorrt.engine.build",
        source("/inference/engine"),
        inference.precision,
        source("/inference/precision"),
      );
    }
    if (phase === "run")
      add(phase, "tensorrt.runtime", origins["/inference/backend"] ?? source("/inference/engine"));
    if ((build || phase === "run") && inference.plugins) {
      add(phase, "tensorrt.plugins", source("/inference/plugins"));
    }
  }
  if (!needs.size) fail("empty-environment", path, `${name} declares no capabilities or inference workload`);

  const environment: Environment = {
    name,
    target,
    ...(t?.minMemoryMiB !== undefined ? { minMemoryMiB: t.minMemoryMiB } : {}),
    needs: [...needs.values()],
    ...(inference?.engine === "existing" ? { requireExistingEngine: true } : {}),
  };
  const result = { environment, model, inference, lineage, origins, needOrigins };
  freeze(result);
  return result;
}

export function parseProject(text: string, options: { plugins?: boolean } = {}): Project {
  const { value, locate } = readYaml(text);
  const checked = validateProjectStructure(value);
  if (!checked.ok) {
    throw new ProjectConfigError(
      checked.issues.map((issue) => ({ ...issue, code: "schema", ...locate(issue.path) })),
    );
  }
  const fail: Fail = (code, path, message) => {
    throw new ProjectConfigError([{ code, path, message, ...locate(path) }]);
  };
  const { layers, defaultEnvironment, multi } = expandProjectV1(checked.value, fail);
  const environments = readonlyIndex(
    [...layers.keys()]
      .sort()
      .map(
        (name) =>
          [
            name,
            materialize(name, layers.get(name)!, multi ? "/environments/" + name : "", options.plugins, fail),
          ] as const,
      ),
  );
  return Object.freeze({ version: 1, name: checked.value.project.name, defaultEnvironment, environments });
}

export function selectEnvironment(project: Project, name = project.defaultEnvironment): ProjectEnvironment {
  const selected = project.environments.get(name);
  if (!selected) {
    throw new ProjectConfigError([
      {
        code: "unknown-environment",
        path: "/environments",
        message: `Unknown environment ${name}. Available: ${[...project.environments.keys()].join(", ")}`,
      },
    ]);
  }
  return selected;
}
