/** Offline worker service. Read only bundled resources, never workspace paths. */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  Registry,
  Resolver,
  assessObservation,
  parseObservation,
  explain,
  parseDevice,
  parseLifecycleInputs,
  parseProject,
  planLifecycle,
  readYaml,
  selectEnvironment,
  type LifecycleContext,
  type ProjectEnvironment,
} from "@jetanvil/core";
import { snapshotId } from "../../../examples/yolov8-tensorrt/project.ts";
import { scenarios, simulate } from "../../../examples/yolov8-tensorrt/scenarios.ts";
import { digest, fixture } from "../../../examples/yolov8-tensorrt/fixtures.ts";
import type { DeviceReport, Field, Preview, PreviewRequest } from "./protocol.ts";

const resources = {
  "registry-v2-jetpack-6.2.1.json": "f68a3ca88cdaa1e55a709be45645ae94b07a87d7d547aee9d7e8195798747c92",
  "debian-facts.json": "9b8a9ff08abb077a62d2dcae326d489fd439fb5815e891e085e2440e00d6a5a7",
};

function pinned(directory: string, name: keyof typeof resources): unknown {
  const bytes = readFileSync(join(directory, name));
  if (createHash("sha256").update(bytes).digest("hex") !== resources[name]) {
    throw new Error("SHA-256 mismatch for bundled " + name);
  }
  return JSON.parse(bytes.toString("utf8"));
}

/** Origins point into this exact text, including unsaved editor changes. */
function fields(yaml: string, entry: ProjectEnvironment): Field[] {
  const { value, locate } = readYaml(yaml);
  const result: Field[] = [];
  for (const [path, origin] of Object.entries(entry.origins)) {
    // Project keys and environment IDs cannot contain JSON Pointer separators.
    const raw = origin
      .slice(1)
      .split("/")
      .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], value);
    result.push({
      path,
      value: typeof raw === "string" ? raw : JSON.stringify(raw),
      origin,
      ...locate(origin),
    });
  }
  // Values provided implicitly by Core have no source line to jump to.
  const { target } = entry.environment;
  const implicit: Record<string, unknown> = {
    "/target/channel": target.releaseRef.split(":").at(-1),
    "/target/architecture": target.architecture,
    "/target/mode": target.mode,
    "/model/format": entry.model?.format,
    "/inference/backend": entry.inference?.backend,
    "/inference/plugins": entry.inference?.plugins,
  };
  for (const [path, raw] of Object.entries(implicit)) {
    if (raw !== undefined && !entry.origins[path]) result.push({ path, value: String(raw) });
  }
  return result;
}

export class PreviewService {
  readonly #directory: string;
  #registry?: Registry;
  #bundled?: Resolver;
  #imported?: { digest: string; resolver: Resolver };

  constructor(directory: string) {
    this.#directory = directory;
  }

  #resolver(facts?: unknown): Resolver {
    const registry = (this.#registry ??= new Registry(
      pinned(this.#directory, "registry-v2-jetpack-6.2.1.json"),
      snapshotId,
    ));
    // Imported rankings describe one caller's package versions. Never replace
    // the bundled resolver with an imported one, even on the same snapshot.
    if (facts !== undefined) {
      const digest = createHash("sha256").update(JSON.stringify(facts)).digest("hex");
      if (this.#imported?.digest !== digest)
        this.#imported = { digest, resolver: new Resolver(registry, facts) };
      return this.#imported.resolver;
    }
    return (this.#bundled ??= new Resolver(registry, pinned(this.#directory, "debian-facts.json")));
  }

  preview({ yaml, environment, tasks, binding }: PreviewRequest): Preview {
    const project = parseProject(yaml);
    const entry = selectEnvironment(project, environment);
    let context: LifecycleContext | undefined;
    let report: DeviceReport | undefined;
    if (binding.kind === "runner") {
      const observation = parseObservation(binding.observation, binding.deviceId);
      const resolver = this.#resolver(binding.deviceId === "local" ? binding.facts : undefined);
      // Comments (including the repo-relative schema directive) are irrelevant.
      // Changed project data cannot inherit the sample's simulated Engine.
      const bundled =
        binding.deviceId === "orin-sample" &&
        isDeepStrictEqual(
          readYaml(yaml).value,
          readYaml(readFileSync(join(this.#directory, "jetanvil.yaml"), "utf8")).value,
        );
      const assessment = assessObservation(this.#registry!, resolver, project, observation, bundled);
      report = assessment.report;
      context = {
        resolver,
        device: assessment.device,
        inputs: {
          deviceId: observation.deviceId,
          ...(bundled
            ? {
                modelSha256: digest(fixture("model")),
                applicationSha256: digest(fixture("application")),
                ...(entry.inference?.engine === "existing"
                  ? { engineSha256: digest(fixture("engine")) }
                  : {}),
              }
            : {}),
        },
      };
    } else if (tasks.some((task) => task !== "configure")) {
      if (binding.kind === "simulation") {
        if (!scenarios.includes(binding.scenario)) throw new Error("Unknown simulation scenario");
        context = simulate(this.#resolver(), project, entry, binding.scenario);
      } else if (binding.kind === "imported") {
        const device = parseDevice(binding.device);
        const inputs = binding.inputs === undefined ? undefined : parseLifecycleInputs(binding.inputs);
        context = { resolver: this.#resolver(binding.facts), device, inputs };
      } else {
        throw new Error("Choose a simulation or import a device inventory first.");
      }
    }
    // Supplying the expanded graph as explicit targets would over-resolve Prepare.
    const plan = planLifecycle(project, { environment, tasks }, context);
    const resolution = plan.resolution;
    const explanations = resolution?.ok
      ? Object.fromEntries(
          [...resolution.install, ...resolution.reuse].map(({ packageName }) => [
            packageName,
            explain(resolution, packageName)!,
          ]),
        )
      : {};
    const preview: Preview = { plan, explanations, fields: fields(yaml, entry), lineage: entry.lineage };
    if (binding.kind === "runner" && binding.sshHost && context && entry.inference) {
      // A release can only be checked before its Engine has been loaded.
      // Resolve the runtime closure separately, leaving the original device
      // observation and the task preview (including blocked steps) untouched.
      const runtime = context.resolver.resolve(
        {
          ...entry.environment,
          needs: entry.environment.needs.filter((n) => n.phase === "deploy" || n.phase === "run"),
          requireExistingEngine: false,
        },
        context.device,
      );
      if (runtime.ok) preview.runtimePlan = runtime;
    }
    if (report) preview.report = report;
    if (context) {
      preview.device = {
        source: context.device.source,
        engine: context.device.engine,
        deviceId: context.inputs?.deviceId,
      };
    }
    return preview;
  }
}
