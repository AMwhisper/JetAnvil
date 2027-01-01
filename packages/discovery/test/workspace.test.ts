import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it, vi, onTestFinished } from "vitest";
import { parseLocalSettings } from "@jetanvil/core";
import { inspectWorkspace, manifestDigest } from "../src/workspace.ts";

const lab = fileURLToPath(new URL("../../../examples/workspace/", import.meta.url));
const manifest = "jetanvil.workspace.yaml";
const wsId = "11000000-0000-4000-8000-000000000000";
const appId = "12000000-0000-4000-8000-000000000000";

it.each([
  ["development", "orin-nano-dev"],
  ["release", "orin-nano-release"],
  ["interfaces-only", undefined],
])("reads exactly the selected members in the bundled %s profile", async (profile, environment) => {
  const readEditor = vi.fn((_path: string) => undefined);
  const { plan, roots, dependencies } = await inspectWorkspace(join(lab, manifest), { profile, readEditor });
  expect(plan.ok).toBe(true);
  expect(plan.profile).toBe(profile);
  const aliases = environment ? ["dashboard", "metrics"] : ["metrics"];
  expect([...roots.keys()]).toEqual(aliases);
  expect(readEditor.mock.calls.map(([file]) => file)).toEqual([
    join(lab, manifest),
    ...aliases.map((name) => join(lab, name, "jetanvil.yaml")),
  ]);
  expect(plan.members.map((x) => x.environment.name)).toEqual(
    environment ? [environment, "default"] : ["default"],
  );
  expect(plan.bindings.map((x) => x.status)).toEqual(environment ? ["resolved"] : []);
  expect(dependencies.find((row) => row.key === "python:packaging")?.status).toBe(
    environment ? "Isolated" : "Unresolved",
  );
});

it("checks an unsaved project revision without changing either manifest", async () => {
  const file = join(lab, "metrics", "jetanvil.yaml");
  const text = await readFile(file, "utf8");
  const edited = text.replace('"1.0.0"', '"2.0.0"');
  const { plan, manifestDigests } = await inspectWorkspace(join(lab, manifest), {
    readEditor: (path) => (path === file ? edited : undefined),
  });
  expect(manifestDigests.get(file)).toBe(manifestDigest(edited));
  expect(manifestDigests.get(file)).not.toBe(manifestDigest(text));
  expect(plan.ok).toBe(false);
  expect(plan.bindings[0]?.status).toBe("incompatible");
  expect(await readFile(file, "utf8")).toBe(text);
});

async function setup(root: string, path?: string) {
  const directory = join(root, "workspace");
  const external = join(root, "external app");
  await mkdir(directory);
  await mkdir(external);
  const file = join(directory, manifest);
  const yaml = join(external, "jetanvil.yaml");
  await writeFile(
    file,
    JSON.stringify({
      version: 1,
      workspace: { id: wsId, name: "example" },
      projects: { app: { projectId: appId, path } },
    }),
  );
  await writeFile(yaml, JSON.stringify({ version: 2, project: { id: appId, name: "example" } }));
  return { directory, external, file, yaml };
}

it.each(["../external app", "linked"])(
  "requires permission before reading %s outside the workspace",
  async (path) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ja-permission-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const { directory, external, file } = await setup(root, path);
    if (path === "linked") await symlink(external, join(directory, path));
    const readEditor = vi.fn((_path: string) => undefined);
    const confirmExternal = vi.fn(async () => false);
    await expect(inspectWorkspace(file, { readEditor })).rejects.toThrow("confirmation");
    await expect(inspectWorkspace(file, { confirmExternal, readEditor })).rejects.toThrow("confirmation");
    expect(confirmExternal).toHaveBeenCalledWith(external, "app");
    expect(readEditor.mock.calls).toEqual([[file], [file]]);
    const onRoot = vi.fn();
    const { plan } = await inspectWorkspace(file, { confirmExternal: async () => true, onRoot });
    expect(onRoot.mock.calls).toEqual([
      [directory, directory],
      [join(directory, path), external],
    ]);
    expect(plan).toMatchObject({ ok: true, members: [{ alias: "app", project: { id: appId } }] });
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    const alias = join(elsewhere, "alias");
    await symlink(directory, alias);
    onRoot.mockClear();
    await inspectWorkspace(join(alias, manifest), { confirmExternal: async () => true, onRoot });
    expect(onRoot.mock.calls).toEqual([
      [alias, directory],
      [path === "linked" ? join(alias, path) : external, external],
    ]);
  },
);

it("knows which members start a Python node with packages of its own", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ja-nodes-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const members = {
    node: ["ament_python", "pyserial", "==3.5"],
    closed: ["ament_python", "pyserial", "==3.4", "isolated"],
    native: ["ament_cmake", "pyserial", "==3.3"],
    template: ["ament_python", "setuptools"],
    unreadable: [undefined, "pyserial", "==3.2"],
  } as const;
  const projects: Record<string, object> = {};
  for (const [index, [name, [build, pkg, version, mode]]] of Object.entries(members).entries()) {
    const projectId = `1200000${index}-0000-4000-8000-000000000000`;
    projects[name] = { projectId, path: name };
    await mkdir(join(root, name, "src/pkg"), { recursive: true });
    await writeFile(
      join(root, name, "jetanvil.yaml"),
      JSON.stringify({
        version: 2,
        project: { id: projectId, name },
        build: { system: "colcon" },
        runtime: { type: "ros2", entry: "pkg/program" },
        dependencies: { run: [{ kind: "python", name: pkg, ...(version && { version }) }] },
        ...(mode && { isolation: { python: { mode } } }),
      }),
    );
    if (build)
      await writeFile(
        join(root, name, "src/pkg/package.xml"),
        `<package format="3"><name>pkg</name><export><build_type>${build}</build_type></export></package>`,
      );
  }
  await writeFile(
    join(root, manifest),
    JSON.stringify({ version: 1, workspace: { id: wsId, name: "nodes" }, projects }),
  );
  const { nodes, dependencies } = await inspectWorkspace(join(root, manifest));
  expect([...nodes]).toEqual(["node"]);
  // Its environment shows the system, as it would with system-site in jetanvil.yaml.
  const serial = dependencies.find((row) => row.key === "python:pyserial")!;
  expect(serial.status).toBe("Needs review");
  expect(serial.requirements.map((item) => item.scope)).toEqual([
    "environment",
    "environment",
    "system-site",
    "environment",
  ]);
});

it("resolves machine-local locations by both UUIDs and rejects the wrong clone", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ja-bindings-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const { external, file, yaml } = await setup(root, "moved");
  const uri = pathToFileURL(external).href;
  const local = parseLocalSettings(
    JSON.stringify({ version: 1, workspaces: { [wsId]: { projects: { [appId]: uri } } } }),
  );
  await expect(inspectWorkspace(file, { local })).rejects.toThrow("confirmation");
  const options = { local, confirmExternal: async () => true };
  const { roots, plan } = await inspectWorkspace(file, options);
  expect(roots.get("app")).toBe(external);
  expect(plan.ok).toBe(true);
  await writeFile(
    yaml,
    JSON.stringify({ version: 2, project: { id: "13000000-0000-4000-8000-000000000000", name: "example" } }),
  );
  const changed = await inspectWorkspace(file, options);
  expect(changed.plan).toMatchObject({ ok: false, members: [], issues: [{ code: "identity-mismatch" }] });
  expect(changed.dependencies).toEqual([]);
});

it("recomputes dependencies for manual environment choices, keeping named profiles authoritative", async () => {
  const file = join(lab, manifest);
  const dashboard = join(lab, "dashboard", "jetanvil.yaml");
  const workspace = (await readFile(file, "utf8")).replace(/defaultProfile:[\s\S]*?bindings:/, "bindings:");
  const yaml = (await readFile(dashboard, "utf8")).replace(
    "    lock: { mode: frozen }",
    '    dependencies:\n      run: [{kind: python, name: packaging, version: ">=24"}]',
  );
  const environments = new Map([["9b94dc8d-0553-4bc9-870a-7c0a0010e41b", "orin-nano-release"]]);
  const readEditor = (path: string) => (path === dashboard ? yaml : undefined);
  const profiled = await inspectWorkspace(file, { readEditor, environments });
  expect(profiled.plan.members[0]?.environment.name).toBe("orin-nano-dev");
  expect(profiled.dependencies.find((d) => d.key === "python:packaging")?.status).toBe("Isolated");
  const manual = await inspectWorkspace(file, {
    readEditor: (path) => (path === file ? workspace : readEditor(path)),
    environments,
  });
  expect(manual.plan.members[0]?.environment.name).toBe("orin-nano-release");
  expect(
    manual.dependencies.find((d) => d.key === "python:packaging")?.requirements.map((r) => r.version),
  ).toEqual([">=24", ">=24"]);
});
