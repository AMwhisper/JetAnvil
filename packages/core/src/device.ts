import { matchesInstalledProfile } from "./orin-runtime.ts";
import { validProbe, type JetsonProbe } from "./jetson.ts";
import type { PackageInfo } from "./debian.ts";
import type { Need, Registry, Target } from "./registry.ts";
import { canonicalL4T } from "./jetpack-version.ts";

/** A fully configured package. Absence of a file observation means unmeasured. */
export type InstalledPackage = PackageInfo & {
  packageSha256?: string;
  files?: readonly { path: string; present: boolean; sha256?: string }[];
};

export type Device = {
  jetson?: JetsonProbe;
  source: "simulated" | "observed";
  target: Target;
  memoryMiB?: number;
  freeBytes?: number;
  inventory: "complete" | "partial";
  installed: readonly InstalledPackage[];
  /** Caller assessment for this model, precision and target, never inferred from a DEB. */
  engine?: "compatible" | "incompatible" | "missing" | "unknown";
};

export type Environment = {
  name: string;
  target: Target;
  minMemoryMiB?: number;
  needs: readonly Need[];
  requireExistingEngine?: boolean;
};

export type Diagnostic = {
  code:
    | "target"
    | "memory"
    | "inventory"
    | "engine"
    | "bsp"
    | "request"
    | "provider"
    | "file"
    | "ambiguous"
    | "pinned"
    | "conflict"
    | "dependency"
    | "storage"
    | "limit"
    | "facts";
  message: string;
  relationId?: string;
};

export function matchDevice(registry: Registry, env: Environment, device: Device): Diagnostic[] {
  const measured = matchesInstalledProfile(device);
  const issues: Diagnostic[] = measured
    ? []
    : registry.matchTarget(device.target).map((message) => ({ code: "target", message }));
  for (const key of ["releaseRef", "platformRef", "hardwareRef", "architecture", "mode"] as const) {
    if (env.target[key] !== device.target[key]) {
      issues.push({
        code: "target",
        message: `${key}: expected ${env.target[key]}, found ${device.target[key]}`,
      });
    }
  }
  if (device.target.architecture !== "arm64" || device.target.mode !== "native") {
    issues.push({ code: "target", message: "This resolver supports native ARM64 Debian environments only" });
  }
  if (
    env.minMemoryMiB !== undefined &&
    (!Number.isSafeInteger(env.minMemoryMiB) ||
      env.minMemoryMiB <= 0 ||
      device.memoryMiB === undefined ||
      !Number.isSafeInteger(device.memoryMiB) ||
      device.memoryMiB < env.minMemoryMiB)
  ) {
    issues.push({
      code: "memory",
      message: `Required ${env.minMemoryMiB} MiB, reported ${device.memoryMiB ?? "unknown"}`,
    });
  }
  if (device.freeBytes !== undefined && (!Number.isSafeInteger(device.freeBytes) || device.freeBytes < 0)) {
    issues.push({ code: "storage", message: "Invalid free disk space" });
  }
  if (env.requireExistingEngine && device.engine !== "compatible") {
    issues.push({
      code: "engine",
      message: `A compatible engine is required, state: ${device.engine ?? "unknown"}`,
    });
  }
  if (
    !env.needs.length ||
    env.needs.some(
      (n) => !n.capability || !["run", "build", "deploy", "verify"].includes(n.phase) || n.precision === "",
    )
  ) {
    issues.push({ code: "request", message: "Provide at least one valid capability and phase" });
  }
  if (device.inventory !== "complete" || !["simulated", "observed"].includes(device.source)) {
    issues.push({ code: "inventory", message: "Need a complete package inventory with an explicit source" });
  }
  const seen = new Set<string>();
  for (const pkg of device.installed) {
    const files = pkg.files ?? [];
    const known = pkg.packageSha256 && registry.packages.get("deb:sha256:" + pkg.packageSha256);
    if (
      !pkg.packageName ||
      !pkg.packageVersion ||
      seen.has(pkg.packageName) ||
      (known &&
        (known.packageName !== pkg.packageName ||
          known.architecture !== pkg.architecture ||
          known.packageVersion !== pkg.packageVersion)) ||
      ![device.target.architecture, "all"].includes(pkg.architecture) ||
      (pkg.packageSha256 !== undefined && !/^[a-f0-9]{64}$/.test(pkg.packageSha256)) ||
      new Set(files.map((f) => f.path)).size !== files.length ||
      files.some(
        (f) =>
          !f.path.startsWith("/") ||
          typeof f.present !== "boolean" ||
          (f.sha256 !== undefined && (!f.present || !/^[a-f0-9]{64}$/.test(f.sha256))),
      )
    ) {
      issues.push({ code: "inventory", message: `Invalid or duplicate installed entry: ${pkg.packageName}` });
    }
    seen.add(pkg.packageName);
  }
  const platform = measured
    ? { kind: "l4t", version: device.target.platformRef.split(":").at(-1) }
    : registry.platforms.get(device.target.platformRef);
  const core = device.installed.find((pkg) => pkg.packageName === "nvidia-l4t-core");
  if (
    platform?.kind === "l4t" &&
    ((device.source === "observed" && !core) ||
      (core && canonicalL4T(core.packageVersion.split("-")[0]!) !== platform.version))
  ) {
    issues.push({
      code: "bsp",
      message: `Expected L4T ${platform.version}, nvidia-l4t-core: ${core?.packageVersion ?? "missing"}`,
    });
  }
  return issues;
}

function object(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

export function isInstalledPackage(pkg: unknown): pkg is InstalledPackage {
  return (
    object(pkg) &&
    typeof pkg.packageName === "string" &&
    typeof pkg.packageVersion === "string" &&
    typeof pkg.architecture === "string" &&
    (pkg.packageSha256 === undefined || typeof pkg.packageSha256 === "string") &&
    (pkg.multiArch === undefined ||
      (typeof pkg.multiArch === "string" && ["same", "foreign", "allowed", "no"].includes(pkg.multiArch))) &&
    (pkg.debProvides === undefined || typeof pkg.debProvides === "string") &&
    (pkg.files === undefined ||
      (Array.isArray(pkg.files) &&
        pkg.files.every(
          (f) =>
            object(f) &&
            typeof f.path === "string" &&
            typeof f.present === "boolean" &&
            (f.sha256 === undefined || typeof f.sha256 === "string"),
        )))
  );
}

/** Check decoded inventory before passing it to the typed solver. Semantic checks use matchDevice. */
export function parseDevice(input: unknown): Device {
  if (
    !object(input) ||
    !object(input.target) ||
    typeof input.target.releaseRef !== "string" ||
    typeof input.target.hardwareRef !== "string" ||
    typeof input.target.platformRef !== "string" ||
    typeof input.target.architecture !== "string" ||
    (input.target.mode !== "container" && input.target.mode !== "native") ||
    (input.source !== "simulated" && input.source !== "observed") ||
    (input.inventory !== "complete" && input.inventory !== "partial") ||
    (input.jetson !== undefined &&
      (input.source !== "observed" || input.target.architecture !== "arm64" || !validProbe(input.jetson))) ||
    !Array.isArray(input.installed) ||
    !input.installed.every(isInstalledPackage) ||
    (input.memoryMiB !== undefined && !Number.isSafeInteger(input.memoryMiB)) ||
    (input.freeBytes !== undefined && !Number.isSafeInteger(input.freeBytes)) ||
    (input.engine !== undefined &&
      (typeof input.engine !== "string" ||
        !["compatible", "unknown", "incompatible", "missing"].includes(input.engine)))
  ) {
    throw new TypeError(
      "Invalid device inventory. Expected target, source, inventory and installed packages",
    );
  }
  return input as Device;
}
