import { test, expect, beforeEach, afterEach } from "vitest";
import {
  chmod,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdkSources, type SdkLanguage } from "@jetanvil/discovery/needs";
import { sdkRoot, previewSdk, applySdk, sdkConflict } from "../src/visualization-sdk.ts";

let tmp: string, root: string, folder: string;
const yes = () => true;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "ja-sdk-"));
  root = join(tmp, "project");
  folder = join(root, "src", "jetanvil_viz");
  await mkdir(join(root, "src"), { recursive: true });
  for (const language of ["python", "cpp"]) {
    const src = fileURLToPath(
      new URL(
        "../../../" + language + "/visualization/" + (language === "python" ? "jetanvil_viz/" : ""),
        import.meta.url,
      ),
    );
    await cp(src, join(tmp, language), { recursive: true });
    await cp(fileURLToPath(new URL("../../../LICENSE", import.meta.url)), join(tmp, language, "LICENSE"));
  }
});
afterEach(() => rm(tmp, { force: true, recursive: true }));

const plan = (language: SdkLanguage = "python", parent = "src") =>
  previewSdk(root, parent, language, join(tmp, language));

test.each(["cpp", "python"] as const)(
  "previews, copies and repairs just one missing %s file",
  async (language) => {
    const first = await plan(language);
    expect(await readdir(join(root, "src"))).toEqual([]);
    const files = await applySdk(first, yes);
    expect(files).toEqual([...sdkSources[language], "LICENSE"]);
    for (const file of files)
      expect((await readFile(join(folder, file))).equals(await readFile(join(tmp, language, file)))).toBe(
        true,
      );
    await mkdir(join(folder, "__pycache__"));
    expect(await applySdk(await plan(language), yes)).toEqual([]);
    await rm(join(folder, files[0]!));
    expect(await applySdk(await plan(language), yes)).toEqual([files[0]]);
    await rm(join(folder, files[0]!));
    await writeFile(join(folder, files[1]!), "manual change");
    const conflict = await plan(language);
    expect(sdkConflict(conflict)).toEqual([files[1]]);
    await expect(applySdk(conflict, yes)).rejects.toThrow("Conflicting SDK files");
    await expect(readFile(join(folder, files[0]!))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(folder, files[1]!), "utf8")).toBe("manual change");
  },
);

test("both SDKs share a folder, keeping their license and other files", async () => {
  await applySdk(await plan(), yes);
  const added = await applySdk(await plan("cpp"), yes);
  expect(added).toEqual([...sdkSources.cpp]);
  expect(await applySdk(await plan(), yes)).toEqual([]);
});

test("never writes outside the project after a directory swap", async () => {
  const before = await plan();
  const outside = join(tmp, "outside");
  await rename(join(root, "src"), outside);
  await symlink(outside, join(root, "src"));
  await expect(applySdk(before, yes)).rejects.toThrow("No SDK files written");
  expect(await readdir(outside)).toEqual([]);
  for (const path of ["/tmp", "..", "src/../src", ".git", "src/.ssh", "src//a"])
    await expect(plan("cpp", path)).rejects.toThrow();
});

test("refuses nested projects, links and unrelated Python modules", async () => {
  await writeFile(join(root, "src", "jetanvil_viz.py"), "user code");
  await expect(plan()).rejects.toThrow("module already exists");
  await rm(join(root, "src", "jetanvil_viz.py"));
  await mkdir(folder);
  await symlink(join(tmp, "python/view.js"), join(folder, "view.js"));
  await expect(plan()).rejects.toThrow("view.js");
  await rm(join(folder, "view.js"));
  await link(join(tmp, "python/index.html"), join(folder, "index.html"));
  expect(sdkConflict(await plan())).toEqual([]);
  await writeFile(join(root, "src", "jetanvil.yaml"), "");
  await expect(plan()).rejects.toThrow("nested project");
});

test("revalidates the project and files and cannot overwrite a concurrent creation", async () => {
  const before = await plan();
  await expect(applySdk(before, () => false)).rejects.toThrow("No SDK files written");
  await mkdir(folder);
  await writeFile(join(folder, "view.js"), "another writer");
  await expect(applySdk(before, yes)).rejects.toThrow("No SDK files written");
  expect(await readdir(folder)).toEqual(["view.js"]);
  expect(await readFile(join(folder, "view.js"), "utf8")).toBe("another writer");
  await rm(join(folder, "view.js"));
  const second = await plan();
  await rename(folder, folder + "-old");
  await mkdir(folder);
  await expect(applySdk(second, yes)).rejects.toThrow("No SDK files written");
  expect(await readdir(folder)).toEqual([]);
});

test("reports exactly what was created if the project changes during copying", async () => {
  const before = await plan();
  let calls = 0;
  await expect(applySdk(before, () => ++calls < 5)).rejects.toThrow("No SDK files written");
  expect(await readdir(folder)).toEqual([]);
  calls = 0;
  await expect(applySdk(await plan(), () => ++calls < 5)).rejects.toThrow(/New files.*__init__\.py/);
  expect(await readdir(folder)).toEqual(["__init__.py"]);
  expect(await readFile(join(folder, "__init__.py"))).toEqual(
    await readFile(join(tmp, "python/__init__.py")),
  );
  expect((await applySdk(await plan(), yes)).length).toBe(sdkSources.python.length);
});

test.skipIf(process.getuid?.() === 0)("a read-only parent prevents writing", async () => {
  const before = await plan();
  await chmod(join(root, "src"), 0o555);
  try {
    await expect(applySdk(before, yes)).rejects.toThrow(
      /Cannot write to .*src\/jetanvil_viz\. Check its permissions\. No SDK files written/,
    );
  } finally {
    await chmod(join(root, "src"), 0o755);
  }
  expect(await readdir(join(root, "src"))).toEqual([]);
});

test("accepts an explicitly opened project root alias but refuses linked children", async () => {
  const alias = join(tmp, "worktree");
  await symlink(root, alias);
  const here = await sdkRoot(alias);
  expect(here).toBe(root);
  const reviewed = await previewSdk(here, "src", "cpp", join(tmp, "cpp"));
  await applySdk(reviewed, yes);
  expect(await readFile(join(alias, "src/jetanvil_viz/CMakeLists.txt"))).toEqual(
    await readFile(join(tmp, "cpp/CMakeLists.txt")),
  );
  await symlink(join(root, "src"), join(root, "linked"));
  await expect(previewSdk(here, "linked", "cpp", join(tmp, "cpp"))).rejects.toThrow("links");
});
