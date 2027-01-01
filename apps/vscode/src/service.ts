import { isDeepStrictEqual } from "node:util";
import type { ProjectTarget, ServiceOrchestration, ServiceStatus, SSHConnection } from "@jetanvil/controller";
import { serviceRunning } from "./protocol.ts";
import type { ExplorerRow, ServiceMessage, ServiceView } from "./protocol.ts";
import type { ProjectDelivery } from "./project-delivery.ts";
import { deployedProcessRequest } from "./process-request.ts";
import type { ReleaseHistory } from "./release-history.ts";

type Channel = Pick<
  SSHConnection,
  | "projectHistory"
  | "serviceStatus"
  | "installService"
  | "controlService"
  | "serviceLogs"
  | "verifyRelease"
  | "rollbackRelease"
>;

export function serviceInstallBlock(row: ExplorerRow, delivery: ProjectDelivery) {
  if (!row.active || row.key !== delivery.key) return "Set this project as the active target to install or update a service.";
  if (delivery.view.override)
    return "Save the deployment directory in jetanvil.yaml and clear the temporary override first.";
  if (delivery.view.blocked) return delivery.view.blocked;
  if (delivery.ros?.view.blocked) return delivery.ros.view.blocked;
  if (row.busy || (row.app && ["starting", "running", "stopping"].includes(row.app.status)))
    return "Stop the running application before installing a service.";
  const { runtime } = delivery.settings;
  if (!runtime?.entry || !["python", "binary", "ros2"].includes(runtime.type ?? ""))
    return "Set a Python, binary or ROS 2 runtime in jetanvil.yaml.";
  if (
    row.service?.plan?.health.type === "heartbeat" &&
    Object.hasOwn(runtime.env ?? {}, "JETANVIL_HEARTBEAT_FD")
  )
    return "Remove the reserved JETANVIL_HEARTBEAT_FD variable from the runtime.";
  const deployed = row.history?.releases.find((r) => r.releaseId === row.releaseId);
  if (
    row.integrity !== "verified" ||
    !row.releaseId ||
    row.releaseId !== row.history?.current ||
    !deployed ||
    !["source", "locked"].includes(deployed.kind)
  )
    return "Deploy and verify a source-only or Python-locked release first.";
}

/** Webview inputs never choose a unit name, installation revision, path or command. */
export function allowedServiceAction(intent: ServiceMessage, row: ExplorerRow, dirty: boolean) {
  if (!row.member || !row.directory || row.key !== intent.key) return false;
  const { status, busy, installBlocked, logs } = row.service ?? {};
  if (busy) return false;
  if (row.service?.temporary && ["enable", "disable", "linger"].includes(intent.action)) return false;
  if (intent.action === "refresh") return true;
  if (intent.action === "clearLogs") return !!logs;
  if (!status?.available) return false;
  const running = serviceRunning(status);
  if (intent.action === "install")
    return (
      !dirty &&
      row.active &&
      !installBlocked &&
      !running &&
      row.integrity === "verified" &&
      intent.releaseId === row.releaseId &&
      row.history?.current === intent.releaseId
    );
  if (!status.revision) return false;
  switch (intent.action) {
    case "start":
      return (
        !row.service?.startBlocked &&
        !running &&
        !row.busy &&
        !(row.app && ["starting", "running", "stopping"].includes(row.app.status))
      );
    case "stop":
      return ["active", "activating", "failed"].includes(status.state);
    case "restart":
      return !row.service?.startBlocked && status.state === "active";
    case "enable":
      return !status.enabled && status.state !== "deactivating";
    case "disable":
      return status.enabled && status.state !== "deactivating";
    case "remove":
      return !row.service?.removeBlocked && !running && !status.enabled;
    case "linger":
      return status.linger === false;
    case "logs":
      return true;
  }
}

function checkSummary(health: ServiceOrchestration["health"]) {
  switch (health.type) {
    case "heartbeat":
      return "Heartbeat within " + health.maxAgeSeconds + " s";
    case "http":
      return `GET http://127.0.0.1:${health.port}${health.path} · JSON ${health.jsonField} = ${health.expected}`;
    case "tcp":
      return "TCP 127.0.0.1:" + health.port;
    case "process":
      return "Process check";
  }
}

export function servicePrompt(
  intent: ServiceMessage,
  status: ServiceStatus,
  delivery: ProjectDelivery,
  view?: ServiceView,
  nodes?: readonly string[],
) {
  switch (intent.action) {
    case "install": {
      const runtime = delivery.settings.runtime!;
      // The service runs the deployed release, so its programs count and not those of the local build.
      const node = !!delivery.ros?.program && !!nodes?.includes(delivery.ros.program);
      return {
        label: status.revision ? "Update service" : "Install service",
        detail: [
          runtime.type + " · " + runtime.entry,
          ...(node
            ? ["Python packages of this release"]
            : runtime.type === "python"
              ? []
              : ["Check libraries with the device loader"]),
          ...(delivery.ros?.summary ? [delivery.ros.summary] : []),
          intent.releaseId.slice(0, 12),
          (runtime.args?.length ?? 0) + " arguments",
          Object.keys(runtime.env ?? {}).length + " variables",
          ...(view?.plan
            ? [
                checkSummary(view.plan.health),
                "After " + (view.dependencies?.join(", ") || "no dependencies"),
              ]
            : status.orchestration
              ? ["Remove health checks and dependencies"]
              : []),
          intent.restart === "on-failure" ? "Restart on failure" : "No automatic restart",
        ].join(" · "),
        warning:
          "Store the saved runtime and environment privately on the host? Only install trusted releases.",
      };
    }
    case "remove":
      return {
        label: "Remove service",
        warning: "Remove this disabled unit and its launch settings? Keep deployments and logs.",
      };
    case "linger":
      return {
        label: "Enable lingering",
        warning:
          "Keep this SSH account’s user manager running after logout and start it at boot? This affects all its user services.",
      };
    case "enable":
      return {
        label: "Enable autostart",
        warning:
          status.linger === true
            ? "Start this service at boot, even without an SSH login?"
            : "Start this service with the user manager at login? Boot without login requires lingering.",
      };
    case "disable":
      return {
        label: "Disable autostart",
        warning: "Disable automatic startup? Running applications will stay active.",
      };
    case "logs":
      return {
        label: "View service logs",
        warning: "Show up to 100 recent lines in Compare Projects? Output may contain sensitive data.",
      };
    case "start":
      return {
        label: "Start service",
        warning: "Start the pinned release independently of this SSH connection?",
      };
    case "restart":
      return {
        label: "Restart service",
        warning: "Restart the pinned service release? This does not adopt a newer deployment.",
      };
    case "stop":
      return {
        label: "Stop service",
        warning: view?.removeBlocked
          ? "Stopping this service can interrupt dependent services. Continue?"
          : "Stop this background service and its child processes? Autostart settings stay unchanged.",
      };
  }
}

/** Scoped to a workspace member and an authenticated connection, never to the terminal lifetime. */
export class BackgroundService {
  readonly view: ServiceView = {};
  constructor(readonly target: ProjectTarget) {}
  private retryStatus = false;
  private supervised = false;

  get watchHealth() {
    return this.view.status ? !!this.view.status.orchestration : this.retryStatus && this.supervised;
  }

  get shouldPoll() {
    return !!this.view.status?.revision || this.retryStatus;
  }

  invalidate() {
    this.clearLogs();
    this.supervised = this.watchHealth;
    this.retryStatus = this.shouldPoll;
    this.view.status = undefined;
  }

  async read(client: Pick<Channel, "serviceStatus">, signal: AbortSignal) {
    const before = this.view.status;
    const previousError = this.view.error;
    try {
      const status = await client.serviceStatus(this.target, signal);
      signal.throwIfAborted();
      if (before?.revision !== status.revision) this.clearLogs();
      this.retryStatus = false;
      this.view.status = status;
      this.view.error = undefined;
      // A new sample time must not invalidate an in-flight button click. Changes
      // to a guard, unit, PID, failure count or health state still invalidate it.
      if (before?.health && status.health && before.health.checkedAt !== status.health.checkedAt) {
        return !isDeepStrictEqual(
          { ...before, health: { ...before.health, checkedAt: status.health.checkedAt } },
          status,
        );
      }
      return !isDeepStrictEqual(before, status);
    } catch (error) {
      signal.throwIfAborted();
      // Keep watching installed units through transient failures such as another client's lock.
      this.invalidate();
      this.view.error = error instanceof Error ? error.message : String(error);
      return !!before || previousError !== this.view.error;
    }
  }

  clearLogs() {
    this.view.logs = undefined;
  }

  async perform(
    client: Channel,
    intent: ServiceMessage,
    signal: AbortSignal,
    guard: () => void,
    installation?: {
      delivery: ProjectDelivery;
      history: ReleaseHistory;
      validate: () => Promise<void>;
      plan?: ServiceOrchestration;
    },
  ) {
    const status = this.view.status;
    const expected = status?.revision;
    this.view.error = this.view.message = undefined;
    this.clearLogs();
    guard();
    if (intent.action === "clearLogs") return true;
    if (intent.action === "refresh") {
      await this.read(client, signal);
      return this.view.status;
    }
    if (!status?.available) throw Error("Refresh the service status first.");
    if (intent.action === "install") {
      if (!installation) throw Error("Verify the active release first.");
      const { delivery, history, validate } = installation;
      await validate();
      guard();
      const verified = await history.verify(client, "launch", intent.releaseId, signal);
      const { runtime, ros2 } = deployedProcessRequest(delivery, verified, true);
      await validate();
      guard();
      this.view.status = await client.installService(
        {
          ...this.target,
          runtime: runtime!,
          ...(ros2 && { ros2 }),
          ...(installation.plan && { orchestration: installation.plan }),
          releaseId: verified.releaseId,
          expected: status.revision,
          restart: intent.restart,
        },
        signal,
      );
      this.view.message = "Service saved. Start it explicitly or enable autostart.";
    } else {
      if (!expected) throw Error("Refresh the installed service first.");
      if (intent.action === "logs") {
        const { lines, truncated } = await client.serviceLogs({ ...this.target, expected }, signal);
        guard();
        this.view.logs = { lines, truncated };
        // Command callers may verify the read, but only the Webview receives the content.
        return { lineCount: lines.length, truncated };
      }
      this.view.status = await client.controlService(
        { ...this.target, expected, action: intent.action },
        signal,
      );
      if (intent.action === "remove")
        this.view.message = "Service removed. Releases and log files were retained.";
    }
    guard();
    return this.view.status;
  }
}
