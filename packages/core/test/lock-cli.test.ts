import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";

const cli = fileURLToPath(new URL("../../../examples/workspace/inspect.ts", import.meta.url));
const config = readFileSync(new URL("../../../examples/cuda-tool-v2/jetanvil.yaml", import.meta.url), "utf8");

function fixture(text: string) {
  const root = mkdtempSync(join(tmpdir(), "jetanvil-lock-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "jetanvil.yaml");
  const lock = join(root, "jetanvil.lock");
  const log = join(root, "stderr.txt");
  writeFileSync(project, text);
  function invoke(flag: string) {
    const fd = openSync(log, "w");
    try {
      const result = spawnSync(process.execPath, [cli, "--project", project, flag], {
        stdio: ["ignore", "ignore", fd],
      });
      if (result.error) throw result.error;
      return { status: result.status, stderr: readFileSync(log, "utf8") };
    } finally {
      closeSync(fd);
      rmSync(log);
    }
  }
  return { root, lock, invoke };
}

it("refuses oversized formatted lock output before creating a file", () => {
  // 250 CUDA graphs fit in 8 MiB minified, but exceed the limit when indented for disk.
  const { project, target, capabilities } = parse(config);
  const environments = Object.fromEntries(Array.from({ length: 250 }, (_, i) => ["env" + i, {}]));
  const { root, invoke } = fixture(
    JSON.stringify({
      version: 2,
      project,
      defaults: { target, capabilities },
      defaultEnvironment: "env0",
      environments,
    }),
  );
  const result = invoke("--create-lock");
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("Lock exceeds 8 MiB");
  expect(readdirSync(root)).toEqual(["jetanvil.yaml"]);
}, 15000);

it("creates a readable lock once and preserves existing bytes on subsequent attempts", () => {
  const { lock, invoke } = fixture(config);
  expect(invoke("--create-lock").status).toBe(0);
  expect(invoke("--check-lock").status).toBe(0);
  writeFileSync(lock, "retained bytes");
  const result = invoke("--create-lock");
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("EEXIST");
  expect(readFileSync(lock, "utf8")).toBe("retained bytes");
}, 15000);
