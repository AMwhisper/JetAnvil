import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect, beforeEach, afterEach } from "vitest";
import { validateProjectV2Structure } from "@jetanvil/contracts";
import { discoverProject, draftProject, previewFiles } from "../src/index.ts";

const id = "c82b5e77-34f2-45aa-8180-16e73505d22a";
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ja-discovery-"));
});
afterEach(async () => rm(root, { recursive: true, force: true }));
async function file(path: string, data = "") {
  const name = join(root, path);
  await mkdir(dirname(name), { recursive: true });
  await writeFile(name, data);
}

it("discovers both ends of a shared interface without scheduling any task", async () => {
  const base = fileURLToPath(new URL("../../../examples/workspace/", import.meta.url));
  const dashboard = await discoverProject(join(base, "dashboard"));
  const metrics = await discoverProject(join(base, "metrics"));
  expect(dashboard.adapters).toEqual(["python", "ros2"]);
  expect(metrics.adapters).toEqual(["cmake", "ros2"]);
  expect(metrics.interfaces).toMatchObject([
    { role: "provides", kind: "ros2", name: "metrics_interfaces.msg.Metric" },
  ]);
  expect(dashboard.interfaces).toMatchObject([
    { role: "requires", kind: "ros2", name: "metrics_interfaces.msg.Metric" },
  ]);
  expect(dashboard.dependencies).toContainEqual(
    expect.objectContaining({ name: "packaging", version: ">=23,<24", source: "pyproject.toml", line: 5 }),
  );
  const draft = draftProject(dashboard, id);
  expect(draft.adapters?.ros2?.mode).toBe("client");
  expect(draft.dependencies?.run).toEqual([{ kind: "python", name: "packaging", version: ">=23,<24" }]);
  expect(draft.tasks).toBeUndefined();
  expect(validateProjectV2Structure(draft).ok).toBe(true);
});

it("treats a colcon workspace as one project and omits internal package dependencies", async () => {
  await file(
    "src/reader/package.xml",
    "<package><name>reader</name><depend>types</depend><exec_depend>rclpy</exec_depend><export><build_type>ament_python</build_type></export></package>",
  );
  await file("settings.yaml", "enabled: true");
  await file("src/reader/reader.py", "from types.msg import Level");
  await file(
    "src/types/package.xml",
    "<package><name>types</name><buildtool_depend>ament_cmake</buildtool_depend></package>",
  );
  await file("src/types/msg/Level.msg", "float32 reading");
  await file("src/types/CMakeLists.txt", "find_package(ament_cmake REQUIRED)");
  await file("install/obsolete/package.xml", "<package><name>old</name></package>");
  const report = await discoverProject(root);
  expect(report.packages.map((p) => p.name)).toEqual(["reader", "types"]);
  const draft = draftProject(report, id);
  expect((await previewFiles(root, draft.files)).selected).toEqual(report.files.selected);
  expect(draft.adapters?.ros2).toEqual({ mode: "workspace", sourceDirectory: "src" });
  expect(draft.dependencies?.run).toEqual([{ kind: "ros2", name: "rclpy" }]);
  expect(draft.interfaces?.requires).toBeUndefined();
  expect(draft.interfaces?.provides).toEqual({ "interface-1": { kind: "ros2", name: "types.msg.Level" } });
  expect(validateProjectV2Structure(draft).ok).toBe(true);
});

it("reads literals without executing Python, importing the project or following index options", async () => {
  const marker = join(root, "executed");
  const write = 'open("' + marker + '","w").close()';
  await file("setup.py", write + '\nsetup(install_requires=["Pillow>=9", dynamic()])');
  await file("json.py", write);
  await file("app.py", "import os\nimport cv2 # import not_a_package");
  await file(
    "requirements.txt",
    "flask==2.0.1\n--index-url https://example.org/secret-token\n-e file:///elsewhere",
  );
  await file("src/math.cu");
  await file("models/test.onnx");
  const report = await discoverProject(root);
  await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
  expect(report.adapters).toEqual(["ai", "cuda", "python"]);
  expect(report.dependencies).toContainEqual({
    kind: "python",
    name: "cv2",
    confidence: "detected",
    line: 2,
    phase: "run",
    source: "app.py",
  });
  expect(report.issues).toHaveLength(3);
  expect(JSON.stringify(report)).not.toContain("secret-token");
  const draft = draftProject(report, id);
  expect(draft.inference).toBeUndefined();
  expect(draft.models).toEqual({ "model-1": { path: "models/test.onnx", format: "onnx" } });
  expect(draft.dependencies?.run).toEqual([
    { kind: "python", name: "flask", version: "==2.0.1" },
    { kind: "python", name: "Pillow", version: ">=9" },
  ]);
  expect(validateProjectV2Structure(draft).ok).toBe(true);
});

it("reports unparseable, oversized or dynamic source without treating it as an empty manifest", async () => {
  await file("bad.py", "bad syntax");
  await file("setup.py", "setup(install_requires=my_deps)");
  await file("package.xml", '<!DOCTYPE package [<!ENTITY x "unsafe">]><package><name>&x;</name></package>');
  await file("large.py", " ".repeat(256 * 1024 + 1));
  const report = await discoverProject(root);
  expect(report.issues.map((i) => i.path).sort()).toEqual(["bad.py", "large.py", "package.xml", "setup.py"]);
  expect(report.packages).toEqual([]);
});

it("recognizes generic projects and prunes generated files, caches, credentials and nested projects", async () => {
  for (const path of [
    "a.txt",
    "build/app.py",
    "install/package.xml",
    "log/one",
    "src/__pycache__/x.pyc",
    "run.log",
    "a.pem",
    ".env.local",
    "credentials.json",
    ".ssh/id_ed25519",
    "nested/jetanvil.yaml",
    "nested/app.py",
  ])
    await file(path);
  const report = await discoverProject(root);
  expect(report.adapters).toEqual(["generic"]);
  expect(report.files.selected.map((f) => f.path)).toEqual(["a.txt"]);
  expect(report.files.excluded.filter((f) => f.reason === "Generated")).toHaveLength(5);
  expect(report.files.excluded.some((f) => f.path === "nested/")).toBe(true);
});

it("applies nested gitignore rules and evaluates required groups after all filters", async () => {
  await file(".gitignore", "*.txt\nsrc/skip/\n");
  await file("src/.gitignore", "!keep.txt\n");
  for (const path of ["src/keep.txt", "src/hide.txt", "src/skip/keep.txt", "src/app.py", "docs/readme.md"])
    await file(path, "abcd");
  const preview = await previewFiles(root, {
    groups: {
      source: { include: ["src/**"] },
      extra: { include: ["**/*.py"] },
      docs: { include: ["docs/**"], required: true },
    },
    exclude: ["docs/**"],
  });
  expect(preview.selected).toEqual([
    { path: "src/app.py", size: 4, groups: ["extra", "source"] },
    { path: "src/keep.txt", size: 4, groups: ["source"] },
  ]);
  expect(preview.totalBytes).toBe(8);
  expect(preview.issues).toMatchObject([{ path: "files.groups.docs" }]);
  const all = await previewFiles(root, {
    useGitIgnore: false,
    groups: { source: { include: ["src/**"], exclude: ["**/*.py"] } },
  });
  expect(all.selected).toHaveLength(3);
});

it("never follows escaping, protected, excluded or directory links even when explicitly enabled", async () => {
  await file("public.txt");
  await file(".env");
  await file("hidden.txt");
  await file(".gitignore", "hidden.txt");
  for (const [name, to] of [
    ["key", "./.env"],
    ["copy", "./public.txt"],
    ["outside", "/etc/passwd"],
    ["private", "hidden.txt"],
    ["loop", "."],
  ] as const)
    await symlink(to, join(root, name));
  expect((await previewFiles(root)).selected.map((f) => f.path)).toEqual(["public.txt"]);
  expect((await previewFiles(root, { followSymlinks: true })).selected.map((f) => f.path)).toEqual([
    "copy",
    "public.txt",
  ]);
  await expect(previewFiles(root, { exclude: ["../outside"] })).rejects.toThrow("relative glob");
});

it("reports stale generated ABI hints and missing literal resources without trusting either", async () => {
  await file("build/lib/meter.cpython-38-aarch64-linux-gnu.so");
  await file("MANIFEST.in", "include samples/missing.onnx\ninclude src/demo.py\n");
  await file("src/demo.py", "pass");
  const report = await discoverProject(root);
  expect(report.issues.map((i) => i.message)).toEqual([
    "Missing or excluded include at line 1",
    "Excluded historical Python 3.8 binary. Check target ABI.",
  ]);
  expect(draftProject(report, id).dependencies).toBeUndefined();
  expect(report.models).toEqual([]);
});
