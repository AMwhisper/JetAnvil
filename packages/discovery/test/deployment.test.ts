import { mkdir, mkdtemp, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, onTestFinished } from "vitest";
import { checkDeploymentDirectory, parseProjectV2 } from "@jetanvil/core";
import { deploymentFiles, destination, projectInputs } from "../src/deployment.ts";

const id = "1a7ee8bb-3845-417c-9b35-35c708a7516d";
const doc = (deployment = {}) =>
  parseProjectV2(JSON.stringify({ version: 2, project: { id, name: "example" }, deployment }));
it("scopes managed roots by persistent UUID and environment, and distinguishes direct directories", () => {
  const base = ".jetanvil/projects/" + id + "/default";
  expect(destination(doc(), "default").directory).toBe(base);
  expect(destination(doc({ directory: "robot files" }), "default").directory).toBe(base + "/robot files");
  expect(destination(doc({ mode: "direct", directory: "/srv/edge/app" }), "default")).toMatchObject({
    mode: "direct",
    directory: "/srv/edge/app",
  });
  expect(destination(doc(), "default", "robot/metrics").directory).toBe("robot/metrics");
  for (const deployment of [{ mode: "direct" }, { mode: "container" }, { retention: 2 }])
    expect(() => destination(doc(deployment), "default")).toThrow();
});
it.each([
  "/",
  ".",
  "..",
  "a/../b",
  "~",
  "~/.ssh",
  ".jetanvil/workspaces",
  "/etc//folder",
  "/etc/test",
  "/tmp",
  "/tmp/.secret",
  "a\nb",
  "hello/",
])("rejects unsafe override %j", (path) => expect(() => checkDeploymentDirectory(path)).toThrow());
it("publishes the entire selected set, detects flat collisions, and fails closed on empty groups", () => {
  const selected = Array.from({ length: 230 }, (_, i) => ({
    path: "src/" + i + "/main.py",
    size: 0,
    groups: ["src"],
  }));
  const files = { selected, excluded: [], totalBytes: 0, issues: [] };
  expect(deploymentFiles(files, {})).toHaveLength(230);
  expect(() => deploymentFiles(files, { deployment: { layout: "flat" } })).toThrow("Duplicate");
  expect(() => deploymentFiles(files, { deployment: { groups: [] } })).toThrow("No files");
  expect(() => deploymentFiles({ ...files, issues: [{ path: "src", message: "Missing" }] }, {})).toThrow(
    "Missing",
  );
});
it("respects exclusions, deployment groups and safe link materialization", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-selection-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/main.py"), "");
  await writeFile(join(root, ".env"), "");
  await writeFile(join(root, "config.yaml"), "");
  await symlink("../.env", join(root, "src/secret"));
  await symlink("main.py", join(root, "src/link"));
  expect(
    await projectInputs(root, {
      files: { followSymlinks: true, groups: { app: { include: ["src/**"] }, cfg: { include: ["*.yaml"] } } },
      deployment: { groups: ["app"] },
    }),
  ).toEqual([
    { source: "src/main.py", path: "src/link" },
    { source: "src/main.py", path: "src/main.py" },
  ]);
  await symlink("../config.yaml", join(root, "src/other-group"));
  await expect(
    projectInputs(root, {
      files: { followSymlinks: true, groups: { app: { include: ["src/**"] }, cfg: { include: ["*.yaml"] } } },
      deployment: { groups: ["app"] },
    }),
  ).rejects.toThrow("outside the deployment groups");
});
