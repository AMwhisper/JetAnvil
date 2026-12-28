import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ImageView } from "./protocol.ts";

const maxBytes = 16 * 1024 * 1024;
const edge = 640;
const frameBytes = edge * edge * 3;

export type ImageInput = { view: ImageView; pixels: Uint8Array; sample: boolean };

async function readSnapshot(path: string) {
  if (!/\.(png|jpe?g)$/i.test(path)) throw new Error("Select a PNG or JPEG image.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => {
      throw new Error("Choose a readable image file, not a link.");
    },
  );
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes)
      throw new Error("Choose a nonempty image file up to 16 MiB.");
    const bytes = Buffer.alloc(Number(stat.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("The image changed while being read.");
      offset += bytesRead;
    }
    if ((await file.stat({ bigint: true })).ctimeNs !== stat.ctimeNs)
      throw new Error("The image changed while being read.");
    return bytes;
  } finally {
    await file.close();
  }
}

function decode(bytes: Buffer, dist: string, signal?: AbortSignal): Promise<Buffer> {
  // The helper receives only the chosen bytes. Keep codec memory, time and
  // output bounded independently of the VS Code extension process.
  return new Promise((resolve, reject) => {
    const child = execFile(
      "/usr/bin/python3",
      ["-I", "-B", join(dist, "image.py")],
      {
        encoding: "buffer",
        env: { LC_ALL: "C.UTF-8" },
        cwd: "/",
        maxBuffer: 3 * 1024 * 1024,
        timeout: 15000,
        killSignal: "SIGKILL",
        signal,
      },
      (error, stdout) => {
        if (!error) return resolve(stdout);
        reject(
          new Error(
            error.code === 2 || error.code === "ENOENT"
              ? "Image input requires /usr/bin/python3 and python3-pil on the VS Code workspace host."
              : "Cannot decode the image. Choose a single PNG or JPEG up to 16 megapixels.",
          ),
        );
      },
    );
    // If the child rejects its input, its exit code carries the actionable error.
    child.stdin?.on("error", () => {}).end(bytes);
  });
}

/** Take one local snapshot. Running uses exactly the pixels the user saw,
 * never a second read of a potentially changed path. */
export async function loadImage(
  path: string,
  dist: string,
  sample = false,
  signal?: AbortSignal,
): Promise<ImageInput> {
  signal?.throwIfAborted();
  const data = await decode(await readSnapshot(path), dist, signal);
  const pixels = data.subarray(8, 8 + frameBytes);
  const preview = data.subarray(8 + frameBytes);
  if (pixels.length !== frameBytes || preview.length < 24 || preview.readUInt32BE(0) !== 0x89504e47)
    throw new Error("Invalid decoded image.");
  const width = data.readUInt16BE(0),
    height = data.readUInt16BE(2);
  const scaledWidth = data.readUInt16BE(4),
    scaledHeight = data.readUInt16BE(6);
  if (
    !width ||
    !height ||
    !scaledWidth ||
    !scaledHeight ||
    Math.max(scaledWidth, scaledHeight) !== edge ||
    preview.readUInt32BE(16) !== scaledWidth ||
    preview.readUInt32BE(20) !== scaledHeight
  )
    throw new Error("Invalid decoded dimensions.");
  return {
    sample,
    pixels,
    view: {
      name: basename(path).replace(/[\p{Cc}\p{Cf}]/gu, "_"),
      width,
      height,
      scaledWidth,
      scaledHeight,
      left: Math.floor((edge - scaledWidth) / 2),
      top: Math.floor((edge - scaledHeight) / 2),
      sha256: createHash("sha256").update(pixels).digest("hex"),
      preview: "data:image/png;base64," + preview.toString("base64"),
    },
  };
}
