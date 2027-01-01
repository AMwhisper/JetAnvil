import { projectBuildPlan, type ProjectBuildPlan } from "@jetanvil/core";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject, type BuiltProject, type ProjectSource } from "../src/index.ts";

const projects: string[] = [];
const builds: BuiltProject[] = [];
const signal = new AbortController().signal;
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(builds.splice(0).map((result) => result.dispose()));
  for (const dir of projects.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function project(files: Record<string, string | Buffer>) {
  const root = mkdtempSync(join(tmpdir(), "jetanvil source tree-"));
  projects.push(root);
  const sources = Object.entries(files).map(([source, content]) => {
    const path = join(root, source);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return { source, path: "app/" + source };
  });
  return { root, sources };
}

async function build(
  dir: { root: string; sources: ProjectSource[] },
  plan: ProjectBuildPlan,
  onLog: (line: string) => void = () => {},
  cancel = signal,
) {
  const result = await buildProject(dir.root, dir.sources, plan, cancel, onLog);
  builds.push(result);
  return result;
}

const custom = (outputs = ["result"]) =>
  projectBuildPlan({
    build: {
      system: "custom",
      source: "pkg",
      env: { MARK: "local value" },
      command: [process.execPath, "make.cjs", "@OUTPUT@", "@BUILD@", "$HOME", "$(echo literal)", "a b"],
      outputs,
    },
  })!;
const prelude = String.raw`
const fs = require("node:fs");
const { join } = require("node:path");
const output = process.env.JETANVIL_OUTPUT_DIR;
const build = process.env.JETANVIL_BUILD_DIR;
const out = line => fs.writeSync(1, line + "\n");
const err = line => fs.writeSync(2, line + "\n");
`;
const generated = 'fs.writeFileSync(join(output,"result"), "created");';

it("freezes only selected inputs, preserves mapping and literal argv, and produces a complete transport tree", async () => {
  vi.stubEnv("NOT_FOR_BUILD", "private");
  const data = Buffer.alloc(300001, 9);
  const script =
    prelude +
    String.raw`
    const assert = require("node:assert/strict");
    assert.equal(fs.existsSync("../private"), false);
    assert.equal(process.env.NOT_FOR_BUILD, undefined);
    assert.equal(process.env.MARK, "local value");
    assert.deepEqual(process.argv.slice(2), ["@OUTPUT@", "@BUILD@", "$HOME", "$(echo literal)", "a b"]);
    assert.notEqual(output, build);
    fs.writeFileSync(join(build, "scratch"), "temporary");
    fs.writeFileSync(join(output, "extra"), "not selected");
    fs.writeFileSync(join(output, "result"), fs.readFileSync("data"), {mode: 0o755});
    fs.writeFileSync("data", "modified by tool");
    out("working:" + process.cwd());
    err("stderr message");
  `;
  const dir = project({ "pkg/make.cjs": script, "pkg/data": data, empty: "" });
  dir.sources.push({ source: "pkg/data", path: "second/data" });
  writeFileSync(join(dir.root, "private"), "secret");
  const log: string[] = [];
  const result = await build(dir, custom(), (line) => log.push(line));
  expect(log).toContain("stderr message");
  const cwd = log.find((line) => line.startsWith("working:"))!.slice(8);
  expect(cwd).not.toContain(dir.root);
  expect(existsSync(cwd)).toBe(false);
  expect(result.root).not.toContain(dir.root);
  expect(readFileSync(join(dir.root, "pkg/data"))).toEqual(data);
  expect(readFileSync(join(result.root, "app/pkg/data"))).toEqual(data);
  expect(readFileSync(join(result.root, "second/data"))).toEqual(data);
  expect(result.sources).toEqual(
    ["app/empty", "app/pkg/data", "app/pkg/make.cjs", "artifacts/result", "second/data"].map((path) => ({
      source: path,
      path,
    })),
  );
  expect(result.artifacts).toEqual([
    {
      path: "artifacts/result",
      size: data.length,
      executable: true,
      sha256: createHash("sha256").update(data).digest("hex"),
    },
  ]);
  expect(readdirSync(join(result.root, "artifacts"))).toEqual(["result"]);
  expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  await result.verify([...dir.sources].reverse(), signal);
  const repeated = await build(dir, custom());
  expect(repeated.fingerprint).toBe(result.fingerprint);
  expect(repeated.root).not.toBe(result.root);
  await Promise.all([result.dispose(), result.dispose()]);
  expect(existsSync(result.root)).toBe(false);
  await expect(result.verify(dir.sources, signal)).rejects.toThrow(/changed/);
});

it("detects input mapping, byte, mode, artifact, unexpected tree and cancellation changes", async () => {
  const dir = project({ "pkg/make.cjs": prelude + generated, data: "123" });
  const result = await build(dir, custom());
  await expect(result.verify(dir.sources.slice(0, 1), signal)).rejects.toThrow(/changed/);
  await expect(
    result.verify(
      dir.sources.map((v) => ({ ...v, path: "moved/" + v.path })),
      signal,
    ),
  ).rejects.toThrow(/changed/);
  await expect(result.verify(dir.sources, AbortSignal.abort())).rejects.toThrow();
  writeFileSync(join(dir.root, "data"), "321");
  await expect(result.verify(dir.sources, signal)).rejects.toThrow(/changed/);
  writeFileSync(join(dir.root, "data"), "123");
  chmodSync(join(dir.root, "data"), 0o700);
  await expect(result.verify(dir.sources, signal)).rejects.toThrow(/changed/);
  chmodSync(join(dir.root, "data"), 0o600);
  await result.verify(dir.sources, signal);
  writeFileSync(join(result.root, "extra"), "");
  await expect(result.verify(dir.sources, signal)).rejects.toThrow(/changed/);
  rmSync(join(result.root, "extra"));
  writeFileSync(join(result.root, "artifacts/result"), "changed");
  await expect(result.verify(dir.sources, signal)).rejects.toThrow(/changed/);
});

it("detects only published ELF machine identifiers, independent of the source tools", async () => {
  const script =
    prelude +
    String.raw`
    for (const [name, machine] of [["a",62], ["b",183], ["c",183], ["d",3]]) {
      const data = Buffer.alloc(20);
      data.writeUInt32BE(0x7f454c46);
      data[5] = 1;
      data.writeUInt16LE(machine, 18);
      fs.writeFileSync(join(output, name), data);
    }
  `;
  const dir = project({ "pkg/make.cjs": script });
  const built = await build(dir, custom(["a", "b", "c", "d"]));
  expect(built.architectures).toEqual(["amd64", "arm64"]);
  const only = await build(dir, custom(["c"]));
  expect(only.architectures).toEqual(["arm64"]);
  expect(only.fingerprint).not.toBe(built.fingerprint);
});

it.each([
  ["no artifact", "", /Missing declared/],
  ["file symlink", 'fs.symlinkSync("elsewhere", join(output, "result"))', /symbolic links/],
  ["folder symlink", 'fs.symlinkSync(build, join(output, "alias"))', /symbolic links/],
  ["hard link", 'fs.linkSync("make.cjs", join(output, "result"))', /hard links/],
  ["replaced output directory", "fs.rmdirSync(output); fs.symlinkSync(build, output)", /directory|loop/i],
  ["command failure", "process.exit(17)", /exit code 17/],
] as const)("rejects %s and removes the temporary working directory", async (_, script, error) => {
  const dir = project({ "pkg/make.cjs": prelude + '\nout("stage:" + build);\n' + script });
  const lines: string[] = [];
  await expect(build(dir, custom(), (line) => lines.push(line))).rejects.toThrow(error);
  expect(existsSync(lines.find((s) => s.startsWith("stage:"))!.slice(6))).toBe(false);
});

it("names the published programs that are Python scripts by their own first line", async () => {
  const script = "#!/usr/bin/python3\\nimport sys\\n";
  const files = {
    node: [script, 0o755],
    "node.v2": [script, 0o700],
    wrapper: ["#!/bin/sh\\nexec ./program\\n", 0o755],
    // The option follows right after the part that is read.
    long: ["#!/" + "x".repeat(117) + "/python3 -I\\n", 0o755],
    program: ["\\x7fELF" + "x".repeat(200), 0o755],
    empty: ["", 0o755],
    "module.py": [script, 0o644],
  };
  const dir = project({
    "pkg/make.cjs":
      prelude +
      Object.entries(files)
        .map(
          ([name, [text, mode]]) => `fs.writeFileSync(join(output,"${name}"), "${text}", { mode: ${mode} });`,
        )
        .join("\n"),
  });
  const result = await build(dir, custom(Object.keys(files)));
  expect(result.scripts.sort()).toEqual(["artifacts/node", "artifacts/node.v2"]);
  expect(result.architectures).toEqual([]);
});

it("rejects adapter substitution and extra commands before running anything", async () => {
  const dir = project({ "pkg/make.cjs": prelude + generated });
  const pythonPlan = projectBuildPlan({ build: { system: "python" } })!;
  const customPlan = custom();
  await expect(build(dir, { ...pythonPlan, commands: customPlan.commands })).rejects.toThrow(/adapter/);
  await expect(
    build(dir, { ...customPlan, commands: [...customPlan.commands, ...customPlan.commands] }),
  ).rejects.toThrow(/adapter/);
});

it("rejects path traversal, unavailable sources, collisions and linked inputs", async () => {
  const dir = project({ "pkg/make.cjs": prelude + generated });
  for (const changes of [
    { directory: "../host" },
    { outputs: ["../file"] },
    { source: "/tmp" },
    { source: "absent" },
  ])
    await expect(build(dir, { ...custom(), ...changes })).rejects.toThrow();
  const source = dir.sources[0]!;
  for (const path of ["artifacts", "artifacts/result", "artifacts/result/source"])
    await expect(build({ ...dir, sources: [{ ...source, path }] }, custom())).rejects.toThrow(
      /shadow|uplicate/,
    );
  symlinkSync("pkg/make.cjs", join(dir.root, "symlink"));
  await expect(build({ ...dir, sources: [{ source: "symlink", path: "linked" }] }, custom())).rejects.toThrow(
    /symlink/,
  );
  linkSync(join(dir.root, "pkg/make.cjs"), join(dir.root, "hardlink"));
  await expect(build(dir, custom())).rejects.toThrow(/hard links/);
});

it("cancels a running command from its log callback, cleans staging and observes a total timeout", async () => {
  const dir = project({ "pkg/make.cjs": prelude + '\nout("stage:" + build); setInterval(()=>{},1000)' });
  const controller = new AbortController();
  let stage = "";
  await expect(
    build(
      dir,
      custom(),
      (line) => {
        if (line.startsWith("stage:")) {
          stage = line.slice(6);
          controller.abort();
        }
      },
      controller.signal,
    ),
  ).rejects.toThrow(/canceled/);
  expect(stage).toBeTruthy();
  expect(existsSync(stage)).toBe(false);
  await expect(build(dir, { ...custom(), timeoutSeconds: 1 })).rejects.toThrow(/timed out/);
  await expect(build(dir, custom(), () => {}, AbortSignal.abort())).rejects.toThrow();
});

it("sanitizes and bounds logs without stopping an otherwise successful build", async () => {
  const dir = project({
    "pkg/make.cjs": prelude + 'out("\\x1b[31mBEGIN\\x1b[0m"); out("line\\n".repeat(4000));' + generated,
  });
  const lines: string[] = [];
  await build(dir, custom(), (line) => lines.push(line));
  expect(lines).toContain("BEGIN");
  expect(lines.at(-1)).toMatch(/truncated/);
  expect(lines.length).toBeLessThanOrEqual(1001);
});

const python = spawnSync("/usr/bin/python3", ["-I", "-c", "import pip, setuptools, wheel"]);
it.skipIf(python.status !== 0)(
  "builds an offline wheel without modifying the source directory",
  async () => {
    const dir = project({
      "pkg/setup.py":
        'from setuptools import setup\nsetup(name="jetanvil_fixture",version="1.0",py_modules=["demo"])',
      "pkg/demo.py": "value = 1\n",
    });
    const plan = projectBuildPlan({
      build: { system: "python", source: "pkg", env: { PATH: "/usr/bin:/bin" } },
    })!;
    const result = await build(dir, plan);
    expect(result.artifacts).toHaveLength(1);
    expect(result.artifacts[0]!.path).toMatch(/^artifacts\/jetanvil_fixture-1\.0-.*\.whl$/);
    expect(readdirSync(join(dir.root, "pkg")).sort()).toEqual(["demo.py", "setup.py"]);
    await result.verify(dir.sources, signal);
  },
  20000,
);

it.skipIf(!["/usr/bin/cmake", "/usr/bin/cc", "/usr/bin/make"].every(existsSync))(
  "configures, compiles and installs a minimal CMake project into a private prefix",
  async () => {
    const dir = project({
      "CMakeLists.txt":
        "cmake_minimum_required(VERSION 3.16)\nproject(local C)\nif(NOT FEATURE)\nmessage(FATAL_ERROR missing)\nendif()\nadd_executable(check main.c)\ninstall(TARGETS check DESTINATION bin)\n",
      "main.c": "int main(void){return 0;}\n",
    });
    const plan = projectBuildPlan({
      build: {
        system: "cmake",
        directory: "native",
        options: { FEATURE: true },
        env: { PATH: "/usr/bin:/bin" },
      },
    })!;
    const result = await build(dir, plan);
    expect(result.artifacts).toMatchObject([{ path: "native/bin/check", executable: true }]);
    expect(statSync(join(result.root, "native/bin/check")).mode & 0o111).toBeTruthy();
    expect(readdirSync(dir.root).sort()).toEqual(["CMakeLists.txt", "main.c"]);
    if (process.arch === "x64") expect(result.architectures).toEqual(["amd64"]);
    if (process.arch === "arm64") expect(result.architectures).toEqual(["arm64"]);
    await result.verify(dir.sources, signal);
  },
  20000,
);
