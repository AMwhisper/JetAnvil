import { mkdtemp, writeFile, readFile, symlink, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { createConfiguration, draftWorkspace, inspectFolder, readManifest } from "../src/import.ts";
import { readYaml } from "@jetanvil/core";

it("previews a two-root import, creates only the approved bytes and never overwrites", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(join(tmpdir(), "ja-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "one"));
  await mkdir(join(root, "two"));
  const a = await inspectFolder(join(root, "one"));
  const b = await inspectFolder(join(root, "two"));
  expect(a.mode).toBe("create");
  await expect(readFile(a.path)).rejects.toMatchObject({ code: "ENOENT" });
  expect(() => draftWorkspace(root, [a, a])).toThrow("distinct");
  const text = draftWorkspace(root, [a, b]);
  expect(readYaml(text).value).toMatchObject({
    projects: {
      one: { projectId: a.project.id, path: "one" },
      two: { projectId: b.project.id, path: "two" },
    },
  });
  await createConfiguration(a.path, a.yaml);
  expect((await inspectFolder(a.root)).project.id).toBe(a.project.id);
  await writeFile(b.path, "user edit");
  await expect(createConfiguration(b.path, b.yaml)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(b.path, "utf8")).toBe("user edit");
  await symlink(b.path, join(root, "jetanvil.yaml"));
  await expect(inspectFolder(root)).rejects.toThrow();
  await expect(readManifest(b.path, 1)).rejects.toThrow("size limit");
});
it("previews existing project UUIDs and a non-destructive v1 migration", async () => {
  const examples = fileURLToPath(new URL("../../../examples/", import.meta.url));
  const dashboard = await inspectFolder(join(examples, "workspace/dashboard"));
  expect(dashboard.mode).toBe("existing");
  expect(dashboard.project.name).toBe("sample-dashboard");
  const legacy = await inspectFolder(join(examples, "cuda-tool"));
  expect(legacy.mode).toBe("upgrade");
  expect(legacy.project.version).toBe(2);
  expect(await readFile(legacy.path, "utf8")).toContain("version: 1");
});
