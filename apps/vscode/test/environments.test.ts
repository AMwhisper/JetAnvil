import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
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
