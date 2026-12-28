import { window } from "vscode";
import { validateCaptureSource, type CaptureSource } from "@jetanvil/controller";

export async function pickStreamFps(current: number) {
  const value = await window.showInputBox({
    title: "JetAnvil · Limit live inference FPS",
    prompt: "Maximum frames processed per second (1–30). Slower links skip older camera frames.",
    value: String(current),
    validateInput: (text) =>
      /^(?:[1-9]|[12][0-9]|30)$/.test(text) ? undefined : "Enter a whole number from 1 to 30.",
  });
  return value ? Number(value) : undefined;
}

export async function pickCapture(host: string, fps: number): Promise<CaptureSource | undefined> {
  const option = await window.showQuickPick(
    [
      { label: "USB camera", description: "V4L2 · /dev/videoN", sourceKind: "usb" as const },
      { label: "CSI camera", description: "Jetson · Argus sensor", sourceKind: "csi" as const },
      { label: "RTSP stream", description: "RTSP over TCP · no credentials", sourceKind: "rtsp" as const },
    ],
    {
      title: "JetAnvil · Live source on " + host,
      placeHolder: "The SSH host opens the source when you start the stream.",
    },
  );
  if (!option) return;
  const kind = option.sourceKind;
  if (kind === "rtsp") {
    const url = await window.showInputBox({
      title: "JetAnvil · RTSP on " + host,
      placeHolder: "rtsp://camera.local:8554/live",
      prompt:
        "Use a trusted RTSP endpoint reachable from the SSH host. No credentials, tokens or query parameters.",
      validateInput: (value) => {
        try {
          validateCaptureSource({ kind, fps, url: value });
        } catch {
          return "Enter rtsp://host[:port]/path without credentials, query parameters or fragments.";
        }
      },
    });
    return url ? validateCaptureSource({ kind, fps, url }) : undefined;
  }
  const number = await window.showInputBox({
    title: "JetAnvil · " + option.label + " on " + host,
    prompt:
      kind === "usb"
        ? "Device number, e.g. 0 for /dev/video0"
        : "Argus sensor ID, e.g. 0 for the first CSI camera",
    value: "0",
    validateInput: (v) =>
      /^(?:[0-9]|[1-5][0-9]|6[0-3])$/.test(v) ? undefined : "Enter a device number from 0 to 63.",
  });
  return number ? validateCaptureSource({ kind, fps, device: Number(number) }) : undefined;
}
