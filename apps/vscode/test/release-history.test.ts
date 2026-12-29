import { expect, it, vi } from "vitest";
import type { VerifiedRelease, ProjectHistory } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { deployedProcessRequest } from "../src/process-request.ts";
import type { ProjectDelivery } from "../src/project-delivery.ts";
import { ReleaseHistory } from "../src/release-history.ts";

const target = {
  projectId: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7",
  environment: "dev",
  directory: "apps/metrics",
};
const key = target.projectId + "/dev";
const current = "a".repeat(64),
  releaseId = "b".repeat(64),
  legacy = "c".repeat(64);
const lockDigest = "d".repeat(64);
const summary = { createdAt: 1, files: 1, bytes: 12 };
const history: ProjectHistory = {
  ...target,
  current,
  skipped: 0,
  releases: [
    { ...summary, releaseId: current, kind: "source" },
    { ...summary, releaseId, kind: "locked", lockDigest, pythonVersion: "3.10.12", packageCount: 1 },
    { ...summary, releaseId: legacy, kind: "legacy", createdAt: 0 },
  ],
};
const result: VerifiedRelease = {
  ...target,
  current,
  releaseId,
  files: [{ path: "src/main.py", size: 12, sha256: "e".repeat(64), executable: false }],
  binding: {
    kind: "locked",
    lockDigest,
    pythonEnvironment: {
      source: "wheelhouse",
      mode: "isolated",
      requirements: ["demo==1.0"],
      lock: {
        pythonVersion: "3.10.12",
        platform: "linux-x86_64",
        packages: [{ name: "demo", version: "1.0", sha256: "f".repeat(64) }],
      },
    },
  },
};
const signal = new AbortController().signal;
async function fixture() {
  const item = new ReleaseHistory(target);
  const client = {
    projectHistory: vi.fn(async () => structuredClone(history)),
    verifyRelease: vi.fn(async () => structuredClone(result)),
    rollbackRelease: vi.fn(async () => ({ ...structuredClone(result), current: releaseId })),
  };
  await item.read(client, signal);
  return { item, client };
}

it("accepts only revision-scoped release intents and strips device inputs", () => {
  const raw = { type: "releaseAction", key, action: "rollback", releaseId };
  expect(
    parseMessage({ ...raw, revision: 7, directory: "/tmp", binding: "source", confirmed: true }, 7),
  ).toEqual(raw);
  for (const edit of [
    { revision: 6 },
    { action: "run" },
    { key: "../dev" },
    { releaseId: "latest" },
    { releaseId: releaseId.toUpperCase() },
  ])
    expect(parseMessage({ ...raw, revision: 7, ...edit }, 7)).toBeUndefined();
});

it("authorizes just one verified non-current release, independent of the Webview preview", async () => {
  const { item, client } = await fixture();
  expect(item.select("verify", legacy)).toBeUndefined();
  expect(item.select("verify", current)).toBeUndefined();
  expect(item.select("launch", releaseId)).toBeUndefined();
  item.view.preview = { releaseId, paths: [], packages: [], source: undefined };
  await expect(item.verify(client, "rollback", releaseId, signal)).rejects.toThrow(/review/);
  expect(client.rollbackRelease).not.toHaveBeenCalled();
  await item.verify(client, "verify", releaseId, signal);
  expect(item.view.preview).toEqual({
    releaseId,
    paths: ["src/main.py"],
    packages: [{ name: "demo", version: "1.0" }],
    source: "wheelhouse",
  });
  item.discard();
  expect(item.select("rollback", releaseId)).toBeUndefined();
  await item.verify(client, "verify", releaseId, signal);
  await item.verify(client, "rollback", releaseId, signal);
  expect(client.rollbackRelease).toHaveBeenCalledWith(
    { ...target, releaseId, expectedCurrent: current },
    signal,
  );
  expect(item.view.current).toBe(releaseId);
  expect(item.select("launch", releaseId)).toBeTruthy();
  expect(item.select("rollback", releaseId)).toBeUndefined();
  expect(item.view.preview).toBeUndefined();
});

it("rejects inconsistent summaries and discards approval on a failed switch", async () => {
  const { item, client } = await fixture();
  client.verifyRelease.mockResolvedValueOnce({ ...result, binding: { kind: "source" } });
  await expect(item.verify(client, "verify", releaseId, signal)).rejects.toThrow(/history/);
  expect(item.select("rollback", releaseId)).toBeUndefined();
  await item.verify(client, "verify", releaseId, signal);
  client.rollbackRelease.mockRejectedValueOnce(Error("changed"));
  await expect(item.verify(client, "rollback", releaseId, signal)).rejects.toThrow(/changed/);
  expect(item.select("rollback", releaseId)).toBeUndefined();
});

it("launches the verified environment with only the saved local command, enforcing identity and frozen pins", () => {
  const delivery = {
    key,
    view: { directory: target.directory },
    settings: { runtime: { type: "python", entry: "src/main.py", args: ["local"] } },
  } as unknown as ProjectDelivery;
  const saved = { ...result, current: releaseId, runtime: { entry: "remote.py" } };
  expect(deployedProcessRequest(delivery, saved)).toMatchObject({
    releaseId,
    runtime: { entry: "src/main.py", args: ["local"] },
    pythonEnvironment: { source: "wheelhouse", requirements: ["demo==1.0"] },
  });
  expect(() => deployedProcessRequest(delivery, result)).toThrow(/changed/);
  expect(() => deployedProcessRequest(delivery, { ...saved, directory: "other" })).toThrow(/changed/);
  expect(() => deployedProcessRequest(delivery, { ...saved, files: [] })).toThrow(/runtime.entry/);
  delivery.settings.lock = { mode: "frozen" };
  expect(() => deployedProcessRequest(delivery, saved)).toThrow(/Frozen/);
});
