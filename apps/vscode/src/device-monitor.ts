import type { DeviceMonitor, SSHConnection } from "@jetanvil/controller";
import type { MonitorInterval, MonitorMessage, MonitorView } from "./protocol.ts";

type Client = Pick<SSHConnection, "openMonitor">;

/** A visible Explorer owns a single sampling loop across all its project rows. */
export class DeviceMonitoring {
  private client?: Client;
  private view?: MonitorView;
  private paused = false;
  private interval: MonitorInterval = 1;
  private active?: AbortController;
  private wake?: () => void;
  private pending = Promise.resolve();

  constructor(private readonly changed: (view: MonitorView) => void) {}

  /** The connection, not a project, determines which readings can be reused. */
  bind(client: Client | undefined, visible: boolean): MonitorView | undefined {
    if (client !== this.client) {
      this.suspend();
      this.client = client;
      this.paused = false;
      this.interval = 1;
    }
    if (!client || !visible) {
      this.suspend();
      return;
    }
    if (!this.view) {
      if (this.paused) this.view = { status: "paused", interval: this.interval, samples: [] };
      else this.start(client);
    }
    return this.view;
  }

  control(message: MonitorMessage) {
    if (!this.client || !this.view) return false;
    const previous = this.view;
    if (message.action === "interval") {
      this.interval = message.interval;
      this.view = { ...previous, interval: this.interval };
      this.wake?.();
    } else if (message.action === "pause") {
      if (previous.status !== "live" && previous.status !== "connecting") return false;
      this.suspend();
      this.paused = true;
      this.view = { ...previous, status: "paused" };
    } else {
      if (previous.status !== "paused" && previous.status !== "error") return false;
      this.paused = false;
      this.start(this.client);
    }
    this.changed(this.view);
    return true;
  }

  private suspend() {
    this.active?.abort();
    this.active = undefined;
    this.wake?.();
    this.view = undefined;
  }

  private start(client: Client) {
    this.view = { status: "connecting", interval: this.interval, samples: [] };
    const { signal } = (this.active = new AbortController());
    // Wait for a previous channel to release its SSH resources before reopening.
    this.pending = this.pending.then(() => this.poll(client, signal));
  }

  private async poll(client: Client, signal: AbortSignal) {
    if (signal.aborted) return;
    let channel: DeviceMonitor | undefined;
    try {
      channel = await client.openMonitor(signal);
      while (!signal.aborted) {
        const start = performance.now();
        const sample = await channel.sample();
        if (signal.aborted || !this.view) return;
        this.view = {
          status: "live",
          interval: this.interval,
          samples: [...this.view.samples.slice(-59), { ...sample, at: Date.now() }],
        };
        this.changed(this.view);
        // Time spent sampling counts toward the interval. Slow hosts never queue
        // extra samples. A cadence change wakes this wait without resetting CPU deltas.
        while (!signal.aborted) {
          const remaining = this.interval * 1000 - (performance.now() - start);
          if (remaining <= 0) break;
          await new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              this.wake = undefined;
              resolve();
            };
            const timer = setTimeout(finish, Math.ceil(remaining));
            this.wake = finish;
          });
        }
      }
    } catch (error) {
      if (signal.aborted || !this.view) return;
      this.view = {
        ...this.view,
        status: "error",
        error: error instanceof Error ? error.message : "Device monitoring failed.",
      };
      this.changed(this.view);
    } finally {
      await channel?.close().catch(() => undefined);
    }
  }

  close() {
    this.bind(undefined, false);
    return this.pending;
  }
}
