// Only the source allowlist, MIT notice and runnable examples enter the extension.
// Keep old snapshots for identifying unmodified copies when a later SDK changes.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sdkSources } from "../../packages/discovery/src/visualization.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const snapshot = new URL("./sdk/0.2.56.json", import.meta.url);

export async function bundleSdk(output) {
  const files = new Map();
  const include = async (source, path) => {
    const input = join(root, source);
    if (!(await lstat(input)).isFile()) throw Error("Missing regular SDK file: " + source);
    files.set(path, await readFile(input));
  };
  for (const [language, entries] of Object.entries(sdkSources)) {
    const base = language === "cpp" ? "cpp/visualization/" : "python/visualization/jetanvil_viz/";
    for (const path of entries) await include(base + path, language + "/" + path);
    await include("LICENSE", language + "/LICENSE");
  }
  for (const file of ["dashboard.py", "dashboard.cpp", "CMakeLists.txt"])
    await include("examples/visualization/minimal/" + file, "examples/" + file);

  const hashes = Object.fromEntries(
    Array.from(files, ([path, data]) => [path, createHash("sha256").update(data).digest("hex")]),
  );
  const manifest = JSON.stringify(hashes, null, 2) + "\n";
  if (!output) {
    await mkdir(new URL("./sdk/", import.meta.url), { recursive: true });
    return writeFile(snapshot, manifest, { flag: "wx" });
  }
  if ((await readFile(snapshot, "utf8")) !== manifest)
    throw Error(
      "The visualization SDK changed. Review its files and create a new snapshot in apps/vscode/sdk.",
    );
  files.set("manifest.json", manifest);
  for (const [name, data] of files) {
    const dest = join(output, "sdk", name);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, data, { flag: "wx" });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--snapshot") await bundleSdk();
