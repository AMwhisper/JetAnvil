import {
  lifecycleGraph,
  selectEnvironment,
  type Project,
  type ProjectEnvironment,
  type TaskName,
} from "@jetanvil/core";
import type { Binding, Scenario, Source, Tab, ViewState } from "./protocol.ts";

/** One session per selected file. Imported observations must never cross environment boundaries. */
export class Inputs {
  private readonly overrides = new Map<string, Binding>();
  private simulation?: Scenario;
  private runner?: Extract<Binding, { kind: "runner" }>;

  set(environment: string, binding: Binding) {
    // A selected Runner is one read-only host snapshot applied to the
    // whole project. Switching input must never resurface an older device.
    if (binding.kind === "runner") {
      this.overrides.clear();
      this.simulation = undefined;
      this.runner = binding;
      return;
    }
    this.runner = undefined;
    if (binding.kind === "simulation") {
      this.simulation = binding.scenario;
      this.overrides.delete(environment);
    } else {
      this.overrides.set(environment, binding);
    }
  }

  get(environment: string): Binding {
    return (
      this.runner ??
      this.overrides.get(environment) ??
      (this.simulation ? { kind: "simulation", scenario: this.simulation } : { kind: "none" })
    );
  }

  invalidateImports() {
    this.runner = undefined;
    for (const [env, value] of this.overrides)
      if (value.kind === "imported") this.overrides.set(env, { kind: "none" });
  }
}

export function describe(entry: ProjectEnvironment) {
  const {
    environment: { target },
    inference,
  } = entry;
  return [
    target.hardwareRef.replace(/^hw:nvidia:/, ""),
    target.releaseRef.split(":")[3],
    inference && "TensorRT",
    inference?.precision?.toUpperCase(),
    inference && (inference.engine === "build" ? "Build engine" : "Reuse engine"),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The host also checks this gate immediately before starting a local process. */
export function executionHint(state: ViewState, trusted: boolean, example: boolean): string | undefined {
  if (state.execution?.status === "running" || state.execution?.status === "canceling")
    return "A rehearsal is in progress.";
  if (state.loading) return "Wait for the preview to finish.";
  if (state.dirty) return "Save jetanvil.yaml to rehearse this plan.";
  if (state.error || state.issues?.length || !state.preview?.plan.ok)
    return "Resolve the preview issues before starting a rehearsal.";
  if (state.source.kind === "imported")
    return "Imported inventories are preview only. Select a simulation to rehearse.";
  if (state.source.kind === "runner")
    return "Device inspection is read-only. Select a simulation to rehearse.";
  if (state.source.kind !== "simulation") return "Select a simulation to rehearse this plan.";
  if (!trusted && !example) return "Trust this workspace or open the built-in example to rehearse.";
}

export function availableTasks(entry: ProjectEnvironment): TaskName[] {
  return entry.inference
    ? lifecycleGraph(entry.inference.engine).nodes.map((n) => n.id)
    : ["configure", "prepare"];
}

export function initialView(
  project: Project,
  selected: string | undefined,
  inputs: Inputs,
  requested: TaskName[],
  revision: number,
  dirty: boolean,
  tab: Tab,
): ViewState {
  const entry = selectEnvironment(
    project,
    selected && project.environments.has(selected) ? selected : undefined,
  );
  const environment = entry.environment.name;
  const binding = inputs.get(environment);
  const source: Source =
    binding.kind === "imported"
      ? { kind: "imported", label: binding.label }
      : binding.kind === "runner"
        ? {
            kind: "runner",
            deviceId: binding.deviceId,
            ...(binding.sshHost ? { sshHost: binding.sshHost } : {}),
          }
        : binding;
  const available = availableTasks(entry);
  // Changing to a release environment never silently turns a Build into a Deploy.
  const valid =
    requested.length > 0 &&
    requested.every((t) => available.includes(t) && (source.kind !== "none" || t === "configure"));
  return {
    revision,
    tab,
    project: project.name,
    environment,
    source,
    dirty,
    loading: true,
    available,
    requested: valid ? requested : ["configure"],
    environments: [...project.environments.keys()],
    environmentDetails: Object.fromEntries(
      [...project.environments].map(([name, value]) => [name, describe(value)]),
    ),
  };
}
