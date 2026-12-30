import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ExplorerRow, FoundationView, ProcessView, ViewState } from "../src/protocol.ts";
import { NextStep } from "../webview-ui/next-step.tsx";

const [old, next] = ["a".repeat(64), "b".repeat(64)];
const file = { path: "src/web.py", size: 10, sha256: "0".repeat(64), executable: false };
const plan = { current: true, previous: next, needed: [], removed: [], files: [file, file] };
const app: ProcessView = { mode: "run", status: "running", releaseId: next, pid: 7, sessionId: "s" };
const release = (releaseId: string, number: number) => ({
  releaseId,
  number,
  createdAt: number,
  files: 2,
  bytes: 20,
  kind: "source" as const,
});
const row: ExplorerRow = {
  key: "p/web",
  projectId: "p",
  name: "comm-replay",
  alias: "comm_node",
  environment: "web",
  active: true,
  member: true,
  releaseId: next,
  integrity: "verified",
  labels: [release(old, 1), release(next, 2)],
};
const page = {
  id: "receipts",
  name: "Replay Receipts",
  protocol: "http" as const,
  devicePort: 5001,
  path: "/",
  routes: [],
  localOnly: false,
  onRun: true,
  local: 15000,
};

function render(
  delivery: Partial<NonNullable<FoundationView["delivery"]>>,
  process: Partial<NonNullable<FoundationView["process"]>> = {},
  patch: Partial<ViewState> = {},
  web: ExplorerRow["webApps"] = [],
) {
  const sent: unknown[] = [];
  const view: FoundationView = {
    projectId: "p",
    alias: "comm_node",
    profiles: [],
    members: [],
    adapters: ["python"],
    bindings: [],
    pending: [],
    dependencies: [],
    isolation: [],
    lock: "Not created",
    delivery: {
      directory: "projects/p",
      mode: "managed",
      override: false,
      linkName: "comm_node",
      ...delivery,
    },
    process: { type: "python", entry: "src/web.py", ...process },
  };
  const state: ViewState = {
    revision: 1,
    project: "comm-replay",
    environment: "web",
    environments: ["web"],
    foundation: view,
    source: { kind: "none" },
    available: [],
    requested: [],
    tab: "plan",
    dirty: false,
    loading: false,
    ssh: { connected: true, host: "orin-nano" },
    discovery: { allowed: true, devices: [] },
    ...patch,
  };
  const html = renderToStaticMarkup(
    <NextStep
      state={state}
      view={view}
      row={{ ...row, app: process.app, webApps: web }}
      disabled={!!state.discovery?.busy}
      send={(message) => sent.push(message)}
      operation
    />,
  );
  expect(sent).toEqual([]);
  const title = html.match(/<strong[^>]*>([^<]*)</)?.[1];
  const main = html.match(/class="primary"[^>]*>([^<]*)</)?.[1];
  const more = [...html.matchAll(/class="secondary"[^>]*>([^<]*)</g)].map((match) => match[1]);
  return { html, title, main, more };
}

it("states where the project stands and offers one main action for it", () => {
  expect(render({}, {}, { ssh: { connected: false, host: "orin-nano" } })).toMatchObject({
    title: "Not connected to orin-nano",
    main: "Reconnect to orin-nano",
    more: ["Connect another device"],
  });
  expect(render({}, {}, { ssh: { connected: false } })).toMatchObject({ main: "Connect via SSH", more: [] });
  expect(render({})).toMatchObject({ title: "Not compared with orin-nano yet", main: "Preview Changes" });
  const waiting = { ...plan, current: false, needed: [0] };
  expect(render({ plan: { ...waiting, previous: null } }).title).toBe("Not deployed to orin-nano yet");
  expect(render({ plan: waiting })).toMatchObject({
    title: "1 file changed since #002",
    main: "Deploy Files",
  });
  expect(render({ plan: { ...waiting, needed: [] } }).title).toBe("A new version of #002 is ready");
  expect(render({ plan })).toMatchObject({
    title: "Ready to run #002",
    main: "Run Project",
    more: ["Debug in VS Code"],
  });
});

it("offers the restart where it says that an older release is running", () => {
  const behind = render({ plan }, { app: { ...app, releaseId: old } });
  expect(behind).toMatchObject({
    title: "Still running #001. #002 is deployed.",
    main: "Restart on #002",
    more: ["Show terminal"],
  });
  expect(behind.html).toContain("status warning");
  // An unsaved or unverified project cannot restart, so it never gets the button.
  expect(render({ plan }, { app: { ...app, releaseId: old }, blocked: "Locked" }).main).toBe("Show terminal");
});

it("opens the page of a running program and explains why a paused one does not answer", () => {
  expect(render({ plan }, { app }, {}, [page])).toMatchObject({
    title: "Running #002",
    main: "Open Web Page",
    more: ["Restart", "Show terminal"],
  });
  expect(render({ plan }, { app }, {}, [{ ...page, local: undefined }]).main).toBe("Show terminal");
  const paused = render({ plan }, { app: { ...app, native: "python", paused: true } }, {}, [page]);
  expect(paused).toMatchObject({ title: "Paused at a breakpoint", main: "Show Run and Debug" });
  expect(paused.html).toContain("The web page answers again after you continue the program.");
});

it("replaces the action with progress and a single Cancel while the device is busy", () => {
  const busy = render(
    { plan, progress: { phase: "upload", path: "<model>.onnx", bytes: 1, total: 4 } },
    {},
    { discovery: { allowed: true, devices: [], busy: "project" } },
  );
  expect(busy.main).toBeUndefined();
  expect(busy.html).toContain("&lt;model&gt;.onnx");
  expect(busy.html.match(/>Cancel</g)).toHaveLength(1);
  expect(render({ plan }, {}, { discovery: { allowed: false, devices: [] } }).html).toBe("");
});

it("keeps colored text readable in VS Code's light and dark themes", () => {
  const css = readFileSync(new URL("../webview-ui/styles.css", import.meta.url), "utf8");
  // Values from the built-in Dark Modern and Light Modern themes.
  const themes = {
    dark: { canvas: "#1f1f1f", fg: "#cccccc", error: "#f85149", warn: "#cca700", reuse: "#73c991" },
    light: { canvas: "#ffffff", fg: "#3b3b3b", error: "#f85149", warn: "#bf8803", reuse: "#73c991" },
  };
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (color: number[]) =>
    color
      .map((value) => value / 255)
      .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i]!, 0);
  for (const theme of Object.values(themes))
    for (const tone of ["error", "warn", "reuse"] as const) {
      const rule = new RegExp(
        `--${tone}-text: color-mix\\(in srgb, var\\(--${tone}\\) (\\d+)%, var\\(--fg\\)\\)`,
      );
      const share = Number(css.match(rule)?.[1]) / 100;
      const text = rgb(theme[tone]).map((value, i) => value * share + rgb(theme.fg)[i]! * (1 - share));
      const [bright, dim] = [luminance(text), luminance(rgb(theme.canvas))].sort((a, b) => b - a);
      expect((bright! + 0.05) / (dim! + 0.05), tone).toBeGreaterThan(4.5);
    }
});
