import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FoundationView, ViewState } from "../src/protocol.ts";
import { Workspace } from "../webview-ui/workspace.tsx";

const view: FoundationView = {
  projectId: "9b94dc8d-0553-4bc9-870a-7c0a0010e41b",
  workspace: "Metrics lab",
  profile: "development",
  profiles: ["development", "release"],
  device: "edge",
  alias: "dashboard",
  members: [
    { alias: "dashboard", name: "sample-dashboard", environment: "dev" },
    { alias: "metrics", name: "metrics", environment: "default" },
  ],
  bindings: [
    { consumer: "dashboard.metric", provider: "metrics.metric", status: "resolved", candidates: [] },
  ],
  adapters: ["python", "ros2"],
  isolation: ["native", "Python · isolated", "System changes disabled"],
  lock: "Not created",
  dependencies: [
    {
      key: "python:packaging",
      status: "Isolated",
      reason: "Disjoint Python requirements use separate environments.",
      requirements: ["dashboard · run · >=23,<24", "metrics · verify · >=24"],
    },
  ],
  pending: ["Package evidence required"],
  files: {
    selected: [{ path: "src/dashboard.py", size: 512, groups: ["source"] }],
    excluded: [{ path: "build", reason: "Generated files" }],
    count: 1,
    excludedCount: 1,
    totalBytes: 512,
  },
};

function render(foundation: FoundationView, overrides: Partial<ViewState> = {}) {
  const state: ViewState = {
    revision: 42,
    project: "sample-dashboard",
    environment: "dev",
    environments: ["dev", "release"],
    foundation,
    source: { kind: "none" },
    available: [],
    requested: [],
    tab: "plan",
    dirty: false,
    loading: false,
    ...overrides,
  };
  return renderToStaticMarkup(
    <Workspace
      state={state}
      send={() => {
        throw Error("Unexpected message during render");
      }}
    />,
  );
}

it("selects a profile and member while keeping the environment bound to the profile", () => {
  const html = render(view);
  expect(html).toContain("Metrics lab");
  expect(html).toContain('aria-label="Workspace profile"');
  expect(html).toContain('<option value="development" selected="">');
  expect(html).toContain('aria-pressed="true"><strong>sample-dashboard');
  expect(html).toContain('aria-pressed="false"><strong>metrics');
  expect(html).not.toContain('aria-label="Environment"');
  expect(html).toContain("Device · edge");
  expect(html).toContain("Open YAML");
  expect(html).toContain("Refresh preview");
});

it("permits switching environments in an independent project and keeps v1 actions out", () => {
  const html = render(
    { ...view, profile: undefined, profiles: [], workspace: undefined, members: [], bindings: [] },
    {
      tab: "device",
      canExecute: true,
      available: ["run"],
      requested: ["run"],
      dirty: true,
      ssh: { connected: true, host: "host", canPrepare: true },
    },
  );
  expect(html).toContain('aria-label="Environment"');
  expect(html).toContain("Unsaved changes");
  expect(html).toContain("Read-only preview");
  expect(html).not.toMatch(
    /Workspace profile|Workspace projects|Interface bindings|Run rehearsal|Preview task|Connect via SSH|Prepare workspace|Discover devices|Device inspection/,
  );
});

it("distinguishes policy, dependency status, pending evidence and file selection", () => {
  const html = render(view);
  for (const text of [
    "Python · isolated",
    "Lock · Not created",
    "Package evidence required",
    "Resolved",
    "dashboard.metric → metrics.metric",
    "Isolated",
    "dashboard · run · &gt;=23,&lt;24",
    "metrics · verify · &gt;=24",
    "src/dashboard.py",
    "Generated files",
    "1 selected · 1 excluded · 512 B",
  ])
    expect(html).toContain(text);
});

it("labels truncated file previews with their true totals", () => {
  const html = render({
    ...view,
    files: { ...view.files!, count: 311, excludedCount: 478, totalBytes: 2048 },
  });
  expect(html).toContain("311 selected · 478 excluded · 2.0 KiB");
  expect(html).toContain("Showing the first 1 selected");
  expect(html).toContain("Showing the first 1 excluded");
  expect(html).toContain('aria-label="Filter preview by path"');
});

it("escapes untrusted names, file paths, evidence, candidates and diagnostics", () => {
  const bad = "<script>throw 42</script>";
  const html = render({
    ...view,
    workspace: bad,
    pending: [bad],
    bindings: [{ consumer: "dashboard.metric", candidates: [bad], status: "candidate" }],
    dependencies: [{ key: bad, reason: bad, requirements: [bad], status: bad }],
    files: { ...view.files!, selected: [{ path: bad, size: 5, groups: [bad] }] },
  });
  expect(html).not.toContain("<script>");
  expect(html).toContain("Candidates · &lt;script&gt;");
  expect(html).toContain("Unbound");
  expect(html.match(/&lt;script&gt;/g)?.length).toBeGreaterThan(5);
});

it("hides stale file results while refreshing or displaying a host error", () => {
  const busy = render(view, { loading: true });
  expect(busy).toContain("Inspecting project");
  expect(busy).toContain('disabled="" aria-label="Refresh preview"');
  expect(busy).not.toContain("src/dashboard.py");
  const error = render(view, {
    error: "Cannot inspect files",
    issues: [{ line: 18, path: "/files", code: "input", message: "Check <files>" }],
  });
  expect(error).toContain('role="alert"');
  expect(error).toContain("Line 18");
  expect(error).toContain("Check &lt;files&gt;");
  expect(error).not.toContain("src/dashboard.py");
});
