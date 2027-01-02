import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { parseMessage } from "../src/bridge.ts";
import type { CheckItemView, CheckState, CheckView, FoundationView, ViewState } from "../src/protocol.ts";
import { projectState } from "../src/sidebar.ts";
import { DeviceCheck } from "../webview-ui/device-check.tsx";
import { NextStep } from "../webview-ui/next-step.tsx";

const key = "0194c12a-2d17-4c88-b827-93a0c93bb840/web";
const item = (change: Partial<CheckItemView> = {}): CheckItemView => ({
  id: "omitted",
  tone: "warning",
  title: "Your code uses 1 package that setup.py does not list",
  rows: [{ name: "torch", at: "detector.py:6", note: "2.7.1 on this computer" }],
  actions: [
    { action: "list", label: "Create requirements.txt…" },
    { action: "leaveOut", label: "It Is Not Needed" },
  ],
  ...change,
});
const view = (change: Partial<CheckView> = {}): CheckView => ({
  host: "orin-nano",
  facts: ["JetPack 7.2.2", "Python 3.12"],
  python: "autoaim",
  list: "setup.py",
  items: [],
  packages: [{ name: "numpy", here: "1.26.4", there: "1.26.4", tone: "ok", state: "Same version" }],
  libraries: [],
  download: { count: 3, size: "61 MB" },
  saved: false,
  ...change,
});
const waiting = { current: false, previous: null, needed: [0], removed: [], files: [] };

function state(
  check: CheckState | undefined,
  patch: Partial<ViewState> = {},
  plan: object = waiting,
): ViewState {
  const foundation: FoundationView = {
    projectId: key.split("/")[0]!,
    alias: "Autoaim_2026",
    profiles: [],
    members: [],
    adapters: ["python"],
    bindings: [],
    pending: [],
    dependencies: [],
    isolation: [],
    lock: "Not generated",
    ...(check && { check }),
    process: { type: "python", entry: "start.py", waiting: {} },
    delivery: { directory: "JetAnvil/a", mode: "managed", override: false, plan: plan as never },
    explorer: {
      rows: [{ key, projectId: "p", name: "Autoaim_2026", environment: "web", active: true, member: true }],
      selected: key,
      logKey: key,
      pinned: false,
      events: [],
    },
  };
  return {
    revision: 1,
    project: "Autoaim_2026",
    environment: "web",
    environments: ["web"],
    available: [],
    requested: [],
    source: { kind: "none" },
    discovery: { devices: [], allowed: true },
    ssh: { connected: true, host: "orin-nano" },
    tab: "device",
    deviceSection: "check",
    dirty: false,
    loading: false,
    foundation,
    ...patch,
  };
}
const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const page = (check?: CheckState, patch?: Partial<ViewState>) =>
  text(renderToStaticMarkup(<DeviceCheck state={state(check, patch)} send={() => {}} />));

it("asks for one thing at a time", () => {
  expect(page({})).toContain(
    "Not checked for orin-nano yet Reads your files, the Python that you choose, the device and the package list of PyPI. Nothing is installed or changed. Check for Jetson",
  );
  const open = page({ view: view({ items: [item(), item({ id: "x", title: "Another" })] }) });
  expect(open).toContain("Autoaim_2026 on orin-nano · JetPack 7.2.2 · Python 3.12 · compared with autoaim");
  expect(open).toContain(
    "2 things need you before this can run on orin-nano Nothing has been changed on the device. Create requirements.txt…",
  );
  expect(open).toContain("Needs you");
  expect(open).toContain("torch detector.py:6 2.7.1 on this computer");
  const clear = page({ view: view({ items: [item({ done: true, tone: "ok", actions: undefined })] }) });
  expect(clear).toContain(
    "Everything is clear for orin-nano Save the result, and JetAnvil asks for exactly these versions there. Save to Project…",
  );
  expect(clear).toContain("Checked Your code uses");
  expect(clear).toContain(
    "61 MB to download in 3 packages, with everything they need. They go into an environment of this project only, after you confirm it.",
  );
  expect(page({ view: view({ draft: "project" }) })).toContain(
    "The new jetanvil.yaml is open beside this page On orin-nano it asks for the versions below, from PyPI. setup.py stays as it is. Discard Save to Project",
  );
  expect(page({ view: view({ draft: "list", items: [item()] }) })).toContain(
    "The new requirements.txt is open beside this page Your code and setup.py stay as they are. Discard Save File",
  );
  // Then the page continues with the step that every other view shows.
  expect(page({ view: view({ saved: true }) })).toContain("Not deployed to orin-nano yet");
  expect(page({ view: view(), error: "PyPI is gone." })).toContain(
    "The check could not finish PyPI is gone. Check Again",
  );
  expect(page({ view: view(), stale: true })).toContain("The project changed after this check Check Again");
});

it("keeps the result readable while the device is away or busy", () => {
  const away = page({ view: view({ items: [item()] }) }, { ssh: { connected: false, host: "orin-nano" } });
  expect(away).toContain("Not connected to orin-nano");
  expect(away).toContain("Your code uses 1 package");
  const busy = page(
    { view: view(), running: true },
    { discovery: { devices: [], allowed: true, busy: "check", step: "Looking for versions on PyPI" } },
  );
  expect(busy).toContain("Looking for versions on PyPI… Cancel");
  expect(busy).not.toContain("Save to Project…");
});

it("never recommends to set something aside", () => {
  const actions = [{ action: "leaveOut" as const, label: "It Is Not Needed" }];
  // Checking again would not help either. The page says where the question is.
  expect(page({ view: view({ items: [item({ actions })] }) })).toContain(
    "Answer below: Your code uses 1 package that setup.py does not list. Needs you",
  );
  const open = { action: "open" as const, label: "Open filter.cpp" };
  expect(page({ view: view({ items: [item({ actions: [...actions, open] })] }) })).toContain(
    "changed on the device. Open filter.cpp",
  );
});

it("offers a list even if the device has every package", () => {
  const present = [
    { name: "opencv-python", here: "5.1.0", there: "4.6.0", tone: "info" as const, state: "Other version" },
  ];
  const base = { packages: [], download: undefined, list: undefined, saved: true, present };
  const shown = page({ view: view(base) });
  expect(shown).toContain("orin-nano already has these Python package This computer orin-nano Result");
  expect(shown).toContain(
    "opencv-python 5.1.0 4.6.0 Other version The program runs with them as they are. For the versions of this computer, write a list. The project then gets an environment of its own. Create requirements.txt…",
  );
  const draft = page({ view: view({ ...base, draft: "list" }) });
  expect(draft).toContain("Your code stays as it is. Discard Save File");
  expect(draft).not.toContain("Create requirements.txt…");
  // Only the ROS 2 distribution changes here.
  expect(page({ view: view({ ...base, saved: false }) })).toContain(
    "Everything is clear for orin-nano Save the result, and the project uses what this device has. Save to Project…",
  );
});

it("shows the steps of an SDK and the last answer of the device", () => {
  const sdk = item({
    id: "sdk:gxipy",
    title: "gxipy has to be installed by hand",
    rows: undefined,
    steps: [
      { text: "Download the version for ARM64.", actions: [{ action: "page", label: "Open Download Page" }] },
      { text: "Try it.", actions: [{ action: "run", label: "Check Again" }] },
    ],
    actions: [{ action: "leaveOut", label: "Continue without It" }],
  });
  expect(page({ view: view({ items: [sdk] }) })).toContain("changed on the device. Open Download Page");
  const tried = page({ view: view({ items: [{ ...sdk, tried: "No module named 'gxipy'" }] }) });
  expect(tried).toContain("changed on the device. Check Again");
  expect(tried).toContain("Tried on the device · No module named 'gxipy' Continue without It");
});

const step = (check: CheckState | undefined, plan?: object) => {
  const current = state(check, {}, plan);
  return projectState(current, current.foundation!, current.foundation!.explorer!.rows[0]);
};
it("comes before the first deployment only when something can differ", () => {
  expect(step({ suggested: true })).toMatchObject({ status: "Not checked", next: "checkDevice" });
  expect(step({ suggested: true, view: view({ items: [item(), item({ id: "b" })] }) })).toMatchObject({
    status: "2 things to do",
    next: "openCheck",
    detail: "Your code uses 1 package that setup.py does not list",
  });
  expect(step({ suggested: true, view: view() })).toMatchObject({
    status: "Save packages",
    next: "openCheck",
  });
  expect(step({ suggested: true, view: view({ saved: true }), stale: true })).toMatchObject({
    status: "Project changed",
    next: "checkDevice",
  });
  // Deploying right away stays possible from the menu and from the button on the entry file.
  expect(step({ suggested: true })).toMatchObject({
    flags: expect.arrayContaining(["checkDevice", "deployRun", "projectDeploy", "next-checkDevice"]),
    button: "deployRun",
  });
  const usual = { status: "Deploy", next: "deployRun" };
  expect(step({ suggested: true, view: view({ saved: true }) })).toMatchObject(usual);
  expect(step({})).toMatchObject(usual);
  expect(step(undefined)).toMatchObject(usual);
  expect(step({ suggested: true }, { ...waiting, previous: "a".repeat(64) })).toMatchObject(usual);
  // A large project is compared only when the user asks. The check does not wait for that.
  const large = state({ suggested: true });
  delete large.foundation!.delivery!.plan;
  expect(projectState(large, large.foundation!, undefined)).toMatchObject({
    status: "Not checked",
    next: "checkDevice",
  });
  large.foundation!.check = {};
  expect(projectState(large, large.foundation!, undefined)).toMatchObject({
    status: "Preview",
    next: "projectPreview",
  });
});

it("comes before a build, which can depend on what it finds", () => {
  const build = (location: "target" | "local", check: CheckState, connected = true, releaseId?: string) => {
    const current = state(check, { ssh: { connected, host: "orin-nano" } });
    const delivery = current.foundation!.delivery!;
    delete delivery.plan;
    delivery.build = {
      system: "colcon",
      location,
      host: "",
      source: "src",
      directory: "ros",
      commands: [["colcon"]],
      status: "ready",
      log: [],
    };
    return projectState(current, current.foundation!, {
      ...current.foundation!.explorer!.rows[0]!,
      releaseId,
    });
  };
  for (const location of ["target", "local"] as const) {
    // Its own ROS 2 distribution, for example. Building right away stays in the menu.
    const first = build(location, { suggested: true });
    expect(first).toMatchObject({ status: "Not checked", next: "checkDevice" });
    expect(first.flags).toContain("projectBuild");
    expect(build(location, { suggested: true, view: view({ items: [item()] }) }).next).toBe("openCheck");
    expect(build(location, { suggested: true, view: view({ saved: true }) }).next).toBe("projectBuild");
    expect(build(location, {}).next).toBe("projectBuild");
    // Another computer has deployed it already.
    expect(build(location, { suggested: true }, true, "a".repeat(64)).next).toBe("projectBuild");
  }
  expect(build("target", { suggested: true }, false).status).toBe("Connect to build");
  expect(build("local", { suggested: true }, false).next).toBe("projectBuild");
});

it("opens jetanvil.yaml when nothing says how the project starts", () => {
  const current = state({}, {}, { ...waiting, current: true, previous: "a".repeat(64) });
  const { process } = current.foundation!;
  current.foundation!.process = {
    ...process!,
    type: undefined,
    entry: undefined,
    blocked: "Set runtime.type.",
  };
  expect(projectState(current, current.foundation!, current.foundation!.explorer!.rows[0])).toMatchObject({
    status: "No start file",
    next: "openYaml",
    detail: "Set runtime.type.",
  });
});

it("offers the same step in the other pages, with a way around it", () => {
  const show = (check: CheckState) => {
    const current = state(check);
    return text(
      renderToStaticMarkup(
        <NextStep
          state={current}
          view={current.foundation!}
          row={current.foundation!.explorer!.rows[0]}
          disabled={false}
          send={() => {}}
        />,
      ),
    );
  };
  expect(show({ suggested: true })).toBe(
    "Not checked for orin-nano yet Find out what orin-nano needs before the first deployment. This only reads. Deploy Files Check for Jetson",
  );
  expect(show({ suggested: true, view: view({ items: [item()] }) })).toBe(
    "1 thing to do before the first deployment Your code uses 1 package that setup.py does not list Deploy Files Open Jetson Check",
  );
  expect(show({ setup: true, view: view({ saved: true }) })).toBe(
    "Ready to set up on orin-nano Install the packages, deploy and start with one confirmation. Deploy Files Open Jetson Check",
  );
  expect(show({ recheck: true, view: view({ saved: true }) })).toBe(
    "Connected to orin-nano again The connection is new. Packages on the device are used again. Deploy Files Check for Jetson",
  );
});

it("accepts only known requests from the page", () => {
  const read = (value: object) => parseMessage({ type: "check", revision: 1, ...value }, 1);
  expect(read({ action: "leaveOut", item: "sdk:gxipy", index: 2, path: "/etc/passwd" })).toEqual({
    type: "check",
    action: "leaveOut",
    item: "sdk:gxipy",
    index: 2,
  });
  expect(read({ action: "run" })).toEqual({ type: "check", action: "run" });
  for (const bad of [
    {},
    { action: "install" },
    { action: "open", item: 4 },
    { action: "open", item: "x".repeat(1300) },
    { action: "open", index: -1 },
    { action: "open", index: 1.5 },
  ])
    expect(read(bad)).toBeUndefined();
  expect(parseMessage({ type: "check", action: "run", revision: 2 }, 1)).toBeUndefined();
});

it("makes setup the single primary step only for an approved, current and saved result", () => {
  const saved = view({ saved: true });
  const eligible = { setup: true, view: saved } as const;
  const label = "Set Up and Run…";
  const markup = renderToStaticMarkup(<DeviceCheck state={state(eligible)} send={() => {}} />);
  expect(markup).toContain('<button class="primary">Set Up and Run…</button>');
  expect(text(markup).split(label)).toHaveLength(2);
  expect(page(eligible)).not.toContain("Not deployed to orin-nano yet");
  expect(page({ view: saved })).toContain("Not deployed to orin-nano yet");
  for (const change of [
    { setup: undefined },
    { view: undefined },
    { view: view() },
    { view: view({ saved: true, draft: "project" }) },
    { running: true },
    { stale: true },
    { error: "Check again." },
  ] satisfies CheckState[])
    expect(page({ ...eligible, ...change })).not.toContain(label);
  expect(page(eligible, { dirty: true })).not.toContain(label);
  expect(page(eligible, { ssh: { connected: true, host: "other" } })).not.toContain(label);
  expect(page(eligible, { ssh: { connected: false, host: "orin-nano" } })).not.toContain(label);
  expect(page(eligible, { discovery: { devices: [], allowed: false } })).not.toContain(label);
  expect(page(eligible, { discovery: { devices: [], allowed: true, busy: "check" } })).not.toContain(label);
});

it("suggests the combined setup everywhere until the release or its packages are in place", () => {
  const releaseId = "a".repeat(64);
  const look = (
    status: "ready" | "unchecked",
    deployed: boolean,
    current = false,
    items: CheckItemView[] = [],
  ) => {
    const check: CheckState = { setup: true, view: view({ saved: true, items }) };
    const now = state(check, {}, { ...waiting, current, previous: deployed ? releaseId : null });
    const row = now.foundation!.explorer!.rows[0]!;
    Object.assign(row, { dependencies: { status, requirements: [], assessments: [] } });
    const { status: label, next } = projectState(now, now.foundation!, row);
    const page = text(renderToStaticMarkup(<DeviceCheck state={now} send={() => {}} />));
    return { label, next, page: page.includes("Set Up and Run…") };
  };
  const setUp = { label: "Set up", next: "openCheck", page: true };
  expect(look("unchecked", false)).toEqual(setUp);
  expect(look("ready", false)).toEqual(setUp);
  // Changed packages of a deployed project need one review as well.
  expect(look("unchecked", true)).toEqual(setUp);
  expect(look("ready", true)).toMatchObject({ next: "deployRun", page: false });
  expect(look("unchecked", true, true)).toMatchObject({ page: false });
  // Before the files are compared, only the row knows the release.
  const early = state({ setup: true, view: view({ saved: true }) });
  delete early.foundation!.delivery!.plan;
  const row = early.foundation!.explorer!.rows[0]!;
  Object.assign(row, { releaseId, dependencies: { status: "ready", requirements: [], assessments: [] } });
  expect(projectState(early, early.foundation!, row)).toMatchObject({ next: "projectPreview" });
  // A missing SDK comes first, but it never holds up a project that is already deployed.
  const sdk = item({ id: "sdk:camera", actions: [{ action: "page", label: "Open Download Page" }] });
  expect(look("unchecked", true, false, [sdk])).toMatchObject({ next: "deployRun", page: true });
});

it("asks for another check after a reconnect, before anything downloads the packages again", () => {
  const check: CheckState = { recheck: true, setupBlocked: "Check first.", view: view({ saved: true }) };
  expect(step(check)).toMatchObject({ status: "Check again", next: "checkDevice" });
  const result = page(check);
  expect(result).toContain("Connected to orin-nano again Check once more before setup.");
  expect(result).toContain("Check Again");
  expect(result).not.toContain("Deploy and Run");
  expect(result).not.toContain("Set Up and Run unavailable");
  // Whatever the old result still lists can have changed since then.
  expect(page({ ...check, view: view({ saved: true, items: [item({ id: "sdk:camera" })] }) })).toContain(
    "Connected to orin-nano again",
  );
  expect(page({ ...check, stale: true })).toContain("The project changed after this check");
});

it("keeps SDK instructions primary and lets a user explicitly review alternatives", () => {
  const sdk = item({ id: "sdk:camera", actions: [{ action: "page", label: "Open Download Page" }] });
  const current = state({ setup: true, view: view({ saved: true, items: [sdk] }) });
  const markup = renderToStaticMarkup(<DeviceCheck state={current} send={() => {}} />);
  expect(markup).toContain('<button class="primary">Open Download Page</button>');
  expect(markup).toContain('<button class="secondary">Set Up and Run…</button>');
  expect(page({ setup: true, view: view({ saved: true, items: [sdk, item()] }) })).not.toContain(
    "Set Up and Run…",
  );
  expect(page({ setup: true, view: view({ saved: false, items: [sdk] }) })).not.toContain("Set Up and Run…");
});

it("explains unavailable setup while keeping the separate step", () => {
  const setupBlocked = "Run Check again after reconnecting.";
  const result = page({ setup: true, view: view({ saved: true }), setupBlocked });
  expect(result).toContain("Set Up and Run unavailable. " + setupBlocked);
  expect(result).toContain("Not deployed to orin-nano yet");
  expect(result).not.toContain("Set Up and Run…");
  expect(page({ setupBlocked, recovery: "Review the pending release." })).not.toContain(setupBlocked);
});

it("prioritizes recovery even before a new check and never offers both actions together", () => {
  const recovery = "Check whether the previous deployment finished.";
  for (const check of [
    { recovery },
    { recovery, view: view({ saved: true }), setup: true },
    { recovery, stale: true, error: "Connection lost." },
  ] satisfies CheckState[]) {
    expect(page(check)).toContain("A previous setup needs review " + recovery + " Review Pending Setup");
    expect(page(check)).not.toContain("Set Up and Run…");
  }
  expect(page({ recovery }, { ssh: { connected: false, host: "orin-nano" } })).toContain(
    "Review Pending Setup",
  );
  expect(page({ recovery }, { discovery: { devices: [], allowed: false } })).not.toContain(
    "Review Pending Setup",
  );
});

it.each(["setup", "recoverSetup"])("accepts %s only as a current action without arguments", (action) => {
  const intent = { type: "check", action, revision: 7 };
  expect(parseMessage(intent, 7)).toEqual({ type: "check", action });
  expect(parseMessage(intent, 8)).toBeUndefined();
  for (const extra of [{ item: "sdk" }, { index: 0 }, { approved: true }, { host: "other" }, { plan: {} }])
    expect(parseMessage({ ...intent, ...extra }, 7)).toBeUndefined();
});

it.each(["addVisualizationSdk", "fileSelection", "openSetup"] as const)(
  "limits %s to one current SDK item",
  (action) => {
    const id = "visualization:" + "ab".repeat(12);
    const intent = { type: "check", action, item: id, revision: 12 };
    expect(parseMessage(intent, 12)).toEqual({ type: "check", action, item: id });
    expect(parseMessage(intent, 13)).toBeUndefined();
    for (const patch of [
      { item: "visualization:1" },
      { item: "../project" },
      { index: 0 },
      { path: "/tmp" },
      { language: "cpp" },
    ])
      expect(parseMessage({ ...intent, ...patch }, 12)).toBeUndefined();
    const items = [item({ id, actions: [{ action, label: "SDK Action" }] })];
    const show = (stale?: true) =>
      renderToStaticMarkup(<DeviceCheck state={state({ view: view({ items }), stale })} send={() => {}} />);
    expect(show()).not.toMatch(/<button[^>]*disabled[^>]*>SDK Action/);
    expect(show(true)).toMatch(/<button[^>]*disabled[^>]*>SDK Action/);
  },
);
