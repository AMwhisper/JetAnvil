import type { Device, Environment, Need, Target } from "@jetanvil/core";

export const snapshotId = "registry:sha256:975b10a91f0106f9a170d2ac60abb2cce11334c27b6f29671ea6ec20b118b4b6";
export const target: Target = {
  releaseRef: "release:nvidia:jetpack:6.2.1:ga",
  platformRef: "platform:nvidia:l4t:36.4.4",
  hardwareRef: "hw:nvidia:jetson-orin-nano-series",
  architecture: "arm64",
  mode: "native",
};

// The model is already exported. Only trtexec receives the FP16 preference.
// Runtime roots describe a precompiled C++ application using CUDA buffers.
export function environments(plugins = false): { dev: Environment; release: Environment } {
  const common = { target, minMemoryMiB: 8192 };
  const run: Need[] = [
    { phase: "run", capability: "cuda.runtime" },
    { phase: "run", capability: "tensorrt.runtime" },
  ];
  const build: Need[] = [{ phase: "build", capability: "tensorrt.engine.build", precision: "fp16" }];
  if (plugins) {
    build.push({ phase: "build", capability: "tensorrt.plugins" });
    run.push({ phase: "run", capability: "tensorrt.plugins" });
  }
  return {
    dev: { ...common, name: "orin-nano-dev", needs: [...build, ...run] },
    release: { ...common, name: "orin-nano-release", needs: run, requireExistingEngine: true },
  };
}

export const empty: Device = {
  source: "simulated",
  target,
  memoryMiB: 8192,
  inventory: "complete",
  installed: [],
};
