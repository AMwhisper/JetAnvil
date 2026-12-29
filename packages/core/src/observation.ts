import { validProbe, type JetsonProbe } from "./jetson.ts";
import { installedRelease, matchesInstalledProfile, providerFiles } from "./orin-runtime.ts";
import { isInstalledPackage, type Device, type InstalledPackage } from "./device.ts";
import type { Project } from "./project.ts";
import type { Registry } from "./registry.ts";
import type { Resolver } from "./resolver.ts";
import { canonicalL4T, jetPackVersion } from "./jetpack-version.ts";

export type Observation = {
  jetson?: JetsonProbe;
  deviceId: "local" | "orin-sample";
  capturedAt: string;
  architecture: string;
  mode: "native" | "container";
  model?: string;
  compatible: string[];
  os?: string;
  jetpack?: string;
  l4t?: string;
  memoryMiB?: number;
  freeBytes?: number;
  inventory: Device["inventory"];
  installed: readonly InstalledPackage[];
  warnings: string[];
};
export type ProviderObservation = {
  capability: string;
  providerId: string;
  packageName: string;
  packageVersion?: string;
  expectedVersion?: string;
  observedSha256?: string;
  expectedSha256?: string;
  path: string;
  state:
    | "verified"
    | "missing-package"
    | "missing-file"
    | "unmeasured"
    | "version-mismatch"
    | "digest-mismatch"
    | "unsupported";
};
export type DeviceReport = Omit<Observation, "installed" | "compatible"> & {
  nominalMemoryMiB?: number;
  packageCount: number;
  capabilities: ProviderObservation[];
  environments: {
    name: string;
    matched: boolean;
    /** File staging is possible, but the existing Engine is still unverified. */
    stagingOnly?: boolean;
    diagnostics: string[];
    install?: number;
    reuse?: number;
  }[];
};

const text = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value);
const list = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 256 && value.every(text);
const digest = (value: string) => /^[a-f0-9]{64}$/.test(value);
function coordinate(pkg: unknown): pkg is InstalledPackage {
  return (
    isInstalledPackage(pkg) &&
    /^[a-z0-9][a-z0-9+.-]*$/.test(pkg.packageName) &&
    /^[0-9][A-Za-z0-9.+:~-]*$/.test(pkg.packageVersion) &&
    /^[a-z0-9][a-z0-9-]*$/.test(pkg.architecture) &&
    (pkg.packageSha256 === undefined || digest(pkg.packageSha256)) &&
    (!pkg.files ||
      pkg.files.every(
        (f) =>
          text(f.path) &&
          f.path.startsWith("/") &&
          (f.sha256 === undefined || (f.present && digest(f.sha256))),
      )) &&
    Object.keys(pkg).every((key) =>
      [
        "packageName",
        "packageVersion",
        "architecture",
        "packageSha256",
        "multiArch",
        "debProvides",
        "files",
      ].includes(key),
    )
  );
}

/** The wire format has no target IDs, installed capabilities or Engine claims.
 * Only the host-selected ID determines whether these are simulated observations. */
export function parseObservation(value: unknown, expected: Observation["deviceId"]): Observation {
  const raw = value as Record<string, unknown>;
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    (expected !== "local" && expected !== "orin-sample") ||
    raw.deviceId !== expected ||
    !text(raw.capturedAt) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(raw.capturedAt) ||
    !Number.isFinite(Date.parse(raw.capturedAt)) ||
    new Date(raw.capturedAt).toISOString() !== raw.capturedAt.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z") ||
    !text(raw.architecture) ||
    !/^[a-z0-9][a-z0-9-]*$/.test(raw.architecture) ||
    (raw.mode !== "native" && raw.mode !== "container") ||
    [raw.os, raw.model, raw.jetpack, raw.l4t].some((s) => s !== undefined && !text(s)) ||
    (raw.jetson !== undefined &&
      (expected !== "local" || raw.architecture !== "arm64" || !validProbe(raw.jetson))) ||
    !list(raw.compatible) ||
    !list(raw.warnings) ||
    (raw.inventory !== "complete" && raw.inventory !== "partial") ||
    !Array.isArray(raw.installed) ||
    raw.installed.length > 50000 ||
    !raw.installed.every(coordinate) ||
    [raw.memoryMiB, raw.freeBytes].some(
      (s) => s !== undefined && (typeof s !== "number" || !Number.isSafeInteger(s) || s < 0),
    ) ||
    Object.keys(raw).some(
      (k) =>
        ![
          "deviceId",
          "capturedAt",
          "architecture",
          "mode",
          "model",
          "compatible",
          "jetson",
          "os",
          "jetpack",
          "l4t",
          "memoryMiB",
          "freeBytes",
          "inventory",
          "installed",
          "warnings",
        ].includes(k),
    )
  )
    throw new TypeError("Invalid or unexpected device observation from Runner.");
  return value as Observation;
}

// NVIDIA Jetson Linux r36.4.4 Quick Start, module table. The Orin Nano
// carrier alone does not identify a module (it also accepts Orin NX).
export function orinNanoModule({ model, compatible }: Observation) {
  const ids = new Set(
    compatible.flatMap((part) => [...part.matchAll(/\bp3767-(\d{4})\b/gi)].map((m) => m[1]!)),
  );
  const sku = [...ids][0];
  const nano = /\borin nano\b/i.test(model ?? "");
  if (
    ids.size > 1 ||
    (sku && !["0003", "0004", "0005"].includes(sku)) ||
    /\borin nx\b|\bagx orin\b/i.test(model ?? "") ||
    (!sku && !nano)
  )
    return;
  const nominalMemoryMiB = sku === "0004" ? 4096 : sku ? 8192 : undefined;
  return { hardwareRef: "hw:nvidia:jetson-orin-nano-series", nominalMemoryMiB };
}

export function releaseEvidence(raw: Observation) {
  const installed = (name: string) => raw.installed.find((p) => p.packageName === name)?.packageVersion;
  const corePackage = installed("nvidia-l4t-core");
  const core = corePackage && canonicalL4T(corePackage.split("-")[0]!);
  const l4t = raw.l4t ? canonicalL4T(raw.l4t) : core;
  const metaPackage = installed("nvidia-jetpack");
  const meta = metaPackage && jetPackVersion(metaPackage);
  const explicit = raw.jetpack ? jetPackVersion(raw.jetpack) : meta;
  const conflict = !!(meta && explicit && meta !== explicit);
  const bspConflict = !!(core && l4t && core !== l4t);
  return { core, l4t, meta, explicit, conflict, bspConflict };
}

function capabilities(registry: Registry, device: Device): ProviderObservation[] {
  const installed = new Map(device.installed.map((p) => [p.packageName, p]));
  const rows: ProviderObservation[] = [];
  for (const provider of registry.providers.values()) {
    const artifact = registry.packages.get(provider.artifactRef ?? "");
    if (!artifact || !provider.filePath) continue;
    const path = provider.filePath;
    const { packageName } = artifact;
    const pkg = installed.get(packageName);
    const file = pkg?.files?.find((f) => f.path === path);
    for (const claim of registry.relationsFrom(provider.id)) {
      if (claim.predicate !== "provides" || !("ref" in claim.object)) continue;
      const capability = claim.object.ref;
      const offer = (["build", "run", "deploy", "verify"] as const)
        .flatMap((phase) => registry.query({ capability, phase }, device.target).matches)
        .find((o) => o.provider.id === provider.id);
      const state = !offer
        ? "unsupported"
        : !pkg
          ? device.inventory === "complete"
            ? "missing-package"
            : "unmeasured"
          : pkg.packageVersion !== artifact.packageVersion || pkg.architecture !== artifact.architecture
            ? "version-mismatch"
            : file && !file.present
              ? "missing-file"
              : !file?.sha256
                ? "unmeasured"
                : file.sha256 !== offer.file.sha256
                  ? "digest-mismatch"
                  : "verified";
      rows.push({
        capability,
        providerId: provider.id,
        packageName,
        packageVersion: pkg?.packageVersion,
        expectedVersion: offer?.artifact.packageVersion,
        observedSha256: file?.sha256,
        expectedSha256: offer?.file.sha256,
        path,
        state,
      });
    }
  }
  return rows.sort((a, b) => a.capability.localeCompare(b.capability));
}

/** Refresh only the profile evidence relevant to the selected path. A change
 * in user session or available memory does not invalidate a GPU build. */
export function sameJetsonProfile(report: DeviceReport, fresh: Observation, build: boolean) {
  const { l4t, explicit, conflict, bspConflict, core } = releaseEvidence(fresh);
  const module = orinNanoModule(fresh);
  const tool = fresh.jetson?.tool;
  if (
    !report.jetson ||
    !fresh.jetson ||
    !module ||
    fresh.deviceId !== "local" ||
    fresh.mode !== "native" ||
    fresh.inventory !== "complete" ||
    fresh.architecture !== "arm64" ||
    fresh.model !== report.model ||
    module.nominalMemoryMiB !== report.nominalMemoryMiB ||
    !core ||
    conflict ||
    bspConflict ||
    l4t !== report.l4t ||
    (explicit && explicit !== report.jetpack) ||
    fresh.jetson.ubuntu !== report.jetson.ubuntu ||
    fresh.jetson.kernel !== report.jetson.kernel
  )
    return false;
  if (
    build &&
    (!tool ||
      tool.path !== report.jetson.tool?.path ||
      tool.version !== report.jetson.tool.version ||
      tool.sha256 !== report.jetson.tool.sha256 ||
      tool.precisionMode !== report.jetson.tool.precisionMode)
  )
    return false;
  const files = providerFiles(fresh);
  return files.every(
    (row) =>
      (!build && row.capability !== "cuda.runtime" && row.capability !== "tensorrt.runtime") ||
      row.state === "verified",
  );
}

/** Reuse one inventory for every environment. Report the full-environment
 * resolution separately from any narrower task preview. */
export function assessObservation(
  registry: Registry,
  resolver: Resolver,
  project: Project,
  raw: Observation,
  sampleWorkload = false,
): { device: Device; report: DeviceReport } {
  const { deviceId, capturedAt, architecture, mode, model, os, memoryMiB, freeBytes, inventory, installed } =
    raw;
  const warnings = [...raw.warnings];
  const module = orinNanoModule(raw);
  const { l4t, explicit, conflict, bspConflict } = releaseEvidence(raw);
  const platform = {
    platformRef: l4t ? "platform:nvidia:l4t:" + l4t : "platform:unknown",
    hardwareRef: module?.hardwareRef ?? "hw:unknown",
    architecture,
    mode,
  };
  // JetPack 6.0 GA and DP share a version. Only the platform claim distinguishes them.
  const measured = raw.deviceId === "local" && raw.jetson ? installedRelease(platform) : undefined;
  const releases = (measured ? [measured] : registry.releasesFor(platform)).filter(
    (id) => !explicit || id.split(":")[3] === explicit,
  );
  const releaseRef =
    conflict || bspConflict ? "release:conflict" : releases.length === 1 ? releases[0]! : "release:unknown";
  const jetpack = explicit ?? releaseRef.split(":")[3];
  if (conflict) warnings.push("The installed JetPack package contradicts the reported version.");
  if (!explicit && jetpack)
    warnings.push(
      "JetPack " +
        jetpack +
        " is inferred from the Registry's L4T mapping. The SDK installation is unconfirmed.",
    );
  if (bspConflict) warnings.push("The L4T release file disagrees with nvidia-l4t-core.");
  if (module?.nominalMemoryMiB)
    warnings.push(
      "The memory requirement uses the module's nominal capacity. Linux reports usable memory separately.",
    );
  const simulated = deviceId === "orin-sample";
  const compatible = simulated && sampleWorkload;
  if (compatible) warnings.push("Engine compatibility is assumed for the bundled YOLOv8 sample only.");
  const device: Device = {
    source: simulated ? "simulated" : "observed",
    ...(raw.jetson && { jetson: raw.jetson }),
    target: { ...platform, releaseRef },
    memoryMiB: module?.nominalMemoryMiB ?? memoryMiB,
    freeBytes,
    inventory,
    installed,
    engine: compatible ? "compatible" : "unknown",
  };
  const environments = [...project.environments.values()].map(({ environment }) => {
    const result = resolver.resolve(environment, device);
    const name = environment.name;
    if (result.ok)
      return {
        name,
        matched: true,
        diagnostics: [],
        install: result.install.length,
        reuse: result.reuse.length,
      };
    // Staging an Engine precedes checking it on the target. Test every other
    // requirement, including the dependency closure, without changing the
    // device, task plan or the compatibility gate on a runnable deployment.
    if (
      environment.requireExistingEngine &&
      device.engine === "unknown" &&
      result.diagnostics.every((d) => d.code === "engine")
    ) {
      const staging = resolver.resolve({ ...environment, requireExistingEngine: false }, device);
      if (staging.ok)
        return {
          name,
          matched: false,
          stagingOnly: true,
          diagnostics: result.diagnostics.map((d) => d.message),
          install: staging.install.length,
          reuse: staging.reuse.length,
        };
      return {
        name,
        matched: false,
        diagnostics: [...result.diagnostics, ...staging.diagnostics].map((d) => d.message),
      };
    }
    const diagnostics = new Set<string>();
    if (architecture !== environment.target.architecture)
      diagnostics.add(
        "Expected " + environment.target.architecture + " architecture, found " + architecture + ".",
      );
    if (mode !== environment.target.mode)
      diagnostics.add("Expected " + environment.target.mode + " mode, found " + mode + ".");
    if (!module) diagnostics.add("The device tree does not identify a supported Orin Nano module.");
    if (!l4t) diagnostics.add("No Jetson Linux release or installed L4T core package was detected.");
    for (const { message } of result.diagnostics) {
      if (message.includes(":unknown") || /^(architecture|mode): expected /.test(message)) continue;
      diagnostics.add(message);
    }
    if (!diagnostics.size) diagnostics.add("The Registry could not identify a compatible JetPack release.");
    return { name, matched: false, diagnostics: [...diagnostics] };
  });
  return {
    device,
    report: {
      deviceId,
      capturedAt,
      architecture,
      mode,
      model,
      os,
      jetpack,
      l4t,
      memoryMiB,
      nominalMemoryMiB: module?.nominalMemoryMiB,
      freeBytes,
      inventory,
      packageCount: installed.length,
      warnings,
      environments,
      ...(raw.jetson && { jetson: raw.jetson }),
      capabilities: matchesInstalledProfile(device) ? providerFiles(device) : capabilities(registry, device),
    },
  };
}
