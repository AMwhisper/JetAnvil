import {
  validateProcessRequest,
  type RemoteProcessRequest,
  type VerifiedRelease,
  type ProjectPlan,
  type PythonEnvironmentSpec,
} from "@jetanvil/controller";
import type { ProjectDelivery } from "./project-delivery.ts";
import type { ProcessView, ProjectProcessView } from "./protocol.ts";

/** Resolve only declarative release-relative entries. Webview messages contain no argv, PID or command. */
export function processRequest(delivery: ProjectDelivery, mode: ProcessView["mode"]): RemoteProcessRequest {
  const { release, settings } = delivery;
  if (delivery.view.blocked) throw Error(delivery.view.blocked);
  if (!release?.current || !release.previous) throw Error("Preview changes to verify the active release.");
  const python = mode === "shell" || settings.runtime?.type === "python" ? delivery.python : undefined;
  if (python?.blocked) throw Error(python.blocked);
  if (
    release.binding &&
    (release.binding.kind === "locked" ? release.binding.lockDigest : undefined) !==
      delivery.python?.versions?.current?.digest
  )
    throw Error("Python lock changed. Preview changes and deploy the selected version first.");
  if (
    release.binding?.kind === "locked" &&
    release.binding.pythonEnvironment.source !== delivery.python?.spec?.source
  )
    throw Error("Package source changed. Preview changes to verify the selected environment.");
  if (python?.view.status === "changed")
    throw Error("Review the changed Python environment in Device Explorer.");
  return buildRequest(settings, release, release.previous, mode, python?.spec);
}

/** Use the remote release for files and pins only. Never run a command from a history record. */
export function deployedProcessRequest(delivery: ProjectDelivery, release: VerifiedRelease, service = false) {
  const { settings, view } = delivery;
  if (view.blocked) throw Error(view.blocked);
  if (
    release.current !== release.releaseId ||
    delivery.key !== release.projectId + "/" + release.environment ||
    release.directory !== view.directory
  )
    throw Error("The deployed release changed. Refresh Device Explorer.");
  const { binding } = release;
  if (
    settings.lock?.mode === "frozen" &&
    (binding.kind === "locked" ? binding.lockDigest : undefined) !==
      delivery.python?.versions?.current?.digest
  )
    throw Error("Frozen mode requires the deployed Python lock to match the local lock.");
  const python =
    settings.runtime?.type === "python" && binding.kind === "locked" ? binding.pythonEnvironment : undefined;
  return buildRequest(settings, release, release.releaseId, "run", python, service);
}

function buildRequest(
  settings: ProjectDelivery["settings"],
  release: Pick<ProjectPlan, "projectId" | "environment" | "directory" | "files">,
  releaseId: string,
  mode: ProcessView["mode"],
  pythonEnvironment?: PythonEnvironmentSpec,
  service = false,
): RemoteProcessRequest {
  const { projectId, environment, directory } = release;
  const base = {
    projectId,
    environment,
    directory,
    releaseId,
    mode,
    cols: 100,
    rows: 30,
    ...(pythonEnvironment && { pythonEnvironment }),
  };
  if (mode === "shell") return validateProcessRequest(base);
  const { runtime, debug } = settings;
  if (!runtime?.entry || (runtime.type !== "python" && runtime.type !== "binary"))
    throw Error(
      "Set runtime.type to python or binary and runtime.entry to a deployed file in jetanvil.yaml.",
    );
  if (!service && runtime.restart && runtime.restart !== "never")
    throw Error(
      "Use Device Explorer → Background service for automatic restarts. For a terminal, set runtime.restart to never.",
    );
  if (!service && runtime.terminal === false)
    throw Error(
      "Use Device Explorer → Background service or enable runtime.terminal for an interactive launch.",
    );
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
