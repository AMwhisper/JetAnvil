import { parseObservation, sameJetsonProfile, type DeviceReport } from "@jetanvil/core";
import { basename, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  FileTransport,
  type EngineRequest,
  type SSHConnection,
  type WorkspaceParams,
} from "@jetanvil/controller";
import type { ArtifactRole, ArtifactSource, ArtifactPlan } from "@jetanvil/controller";
import type { ArtifactView, ViewState } from "./protocol.ts";

export type EngineWork = {
  request: EngineRequest;
  local: { target: WorkspaceParams; sources: ArtifactSource[]; profile?: DeviceReport };
};

// Reuse checks the parent's synchronized files. An unrelated local release
// application must never silently replace the one bound to the build receipt.
export async function recheckInputs(
  client: SSHConnection,
  root: string,
  work: EngineWork,
  signal: AbortSignal,
  build = false,
) {
  const { local, request } = work;
  if (local.profile) {
    const host = parseObservation(await client.inspect("local", signal), "local");
    if (!sameJetsonProfile(local.profile, host, build))
      throw Error("Jetson hardware or installed dependencies changed. Inspect the SSH host again.");
  }
  const fresh = await new FileTransport(client, root).preview(local.target, local.sources, signal);
  if (!fresh.current || !isDeepStrictEqual(fresh.files, request.files))
    throw new Error("Artifacts changed. Preview and sync the source files again.");
}

/** Only host-supplied defaults and explicit native picker selections are eligible.
 * The transport re-opens each path relative to its pinned project directory. */
function valid(role: ArtifactRole, path: string) {
  if (
    !path ||
    path.trim() !== path ||
    /[:\\\x00-\x1f\x7f]/.test(path) ||
    path.split("/").some((part) => !part || part.startsWith("."))
  )
    return false;
  return role === "model"
    ? /\.onnx$/i.test(path)
    : role === "engine"
      ? /\.(engine|plan|trt)$/i.test(path)
      : !/\.(onnx|engine|plan|trt|ya?ml)$/i.test(path);
}

export function pickedSource(root: string, file: string, role: ArtifactRole): ArtifactSource {
  const path = relative(root, file);
  if (!valid(role, path))
    throw new Error("Choose a project file of the expected type outside hidden folders.");
  return { role, path };
}

export function artifactSources(state: ViewState): ArtifactSource[] {
  const config = state.preview?.plan.configuration;
  if (!config?.inference) return [];
  const project = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(state.project) ? state.project : "app";
  const app = { role: "application" as const, path: "bin/" + project };
  const model = config.model?.path;
  if (config.inference.engine === "build") {
    if (!model) return [];
    return [{ role: "model", path: model }, app];
  }
  const stem = model ? basename(model).replace(/\.onnx$/i, "") : project;
  return [app, { role: "engine", path: "engines/" + stem + ".engine" }];
}

export function transferBytes(plan: ArtifactPlan, roles = plan.needed) {
  return plan.files.reduce((n, file) => (roles.includes(file.role) ? n + file.size : n), 0);
}

/** Scope overrides to one environment of one open project. A reviewed transfer
 * is shorter-lived: invalidate it on refresh, a new workspace check or selection. */
export class ArtifactSelection {
  private readonly choices = new Map<string, Partial<Record<ArtifactRole, string>>>();
  result: Pick<ArtifactView, "plan" | "progress" | "error"> = {};

  clear(clearChoices = false) {
    this.result = {};
    if (clearChoices) this.choices.clear();
  }

  set(environment: string, source: ArtifactSource) {
    this.clear();
    const choices = this.choices.get(environment) ?? {};
    choices[source.role] = source.path;
    this.choices.set(environment, choices);
  }

  view(state: ViewState, ssh: NonNullable<ViewState["ssh"]>, sample: boolean): ArtifactView | undefined {
    if (
      !ssh.connected ||
      !ssh.canPrepare ||
      ssh.workspace?.state !== "ready" ||
      ssh.workspace.environment !== state.environment ||
      state.dirty ||
      state.loading ||
      state.source.kind !== "runner" ||
      !ssh.host ||
      state.source.sshHost !== ssh.host ||
      (sample && state.source.deviceId !== "orin-sample")
    )
      return;
    const choices = sample ? undefined : this.choices.get(state.environment);
    const sources = artifactSources(state).map(({ role, path }) => ({ role, path: choices?.[role] ?? path }));
    if (!sources.length) return;
    const invalid = sources.find((source) => !valid(source.role, source.path));
    const error = invalid
      ? "Choose a valid project file for " + invalid.role + "."
      : sources[0]!.path === sources[1]!.path
        ? "Choose a different file for each artifact."
        : undefined;
    return { sample, sources, ...(error ? { error } : this.result) };
  }
}
