import { expect, it, vi } from "vitest";
import type { DeviceSample } from "../src/index.ts";
import { deviceSample, videoTelemetry } from "../src/telemetry.ts";
import { prelude, session, setup, stub } from "./ssh-peer.ts";

const sample: DeviceSample = {
  cpuPercent: 5.5,
  cpuMHz: 1200.5,
  gpuPercent: 50,
  gpuMHz: 918,
  gpuSource: "Tegra",
  memoryUsedMiB: 1988,
  memoryTotalMiB: 7800,
  temperatureC: 49.8,
  sensor: "GPU-therm",
  powerW: 8.243,
  powerSource: "VDD_IN",
};
const missing = Object.fromEntries(Object.keys(sample).map((name) => [name, null]));

it("accepts unavailable sensors independently, including CPU warm-up and GPU clock-only readings", () => {
  for (const value of [
    missing,
    sample,
    { ...missing, cpuMHz: 1000, cpuPercent: null },
    { ...missing, gpuMHz: 0, gpuSource: "Tegra" },
    { ...missing, gpuPercent: 100, gpuSource: "NVIDIA GPU 0" },
    { ...missing, powerW: 0, powerSource: "NVIDIA GPU 0" },
    { ...missing, sensor: "NVIDIA GPU 0", temperatureC: -100 },
    { ...sample, cpuPercent: 0, gpuPercent: 0, memoryUsedMiB: 0, temperatureC: 0, powerW: 0 },
    { ...sample, cpuMHz: 20000, gpuMHz: 20000, powerW: 1000 },
  ])
    expect(deviceSample(value)).toEqual(value);
  expect(() => videoTelemetry(sample)).toThrow();
});

it("requires every field and rejects unknown fields even when all sensors are unavailable", () => {
  for (const name of Object.keys(missing)) {
    const partial = { ...missing };
    delete partial[name];
    expect(() => deviceSample(partial)).toThrow();
  }
  for (const value of [null, false, [], { ...missing, pid: 1234 }])
    expect(() => deviceSample(value)).toThrow();
});

it.each([
  { cpuPercent: -1 },
  { cpuPercent: NaN },
  { cpuPercent: 101 },
  { cpuPercent: "10" },
  { cpuMHz: false },
  { cpuMHz: Infinity },
  { gpuMHz: 20001 },
  { gpuMHz: -1 },
  { gpuPercent: 100.1 },
  { gpuPercent: NaN },
  { gpuSource: null },
  { gpuSource: "unknown" },
  { gpuPercent: null, gpuMHz: null },
  { memoryUsedMiB: -1 },
  { memoryUsedMiB: 7801 },
  { memoryUsedMiB: 0.5 },
  { memoryTotalMiB: 2 ** 31 },
  { memoryUsedMiB: null },
  { memoryTotalMiB: null },
  { temperatureC: null },
  { temperatureC: -101 },
  { temperatureC: 251 },
  { sensor: null },
  { sensor: " " },
  { sensor: "GPU\n" },
  { sensor: "a".repeat(65) },
  { powerW: -1 },
  { powerW: null },
  { powerW: 1001 },
  { powerW: NaN },
  { powerSource: null },
  { powerSource: "other" },
])("rejects implausible or inconsistent sample field %#", (invalid) => {
  expect(() => deviceSample({ ...sample, ...invalid })).toThrow();
});

const probe = prelude + '\nhello["capabilities"].append("device.sample")\n';
const peer =
  probe +
  String.raw`
send(hello)
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="device.inspect":
        send(req["params"],req["id"])
        continue
    assert req["method"]=="device.sample" and req["params"]=={}
`;

it("reuses a single dedicated SSH connection and rejects parallel reads without queuing them", async () => {
  const { connection } = setup(peer + "    send(" + JSON.stringify(sample) + ',req["id"])\n');
  await connection.connect();
  const opening = connection.openMonitor();
  await expect(connection.openMonitor()).rejects.toThrow(/already/);
  const monitor = await opening;
  await expect(connection.openMonitor()).rejects.toThrow(/already/);
  const first = monitor.sample();
  await expect(monitor.sample()).rejects.toThrow(/already/);
  await expect(first).resolves.toEqual(sample);
  await expect(monitor.sample()).resolves.toEqual(sample);
  expect(stub).toHaveBeenCalledTimes(2);
  expect(stub.mock.calls[1]?.slice(0, 2)).toEqual(stub.mock.calls[0]?.slice(0, 2));
  await Promise.all([monitor.close(), monitor.close()]);
  await expect(monitor.sample()).rejects.toThrow(/closed/);
  const resumed = await connection.openMonitor();
  await monitor.close();
  await expect(resumed.sample()).resolves.toEqual(sample);
  await connection.close();
  await expect(resumed.sample()).rejects.toThrow(/closed/);
});

it("keeps older peers usable and refuses canceled requests before starting SSH", async () => {
  const { connection } = setup(session + 'send(request["params"],2)\nsys.stdin.read()');
  await expect(connection.openMonitor()).rejects.toThrow(/Connect/);
  await connection.connect();
  await expect(connection.openMonitor()).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  const modern = setup(peer + "    pass");
  await modern.connection.connect();
  await expect(modern.connection.openMonitor(AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stub).toHaveBeenCalledTimes(2);
});

it("rechecks the capability after the dedicated handshake", async () => {
  const { connection } = setup(
    probe +
      String.raw`
if os.path.exists("initialized"):
    hello["capabilities"].remove("device.sample")
open("initialized","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.openMonitor()).rejects.toThrow(/lacks/);
  expect(connection.connected).toBe(true);
});

it("limits malformed sample failures to the monitoring channel and releases the slot", async () => {
  const { connection, notify } = setup(peer + '    send({"invalid":"private"},req["id"])');
  await connection.connect();
  const monitor = await connection.openMonitor();
  await expect(monitor.sample()).rejects.toThrow("Invalid device sample.");
  expect(notify).not.toHaveBeenCalled();
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  await (await connection.openMonitor()).close();
});

it("aborts a stalled sample without blocking the control channel or retrying", async () => {
  const { connection } = setup(peer + "    sys.stdin.read()");
  await connection.connect();
  const control = new AbortController();
  const monitor = await connection.openMonitor(control.signal);
  const blocked = expect(monitor.sample()).rejects.toMatchObject({ name: "AbortError" });
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  control.abort();
  await blocked;
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(2);
  await (await connection.openMonitor()).close();
});

it("closes the idle channel immediately on cancellation", async () => {
  const { connection } = setup(peer + "    pass");
  await connection.connect();
  const control = new AbortController();
  const monitor = await connection.openMonitor(control.signal);
  control.abort();
  await expect(monitor.sample()).rejects.toThrow(/closed/);
  await monitor.close();
  await (await connection.openMonitor()).close();
});

it("cancels an opening monitor on parent close and releases both SSH processes", async () => {
  const { connection } = setup(
    probe +
      String.raw`
if not os.path.exists("initialized"):
    open("initialized","w").close()
    send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  const pending = expect(connection.openMonitor()).rejects.toMatchObject({ name: "AbortError" });
  await connection.close();
  await pending;
  expect(stub).toHaveBeenCalledTimes(2);
  for (const result of stub.mock.results)
    expect(result.value.exitCode ?? result.value.signalCode).not.toBeNull();
});

it("closes a pending sensor read on unexpected parent loss", async () => {
  const { connection, notify } = setup(
    probe +
      String.raw`
send(hello)
if read()["method"]=="device.inspect":
    sys.exit(1)
sys.stdin.read()
`,
  );
  await connection.connect();
  const monitor = await connection.openMonitor();
  const blocked = expect(monitor.sample()).rejects.toMatchObject({ name: "AbortError" });
  await expect(connection.inspect("local")).rejects.toThrow();
  await blocked;
  expect(notify).toHaveBeenCalledTimes(1);
  await expect(monitor.sample()).rejects.toThrow(/closed/);
});

it("times out a stalled sensor read after eight seconds while keeping the parent responsive", async () => {
  const { connection } = setup(peer + "    sys.stdin.read()");
  await connection.connect();
  const monitor = await connection.openMonitor();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stalled = expect(monitor.sample()).rejects.toThrow(/timed out/);
  vi.advanceTimersByTime(8000);
  vi.useRealTimers();
  await stalled;
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});
