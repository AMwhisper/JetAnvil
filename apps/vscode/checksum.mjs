import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const { name, version } = JSON.parse(await readFile(new URL("package.json", import.meta.url), "utf8"));
const file = name + "-" + version + ".vsix";
const directory = new URL("../../dist/", import.meta.url);
const digest = createHash("sha256").update(await readFile(new URL(file, directory))).digest("hex");
await writeFile(new URL(file + ".sha256", directory), digest + "  " + file + "\n");
