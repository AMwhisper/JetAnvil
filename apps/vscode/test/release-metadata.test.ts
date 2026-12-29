import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { SSHConnection } from "@jetanvil/controller";
import { parseProjectV2 } from "@jetanvil/core";
import { gitProvenance, promptReleaseDetails } from "../src/release-metadata.ts";
import { ProjectDelivery, deliveryReview, deliverySummary } from "../src/project-delivery.ts";
import { gitStatusLabel } from "../src/protocol.ts";
import { checkpointProtections } from "../src/workspace-checkpoint.ts";

async function temp() {
  const root = await mkdtemp(join(tmpdir(), "ja-version-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

const signal = new AbortController().signal;
it("reads a project-scoped Git snapshot even in detached HEAD, with no fallback to unrelated changes", async () => {
  const root = await temp();
  const dir = join(root, "project");
  await mkdir(dir);
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    }).trim();
  expect(await gitProvenance(dir, signal)).toEqual({ git: "not-tracked" });
  expect(await gitProvenance(join(dir, "missing"), signal)).toEqual({ git: "unavailable" });
  git("init", "-q", "--template=");
  expect(await gitProvenance(dir, signal)).toEqual({ git: "no-commits" });
  await writeFile(join(dir, "file"), "one");
  git("add", "project/file");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "init");
  const commit = git("rev-parse", "HEAD");
  git("checkout", "-q", "--detach");
  await writeFile(join(root, "unrelated"), "two");
  expect(await gitProvenance(dir, signal)).toEqual({ commit, dirty: false });
  await writeFile(join(dir, "new"), "new");
  expect(await gitProvenance(dir, signal)).toEqual({ commit, dirty: true });
  git("add", "project/new");
  expect(await gitProvenance(dir, signal)).toEqual({ commit, dirty: true });
  await expect(gitProvenance(dir, AbortSignal.abort())).rejects.toThrow();
});

it("edits a transient draft atomically, invalidates prior approval and consumes it only on publication", async () => {
  const root = await temp();
  const yaml = JSON.stringify({
    version: 2,
    project: { id: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7", name: "demo" },
    environment: "dev",
  });
  const path = join(root, "jetanvil.yaml");
  await writeFile(path, yaml);
  await writeFile(join(root, "code.py"), "print(1)");
  const project = new ProjectDelivery(path, yaml, parseProjectV2(yaml), "dev", undefined, "Not created");
  const call = vi.fn(async (input) => ({
    current: !!input.approved,
    files: [],
    needed: [],
    removed: [],
    previous: null,
    metadata: input.metadata,
  }));
  const transfer = (write: boolean) =>
    project.transfer({ transferProject: call } as unknown as SSHConnection, write, signal, vi.fn());
  await transfer(false);
  const fill = async (...answers: (string | undefined)[]) =>
    project.chooseReleaseDetails(
      async () => answers.shift(),
      () => true,
    );
  expect(await fill("  Replay  ", "test A")).toBe(true);
  expect(project.pending).toBeUndefined();
  expect(await fill("not saved", undefined)).toBe(false);
  expect(await fill("x".repeat(81))).toBe(false);
  expect(await fill("new", "a\nb")).toBe(false);
  const plan = await transfer(false);
  expect(plan.metadata).toEqual({ name: "Replay", notes: "test A", git: "not-tracked" });
  expect(deliveryReview(plan)).toEqual([
    { label: "Release name", description: "Replay" },
    { label: "Deployment notes", description: "test A" },
    { label: "Git status", description: "Git · Not tracked" },
  ]);
  const current = { ...plan, current: true, directory: "apps/replay" };
  expect(deliverySummary(current, "host").detail).toContain("Git · Not tracked");
  expect(deliveryReview(current)[0]?.detail).toMatch(/published release keeps/);
  expect((await transfer(true)).metadata).toEqual(plan.metadata);
  expect((await transfer(false)).metadata).toEqual({ git: "not-tracked" });
  const prompt = vi.fn(async () => "discarded");
  expect(await promptReleaseDetails("project", {}, prompt, () => false)).toBeUndefined();
  expect(prompt).toHaveBeenCalledOnce();
});

it("protects checkpoints from other profiles in this workspace without trusting unrelated settings", () => {
  const first = "a".repeat(64),
    second = "b".repeat(64),
    other = "c".repeat(64);
  const entries = new Map([
    ["workspaceCheckpoint.v1.a", first],
    ["workspaceCheckpoint.v1.b", second],
    ["anything", other],
  ]);
  const store = {
    keys: () => [...entries.keys()],
    get: vi.fn((key: string) => ({
      members: [null, { releaseId: entries.get(key) }, { releaseId: "__proto__" }],
    })),
  };
  expect(checkpointProtections(store)).toEqual({
    [first]: "Saved workspace checkpoint",
    [second]: "Saved workspace checkpoint",
  });
});

it("distinguishes local Git observations from release snapshots without guessing old commits", () => {
  const commit = "a".repeat(40);
  expect(gitStatusLabel({ commit, dirty: false }, "preview")).toBe("Git · aaaaaaaaaaaa");
  expect(gitStatusLabel({ commit, dirty: true }, "history")).toBe("Git · aaaaaaaaaaaa · Uncommitted changes");
  expect(gitStatusLabel({ git: "no-commits" }, "history")).toBe("Git · No commits yet");
  expect(gitStatusLabel(undefined, "history")).toBe("Git · Not tracked at deployment");
  expect(gitStatusLabel({ git: "unavailable" }, "preview")).toBe("Git · Status unavailable");
});
