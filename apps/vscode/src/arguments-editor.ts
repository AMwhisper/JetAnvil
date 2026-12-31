import * as vscode from "vscode";
import {
  displayArguments,
  formatArguments,
  looksSecret,
  nameArguments,
  parseArguments,
  shellCharacter,
  type LaunchArguments,
} from "./arguments.ts";

type Row = vscode.QuickPickItem & { launch?: LaunchArguments; error?: true; info?: true };
const save = {
  iconPath: new vscode.ThemeIcon("star-empty"),
  tooltip: "Save as a preset in jetanvil.yaml",
};
const separate = " \u2502 ";

/** The text comes first, with the presets below it. VS Code hides separators while there is text, so each
 * row says where it comes from. */
export function argumentRows(
  text: string,
  {
    verb,
    host,
    runtime,
    recent,
    running,
    allowSave = true,
  }: {
    verb: string;
    host: string;
    runtime?: Parameters<typeof nameArguments>[0];
    recent: readonly (readonly string[])[];
    running?: readonly string[];
    allowSave?: boolean;
  },
): Row[] {
  const always = { alwaysShow: true } as const;
  const { args, error } = parseArguments(text);
  const typed = nameArguments(runtime, args);
  const now = (value: readonly string[]) =>
    running && formatArguments(running) === formatArguments(value) ? " · Running now" : "";
  const listed = (label: string, detail: string, launch: LaunchArguments): Row => ({
    ...always,
    label,
    description: displayArguments(launch.args) || "No arguments",
    detail: detail + now(launch.args),
    launch,
  });
  const character = shellCharacter(text);
  return [
    error
      ? { ...always, label: "$(error) " + error, error: true }
      : {
          ...always,
          label: "$(check) " + verb + " " + (args.length ? count(args.length) : "no arguments"),
          detail: args.map((value) => value || "(empty)").join(separate),
          launch: typed,
          ...(allowSave && typed.source === "own" && !looksSecret(args) && { buttons: [save] }),
        },
    ...(!error && looksSecret(args)
      ? [
          {
            ...always,
            label: "$(warning) Other users of " + host + " can see arguments",
            detail: "Let the program ask for secrets in its terminal. JetAnvil will not remember these.",
            info: true as const,
          },
        ]
      : !error && character
        ? [
            {
              ...always,
              label: "$(info) No shell runs here, so " + character + " reaches the program as plain text",
              info: true as const,
            },
          ]
        : []),
    listed("Project default", "runtime.args in jetanvil.yaml", {
      args: runtime?.args ?? [],
      source: "default",
    }),
    ...Object.entries(runtime?.presets ?? {}).map(([preset, value]) =>
      listed(preset, "Preset in jetanvil.yaml", { args: value, source: "preset", preset }),
    ),
    ...recent
      .filter((value) => nameArguments(runtime, value).source === "own")
      .map((value): Row => ({
        ...listed("Used before", "Only on this computer", { args: value, source: "own" }),
        ...(allowSave && { buttons: [save] }),
      })),
  ];
}
const count = (n: number) => n + (n === 1 ? " argument" : " arguments");

/** Edit the text or take a listed row. Enter always follows the highlighted row, never a hidden match. The
 * prompt says what Enter does, because the text hides any placeholder. */
export function editArguments({
  title,
  prompt,
  launch,
  ...rows
}: { title: string; prompt: string; launch: LaunchArguments } & Parameters<typeof argumentRows>[1]): Promise<
  { launch: LaunchArguments } | { save: LaunchArguments } | undefined
> {
  return new Promise((resolve) => {
    const picker = vscode.window.createQuickPick<Row>();
    const finish = (answer?: { launch: LaunchArguments } | { save: LaunchArguments }) => {
      resolve(answer);
      picker.dispose();
    };
    const draw = (text: string) => {
      picker.items = argumentRows(text, rows);
      picker.activeItems = picker.items.slice(0, 1);
    };
    const text = formatArguments(launch.args);
    picker.title = title;
    picker.prompt = prompt;
    picker.placeholder = "For example --source video.mp4 --conf 0.4";
    // A click elsewhere must not lose what was typed.
    picker.ignoreFocusOut = true;
    draw(text);
    picker.onDidChangeValue(draw);
    picker.onDidAccept(() => {
      const [row] = picker.activeItems;
      if (row?.launch) finish({ launch: row.launch });
    });
    picker.onDidTriggerItemButton(({ item }) => item.launch && finish({ save: item.launch }));
    picker.onDidHide(() => finish());
    picker.show();
    // VS Code selects a text that is there from the beginning, and the next key would replace all of it. Set
    // later, the cursor waits behind the last argument.
    picker.value = text;
  });
}

/** A preset needs one short name. Returns undefined when the user leaves the box. */
export function askPresetName(args: readonly string[], taken: readonly string[]) {
  return vscode.window.showInputBox({
    title: "Save " + formatArguments(args) + " as a preset",
    prompt: "Adds one line to jetanvil.yaml. Commit it to share the preset.",
    placeHolder: "Name, for example night",
    validateInput: (name) =>
      !/^[a-z][a-z0-9_-]{0,63}$/.test(name) || ["constructor", "prototype", "default"].includes(name)
        ? "Use a lowercase letter followed by letters, digits, underscores or hyphens."
        : taken.includes(name)
          ? "This name is already in use."
          : undefined,
  });
}
