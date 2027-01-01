import { expect, it, vi } from "vitest";
import { parseProjectV2, parseWorkspace, resolveWorkspace } from "@jetanvil/core";
import type { AptPlan, SSHConnection } from "@jetanvil/controller";
import { WorkspaceApt } from "../src/apt.ts";
import { parseMessage } from "../src/bridge.ts";

const clientId = "2787ab67-4ee0-464e-b16a-a3dab44b734d";
const bridgeId = "7383090e-f2e0-43c4-9a22-11f664885b1e";
const file = "/lab/client/jetanvil.yaml";
const config = parseWorkspace(
  JSON.stringify({
    version: 1,
    workspace: { name: "lab", id: "d12a4842-9602-45ce-a03b-5c43d9995a16" },
    projects: {
      client: { projectId: clientId, path: "client" },
      bridge: { projectId: bridgeId, path: "bridge" },
    },
    devices: { edge: { displayName: "Orin Nano 8GB", target: { architecture: "arm64" } } },
    defaultProfile: "lab",
    profiles: { lab: { device: "edge", members: { client: "dev", bridge: "dev" } } },
  }),
);
const shared = (version: string) => ({ kind: "apt", name: "libshared1", version });
function project(id: string, name: string, dependencies: object, allowChanges = true) {
  return parseProjectV2(
    JSON.stringify({
      version: 2,
      project: { id, name },
      environment: "dev",
      dependencies,
      isolation: { system: { allowChanges } },
    }),
  );
}

function workspace(version = "<2", allowChanges = true, incomplete = false) {
  const client = project(clientId, "reading-client", {
    build: [shared("=9")],
    run: [shared(">=1"), { kind: "python", name: "packaging" }],
  });
  const projects = new Map([["client", client]]);
  if (!incomplete)
    projects.set("bridge", project(bridgeId, "serial-bridge", { deploy: [shared(version)] }, allowChanges));
  const roots = new Map([...projects.keys()].map((alias) => [alias, "/lab/" + alias]));
  return new WorkspaceApt(client, "dev", file, {
    config,
    plan: resolveWorkspace(config, projects),
    nodes: new Set(),
    roots,
    manifestDigests: new Map(),
    dependencies: [],
  });
}

const digest = "a".repeat(64);
const version = "1.2-1";
const missing: AptPlan = {
  architecture: "arm64",
  status: "missing",
  digest,
  packages: [{ name: "libshared1", status: "missing", candidate: version }],
  install: [
    { name: "libbase1", version: "2.4-1" },
    { name: "libshared1", version },
  ],
};
const ready: AptPlan = {
  ...missing,
  digest: "b".repeat(64),
  status: "ready",
  install: [],
  packages: [{ name: "libshared1", status: "installed", installed: version }],
};
const channel = (plan = missing) => ({
  inspectApt: vi.fn<SSHConnection["inspectApt"]>().mockResolvedValue(plan),
  installApt: vi.fn<SSHConnection["installApt"]>().mockResolvedValue(ready),
});
const signal = new AbortController().signal;
const noop = () => {};

it("checks one shared package across two aliases and publishes the verified direct and transitive changes", async () => {
  const apt = workspace();
  const ssh = channel();
  const notify = vi.fn(() => apt.view.status);
  expect(apt.view.status).toBe("unchecked");
  expect(apt.affects(clientId + "/dev", "run")).toBe(true);
  expect(apt.affects(clientId + "/dev", "deploy")).toBe(false);
  expect(apt.affects(bridgeId + "/dev", "deploy")).toBe(true);
  expect(apt.affects(bridgeId + "/release", "deploy")).toBe(false);
  expect(apt.view.declarations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ owner: "client · dev", name: "libshared1", phase: "run" }),
      expect.objectContaining({ owner: "bridge · dev", name: "libshared1", phase: "deploy" }),
    ]),
  );
  const requirements = [{ name: "libshared1", constraints: ["<<2", ">=1"], allowChanges: true }];
  await expect(apt.inspect(ssh, signal, notify)).resolves.toEqual(missing);
  expect(ssh.inspectApt).toHaveBeenCalledWith({ requirements }, signal);
  expect(ssh.installApt).not.toHaveBeenCalled();
  expect(apt.review(ssh, digest)).toEqual(missing);
  await expect(apt.install(ssh, digest, signal, notify)).resolves.toEqual(ready);
  expect(ssh.installApt).toHaveBeenCalledWith({ requirements, digest }, signal);
  expect(notify.mock.results.map((r) => r.value)).toEqual(["checking", "installing"]);
  expect(apt.view).toMatchObject({ status: "ready", plan: ready, installed: missing.install });
  await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow(/Check the APT plan/);
  expect(ssh.installApt).toHaveBeenCalledTimes(1);
});

it("keeps build-host declarations local and never contacts SSH for a build-only project", async () => {
  const local = project(clientId, "reading-client", { build: [shared(">=4")] });
  const apt = new WorkspaceApt(local, "dev", file);
  const ssh = channel();
  expect(apt.view).toMatchObject({ status: "empty", declarations: [{ phase: "build", name: "libshared1" }] });
  await apt.inspect(ssh, signal, noop);
  expect(ssh.inspectApt).not.toHaveBeenCalled();
  expect(apt.affects(clientId + "/dev", "run")).toBe(false);
});

it("blocks conflicting or partial workspaces before inspection, including changes in an inactive member", async () => {
  const baseline = workspace();
  expect(workspace().signature).toBe(baseline.signature);
  expect(workspace("<2", false).signature).not.toBe(baseline.signature);
  for (const apt of [workspace("<<1"), workspace("<2", true, true)]) {
    const ssh = channel();
    expect(apt.signature).not.toBe(baseline.signature);
    expect(apt.view.status).toBe("blocked");
    await apt.inspect(ssh, signal, noop);
    await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow();
    expect(ssh.inspectApt).not.toHaveBeenCalled();
    expect(ssh.installApt).not.toHaveBeenCalled();
  }
});

it("explains which owner denies system changes but accepts an already installed package", async () => {
  const apt = workspace("<2", false);
  const ssh = channel();
  await apt.inspect(ssh, signal, noop);
  expect(ssh.inspectApt.mock.calls[0]![0].requirements[0]?.allowChanges).toBe(false);
  expect(apt.view).toMatchObject({
    status: "missing",
    installBlocked: expect.stringContaining("bridge · dev · libshared1"),
  });
  await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow(/Read-only/);
  ssh.inspectApt.mockResolvedValue(ready);
  await apt.inspect(ssh, signal, noop);
  expect(apt.view.status).toBe("ready");
  expect(apt.view.installBlocked).toBeUndefined();
  expect(ssh.installApt).not.toHaveBeenCalled();
});

it("honors blocked device checks and rejects the wrong architecture even for satisfied packages", async () => {
  const apt = workspace();
  const ssh = channel({ ...missing, status: "blocked", install: [], reason: "Package is held." });
  await apt.inspect(ssh, signal, noop);
  expect(apt.view).toMatchObject({ status: "blocked", error: "Package is held." });
  for (const plan of [missing, ready]) {
    ssh.inspectApt.mockResolvedValue({ ...plan, architecture: "amd64" });
    await apt.inspect(ssh, signal, noop);
    expect(apt.view.status).not.toBe("ready");
    expect(apt.view.error ?? apt.view.installBlocked).toMatch(/architecture/);
    await expect(apt.install(ssh, plan.digest, signal, noop)).rejects.toThrow();
  }
  expect(ssh.installApt).not.toHaveBeenCalled();
});

it("binds approval to the latest digest and exact connection and invalidates it after inspection failure", async () => {
  const apt = workspace();
  const ssh = channel();
  const reconnect = channel();
  await apt.inspect(ssh, signal, noop);
  await expect(apt.install(reconnect, digest, signal, noop)).rejects.toThrow(/Check/);
  ssh.inspectApt.mockResolvedValue({ ...missing, digest: ready.digest });
  await apt.inspect(ssh, signal, noop);
  await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow(/Check/);
  expect(apt.review(ssh, ready.digest).status).toBe("missing");
  ssh.inspectApt.mockRejectedValue(Error("SSH unavailable"));
  await expect(apt.inspect(ssh, signal, noop)).rejects.toThrow(/unavailable/);
  expect(apt.view).toMatchObject({ status: "error", error: "SSH unavailable" });
  expect(() => apt.review(ssh, ready.digest)).toThrow();
  expect(ssh.installApt).not.toHaveBeenCalled();
  expect(reconnect.installApt).not.toHaveBeenCalled();
});

it("discards an aborted check and treats cancellation during installation as an uncertain write", async () => {
  const apt = workspace();
  const ssh = channel();
  const check = new AbortController();
  const checking = apt.inspect(ssh, check.signal, noop);
  check.abort();
  await expect(checking).rejects.toMatchObject({ name: "AbortError" });
  expect(apt.view.status).toBe("unchecked");
  expect(() => apt.review(ssh, digest)).toThrow();
  await apt.inspect(ssh, signal, noop);
  await expect(apt.install(ssh, digest, AbortSignal.abort(), noop)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(ssh.installApt).not.toHaveBeenCalled();
  const change = new AbortController();
  const installing = apt.install(ssh, digest, change.signal, noop);
  change.abort();
  await expect(installing).rejects.toMatchObject({ name: "AbortError" });
  expect(apt.view).toMatchObject({ status: "error", error: expect.stringMatching(/interrupted/) });
  expect(apt.view.installed).toBeUndefined();
  expect(() => apt.review(ssh, digest)).toThrow();
});

it("consumes approval on failed installation or incomplete verification and demands a fresh check", async () => {
  for (const failure of [Error("APT busy"), missing]) {
    const apt = workspace();
    const ssh = channel();
    await apt.inspect(ssh, signal, noop);
    if (failure instanceof Error) ssh.installApt.mockRejectedValueOnce(failure);
    else ssh.installApt.mockResolvedValueOnce(failure);
    await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow(/busy|verify/);
    expect(apt.view.status).toBe("error");
    expect(apt.view.plan).toBeUndefined();
    await expect(apt.install(ssh, digest, signal, noop)).rejects.toThrow(/Check/);
    expect(ssh.installApt).toHaveBeenCalledTimes(1);
    await apt.inspect(ssh, signal, noop);
    await expect(apt.install(ssh, digest, signal, noop)).resolves.toEqual(ready);
  }
});

it("accepts only current APT intents from the Webview and strips any package, command or confirmation fields", () => {
  const input = {
    type: "aptAction",
    revision: 5,
    action: "install",
    digest,
    confirmed: true,
    requirements: [shared("=9")],
    command: "sudo",
    allowChanges: true,
  };
  expect(parseMessage(input, 5)).toEqual({ type: "aptAction", action: "install", digest });
  expect(parseMessage({ ...input, action: "check" }, 5)).toEqual({ type: "aptAction", action: "check" });
  expect(parseMessage(input, 4)).toBeUndefined();
  expect(parseMessage(input, undefined)).toBeUndefined();
  expect(parseMessage({ ...input, action: "remove" }, 5)).toBeUndefined();
  for (const bad of [undefined, null, "", "A".repeat(64), "a".repeat(63), digest + "0", digest + "\n"])
    expect(parseMessage({ ...input, digest: bad }, 5)).toBeUndefined();
});
