import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { fields } from "./jobs.ts";

export type CaptureSource =
  | { kind: "usb" | "csi"; fps: number; device: number }
  | { kind: "rtsp"; fps: number; url: string }
  | { kind: "sample"; fps: number };

function validUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1024) return false;
  // Validate the exact string the remote decoder receives. URL normalization
  // can silently accept credentials, whitespace or noncanonical IP addresses.
  const match = /^rtsp:\/\/([A-Za-z0-9.-]{1,253})(?::([1-9]\d{0,4}))?(?:\/[A-Za-z0-9_./~-]*)?$/.exec(value);
  if (!match || (match[2] && Number(match[2]) > 65535)) return false;
  const host = match[1]!;
  if (/^[0-9.]+$/.test(host)) return isIPv4(host);
  return host.split(".").every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

function integer(value: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum;
}

export function validateCaptureSource(input: unknown): CaptureSource {
  if (fields(input, ["kind", "fps", "device", "url"])) {
    const { kind, fps, device, url } = input;
    if (integer(fps, 1, 30)) {
      if (kind === "sample" && fields(input, ["kind", "fps"])) return { kind, fps };
      if (kind === "rtsp" && !("device" in input) && validUrl(url)) return { kind, fps, url };
      if ((kind === "usb" || kind === "csi") && !("url" in input) && integer(device, 0, 63))
        return { kind, fps, device };
    }
  }
  throw new Error(
    "Invalid capture source. Use 1–30 FPS, device 0–63 or an RTSP URL without credentials, query or fragment.",
  );
}

export type LiveFrame = { pixels: Uint8Array; dropped: number; reconnects: number; ageMs: number };
export type Counters = Pick<LiveFrame, "dropped" | "reconnects">;
const padding = Buffer.alloc(640 * 140 * 3, 114);
const pixelBytes = 640 * 360 * 3;

export function decodeLive(input: unknown, sha256: string, previous: Counters): LiveFrame {
  if (
    !fields(input, ["rgb", "dropped", "reconnects", "ageMs"]) ||
    !integer(input.dropped, previous.dropped) ||
    !integer(input.reconnects, previous.reconnects) ||
    !integer(input.ageMs, 0) ||
    typeof input.rgb !== "string" ||
    input.rgb.length !== (pixelBytes * 4) / 3
  )
    throw new Error("Invalid live frame or capture counters.");
  const pixels = Buffer.from(input.rgb, "base64");
  if (
    pixels.length !== pixelBytes ||
    pixels.toString("base64") !== input.rgb ||
    createHash("sha256").update(padding).update(pixels).update(padding).digest("hex") !== sha256
  )
    throw new Error("Live preview pixels do not match the inference frame.");
  return { pixels, dropped: input.dropped, reconnects: input.reconnects, ageMs: input.ageMs };
}
