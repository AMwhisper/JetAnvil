import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { parseProjectV2 } from "@jetanvil/core";
import { inspectWorkspace } from "@jetanvil/discovery/workspace";
import type {
  PythonEnvironmentRequest as Request,
  PythonEnvironmentResult as Result,
} from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { ProjectEnvironments } from "../src/environments.ts";
import type { ExplorerView } from "../src/protocol.ts";

const catalog = await inspectWorkspace(
  fileURLToPath(new URL("../../../examples/workspace/jetanvil.workspace.yaml", import.meta.url)),
);
const [a, b] = catalog.plan.members;
const first = a!.project.id + "/" + a!.environment.name;
const second = b!.project.id + "/" + b!.environment.name;
function fixture() {
  const env = new ProjectEnvironments();
  env.configure(a!.project, a!.environment.name, "unused", catalog);
  const client = {
    inspectEnvironment: vi.fn(async ({ projectId, environment }: Request): Promise<Result> => ({
      projectId,
      environment,
      status: "missing",
      directory: "/tmp/place",
      fingerprint: "e".repeat(64),
      packages: [],
      pythonVersion: "3.10.12",
      reused: false,
    })),
    installEnvironment: vi.fn(async (input: Request): Promise<Result> => ({
      ...(await client.inspectEnvironment(input)),
      status: "ready",
      packages: [{ name: "packaging", version: "23.2" }],
    })),
  };
  return { env, client, signal: new AbortController().signal };
}
function preferences(scope: string, values = new Map<string, unknown>()) {
  return {
    scope,
    storage: {
      get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) : fallback) as T,
      update: async (key: string, value: unknown) => {
        values.set(key, value);
      },
    },
  };
}

it("restores an explicit source across reconnects and reloads but never restores approval or observations", async () => {
  const { env, client, signal } = fixture();
  const preferencesA = preferences("A");
  const open = (target: ProjectEnvironments, prefs = preferencesA) =>
    target.configure(a!.project, a!.environment.name, "unused", catalog, prefs);
  const manifest = env.get(first)!.signature;
  open(env);
  env.setSource(first, "pypi");
  const prior = env.get(first)!;
  await env.rememberSource(prior);
  await prior.update(client, true, signal);
  env.reset();
  expect(env.get(first)!.view.source).toBe("wheelhouse");
  open(env);
  const restored = env.get(first)!;
  expect(restored).not.toBe(prior);
  expect(restored.view).toMatchObject({ status: "unchecked", source: "pypi" });
  expect(restored.view.directory).toBeUndefined();
  expect(restored.signature).toBe(manifest);
  expect(env.get(second)!.view.source).toBe("wheelhouse");
  client.inspectEnvironment.mockClear();
  await env.inspectAll(client, signal);
  expect(client.inspectEnvironment).toHaveBeenCalledTimes(2);
  expect(client.inspectEnvironment).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: a!.project.id, source: "pypi" }),
    signal,
  );
  expect(client.installEnvironment).toHaveBeenCalledTimes(1);
  const reopened = new ProjectEnvironments();
  open(reopened);
  expect(reopened.get(first)!.spec!.source).toBe("pypi");
  open(reopened, { ...preferencesA, scope: "B" });
  expect(reopened.get(first)!.spec!.source).toBe("wheelhouse");
  open(reopened, preferences("A"));
  expect(reopened.get(first)!.spec!.source).toBe("wheelhouse");
  open(reopened);
  expect(reopened.get(first)!.spec!.source).toBe("pypi");
  reopened.setSource(first, "wheelhouse");
  await reopened.rememberSource(reopened.get(first)!);
  await reopened.rememberSource(prior);
  reopened.reset();
  open(reopened);
  expect(reopened.get(first)!.spec!.source).toBe("wheelhouse");
});

it("keeps different environments independent and rejects invalid saved sources", async () => {
  const env = new ProjectEnvironments();
  const values = new Map<string, unknown>();
  const prefs = preferences("host", values);
  const project = parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id: a!.project.id, name: "demo" },
      defaultEnvironment: "dev",
      defaults: { dependencies: { run: [{ kind: "python", name: "packaging" }] } },
      environments: { dev: {}, release: {} },
    }),
  );
  const open = (name: string) => {
    env.configure(project, name, "unused", undefined, prefs);
    return env.get(project.id + "/" + name)!;
  };
  const dev = open("dev");
  env.setSource(dev.key, "pypi");
  await env.rememberSource(dev);
  expect(open("release").spec!.source).toBe("wheelhouse");
  expect(open("dev").spec!.source).toBe("pypi");
  expect([...values.values()]).toEqual(["pypi"]);
  values.set([...values.keys()][0]!, "https://other");
  env.reset();
  expect(open("dev").spec!.source).toBe("wheelhouse");
});
it("keeps the source and observations scoped to a current member, plan and host", async () => {
  const { env, client, signal } = fixture();
  const rows = [
    { key: first, member: true },
    { key: second, member: false },
  ] as ExplorerView["rows"];
  env.decorate({ rows } as ExplorerView);
  expect(rows[0]!.dependencies!.assessments.find((a) => a.key === "python:packaging")?.status).toBe(
    "Isolated",
  );
  expect(rows[1]!.dependencies).toBeUndefined();
  const entry = env.get(first)!;
  expect(entry.spec).toEqual({ mode: "isolated", source: "wheelhouse", requirements: ["packaging<24,>=23"] });
  expect(env.get(second)!.spec!.requirements).toEqual(["packaging>=24"]);
  await entry.update(client, true, signal);
  expect(entry.view.status).toBe("ready");
  env.configure(b!.project, b!.environment.name, "unused", catalog);
  expect(env.get(first)).toBe(entry);
  env.setSource(first, "pypi");
  expect(entry.view.status).toBe("unchecked");
  expect(entry.view.packages).toBeUndefined();
  expect(env.get(second)!.view.source).toBe("wheelhouse");
  env.reset();
  expect(env.get(first)!.view.source).toBe("wheelhouse");
  expect(env.get(first)).not.toBe(entry);
});
it("isolates failure while checking all members without installing", async () => {
  const { env, client, signal } = fixture();
  client.inspectEnvironment.mockRejectedValueOnce(Error("No support"));
  await env.inspectAll(client, signal);
  expect(env.get(first)!.view).toMatchObject({ status: "error", error: "No support" });
  expect(env.get(second)!.view.status).toBe("missing");
  expect(client.installEnvironment).not.toHaveBeenCalled();
});
it("discards late cancellation and results from a previous connection", async () => {
  const { env, client, signal } = fixture();
  const controller = new AbortController();
  const entry = env.get(first)!;
  const wait = entry.update(client, true, controller.signal);
  expect(entry.view.status).toBe("installing");
  controller.abort();
  await expect(wait).rejects.toThrow();
  expect(entry.view.status).toBe("unchecked");
  const retry = entry.update(client, true, signal);
  env.reset();
  await retry;
  expect(env.get(first)!.view.status).toBe("unchecked");
});
it("accepts only known intents for this revision and never trusts page-supplied pip options", () => {
  const input = {
    type: "environmentAction",
    action: "install",
    key: first,
    source: "pypi",
    requirements: ["--index-url"],
    revision: 8,
  };
  expect(parseMessage(input, 8)).toEqual({ type: input.type, action: "install", key: first });
  expect(parseMessage(input, 9)).toBeUndefined();
  expect(parseMessage({ ...input, action: "source", source: "https://other" }, 8)).toBeUndefined();
  expect(parseMessage({ ...input, key: "../other" }, 8)).toBeUndefined();
  expect(parseMessage({ ...input, action: "execute" }, 8)).toBeUndefined();
});

it("takes packages from PyPI after an adaptation check, unless the user chose another source before", async () => {
  const values = new Map<string, unknown>();
  const prefs = preferences("A", values);
  const open = () => {
    const { env } = fixture();
    env.configure(a!.project, a!.environment.name, "unused", catalog, prefs);
    return env;
  };
  const env = open();
  await env.usePyPI(first);
  expect(env.get(first)!.view.source).toBe("pypi");
  expect(env.get(second)!.view.source).toBe("wheelhouse");
  expect(open().get(first)!.view.source).toBe("pypi");
  env.setSource(first, "wheelhouse");
  await env.rememberSource(env.get(first)!);
  await env.usePyPI(first);
  expect(env.get(first)!.view.source).toBe("wheelhouse");
  // Without a verified device there is nothing to remember it for.
  const { env: offline } = fixture();
  await offline.usePyPI(first);
  expect(offline.get(first)!.view.source).toBe("wheelhouse");
});

it("snapshots the selected member, source, and only its mapped setup imports", () => {
  const { env } = fixture();
  const project = env.get(first)!;
  const checks = [
    { name: "packaging", module: "packaging.version" },
    { name: "other", module: "foreign_sdk" },
  ];
  const before = project.setupInput(checks);
  expect(before.request.projectId + "/" + before.request.environment).toBe(first);
  expect(before.imports).toEqual(["packaging.version"]);
  expect(project.setupInput(undefined).imports).toEqual([]);
  env.setSource(first, "pypi");
  expect(before.request.source).toBe("wheelhouse");
  expect(project.setupInput(checks).request.source).toBe("pypi");
  expect(env.get(second)!.spec?.source).toBe("wheelhouse");
});
