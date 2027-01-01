import { mkdir, mkdtemp, writeFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { parseProjectV2 } from "@jetanvil/core";
import type { SSHConnection } from "@jetanvil/controller";
import { parseMessage } from "../src/bridge.ts";
import { WorkspaceBuilds } from "../src/project-build.ts";
import {
  defaultLinkName,
  directoryError,
  deliveryReview,
  linkNameError,
  ProjectDelivery,
} from "../src/project-delivery.ts";

const metadata = { id: "3466e4df-0dca-42cb-8e54-cbbc56efa5b7", name: "metrics" };
const yaml = JSON.stringify({ version: 2, project: metadata, environment: "dev" });
const project = parseProjectV2(yaml);

it("opens only selected Python entries and maps flattened release names back to local source", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-entry-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/main.py"), "pass");
  await writeFile(join(root, "other.py"), "pass");
  const delivery = (entry: string, type = "python") => {
    const text = JSON.stringify({
      ...JSON.parse(yaml),
      files: { groups: { code: { include: ["src/*.py"] } } },
      deployment: { layout: "flat" },
      runtime: { type, entry },
    });
    return new ProjectDelivery(
      join(root, "jetanvil.yaml"),
      text,
      parseProjectV2(text),
      "dev",
      undefined,
      "Not created",
    );
  };
  expect(await delivery("main.py").localEntry()).toBe(join(root, "src/main.py"));
  await expect(delivery("other.py").localEntry()).rejects.toThrow(/selection/);
  await expect(delivery("main.py", "binary").localEntry()).rejects.toThrow(/Python/);
});

it("never claims the entry of a project nested inside another member", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-nested-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "member"));
  for (const file of ["main.py", "member/start.py", "member/jetanvil.yaml"])
    await writeFile(join(root, file), "");
  const delivery = (entry: string) => {
    const text = JSON.stringify({
      ...JSON.parse(yaml),
      files: { groups: { code: { include: ["**/*.py"] } } },
      runtime: { type: "python", entry },
    });
    const file = join(root, "jetanvil.yaml");
    return new ProjectDelivery(file, text, parseProjectV2(text), "dev", undefined, "Not created");
  };
  expect(await delivery("main.py").localEntry()).toBe(join(root, "main.py"));
  await expect(delivery("member/start.py").localEntry()).rejects.toThrow(/selection/);
});

it("lists omissions and changed files in the native review without exposing dependency contents", () => {
  const rows = deliveryReview({
    directory: "test",
    projectId: metadata.id,
    environment: "dev",
    previous: "b".repeat(64),
    files: ["reuse", "new"].map((path) => ({ path, size: 6, sha256: "f".repeat(64), executable: false })),
    removed: ["old"],
    current: false,
    untracked: true,
    needed: [1],
  });
  expect(rows).toMatchObject([
    { label: "Untracked files" },
    { label: "Omit", description: "old" },
    { label: "Upload", description: "new", detail: expect.stringContaining("f".repeat(64)) },
  ]);
});

it("checks directory overrides in the host and never accepts paths or approvals from the Webview", () => {
  expect(directoryError("")).toBeUndefined();
  expect(directoryError("deploy/metrics")).toBeUndefined();
  expect(directoryError("/etc/metrics")).toBeTruthy();
  expect(directoryError("a/../b")).toBeTruthy();
  for (const type of [
    "projectDirectory",
    "projectLinkName",
    "projectBuild",
    "projectPreview",
    "projectDeploy",
  ]) {
    const request = { type, revision: 2, confirmed: true, directory: "/some/path", files: [".env"] };
    expect(parseMessage(request, 1)).toBeUndefined();
    expect(parseMessage(request, 2)).toEqual({ type });
  }
  const original = new ProjectDelivery(
    "/tmp/p/jetanvil.yaml",
    yaml,
    project,
    "dev",
    undefined,
    "Not created",
  );
  const override = new ProjectDelivery(
    "/tmp/p/jetanvil.yaml",
    yaml,
    project,
    "dev",
    "apps/dashboard",
    "Not created",
  );
  expect(override.key).toBe(original.key);
  expect(original.view.mode).toBe("managed");
  expect(override.view).toMatchObject({ mode: "direct", directory: "apps/dashboard", override: true });
});

it("rejects frozen deployments without evidence and invalidates an approval if the YAML changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-delivery-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "jetanvil.yaml");
  const frozen = JSON.stringify({ ...JSON.parse(yaml), lock: { mode: "frozen" } });
  const guarded = new ProjectDelivery(file, frozen, parseProjectV2(frozen), "dev", undefined, "Not created");
  const call = vi
    .fn()
    .mockResolvedValue({ current: false, files: [], needed: [], removed: [], previous: null });
  const client = { transferProject: call } as unknown as SSHConnection;
  const signal = new AbortController().signal;
  const progress = vi.fn();
  expect(guarded.view.blocked).toMatch(/lock/);
  await expect(guarded.transfer(client, false, signal, progress)).rejects.toThrow(/lock/);
  await writeFile(file, yaml);
  await writeFile(join(root, "config.ini"), "enabled=1");
  const delivery = new ProjectDelivery(file, yaml, project, "dev", undefined, "Not created");
  await expect(delivery.transfer(client, true, signal, progress)).rejects.toThrow(/Preview/);
  expect(call).not.toHaveBeenCalled();
  const plan = await delivery.transfer(client, false, signal, progress);
  expect(plan).toBe(delivery.pending);
  expect(delivery.view.plan).not.toBe(plan);
  await writeFile(file, yaml + "\n");
  await expect(delivery.transfer(client, true, signal, progress)).rejects.toThrow(/changed/);
  expect(delivery.pending).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(1);
});

it("tells a late save report from a new version, sizes the selection and maps deployed paths back", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-covers-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const text = JSON.stringify({
    ...JSON.parse(yaml),
    files: { groups: { code: { include: ["src/*.py"] } } },
    deployment: { layout: "flat" },
  });
  const source = join(root, "src/main.py");
  await mkdir(join(root, "src"));
  await writeFile(join(root, "jetanvil.yaml"), text);
  await writeFile(source, "x".repeat(1000));
  const call = vi
    .fn()
    .mockResolvedValue({ current: false, files: [], needed: [], removed: [], previous: null });
  const client = { transferProject: call } as unknown as SSHConnection;
  const { signal } = new AbortController();
  const delivery = new ProjectDelivery(
    join(root, "jetanvil.yaml"),
    text,
    parseProjectV2(text),
    "dev",
    undefined,
    "Not created",
  );
  // Without a plan every save counts.
  expect(delivery.covers(source)).toBe(false);
  await utimes(source, new Date(), new Date(Date.now() - 500));
  await delivery.transfer(client, false, signal, vi.fn(), undefined, true);
  expect(call.mock.lastCall![0]).toMatchObject({ background: true });
  expect(Date.now() - delivery.comparedAt).toBeLessThan(5000);
  expect(delivery.covers(source)).toBe(true);
  await writeFile(source, "changed");
  expect(delivery.covers(source)).toBe(false);
  expect(delivery.covers(join(root, "src/gone.py"))).toBe(false);
  expect(await delivery.exceeds(6)).toBe(true);
  expect(await delivery.exceeds(7)).toBe(false);
  // The device holds main.py at the top. A traceback names that path.
  expect(await delivery.localFile("main.py")).toBe(source);
  expect(await delivery.localFile("src/main.py")).toBeUndefined();
});

async function buildFixture(build: object) {
  const root = await mkdtemp(join(tmpdir(), "ja-project-build-"));
  const builds = new WorkspaceBuilds();
  onTestFinished(async () => {
    await builds.clear();
    await rm(root, { recursive: true, force: true });
  });
  const file = join(root, "jetanvil.yaml");
  const content = JSON.stringify({ ...JSON.parse(yaml), build });
  await writeFile(file, content);
  await writeFile(join(root, "input.txt"), "draft");
  const open = (text = content) =>
    new ProjectDelivery(file, text, parseProjectV2(text), "dev", undefined, "Not created", builds);
  const call = vi
    .fn()
    .mockResolvedValue({ current: false, files: [], needed: [], removed: [], previous: null });
  const client = { transferProject: call } as unknown as SSHConnection;
  const signal = new AbortController().signal;
  return { open, call, client, root, signal, content };
}

it("retains verified build files across refresh, never approvals, and rechecks inputs on confirmation", async () => {
  const { open, call, client, root, signal, content } = await buildFixture({
    system: "custom",
    command: [
      "/usr/bin/python3",
      "-I",
      "-c",
      "import os,shutil; shutil.copy('input.txt',os.environ['JETANVIL_OUTPUT_DIR'])",
    ],
    outputs: ["input.txt"],
  });
  const delivery = open();
  await expect(delivery.transfer(client, false, signal, vi.fn())).rejects.toThrow(/Build the project/);
  expect(call).not.toHaveBeenCalled();
  await delivery.runBuild(signal, vi.fn());
  const fingerprint = delivery.view.build?.fingerprint;
  expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  await delivery.transfer(client, false, signal, vi.fn());
  const refreshed = open();
  expect(refreshed.pending).toBeUndefined();
  expect(refreshed.view.build?.fingerprint).toBe(fingerprint);
  await refreshed.transfer(client, false, signal, vi.fn());
  expect(call.mock.calls[1]![0].root).not.toBe(root);
  expect(call.mock.calls[1]![0].sources).toContainEqual({
    source: "artifacts/input.txt",
    path: "artifacts/input.txt",
  });
  await writeFile(join(root, "input.txt"), "changed");
  await expect(refreshed.transfer(client, true, signal, vi.fn())).rejects.toThrow(/changed/);
  expect(refreshed.view.build?.status).toBe("failed");
  expect(refreshed.pending).toBeUndefined();
  expect(call).toHaveBeenCalledTimes(2);
  expect(open(content + "\n").view.build?.status).toBe("ready");
});

it("blocks an amd64 ELF for a detected arm64 SSH host, independent of the selected sample", async () => {
  const { open, call, client, signal } = await buildFixture({
    system: "custom",
    command: [
      "/usr/bin/python3",
      "-I",
      "-c",
      "import os; open(os.path.join(os.environ['JETANVIL_OUTPUT_DIR'],'tool'),'wb').write(bytes.fromhex('7f454c4602010100000000000000000002003e00'))",
    ],
    outputs: ["tool"],
  });
  const delivery = open();
  await delivery.runBuild(signal, vi.fn());
  await expect(delivery.transfer(client, false, signal, vi.fn(), "arm64")).rejects.toThrow(
    /amd64 ELF.*arm64/,
  );
  expect(call).not.toHaveBeenCalled();
  await delivery.transfer(client, false, signal, vi.fn(), "amd64");
  expect(call).toHaveBeenCalledOnce();
});

it("never falls back to source deployment for an unbuilt target project", async () => {
  const { open, call, client, signal } = await buildFixture({ system: "cmake", location: "target" });
  const delivery = open();
  expect(delivery.view.build?.status).toBe("ready");
  await expect(delivery.runBuild(signal, vi.fn())).rejects.toThrow(/ARM64 SSH/);
  await expect(delivery.transfer(client, false, signal, vi.fn())).rejects.toThrow(/Build the project/);
  expect(call).not.toHaveBeenCalled();
});

it("scopes project links to a safe folder and distinct environment names", () => {
  expect(defaultLinkName("/path/to/Autoaim_2026", project, "dev")).toBe("Autoaim_2026");
  expect(defaultLinkName("/other/comm_node", project, "release")).toBe("comm_node-release");
  expect(defaultLinkName("/path/not a component", project, "dev")).toBe("metrics");
  expect(linkNameError(defaultLinkName("a".repeat(64), project, "x".repeat(64)))).toBeUndefined();
  for (const name of ["", "Autoaim_2026", "comm_node", "Test-2.local", "x".repeat(64)])
    expect(linkNameError(name)).toBeUndefined();
  for (const name of ["../test", ".", ".ssh", "a/b", "/tmp", "x".repeat(65), " x ", "a$b", "a\nb"])
    expect(linkNameError(name)).toBeTruthy();
});

it("stores only confirmed link names per project and environment, rejecting stale input and restoring defaults", async () => {
  const preferences = new Map<string, unknown>();
  const state = {
    keys: () => [...preferences.keys()],
    get: (key: string) => preferences.get(key),
    update: async (key: string, value: string | undefined) => {
      if (value) preferences.set(key, value);
      else preferences.delete(key);
    },
  } as import("vscode").Memento;
  const multi = parseProjectV2(
    JSON.stringify({
      version: 2,
      project: metadata,
      environments: { dev: {}, release: {} },
      defaultEnvironment: "dev",
    }),
  );
  const open = (env = "dev") =>
    new ProjectDelivery(
      "/tmp/comm_node/jetanvil.yaml",
      yaml,
      multi,
      env,
      undefined,
      "Not created",
      undefined,
      undefined,
      state,
    );
  for (const value of [undefined, "../other", ".hidden"]) {
    expect(
      await open().chooseLinkName(
        async () => value,
        () => true,
      ),
    ).toBe(false);
  }
  expect(
    await open().chooseLinkName(
      async () => "ignored",
      () => false,
    ),
  ).toBe(false);
  expect(preferences.size).toBe(0);
  expect(
    await open().chooseLinkName(
      async (input) => {
        expect(input.value).toBe("comm_node");
        expect(input.validateInput?.("../root")).toBeTruthy();
        return "robot-v2";
      },
      () => true,
    ),
  ).toBe(true);
  expect(open().view.linkName).toBe("robot-v2");
  expect(open("release").view.linkName).toBe("comm_node-release");
  expect(
    await open().chooseLinkName(
      async () => "",
      () => true,
    ),
  ).toBe(true);
  expect(open().view.linkName).toBe("comm_node");
});

it("rejects a precompiled entry from another CPU family before contacting the target", async () => {
  const root = await mkdtemp(join(tmpdir(), "ja-arch-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const text = JSON.stringify({
    ...JSON.parse(yaml),
    files: { groups: { code: { include: ["src/check"] } } },
    deployment: { layout: "flat" },
    runtime: { type: "binary", entry: "check" },
  });
  const file = join(root, "jetanvil.yaml");
  await writeFile(file, text);
  await mkdir(join(root, "src"));
  const program = Buffer.alloc(64);
  program.write("\x7fELF\x02\x01\x01");
  program.writeUInt16LE(62, 18);
  await writeFile(join(root, "src/check"), program, { mode: 0o700 });
  const delivery = new ProjectDelivery(file, text, parseProjectV2(text), "dev", undefined, "Not created");
  const call = vi.fn();
  const client = { transferProject: call } as unknown as SSHConnection;
  await expect(
    delivery.transfer(client, false, new AbortController().signal, vi.fn(), "arm64"),
  ).rejects.toThrow(/x86-64.*arm64.*target/);
  expect(call).not.toHaveBeenCalled();
});
