import { beforeEach, expect, it, vi } from "vitest";
import { argumentRows, askPresetName, editArguments } from "../src/arguments-editor.ts";
import { askReview } from "../src/review-box.ts";

type Row = { label: string; description?: string; detail?: string; buttons?: unknown[]; act?: string };
const host = vi.hoisted(() => ({ picker: undefined as unknown, input: vi.fn() }));
vi.mock("vscode", () => ({
  ThemeIcon: class {
    constructor(readonly id: string) {}
  },
  QuickPickItemKind: { Separator: -1 },
  window: { createQuickPick: () => host.picker, showInputBox: host.input },
}));

function box() {
  const events = new Map<string, (value?: unknown) => void>();
  const on = (name: string) => (listener: (value?: unknown) => void) => events.set(name, listener);
  let items: Row[] = [];
  const picker = {
    value: "",
    title: "",
    ignoreFocusOut: false,
    activeItems: [] as Row[],
    selectedItems: [] as Row[],
    get items() {
      return items;
    },
    // VS Code highlights the first match again whenever the rows change.
    set items(rows: Row[]) {
      items = rows;
      this.activeItems = rows.slice(-1);
    },
    onDidChangeValue: on("change"),
    onDidAccept: on("accept"),
    onDidHide: on("hide"),
    onDidTriggerItemButton: on("button"),
    empty: false,
    show: vi.fn(() => {
      picker.empty = !picker.value;
    }),
    // Disposing hides the box once, as in VS Code.
    dispose: vi.fn(() => {
      const hide = events.get("hide");
      events.delete("hide");
      hide?.();
    }),
  };
  host.picker = picker;
  return {
    picker,
    type(value: string) {
      picker.value = value;
      events.get("change")!(value);
    },
    enter(row?: Row) {
      if (row) picker.activeItems = [row];
      picker.selectedItems = picker.activeItems;
      events.get("accept")!();
    },
    press: (item: Row) => events.get("button")!({ item }),
    escape: () => events.get("hide")?.(),
  };
}

const runtime = {
  args: ["--source", "sample.mp4"],
  presets: { night: ["--source", "night.mp4"], camera: ["--source", "0"] },
};
const rows = {
  verb: "Run with",
  host: "orin-nano",
  runtime,
  recent: [
    ["--conf", "0.7"],
    ["--source", "0"],
  ],
};
const launch = { args: runtime.args, source: "default" as const };
const prompt = "Enter runs detector. Escape cancels.";

beforeEach(() => vi.resetAllMocks());

it("lists the typed text first and says where every other choice comes from", () => {
  const list = argumentRows("--conf 0.4 'a b.mp4' ''", rows);
  expect(list[0]).toMatchObject({
    label: "$(check) Run with 4 arguments",
    detail: "--conf \u2502 0.4 \u2502 a b.mp4 \u2502 (empty)",
  });
  expect(list.slice(1).map((row) => [row.label, row.description, row.detail])).toEqual([
    ["Project default", "--source sample.mp4", "runtime.args in jetanvil.yaml"],
    ["night", "--source night.mp4", "Preset in jetanvil.yaml"],
    ["camera", "--source 0", "Preset in jetanvil.yaml"],
    // A remembered list that became a preset is not repeated.
    ["Used before", "--conf 0.7", "Only on this computer"],
  ]);
  // VS Code filters by the typed text. None of these rows may disappear.
  expect(list.every((row) => row.alwaysShow)).toBe(true);
  expect(argumentRows("", rows)[0]).toMatchObject({ label: "$(check) Run with no arguments", detail: "" });
  const running = argumentRows("", { ...rows, running: ["--source", "night.mp4"] });
  expect(running.find((row) => row.label === "night")?.detail).toBe("Preset in jetanvil.yaml · Running now");
});

it("explains text that cannot start, secrets and shell characters", () => {
  const [error, next] = argumentRows("--name 'open", rows);
  expect(error).toMatchObject({ label: "$(error) Close the single quote.", error: true });
  expect(next!.label).toBe("Project default");
  const secret = argumentRows("--token abc", rows);
  expect(secret[0]!.buttons).toBeUndefined();
  expect(secret[1]).toMatchObject({ label: "$(warning) Other users of orin-nano can see arguments" });
  expect(argumentRows("*.mp4", rows)[1]!.label).toBe(
    "$(info) No shell runs here, so * reaches the program as plain text",
  );
});

it("starts with the typed text and takes a row only when it is chosen", async () => {
  const { picker, type, enter } = box();
  const answer = editArguments({ ...rows, prompt, title: "Run detector", launch });
  expect(picker).toMatchObject({
    value: "--source sample.mp4",
    ignoreFocusOut: true,
    title: "Run detector",
    prompt,
  });
  // The text arrives after the box, or VS Code would select it and the next key would replace it.
  expect(picker.empty).toBe(true);
  expect(picker.items[0]!.label).toBe("$(check) Run with 2 arguments");
  type("--source 'my video.mp4'");
  // VS Code would highlight another match. Enter must follow what was typed.
  expect(picker.activeItems[0]).toBe(picker.items[0]);
  enter();
  await expect(answer).resolves.toEqual({ launch: { args: ["--source", "my video.mp4"], source: "own" } });

  const second = box();
  const preset = editArguments({ ...rows, prompt, title: "Run detector", launch });
  second.enter(second.picker.items.find((row) => row.label === "night"));
  await expect(preset).resolves.toEqual({
    launch: { args: ["--source", "night.mp4"], source: "preset", preset: "night" },
  });
});

it("keeps the box open for an error and returns nothing after Escape", async () => {
  const { picker, type, enter, escape } = box();
  const answer = editArguments({ ...rows, prompt, title: "Run detector", launch });
  type('--name "open');
  enter();
  expect(picker.dispose).not.toHaveBeenCalled();
  escape();
  await expect(answer).resolves.toBeUndefined();
});

it("offers to keep own arguments as a preset with a valid new name", async () => {
  const { picker, type, press } = box();
  const answer = editArguments({ ...rows, prompt, title: "Run detector", launch });
  type("--conf 0.9");
  expect(picker.items[0]!.buttons).toHaveLength(1);
  press(picker.items[0]!);
  await expect(answer).resolves.toEqual({ save: { args: ["--conf", "0.9"], source: "own" } });
  await askPresetName(["--conf", "0.9"], ["night"]);
  const { title, validateInput } = host.input.mock.calls[0]![0];
  expect(title).toBe("Save --conf 0.9 as a preset");
  expect(validateInput("strict")).toBeUndefined();
  for (const name of ["", "Night", "9pm", "default", "constructor", "night", "a b"])
    expect(validateInput(name), name).toBeTruthy();
});

it("closes a review only for rows that do something", async () => {
  const review = {
    title: "Restart detector on orin-nano",
    placeholder: "Nothing is sent before you press Enter.",
    option: { act: "start" as const, label: "Deploy and Restart" },
    actions: [{ act: "arguments" as const, label: "Arguments" }],
    details: [{ label: "Folder", description: "~/JetAnvil/detector" }],
  };
  const first = box();
  const start = askReview(review);
  expect(first.picker.items.map((row) => row.label)).toEqual([
    "$(vm-running) Deploy and Restart",
    "$(symbol-variable) Arguments",
    "$(close) Cancel",
    "Details",
    "Folder",
  ]);
  first.enter(first.picker.items[4]);
  expect(first.picker.dispose).not.toHaveBeenCalled();
  first.enter(first.picker.items[0]);
  await expect(start).resolves.toBe("start");

  const second = box();
  const other = askReview({ ...review, icon: "debug-alt" });
  expect(second.picker.items[0]!.label).toBe("$(debug-alt) Deploy and Restart");
  second.enter(second.picker.items[2]);
  await expect(other).resolves.toBeUndefined();
  const third = box();
  const closed = askReview(review);
  third.escape();
  await expect(closed).resolves.toBeUndefined();
});
