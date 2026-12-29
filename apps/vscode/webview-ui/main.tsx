import { createRoot } from "react-dom/client";
import type { HostMessage, ViewMessage, ViewState } from "../src/protocol.ts";
import { Workspace } from "./workspace.tsx";
import "./styles.css";

declare function acquireVsCodeApi(): { postMessage(message: ViewMessage & { revision?: number }): void };

const host = acquireVsCodeApi();
const root = createRoot(document.getElementById("root")!);
let latest: ViewState | undefined;
window.addEventListener("message", ({ data }: MessageEvent<HostMessage>) => {
  if (data?.type === "state") latest = data.state;
  else if (data?.type === "monitor") {
    const foundation = latest?.foundation;
    if (
      !latest ||
      latest.tab !== "device" ||
      latest.revision !== data.revision ||
      !latest.ssh?.connected ||
      !foundation?.explorer?.monitor
    )
      return;
    latest = {
      ...latest,
      foundation: { ...foundation, explorer: { ...foundation.explorer, monitor: data.monitor } },
    };
  } else if (data?.type === "progress" && latest && latest.revision === data.state.revision) {
    const image = data.state.ssh?.deployment?.image;
    const previous = latest.ssh?.deployment?.image;
    if (image && !image.preview && image.sha256 === previous?.sha256) image.preview = previous.preview;
    latest = { ...latest, ...data.state };
  } else return;
  const { revision } = latest;
  const send = (message: ViewMessage) => host.postMessage({ ...message, revision });
  root.render(<Workspace state={latest} send={send} />);
});
host.postMessage({ type: "ready" });
