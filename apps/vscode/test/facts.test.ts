import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DebianIndex } from "@jetanvil/core";
import { expect, it } from "vitest";
import { localFacts } from "../src/facts.ts";

const dist = fileURLToPath(new URL("../dist", import.meta.url));
const script = join(dist, "runner/debian_facts.py");
const snapshot = join(dist, "data/registry-v2-jetpack-6.2.1.json");
const bundled = join(dist, "data/debian-facts.json");
const hasApt =
  spawnSync("/usr/bin/python3", ["-I", "-B", "-c", "import apt_pkg"], {
    stdio: "ignore",
  }).status === 0;
const entry = {
  packageName: "device-private",
  packageVersion: "3:1~rc1",
  architecture: "arm64",
  debProvides: "device-runtime (= 0005), device-extra",
};

it.skipIf(!hasApt)(
  "expands the bundled facts through libapt without changing the frozen inputs",
  async () => {
    const bytes = readFileSync(bundled, "utf8");
    const base = JSON.parse(bytes);
    const signal = new AbortController().signal;
    expect(await localFacts(dist, [], signal)).toEqual(base);
    const expanded = await localFacts(dist, [entry], signal);
    const index = new DebianIndex(expanded, base.snapshotId);
    expect(index.compare("0005", "5")).toBe(0);
    expect(index.compare(entry.packageVersion, "36.4.4-20250616085344")).toBeGreaterThan(0);
    expect(index.names(entry)).toEqual(["device-private", "device-runtime", "device-extra"]);
    expect(readFileSync(bundled, "utf8")).toBe(bytes);
  },
);

it.skipIf(!hasApt)(
  "rejects conflicting modes, invalid stdin and unsupported Provides without dumping data",
  async () => {
    const flags = ["-I", "-B", script, snapshot, "--device-stdin", "--stdout"];
    for (const option of ["--device", "--check", "--out"]) {
      const cli = spawnSync("/usr/bin/python3", [...flags, option, snapshot], { timeout: 5000 });
      expect(cli.status).toBe(2);
    }
    for (const input of [
      "{",
      "null",
      "{}",
      '{"installed":null}',
      '{"installed":[{}]}',
      '{"installed":[{"packageVersion":"private-invalid-version"}]}',
    ]) {
      await new Promise<void>((resolve, reject) => {
        const cli = execFile("/usr/bin/python3", flags, { timeout: 5000 }, (error, stdout, stderr) => {
          try {
            expect(error?.code).toBe(1);
            expect(stdout).toBe("");
            expect(stderr).toMatch(/Debian facts error/);
            expect(stderr).not.toMatch(/Traceback|private-invalid-version/);
            resolve();
          } catch (error) {
            reject(error);
          }
        });
        cli.stdin!.end(input);
      });
    }
    const invalid = { ...entry, debProvides: "bad | other" };
    await expect(localFacts(dist, [invalid], new AbortController().signal)).rejects.toThrow(
      /Cannot compare Debian versions/,
    );
  },
);

// Keep transport tests available on hosts where the optional apt_pkg binding is missing.
async function withScript(source: string, test: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "jetanvil facts-"));
  try {
    mkdirSync(join(dir, "runner"));
    writeFileSync(join(dir, "runner/debian_facts.py"), source);
    await test(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("sends only comparison inputs over stdin with isolated Python and fixed arguments", async () => {
  const source = `
import json, sys, os
assert sys.flags.isolated and sys.flags.dont_write_bytecode
assert "HOME" not in os.environ and "PATH" not in os.environ
assert sys.argv[1:] == [os.path.join(os.getcwd(), "data", "registry-v2-jetpack-6.2.1.json"), "--device-stdin", "--stdout"]
print(json.dumps(json.load(sys.stdin)))
`;
  await withScript(source, async (dir) => {
    const pkg = { ...entry, files: [{ path: "/private", present: true }] };
    expect(await localFacts(dir, [pkg], new AbortController().signal)).toEqual({
      installed: [{ packageVersion: entry.packageVersion, debProvides: entry.debProvides }],
    });
  });
});

it("bounds input and output, handles early exits and rejects malformed replies", async () => {
  const signal = new AbortController().signal;
  await expect(localFacts("relative", [], signal)).rejects.toThrow(/absolute/);
  const huge = { ...entry, packageVersion: "0".repeat(8 * 1024 * 1024) };
  await expect(localFacts(dist, [huge], signal)).rejects.toThrow(/exceeds 8 MiB/);
  await withScript("import sys; sys.exit('private package error')", async (dir) => {
    await expect(localFacts(dir, Array(10000).fill(entry), signal)).rejects.toThrow(
      /^Cannot compare Debian versions\. Check python3-apt and the local inventory\.$/,
    );
  });
  await withScript('print("bad JSON")', async (dir) => {
    await expect(localFacts(dir, [], signal)).rejects.toThrow(/Invalid Debian comparison output/);
  });
  await withScript('print("x" * 9000000)', async (dir) => {
    await expect(localFacts(dir, [], signal)).rejects.toThrow(/output exceeds 8 MiB/);
  });
});

it("honors cancellation both before and during a comparison", async () => {
  await expect(localFacts(dist, [], AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  await withScript("import time; time.sleep(60)", async (dir) => {
    const abort = new AbortController();
    const pending = localFacts(dir, [], abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
