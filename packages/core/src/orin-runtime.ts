/** Installed-only evidence collected on an Orin Nano Super. These are file
 * hashes, never DEB identities or a source for APT installation requests. */
import { createHash } from "node:crypto";
import profile from "../../../data/profiles/orin-nano-7.2.2.json" with { type: "json" };
import type { Device, Diagnostic, Environment } from "./device.ts";
import type { Observation, ProviderObservation } from "./observation.ts";
import type { PackageAction } from "./packages.ts";
import type { Need } from "./registry.ts";
import type { CapabilityChoice, Resolution } from "./resolver.ts";

const release = "release:nvidia:jetpack:" + profile.jetpack + ":" + profile.channel;
const snapshotId = "installed:sha256:" + createHash("sha256").update(JSON.stringify(profile)).digest("hex");

export function installedRelease(platform: Omit<Device["target"], "releaseRef">) {
  if (
    platform.hardwareRef === "hw:nvidia:" + profile.hardware &&
    platform.platformRef === "platform:nvidia:l4t:" + profile.l4t &&
    platform.architecture === "arm64" &&
    platform.mode === "native"
  )
    return release;
}

export function matchesInstalledProfile(device: Device) {
  return (
    device.source === "observed" &&
    device.target.releaseRef === release &&
    installedRelease(device.target) === release
  );
}

export function providerFiles(device: Pick<Observation, "installed" | "inventory">): ProviderObservation[] {
  return profile.providers.map(({ capability, packageName, version, path, sha256 }) => {
    const pkg = device.installed.find((p) => p.packageName === packageName);
    const file = pkg?.files?.find((f) => f.path === path);
    const state = !pkg
      ? device.inventory === "complete"
        ? "missing-package"
        : "unmeasured"
      : pkg.architecture !== "arm64" || pkg.packageVersion !== version
        ? "version-mismatch"
        : file && !file.present
          ? "missing-file"
          : !file?.sha256
            ? "unmeasured"
            : file.sha256 !== sha256
              ? "digest-mismatch"
              : "verified";
    return {
      capability,
      providerId: "installed:" + packageName,
      packageName,
      packageVersion: pkg?.packageVersion,
      expectedVersion: version,
      path,
      observedSha256: file?.sha256,
      expectedSha256: sha256,
      state,
    };
  });
}

// Retain the normal environment, inventory, BSP and engine gates. Resolve only
// this measured capability graph, never borrow an older snapshot's alternatives.
export function resolveInstalled(env: Environment, device: Device, diagnostics: Diagnostic[]): Resolution {
  const context = { environment: env.name, snapshotId };
  const rows = providerFiles(device);
  const choices = new Map<string, CapabilityChoice>();
  const packages = new Map<string, PackageAction>();
  const roots = new Set(env.needs.map((n) => n.phase + ":" + n.capability));
  const build = "tensorrt.engine.build";
  const evidence = device.jetson;
  if (!evidence || evidence.ubuntu !== profile.ubuntu)
    diagnostics.push({
      code: "target",
      message: "Native verification requires an observed Ubuntu " + profile.ubuntu + " Jetson.",
    });
  function visit(need: Need, parent?: CapabilityChoice) {
    const { phase, capability } = need;
    const key = phase + ":" + capability;
    const row = rows.find((r) => r.capability === capability);
    const spec = profile.providers.find((p) => p.capability === capability);
    const invalidBuild = capability === build && (phase !== "build" || need.precision !== "fp16");
    if (!row || !spec || invalidBuild || (capability !== build && need.precision !== undefined)) {
      diagnostics.push({
        code: "provider",
        message: "No installed provider for " + key + (need.precision ? " (" + need.precision + ")" : ""),
      });
      return;
    }
    const { providerId, packageName } = row;
    const relationId = providerId + ":provides:" + key;
    const via = parent
      ? [
          {
            providerId: parent.providerId,
            capability: parent.capability,
            relationId: parent.providerId + ":requires:" + capability,
          },
        ]
      : [];
    const previous = choices.get(key);
    if (previous) {
      previous.requiredBy.push(...via);
      return;
    }
    if (row.state !== "verified") {
      diagnostics.push({ code: "file", message: packageName + " · " + row.state + " · " + row.path });
      return;
    }
    const tool = evidence?.tool;
    if (
      capability === build &&
      (!tool ||
        tool.path !== row.path ||
        tool.version !== spec.version ||
        tool.precisionMode !== "explicit-fp16" ||
        tool.sha256 !== spec.sha256)
    ) {
      diagnostics.push({
        code: "provider",
        message: "Check the package-owned TensorRT 11 trtexec and matching parser and Python bindings.",
      });
      return;
    }
    const evidenceRefs = [snapshotId];
    const binding = {
      providerId,
      packageName,
      packageVersion: spec.version,
      artifactRef: "file:sha256:" + spec.sha256,
      evidenceRefs,
    };
    const choice: CapabilityChoice = {
      ...need,
      ...binding,
      requested: roots.has(key),
      requiredBy: via,
      relationId,
      filePath: spec.path,
      fileSha256: spec.sha256,
      fileState: "digest-match",
      alternatives: [],
    };
    choices.set(key, choice);
    for (const child of spec.requires) visit({ phase, capability: child }, choice);
    let action = packages.get(packageName);
    if (!action) {
      action = {
        packageName,
        packageVersion: spec.version,
        architecture: "arm64",
        match: "inventory",
        artifactRef: binding.artifactRef,
        evidenceRefs,
        reasons: [],
      };
      packages.set(packageName, action);
    }
    action.reasons.push({ kind: "provider", phase, capability, providerId, relationId });
  }
  for (const need of env.needs) visit(need);
  if (diagnostics.length) return { ...context, ok: false, diagnostics };
  return {
    ...context,
    ok: true,
    target: device.target,
    source: device.source,
    install: [],
    reuse: [...packages.values()],
    capabilities: [...choices.values()],
    warnings: [
      "Verified installed files against the Orin Nano " +
        profile.jetpack +
        " profile. Package installation is unavailable for this profile.",
    ],
    cost: { count: 0, downloadBytes: 0, installedSizeBytes: 0 },
    unmatchedNeeded: [],
    search: { states: choices.size, feasibleProviderSets: 1 },
  };
}
