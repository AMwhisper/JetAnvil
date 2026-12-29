import { isDeepStrictEqual } from "node:util";
import {
  aptConstraintsCompatible,
  isAptPackageName,
  isDebianVersion,
  parseAptConstraints,
} from "@jetanvil/core";
import { digest, fields } from "./jobs.ts";

export type AptMethod = "apt.inspect" | "apt.install";
export type AptRequirement = { name: string; constraints: string[]; allowChanges: boolean };
export type AptRequest = { requirements: AptRequirement[] };
export type AptInstall = AptRequest & { digest: string };
export type AptPlan = {
  status: "ready" | "missing" | "blocked";
  architecture: string;
  digest: string;
  packages: {
    name: string;
    installed?: string;
    candidate?: string;
    status: "installed" | "missing" | "conflict" | "unavailable" | "held";
  }[];
  install: { name: string; version: string }[];
  reason?: string;
};
export type AptApproval = AptRequest & { plan: AptPlan };

function constraint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 130) return false;
  const terms = parseAptConstraints(value);
  return terms?.length === 1 && terms[0] === value;
}

/** Only transmit declarative constraints. Exact install pins come from a fresh
 * simulation on the Runner, never from user-supplied command-line arguments. */
export function aptRequest(
  method: AptMethod,
  input: unknown,
  previous?: AptApproval,
): AptRequest | AptInstall {
  const install = method === "apt.install";
  if (
    !fields(input, install ? ["requirements", "digest"] : ["requirements"]) ||
    !Array.isArray(input.requirements) ||
    !input.requirements.length ||
    input.requirements.length > 128
  )
    throw Error("Expected 1–128 APT requirements.");
  const seen = new Set<string>();
  const requirements: AptRequirement[] = [];
  for (const item of input.requirements) {
    if (
      !fields(item, ["name", "constraints", "allowChanges"]) ||
      !isAptPackageName(item.name) ||
      seen.has(item.name) ||
      typeof item.allowChanges !== "boolean" ||
      !Array.isArray(item.constraints) ||
      item.constraints.length > 32
    )
      throw Error("Invalid or duplicate APT requirement.");
    const constraints = [...item.constraints];
    if (!constraints.every(constraint) || new Set(constraints).size !== constraints.length)
      throw Error("Expected distinct canonical Debian version constraints.");
    seen.add(item.name);
    requirements.push({ name: item.name, constraints, allowChanges: item.allowChanges });
  }
  if (!install) return { requirements };
  if (
    !digest(input.digest) ||
    previous?.plan.status !== "missing" ||
    previous.plan.digest !== input.digest ||
    !isDeepStrictEqual(previous.requirements, requirements)
  )
    throw Error("Review the current APT plan on this SSH connection before installing.");
  const protectedNames = new Set(requirements.filter((item) => !item.allowChanges).map((item) => item.name));
  if (previous.plan.install.some((item) => protectedNames.has(item.name)))
    throw Error("A project does not allow system changes for a missing APT package.");
  return { requirements, digest: input.digest };
}

function invalid(): never {
  throw Error("Invalid SSH Runner APT plan.");
}

function optionalVersion(row: Record<string, unknown>, key: "installed" | "candidate") {
  if (!(key in row)) return;
  const value = row[key];
  if (!isDebianVersion(value)) invalid();
  return value;
}

/** Check coverage, exact pins and the resulting versions independently of the
 * Runner. A successful installation must leave existing direct packages intact. */
export function aptResult(request: AptRequest, input: unknown, previous?: AptApproval): AptPlan {
  if (!fields(input, ["status", "architecture", "digest", "packages", "install", "reason"])) invalid();
  const { status, architecture, packages, install, reason } = input;
  if (
    (status !== "ready" && status !== "missing" && status !== "blocked") ||
    typeof architecture !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,31}$/.test(architecture) ||
    !digest(input.digest) ||
    !Array.isArray(packages) ||
    packages.length !== request.requirements.length ||
    !Array.isArray(install) ||
    install.length > 512 ||
    (status === "missing") !== !!install.length
  )
    invalid();
  if (status === "blocked") {
    // Only short status sentences are public. Never surface repository URLs,
    // paths or control characters from unexpected package-manager output.
    if (
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 512 ||
      !/^[a-zA-Z0-9 ,.'()_:;-]+$/.test(reason)
    )
      invalid();
  } else if ("reason" in input) invalid();
  if (previous && (status !== "ready" || architecture !== previous.plan.architecture)) invalid();

  const pins = new Map<string, string>();
  for (const row of install) {
    if (
      !fields(row, ["name", "version"]) ||
      !isAptPackageName(row.name) ||
      !isDebianVersion(row.version) ||
      pins.has(row.name)
    )
      invalid();
    pins.set(row.name, row.version);
  }
  const expected = new Map(request.requirements.map((item) => [item.name, item.constraints]));
  const reviewed = new Map(
    previous?.plan.packages.map((item) => [item.name, item.installed ?? item.candidate]),
  );
  const rows: AptPlan["packages"] = [];
  let missing = false;
  for (const row of packages) {
    if (!fields(row, ["name", "status", "installed", "candidate"]) || !isAptPackageName(row.name)) invalid();
    const constraints = expected.get(row.name);
    if (!constraints) invalid();
    expected.delete(row.name);
    const { name, status: state } = row;
    const installed = optionalVersion(row, "installed");
    const candidate = optionalVersion(row, "candidate");
    if (state === "installed") {
      if (
        !installed ||
        pins.has(name) ||
        !aptConstraintsCompatible([...constraints, "=" + installed]) ||
        (previous && installed !== reviewed.get(name))
      )
        invalid();
    } else if (state === "missing") {
      if (
        installed ||
        !candidate ||
        !aptConstraintsCompatible([...constraints, "=" + candidate]) ||
        (status === "missing" && pins.get(name) !== candidate)
      )
        invalid();
      missing = true;
    } else if (status !== "blocked" || (state !== "conflict" && state !== "unavailable" && state !== "held"))
      invalid();
    rows.push({ name, status: state, ...(installed && { installed }), ...(candidate && { candidate }) });
  }
  if (expected.size || (status !== "blocked" && (status === "missing") !== missing)) invalid();
  return {
    status,
    architecture,
    digest: input.digest,
    packages: rows,
    install: Array.from(pins, ([name, version]) => ({ name, version })),
    ...(typeof reason === "string" && { reason }),
  };
}
