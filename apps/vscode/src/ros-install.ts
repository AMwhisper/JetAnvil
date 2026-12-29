import { isolationPlan } from "@jetanvil/core";
import type { SSHConnection } from "@jetanvil/controller";
import type { ProjectDelivery } from "./project-delivery.ts";
import type { RosInstallMessage, RosInstallView } from "./protocol.ts";

type Device = Pick<SSHConnection, "manageRos">;

/** A plan belongs to the connection and saved project that requested it. */
export class RosInstallation {
  private current?: { delivery: ProjectDelivery; client: Device; view: RosInstallView };

  clear() {
    this.current = undefined;
  }

  view(delivery: ProjectDelivery, client: Device | undefined, member: string) {
    const distribution = delivery.ros?.view.distribution;
    if (!client || !distribution) {
      this.clear();
      return;
    }
    if (this.current?.delivery !== delivery || this.current.client !== client) {
      const policy = isolationPlan(delivery.settings);
      const blocked =
        distribution !== "jazzy"
          ? "Managed installation supports Jazzy on Ubuntu 24.04 ARM64."
          : policy.strategy !== "native" ||
              !policy.allowSystemChanges ||
              delivery.settings.lock?.mode === "frozen"
            ? "Installation requires a native environment, isolation.system.allowChanges and an unfrozen lock."
            : undefined;
      this.current = { delivery, client, view: { distribution, member, blocked } };
    }
    return structuredClone(this.current.view);
  }

  review(delivery: ProjectDelivery, client: Device, digest: string) {
    const row = this.current;
    const plan = row?.view.result;
    if (
      !row ||
      row.delivery !== delivery ||
      row.client !== client ||
      row.view.blocked ||
      plan?.status !== "planned" ||
      plan.digest !== digest ||
      !plan.packages?.length
    )
      throw Error("Preview the ROS 2 packages again before installing.");
    return structuredClone(plan);
  }

  async run(
    delivery: ProjectDelivery,
    client: Device,
    intent: RosInstallMessage,
    signal: AbortSignal,
    notify: (progress?: string) => void,
  ) {
    const row = this.current;
    if (!row || row.delivery !== delivery || row.client !== client)
      throw Error("Select the ROS 2 project again.");
    const { view } = row;
    if (intent.action === "install") this.review(delivery, client, intent.digest);
    delete view.result;
    delete view.error;
    view.progress = "Checking the SSH device…";
    notify();
    try {
      const { distribution } = view;
      const result = await client.manageRos(
        intent.action === "install"
          ? { distribution, action: intent.action, digest: intent.digest }
          : { distribution, action: intent.action },
        signal,
        (line) => {
          if (row !== this.current || signal.aborted) return;
          view.progress = line;
          notify(line);
        },
      );
      signal.throwIfAborted();
      if (row !== this.current) throw Error("The active device or project changed. Check ROS 2 again.");
      view.result = result;
      return structuredClone(result);
    } catch (error) {
      view.error = signal.aborted ? "Interrupted. Check ROS 2 before retrying." : (error as Error).message;
      throw error;
    } finally {
      delete view.progress;
    }
  }
}
