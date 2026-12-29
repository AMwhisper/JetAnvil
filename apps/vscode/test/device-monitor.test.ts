import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeviceMonitor, DeviceSample, SSHConnection } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { DeviceMonitoring } from "../src/device-monitor.ts";
import type { MonitorView } from "../src/protocol.ts";

const reading: DeviceSample = {
  cpuPercent: 13,
  gpuPercent: null,
  memoryUsedMiB: 3120,
  memoryTotalMiB: 8000,
  temperatureC: 44.5,
  sensor: "cpu-thermal",
  cpuMHz: 900,
  gpuMHz: null,
  gpuSource: null,
  powerW: 7.8,
  powerSource: "VDD_IN",
};
const pause = { type: "monitor", action: "pause" } as const;
const resume = { type: "monitor", action: "resume" } as const;
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
function fixture() {
  const changed = vi.fn<(view: MonitorView) => void>();
  const sample = vi.fn<DeviceMonitor["sample"]>().mockResolvedValue(reading);
  const close = vi.fn<DeviceMonitor["close"]>().mockResolvedValue(undefined);
  const client = { openMonitor: vi.fn<SSHConnection["openMonitor"]>().mockResolvedValue({ sample, close }) };
  const monitor = new DeviceMonitoring(changed);
  const view = () => monitor.bind(client, true)!;
  return { changed, sample, close, client, monitor, view };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

it("only accepts current monitor intents and known sample intervals", () => {
  for (const message of [
    pause,
    resume,
    ...[1, 2, 5].map((interval) => ({ type: "monitor", action: "interval", interval })),
  ]) {
    const raw = { ...message, revision: 17, host: "other", path: "/tmp", pid: 2 };
    expect(parseMessage(raw, 17)).toEqual(message);
    expect(parseMessage(raw, 16)).toBeUndefined();
    expect(parseMessage(raw, undefined)).toBeUndefined();
  }
  for (const interval of [0, -1, 3, "1", null, NaN, Infinity, undefined])
    expect(parseMessage({ type: "monitor", action: "interval", interval, revision: 1 }, 1)).toBeUndefined();
  expect(parseMessage({ type: "monitor", action: "open", revision: 1 }, 1)).toBeUndefined();
});

it("shares the SSH host across project selections and retains the latest 60 observations", async () => {
  const { monitor, client, view, sample, close } = fixture();
  expect(monitor.bind(undefined, true)).toBeUndefined();
  expect(monitor.bind(client, false)).toBeUndefined();
  expect(monitor.control(resume)).toBe(false);
  await advance();
  expect(client.openMonitor).not.toHaveBeenCalled();
  expect(view().status).toBe("connecting");
  await advance();
  const first = view();
  expect(first).toMatchObject({ status: "live", interval: 1, samples: [reading] });
  await advance(64000);
  expect(client.openMonitor).toHaveBeenCalledTimes(1);
  expect(sample).toHaveBeenCalledTimes(65);
  expect(view().samples).toHaveLength(60);
  expect(first.samples).toHaveLength(1);
  expect(view().samples[0]!.at - first.samples[0]!.at).toBe(5000);
  await monitor.close();
  expect(close).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("updates the current wait without discarding the counter baseline or overlapping slow reads", async () => {
  const { monitor, client, view, sample } = fixture();
  view();
  await advance(300);
  monitor.control({ type: "monitor", action: "interval", interval: 5 });
  await advance(1500);
  expect(sample).toHaveBeenCalledTimes(1);
  const slow = Promise.withResolvers<DeviceSample>();
  sample.mockReturnValueOnce(slow.promise);
  monitor.control({ type: "monitor", action: "interval", interval: 2 });
  await advance(200);
  expect(sample).toHaveBeenCalledTimes(2);
  await advance(6000);
  expect(sample).toHaveBeenCalledTimes(2);
  slow.resolve(reading);
  await advance();
  expect(sample).toHaveBeenCalledTimes(3);
  expect(client.openMonitor).toHaveBeenCalledTimes(1);
  await monitor.close();
});

it("pause freezes history and immediate resume waits for the old channel to shut down", async () => {
  const { monitor, client, view, close } = fixture();
  const closing = Promise.withResolvers<void>();
  close.mockReturnValueOnce(closing.promise);
  view();
  await advance(1000);
  const signal = client.openMonitor.mock.calls[0]![0]!;
  expect(monitor.control(pause)).toBe(true);
  expect(monitor.control(pause)).toBe(false);
  expect(signal.aborted).toBe(true);
  await advance(10000);
  expect(view().status).toBe("paused");
  expect(view().samples).toHaveLength(2);
  expect(monitor.control(resume)).toBe(true);
  expect(monitor.control(resume)).toBe(false);
  await advance();
  expect(view().samples).toHaveLength(0);
  expect(client.openMonitor).toHaveBeenCalledTimes(1);
  closing.resolve();
  await advance();
  expect(client.openMonitor).toHaveBeenCalledTimes(2);
  expect(view().samples).toHaveLength(1);
  await monitor.close();
});

it("ignores a late sample and discards settings and history on host replacement", async () => {
  const { monitor, client, view, sample, changed } = fixture();
  const pending = Promise.withResolvers<DeviceSample>();
  sample.mockReturnValueOnce(pending.promise);
  view();
  await advance();
  monitor.control({ type: "monitor", action: "interval", interval: 5 });
  const other = fixture().client;
  expect(monitor.bind(other, true)).toEqual({ interval: 1, status: "connecting", samples: [] });
  expect(client.openMonitor.mock.calls[0]![0]!.aborted).toBe(true);
  changed.mockClear();
  pending.resolve({ ...reading, temperatureC: 99 });
  await advance();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(monitor.bind(other, true)?.samples[0]?.temperatureC).toBe(44.5);
  await monitor.close();
});

it("does not restart a manually paused monitor when the panel is revealed", async () => {
  const { monitor, client, view, sample } = fixture();
  view();
  await advance();
  monitor.control(pause);
  monitor.bind(client, false);
  expect(monitor.control(resume)).toBe(false);
  expect(view()).toEqual({ status: "paused", interval: 1, samples: [] });
  await advance(5000);
  expect(sample).toHaveBeenCalledTimes(1);
  await monitor.close();
});

it("cancels an in-progress handshake when the panel disappears", async () => {
  const { monitor, client, view, sample, close, changed } = fixture();
  const opening = Promise.withResolvers<DeviceMonitor>();
  client.openMonitor.mockReturnValueOnce(opening.promise);
  view();
  await advance();
  monitor.bind(client, false);
  opening.resolve({ sample, close });
  await advance();
  expect(sample).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  await monitor.close();
});

it("exposes a failed channel once, keeps last readings and retries only on request", async () => {
  const { monitor, client, view, sample, close } = fixture();
  sample.mockResolvedValueOnce(reading).mockRejectedValueOnce(new Error("Sensor read timed out"));
  view();
  await advance(60000);
  expect(view()).toMatchObject({ status: "error", error: "Sensor read timed out", samples: [reading] });
  expect(close).toHaveBeenCalledTimes(1);
  expect(client.openMonitor).toHaveBeenCalledTimes(1);
  expect(monitor.control(resume)).toBe(true);
  expect(view().samples).toEqual([]);
  await advance();
  expect(view().status).toBe("live");
  expect(view().error).toBeUndefined();
  await monitor.close();
});
