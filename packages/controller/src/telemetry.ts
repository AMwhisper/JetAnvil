import { fields } from "./jobs.ts";

/** The original per-frame readings remain a strict subset of a standalone sample. */
export type VideoTelemetry = {
  gpuPercent: number | null;
  memoryUsedMiB: number | null;
  memoryTotalMiB: number | null;
  temperatureC: number | null;
  sensor: string | null;
};

export type DeviceSample = VideoTelemetry & {
  cpuPercent: number | null;
  cpuMHz: number | null;
  gpuMHz: number | null;
  gpuSource: "Tegra" | "NVIDIA GPU 0" | null;
  powerW: number | null;
  powerSource: "VDD_IN" | "NVIDIA GPU 0" | null;
};

export type DeviceMonitor = {
  sample(): Promise<DeviceSample>;
  close(): Promise<void>;
};

const shared = ["gpuPercent", "memoryUsedMiB", "memoryTotalMiB", "temperatureC", "sensor"];
const metrics = [...shared, "cpuPercent", "cpuMHz", "gpuMHz", "gpuSource", "powerW", "powerSource"];

export function bounded(value: unknown, lower: number, upper: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && lower <= value && value <= upper;
}

function source(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && /^[A-Za-z0-9_. -]{1,64}$/.test(value);
}

function readings(value: Record<string, unknown>): VideoTelemetry {
  const { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor } = value;
  if (gpuPercent !== null && !bounded(gpuPercent, 0, 100)) throw new Error("Invalid GPU utilization.");
  if (
    !(memoryUsedMiB === null && memoryTotalMiB === null) &&
    (!bounded(memoryTotalMiB, 1, 2 ** 31 - 1) ||
      !Number.isInteger(memoryTotalMiB) ||
      !bounded(memoryUsedMiB, 0, memoryTotalMiB) ||
      !Number.isInteger(memoryUsedMiB))
  )
    throw new Error("Invalid memory telemetry.");
  if (!(temperatureC === null && sensor === null) && (!bounded(temperatureC, -100, 250) || !source(sensor)))
    throw new Error("Invalid temperature sensor.");
  return { gpuPercent, memoryUsedMiB, memoryTotalMiB, temperatureC, sensor };
}

export function videoTelemetry(value: unknown): VideoTelemetry {
  if (!fields(value, shared)) throw new Error("Invalid video telemetry.");
  return readings(value);
}

export function deviceSample(value: unknown): DeviceSample {
  if (!fields(value, metrics)) throw new Error("Invalid device sample.");
  const { cpuPercent, cpuMHz, gpuMHz, gpuSource, powerW, powerSource } = value;
  if (cpuPercent !== null && !bounded(cpuPercent, 0, 100)) throw new Error("Invalid CPU utilization.");
  if ((cpuMHz !== null && !bounded(cpuMHz, 0, 20000)) || (gpuMHz !== null && !bounded(gpuMHz, 0, 20000)))
    throw new Error("Invalid device clock frequency.");
  const common = readings(value);
  if (
    (gpuSource !== null && gpuSource !== "Tegra" && gpuSource !== "NVIDIA GPU 0") ||
    (gpuSource === null) !== (common.gpuPercent === null && gpuMHz === null)
  )
    throw new Error("Invalid GPU source.");
  if (
    !(powerW === null && powerSource === null) &&
    (!bounded(powerW, 0, 1000) || (powerSource !== "VDD_IN" && powerSource !== "NVIDIA GPU 0"))
  )
    throw new Error("Invalid power reading or source.");
  return { ...common, cpuPercent, cpuMHz, gpuMHz, gpuSource, powerW, powerSource };
}
