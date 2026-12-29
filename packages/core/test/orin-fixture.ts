import { readFileSync } from "node:fs";
import profile from "../../../data/profiles/orin-nano-7.2.2.json" with { type: "json" };
import type { Observation } from "../src/index.ts";

export const original = readFileSync(
  new URL("../../../examples/yolov8-tensorrt/jetanvil.yaml", import.meta.url),
  "utf8",
);
export const yaml = readFileSync(
  new URL("../../../examples/orin-super/jetanvil.yaml", import.meta.url),
  "utf8",
);
export const dev = "orin-nano-dev";
export const release = "orin-nano-release";

// Synthetic inventory for the measured files. Omit the JetPack meta-package
// so the resolver has to infer the release from the BSP.
export function observed() {
  const { path, version, sha256 } = profile.providers.find((row) => row.packageName === "libnvinfer-bin")!;
  return {
    deviceId: "local",
    capturedAt: "2026-01-01T00:00:00Z",
    architecture: "arm64",
    mode: "native",
    model: "NVIDIA Jetson Orin Nano Super",
    compatible: ["nvidia,p3768-0000+p3767-0005"],
    os: "Ubuntu 24.04.5 LTS",
    memoryMiB: 7422,
    l4t: "39.2.2",
    jetson: {
      kernel: "6.8.0-tegra",
      ubuntu: "24.04",
      processTracking: "proc-stat",
      userRuntime: "missing",
      tool: { path, version, sha256, precisionMode: "explicit-fp16" },
    },
    inventory: "complete",
    installed: [
      { packageName: "nvidia-l4t-core", packageVersion: "39.2.2-1", architecture: "arm64" },
      ...profile.providers.map(({ packageName, version, path, sha256 }) => ({
        packageName,
        packageVersion: version,
        architecture: "arm64",
        files: [{ path, present: true, sha256 }],
      })),
    ],
    warnings: [],
  } satisfies Observation;
}
