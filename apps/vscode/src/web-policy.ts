import { isWebPath, type ResolvedWebApp } from "@jetanvil/core";
import { LocalPortBusy, type PortForwards } from "@jetanvil/controller";
import type { ExplorerRow } from "./protocol.ts";

export function webOwner(row: ExplorerRow) {
  const app = row.app;
  if (app && ["starting", "running", "stopping"].includes(app.status))
    return { pid: app.pid, identity: ["app", app.sessionId, app.pid, app.releaseId].join("/") };
  const svc = row.service?.status;
  if (svc?.pid && svc.state === "active")
    return { pid: svc.pid, identity: ["service", svc.pid, svc.releaseId].join("/") };
  return { pid: undefined, identity: "external" };
}

export function localAddress(app: ResolvedWebApp, port: number, route?: string) {
  const path =
    route === undefined ? app.path : Object.hasOwn(app.routes, route) ? app.routes[route] : undefined;
  if (!path || !isWebPath(path) || !validLocalPort(port)) throw Error("Invalid application route or port.");
  return app.protocol + "://127.0.0.1:" + port + path;
}

export function validLocalPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export async function bindApp(
  forwards: Pick<PortForwards, "start" | "startAvailable">,
  device: number,
  preferred: number | undefined,
  reserved: ReadonlySet<number>,
  conflict: () => Promise<"once" | "save" | undefined>,
) {
  if (!preferred) return { port: await forwards.startAvailable(device, reserved), save: true };
  try {
    return { port: await forwards.start(preferred, device), save: false };
  } catch (error) {
    if (!(error instanceof LocalPortBusy)) throw error;
    const choice = await conflict();
    if (!choice) return;
    return {
      port: await forwards.startAvailable(device, new Set([...reserved, preferred])),
      save: choice === "save",
    };
  }
}
