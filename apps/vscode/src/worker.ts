import { parentPort, workerData } from "node:worker_threads";
import { PreviewService } from "./preview.ts";
import type { PreviewReply, PreviewRequest } from "./protocol.ts";

const port = parentPort;
if (!port) throw new Error("The preview worker requires a parent port");
const service = new PreviewService(workerData.dataDir);

port.on("message", (request: PreviewRequest) => {
  let reply: PreviewReply;
  try {
    reply = { id: request.id, result: service.preview(request) };
  } catch (error) {
    reply = { id: request.id, error: error instanceof Error ? error.message : String(error) };
  }
  port.postMessage(reply);
});
