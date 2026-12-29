import { validateProcessRequest, type RemoteProcessRequest } from "@jetanvil/controller";
import type { ProjectDelivery } from "./project-delivery.ts";
import type { ProcessView, ProjectProcessView } from "./protocol.ts";

/** Resolve only declarative release-relative entries. Webview messages contain no argv, PID or command. */
export function processRequest(delivery: ProjectDelivery, mode: ProcessView["mode"]): RemoteProcessRequest {
  const { release, settings } = delivery;
  if (delivery.view.blocked) throw Error(delivery.view.blocked);
  if (!release?.current || !release.previous) throw Error("Preview changes to verify the active release.");
  const { projectId, environment, directory, previous: releaseId } = release;
  const python = mode === "shell" || settings.runtime?.type === "python" ? delivery.python : undefined;
  if (python?.blocked) throw Error(python.blocked);
  if (python?.view.status === "changed")
    throw Error("Review the changed Python environment in Device Explorer.");
  const base = {
    projectId,
    environment,
    directory,
    releaseId,
    mode,
    cols: 100,
    rows: 30,
    ...(python?.spec && { pythonEnvironment: python.spec }),
  };
  if (mode === "shell") return validateProcessRequest(base);
  const { runtime, debug } = settings;
  if (!runtime?.entry || (runtime.type !== "python" && runtime.type !== "binary"))
    throw Error(
      "Set runtime.type to python or binary and runtime.entry to a deployed file in jetanvil.yaml.",
    );
  if (runtime.restart && runtime.restart !== "never")
    throw Error("Only manual restarts are supported. Set runtime.restart to never.");
  if (runtime.terminal === false) throw Error("This launcher requires runtime.terminal to be enabled.");
  if (
    mode === "debug" &&
    (runtime.type !== "python" ||
      debug?.terminal === false ||
      debug?.mode === "attach" ||
      (debug?.type && !["python", "pdb"].includes(debug.type)))
  )
    throw Error("Debug requires a Python entry with interactive pdb launch enabled.");
  const file = release.files.find((f) => f.path === runtime.entry);
  if (!file || (runtime.type === "binary" && !file.executable))
    throw Error("Check runtime.entry against the deployed file list and executable permissions.");
  if (runtime.cwd && !release.files.some((f) => f.path.startsWith(runtime.cwd + "/")))
    throw Error("runtime.cwd must be a deployed directory.");
  return validateProcessRequest({
    ...base,
    runtime: {
      type: runtime.type,
      entry: runtime.entry,
      args: runtime.args ?? [],
      env: runtime.env ?? {},
      ...(runtime.cwd && { cwd: runtime.cwd }),
    },
  });
}

export function processControls(delivery: ProjectDelivery, reason?: string): ProjectProcessView {
  const runtime = delivery.settings.runtime;
  const check = (mode: ProcessView["mode"]) => {
    if (reason) return reason;
    try {
      processRequest(delivery, mode);
    } catch (error) {
      return (error as Error).message;
    }
  };
  return {
    type: runtime?.type,
    entry: runtime?.entry,
    blocked: check("run"),
    debugBlocked: check("debug"),
    shellBlocked: check("shell"),
  };
}
