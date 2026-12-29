import { digest, fields } from "./jobs.ts";
import { destination, type ProjectTarget } from "./project.ts";
import { validateProcessRequest, type RemoteProcessRequest } from "./process.ts";

export const serviceMethods = [
  "service.status",
  "service.install",
  "service.control",
  "service.logs",
] as const;
export type ServiceMethod = (typeof serviceMethods)[number];
const actions = ["start", "stop", "restart", "enable", "disable", "linger", "remove"] as const;
const states = [
  "unavailable",
  "absent",
  "inactive",
  "activating",
  "active",
  "deactivating",
  "failed",
] as const;

type RestartPolicy = "no" | "on-failure";
export type ServiceStatus = ProjectTarget & {
  available: boolean;
  linger: boolean | null;
  unit: string;
  revision: string | null;
  releaseId: string | null;
  lockDigest: string | null;
  state: (typeof states)[number];
  enabled: boolean;
  restart: RestartPolicy;
  pid: number | null;
  restarts: number;
  startedAt: number | null;
};

/** A null expected revision means create only. The Runner resolves the Python
 * environment from the selected release. */
export type ServiceInstall = ProjectTarget & {
  expected: string | null;
  releaseId: string;
  runtime: NonNullable<RemoteProcessRequest["runtime"]>;
  restart: RestartPolicy;
};
export type ServiceSelection = ProjectTarget & { expected: string };
export type ServiceControl = ServiceSelection & { action: (typeof actions)[number] };
export type ServiceLogs = ProjectTarget & { revision: string; lines: string[]; truncated: boolean };

const targetKeys = ["projectId", "environment", "directory"];
const policy = (value: unknown): value is RestartPolicy => value === "no" || value === "on-failure";
const positive = (n: unknown, max: number): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= max;

export function serviceTarget(input: ProjectTarget) {
  if (!fields(input, targetKeys)) throw Error("Invalid service target.");
  return destination(input);
}

export function serviceInstall(input: ServiceInstall): ServiceInstall {
  if (
    !fields(input, [...targetKeys, "expected", "releaseId", "runtime", "restart"]) ||
    (input.expected !== null && !digest(input.expected)) ||
    !policy(input.restart)
  )
    throw Error("Invalid service installation request.");
  const target = destination(input);
  // Apply exactly the same entry, argv, environment and byte limits as a normal launch.
  const { runtime, releaseId } = validateProcessRequest({
    ...target,
    releaseId: input.releaseId,
    runtime: input.runtime,
    mode: "run",
    cols: 80,
    rows: 24,
  });
  return { ...target, expected: input.expected, releaseId, runtime: runtime!, restart: input.restart };
}

export function serviceSelection(input: ServiceSelection): ServiceSelection {
  if (!fields(input, [...targetKeys, "expected"]) || !digest(input.expected))
    throw Error("Invalid service selection. Refresh the service status.");
  return { ...destination(input), expected: input.expected };
}

export function serviceControl(input: ServiceControl): ServiceControl {
  if (!fields(input, [...targetKeys, "expected", "action"]) || !actions.includes(input.action))
    throw Error("Invalid service action.");
  const { action, ...selection } = input;
  return { ...serviceSelection(selection), action };
}

function sameTarget(request: ProjectTarget, value: Record<string, unknown>) {
  return (
    request.projectId === value.projectId &&
    request.environment === value.environment &&
    request.directory === value.directory
  );
}

export function serviceStatusResult(
  request: ProjectTarget | ServiceInstall | ServiceControl,
  value: unknown,
): ServiceStatus {
  const invalid = () => Error("Unexpected SSH Runner service status response.");
  if (
    !fields(value, [
      ...targetKeys,
      "available",
      "linger",
      "unit",
      "revision",
      "releaseId",
      "lockDigest",
      "state",
      "enabled",
      "restart",
      "pid",
      "restarts",
      "startedAt",
    ]) ||
    !sameTarget(request, value)
  )
    throw invalid();
  const { projectId, environment, directory } = request;
  const {
    available,
    linger,
    unit,
    revision,
    releaseId,
    lockDigest,
    enabled,
    restart,
    pid,
    restarts,
    startedAt,
  } = value;
  const state = states.find((s) => s === value.state);
  if (
    !state ||
    typeof available !== "boolean" ||
    available !== (state !== "unavailable") ||
    (linger !== null && typeof linger !== "boolean") ||
    unit !== "jetanvil-" + projectId + "-" + environment + ".service" ||
    (revision !== null && !digest(revision)) ||
    (releaseId !== null && !digest(releaseId)) ||
    (lockDigest !== null && !digest(lockDigest)) ||
    typeof enabled !== "boolean" ||
    !policy(restart) ||
    (pid !== null && !positive(pid, 4_194_304)) ||
    (restarts !== 0 && !positive(restarts, Number.MAX_SAFE_INTEGER)) ||
    (startedAt !== null && !positive(startedAt, 8_640_000_000_000_000))
  )
    throw invalid();

  if (state === "absent" || state === "unavailable") {
    if (revision || releaseId || lockDigest || enabled || pid || restarts || startedAt) throw invalid();
  } else if (!revision || !releaseId) throw invalid();

  if (
    "runtime" in request &&
    (!revision ||
      revision === request.expected ||
      (request.expected === null && enabled) ||
      request.releaseId !== releaseId ||
      restart !== request.restart)
  )
    throw invalid();
  if ("action" in request) {
    if (request.action === "remove" ? state !== "absent" : revision !== request.expected) throw invalid();
    if (request.action === "linger" && linger !== true) throw invalid();
    if ((request.action === "enable" && !enabled) || (request.action === "disable" && enabled))
      throw invalid();
  }
  return {
    projectId,
    environment,
    directory,
    available,
    linger,
    unit,
    revision,
    releaseId,
    lockDigest,
    state,
    enabled,
    restart,
    pid,
    restarts,
    startedAt,
  };
}

export function serviceLogsResult(request: ServiceSelection, value: unknown): ServiceLogs {
  const invalid = () => Error("Unexpected SSH Runner service logs response.");
  if (
    !fields(value, [...targetKeys, "revision", "lines", "truncated"]) ||
    !sameTarget(request, value) ||
    value.revision !== request.expected ||
    typeof value.truncated !== "boolean" ||
    !Array.isArray(value.lines) ||
    value.lines.length > 100
  )
    throw invalid();
  const lines: string[] = [];
  for (const line of value.lines) {
    if (typeof line !== "string" || line.length > 1024 || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(line))
      throw invalid();
    lines.push(line);
  }
  const { projectId, environment, directory, expected } = request;
  return { projectId, environment, directory, revision: expected, lines, truncated: value.truncated };
}
