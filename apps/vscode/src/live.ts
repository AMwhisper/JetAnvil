import { randomBytes } from "node:crypto";
import { validateCaptureSource, type CaptureSource, type VideoFrame } from "@jetanvil/controller";
import type { VideoView } from "./protocol.ts";
import { encodePreview } from "./video.ts";

// Only the extension host and the selected SSH Runner see the capture endpoint.
// Receipt identity is independent of the URL and never re-opens a camera on verify.
export type LiveInput = { capture: CaptureSource; sample: boolean; view: VideoView };
export function liveInput(source: CaptureSource): LiveInput {
  const capture = validateCaptureSource(source);
  const { kind, fps } = capture;
  const name =
    kind === "sample"
      ? "Live test pattern"
      : kind === "rtsp"
        ? "RTSP stream"
        : kind === "usb"
          ? "USB · /dev/video" + capture.device
          : "CSI · Sensor " + capture.device;
  const view: VideoView = {
    name,
    sha256: randomBytes(32).toString("hex"),
    sourceFps: null,
    frameCount: null,
    durationMs: null,
    preview: {
      name,
      sha256: "",
      preview: "",
      width: 640,
      height: 360,
      scaledWidth: 640,
      scaledHeight: 360,
      left: 0,
      top: 140,
    },
    timeMs: 0,
    fps: null,
    history: [],
    live: {
      kind,
      fps,
      label: name,
      dropped: 0,
      reconnects: 0,
      ageMs: null,
      stopping: false,
      reconnecting: false,
    },
  };
  return { capture, sample: kind === "sample", view };
}

export async function liveFrame(view: VideoView, event: VideoFrame) {
  const { live, ...frame } = event;
  if (!live || !view.live) throw new Error("Missing live camera frame.");
  const { pixels, dropped, reconnects, ageMs } = live;
  if (pixels.byteLength !== 640 * 360 * 3) throw new Error("Invalid capture dimensions.");
  const preview = await encodePreview(
    Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    640,
    360,
  );
  return {
    frame,
    preview: { ...view.preview, sha256: frame.imageSha256, preview },
    live: { ...view.live, dropped, reconnects, ageMs, reconnecting: false },
  };
}
