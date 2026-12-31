import * as vscode from "vscode";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ProjectDocument, ResolvedWebApp } from "@jetanvil/core";
import type { PortForwards, RemoteProcess, WebProbeResult } from "@jetanvil/controller";
import type { Catalog } from "./foundation.ts";
import type { ExplorerView, HeadlessView, WebApplicationMessage } from "./protocol.ts";
import type { RemoteSession } from "./remote.ts";
import { bindApp, localAddress, validLocalPort, webOwner } from "./web-policy.ts";
import { addWebApp, entries, saveLocal, webProject, type WebProject } from "./web-settings.ts";

const { window } = vscode;
type Access = {
  key: string;
  app: ResolvedWebApp;
  target: WebProject;
  storageKey: string;
  owner: ReturnType<typeof webOwner>;
  local?: number;
  forward?: AbortSignal;
  run?: string;
  browser?: AbortController;
  probe?: WebProbeResult;
  /** The debugger holds the program, so its server cannot answer. */
  paused?: boolean;
  busy?: boolean;
  error?: string;
};
type Intent = Extract<WebApplicationMessage, { id: string }>["action"];
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const keyOf = (key: string, id: string) => key + "/" + id;

/** VS Code finds an open tab with a glob and drops a trailing slash. Without the star a main page at "/" never
 * matches itself, so every click would add another tab. */
export const sameAddress = (url: string) => (url.endsWith("/") ? url + "*" : url);

/** Keep pages beside the source. The integrated browser replaces Simple Browser but drops its column.
 * Its own side group is reused, so several projects' pages share one split. */
const browser = "workbench.action.browser.open";
async function openPage(uri: vscode.Uri, integrated: boolean, filter?: string) {
  if (integrated) {
    const url = uri.toString(true);
    await vscode.commands.executeCommand(browser, {
      url,
      reuseUrlFilter: sameAddress(filter ?? url),
      openToSide: true,
    });
  } else {
    await vscode.commands.executeCommand("simpleBrowser.api.open", uri, {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
    });
  }
  return true;
}

/** Application and route identifiers are resolved on the host. The page never supplies a URL or port. */
export class WebApplications {
  private projects = new Map<string, WebProject>();
  private live = new Map<string, Access>();
  private diagnostics: HeadlessView = {};
  private forwards?: PortForwards;
  constructor(
    private readonly remote: RemoteSession,
    private readonly store: vscode.Memento,
    private readonly notify: () => void,
    private readonly dashboard?: (key: string, sessionId: string, pid: number) => RemoteProcess["dashboard"],
  ) {}

  configure(project: ProjectDocument, env: string, file: string, catalog?: Catalog) {
    this.projects.clear();
    const add = (p: ProjectDocument, e: string, f: string) => {
      if (p.version === 2 && p.id)
        this.projects.set(p.id + "/" + e, webProject(f, p, e, catalog?.config.workspace.id, this.store));
    };
    if (catalog)
      for (const m of catalog.plan.members)
        add(m.project, m.environment.name, join(catalog.roots.get(m.alias)!, "jetanvil.yaml"));
    else add(project, env, file);
    for (const row of this.live.values()) {
      const next = this.projects.get(row.key);
      if (
        !next ||
        row.target.scope !== next.scope ||
        row.target.file !== next.file ||
        !entries(next).some((app) => JSON.stringify(app) === JSON.stringify(row.app))
      )
        row.browser?.abort();
    }
  }

  private preferred(row: Access) {
    const port = this.store.get(row.storageKey);
    return validLocalPort(port) ? port : undefined;
  }

  private stop(row: Access) {
    row.browser?.abort();
    const local = row.local;
    row.local = undefined;
    row.forward = undefined;
    if (local !== undefined) return this.forwards?.stop(local);
  }

  reset() {
    const entries = [...this.live.values()];
    this.live.clear();
    this.diagnostics = {};
    for (const row of entries) void this.stop(row);
    this.forwards = undefined;
  }

  decorate(explorer: ExplorerView) {
    if (this.forwards !== this.remote.forwards) this.reset();
    this.forwards = this.remote.forwards;
    if (!this.forwards) return;
    explorer.headless = { ...this.diagnostics };
    const next = new Map<string, Access>();
    const ports = this.forwards.ports;
    for (const row of explorer.rows) {
      const target = this.projects.get(row.key);
      if (!row.member || !target) continue;
      const owner = webOwner(row);
      row.webApps = entries(target).map((app) => {
        const id = keyOf(row.key, app.id);
        const old = this.live.get(id);
        const storageKey = ["webPort.v1", this.remote.checkpointScope, target.scope, app.id].join(".");
        const reuse =
          old &&
          old.storageKey === storageKey &&
          old.owner.identity === owner.identity &&
          JSON.stringify(old.app) === JSON.stringify(app);
        const entry: Access = reuse ? old : { key: row.key, app, target, storageKey, owner };
        const run = row.app?.mode === "run" && row.app.status === "running" ? row.app.sessionId : undefined;
        if (entry.run !== run) entry.browser?.abort();
        entry.run = run;
        entry.target = target;
        entry.paused = !!row.app?.paused;
        next.set(id, entry);
        const port = ports.find((p) => p.localPort === entry.local && p.remotePort === app.port);
        if (!port) entry.local = undefined;
        return {
          id: app.id,
          name: app.name,
          description: app.description,
          protocol: app.protocol,
          devicePort: app.port,
          path: app.path,
          routes: Object.keys(app.routes),
          localOnly: Object.hasOwn(target.local, app.id),
          onRun: app.forward === "onRun",
          local: entry.local,
          preferred: this.preferred(entry),
          status: entry.probe,
          busy: entry.busy,
          error: entry.error ?? port?.error,
        };
      });
    }
    const previous = this.live;
    this.live = next;
    for (const [id, entry] of previous) if (entry !== next.get(id)) void this.stop(entry);
  }

  async forget(projectId: string) {
    const prefix = "webPort.v1." + this.remote.checkpointScope + ".";
    for (const entry of this.live.values()) if (entry.target.project.id === projectId) await this.stop(entry);
    for (const key of this.store.keys())
      if (key.startsWith(prefix) && key.includes("/" + projectId + "/"))
        await this.store.update(key, undefined);
  }

  /** Include every requested forward in the native launch approval. */
  onRun(key: string) {
    return [...this.live.values()]
      .filter((r) => r.key === key && r.app.forward === "onRun")
      .map((r) => r.app);
  }

  async launched(key: string, sessionId: string, approved: ResolvedWebApp[]) {
    for (const app of approved) {
      const row = this.live.get(keyOf(key, app.id));
      if (
        !row ||
        !row.owner.identity.startsWith("app/" + sessionId + "/") ||
        !row.owner.pid ||
        JSON.stringify(row.app) !== JSON.stringify(app)
      )
        continue;
      await this.access(row, app.open === "manual" ? "start" : app.open, true);
    }
  }

  async inspect() {
    const client = this.remote.client;
    const view = this.diagnostics;
    if (!client || view.busy) return;
    view.busy = true;
    view.error = undefined;
    view.result = undefined;
    this.notify();
    try {
      view.result = await client.inspectHeadless();
      return view.result;
    } catch (error) {
      view.error = reason(error);
    } finally {
      view.busy = false;
      this.notify();
    }
  }

  /** A row that names one page opens it beside the source at once. Other entries ask what to open. */
  async open(key: string, id?: string) {
    const page = id === undefined ? undefined : this.live.get(keyOf(key, id));
    if (page) return this.access(page, "vscode");
    const list = [...this.live.values()].filter((r) => r.key === key);
    if (!list.length) return this.add(key);
    const selected =
      list.length === 1
        ? list[0]
        : (
            await window.showQuickPick(
              list.map((r) => ({
                label: r.app.name,
                description: "Device port " + r.app.port,
                row: r,
              })),
              { title: "JetAnvil · Open Web Application" },
            )
          )?.row;
    if (!selected) return;
    const option = await window.showQuickPick(["Open in VS Code", "Open in Browser", "Copy URL"], {
      title: "JetAnvil · " + selected.app.name,
    });
    if (option)
      return this.access(
        selected,
        option === "Copy URL" ? "copy" : option === "Open in Browser" ? "browser" : "vscode",
      );
  }

  async add(key: string) {
    const target = this.projects.get(key);
    if (!target) return;
    const client = this.remote.client;
    await addWebApp(
      target,
      this.store,
      () => this.projects.get(key) === target && client === this.remote.client && vscode.workspace.isTrusted,
    );
    this.notify();
  }

  async execute(item: WebApplicationMessage) {
    if (item.action === "headless") return this.inspect();
    if (item.action === "add") return this.add(item.key);
    const row = this.live.get(keyOf(item.key, item.id));
    if (row) return this.access(row, item.action, false);
  }

  private async access(row: Access, action: Intent, auto = false) {
    const { key, app, owner, target } = row;
    const client = this.remote.client;
    const manager = this.forwards;
    const current = () =>
      !!client &&
      client === this.remote.client &&
      manager === this.remote.forwards &&
      this.live.get(keyOf(key, app.id)) === row &&
      this.projects.get(key) === row.target &&
      row.target.scope === target.scope &&
      row.target.file === target.file &&
      vscode.workspace.isTrusted;
    if (!manager || !client || row.busy || !current()) return;
    const title = "JetAnvil · " + target.project.name + " · " + target.env + " · " + app.name;
    if (row.paused && !auto && (action === "vscode" || action === "browser" || action === "check")) {
      void window.showInformationMessage(
        "JetAnvil · " + app.name + " waits at a breakpoint. Continue the program, then open the page.",
      );
      return;
    }
    row.busy = true;
    row.error = undefined;
    this.notify();
    try {
      if (action === "stop") return await this.stop(row);
      if (action === "port") {
        const port = await window.showInputBox({
          title,
          value: String(this.preferred(row) ?? ""),
          prompt:
            "Preferred port on the extension host. Leave empty for automatic allocation. Saving closes this forward.",
          validateInput: (v) =>
            v && (!/^\d+$/.test(v) || !validLocalPort(Number(v)))
              ? "Use 1024–65535 or leave empty."
              : undefined,
        });
        if (port === undefined || !current()) return;
        await this.stop(row);
        if (current()) await this.store.update(row.storageKey, port ? Number(port) : undefined);
        return;
      }
      if (action === "remove") {
        if (!Object.hasOwn(target.local, app.id)) return;
        if (
          (await window.showWarningMessage(
            "Remove " + app.name + " from local settings?",
            { modal: true },
            "Remove",
          )) !== "Remove" ||
          !current()
        )
          return;
        await this.stop(row);
        const local = { ...target.local };
        delete local[app.id];
        if (current()) {
          await saveLocal(this.store, target, local);
          await this.store.update(row.storageKey, undefined);
        }
        return;
      }
      if (row.local === undefined && !auto && action !== "check") {
        const approve = {
          label: "Start forwarding",
          description: this.remote.label + " · 127.0.0.1:" + app.port,
          detail:
            "Extension host · 127.0.0.1:" +
            (this.preferred(row) ?? "automatic") +
            " · Other local processes can access this service.",
        };
        if (
          (await window.showQuickPick([approve, { label: "Cancel" }], {
            title,
            placeHolder: "Check this service and allow access over SSH?",
          })) !== approve ||
          !current()
        )
          return;
      }
      // A startup race is expected. A different listener must never be mistaken for the new app.
      for (let attempt = 0; attempt < (auto ? 12 : 1); attempt++) {
        if (attempt) await delay(500);
        // A breakpoint during startup is no failure. The page can be opened after continuing.
        if (!current() || (auto && row.paused)) return;
        row.probe = await client.probeWebApp({
          port: app.port,
          pid: owner.pid,
          protocol: app.protocol,
          readiness: app.readiness,
          path: app.path,
        });
        if (!current()) return;
        if (!["offline", "not-ready"].includes(row.probe.status)) break;
      }
      const result = row.probe!;
      if (result.status === "wrong-owner" || result.status === "offline" || result.status === "not-ready") {
        await this.stop(row);
        throw Error(
          result.status === "wrong-owner"
            ? "A different process owns the device port. Check the application and port."
            : result.status === "offline"
              ? "No service is listening on the device port."
              : "HTTP readiness check failed. Check the path, protocol and certificate.",
        );
      }
      if (result.status === "unverified" && (auto || owner.pid)) {
        await this.stop(row);
        throw Error("Cannot verify this application's listener. Check the process and port.");
      }
      if (action === "check") return result;
      if (result.status === "unverified") {
        if (
          (await window.showWarningMessage(
            "Unverified listener on " + this.remote.label + " · port " + app.port,
            {
              modal: true,
              detail:
                "No running project or service PID is available. Continue only if you recognize this application.",
            },
            "Continue",
          )) !== "Continue" ||
          !current()
        )
          return;
      }
      if (row.local === undefined) {
        const reserved = new Set(
          [...this.live.values()].map((r) => this.preferred(r)).filter(validLocalPort),
        );
        const allocated = await bindApp(manager, app.port, this.preferred(row), reserved, async () => {
          const choice = await window.showQuickPick(
            ["Cancel", "Use another port once", "Change saved port"],
            {
              title,
              placeHolder:
                "Local port " + this.preferred(row) + " is busy. Use an available local port instead?",
            },
          );
          if (!current()) return;
          return choice === "Change saved port"
            ? "save"
            : choice === "Use another port once"
              ? "once"
              : undefined;
        });
        if (!allocated) return;
        if (!current()) {
          await manager.stop(allocated.port.localPort);
          return;
        }
        row.local = allocated.port.localPort;
        row.forward = manager.lifetime(row.local, app.port);
        if (allocated.save) await this.store.update(row.storageKey, row.local);
      }
      if (!current() || !row.local) return;
      if (action === "start") return row.local;
      let route: string | undefined;
      if (!auto && Object.keys(app.routes).length) {
        const picked = await window.showQuickPick(
          [
            { label: "Main page", description: app.path, route: undefined },
            ...Object.entries(app.routes).map(([route, path]) => ({
              label: route,
              description: path,
              route,
            })),
          ],
          { title },
        );
        if (!picked || !current() || !row.local) return;
        route = picked.route;
      }
      const port = row.local;
      const address = localAddress(app, port, route);
      const explicit = !auto && route === undefined;
      if (action === "browser") return await this.openBrowser(row, address, result, explicit, current);
      // Resolve only the public address. A forwarded domain must never receive a ticket.
      const resolved = await vscode.env.asExternalUri(vscode.Uri.parse(address, true));
      if (!current() || row.local !== port) return;
      if (!["https", "http"].includes(resolved.scheme)) throw Error("VS Code did not return a Web address.");
      if (action === "copy") {
        await vscode.env.clipboard.writeText(resolved.toString(true));
        return true;
      }
      const integrated = (await vscode.commands.getCommands(true)).includes(browser);
      if (!current() || row.local !== port) return;
      if (resolved.toString(true) !== address) return await openPage(resolved, integrated);
      return await this.openBrowser(row, address, result, explicit, current, {
        resolved,
        integrated,
      });
    } catch (error) {
      row.error = reason(error);
      if (current()) void window.showWarningMessage(title + " · " + row.error);
    } finally {
      row.busy = false;
      this.notify();
    }
  }

  private async openBrowser(
    row: Access,
    address: string,
    probe: WebProbeResult,
    explicitMain: boolean,
    current: () => boolean,
    editor?: { resolved: vscode.Uri; integrated: boolean },
  ) {
    const { app, run, owner, forward, local } = row;
    const listener = probe.pid;
    let fragment = "";
    let pending: AbortController | undefined;
    // A remote extension host or browser client can rewrite the loopback address.
    // Never send credentials to a remote extension host, a forwarded domain or an iframe.
    const eligible =
      explicitMain &&
      vscode.env.uiKind === vscode.UIKind.Desktop &&
      !vscode.env.remoteName &&
      app.protocol === "http" &&
      app.path === "/" &&
      probe.status === "verified" &&
      probe.wildcard === false;
    const dashboard = eligible && run && owner.pid && this.dashboard?.(row.key, run, owner.pid);
    if (dashboard && listener && owner.pid && run && forward) {
      if (forward.aborted) return;
      row.browser?.abort();
      pending = row.browser = new AbortController();
      const invalid = AbortSignal.any([forward, pending.signal]);
      const grant = await dashboard(app.port, listener);
      if (grant) {
        // Keep revocation on the original process channel even if the user switches projects.
        // The SDK ignores cancellation of tickets that have already been redeemed.
        const revoke = () => void dashboard(app.port, listener, grant.ticket).catch(() => {});
        if (
          invalid.aborted ||
          !current() ||
          row.local !== local ||
          this.dashboard?.(row.key, run, owner.pid) !== dashboard
        ) {
          revoke();
          return;
        }
        invalid.addEventListener("abort", revoke, { once: true });
        setTimeout(() => invalid.removeEventListener("abort", revoke), 30_000).unref();
        fragment = "#ja-v1-" + grant.session + "-" + grant.ticket;
      }
    }
    if (!current() || row.local !== local || pending?.signal.aborted || forward?.aborted) return;
    try {
      if (editor && !fragment) return await openPage(editor.resolved, editor.integrated);
      const uri = vscode.Uri.parse(address + fragment, true);
      if (editor?.integrated) return await openPage(uri, true, address);
      // Legacy Simple Browser uses an iframe, which the dashboard deliberately blocks.
      if (await vscode.env.openExternal(uri)) return true;
    } catch {
      // VS Code errors can contain the full address, including the short-lived ticket.
    }
    pending?.abort();
    throw Error("Unable to open the browser. Try Copy URL.");
  }
}
