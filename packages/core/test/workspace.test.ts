import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  parseLocalSettings,
  parseProjectDocument,
  parseWorkspace,
  resolveWorkspace,
  selectWorkspaceProfile,
  type ProjectDocument,
} from "../src/index.ts";

const read = (file: string) => readFileSync(new URL("../../../examples/" + file, import.meta.url), "utf8");
const lab = parseWorkspace(read("workspace/jetanvil.workspace.yaml"));
const sample = new Map(
  Object.keys(lab.projects).map((alias) => [
    alias,
    parseProjectDocument(read("workspace/" + alias + "/jetanvil.yaml")),
  ]),
);
const local = parseLocalSettings(
  JSON.stringify({
    version: 1,
    workspaces: { [lab.workspace.id]: { devices: { edge: "simulated-01" } } },
  }),
);

it.each([
  ["development", "orin-nano-dev"],
  ["release", "orin-nano-release"],
])("selects only the environments and device requested by the %s profile", (profile, expected) => {
  const plan = resolveWorkspace(lab, sample, { profile, local });
  expect(plan).toMatchObject({
    ok: true,
    profile,
    device: "edge",
    deviceId: "simulated-01",
    target: { hardware: "jetson-orin-nano-series", minMemoryMiB: 8192, architecture: "arm64" },
    bindings: [{ consumer: "dashboard.metric", provider: "metrics.metric", status: "resolved" }],
    issues: [],
  });
  const dashboard = plan.members[0]!.environment;
  const standalone = sample.get("dashboard")!.environments.get(expected)!;
  expect(plan.members.map((x) => x.environment.name)).toEqual([expected, "default"]);
  expect(dashboard.pending).toContain("Package evidence required");
  expect(dashboard.pending).not.toContain("Interface binding required");
  expect(standalone.pending).toContain("Interface binding required");
  expect(dashboard.settings).toBe(standalone.settings);
  expect(Object.isFrozen(dashboard.pending)).toBe(true);
});
it("keeps a partial profile independent of unloaded projects, bindings and local device overrides", () => {
  expect(selectWorkspaceProfile(lab).name).toBe("development");
  const plan = resolveWorkspace(lab, new Map([["metrics", sample.get("metrics")!]]), {
    profile: "interfaces-only",
    local,
  });
  expect(plan).toMatchObject({
    ok: true,
    deviceId: undefined,
    bindings: [],
    members: [{ alias: "metrics" }],
  });
  expect(() => selectWorkspaceProfile(lab, "absent")).toThrow("unknown-profile");
  expect(resolveWorkspace(lab, sample).deviceId).toBeUndefined();
});

const id = lab.projects.metrics!.projectId;
const key = lab.projects.dashboard!.projectId;
const base = { version: 1, workspace: lab.workspace, projects: lab.projects };
const workspace = (extra: object = {}) => parseWorkspace(JSON.stringify({ ...base, ...extra }));
const profile = { members: { dashboard: "orin-nano-release", metrics: "default" } };
const binding = lab.bindings![0]!;

it("orders declared services only in the selected profile and normalizes health checks", () => {
  const services = {
    dashboard: { dependsOn: ["metrics"], health: { type: "tcp", port: 9080, retries: 5 } },
    metrics: {},
  };
  const config = workspace({
    profiles: { dev: { ...profile, services }, standalone: profile },
    bindings: [binding],
    defaultProfile: "dev",
  });
  const plan = resolveWorkspace(config, sample);
  expect(plan.ok).toBe(true);
  expect(plan.members.map((member) => member.alias)).toEqual(["dashboard", "metrics"]);
  expect(plan.services).toStrictEqual([
    {
      alias: "metrics",
      dependsOn: [],
      health: { type: "process", intervalSeconds: 2, timeoutSeconds: 20, retries: 3 },
    },
    {
      alias: "dashboard",
      dependsOn: ["metrics"],
      health: { type: "tcp", port: 9080, intervalSeconds: 2, timeoutSeconds: 20, retries: 5 },
    },
  ]);
  expect(selectWorkspaceProfile(config).services).toStrictEqual(plan.services);
  expect(Object.isFrozen(plan.services![0]!.health)).toBe(true);
  expect(config.profiles!.dev!.services).toStrictEqual(services);
  expect(resolveWorkspace(config, sample, { profile: "standalone" })).not.toHaveProperty("services");
  expect(resolveWorkspace(workspace(), sample)).not.toHaveProperty("services");
});

it("normalizes only fields belonging to the selected application probe", () => {
  const build = (http: object, heartbeat: object) => {
    const services = {
      metrics: { health: { type: "http", port: 8123, ...http } },
      dashboard: { dependsOn: ["metrics"], health: { type: "heartbeat", ...heartbeat } },
    };
    const config = workspace({ profiles: { dev: { ...profile, services } }, bindings: [binding] });
    return resolveWorkspace(config, sample).services!.map(({ health }) => health);
  };
  const common = { intervalSeconds: 2, timeoutSeconds: 20, retries: 3 };
  expect(build({}, {})).toStrictEqual([
    { ...common, type: "http", port: 8123, path: "/health", jsonField: "status", expected: "ok" },
    { ...common, type: "heartbeat", maxAgeSeconds: 10 },
  ]);
  const http = { path: "/api/v1/ready", jsonField: "service_state", expected: "OK-v1", retries: 6 };
  const heartbeat = { maxAgeSeconds: 5, intervalSeconds: 1 };
  expect(build(http, heartbeat)).toStrictEqual([
    { ...common, type: "http", port: 8123, ...http },
    { ...common, type: "heartbeat", ...heartbeat },
  ]);
});

it("uses stable alias order for independent services and visits shared dependencies once", () => {
  const services = {
    dashboard: { dependsOn: ["right", "left"] },
    right: { dependsOn: ["metrics"] },
    left: { dependsOn: ["metrics"] },
    metrics: { health: { type: "process", timeoutSeconds: 1, intervalSeconds: 1 } },
  };
  const projects = {
    ...lab.projects,
    right: { projectId: "362f1494-e85d-4ff3-9a3f-b632b6309032" },
    left: { projectId: "362f1494-e85d-4ff3-9a3f-b632b6309033" },
  };
  const members = { ...profile.members, left: "default", right: "default" };
  const selected = selectWorkspaceProfile(workspace({ projects, profiles: { dev: { services, members } } }));
  expect(selected.services!.map(({ alias }) => alias)).toEqual(["metrics", "left", "right", "dashboard"]);
  expect(selected.services!.at(-1)!.dependsOn).toEqual(["left", "right"]);
  expect(selected.services![0]!.health).toEqual({
    type: "process",
    intervalSeconds: 1,
    timeoutSeconds: 1,
    retries: 3,
  });
});

it.each([
  [{ missing: {} }, "unknown-service-member"],
  [{ metrics: { dependsOn: ["metrics"] } }, "self-dependency"],
  [{ metrics: { dependsOn: ["dashboard"] } }, "unknown-service"],
  [{ metrics: { dependsOn: ["dashboard"] }, dashboard: { dependsOn: ["metrics"] } }, "service-cycle"],
  [{ metrics: { dependsOn: ["dashboard", "dashboard"] }, dashboard: {} }, "schema"],
])("checks the whole graph even for an unselected profile %#", (services, code) => {
  expect(() =>
    workspace({
      profiles: { good: profile, bad: { ...profile, services } },
      defaultProfile: "good",
    }),
  ).toThrow(new RegExp("/profiles/bad/services.*" + code));
});

it("rejects a known project omitted from the service profile's member selection", () => {
  const other = { members: { metrics: "default" }, services: { dashboard: {} } };
  expect(() => workspace({ profiles: { other } })).toThrow("/profiles/other/services/dashboard");
});

const invalid: [object, string][] = [
  [{ projects: { metrics: { projectId: id }, copy: { projectId: id } } }, "duplicate-project"],
  [{ defaultProfile: "bad" }, "default-profile"],
  [{ profiles: { one: profile, two: profile } }, "default-profile"],
  [{ profiles: { one: { ...profile, device: "unknown" } } }, "unknown-device"],
  [{ profiles: { one: { members: { unknown: "default" } } } }, "unknown-member"],
  [
    {
      projects: { ...lab.projects, dashboard: { projectId: key, enabled: false } },
      profiles: { one: profile },
    },
    "disabled-member",
  ],
  [{ bindings: [binding, binding] }, "duplicate-binding"],
  [{ bindings: [{ ...binding, provider: "dashboard.data" }] }, "self-binding"],
  [{ bindings: [{ ...binding, provider: "anything.data" }] }, "unknown-member"],
  [{ project: { name: "app" } }, "schema"],
];
it.each(invalid)("rejects invalid cross-references %#", (extra, msg) =>
  expect(() => workspace(extra)).toThrow(msg),
);

it("rejects duplicate keys with source positions in both formats", () => {
  expect(() => parseWorkspace("version: 1\nversion: 1\n")).toThrow("2:1 /version");
  expect(() => parseLocalSettings('{"version":1,"version":1}')).toThrow("yaml-duplicate");
  expect(() => parseLocalSettings("version: 1")).toThrow("local-json");
  expect(() => parseLocalSettings('{"version":1,"secret":"wrong"}')).toThrow("/secret");
});
it.each(["%00", "%FF", "%2F", "%5c"])(
  "rejects encoded separators and controls in project locations %s",
  (encoded) => {
    expect(() =>
      parseLocalSettings(
        JSON.stringify({
          version: 1,
          workspaces: {
            [lab.workspace.id]: { projects: { [id]: "file:///project" + encoded } },
          },
        }),
      ),
    ).toThrow("invalid-uri");
  },
);

it("uses defaults only in the profile-free form, skipping disabled members", () => {
  const config = workspace({ projects: { ...lab.projects, dashboard: { projectId: key, enabled: false } } });
  expect(selectWorkspaceProfile(config).members).toStrictEqual({ metrics: undefined });
  expect(resolveWorkspace(config, sample)).toMatchObject({
    ok: true,
    members: [{ alias: "metrics", environment: { name: "default" } }],
  });
  const inactive = workspace({ projects: { metrics: { projectId: id, enabled: false } } });
  expect(resolveWorkspace(inactive, sample).issues[0]?.code).toBe("empty-selection");
});

it("does not substitute another project, alias, environment or v1 identity", () => {
  const legacy = parseProjectDocument(read("cuda-tool/jetanvil.yaml"));
  const wrong = new Map([
    ["metrics", legacy],
    ["dashboard", sample.get("metrics")!],
  ]);
  const result = resolveWorkspace(lab, wrong);
  expect(result.members).toEqual([]);
  expect(result.issues.map((x) => x.code)).toEqual(["identity-mismatch", "upgrade-required"]);
  expect(resolveWorkspace(lab, new Map()).issues.map((x) => x.code)).toEqual([
    "missing-project",
    "missing-project",
  ]);
  const missing = workspace({ profiles: { prod: { members: { metrics: "release" } } } });
  expect(resolveWorkspace(missing, sample)).toMatchObject({
    ok: false,
    members: [],
    issues: [{ code: "unknown-environment", path: "/profiles/prod/members/metrics" }],
  });
});

it("checks target equality but intersects minimum memory bounds by taking the larger one", () => {
  const config = workspace({
    devices: {
      edge: { target: { minMemoryMiB: 2048, mode: "container", architecture: "amd64", jetpack: "5.1" } },
    },
    profiles: { prod: { members: { metrics: "default" }, device: "edge" } },
  });
  const project = parseProjectDocument(
    JSON.stringify({
      ...sample.get("metrics")!.source,
      target: { minMemoryMiB: 8192, architecture: "arm64", jetpack: "6.2.1" },
    }),
  );
  const result = resolveWorkspace(config, new Map([["metrics", project]]));
  expect(result.ok).toBe(false);
  expect(result.issues.map((x) => x.code)).toEqual(Array(3).fill("target-conflict"));
  expect(result.target?.minMemoryMiB).toBe(8192);
  expect(config.devices!.edge!.target!.minMemoryMiB).toBe(2048);
});

it("accepts equivalent BSP IDs and a device-specified developer preview channel", () => {
  const config = workspace({
    devices: { edge: { target: { channel: "dp", l4t: "36.2.0" } } },
    profiles: { prod: { members: { metrics: "default" }, device: "edge" } },
  });
  const project = parseProjectDocument(
    JSON.stringify({ ...sample.get("metrics")!.source, target: { l4t: "36.2", jetpack: "6.0" } }),
  );
  const result = resolveWorkspace(config, new Map([["metrics", project]]));
  expect(result.issues).toEqual([]);
  expect(result.target).toMatchObject({ l4t: "36.2", channel: "dp" });
  expect(config.devices!.edge!.target!.l4t).toBe("36.2.0");
});

it("reports candidates without binding implicitly or inventing a start order", () => {
  const result = resolveWorkspace(workspace(), sample);
  expect(result.ok).toBe(false);
  expect(result.bindings).toEqual([
    {
      consumer: "dashboard.metric",
      provider: undefined,
      status: "candidate",
      candidates: ["metrics.metric"],
    },
  ]);
  const other = "abfdbdf8-4344-4b55-b5f3-a67fe35e1124";
  const withMirror = workspace({ projects: { ...lab.projects, mirror: { projectId: other } } });
  const mirror = parseProjectDocument(
    JSON.stringify({ ...sample.get("metrics")!.source, project: { id: other, name: "mirror" } }),
  );
  expect(resolveWorkspace(withMirror, new Map(sample).set("mirror", mirror)).bindings[0]).toMatchObject({
    status: "ambiguous",
    candidates: ["metrics.metric", "mirror.metric"],
  });
});

it("never brings in a provider excluded from a profile", () => {
  const only = workspace({
    bindings: [binding],
    profiles: { one: { members: { dashboard: "orin-nano-dev" } } },
  });
  expect(resolveWorkspace(only, sample)).toMatchObject({
    ok: false,
    members: [{ alias: "dashboard" }],
    bindings: [{ status: "disabled", candidates: [] }],
  });
});
it("checks consumer and provider keys independently of name, kind and version", () => {
  for (const [field, code] of [
    ["consumer", "unknown-interface"],
    ["provider", "interface-missing"],
  ] as const) {
    const config = workspace({
      bindings: [{ ...binding, [field]: binding[field].replace(".metric", ".invalid") }],
    });
    expect(resolveWorkspace(config, sample).issues[0]?.code).toBe(code);
  }
  const source = sample.get("metrics")!.source;
  if (source.version !== 2) throw Error();
  for (const change of [{ version: undefined }, { version: "2.0" }, { kind: "http" }, { name: "new" }]) {
    const provider = parseProjectDocument(
      JSON.stringify({
        ...source,
        interfaces: {
          provides: {
            metric: { ...source.interfaces!.provides!.metric, ...change },
          },
        },
      }),
    );
    const projects = new Map<string, ProjectDocument>(sample).set("metrics", provider);
    const result = resolveWorkspace(lab, projects);
    expect(result).toMatchObject({ ok: false, bindings: [{ status: "incompatible" }] });
    expect(result.members[0]!.environment.pending).toContain("Interface binding required");
  }
});
