import { isDeepStrictEqual } from "node:util";
import type { ServiceHealthCheck } from "@jetanvil/core";
import { digest, fields } from "./jobs.ts";
import { destination, type ProjectTarget } from "./project.ts";
import {
  validateProcessRequest,
  validateRosRuntime,
  type RemoteProcessRequest,
  type RosRuntime,
} from "./process.ts";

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
export type ServiceOrchestration = {
  dependsOn: ProjectTarget[];
  health: ServiceHealthCheck;
};
const healthStates = ["stopped", "waiting", "starting", "healthy", "degraded", "unhealthy"] as const;
export type ServiceHealth = {
  state: (typeof healthStates)[number];
  failures: number;
  checkedAt: number | null;
};
const diagnosticCodes = [
  "ready",
  "recovered",
  "dependency",
  "startup-timeout",
  "process-exit",
  "process-unavailable",
  "tcp-connect",
  "http-connect",
  "http-timeout",
  "http-status",
  "http-invalid",
  "http-too-large",
  "json-invalid",
  "json-field",
  "json-mismatch",
  "heartbeat-missing",
  "heartbeat-stale",
  "launch-failed",
] as const;
export type ServiceDiagnostic = {
  id: string;
  at: number;
  state: Exclude<ServiceHealth["state"], "stopped">;
  code: (typeof diagnosticCodes)[number];
  failures: number;
  httpStatus?: number;
  exitCode?: number;
  dependency?: number;
};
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
  orchestration?: ServiceOrchestration;
  health?: ServiceHealth;
  diagnostics?: ServiceDiagnostic[];
  ros2?: RosRuntime;
};

/** A null expected revision means create only. The Runner resolves the Python
 * environment from the selected release. */
export type ServiceInstall = ProjectTarget & {
  expected: string | null;
  releaseId: string;
  runtime: NonNullable<RemoteProcessRequest["runtime"]>;
  ros2?: RosRuntime;
  restart: RestartPolicy;
  orchestration?: ServiceOrchestration;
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

const probeFields = {
  process: [],
  tcp: ["port"],
  http: ["port", "path", "jsonField", "expected"],
  heartbeat: ["maxAgeSeconds"],
} satisfies Record<ServiceHealthCheck["type"], string[]>;

/** The Core expands YAML defaults. Requests and observations must include every setting explicitly. */
function readProbe(value: unknown): ServiceHealthCheck | undefined {
  const type = value && typeof value === "object" && "type" in value ? value.type : undefined;
  if (type !== "process" && type !== "tcp" && type !== "http" && type !== "heartbeat") return;
  if (!fields(value, ["type", "intervalSeconds", "timeoutSeconds", "retries", ...probeFields[type]])) return;
  const { intervalSeconds, timeoutSeconds, retries, port, path, jsonField, expected, maxAgeSeconds } = value;
  if (!positive(intervalSeconds, 30) || !positive(timeoutSeconds, 120) || !positive(retries, 10)) return;
  const common: ServiceHealthCheck = { type, intervalSeconds, timeoutSeconds, retries };
  if (type === "process") return common;
  if (type === "heartbeat") return positive(maxAgeSeconds, 300) ? { ...common, maxAgeSeconds } : undefined;
  if (!positive(port, 65535)) return;
  if (type === "tcp") return { ...common, port };
  if (
    typeof path !== "string" ||
    path.length > 96 ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) ||
    typeof jsonField !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(jsonField) ||
    typeof expected !== "string" ||
    !/^[A-Za-z0-9_-]{1,32}$/.test(expected)
  )
    return;
  return { ...common, port, path, jsonField, expected };
}

/** Copy only validated targets and probe settings. Device addresses, commands and aliases stay off the wire. */
function readOrchestration(target: ProjectTarget, value: unknown): ServiceOrchestration | undefined {
  if (
    !fields(value, ["dependsOn", "health"]) ||
    !Array.isArray(value.dependsOn) ||
    value.dependsOn.length > 16
  )
    return;
  const health = readProbe(value.health);
  if (!health) return;
  const dependsOn: ProjectTarget[] = [];
  // A unit is unique by project UUID and environment, regardless of its deployment directory.
  const seen = new Set([target.projectId + "/" + target.environment]);
  for (const item of value.dependsOn) {
    let dependency: ProjectTarget;
    try {
      dependency = serviceTarget(item);
    } catch {
      return;
    }
    const key = dependency.projectId + "/" + dependency.environment;
    if (seen.has(key)) return;
    seen.add(key);
    dependsOn.push(dependency);
  }
  return { dependsOn, health };
}

function readHealth(value: unknown): ServiceHealth | undefined {
  if (!fields(value, ["state", "failures", "checkedAt"])) return;
  const state = healthStates.find((s) => s === value.state);
  const { failures, checkedAt } = value;
  if (
    !state ||
    (failures !== 0 && !positive(failures, 1_000_000)) ||
    (checkedAt !== null && !positive(checkedAt, 8_640_000_000_000_000))
  )
    return;
  return { state, failures, checkedAt };
}

const httpResponses = [
  "http-status",
  "http-invalid",
  "http-too-large",
  "json-invalid",
  "json-field",
  "json-mismatch",
];

/** Retain device order across clock corrections. Never forward arbitrary probe or application text. */
function readDiagnostics(policy: ServiceOrchestration, value: unknown): ServiceDiagnostic[] | undefined {
  if (!Array.isArray(value) || value.length > 16) return;
  const result: ServiceDiagnostic[] = [];
  const ids = new Set<string>();
  const { type } = policy.health;
  for (const item of value) {
    if (!fields(item, ["id", "at", "state", "code", "failures", "httpStatus", "exitCode", "dependency"]))
      return;
    const { id, at, failures, httpStatus, exitCode, dependency } = item;
    const state = healthStates.find((s) => s === item.state);
    const code = diagnosticCodes.find((c) => c === item.code);
    if (
      typeof id !== "string" ||
      !/^[0-9a-f]{16}$/.test(id) ||
      ids.has(id) ||
      !positive(at, 8_640_000_000_000_000) ||
      !state ||
      state === "stopped" ||
      (failures !== 0 && !positive(failures, 1_000_000)) ||
      !code ||
      (code === "tcp-connect" && type !== "tcp") ||
      ((code.startsWith("http-") || code.startsWith("json-")) && type !== "http") ||
      (code.startsWith("heartbeat-") && type !== "heartbeat")
    )
      return;
    ids.add(id);
    const event: ServiceDiagnostic = { id, at, state, code, failures };
    if ("httpStatus" in item) {
      if (!httpResponses.includes(code) || !positive(httpStatus, 599) || httpStatus < 100) return;
      event.httpStatus = httpStatus;
    }
    if ("exitCode" in item) {
      if (
        code !== "process-exit" ||
        typeof exitCode !== "number" ||
        !Number.isInteger(exitCode) ||
        Math.abs(exitCode) > 255
      )
        return;
      event.exitCode = exitCode;
    }
    if ("dependency" in item) {
      if (
        code !== "dependency" ||
        typeof dependency !== "number" ||
        !Number.isInteger(dependency) ||
        dependency < 0 ||
        dependency >= policy.dependsOn.length
      )
        return;
      event.dependency = dependency;
    }
    result.push(event);
  }
  return result;
}

export function serviceInstall(input: ServiceInstall): ServiceInstall {
  if (
    !fields(input, [...targetKeys, "expected", "releaseId", "runtime", "restart", "orchestration", "ros2"]) ||
    (input.expected !== null && !digest(input.expected)) ||
    !policy(input.restart)
  )
    throw Error("Invalid service installation request.");
  const target = destination(input);
  // Apply exactly the same entry, argv, environment and byte limits as a normal launch.
  const { runtime, releaseId, ros2 } = validateProcessRequest({
    ...target,
    releaseId: input.releaseId,
    runtime: input.runtime,
    ...("ros2" in input && { ros2: input.ros2 }),
    mode: "run",
    cols: 80,
    rows: 24,
  });
  const request: ServiceInstall = {
    ...target,
    expected: input.expected,
    releaseId,
    runtime: runtime!,
    ...(ros2 && { ros2 }),
    restart: input.restart,
  };
  if (Object.hasOwn(input, "orchestration")) {
    const orchestration = readOrchestration(target, input.orchestration);
    if (!orchestration) throw Error("Invalid service orchestration request.");
    if (
      orchestration.health.type === "heartbeat" &&
      Object.hasOwn(request.runtime.env, "JETANVIL_HEARTBEAT_FD")
    )
      throw Error("JETANVIL_HEARTBEAT_FD is reserved for the heartbeat supervisor.");
    request.orchestration = orchestration;
  }
  return request;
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
      "orchestration",
      "health",
      "diagnostics",
      "ros2",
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

  let ros2: RosRuntime | undefined;
  if (Object.hasOwn(value, "ros2")) {
    if (!revision) throw invalid();
    try {
      ros2 = validateRosRuntime(value.ros2, request);
    } catch {
      throw invalid();
    }
  }
  let managed: { orchestration: ServiceOrchestration; health: ServiceHealth } | undefined;
  if (Object.hasOwn(value, "orchestration") || Object.hasOwn(value, "health")) {
    const orchestration = readOrchestration(request, value.orchestration);
    const health = readHealth(value.health);
    if (!revision || !orchestration || !health) throw invalid();
    managed = { orchestration, health };
  }
  let diagnostics: ServiceDiagnostic[] | undefined;
  if (Object.hasOwn(value, "diagnostics")) {
    if (!managed) throw invalid();
    diagnostics = readDiagnostics(managed.orchestration, value.diagnostics);
    if (!diagnostics) throw invalid();
  }

  if (
    "runtime" in request &&
    (!revision ||
      revision === request.expected ||
      (request.expected === null && enabled) ||
      request.releaseId !== releaseId ||
      !isDeepStrictEqual(request.ros2, ros2) ||
      !isDeepStrictEqual(request.orchestration, managed?.orchestration) ||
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
    ...managed,
    ...(ros2 && { ros2 }),
    ...(diagnostics && { diagnostics }),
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
