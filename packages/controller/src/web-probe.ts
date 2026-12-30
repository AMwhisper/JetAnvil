import { isWebPath } from "@jetanvil/core";
import { fields } from "./jobs.ts";

export type WebProbeRequest = {
  port: number;
  /** PID of the active application, process supervisor or debug adapter. */
  pid?: number;
  protocol?: "http" | "https";
  readiness?: "tcp" | "http";
  path?: string;
};
export type WebProbeResult = {
  status: "offline" | "unverified" | "verified" | "wrong-owner" | "not-ready";
  /** A listener was found on all IPv4 interfaces. */
  wildcard: boolean;
  pid?: number;
  httpStatus?: number;
};
export type HeadlessDiagnostics = {
  display: "connected" | "disconnected" | "unknown";
  session: "x11" | "wayland" | "unknown";
  virtualDisplay: boolean;
  bootTarget?: string;
  userManager: boolean;
  ssh: boolean;
};

function pidNumber(pid: unknown): pid is number {
  return Number.isInteger(pid) && typeof pid === "number" && pid > 0 && pid <= 0x7fffffff;
}

export function webProbeRequest(input: WebProbeRequest) {
  const { port, pid, protocol = "http", readiness = "tcp", path = "/" } = input;
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (pid !== undefined && !pidNumber(pid)) ||
    (protocol !== "http" && protocol !== "https") ||
    (readiness !== "tcp" && readiness !== "http") ||
    !isWebPath(path)
  )
    throw Error("Invalid Web application probe.");
  return { port, pid, protocol, readiness, path };
}

export function webProbeResult(value: unknown, request: WebProbeRequest): WebProbeResult {
  const invalid = () => Error("Invalid Web application probe result.");
  if (!fields(value, ["status", "wildcard", "pid", "httpStatus"])) throw invalid();
  const { status, wildcard, pid, httpStatus } = value;
  if (
    (status !== "verified" &&
      status !== "offline" &&
      status !== "wrong-owner" &&
      status !== "not-ready" &&
      status !== "unverified") ||
    typeof wildcard !== "boolean" ||
    (pid !== undefined && (!pidNumber(pid) || !request.pid)) ||
    (status === "verified" && pid === undefined) ||
    (status === "wrong-owner" && !request.pid) ||
    ((status === "wrong-owner" || status === "offline" || status === "unverified") && pid !== undefined) ||
    (httpStatus !== undefined &&
      (request.readiness !== "http" ||
        typeof httpStatus !== "number" ||
        !Number.isInteger(httpStatus) ||
        httpStatus < 100 ||
        httpStatus > 599)) ||
    ((status === "verified" || status === "unverified") &&
      request.readiness === "http" &&
      (httpStatus === undefined || httpStatus < 200 || (httpStatus >= 400 && httpStatus !== 401)))
  )
    throw invalid();
  return { status, wildcard, ...(pid && { pid }), ...(httpStatus && { httpStatus }) };
}

export function headlessDiagnostics(value: unknown): HeadlessDiagnostics {
  const invalid = () => Error("Invalid headless diagnostics.");
  if (!fields(value, ["display", "session", "virtualDisplay", "bootTarget", "userManager", "ssh"]))
    throw invalid();
  const { display, session, virtualDisplay, bootTarget, userManager, ssh } = value;
  if (
    (display !== "connected" && display !== "disconnected" && display !== "unknown") ||
    (session !== "x11" && session !== "wayland" && session !== "unknown") ||
    typeof virtualDisplay !== "boolean" ||
    typeof userManager !== "boolean" ||
    typeof ssh !== "boolean" ||
    (bootTarget !== undefined &&
      (typeof bootTarget !== "string" || !/^[a-zA-Z0-9_.@-]{1,80}\.target$/.test(bootTarget)))
  )
    throw invalid();
  return { display, session, virtualDisplay, userManager, ssh, ...(bootTarget && { bootTarget }) };
}
