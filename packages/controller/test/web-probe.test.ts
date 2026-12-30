import { expect, it } from "vitest";
import { headlessDiagnostics, webProbeRequest, webProbeResult } from "../src/web-probe.ts";
import { prelude, setup } from "./ssh-peer.ts";

it("bounds the target and rejects inconsistent or untrusted status fields", () => {
  const request = { port: 8080, readiness: "http", pid: 120 } as const;
  for (const invalid of [
    { port: 0 },
    { port: 65536 },
    { pid: -1 },
    { path: "//host" },
    { path: "/a/../b" },
    { path: "/\r\n" },
  ])
    expect(() => webProbeRequest({ ...request, ...invalid })).toThrow();
  const verified = { status: "verified", pid: 321, httpStatus: 200, wildcard: true };
  expect(webProbeResult(verified, request)).toEqual(verified);
  for (const bad of [
    { pid: null },
    { pid: undefined },
    { httpStatus: 500 },
    { status: "wrong-owner" },
    { httpStatus: undefined },
    { status: "offline" },
    { host: "localhost" },
    { wildcard: "true" },
  ])
    expect(() => webProbeResult({ ...verified, ...bad }, request)).toThrow();
  expect(() => webProbeResult(verified, { port: 8080 })).toThrow();
  const diag = {
    display: "unknown",
    session: "unknown",
    virtualDisplay: false,
    userManager: false,
    ssh: true,
  };
  expect(headlessDiagnostics(diag)).toEqual(diag);
  expect(() => headlessDiagnostics({ ...diag, bootTarget: "malformed" })).toThrow();
  expect(() => headlessDiagnostics({ ...diag, display: "enabled" })).toThrow();
});

it("supports old peers without launching additional probes", async () => {
  const { connection } = setup(prelude + "send(hello)\nsys.stdin.read()");
  await connection.connect();
  await expect(connection.probeWebApp({ port: 8000 })).rejects.toThrow(/lacks/);
  await expect(connection.inspectHeadless()).rejects.toThrow(/lacks/);
  expect(connection.connected).toBe(true);
});

it("drains a canceled probe without killing the main connection", async () => {
  const { connection } = setup(
    prelude +
      String.raw`
hello["capabilities"].extend(["web.probe", "device.headless"])
send(hello)
request=read()
assert request["method"]=="web.probe"
assert request["params"]=={"port":5000, "protocol":"http", "readiness":"tcp", "path":"/"}
send({"status":"unverified","wildcard":False},2)
assert read()["method"]=="device.headless"
send({"display":"connected","session":"unknown","virtualDisplay":False,"userManager":False,"ssh":True},3)
sys.stdin.read()
`,
  );
  await connection.connect();
  const source = new AbortController();
  const pending = connection.probeWebApp({ port: 5000 }, source.signal);
  source.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(connection.inspectHeadless()).resolves.toMatchObject({ display: "connected" });
  expect(connection.connected).toBe(true);
});
