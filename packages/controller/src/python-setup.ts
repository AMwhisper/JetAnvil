import {
  fitsTarget,
  normalizeName,
  parseRequirement,
  parseVersion,
  resolvePythonWheels,
  satisfies,
  type PythonIndex,
  type PythonTarget,
  type ResolvedWheel,
} from "@jetanvil/core";
import { isDeepStrictEqual } from "node:util";
import type { DeviceRuntime } from "./device-runtime.ts";
import { fields } from "./jobs.ts";
import {
  validatePythonPackageLock,
  type PythonEnvironmentRequest,
  type PythonPackageLock,
} from "./python-environment.ts";

/** A plan is ephemeral. Only the existing portable lock is recorded with a release. */
export type PythonSetupPlan = {
  request: PythonEnvironmentRequest & { lock: PythonPackageLock };
  target: PythonTarget;
  wheels: ResolvedWheel[];
  imports: string[];
  freeBytes?: number;
  downloadBytes?: number;
  expandedBytes?: number;
};
export type PythonSetupProgress =
  | { phase: "fetch"; index: number; total: number; name: string }
  | {
      phase: "verified";
      index: number;
      total: number;
      name: string;
      bytes: number;
      reused: boolean;
      expandedBytes: number;
      freeBytes: number;
    }
  | { phase: "install"; total: number; expandedBytes: number; imports: string[] };

export function setupImports(names: readonly string[]) {
  const result = [...new Set(names)];
  if (
    result.length > 64 ||
    result.some((n) => typeof n !== "string" || !/^[a-zA-Z_]\w{0,63}(?:\.[a-zA-Z_]\w{0,63}){0,7}$/.test(n))
  )
    throw Error("Invalid Python import checks.");
  return result.sort();
}

export function setupTarget({ python, machine, glibc }: DeviceRuntime): PythonTarget {
  if (
    !/^3\.\d{1,3}\.\d{1,3}$/.test(python) ||
    !/^[a-z0-9_]{1,32}$/.test(machine) ||
    !glibc ||
    !/^\d{1,3}\.\d{1,3}$/.test(glibc)
  )
    throw Error("Cannot identify the Python platform. Use the separate environment steps.");
  const [major, minor] = glibc.split(".").map(Number);
  return { python, machine, glibc: [major!, minor!] };
}

const bytes = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const unexpected = () => Error("Unexpected SSH Runner wheel information.");

function offlineFiles(response: unknown, target: PythonTarget) {
  if (
    !fields(response, ["wheels", "freeBytes", "expandedBytes"]) ||
    !Array.isArray(response.wheels) ||
    response.wheels.length > 512 ||
    !bytes(response.freeBytes) ||
    !bytes(response.expandedBytes)
  )
    throw unexpected();
  const wheels = response.wheels.map((item: unknown): ResolvedWheel => {
    if (!fields(item, ["name", "version", "filename", "url", "sha256", "size"])) throw unexpected();
    const { name, version, filename, url, sha256, size } = item;
    if (
      typeof name !== "string" ||
      typeof version !== "string" ||
      typeof sha256 !== "string" ||
      url !== "" ||
      !bytes(size) ||
      !size ||
      typeof filename !== "string" ||
      filename.length > 255 ||
      !/^[\w.]+-[\w.+!]+-(?:\d\w*-)?[\w.]+-[\w.]+-[\w.]+\.whl$/.test(filename) ||
      normalizeName(filename.split("-")[0]!) !== name ||
      filename.split("-")[1] !== version ||
      !fitsTarget(filename, target)
    )
      throw unexpected();
    return { name, version, sha256, url, filename, size };
  });
  return { wheels, freeBytes: response.freeBytes, expandedBytes: response.expandedBytes };
}

export async function planSetup(
  request: PythonEnvironmentRequest,
  imports: string[],
  runtime: DeviceRuntime,
  index: PythonIndex,
  offline: () => Promise<unknown>,
): Promise<PythonSetupPlan> {
  if (request.mode !== "isolated") throw Error("Set Up and Run needs an isolated Python environment.");
  const target = setupTarget(runtime);
  const platform = "linux-" + target.machine;
  const locked = request.lock;
  if (locked && (locked.pythonVersion !== target.python || locked.platform !== platform))
    throw Error("The lock targets a different Python version or platform. Review the lock first.");
  const files =
    request.source === "wheelhouse"
      ? offlineFiles(await offline(), target)
      : {
          wheels: await resolvePythonWheels({
            index,
            target,
            requirements: request.requirements,
            locked: locked?.packages,
          }),
          freeBytes: runtime.freeBytes,
          expandedBytes: undefined,
        };
  const { wheels } = files;
  const lock = validatePythonPackageLock(
    {
      pythonVersion: target.python,
      platform,
      packages: wheels.map(({ name, version, sha256 }) => ({ name, version, sha256 })),
    },
    request.requirements,
  );
  if (locked && !isDeepStrictEqual(locked, lock))
    throw Error("The selected wheels differ from the saved lock. Review the lock first.");
  for (const line of request.requirements) {
    const need = parseRequirement(line);
    const found = lock.packages.find((w) => w.name === need?.name);
    const version = found && parseVersion(found.version);
    if (!need || !version || !satisfies(version, need.specifiers))
      throw Error("The selected wheels do not satisfy " + line + ".");
  }
  // A wheelhouse is on the device. Its contents still occupy cache and installation space.
  const downloadBytes =
    request.source === "wheelhouse"
      ? 0
      : wheels.every((w) => bytes(w.size))
        ? wheels.reduce((sum, w) => sum + w.size!, 0)
        : undefined;
  const plan = { request: { ...request, lock }, target, imports, ...files, downloadBytes };
  if (Buffer.byteLength(JSON.stringify(plan)) > 480 * 1024)
    throw Error("The wheel plan is too large. Use the separate environment steps.");
  return plan;
}

export function fetchResult(value: unknown, index: number, wheel: ResolvedWheel) {
  if (
    !fields(value, ["index", "reused", "bytes", "expandedBytes", "freeBytes"]) ||
    value.index !== index ||
    typeof value.reused !== "boolean" ||
    !bytes(value.bytes) ||
    !value.bytes ||
    (wheel.size !== undefined && value.bytes !== wheel.size) ||
    !bytes(value.expandedBytes) ||
    !bytes(value.freeBytes)
  )
    throw unexpected();
  return {
    reused: value.reused,
    bytes: value.bytes,
    expandedBytes: value.expandedBytes,
    freeBytes: value.freeBytes,
  };
}

/** The peer may describe the failure of an approved import. Never echo arbitrary remote text. */
export function importFailure(imports: readonly string[], data: unknown): string | undefined {
  if (!fields(data, ["index", "reason"])) return;
  const { index, reason } = data;
  if (typeof index !== "number" || !Number.isSafeInteger(index) || typeof reason !== "string") return;
  const name = imports[index];
  if (!name) return;
  const prefix = "Python import check for " + name + " ";
  if (reason.length <= 104 && /^missing:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(reason))
    return prefix + "needs the Python module " + reason.slice(8) + ".";
  if (reason === "timeout") return prefix + "timed out after 120 seconds.";
  if (reason === "exited") return prefix + "ended before the module finished loading.";
  if (/^[A-Za-z]\w{0,63}(?:Error|Exit)$/.test(reason)) return prefix + "failed with " + reason + ".";
  if (reason.length <= 128 && /^[a-zA-Z0-9_][\w+.-]{0,95}\.so(?:\.\d+)*$/.test(reason))
    return prefix + "needs the shared library " + reason + ".";
}
