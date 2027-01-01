import { beforeEach, expect, it, vi } from "vitest";
import { parseProjectV2 } from "@jetanvil/core";
import { editProject, prepareEdit } from "../src/project-edit.ts";

const host = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn(), apply: vi.fn(), trusted: true }));
vi.mock("@jetanvil/discovery/import", () => ({ readManifest: host.read }));
vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ scheme: "file", fsPath }) },
  Range: class {},
  WorkspaceEdit: class {
    text = "";
    replace(_file: string, _range: unknown, text: string) {
      this.text = text;
    }
  },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    textDocuments: [],
    openTextDocument: host.open,
    applyEdit: host.apply,
  },
}));

const head =
  "version: 2\nproject: { id: 0194c12a-2d17-4c88-b827-93a0c93bb840, name: detector }\n# How it starts\n";
const night = ["--source", "night run.mp4", "--conf", "0.4"];

beforeEach(() => {
  vi.resetAllMocks();
  host.trusted = true;
});

function setup(source: string, disk = source) {
  let text = source;
  const doc = {
    isDirty: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    save: vi.fn(async () => true),
  };
  host.open.mockResolvedValue(doc);
  host.read.mockResolvedValue(disk);
  host.apply.mockImplementation(async (edit: { text: string }) => {
    text = edit.text;
    return true;
  });
  const project = parseProjectV2(source);
  const target = { file: "/work/jetanvil.yaml", project, env: project.defaultEnvironment };
  const save = (name = "night", current = () => true) =>
    editProject(target, ["runtime", "presets", name], night, {
      current,
      unsaved: "Save first.",
    });
  return { doc, save, text: () => text };
}

const added = (before: string, after: string) => {
  const known = before.split("\n");
  return after.split("\n").filter((line) => !known.includes(line));
};

it("adds lines without touching any other, whatever their style", async () => {
  // Padded maps next to plain lists, comments and a file without a final line break.
  const source =
    head +
    "runtime:\n  type: python\n  entry: detect.py   # Main file\n  args: ['--conf', \"0.5\"]\nfiles: { groups: { source: { include: ['*.py'], required: true } } }";
  const first = setup(source);
  await expect(first.save()).resolves.toBe(true);
  expect(first.doc.save).toHaveBeenCalledOnce();
  expect(added(source, first.text())).toEqual([
    "  presets:",
    '    night: ["--source", "night run.mp4", "--conf", "0.4"]',
  ]);
  const second = setup(first.text());
  await expect(second.save("off")).resolves.toBe(true);
  expect(added(first.text(), second.text())).toEqual([
    '    "off": ["--source", "night run.mp4", "--conf", "0.4"]',
  ]);
  const { settings } = parseProjectV2(second.text()).environments.get("default")!;
  expect(settings.runtime?.presets).toEqual({ night, off: night });
  // The last key of the file, with Windows line breaks.
  const windows = setup((head + "runtime:\n  type: python\n  entry: detect.py").replaceAll("\n", "\r\n"));
  await expect(windows.save()).resolves.toBe(true);
  expect(windows.text().split("\r\n").slice(-4)).toEqual([
    "  entry: detect.py",
    "  presets:",
    '    night: ["--source", "night run.mp4", "--conf", "0.4"]',
    "",
  ]);
});

it("prints the document again only when the place is a single line", async () => {
  const { save, text } = setup(head + "runtime: { type: python, entry: detect.py }\n");
  await expect(save()).resolves.toBe(true);
  expect(text()).toContain("# How it starts");
  const { settings } = parseProjectV2(text()).environments.get("default")!;
  expect(settings.runtime?.presets).toEqual({ night });
});

it("writes to the selected environment and leaves shared presets alone", async () => {
  const { save, text } = setup(
    head +
      "defaultEnvironment: dev\ndefaults:\n  runtime: { type: python, entry: detect.py, presets: { rain: [--rain] } }\nenvironments:\n  dev: {}\n  prod: {}\n",
  );
  await expect(save()).resolves.toBe(true);
  const { environments } = parseProjectV2(text());
  expect(environments.get("dev")!.settings.runtime?.presets).toEqual({ rain: ["--rain"], night });
  expect(environments.get("prod")!.settings.runtime?.presets).toEqual({ rain: ["--rain"] });
});

it("never overwrites unsaved, changed or invalid files", async () => {
  const source = head + "runtime: { type: python, entry: detect.py }\n";
  const dirty = setup(source);
  dirty.doc.isDirty = true;
  await expect(dirty.save()).rejects.toThrow("Save first.");
  await expect(setup(source, source + "# Changed\n").save()).rejects.toThrow("The project changed.");
  await expect(setup(source).save("Not a name")).rejects.toThrow();
  await expect(setup(source).save("night", () => false)).resolves.toBe(false);
  const restricted = setup(source);
  host.trusted = false;
  await expect(restricted.save()).resolves.toBe(false);
  expect(host.apply).not.toHaveBeenCalled();
});

const packages = [
  { kind: "python", name: "numpy", version: "==1.26.4" },
  { kind: "python", name: "torch", version: "==2.16.0" },
  { kind: "sdk", name: "gxipy", import: "gxipy", page: "https://example.com/sdk" },
  { kind: "apt", name: "libusb-1.0-0" },
];
it("replaces a list in place and keeps every other line, with the comments of what stays", async () => {
  const before = [
    ...head.trimEnd().split("\n"),
    "dependencies:",
    "  # On the device",
    "  run:",
    "    # Needed by OpenCV",
    "    - kind: python",
    "      name: NumPy",
    "    - { kind: python, name: gxipy }",
    "    - kind: apt",
    "      name: libusb-1.0-0 # USB",
    "  verify:",
    "    - { kind: python,  name: pytest }",
    "",
    "# Start of the program",
    "runtime: { type: python,   entry: detect.py }",
    "",
  ].join("\n");
  const run = async (source: string, path: string[], value: unknown) => {
    const { text } = setup(source);
    const project = parseProjectV2(source);
    const target = { file: "/work/jetanvil.yaml", project, env: project.defaultEnvironment };
    const edit = await prepareEdit(target, [[path, value]], { current: () => true, unsaved: "" });
    expect(host.apply).not.toHaveBeenCalled();
    expect(edit!.original).toBe(source);
    await expect(edit!.save()).resolves.toBe(true);
    expect(text()).toBe(edit!.updated);
    host.apply.mockClear();
    return edit!.updated;
  };
  const verify = [{ kind: "python", name: "pytest" }];
  const after = await run(before, ["dependencies"], { run: packages, verify });
  expect(after.split("\n")).toEqual([
    ...head.trimEnd().split("\n"),
    "dependencies:",
    "  # On the device",
    "  run:",
    "    # Needed by OpenCV",
    "    - kind: python",
    "      name: numpy",
    "      version: ==1.26.4",
    "    - kind: python",
    "      name: torch",
    "      version: ==2.16.0",
    "    - kind: sdk",
    "      name: gxipy",
    "      import: gxipy",
    "      page: https://example.com/sdk",
    "    - kind: apt",
    "      name: libusb-1.0-0 # USB",
    "  verify:",
    "    - { kind: python, name: pytest }",
    "",
    "# Start of the program",
    "runtime: { type: python,   entry: detect.py }",
    "",
  ]);
  expect(await run(after, ["dependencies"], { run: packages, verify })).toBe(after);
  // At the end of the file, without a line break, and with Windows line breaks
  const short = head + "dependencies:\n  run:\n    - { kind: python, name: numpy }";
  for (const source of [short, short.replaceAll("\n", "\r\n") + "\r\n"]) {
    const text = await run(source, ["dependencies"], { run: packages.slice(0, 1) });
    expect(parseProjectV2(text).environments.get("default")!.settings.dependencies).toEqual({
      run: packages.slice(0, 1),
    });
    expect(text.replaceAll("\r\n", "\n")).toContain("# How it starts\ndependencies:\n  run:\n");
  }
  const several = await run(
    head +
      "environments:\n  dev:\n    dependencies:\n      run:\n        - { kind: python, name: numpy }\n    runtime: { type: python }\n",
    ["dependencies"],
    { run: packages.slice(0, 1) },
  );
  expect(several).toContain(
    "    dependencies:\n      run:\n        - { kind: python, name: numpy, version: ==1.26.4 }\n    runtime: { type: python }\n",
  );
});

it("does not save over a file that changed during the preview", async () => {
  const source = head + "runtime: { type: python, entry: detect.py }\n";
  setup(source);
  const project = parseProjectV2(source);
  const target = { file: "/work/jetanvil.yaml", project, env: project.defaultEnvironment };
  const edit = await prepareEdit(target, [[["dependencies"], { run: packages }]], {
    current: () => true,
    unsaved: "",
  });
  expect(edit!.updated.startsWith(source)).toBe(true);
  host.read.mockResolvedValue(source + "# Changed\n");
  await expect(edit!.save()).rejects.toThrow("The project changed.");
  expect(host.apply).not.toHaveBeenCalled();
});

it("changes several entries in one step and touches no other line", async () => {
  const edit = async (source: string, ...changes: [string[], unknown][]) => {
    setup(source);
    const project = parseProjectV2(source);
    const target = { file: "/work/jetanvil.yaml", project, env: project.defaultEnvironment };
    return (await prepareEdit(target, changes, { current: () => true, unsaved: "" }))!.updated;
  };
  const source =
    head +
    "runtime:\n  type: python # Not a binary\n  entry: node.py\ntarget: # The robot\n  architecture:   arm64\n";
  const ros: [string[], unknown][] = [
    [["dependencies"], { run: packages.slice(0, 1) }],
    [["target", "rosDistribution"], "jazzy"],
    [["runtime", "ros2"], {}],
  ];
  const after = await edit(source, ...ros);
  expect(after).toBe(
    head +
      "runtime:\n  type: python # Not a binary\n  entry: node.py\n  ros2: {}\n" +
      "target: # The robot\n  architecture:   arm64\n  rosDistribution: jazzy\n" +
      "dependencies:\n  run:\n    - kind: python\n      name: numpy\n      version: ==1.26.4\n",
  );
  expect(await edit(after, ...ros)).toBe(after);
  // A value that exists changes in its place, and a missing group is added with it.
  expect(await edit(after.replace("jazzy", "humble # Ubuntu 22.04"), ros[1]!)).toBe(
    after.replace("jazzy", "jazzy # Ubuntu 22.04"),
  );
  expect(await edit(head + "adapters: { python: {} }\n", ros[1]!)).toBe(
    head + "adapters: { python: {} }\ntarget:\n  rosDistribution: jazzy\n",
  );
});
