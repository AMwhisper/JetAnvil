import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { parseMessage } from "./bridge.ts";
import type { HostMessage, MonitorView, ViewMessage, ViewState } from "./protocol.ts";

export class WorkspacePanel {
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private latest?: ViewState;
  private flush?: NodeJS.Timeout;

  constructor(
    private readonly extension: vscode.Uri,
    private readonly receive: (message: ViewMessage) => void,
    private readonly closed: () => void,
    private readonly visibilityChanged: (visible: boolean) => void,
  ) {}

  get visible() {
    return !!this.panel?.visible;
  }

  get isReady() {
    return this.ready;
  }

  show() {
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const root = vscode.Uri.joinPath(this.extension, "dist", "webview");
    const panel = vscode.window.createWebviewPanel(
      "jetanvil.workspace",
      "JetAnvil Workspace",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: [root],
      },
    );
    this.panel = panel;
    const page = panel.webview;
    const listener = page.onDidReceiveMessage((value: unknown) => {
      const message = parseMessage(value, this.latest?.revision);
      if (!message || this.panel !== panel) return;
      if (message.type === "ready") {
        this.ready = true;
        if (this.latest) this.update(this.latest, true);
      } else this.receive(message);
    });
    const visibility = panel.onDidChangeViewState(() => {
      if (this.panel === panel) this.visibilityChanged(panel.visible);
    });
    panel.onDidDispose(() => {
      visibility.dispose();
      listener.dispose();
      if (this.panel === panel) {
        clearTimeout(this.flush);
        this.flush = undefined;
        this.panel = undefined;
        this.ready = false;
        this.visibilityChanged(false);
        this.closed();
      }
    });
    const nonce = randomBytes(18).toString("base64");
    const url = (file: string) => page.asWebviewUri(vscode.Uri.joinPath(root, file));
    page.html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src ${page.cspSource}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none';">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>JetAnvil Workspace</title>
<link rel="stylesheet" href="${url("styles.css")}">
<script nonce="${nonce}" defer src="${url("main.js")}"></script></head>
<body><div id="root"></div></body></html>`;
  }

  /** Send only the bounded device history, never file plans or followed terminal text. */
  updateMonitor(state: ViewState, monitor: MonitorView) {
    this.latest = state;
    if (!this.panel?.visible || !this.ready) return;
    const message: HostMessage = { type: "monitor", revision: state.revision, monitor };
    void this.panel.webview.postMessage(message);
  }

  update(state: ViewState, full = false) {
    const previous = this.latest;
    this.latest = state;
    if (this.ready && this.panel) {
      // The pinned plan includes the complete dependency explanations. Do not
      // serialize it again for every process output event.
      const { revision, execution } = state;
      if (
        !full &&
        ((state.discovery?.busy === "artifacts" && state.ssh?.artifacts?.progress) ||
          (state.discovery?.busy === "engine" && state.ssh?.engine?.job) ||
          (state.discovery?.busy === "deployment" && state.ssh?.deployment?.job)) &&
        previous?.revision === revision &&
        previous.tab === state.tab &&
        previous.preview === state.preview
      ) {
        // Keep the dependency report out of transfer and remote log updates.
        this.flush ??= setTimeout(() => this.send(true), 75);
        return;
      }
      const progress =
        !full &&
        execution &&
        previous?.revision === revision &&
        previous.tab === state.tab &&
        previous.preview === state.preview &&
        previous.execution !== execution;
      // Batch bursts of package lines. Transitions, including failures, flush
      // immediately. The Output channel always receives each line on arrival.
      if (progress && execution.logs.at(-1)?.stream !== "system") {
        this.flush ??= setTimeout(() => this.send(true), 32);
      } else this.send(!!progress);
    }
  }

  private send(progress: boolean) {
    clearTimeout(this.flush);
    this.flush = undefined;
    const state = this.latest;
    if (!state || !this.panel || !this.ready) return;
    const { revision, execution, canExecute, executionHint } = state;
    // The initial full state already carries the PNG for this revision.
    // Avoid resending it with each log batch.
    const deployment = state.ssh?.deployment;
    const ssh =
      progress && deployment?.image
        ? { ...state.ssh!, deployment: { ...deployment, image: { ...deployment.image, preview: "" } } }
        : state.ssh;
    const message: HostMessage = progress
      ? { type: "progress", state: { revision, execution, canExecute, executionHint, ssh } }
      : { type: "state", state };
    void this.panel.webview.postMessage(message);
  }

  dispose() {
    clearTimeout(this.flush);
    this.panel?.dispose();
    this.latest = undefined;
  }
}
