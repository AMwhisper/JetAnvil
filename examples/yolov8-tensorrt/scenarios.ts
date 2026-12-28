/** Synthetic inputs for exercising the Core on Ubuntu. No model, binaries or cached results are bundled. */
import { digest, fixture } from "./fixtures.ts";
import {
  buildFingerprint,
  deployFingerprint,
  type Device,
  type LifecycleContext,
  type LifecycleInputs,
  type LifecycleState,
  type Plan,
  type Project,
  type ProjectEnvironment,
  type Resolver,
} from "@jetanvil/core";
import { empty } from "./project.ts";

export const scenarios = ["first", "after-release", "repeat", "model-changed"] as const;
type Scenario = (typeof scenarios)[number];

const deviceId = "simulated-orin-nano-8gb";
const simulated = (id: Parameters<typeof fixture>[0]) => digest(fixture(id));
const modelSha256 = simulated("model");
const engineSha256 = simulated("engine");
const applicationSha256 = simulated("application");

function installed(plan: Plan) {
  return plan.install.map(({ packageName, packageVersion, architecture }) => ({
    packageName,
    packageVersion,
    architecture,
  }));
}

export function simulate(
  resolver: Resolver,
  project: Project,
  entry: ProjectEnvironment,
  scenario: Scenario,
): LifecycleContext {
  const existing = entry.inference?.engine === "existing";
  const device: Device = existing ? { ...empty, engine: "compatible" } : empty;
  const inputs: LifecycleInputs = {
    deviceId,
    modelSha256,
    applicationSha256,
    ...(existing ? { engineSha256 } : {}),
  };
  const first = { resolver, device, inputs };
  if (scenario === "first") return first;

  if (scenario === "after-release") {
    const releases = [...project.environments.values()].filter((e) => e.inference?.engine === "existing");
    if (releases.length !== 1) throw new Error("after-release expects one existing-Engine environment");
    const release = resolver.resolve(releases[0]!.environment, { ...empty, engine: "compatible" });
    if (!release.ok) throw new Error("Cannot simulate prior release: " + release.diagnostics[0]?.message);
    // Only carry forward package coordinates. No implicit deployment receipts across environments.
    return { resolver, device: { ...device, installed: installed(release) }, inputs };
  }

  // Postulate a successful previous deployment on an empty inventory for this exact environment.
  const base = resolver.resolve(entry.environment, device);
  if (!base.ok) return first; // Preserve the actual resolver diagnostics in the preview.
  const previous: LifecycleState = {
    version: 1,
    source: device.source,
    deviceId,
    project: project.name,
    environment: entry.environment.name,
  };
  if (entry.inference?.engine === "build") {
    previous.build = {
      status: "succeeded",
      fingerprint: buildFingerprint(entry, base, modelSha256, deviceId),
      engineSha256,
    };
  }
  if (entry.inference) {
    previous.deploy = {
      status: "succeeded",
      fingerprint: deployFingerprint(entry, base, engineSha256, applicationSha256, deviceId),
    };
  }
  const changed = scenario === "model-changed";
  return {
    resolver,
    device: { ...device, installed: installed(base), engine: changed ? "incompatible" : "compatible" },
    inputs: {
      ...inputs,
      modelSha256: changed ? simulated("model-v2") : modelSha256,
      engineSha256,
      deployed: { engineSha256, applicationSha256 },
      previous,
    },
  };
}
