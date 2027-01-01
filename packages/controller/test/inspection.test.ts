import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ProjectTarget } from "../src/index.ts";
import { inspection } from "../src/project.ts";
import { prelude, session, setup } from "./ssh-peer.ts";

const target: ProjectTarget = {
  projectId: "f0a795f9-763c-47eb-87b5-d44ab65128a2",
  environment: "dev",
  directory: "apps/monitor",
};
const missing = { ...target, releaseId: null, integrity: "missing", files: 0, bytes: 0, busy: false };
const verified = {
  ...target,
  releaseId: "b".repeat(64),
  integrity: "verified",
  files: 1,
  bytes: 30,
  busy: true,
};

it("supports a legacy connection without treating inspection as a required capability", async () => {
  const { connection } = setup(session + 'send({"deviceId":"local"}, 2)\nsys.stdin.read()');
  await connection.connect();
  await expect(connection.inspectProject(target)).rejects.toThrow(/lacks/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
});

it("checks the target before sending and leaves a missing directory untouched", async () => {
  const { connection, dir } = setup();
  await expect(connection.inspectProject(target)).rejects.toThrow(/Connect/);
  await connection.connect();
  await expect(connection.inspectProject(target, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  for (const change of [
    { projectId: "a" },
    { environment: ".." },
    { directory: "/etc/test" },
    { files: [] },
    { pid: 1 },
  ]) {
    await expect(connection.inspectProject({ ...target, ...change })).rejects.toThrow();
  }
  await expect(connection.inspectProject(target)).resolves.toEqual(missing);
  expect(existsSync(join(dir, "apps"))).toBe(false);
  expect(existsSync(join(dir, ".jetanvil"))).toBe(false);
});

it("accepts empty files, metadata on changed releases and a busy project in a different directory", () => {
  for (const value of [
    missing,
    verified,
    { ...verified, bytes: 0 },
    { ...verified, integrity: "changed" },
    { ...missing, busy: true },
    { ...verified, nodes: [] },
    { ...verified, nodes: ["ros/lib/pkg/node"] },
  ])
    expect(inspection(target, value)).toEqual(value);
  const paths = Array.from({ length: verified.files + 1 }, (_, i) => "node" + i);
  for (const value of [
    { ...verified, nodes: paths },
    { ...verified, nodes: ["/usr/bin/python3"] },
    // Nothing is known about the programs of files that changed.
    { ...verified, integrity: "changed", nodes: ["node"] },
    { ...missing, nodes: ["node"] },
  ])
    expect(() => inspection(target, value)).toThrow();
});

it.each([
  { ...verified, projectId: "other" },
  { ...verified, environment: "release" },
  { ...verified, directory: "apps" },
  { ...verified, releaseId: "a".repeat(63) },
  { ...verified, releaseId: null },
  { ...verified, integrity: "missing" },
  { ...verified, integrity: "clean" },
  { ...verified, files: 0, bytes: 0 },
  { ...verified, files: 2001 },
  { ...verified, files: 1.5 },
  { ...verified, bytes: -1 },
  { ...verified, bytes: 8 * 1024 ** 3 + 1 },
  { ...verified, bytes: "30" },
  { ...verified, busy: 1 },
  { ...verified, pid: 123 },
  { ...missing, files: 1 },
  { ...missing, bytes: 1 },
  { ...missing, releaseId: verified.releaseId },
])("refuses inconsistent or out-of-scope inspection responses %#", (value) => {
  expect(() => inspection(target, value)).toThrow(/inspection response/);
});

it("never accepts a swapped target on the SSH wire", async () => {
  const { connection } = setup(
    prelude +
      [
        'hello["capabilities"].append("project.inspect")',
        "send(hello)",
        "request=read()",
        'assert request["method"]=="project.inspect"',
        'assert set(request["params"])=={"projectId","environment","directory"}',
        'send({**request["params"],"environment":"other","integrity":"missing","busy":False,"releaseId":None,"files":0,"bytes":0},2)',
        "sys.stdin.read()",
      ].join("\n"),
  );
  await connection.connect();
  await expect(connection.inspectProject(target)).rejects.toThrow(/inspection response/);
  expect(connection.connected).toBe(false);
});
