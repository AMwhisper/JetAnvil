/** Build self-contained desktop bundles. Never include a workspace, device inventory or node_modules in the VSIX. */
import { mkdir, copyFile, readFile, writeFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { build as viteBuild } from "vite";
import { bundleSdk } from "./visualization-sdk.mjs";
import { fixture } from "../../examples/yolov8-tensorrt/fixtures.ts";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const output = path.resolve("dist");
await rm(output, { recursive: true, force: true });
await bundleSdk(output);
await mkdir("dist/data", { recursive: true });
await mkdir("dist/runner", { recursive: true });
await mkdir("../../dist", { recursive: true });
for (const file of [
  "data/snapshots/registry-v2-jetpack-6.2.1.json",
  "examples/yolov8-tensorrt/debian-facts.json",
]) {
  await copyFile(path.join("../..", file), path.join("dist/data", path.basename(file)));
}

// The virtual example has no repository-relative schema. Keep the original YAML line numbers.
const example = await readFile("../../examples/yolov8-tensorrt/jetanvil.yaml", "utf8");
// Only Registry-declared Provider files can be probed. Keep this catalog
// next to the trusted Runner, outside of the webview resource root.
const graph = JSON.parse(await readFile("dist/data/registry-v2-jetpack-6.2.1.json", "utf8"));
// Core embeds these rows directly. Refuse stale or edited catalog inputs before packaging.
const releases = await readFile("../../data/snapshots/jetpack.json");
if (
  createHash("sha256").update(releases).digest("hex") !==
    "837e5287692ea6f72282d104eb9b8126d680478767034a12aeb053c22da907d4" ||
  JSON.parse(releases.toString()).parentSnapshotId !== graph.metadata.snapshotId
)
  throw new Error("Check the JetPack compatibility catalog and its parent Registry.");
const catalog = graph.providers.map(({ artifactRef, filePath }) => {
  const artifact = graph.artifacts.find((a) => a.id === artifactRef && a.format === "deb");
  if (!artifact?.files?.some((f) => f.path === filePath))
    throw new Error("Provider lacks a declared file in the bundled registry.");
  return { packageName: artifact.packageName, path: filePath };
});
// A separate installed-only profile keeps the frozen 6.2.1 graph intact.
const installed = await readFile("../../data/profiles/orin-nano-7.2.2.json");
if (createHash("sha256").update(installed).digest("hex") !== "6767a743b29fbe7ecb5e39ab219f868fe850d08ac33279e94ed66ec9c489f0e3")
  throw new Error("Check the installed-file profile for Orin Nano.");
const native = JSON.parse(installed.toString());
for (const { packageName, path } of native.providers) catalog.push({ packageName, path });
await writeFile("dist/runner/catalog.json", JSON.stringify(catalog) + "\n");
for (const helper of ["runner.py", "ros_install.py", "target_build.py"])
  await copyFile("../../python/runner/" + helper, "dist/runner/" + helper);
await copyFile("src/image.py", "dist/image.py");
await copyFile("../../examples/yolov8-tensorrt/images/coffee.png", "dist/data/coffee.png");
await copyFile("../../examples/yolov8-tensorrt/videos/coffee-pan.mp4", "dist/data/coffee-pan.mp4");
await copyFile("../../python/runner/bootstrap.py", "dist/runner/bootstrap.py");
await copyFile("../../tools/debian_facts.py", "dist/runner/debian_facts.py");
await copyFile("../../examples/yolov8-tensorrt/orin-sample.json", "dist/runner/orin-sample.json");
// Exactly the same inert placeholder bytes as the lifecycle and rehearsal examples.
for (const [role, file] of [
  ["model", "models/yolov8.onnx"],
  ["application", "bin/yolov8-onnx"],
  ["engine", "engines/yolov8.engine"],
]) {
  const dest = path.join("dist/demo", file);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, fixture(role));
}
await writeFile(
  "dist/data/jetanvil.yaml",
  example.replace(/^# yaml-language-server:.*/, "# JetAnvil · YOLOv8 ONNX · Read-only example"),
);
const host = await bundle({
  entryPoints: {
    extension: "src/extension.ts",
    worker: "src/worker.ts",
    rehearsal: "../../examples/yolov8-tensorrt/rehearsal-task.ts",
  },
  bundle: true,
  platform: "node",
  target: "node24",
  outdir: output,
  format: "cjs",
  external: ["vscode"],
  outExtension: { ".js": ".cjs" },
  metafile: true,
  sourcemap: process.env.JETANVIL_DEBUG === "1" ? "external" : false,
});
await viteBuild({
  configFile: false,
  publicDir: false,
  build: {
    outDir: path.join(output, "webview"),
    lib: {
      entry: "webview-ui/main.tsx",
      name: "JetAnvilWorkspace",
      formats: ["iife"],
      fileName: () => "main.js",
      cssFileName: "styles",
    },
    target: "es2022",
    reportCompressedSize: false,
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});

// Ship the original notices of every dependency compiled into either runtime.
const modules = new Set(["react", "react-dom", "scheduler"]);
for (const name of Object.keys(host.metafile.inputs)) {
  const match = name.replaceAll("\\", "/").match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (match) modules.add(match[1]);
}
const notices = [
  "coffee-pan.mp4 is a silent pan derived from coffee.png.\n" +
    "coffee.png by Rachel Michetti (CC0) via scikit-image\n" +
    "https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.coffee\n" +
    "https://creativecommons.org/publicdomain/zero/1.0/",
];
for (const name of [...modules].sort()) {
  const folder = path.resolve("../../node_modules", name);
  const { version } = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
  const license = await readFile(path.join(folder, name === "ignore" ? "LICENSE-MIT" : "LICENSE"), "utf8");
  notices.push(name + " " + version + "\n\n" + license);
}
await writeFile("dist/THIRD_PARTY_NOTICES.txt", notices.join("\n\n"));
