import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { afterAll, expect, it } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import { loadVideo, videoFrames } from "../src/video.ts";
import type { ImageView } from "../src/protocol.ts";

const fixture = fileURLToPath(new URL("../dist/data/coffee-pan.mp4", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "jetanvil-video-"));
afterAll(() => rmSync(home, { force: true, recursive: true }));

it("restricts video intents to the current revision and never accepts paths, frames or shell options", () => {
  const raw = {
    type: "videoInput",
    revision: 3,
    path: "/private",
    sha256: "forged",
    options: ["-i"],
    action: "choose",
  };
  for (const action of ["choose", "sample", "clear"]) {
    expect(parseMessage({ ...raw, action }, 3)).toEqual({ type: "videoInput", action });
  }
  expect(parseMessage(raw, 4)).toBeUndefined();
  for (const action of ["exec", "video.frame", "/home", "upload", null, []])
    expect(parseMessage({ ...raw, action }, 3)).toBeUndefined();
});

it("streams every sample frame in order and renders the exact unpadded RGB bytes", async () => {
  const input = await loadVideo(fixture, true);
  expect(input.sample).toBe(true);
  expect(input.view).toMatchObject({
    name: "coffee-pan.mp4",
    sourceFps: 6,
    frameCount: 17,
    history: [],
    fps: null,
    sha256: createHash("sha256").update(readFileSync(fixture)).digest("hex"),
    preview: { width: 640, height: 426, scaledWidth: 640, scaledHeight: 426, left: 0, top: 107 },
  });
  expect(input.view.durationMs).toBeCloseTo(2833.33, 1);
  expect(JSON.stringify(input.view)).not.toContain(fixture);
  const digests = new Set<string>();
  let preview: ImageView = input.view.preview;
  for await (const bytes of videoFrames(input, new AbortController().signal, (next) => {
    preview = next;
  })) {
    if (!digests.size) expect(preview.sha256).toBe(input.view.preview.sha256);
    expect(bytes.length).toBe(3 * 640 * 640);
    expect(preview.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    digests.add(preview.sha256);
    const stride = 640 * 3;
    expect(bytes.subarray(0, stride * 107).every((x) => x === 114)).toBe(true);
    expect(bytes.subarray(stride * 533).every((x) => x === 114)).toBe(true);
    const png = Buffer.from(preview.preview.split(",")[1]!, "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 426]);
    const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    for (let y = 0; y < 426; y++) {
      const start = y * (stride + 1);
      expect(rows[start]).toBe(0);
      expect(
        rows
          .subarray(start + 1, start + 1 + stride)
          .equals(bytes.subarray((y + 107) * stride, (y + 108) * stride)),
      ).toBe(true);
    }
  }
  expect(digests.size).toBe(17);
}, 15000);

it("follows the display rotation and stops a running decoder on cancel", async () => {
  const path = join(home, "rotate.MP4");
  // A phone stores a portrait clip like this: the frames stay as they are and the track is shown turned by
  // 90 degrees. Set that in the file, because FFmpeg 6 dropped the metadata option that used to do it.
  const clip = readFileSync(fixture);
  const matrix = clip.indexOf("tkhd") + 44;
  for (const [i, value] of [0, 1 << 16, 0, -1 << 16, 0, 0, 0, 0, 1 << 30].entries())
    clip.writeInt32BE(value, matrix + 4 * i);
  writeFileSync(path, clip);
  const input = await loadVideo(path);
  expect(input.view.preview).toMatchObject({
    width: 426,
    height: 640,
    scaledWidth: 426,
    scaledHeight: 640,
    left: 107,
    top: 0,
  });
  const controller = new AbortController();
  const frames = videoFrames(input, controller.signal, () => {});
  expect((await frames.next()).done).toBe(false);
  controller.abort();
  await expect(frames.next()).rejects.toMatchObject({ name: "AbortError" });
  expect((await frames.next()).done).toBe(true);
  await expect(loadVideo(path, false, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

it("refuses a replaced clip before upload and detects mutation during a stream", async () => {
  const path = join(home, "clip.mp4");
  copyFileSync(fixture, path);
  const input = await loadVideo(path);
  const signal = new AbortController().signal;
  appendFileSync(path, "changed");
  await expect(videoFrames(input, signal, () => {}).next()).rejects.toThrow(/changed/);
  copyFileSync(fixture, path);
  const frames = videoFrames(input, signal, () => {});
  expect((await frames.next()).done).toBe(false);
  appendFileSync(path, "changed again");
  await expect(frames.next()).rejects.toThrow(/changed/);
});

it("fails on unsupported, oversized, linked, empty and malformed video files", async () => {
  await expect(loadVideo("example.m3u8")).rejects.toThrow(/MP4/);
  const path = join(home, "bad.mp4"),
    link = join(home, "link.mp4");
  symlinkSync(fixture, link);
  await expect(loadVideo(link)).rejects.toThrow(/link/);
  writeFileSync(path, "");
  await expect(loadVideo(path)).rejects.toThrow(/nonempty/);
  truncateSync(path, 2 ** 31 + 1);
  await expect(loadVideo(path)).rejects.toThrow(/GiB/);
  writeFileSync(path, "#EXTM3U\n#EXTINF:1\nfile:///example.mp4");
  await expect(loadVideo(path)).rejects.toThrow(/decode/);
});

it("letterboxes a short Matroska clip with an unknown frame count and verifies the final decoded count", async () => {
  const path = join(home, "short.mkv");
  await promisify(execFile)("/usr/bin/ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-i",
    fixture,
    "-frames:v",
    "3",
    "-vf",
    "scale=240:160,setsar=1",
    "-c:v",
    "ffv1",
    "-threads",
    "1",
    path,
  ]);
  const input = await loadVideo(path);
  expect(input.view.preview).toMatchObject({
    width: 240,
    height: 160,
    scaledWidth: 640,
    scaledHeight: 427,
    top: 106,
  });
  const run = async () => {
    let count = 0;
    for await (const frame of videoFrames(input, new AbortController().signal, () => {})) {
      expect(frame.length).toBe(1228800);
      count++;
    }
    return count;
  };
  expect(await run()).toBe(3);
  input.view.frameCount = 4;
  await expect(run()).rejects.toThrow(/frame count/);
});
