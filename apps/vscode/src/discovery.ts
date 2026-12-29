import { join } from "node:path";
import { RunnerClient, type DeviceCandidate, type SSHConnection } from "@jetanvil/controller";
import { parseObservation } from "@jetanvil/core";
import { localFacts } from "./facts.ts";
import type { WorkspaceJetPack } from "./jetpack.ts";
import type { Binding, DeviceId } from "./protocol.ts";

/** The extension owns all process names and routes. No workspace-supplied
 * executable, command line, network address or filesystem path crosses RPC. */
export class DiscoveryService {
  private readonly client: RunnerClient;
  constructor(private readonly dist: string) {
    this.client = new RunnerClient(join(dist, "runner", "runner.py"));
  }

  async discover(allowed: boolean, signal: AbortSignal, ssh?: SSHConnection): Promise<DeviceCandidate[]> {
    signal.throwIfAborted();
    // Do not access the workspace host in Restricted Mode.
    if (!allowed)
      return [
        {
          id: "orin-sample",
          label: "Orin Nano 8GB sample",
          architecture: "arm64",
          model: "Jetson Orin Nano 8GB",
        },
      ];
    return (ssh ?? this.client).discover(signal);
  }

  checkHost(registry: WorkspaceJetPack, via: "local" | "sample", allowed: boolean, signal: AbortSignal) {
    if (!allowed) throw Error("Trust the workspace before inspecting devices.");
    return registry.inspect(this.client, via, signal);
  }

  async inspect(
    deviceId: DeviceId,
    allowed: boolean,
    signal: AbortSignal,
    ssh?: SSHConnection,
  ): Promise<Extract<Binding, { kind: "runner" }>> {
    if ((ssh || deviceId === "local") && !allowed)
      throw new Error("Trust the workspace to inspect this host.");
    const observation = parseObservation(await (ssh ?? this.client).inspect(deviceId, signal), deviceId);
    let facts: unknown;
    if (
      deviceId === "local" &&
      observation.mode === "native" &&
      observation.architecture === "arm64" &&
      observation.inventory === "complete"
    ) {
      try {
        // Preserve real installed versions and virtual names even outside
        // the pinned snapshot. Only the optional adapter needs python3-apt.
        facts = await localFacts(this.dist, observation.installed, signal);
      } catch {
        signal.throwIfAborted();
        observation.warnings.push(
          "Local Debian comparison unavailable. Check python3-apt. Unknown versions or Provides will block resolution.",
        );
      }
    }
    return { kind: "runner", deviceId, observation, facts };
  }
}
