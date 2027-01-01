import { needsPackages } from "@jetanvil/core";
import {
  validateProcessRequest,
  type SSHConnection,
  type RemoteProcessRequest,
  type VerifiedRelease,
  type ProjectPlan,
  type PythonEnvironmentSpec,
} from "@jetanvil/controller";
import type { ProjectDelivery } from "./project-delivery.ts";
import type { ProcessView, ProjectProcessView } from "./protocol.ts";

/** What a start of the current files uses. Native programs have no use for an environment. A Python node only
 * starts with one that was made for nodes, so a project with an older lock or environment goes on as before. */
export function programPython({ settings, python, ros, nodes }: ProjectDelivery) {
  if (settings.runtime?.type === "python") return python;
  return ros?.program && nodes?.includes(ros.program) ? python : undefined;
}

/** What lets a node see the packages of its project, when it starts without them. */
export function unseenPackages(delivery: ProjectDelivery) {
  const { python, ros, build } = delivery;
  const script = ros?.program ? build?.scripts.includes(ros.program) : false;
  if (!script || !python?.spec || !needsPackages(python.view.requirements) || programPython(delivery)) return;
  return python.lockInput?.mode === "ros2"
    ? "To use them, choose Check for updates in Compare Projects → Environment."
    : "To use them, set isolation.python.mode to system-site in jetanvil.yaml.";
}

/** Resolve only declarative release-relative entries. Webview messages contain no argv, PID or command. */
export function processRequest(
  delivery: ProjectDelivery,
  mode: ProcessView["mode"] | "native",
  shellPrompt?: RemoteProcessRequest["shellPrompt"],
  args?: readonly string[],
  /** The user starts a ROS 2 node with the system Python although it could have its packages. */
  without = false,
): RemoteProcessRequest {
  const { release, settings } = delivery;
  if (delivery.view.blocked) throw Error(delivery.view.blocked);
  if (!release?.current || !release.previous) throw Error("Preview changes to verify the active release.");
  const python = mode === "shell" ? delivery.python : without ? undefined : programPython(delivery);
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
    throw Error("Review the changed Python environment in Compare Projects.");
  if (mode === "native") {
    const { runtime, debug } = settings;
    const isPython = runtime?.type === "python";
    if ((!isPython && runtime?.type !== "binary") || debug?.mode === "attach")
      throw Error("VS Code debugging requires a python or binary entry in launch mode.");
    if (debug?.type && !(isPython ? ["python", "debugpy"] : ["cpp", "lldb"]).includes(debug.type))
      throw Error("Check debug.type against runtime.type or omit debug.type for automatic selection.");
    if (Object.keys(runtime?.env ?? {}).some((key) => /^(DEBUGPY|PYDEVD|LLDB)/.test(key)))
      throw Error("Debugger environment overrides are unavailable for native sessions.");
    const map = debug?.sourceMap;
    if (
      map &&
      Object.keys(map).length &&
      (isPython ||
        Object.keys(map).length !== 1 ||
        !map.buildRoot?.startsWith("/") ||
        /[\\\p{Cc}]/u.test(map.buildRoot) ||
        map.buildRoot
          .slice(1)
          .split("/")
          .some((x) => !x || x === "." || x === ".."))
    )
      throw Error(
        "For C++ use debug.sourceMap.buildRoot with the absolute source prefix in the debug symbols.",
      );
  }
  return buildRequest(delivery, release, release.previous, mode, python?.spec, { shellPrompt, args });
}

/** Files that wait for deployment have no release yet. Check their entry and settings before the review,
 * so a start never deploys something it could not run. */
export function waitingProblem(
  delivery: ProjectDelivery,
  mode: ProcessView["mode"] | "native",
  args?: readonly string[],
) {
  const plan = delivery.pending;
  if (!plan || plan.current) return "Preview changes first.";
  const python = programPython(delivery);
  if (python?.blocked) return python.blocked;
  if (python?.view.status === "changed") return "Review the changed Python environment in Compare Projects.";
  try {
    buildRequest(delivery, plan, "0".repeat(64), mode, python?.spec, { args });
  } catch (error) {
    return (error as Error).message;
  }
}

/** Check the same command and selected paths before the candidate has a release ID. */
export function checkSetupEntry(delivery: ProjectDelivery, plan: ProjectPlan, args: readonly string[]) {
  if (plan.binding?.kind !== "locked") throw Error("Review the Python environment binding.");
  buildRequest(delivery, plan, "0".repeat(64), "run", plan.binding.pythonEnvironment, { args });
}

/** Use the remote release for files and pins only. Never run a command from a history record. */
export function deployedProcessRequest(
  delivery: ProjectDelivery,
  release: VerifiedRelease,
  service = false,
  args?: readonly string[],
) {
  const { settings, view } = delivery;
  if (view.blocked) throw Error(view.blocked);
  if (
    release.current !== release.releaseId ||
    delivery.key !== release.projectId + "/" + release.environment ||
    release.directory !== view.directory
  )
    throw Error("The deployed release changed. Refresh Compare Projects.");
  const { binding } = release;
  if (
    settings.lock?.mode === "frozen" &&
    (binding.kind === "locked" ? binding.lockDigest : undefined) !==
      delivery.python?.versions?.current?.digest
  )
    throw Error("Frozen mode requires the deployed Python lock to match the local lock.");
  // The release decides. The same name can be a C++ program there and a Python node in the project as it is now.
  const node = !!delivery.ros?.program && !!release.nodes?.includes(delivery.ros.program);
  const python =
    (settings.runtime?.type === "python" || node) && binding.kind === "locked"
      ? binding.pythonEnvironment
      : undefined;
  return buildRequest(delivery, release, release.releaseId, "run", python, { service, args });
}

/** No launch approval here. Service-only binaries can also be deployed for later use. */
export function binaryFileRequest(delivery: ProjectDelivery) {
  const release = delivery.release;
  if (
    !release?.current ||
    !release.previous ||
    !["binary", "ros2"].includes(delivery.settings.runtime?.type ?? "") ||
    programPython(delivery)
  )
    return;
  return buildRequest(delivery, release, release.previous, "run", undefined, { service: true });
}

/** Use the approved runtime and release while the old PTY is still available. */
export async function checkBinary(client: SSHConnection, request: RemoteProcessRequest, signal: AbortSignal) {
  if (request.runtime?.type !== "binary") return;
  const issue = await client.checkLibraries(request, "launch", signal);
  signal.throwIfAborted();
  if (issue) throw Error(issue);
}

function buildRequest(
  delivery: ProjectDelivery,
  release: Pick<ProjectPlan, "projectId" | "environment" | "directory" | "files">,
  releaseId: string,
  mode: ProcessView["mode"] | "native",
  pythonEnvironment?: PythonEnvironmentSpec,
  {
    service,
    shellPrompt,
    args,
  }: {
    service?: boolean;
    shellPrompt?: RemoteProcessRequest["shellPrompt"];
    args?: readonly string[];
  } = {},
): RemoteProcessRequest {
  const { settings } = delivery;
  const ros2 = delivery.ros?.runtime();
  const { projectId, environment, directory } = release;
  const base = {
    projectId,
    environment,
    directory,
    releaseId,
    mode: mode === "native" ? ("run" as const) : mode,
    cols: 100,
    rows: 30,
    ...(pythonEnvironment && { pythonEnvironment }),
    ...(ros2 && { ros2 }),
  };
  if (mode === "shell") return validateProcessRequest({ ...base, ...(shellPrompt && { shellPrompt }) });
  const { runtime, debug } = settings;
  if (!runtime?.entry || (runtime.type !== "python" && runtime.type !== "binary" && runtime.type !== "ros2"))
    throw Error("Set runtime.type to python, binary or ros2 and provide runtime.entry in jetanvil.yaml.");
  if (!service && mode !== "native" && runtime.restart && runtime.restart !== "never")
    throw Error(
      "Use Compare Projects → Service for automatic restarts. For a terminal, set runtime.restart to never.",
    );
  if (!service && mode !== "native" && runtime.terminal === false)
    throw Error("Use Compare Projects → Service or enable runtime.terminal for an interactive launch.");
  if (
    mode === "debug" &&
    (runtime.type !== "python" ||
      debug?.terminal === false ||
      debug?.mode === "attach" ||
      (debug?.type && !["python", "pdb"].includes(debug.type)))
  )
    throw Error("Debug requires a Python entry with interactive pdb launch enabled.");
  // Resolve ROS nodes inside this verified release, without querying the device shell or PATH.
  let entry = runtime.entry;
  if (runtime.type === "ros2") {
    if (!ros2?.overlay || !/^[a-zA-Z][a-zA-Z0-9_-]*\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(entry))
      throw Error("Use a colcon overlay and set runtime.entry to package/executable.");
    const pkg = entry.split("/")[0]!;
    if (
      !release.files.some(
        (f) => f.path === ros2.overlay + "/share/ament_index/resource_index/packages/" + pkg,
      )
    )
      throw Error("The ROS 2 package is missing from the deployed ament index: " + pkg);
    entry = ros2.overlay + "/lib/" + entry;
  }
  const file = release.files.find((f) => f.path === entry);
  if (!file || (runtime.type !== "python" && !file.executable))
    throw Error("Check runtime.entry against the deployed file list and executable permissions.");
  if (runtime.cwd && !release.files.some((f) => f.path.startsWith(runtime.cwd + "/")))
    throw Error("runtime.cwd must be a deployed directory.");
  return validateProcessRequest({
    ...base,
    runtime: {
      // Its Python runs the file directly, so the interpreter in the first line does not matter.
      type: runtime.type !== "ros2" ? runtime.type : pythonEnvironment ? "python" : "binary",
      entry,
      args: [...(args ?? runtime.args ?? [])],
      env: runtime.env ?? {},
      ...(runtime.cwd && { cwd: runtime.cwd }),
    },
  });
}

export function processControls(delivery: ProjectDelivery, reason?: string): ProjectProcessView {
  const runtime = delivery.settings.runtime;
  const check = (mode: ProcessView["mode"] | "native") => {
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
    nativeBlocked: check("native"),
    shellBlocked: check("shell"),
    ...(delivery.pending &&
      !delivery.pending.current && {
        waiting: {
          blocked: reason ?? waitingProblem(delivery, "run"),
          debugBlocked: reason ?? waitingProblem(delivery, "debug"),
          nativeBlocked: reason ?? waitingProblem(delivery, "native"),
        },
      }),
  };
}
