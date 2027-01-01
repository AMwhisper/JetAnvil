import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseProjectV2, type PythonIndex } from "@jetanvil/core";
import { DeviceCheck } from "../src/device-check.ts";

const host = vi.hoisted(() => ({
  pick: vi.fn(),
  input: vi.fn(),
  dialog: vi.fn(),
  show: vi.fn(),
  external: vi.fn(),
  command: vi.fn(),
  provider: undefined as
    undefined | { provideTextDocumentContent(uri: { path: string }): string | undefined },
}));
vi.mock("vscode", () => {
  class Uri {
    constructor(
      readonly scheme: string,
      readonly path: string,
    ) {}
    get fsPath() {
      return this.path;
    }
    static file = (path: string) => new Uri("file", path);
    static from = ({ scheme, path }: { scheme: string; path: string }) => new Uri(scheme, path);
    static parse = (text: string) => text;
  }
  const documents = new Map<string, { text: string }>();
  return {
    Uri,
    Range: class {
      constructor(...values: unknown[]) {
        Object.assign(this, { values });
      }
    },
    WorkspaceEdit: class {
      replace(uri: Uri, _range: unknown, text: string) {
        documents.get(uri.path)!.text = text;
      }
    },
    TabInputText: class {},
    TabInputTextDiff: class {},
    ViewColumn: { Beside: -2 },
    env: { openExternal: host.external },
    commands: { executeCommand: host.command },
    extensions: { getExtension: () => undefined },
    window: {
      showQuickPick: host.pick,
      showInputBox: host.input,
      showOpenDialog: host.dialog,
      showTextDocument: host.show,
      tabGroups: { all: [], close: vi.fn(async () => true) },
    },
    workspace: {
      textDocuments: [],
      isTrusted: true,
      getConfiguration: () => ({ get: () => undefined }),
      registerTextDocumentContentProvider: (_: string, provider: never) => (host.provider = provider),
      openTextDocument: async (uri: Uri) => {
        const { readFile, writeFile } = await import("node:fs/promises");
        const entry = { text: await readFile(uri.path, "utf8") };
        documents.set(uri.path, entry);
        return {
          uri,
          isDirty: false,
          getText: () => entry.text,
          positionAt: (offset: number) => offset,
          save: async () => (await writeFile(uri.path, entry.text), true),
        };
      },
      applyEdit: async () => true,
    },
  };
});

let root: string;
const store = new Map<string, unknown>();
const storage = {
  get: <T>(key: string) => store.get(key) as T,
  update: async (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  keys: () => [...store.keys()],
};
const head = "version: 2\nproject: { id: 0194c12a-2d17-4c88-b827-93a0c93bb840, name: robot }\n";
/** NumPy, OpenCV and PyYAML exist on PyPI, gxipy does not. */
const index: PythonIndex = {
  files: async (name) =>
    ["numpy", "opencv-python", "pyyaml"].includes(name)
      ? ["1.26.4", "2.6.0"].map((version) => {
          const filename = name.replace("-", "_") + "-" + version + "-py3-none-any.whl";
          return { filename, url: filename, size: 5 };
        })
      : undefined,
  requires: async () => [],
};
const gone = { status: "missing" as const, error: "No module named 'gxipy'" };
let answer: { status: "missing" | "ready"; error?: string; version?: string };
let ros: Record<string, string[]>;
const client = {
  inspectRuntime: vi.fn(async ({ imports }: { imports: string[] }) => ({
    python: "3.12.3",
    machine: "aarch64",
    glibc: "2.39",
    l4t: "39.2.2",
    ros,
    imports: imports.map((name) => ({ name, ...answer })),
    packages: [],
  })),
};

beforeEach(async () => {
  vi.clearAllMocks();
  store.clear();
  answer = gone;
  ros = {};
  root = await mkdtemp(join(tmpdir(), "ja-check-"));
  await mkdir(join(root, ".venv/bin"), { recursive: true });
  const site = join(root, ".venv/lib/python3.10/site-packages");
  await writeFile(join(root, ".venv/pyvenv.cfg"), "version = 3.10\n");
  for (const [name, version, module] of [
    ["numpy", "1.26.4", "numpy"],
    ["opencv_python", "1.26.4", "cv2"],
  ]) {
    await mkdir(join(site, module!), { recursive: true });
    await mkdir(join(site, name + "-" + version + ".dist-info"));
    await writeFile(join(site, name + "-" + version + ".dist-info/RECORD"), module + "/__init__.py,,\n");
    await writeFile(
      join(site, name + "-" + version + ".dist-info/METADATA"),
      "Name: " + name + "\nVersion: " + version + "\n\n",
    );
  }
  await writeFile(
    join(root, "setup.py"),
    "from setuptools import setup\nsetup(install_requires=['numpy', 'gxipy'])\n",
  );
  await writeFile(join(root, "main.py"), "import cv2, numpy\nimport gxipy\n");
  await writeFile(join(root, "jetanvil.yaml"), head);
});
afterEach(() => rm(root, { recursive: true, force: true }));

function create() {
  const places = { home: join(root, "home"), system: root };
  const check = new DeviceCheck({ subscriptions: [] } as never, () => index, storage, places);
  const load = async () => {
    const project = parseProjectV2(await readFile(join(root, "jetanvil.yaml"), "utf8"));
    const env = project.defaultEnvironment;
    const { settings } = project.environments.get(env)!;
    check.configure({
      key: project.id + "/" + env,
      name: "robot",
      root,
      file: join(root, "jetanvil.yaml"),
      project,
      env,
      settings,
    });
  };
  const run = async (signal = new AbortController().signal) => {
    const python = await check.choosePython(false);
    if (python !== undefined) await check.run(client, "orin-nano", python, signal, () => {});
  };
  const act = (action: string, item?: string, index?: number, current = () => true) =>
    check.act({ type: "check", action: action as never, item, index }, "orin-nano", current);
  const items = () =>
    check.state("orin-nano", true)!.view!.items.map((item) => (item.done ? "✓ " : "") + item.id);
  return { check, load, run, act, items };
}
const first = (rows: { label: string; python?: unknown }[]) => rows[0];

it("walks from the first look to a saved result", async () => {
  const { check, load, run, act, items } = create();
  await load();
  expect(check.state("orin-nano", true)).toEqual({});
  await check.prescan();
  expect(check.state("orin-nano", true)).toEqual({ suggested: true });
  expect(check.state("orin-nano", false)).toEqual({});
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  const [rows, options] = host.pick.mock.calls[0]!;
  expect(options.title).toBe("Which Python runs robot on this computer?");
  expect(rows[0]).toMatchObject({ description: "venv · Python 3.10", detail: "Missing 1: gxipy" });
  expect(rows.at(-1).label).toContain("Use the List Only");
  expect(items()).toEqual(["omitted", "sdk:gxipy"]);

  // The list is written only after the preview, and exactly as it was shown.
  await expect(act("list", "omitted")).resolves.toBe(false);
  const [uri] = host.show.mock.calls[0]!;
  const text = host.provider!.provideTextDocumentContent(uri)!;
  expect(text).toContain("numpy==1.26.4\nopencv-python==1.26.4\n# gxipy is installed by hand");
  await expect(readFile(join(root, "requirements.txt"))).rejects.toThrow();
  expect(check.state("orin-nano", true)!.view!.draft).toBe("list");
  await expect(act("saveList", "omitted")).resolves.toBe(true);
  expect(await readFile(join(root, "requirements.txt"), "utf8")).toBe(text);
  expect(host.provider!.provideTextDocumentContent(uri)).toBeUndefined();
  await run();
  expect(host.pick).toHaveBeenCalledOnce();
  expect(items()).toEqual(["✓ created", "sdk:gxipy"]);

  answer = { status: "ready", version: "2.0" };
  await run();
  expect(items()).toEqual(["✓ created", "✓ sdk:gxipy"]);
  await act("project");
  expect(host.command).toHaveBeenCalledWith(
    "vscode.diff",
    expect.anything(),
    expect.anything(),
    "jetanvil.yaml · Preview",
    expect.anything(),
  );
  expect(await readFile(join(root, "jetanvil.yaml"), "utf8")).toBe(head);
  await act("saveProject");
  await load();
  expect(check.state("orin-nano", true)!.view).toMatchObject({ saved: true });
  // From now on it stays out of the way on this device, until the list changes.
  expect(check.state("orin-nano", true)!.suggested).toBeUndefined();
  expect(check.state("another", true)!.suggested).toBe(true);
  const saved = parseProjectV2(await readFile(join(root, "jetanvil.yaml"), "utf8"));
  expect(saved.environments.get("default")!.settings.dependencies!.run).toEqual([
    { kind: "python", name: "numpy", version: "==1.26.4" },
    { kind: "python", name: "opencv-python", version: "==1.26.4" },
    { kind: "sdk", name: "gxipy", import: "gxipy", page: "https://en.daheng-imaging.com/list-58-1.html" },
  ]);
  // The next check reads the SDK from jetanvil.yaml and still agrees with the file.
  await run();
  expect(check.state("orin-nano", true)!.view!.saved).toBe(true);
});

it("remembers what the user set aside, for this project only", async () => {
  const { check, load, run, act, items } = create();
  await load();
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  await act("leaveOut", "sdk:gxipy");
  await act("leaveOut", "nothing");
  expect(items()).toEqual(["omitted", "✓ sdk:gxipy"]);
  const again = create();
  await again.load();
  await again.run();
  expect(host.pick).toHaveBeenCalledOnce();
  expect(again.items()).toEqual(["omitted", "✓ sdk:gxipy"]);
  await again.act("restore", "sdk:gxipy");
  expect(again.items()).toEqual(["omitted", "sdk:gxipy"]);
  check.touched(join(root, "main.py"));
  expect(check.state("orin-nano", true)!.stale).toBeUndefined();
  check.touched("/elsewhere/requirements.txt");
  expect(check.state("orin-nano", true)!.stale).toBeUndefined();
  check.settle("orin-nano");
  expect(check.state("orin-nano", true)!.suggested).toBeUndefined();
  check.touched(join(root, "requirements.txt"));
  expect(check.state("orin-nano", true)).toMatchObject({ stale: true, suggested: true });
});

it("opens only places and pages that belong to the result", async () => {
  const { check, load, run, act } = create();
  await load();
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  await act("open", "omitted", 0);
  expect(host.show.mock.calls[0]![0].path).toBe(join(root, "main.py"));
  await act("open", "omitted", 7);
  await act("open", "../../etc/passwd", 0);
  expect(host.show).toHaveBeenCalledOnce();
  await act("page", "sdk:gxipy");
  expect(host.external).toHaveBeenCalledWith("https://en.daheng-imaging.com/list-58-1.html");
  await act("page", "omitted");
  expect(host.external).toHaveBeenCalledOnce();
  host.input.mockResolvedValue(" https://example.com/sdk ");
  await act("address", "sdk:gxipy");
  const { validateInput } = host.input.mock.calls[0]![0];
  expect(
    [validateInput("http://x"), validateInput("https://x y"), validateInput("https://x")].map(Boolean),
  ).toEqual([true, true, false]);
  await act("page", "sdk:gxipy");
  expect(host.external).toHaveBeenLastCalledWith("https://example.com/sdk");
  expect(check.state("orin-nano", true)!.view!.saved).toBe(false);
});

it("never overwrites a list that changed, and stops without a trace", async () => {
  const { check, load, run, act } = create();
  await load();
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  await act("list", "omitted");
  await writeFile(join(root, "requirements.txt"), "mine\n");
  await expect(act("saveList", "omitted")).rejects.toThrow(
    "requirements.txt exists now. Check again before saving.",
  );
  expect(await readFile(join(root, "requirements.txt"), "utf8")).toBe("mine\n");
  await act("discard");
  expect(check.state("orin-nano", true)!.view!.draft).toBeUndefined();
  await expect(act("saveList", "omitted")).resolves.toBe(false);

  const abort = new AbortController();
  client.inspectRuntime.mockImplementationOnce(async () => {
    abort.abort(new Error("Canceled"));
    return new Promise<never>(() => {});
  });
  await expect(run(abort.signal)).rejects.toThrow("Canceled");
  expect(check.state("orin-nano", true)!.running).toBeUndefined();
  client.inspectRuntime.mockRejectedValueOnce(new Error("Connection closed"));
  await run();
  expect(check.state("orin-nano", true)!.error).toBe("Connection closed");
  // Nobody chose a Python, so nothing starts.
  store.clear();
  host.pick.mockResolvedValue(undefined);
  client.inspectRuntime.mockClear();
  await run();
  expect(client.inspectRuntime).not.toHaveBeenCalled();
});

it("finds an environment again that the user chose from another folder", async () => {
  const { check, load } = create();
  await load();
  const other = join(root, "data/robot-env");
  await cp(join(root, ".venv"), other, { recursive: true });
  await writeFile(join(other, "bin/python"), "");
  host.pick.mockImplementation(async (rows) => rows.find((row: { browse?: true }) => row.browse));
  host.dialog.mockResolvedValue([{ fsPath: join(other, "bin/python") }]);
  await expect(check.choosePython(false)).resolves.toMatchObject({ label: "data/robot-env" });
  await expect(check.choosePython(false)).resolves.toMatchObject({ label: "data/robot-env" });
  expect(host.pick).toHaveBeenCalledOnce();
  host.dialog.mockResolvedValue([{ fsPath: join(root, "main.py") }]);
  await expect(check.choosePython(true)).rejects.toThrow("not the Python of a virtual or conda environment");
});

it("does not ask for a Python when the project has none", async () => {
  await Promise.all(["setup.py", "main.py"].map((name) => rm(join(root, name))));
  await writeFile(join(root, "run.sh"), "echo hello\n");
  const { check, load } = create();
  await load();
  await expect(check.choosePython(false)).resolves.toBe(null);
  expect(host.pick).not.toHaveBeenCalled();
  await check.prescan();
  expect(check.state("orin-nano", true)).toEqual({});
  // Its first package makes the difference.
  await writeFile(join(root, "main.py"), "import numpy\n");
  check.touched(join(root, "main.py"));
  await check.prescan();
  expect(check.state("orin-nano", true)).toEqual({ suggested: true });
});

it("starts over on a device after an uninstall there", async () => {
  const { check, load, run } = create();
  await load();
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  check.settle("orin-nano");
  check.settle("another");
  store.set("deviceCheck.v1:other/default", { dismissed: [], settled: ["orin-nano"] });
  expect(check.state("orin-nano", true)!.suggested).toBeUndefined();
  await check.forget("0194c12a-2d17-4c88-b827-93a0c93bb840", "orin-nano");
  expect(check.state("orin-nano", true)).toEqual({ suggested: true });
  expect(check.state("another", true)!.suggested).toBeUndefined();
  expect(store.get("deviceCheck.v1:other/default")).toEqual({ dismissed: [], settled: ["orin-nano"] });
  // The chosen Python stays, so the next check asks for nothing.
  await run();
  expect(host.pick).toHaveBeenCalledOnce();
});

it("saves the ROS 2 distribution of the device together with the packages", async () => {
  ros = { jazzy: ["rclpy"] };
  await writeFile(join(root, "main.py"), "import numpy\nimport rclpy\n");
  await writeFile(
    join(root, "setup.py"),
    "from setuptools import setup\nsetup(install_requires=['numpy'])\n",
  );
  await writeFile(join(root, "jetanvil.yaml"), head + "runtime:\n  type: python\n  entry: main.py\n");
  const { check, load, run, act, items } = create();
  await load();
  host.pick.mockImplementation(async (rows) => first(rows));
  await run();
  expect(items()).toEqual(["✓ ros"]);
  await act("project");
  await act("saveProject");
  expect(await readFile(join(root, "jetanvil.yaml"), "utf8")).toBe(
    head +
      "runtime:\n  type: python\n  entry: main.py\n  ros2: {}\n" +
      "dependencies:\n  run:\n    - kind: python\n      name: numpy\n      version: ==1.26.4\n" +
      "    - kind: python\n      name: pyyaml\n      version: ==2.6.0\n" +
      "target:\n  rosDistribution: jazzy\n",
  );
  await load();
  expect(check.state("orin-nano", true)!.view!.saved).toBe(true);
  await act("rosGuide");
  expect(host.external).toHaveBeenCalledWith(expect.stringContaining("/docs/vscode/ros2.md"));
});

it("counts every request for the page, so that it can return to its next step", async () => {
  const { check, load } = create();
  await load();
  check.show();
  check.show();
  expect(check.state("orin-nano", true)).toEqual({ shown: 2 });
});
