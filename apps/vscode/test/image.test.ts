import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import { loadImage } from "../src/image.ts";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const fixture = join(dist, "data", "coffee.png");
const home = mkdtempSync(join(tmpdir(), "jetanvil-photo-"));
afterAll(() => rmSync(home, { force: true, recursive: true }));

it("accepts only bounded, current image actions, ignoring webview paths and bytes", () => {
  const raw = { type: "imageInput", revision: 3, path: "/private", pixels: "not an input", action: "choose" };
  for (const action of ["sample", "choose", "clear"]) {
    expect(parseMessage({ ...raw, action }, 3)).toEqual({ type: "imageInput", action });
  }
  expect(parseMessage(raw, 4)).toBeUndefined();
  for (const action of ["read", "upload", "/home", "constructor", [], null])
    expect(parseMessage({ ...raw, action }, 3)).toBeUndefined();
});

it("packages the original CC0 photo and hashes exactly the padded RGB frame", async () => {
  const { pixels, view, sample } = await loadImage(fixture, dist, true);
  expect(sample).toBe(true);
  expect(view).toMatchObject({
    name: "coffee.png",
    width: 600,
    height: 400,
    scaledWidth: 640,
    scaledHeight: 427,
    left: 0,
    top: 106,
  });
  expect(view.preview.startsWith("data:image/png;base64,")).toBe(true);
  expect(pixels.length).toBe(640 * 640 * 3);
  expect(view.sha256).toBe(createHash("sha256").update(pixels).digest("hex"));
  expect(pixels.subarray(0, 640 * 106 * 3).every((n) => n === 114)).toBe(true);
  expect(pixels.subarray(640 * 533 * 3).every((n) => n === 114)).toBe(true);
  const png = Buffer.from(view.preview.split(",")[1]!, "base64");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 427]);
  expect(png.includes(Buffer.from("eXIf"))).toBe(false);
});

it("orients a JPEG, strips metadata, preserves channel order and pins the selected bytes", async () => {
  const path = join(home, "portrait.JPG");
  await promisify(execFile)("/usr/bin/python3", [
    "-I",
    "-B",
    "-c",
    `
from PIL import Image
import sys
image=Image.new("RGB",(80,40),(245,20,5))
image.paste((5,20,245),(40,0,80,40))
exif=image.getexif()
exif[274]=6
exif[270]="private description"
image.save(sys.argv[1],quality=98,exif=exif)
`,
    path,
  ]);
  const { pixels, view, sample } = await loadImage(path, dist);
  expect(sample).toBe(false);
  expect(view).toMatchObject({
    width: 40,
    height: 80,
    scaledWidth: 320,
    scaledHeight: 640,
    left: 160,
    top: 0,
  });
  expect(
    Buffer.from(view.preview.split(",")[1]!, "base64").includes(Buffer.from("private description")),
  ).toBe(false);
  expect(JSON.stringify(view)).not.toContain(home);
  writeFileSync(path, "changed after preview");
  expect(pixels[(100 * 640 + 320) * 3]).toBeGreaterThan(220);
  expect(pixels[(540 * 640 + 320) * 3 + 2]).toBeGreaterThan(220);
  expect(view.sha256).toBe(createHash("sha256").update(pixels).digest("hex"));
  await expect(loadImage(path, dist)).rejects.toThrow(/decode/);
});

it("flattens alpha onto the letterbox color and rejects animated files", async () => {
  const path = join(home, "alpha.png");
  const animated = join(home, "animation.png");
  await promisify(execFile)("/usr/bin/python3", [
    "-I",
    "-B",
    "-c",
    `
from PIL import Image
import sys
frame = Image.new("RGBA",(2,2),(255,0,0,0))
frame.save(sys.argv[1])
frame.save(sys.argv[2], save_all=True, append_images=[Image.new("RGBA",(2,2),(0,0,255,255))])
`,
    path,
    animated,
  ]);
  expect((await loadImage(path, dist)).pixels.every((v) => v === 114)).toBe(true);
  await expect(loadImage(animated, dist)).rejects.toThrow(/decode/);
});

it("rejects links, overlong or empty files, invalid formats, and canceled reads", async () => {
  const file = join(home, "test.png");
  writeFileSync(file, "");
  await expect(loadImage(file, dist)).rejects.toThrow(/16 MiB/);
  writeFileSync(file, "<svg></svg>");
  await expect(loadImage(file, dist)).rejects.toThrow(/decode/);
  truncateSync(file, 16 * 1024 * 1024 + 1);
  await expect(loadImage(file, dist)).rejects.toThrow(/16 MiB/);
  const link = join(home, "link.jpg");
  symlinkSync(fixture, link);
  await expect(loadImage(link, dist)).rejects.toThrow(/readable/);
  await expect(loadImage("example.tif", dist)).rejects.toThrow(/JPEG/);
  await expect(loadImage(fixture, dist, false, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});
