import { projectBuildPlan, type ProjectBuildPlan } from "@jetanvil/core";
import { createHash } from "node:crypto";
import type { SpawnOptions } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeTargetBuild } from "../src/target-build.ts";
import { buildProject } from "../src/build.ts";
import { maxChunk } from "../src/artifacts.ts";

const ssh = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  spawn: ssh,
}));
const real = await vi.importActual<typeof import("node:child_process")>("node:child_process");
const runner = fileURLToPath(new URL("../../../python/runner", import.meta.url));
const profile = { host: "dev@nano", jumpHost: "bastion", configFile: "/private/config" };
let root: string;
let machine = "aarch64";
let alter: (script: string) => string;
const system = statSync("/");
const target = createHash("sha256")
  .update(readFileSync("/proc/sys/kernel/random/boot_id"))
  .update(":" + process.geteuid!() + ":" + system.dev + ":" + system.ino)
  .digest("hex");
const build = (plan: ProjectBuildPlan, signal: AbortSignal, work: string, log: (line: string) => void) =>
  executeTargetBuild(runner, profile, plan, work, signal, log, target);

function plan(code: string) {
  return projectBuildPlan({
    build: {
      location: "target",
      system: "custom",
      command: ["python3", "-c", code, "'$() @BUILD@ | literal"],
      outputs: ["result"],
    },
  })!;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "target build "));
  mkdirSync(join(root, "source"));
  mkdirSync(join(root, "output"));
  writeFileSync(join(root, "source", "in"), "");
  machine = "aarch64";
  alter = (script) => script;
  // Keep the real worker, shell quoting, pipes and child process groups. Substitute only SSH and uname.
  ssh.mockImplementation((exe: string, args: string[], options: SpawnOptions) => {
    expect(exe).toBe("/usr/bin/ssh");
    expect(args).toContain("StrictHostKeyChecking=yes");
    expect(args.slice(0, 3)).toEqual(["-T", "-J", "bastion"]);
    expect(args.at(-2)).toBe(profile.host);
    const command = args.at(-1)!;
    expect(command).not.toContain("literal");
    return real.spawn(
      "/bin/sh",
      ["-c", alter(command.replace("os.uname().machine", JSON.stringify(machine)))],
      options,
    );
  });
});
afterEach(() => {
  ssh.mockReset();
  rmSync(root, { recursive: true, force: true });
});

it("sends only frozen sources, preserves literal argv and verifies the published result", async () => {
  const bytes = Buffer.alloc(maxChunk * 2 + 77, 0xfe);
  writeFileSync(join(root, "multi block"), bytes);
  const logs: string[] = [];
  const result = await buildProject(
    root,
    [{ source: "multi block", path: "payload" }],
    plan(
      "import os,sys,pathlib as p; " +
        "assert set(os.listdir()) == {'multi block'}; " +
        "print(sys.argv[1],flush=True); " +
        "out=p.Path(os.environ['JETANVIL_OUTPUT_DIR'])/'result'; " +
        "out.write_bytes(p.Path('multi block').read_bytes()); out.chmod(0o700)",
    ),
    new AbortController().signal,
    (s) => logs.push(s),
    { executeTargetBuild: (p, w, s, l) => build(p, s, w, l) },
  );
  try {
    expect(logs).toContain("'$() @BUILD@ | literal");
    expect(existsSync(result.compiledSourceRoot)).toBe(false);
    expect(readFileSync(join(result.root, "artifacts/result")).equals(bytes)).toBe(true);
    expect(statSync(join(result.root, "artifacts/result")).mode & 0o100).toBe(0o100);
    expect(result.artifacts[0]?.executable).toBe(true);
    await result.verify([{ source: "multi block", path: "payload" }], new AbortController().signal);
  } finally {
    await result.dispose();
  }
});

it("rejects a non-ARM64 device before uploading", async () => {
  machine = "x86_64";
  const log = vi.fn();
  await expect(build(plan("pass"), new AbortController().signal, root, log)).rejects.toThrow(/Linux ARM64/);
  expect(log).not.toHaveBeenCalled();
});

it("blocks output links and also validates the path supplied by a remote peer", async () => {
  const action = (code: string) =>
    build(
      plan("import os; path=os.environ['JETANVIL_OUTPUT_DIR']+'/result'; " + code),
      new AbortController().signal,
      root,
      () => {},
    );
  await expect(action("os.symlink('/etc/os-release',path)")).rejects.toThrow(/without links/);
  alter = (s) => s.replace("emit(file=relative,", 'emit(file="../escaped",');
  await expect(action("open(path,'w').close()")).rejects.toThrow(/path/);
  expect(existsSync(join(root, "escaped"))).toBe(false);
});

it("checks hashes on both sides, including empty files", async () => {
  const action = () =>
    build(
      plan("import os;open(os.environ['JETANVIL_OUTPUT_DIR']+'/result','w').close()"),
      new AbortController().signal,
      root,
      () => {},
    );
  alter = (s) =>
    s.replace('if receive() != {"sha256": digest.hexdigest()}', 'if receive() != {"sha256": "changed"}');
  await expect(action()).rejects.toThrow(/input SHA-256 mismatch/);
  alter = (s) => s.replace("emit(sha256=digest.hexdigest())", 'emit(sha256="0"*64)');
  await expect(action()).rejects.toThrow(/artifact SHA-256 mismatch/);
});

it("cancels an active command and removes the temporary workspace", async () => {
  const ctrl = new AbortController();
  let remote: string | undefined;
  await expect(
    build(plan("import os,time;print(os.getcwd(),flush=True);time.sleep(30)"), ctrl.signal, root, (line) => {
      if (line.startsWith("/tmp/jetanvil-build-")) {
        remote = line;
        ctrl.abort();
      }
    }),
  ).rejects.toThrow(/abort/i);
  expect(remote).toMatch(/^\/tmp\/jetanvil-build-.*\/source$/);
  expect(existsSync(remote!)).toBe(false);
}, 6000);

it("rejects a different SSH destination before uploading files", async () => {
  const log = vi.fn();
  await expect(
    executeTargetBuild(
      runner,
      profile,
      plan("pass"),
      root,
      new AbortController().signal,
      log,
      "0".repeat(64),
    ),
  ).rejects.toThrow(/SSH target changed/);
  expect(log).not.toHaveBeenCalled();
});
