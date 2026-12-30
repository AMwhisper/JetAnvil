/** Compares the active project with the device after a save, a switch or a connection. Only one runs at a
 * time, a newer one replaces it, and nothing here ever writes to the device. */
export class BackgroundCheck {
  private timer?: NodeJS.Timeout;
  private work?: AbortController;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly compare: (signal: AbortSignal) => Promise<unknown>) {}

  /** Settles when no comparison uses the connection. */
  get idle() {
    return this.pending;
  }

  /** True when a comparison waits or runs. */
  get active() {
    return !!this.timer || !!this.work;
  }

  /** Repeated saves share one comparison. */
  schedule(delay: number) {
    this.cancel();
    this.timer = setTimeout(() => void this.run(), delay);
  }

  /** An older comparison still has to finish its request before the next one starts. */
  run() {
    this.cancel();
    const work = (this.work = new AbortController());
    const previous = this.pending;
    this.pending = (async () => {
      await previous;
      try {
        if (!work.signal.aborted) await this.compare(work.signal);
      } finally {
        if (this.work === work) this.work = undefined;
      }
    })().catch(() => {});
    return this.pending;
  }

  /** Returns whether a comparison was dropped, so that its owner can ask for it again. */
  cancel() {
    const dropped = this.active;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.work?.abort();
    this.work = undefined;
    return dropped;
  }
}
