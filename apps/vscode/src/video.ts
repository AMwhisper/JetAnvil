import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { crc32, deflate as compress } from "node:zlib";
import type { ImageView, VideoView } from "./protocol.ts";

const deflate = promisify(compress);
const edge = 640;
const maxPixels = 16 * 1024 * 1024;
const changed = "Video changed. Choose the video again.";
const invalid = "Cannot decode this video. Select a supported local video up to 16 megapixels per frame.";
const inputOptions = [
  "-v",
  "error",
  "-max_alloc",
  "134217728",
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,matroska,webm,avi",
  "-max_pixels",
  String(maxPixels),
];
const source = "/proc/self/fd/3";
export type VideoInput = { path: string; sample: boolean; view: VideoView };

async function snapshot(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!/\.(mp4|m4v|mov|mkv|webm|avi)$/i.test(path))
    throw new Error("Select an MP4, M4V, MOV, MKV, WebM or AVI video.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => {
      throw new Error("Choose a readable video file, not a link.");
    },
  );
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.size < 1 || stat.size > 2 ** 31)
      throw new Error("Choose a nonempty video file up to 2 GiB.");
    const check = async () => {
      signal?.throwIfAborted();
      if ((await file.stat({ bigint: true })).ctimeNs !== stat.ctimeNs) throw new Error(changed);
    };
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(1024 * 1024);
    const size = Number(stat.size);
    for (let offset = 0; offset < size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(size - offset, buffer.length), offset);
      if (!bytesRead) throw new Error(changed);
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    await check();
    return { file, check, sha256: hash.digest("hex") };
  } catch (error) {
    await file.close();
    throw error;
  }
}

// Inherit just the read-only descriptor. No path interpolation, network inputs,
// playlists or user-supplied codec options. Pause the watchdog during SSH waits.
async function* output(
  file: FileHandle,
  tool: "ffmpeg" | "ffprobe",
  args: string[],
  signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  signal?.throwIfAborted();
  const child = spawn("/usr/bin/" + tool, [...inputOptions, ...args], {
    stdio: ["ignore", "pipe", "ignore", file.fd],
    cwd: "/",
    env: { LC_ALL: "C.UTF-8" },
  });
  let missing = false;
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => {
      missing = true;
    });
    child.once("close", resolve);
  });
  const kill = () => {
    child.kill("SIGKILL");
  };
  signal?.addEventListener("abort", kill, { once: true });
  let timer = setTimeout(kill, 15000);
  try {
    for await (const chunk of child.stdout!) {
      clearTimeout(timer);
      signal?.throwIfAborted();
      yield chunk;
      timer = setTimeout(kill, 15000);
    }
    const status = await closed;
    signal?.throwIfAborted();
    if (missing) throw new Error("Install ffmpeg and ffprobe in /usr/bin on the VS Code workspace host.");
    if (status !== 0) throw new Error(invalid);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
    kill();
    await closed;
  }
}

function positive(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function probe(file: FileHandle, signal?: AbortSignal) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of output(
    file,
    "ffprobe",
    ["-select_streams", "V:0", "-show_streams", "-show_format", "-of", "json", source],
    signal,
  )) {
    if ((size += chunk.length) > 256 * 1024) throw new Error(invalid);
    chunks.push(chunk);
  }
  const { streams, format } = JSON.parse(Buffer.concat(chunks).toString());
  const stream = streams?.[0];
  let width = positive(stream?.width),
    height = positive(stream?.height);
  if (
    !width ||
    !height ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width * height > maxPixels
  )
    throw new Error(invalid);
  const rotation = Number(
    stream.side_data_list?.find((data: { rotation?: number }) => data.rotation !== undefined)?.rotation ??
      stream.tags?.rotate ??
      0,
  );
  if (rotation % 90 !== 0) throw new Error(invalid);
  const [num, den] = String(stream.sample_aspect_ratio).split(":");
  let ratio = (width / height) * (positive(Number(num) / Number(den)) ?? 1);
  if (rotation % 180) {
    [width, height] = [height, width];
    ratio = 1 / ratio;
  }
  const scaledWidth = Math.max(1, Math.round(edge * Math.min(ratio, 1)));
  const scaledHeight = Math.max(1, Math.round(edge * Math.min(1 / ratio, 1)));
  const [n, d] = String(stream.avg_frame_rate).split("/");
  const sourceFps = positive(Number(n) / Number(d));
  if (sourceFps !== null && sourceFps <= 1 / 60)
    throw new Error("Video exceeds the one-minute frame timeout.");
  const durationMs = positive(Number(stream.duration ?? format?.duration) * 1000);
  const frameCount = positive(stream.nb_frames);
  if ((durationMs ?? 0) > 1800000 || (frameCount ?? 0) > 100000)
    throw new Error("Choose a video up to 30 minutes and 100,000 frames.");
  return {
    sourceFps,
    durationMs,
    frameCount,
    geometry: {
      width,
      height,
      scaledWidth,
      scaledHeight,
      left: Math.floor((edge - scaledWidth) / 2),
      top: Math.floor((edge - scaledHeight) / 2),
    },
  };
}

// Encode the exact unpadded RGB bytes for the webview without a second decode.
function pngChunk(type: string, data: Buffer) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}
export async function encodePreview(rgb: Buffer, width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3,
    rows = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) rgb.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return (
    "data:image/png;base64," +
    Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      pngChunk("IHDR", header),
      pngChunk("IDAT", await deflate(rows, { level: 1 })),
      pngChunk("IEND", Buffer.alloc(0)),
    ]).toString("base64")
  );
}

async function* decode(
  file: FileHandle,
  geometry: Awaited<ReturnType<typeof probe>>["geometry"],
  name: string,
  first: boolean,
  signal?: AbortSignal,
) {
  const { scaledWidth: w, scaledHeight: h, left, top } = geometry;
  const args = [
    "-nostdin",
    "-xerror",
    "-threads",
    "2",
    "-filter_threads",
    "1",
    "-i",
    source,
    "-map",
    "0:V:0",
    "-an",
    "-sn",
    "-dn",
    "-vsync",
    "0",
    "-vf",
    `scale=${w}:${h}:flags=bilinear,setsar=1`,
    ...(first ? ["-frames:v", "1"] : []),
    "-pix_fmt",
    "rgb24",
    "-threads",
    "1",
    "-f",
    "rawvideo",
    "pipe:1",
  ];
  const rgb = Buffer.alloc(w * h * 3);
  let offset = 0,
    count = 0;
  for await (const chunk of output(file, "ffmpeg", args, signal)) {
    for (let start = 0; start < chunk.length;) {
      signal?.throwIfAborted();
      const copied = chunk.copy(rgb, offset, start);
      start += copied;
      offset += copied;
      if (offset < rgb.length) continue;
      offset = 0;
      if (++count > 100000) throw new Error("Video exceeds 100,000 frames.");
      const pixels = Buffer.alloc(edge * edge * 3, 114);
      for (let y = 0; y < h; y++) rgb.copy(pixels, ((y + top) * edge + left) * 3, y * w * 3, (y + 1) * w * 3);
      const image = {
        name,
        ...geometry,
        sha256: createHash("sha256").update(pixels).digest("hex"),
        preview: await encodePreview(rgb, w, h),
      };
      yield { image, pixels };
    }
  }
  if (offset || !count) throw new Error(invalid);
}

export async function loadVideo(path: string, sample = false, signal?: AbortSignal): Promise<VideoInput> {
  const { file, sha256, check } = await snapshot(path, signal);
  try {
    const { geometry, ...metadata } = await probe(file, signal);
    const name = basename(path).replace(/[\p{Cc}\p{Cf}]/gu, "_");
    let preview: ImageView | undefined;
    for await (const frame of decode(file, geometry, name, true, signal)) preview = frame.image;
    await check();
    if (!preview) throw new Error(invalid);
    return { path, sample, view: { name, sha256, ...metadata, preview, timeMs: 0, fps: null, history: [] } };
  } finally {
    await file.close();
  }
}

export async function* videoFrames(
  input: VideoInput,
  signal: AbortSignal,
  onDecoded: (preview: ImageView) => void,
) {
  const { file, sha256, check } = await snapshot(input.path, signal);
  try {
    const { view } = input;
    if (sha256 !== view.sha256) throw new Error(changed);
    let next = 0,
      count = 0;
    const { width, height, scaledWidth, scaledHeight, left, top } = view.preview;
    for await (const frame of decode(
      file,
      { width, height, scaledWidth, scaledHeight, left, top },
      view.name,
      false,
      signal,
    )) {
      count++;
      if (count === 1 && frame.image.sha256 !== view.preview.sha256) throw new Error(changed);
      const wait = next - performance.now();
      if (wait > 0) await delay(wait, undefined, { signal });
      await check();
      next = performance.now() + (view.sourceFps ? 1000 / view.sourceFps : 0);
      onDecoded(frame.image);
      yield frame.pixels;
    }
    await check();
    if (view.frameCount && count !== view.frameCount)
      throw new Error("Video frame count differs from its metadata.");
  } finally {
    await file.close();
  }
}
