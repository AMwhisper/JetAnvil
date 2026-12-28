import { getEventListeners } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalExecutor, type Command, type Stream } from "../src/executor.ts";

const executor = new LocalExecutor();

// Explicit synchronous writes give deterministic output even for failing commands.
function node(source: string, override: Partial<Command> = {}): Command {
  return {
    executable: process.execPath,
    cwd: tmpdir(),
    args: ["-e", "const write=require('node:fs').writeSync;" + source],
    timeoutMs: 3000,
    ...override,
  };
}

async function capture(command: Command, signal?: AbortSignal) {
  const output: Record<Stream, string[]> = { stdout: [], stderr: [] };
  const result = await executor.run(command, (stream, line) => output[stream].push(line), signal);
  return { result, ...output };
}

it("passes argv literally and limits the child to the supplied environment and working directory", async () => {
  const cmd = node(
    "write(1,JSON.stringify([process.cwd(),process.env.MARKER,process.env.PATH,...process.argv.slice(1)]))",
    { env: { MARKER: "local" } },
  );
  const args = ["a b", "$PATH", "*.json", "$(echo expanded)", ">&2", "", "'quoted'"];
  const abort = new AbortController();
  const { result, stdout, stderr } = await capture({ ...cmd, args: [...cmd.args, ...args] }, abort.signal);
  expect(result).toEqual({ status: "succeeded", exitCode: 0, signal: null });
  expect(JSON.parse(stdout[0]!)).toEqual([cmd.cwd, "local", null, ...args]);
  expect(stderr).toEqual([]);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});

it("preserves split UTF-8 characters, empty lines, CRLF, CR progress and final partial lines per stream", async () => {
  const { stdout, stderr, result } = await capture(
    node(String.raw`
    const data=Buffer.from("µ🙂");
    write(1,data.subarray(0,4));
    write(2,"one\r");
    setTimeout(()=>{
      write(1,data.subarray(4));write(1,"\r\n\nlast");
      write(2,"\ntwo\rthree");
    },25);
  `),
  );
  expect(stdout).toEqual(["µ🙂", "", "last"]);
  expect(stderr).toEqual(["one", "two", "three"]);
  expect(result.status).toBe("succeeded");
});

it("bounds unterminated output without splitting a surrogate pair", async () => {
  const { stdout } = await capture(node('write(1,"x".repeat(16383)+"🙂"+"y".repeat(13000))'));
  expect(stdout.length).toBeGreaterThan(1);
  expect(stdout.every((line) => line.isWellFormed() && line.length <= 16384)).toBe(true);
  expect(stdout.join("")).toBe("x".repeat(16383) + "🙂" + "y".repeat(13000));
});

it("reports stderr separately from exit status, including the last line before a failed exit", async () => {
  const { stderr, result } = await capture(node('write(2,"failed");process.exitCode=17'));
  expect(stderr).toEqual(["failed"]);
  expect(result).toEqual({ status: "failed", exitCode: 17, signal: null });
});

it("distinguishes failed spawn and invalid command data from an executed program's exit code", async () => {
  for (const override of [
    { executable: "node" },
    { cwd: "." },
    { env: { "bad=key": "value" } },
    { executable: join(tmpdir(), "missing-jetanvil-bin", "executable") },
    { args: ["bad\0argument"] },
    { timeoutMs: 0 },
    { timeoutMs: 2 ** 31 },
  ]) {
    const { result, stdout } = await capture(node('write(1,"unexpected")', override));
    expect(result).toMatchObject({
      status: "failed",
      exitCode: null,
      signal: null,
      error: expect.any(String),
    });
    expect(stdout).toEqual([]);
  }
});

it("never spawns a pre-canceled command", async () => {
  const { result } = await capture(node("process.exit(1)", { executable: "invalid" }), AbortSignal.abort());
  expect(result).toEqual({ status: "canceled", exitCode: null, signal: null });
});

it("streams while running and honors cancellation even if the child handles SIGTERM as success", async () => {
  const abort = new AbortController();
  const lines: string[] = [];
  const result = await executor.run(
    node(String.raw`
    process.on("SIGTERM",()=>process.exit(0));
    setInterval(()=>{},500);
    write(1,"running\n");
  `),
    (stream, line) => {
      lines.push(stream + " " + line);
      abort.abort();
    },
    abort.signal,
  );
  expect(lines).toEqual(["stdout running"]);
  expect(result.status).toBe("canceled");
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});

it("times out long-running commands and disposes the abort listener", async () => {
  const abort = new AbortController();
  const { result } = await capture(node("setInterval(()=>{},500)", { timeoutMs: 150 }), abort.signal);
  expect(result.status).toBe("timed-out");
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});

it("terminates a running process if the log subscriber throws", async () => {
  let calls = 0;
  const result = await executor.run(
    node(String.raw`
    write(2,"first\nsecond\n");
    setInterval(()=>{},500);
  `),
    () => {
      calls++;
      throw new Error("subscriber failed");
    },
  );
  expect(result).toMatchObject({ status: "failed", error: "subscriber failed" });
  expect(calls).toBe(1);
});

it.skipIf(process.platform === "win32")("reports an unexpected external signal as failure", async () => {
  const { result } = await capture(node('process.kill(process.pid,"SIGTERM")'));
  expect(result).toEqual({ status: "failed", exitCode: null, signal: "SIGTERM" });
});

it.skipIf(process.platform === "win32")(
  "escalates cancellation for a process that ignores SIGTERM",
  async () => {
    const abort = new AbortController();
    const result = await executor.run(
      node(String.raw`
    process.on("SIGTERM",()=>{});
    setInterval(()=>{},500);
    write(1,"running\n");
  `),
      () => abort.abort(),
      abort.signal,
    );
    expect(result).toEqual({ status: "canceled", exitCode: null, signal: "SIGKILL" });
  },
);

it.skipIf(process.platform === "win32")(
  "cancels descendants in the task's private process group",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "jetanvil-exec-"));
    try {
      const grandchild = String.raw`
      const fs=require("node:fs");
      process.on("SIGTERM",()=>{fs.writeFileSync("stopped","yes");process.exit(0)});
      setTimeout(()=>process.exit(4),2000);
      fs.writeSync(1,"grandchild running\n");
    `;
      const command = node(
        `
      process.on("SIGTERM",()=>{});
      const child=require("node:child_process").spawn(process.execPath,["-e",${JSON.stringify(grandchild)}],{stdio:"inherit"});
      child.on("close",code=>process.exit(code));
    `,
        { cwd },
      );
      const abort = new AbortController();
      const result = await executor.run(command, () => abort.abort(), abort.signal);
      expect(result.status).toBe("canceled");
      expect(readFileSync(join(cwd, "stopped"), "utf8")).toBe("yes");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
