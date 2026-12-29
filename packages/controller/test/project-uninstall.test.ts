import { prelude, setup, stub } from "./ssh-peer.ts";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ProjectTransport, type ProjectTarget, type ProjectUninstallRequest } from "../src/index.ts";
import { uninstallPreview, uninstallRequest, uninstallResult } from "../src/project-uninstall.ts";

const projectId = "2b990ff4-f2c5-44da-82be-b4e451cf039f";
const environment = "dev";
const digest = "d".repeat(64);
const current = "a".repeat(64);
const stable = "b".repeat(64);
const target = { environment, directory: "apps/dev" };
const request = { projectId, targets: [target] };
const counts = { environment, files: 1, bytes: 8 };
const deployment = {
  ...counts,
  path: target.directory,
  kind: "deployment",
  releaseIds: [stable, current],
  stableIds: [stable],
  current,
};
const link = { ...counts, path: "JetAnvil/demo", kind: "link" };
const shared = { ...counts, path: target.directory + "/shared", kind: "shared" };
const preview = { projectId, digest, items: [deployment, shared, link], blockers: [] };
const receipt = { projectId, digest, removed: true };
const peer =
  prelude + 'hello["capabilities"].extend(["project.uninstallPreview","project.uninstall"])\nsend(hello)\n';
const send = (value: unknown) => "    send(json.loads('" + JSON.stringify(value) + "'),2)\n";
const transaction =
  peer +
  `
while line := sys.stdin.buffer.readline():
    req=json.loads(line)
    if req["method"]=="device.inspect":
        send(req["params"],req["id"])
        continue
    assert req["id"]==2
    if req["method"]=="project.uninstallPreview":
        assert req["params"]==json.loads('${JSON.stringify(request)}')
        send(json.loads('${JSON.stringify(preview)}'),2)
        continue
    assert req["method"]=="project.uninstall"
    assert req["params"]==json.loads('${JSON.stringify({ ...request, digest })}')
`;

it("rejects invalid scopes before opening any channel and permits multiple directories per environment", () => {
  expect(uninstallRequest({ projectId, targets: [] })).toEqual({ projectId, targets: [] });
  expect(
    uninstallRequest({ ...request, targets: [target, { ...target, directory: "apps/old" }] }).targets,
  ).toHaveLength(2);
  for (const value of [
    { ...request, projectId: "alias" },
    { ...request, digest },
    { projectId },
    { ...request, targets: [target, target] },
    { ...request, targets: Array.from({ length: 257 }, (_, i) => ({ environment, directory: "apps/" + i })) },
    ...[
      { environment: ".." },
      { directory: "../other" },
      { directory: "/etc/app" },
      { path: "unapproved" },
    ].map((patch) => ({ projectId, targets: [{ ...target, ...patch }] })),
  ])
    expect(() => uninstallRequest(value as ProjectUninstallRequest)).toThrow();
});

it("validates counts, release membership, scope and ownership, including discovered paths", () => {
  const managed = { ...deployment, path: ".jetanvil/projects/" + projectId + "/dev/custom" };
  const extras = [
    { ...counts, kind: "python", path: ".jetanvil/environments/" + projectId + "/dev" },
    { ...counts, kind: "logs", path: ".jetanvil/services/" + projectId + "/dev" },
    { ...counts, kind: "process", path: ".jetanvil/processes/" + projectId + "/dev" },
  ];
  for (const items of [[managed, ...extras], [link, shared, deployment], []])
    expect(uninstallPreview({ projectId, targets: [] }, { ...preview, items }).items).toEqual(items);
  for (const patch of [
    { projectId: "other" },
    { digest: digest.toUpperCase() },
    { removed: true },
    { blockers: [""] },
    { blockers: ["Unsafe\npath"] },
    { blockers: ["x".repeat(513)] },
    { items: [link] },
    { items: [shared] },
    { items: [deployment, { ...link, environment: "other" }] },
    { items: [deployment, { ...shared, environment: "other" }] },
    { items: [deployment, { ...link, path: "JetAnvil/../bad" }] },
    { items: [deployment, { ...shared, releaseIds: [] }] },
    { items: [deployment, { ...shared, bytes: Number.MAX_SAFE_INTEGER }] },
    { items: [deployment, deployment] },
    { items: [deployment, managed] },
    { items: extras.map((item) => ({ ...item, path: item.path + "/other" })) },
    ...[
      { kind: "project" },
      { path: "apps/unlisted" },
      { path: "../apps/dev" },
      { environment: "other" },
      { files: 1.2 },
      { bytes: -1 },
      { files: Number.MAX_SAFE_INTEGER + 1 },
      { command: "bad" },
      { current: undefined },
      { current: digest },
      { releaseIds: [current, current] },
      { releaseIds: ["short"] },
      { stableIds: [digest] },
      { stableIds: [stable, stable] },
    ].map((patch) => ({ items: [{ ...deployment, ...patch }] })),
  ])
    expect(() => uninstallPreview(request, { ...preview, ...patch })).toThrow();
  for (const patch of [{ projectId: "other" }, { digest: current }, { removed: false }, { paths: [] }])
    expect(() => uninstallResult(projectId, digest, { ...receipt, ...patch })).toThrow();
});

it("requires uninstall support on the parent and the separate transaction channel", async () => {
  const legacy = setup(prelude + "send(hello)\nsys.stdin.read()");
  await legacy.connection.connect();
  await expect(legacy.connection.previewProjectUninstall(request)).rejects.toThrow(/lacks/);
  const { connection } = setup(
    prelude +
      `
if not os.path.exists("init"):
    hello["capabilities"].extend(["project.uninstallPreview","project.uninstall"])
    open("init","w").close()
send(hello)
sys.stdin.read()
`,
  );
  await connection.connect();
  await expect(connection.previewProjectUninstall(request)).rejects.toThrow(/lacks/);
  expect(stub).toHaveBeenCalledTimes(3);
});

it("binds one write to the original client, latest reviewed inventory and private request copy", async () => {
  const script = transaction + send(receipt);
  const { connection } = setup(script);
  const other = setup(script).connection;
  await connection.connect();
  await other.connect();
  const previous = await connection.previewProjectUninstall(request);
  const mutable = structuredClone(request);
  const pending = connection.previewProjectUninstall(mutable);
  mutable.targets[0]!.directory = "unapproved";
  const plan = await pending;
  expect(plan).toEqual(preview);
  await expect(other.uninstallProject(plan)).rejects.toThrow(/Preview/);
  await expect(connection.uninstallProject(previous)).rejects.toThrow(/Preview/);
  await expect(connection.uninstallProject(structuredClone(plan))).rejects.toThrow(/Preview/);
  await expect(connection.uninstallProject(plan)).resolves.toEqual(receipt);
  await expect(connection.uninstallProject(plan)).rejects.toThrow(/Preview/);
  await expect(connection.inspect("local")).resolves.toEqual({ deviceId: "local" });
  expect(stub).toHaveBeenCalledTimes(5);
});

it("consumes tampered or cancelled approvals without dispatching a removal", async () => {
  const { connection } = setup(transaction + send(receipt));
  await connection.connect();
  const plan = await connection.previewProjectUninstall(request);
  const item = plan.items[0]!;
  if (item.kind !== "deployment") throw Error("Missing deployment.");
  item.stableIds.pop();
  await expect(connection.uninstallProject(plan)).rejects.toThrow(/Preview/);
  item.stableIds.push(stable);
  await expect(connection.uninstallProject(plan)).rejects.toThrow(/Preview/);
  const fresh = await connection.previewProjectUninstall(request);
  await expect(connection.uninstallProject(fresh, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(connection.uninstallProject(fresh)).rejects.toThrow(/Preview/);
  expect(stub).toHaveBeenCalledTimes(3);
});

it.each([{ blockers: ["Stop running services."] }, { items: [] }])(
  "never authorizes blocked or empty inventories",
  async (patch) => {
    const { connection } = setup(
      peer + "if sys.stdin.buffer.readline():\n" + send({ ...preview, ...patch }) + "sys.stdin.read()",
    );
    await connection.connect();
    const plan = await connection.previewProjectUninstall(request);
    expect(plan).toEqual({ ...preview, ...patch });
    plan.blockers.length = 0;
    await expect(connection.uninstallProject(plan)).rejects.toThrow(/Preview/);
    expect(stub).toHaveBeenCalledTimes(2);
  },
);

it.each([
  [-32068, /blocked/],
  [-32069, /changed/],
  [-32070, /incomplete/],
] as const)("reports sanitized error %s without retrying writes", async (code, reason) => {
  const { connection } = setup(
    transaction +
      '    print(json.dumps({"jsonrpc":"2.0","id":2,"error":{"code":' +
      code +
      ',"message":"private details"}}))\n',
  );
  await connection.connect();
  const plan = await connection.previewProjectUninstall(request);
  const error = await connection.uninstallProject(plan).catch((error) => error);
  expect(String(error)).toMatch(reason);
  expect(String(error)).not.toContain("private");
  await expect(connection.uninstallProject(plan)).rejects.toThrow(/Preview/);
  expect(stub).toHaveBeenCalledTimes(3);
});

it.each(["    sys.exit(1)", send({ ...receipt, digest: current })])(
  "treats lost or mismatched receipts as uncertain",
  async (reply) => {
    const { connection } = setup(transaction + reply);
    await connection.connect();
    const plan = await connection.previewProjectUninstall(request);
    await expect(connection.uninstallProject(plan)).rejects.toThrow(/state is unknown/);
    expect(connection.connected).toBe(true);
  },
);

it("drains a dispatched write after cancellation", async () => {
  const { connection, dir } = setup(
    transaction +
      `
    open("sent","w").close()
    while not os.path.exists("release"):
        time.sleep(0.01)
` +
      send(receipt),
  );
  await connection.connect();
  const plan = await connection.previewProjectUninstall(request);
  const cancel = new AbortController();
  const pending = connection.uninstallProject(plan, cancel.signal);
  await vi.waitFor(() => expect(existsSync(join(dir, "sent"))).toBe(true));
  cancel.abort();
  writeFileSync(join(dir, "release"), "");
  await expect(pending).resolves.toEqual(receipt);
});

it("removes all reviewed environments with the bundled Runner and preserves other projects and local code", async () => {
  const { connection, dir } = setup();
  await connection.connect();
  const root = join(dir, "local");
  mkdirSync(root);
  const transport = new ProjectTransport(connection, root);
  const sources = [{ source: "app.py", path: "app.py" }];
  const signal = new AbortController().signal;
  const source = { kind: "source" } as const;
  const deploy = async (target: ProjectTarget, name: string) => {
    writeFileSync(join(root, "app.py"), name);
    const plan = await transport.preview(target, sources, signal, undefined, source, name, {});
    return (await transport.sync(target, sources, plan, signal, undefined, source, name, {})).previous!;
  };
  const managed = {
    projectId,
    environment: "release",
    directory: ".jetanvil/projects/" + projectId + "/release",
  };
  const other = { projectId: "acec9631-bfaa-43ce-bf27-21d9205a8d26", environment, directory: "apps/other" };
  await deploy({ ...target, projectId }, "demo");
  const releaseId = await deploy(managed, "stable");
  await deploy(other, "other");
  await connection.setReleaseStable({ ...managed, releaseId, expectedCurrent: releaseId, stable: true });
  const sharedDir = join(dir, target.directory, "shared");
  mkdirSync(sharedDir, { mode: 0o700, recursive: true });
  const sharedFile = join(sharedDir, "data");
  writeFileSync(sharedFile, "old", { mode: 0o600 });
  const plan = await connection.previewProjectUninstall(request);
  expect(plan.blockers).toEqual([]);
  expect(plan.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "deployment",
        path: managed.directory,
        stableIds: [releaseId],
        current: releaseId,
      }),
      expect.objectContaining({ kind: "deployment", path: target.directory }),
      expect.objectContaining({ kind: "shared", path: target.directory + "/shared", bytes: 3 }),
      expect.objectContaining({ kind: "link", path: "JetAnvil/demo" }),
      expect.objectContaining({ kind: "link", path: "JetAnvil/stable" }),
    ]),
  );
  writeFileSync(sharedFile, "new");
  await expect(connection.uninstallProject(plan)).rejects.toThrow(/changed/);
  expect(readFileSync(sharedFile, "utf8")).toBe("new");
  // The link receipt can recover a direct root even after the local override was removed.
  const fresh = await connection.previewProjectUninstall({ projectId, targets: [] });
  expect(fresh.items).toEqual(plan.items);
  await expect(connection.uninstallProject(fresh)).resolves.toEqual({
    projectId,
    digest: fresh.digest,
    removed: true,
  });
  for (const path of [managed.directory, target.directory, "JetAnvil/demo", "JetAnvil/stable"])
    expect(lstatSync(join(dir, path), { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(join(root, "app.py"), "utf8")).toBe("other");
  expect(readFileSync(join(dir, "JetAnvil/other/app.py"), "utf8")).toBe("other");
});
