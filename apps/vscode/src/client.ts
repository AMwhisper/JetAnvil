import { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { Preview, PreviewRequest, PreviewReply } from "./protocol.ts";

/** Keep the registry in one worker. Only the latest preview is still interesting. */
export class PreviewClient {
  private worker?: Worker;
  private pending?: {
    id: number;
    finish: (value: Preview | undefined) => void;
    fail: (error: Error) => void;
  };

  constructor(private readonly directory: string) {}

  cancel() {
    this.pending?.finish(undefined);
    this.pending = undefined;
  }

  async request(input: PreviewRequest): Promise<Preview | undefined> {
    this.cancel();
    if (!this.worker) {
      const worker = new Worker(join(this.directory, "worker.cjs"), {
        workerData: { dataDir: join(this.directory, "data") },
        execArgv: [],
      });
      this.worker = worker;
      const failed = (err: Error) => {
        if (this.worker !== worker) return;
        this.worker = undefined;
        this.pending?.fail(err);
        this.pending = undefined;
      };
      worker.on("error", failed);
      worker.on("exit", (code) => failed(new Error("Preview worker exited (" + code + ")")));
      worker.on("message", (reply: PreviewReply) => {
        if (this.worker !== worker || reply.id !== this.pending?.id) return;
        if ("error" in reply) this.pending.fail(new Error(reply.error));
        else this.pending.finish(reply.result);
        this.pending = undefined;
      });
    }
    return new Promise((finish, fail) => {
      this.pending = { id: input.id, finish, fail };
      this.worker!.postMessage(input);
    });
  }

  dispose() {
    this.cancel();
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }
}
