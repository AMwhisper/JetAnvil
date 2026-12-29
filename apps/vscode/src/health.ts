import { randomBytes } from "node:crypto";
import type { ServiceDiagnostic, ServiceOrchestration } from "@jetanvil/controller";
import type { DiagnosticEventView, ExplorerRow, ServiceAlertView } from "./protocol.ts";

type Explanation = [title: string, detail: string, hint: string];
type Notice = {
  key: string;
  revision: string;
  title: string;
  severity: DiagnosticEventView["severity"];
};
type Observation = {
  revision: string;
  latest?: string;
  alert?: ServiceAlertView;
};

// Use the installed policy, never a possibly edited workspace profile. No HTTP
// body, exception text, command line or log line belongs in a notification.
function explain(event: ServiceDiagnostic, policy: ServiceOrchestration, rows: ExplorerRow[]): Explanation {
  const h = policy.health;
  const http = event.httpStatus ? "HTTP " + event.httpStatus + " · " : "";
  switch (event.code) {
    case "ready":
      return ["Service ready", "The application passed its readiness check.", ""];
    case "recovered":
      return ["Service recovered", "The application passed its health check again.", ""];
    case "dependency": {
      const upstream = policy.dependsOn[event.dependency ?? -1];
      const match =
        upstream &&
        rows.find(
          (r) =>
            r.projectId === upstream.projectId &&
            r.environment === upstream.environment &&
            r.directory === upstream.directory,
        );
      const label = match?.alias ?? upstream?.projectId ?? "An upstream service";
      return [
        "Waiting for dependency",
        label + " is not ready.",
        "Check the upstream service and its health timeline first.",
      ];
    }
    case "startup-timeout":
      return [
        "Startup timed out",
        "Readiness took longer than " + h.timeoutSeconds + " s.",
        "Check dependencies, earlier probe failures and the startup time budget.",
      ];
    case "process-exit":
      return [
        "Application exited",
        event.exitCode === undefined
          ? "The process exited unexpectedly."
          : event.exitCode < 0
            ? "Terminated by signal " + -event.exitCode + "."
            : "Exit code " + event.exitCode + ".",
        "Check the service logs and the pinned application release.",
      ];
    case "process-unavailable":
      return [
        "Process unavailable",
        "The supervisor lost the application process.",
        "Check the service logs for an early exit or resource limit.",
      ];
    case "launch-failed":
      return [
        "Launch failed",
        "The supervisor could not launch the application.",
        "Verify the release, runtime entry and Python environment.",
      ];
    case "tcp-connect":
    case "http-connect":
      return [
        event.code === "tcp-connect" ? "TCP connection failed" : "HTTP connection failed",
        "Could not connect to 127.0.0.1:" + h.port + ".",
        "Verify the listener and the installed port.",
      ];
    case "http-timeout":
      return [
        "Health request timed out",
        "The local HTTP probe exceeded its deadline.",
        "Check for a blocked request handler or overloaded event loop.",
      ];
    case "http-status":
      return [
        "Unexpected HTTP status",
        http + "The endpoint must return 200.",
        "Verify the route and inspect the application logs. Redirects are not followed.",
      ];
    case "http-invalid":
      return [
        "Invalid HTTP response",
        http + "The response was incomplete or unsupported.",
        "Check the HTTP framing and use an uncompressed JSON body.",
      ];
    case "http-too-large":
      return [
        "Health response too large",
        http + "The response exceeded the probe limit.",
        "Return a small health object with a body of at most 16 KiB.",
      ];
    case "json-invalid":
      return [
        "Invalid health JSON",
        http + "The response was not a valid JSON object.",
        "Return one UTF-8 JSON object with unique keys.",
      ];
    case "json-field":
      return [
        "Missing health field",
        http + "The expected top-level string field was absent or had the wrong type.",
        "Check the field name, case and value type in the installed policy.",
      ];
    case "json-mismatch":
      return [
        "Application reported an unexpected status",
        http + "The JSON value did not match the installed health policy.",
        "Check the application's internal dependencies and expected readiness value.",
      ];
    case "heartbeat-missing":
      return [
        "No heartbeat received",
        "The main process has not reported progress.",
        "Send ok through JETANVIL_HEARTBEAT_FD after a successful work cycle.",
      ];
    case "heartbeat-stale":
      return [
        "Heartbeat expired",
        "No recent progress within " + h.maxAgeSeconds + " s.",
        "Check for a stalled work loop or a heartbeat interval longer than the allowed age.",
      ];
  }
}

function diagnosticEvent(
  event: ServiceDiagnostic,
  policy: ServiceOrchestration,
  rows: ExplorerRow[],
): DiagnosticEventView {
  const [title, detail, hint] = explain(event, policy, rows);
  const { id, at, state, failures } = event;
  const severity =
    state === "unhealthy" || event.code === "startup-timeout"
      ? "error"
      : state === "healthy"
        ? "info"
        : "warning";
  return { id, at, state, failures, severity, title, detail, hint };
}

/** Acknowledgment belongs to this SSH session, installation and fault only.
 * A transient inspection error cannot erase it or manufacture a recovery. */
export class HealthAlerts {
  private session?: object;
  private seen = new Map<string, Observation>();

  acknowledge(key: string, id: string) {
    const alert = this.seen.get(key)?.alert;
    if (!alert || alert.acknowledged || alert.id !== id) return false;
    this.seen.get(key)!.alert = { ...alert, acknowledged: true };
    return true;
  }

  decorate(rows: ExplorerRow[], session: object | undefined, settled: boolean) {
    const notices: Notice[] = [];
    if (session !== this.session) {
      this.seen.clear();
      this.session = session;
    }
    if (!session) return notices;
    const next = new Map<string, Observation>();
    for (const { key, member, service } of rows) {
      if (!member) continue;
      const saved = this.seen.get(key);
      const status = service?.status;
      if (!service || !status) {
        if (saved) next.set(key, saved);
        continue;
      }
      const { revision, health, orchestration: policy } = status;
      if (!revision || !policy || !health) continue;
      const before = saved?.revision === revision ? saved : undefined;
      const previous = before?.alert;
      const events = (status.diagnostics ?? []).map((e) => diagnosticEvent(e, policy, rows)).reverse();
      const latest = events[0];
      const failed = status.state === "failed" || health.state === "unhealthy";
      const pending = health.state === "starting" && latest?.state === "unhealthy";
      const active = failed || pending || health.state === "degraded" || health.state === "waiting";
      let alert: ServiceAlertView | undefined;
      if (active) {
        const cause = latest && latest.state !== "healthy" ? latest : undefined;
        const severity = failed || pending || cause?.severity === "error" ? "error" : "warning";
        const title =
          cause?.title ??
          (failed
            ? "Service unhealthy"
            : health.state === "waiting"
              ? "Waiting for dependency"
              : "Service degraded");
        const id = cause?.id ?? (previous?.title === title ? previous.id : randomBytes(8).toString("hex"));
        const repeated = previous?.id === id && previous.severity === severity;
        alert = {
          id,
          severity,
          title,
          at: cause?.at ?? (repeated ? previous.at : (health.checkedAt ?? Date.now())),
          detail: cause?.detail ?? "No matching diagnostic event is available.",
          hint:
            cause?.hint ??
            "Check the service logs. Update older services while stopped to enable diagnostics.",
          acknowledged: repeated && previous.acknowledged,
        };
        if (!repeated) notices.push({ key, revision, title, severity });
      } else if (
        health.state === "healthy" &&
        before &&
        (previous ||
          (before.latest && before.latest !== latest?.id && status.diagnostics?.at(-1)?.code === "recovered"))
      ) {
        notices.push({ key, revision, title: "Service recovered", severity: "info" });
      }
      service.diagnostics = { events, alert };
      next.set(key, { revision, latest: latest?.id, alert });
    }
    // Intermediate group operations can legitimately show waiting or starting.
    if (!settled) return [];
    this.seen = next;
    return notices;
  }
}
