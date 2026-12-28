import { inflateSync } from "node:zlib";
import { beforeEach, expect, it, vi } from "vitest";
import type { VideoFrame } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { pickCapture, pickStreamFps } from "../src/camera.ts";
import { liveFrame, liveInput } from "../src/live.ts";

const dialogs = vi.hoisted(() => ({ showQuickPick: vi.fn(), showInputBox: vi.fn() }));
vi.mock("vscode", () => ({ window: dialogs }));
beforeEach(() => vi.resetAllMocks());

it("accepts current live intents but never takes connection or capture parameters from a page", () => {
  const raw = {
    type: "liveInput",
    revision: 3,
    action: "choose",
    url: "rtsp://camera/test",
    fps: 99,
    device: 63,
  };
  for (const action of ["choose", "sample", "clear", "fps", "stop"]) {
    expect(parseMessage({ ...raw, action }, 3)).toEqual({ type: "liveInput", action });
  }
  expect(parseMessage(raw, 4)).toBeUndefined();
  for (const action of ["video.start", "rtsp", "run", ["stop"], null])
    expect(parseMessage({ ...raw, action }, 3)).toBeUndefined();
});

it("keeps endpoint data out of live views and assigns a fresh stream ID on selection", () => {
  const source = { kind: "rtsp", url: "rtsp://private-camera:8554/entrance", fps: 6 } as const;
  const { capture, sample, view } = liveInput(source);
  expect(capture).toEqual(source);
  expect(sample).toBe(false);
  expect(view.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(liveInput(source).view.sha256).not.toBe(view.sha256);
  expect(view.live).toMatchObject({ label: "RTSP stream", fps: 6, ageMs: null, reconnecting: false });
  expect(JSON.stringify(view)).not.toMatch(/private-camera|8554|entrance/);
  expect(() => liveInput({ ...source, url: "rtsp://user:private@camera/" })).toThrow(
    /Invalid capture source/,
  );
  expect(liveInput({ kind: "sample", fps: 30 }).sample).toBe(true);
});

it("matches the RGB preview to the padded frame and exposes only the encoded preview", async () => {
  const { view } = liveInput({ kind: "usb", device: 0, fps: 10 });
  const pixels = Buffer.alloc(640 * 360 * 3 + 16, 230).subarray(16);
  pixels[0] = 42;
  const event: VideoFrame = {
    index: 1,
    imageSha256: "a".repeat(64),
    latencyMs: 5,
    boxes: [],
    telemetry: {
      gpuPercent: null,
      memoryUsedMiB: null,
      memoryTotalMiB: null,
      temperatureC: null,
      sensor: null,
    },
    live: { pixels, dropped: 4, reconnects: 1, ageMs: 9 },
  };
  const result = await liveFrame(view, event);
  expect(result.frame).not.toHaveProperty("live");
  expect(result.live).toMatchObject({ dropped: 4, reconnects: 1, ageMs: 9, label: "USB · /dev/video0" });
  expect(result.live).not.toHaveProperty("pixels");
  expect(result.preview).toMatchObject({
    width: 640,
    height: 360,
    top: 140,
    left: 0,
    sha256: event.imageSha256,
  });
  const png = Buffer.from(result.preview.preview.split(",")[1]!, "base64");
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  expect(rows.subarray(1, 1921)).toEqual(pixels.subarray(0, 1920));
  await expect(liveFrame(view, { ...event, live: undefined })).rejects.toThrow(/Missing live/);
  await expect(
    liveFrame(view, { ...event, live: { ...event.live!, pixels: pixels.subarray(3) } }),
  ).rejects.toThrow(/dimensions/);
});

it.each(["usb", "csi"])(
  "takes the %s device index from the trusted picker, including zero",
  async (sourceKind) => {
    dialogs.showQuickPick.mockResolvedValue({ sourceKind });
    dialogs.showInputBox.mockResolvedValue("0");
    expect(await pickCapture("orin", 10)).toEqual({ kind: sourceKind, device: 0, fps: 10 });
    const { validateInput } = dialogs.showInputBox.mock.calls[0]![0];
    expect(validateInput("63")).toBeUndefined();
    for (const value of ["64", "-1", "0.5", "00", ""]) expect(validateInput(value)).toBeTruthy();
  },
);

it("validates RTSP and FPS in host dialogs and leaves canceled selections unchanged", async () => {
  dialogs.showQuickPick.mockResolvedValueOnce(undefined).mockResolvedValue({ sourceKind: "rtsp" });
  expect(await pickCapture("orin", 10)).toBeUndefined();
  expect(dialogs.showInputBox).not.toHaveBeenCalled();
  dialogs.showInputBox.mockResolvedValueOnce(undefined).mockResolvedValueOnce("rtsp://camera:554/video");
  expect(await pickCapture("orin", 10)).toBeUndefined();
  expect(await pickCapture("orin", 10)).toEqual({ kind: "rtsp", url: "rtsp://camera:554/video", fps: 10 });
  const url = dialogs.showInputBox.mock.calls[0]![0].validateInput;
  expect(url("rtsp://camera:554/video")).toBeUndefined();
  expect(url("rtsp://camera/?token=x")).toBeTruthy();
  dialogs.showInputBox.mockResolvedValueOnce("30");
  expect(await pickStreamFps(10)).toBe(30);
  const fps = dialogs.showInputBox.mock.calls[2]![0].validateInput;
  for (const v of ["1", "10", "30"]) expect(fps(v)).toBeUndefined();
  for (const v of ["0", "31", "15.5", " 2"]) expect(fps(v)).toBeTruthy();
  expect(await pickStreamFps(10)).toBeUndefined();
});
