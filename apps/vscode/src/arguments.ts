import type { Memento } from "vscode";

/** The arguments of one start. Presets come from jetanvil.yaml, the user's own ones stay on this computer. */
export type LaunchArguments = {
  readonly args: readonly string[];
  readonly source: "default" | "preset" | "own";
  readonly preset?: string;
};
type Runtime = { args?: readonly string[]; presets?: Readonly<Record<string, readonly string[]>> };

/** The limits of the Runner. It would refuse these later with a less helpful message. */
const limits = { count: 128, bytes: 4096 };
const equal = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Quotes and backslashes work as in a shell. Nothing else does, because no shell ever sees the text. */
export function parseArguments(text: string): { args: string[]; error?: string } {
  const args: string[] = [];
  let current = "";
  let started = false;
  let quote = "";
  let escaped = false;
  for (const char of text) {
    if (escaped) {
      // Inside double quotes a shell drops the backslash only before these. "\d+" keeps it.
      current += quote && !'"\\$`'.includes(char) ? "\\" + char : char;
      escaped = false;
    } else if (char === "\\" && quote !== "'") {
      escaped = true;
      started = true;
    } else if (quote) {
      if (char === quote) quote = "";
      else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  const error = quote
    ? "Close the " + (quote === '"' ? "double" : "single") + " quote."
    : escaped
      ? "Type a character after the backslash."
      : args.length > limits.count
        ? "Use at most " + limits.count + " arguments."
        : args.some((value) => new TextEncoder().encode(value).length > limits.bytes)
          ? "Shorten the longest argument. The limit is " + limits.bytes + " bytes."
          : /[\p{Cc}\u2028\u2029]/u.test(args.join(""))
            ? "Remove the control character."
            : undefined;
  return { args, ...(error && { error }) };
}

/** One line that parses back to the same list. */
export const formatArguments = (args: readonly string[]) =>
  args
    .map((value) => (/^[\w./:=,@%+-]+$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"))
    .join(" ");

/** Characters a shell would act on. Here they reach the program unchanged, which can surprise. Double quotes
 * protect all of them except $ and `. */
export const shellCharacter = (text: string) =>
  text
    .replace(/\\.|'[^']*'|"(?:\\.|[^"\\])*"/gsu, (part) =>
      part.startsWith('"') ? part.replace(/\\.|[^$`]/gsu, "") : "",
    )
    .match(/[$*?|<>&;`~]/u)?.[0];

/** Other users of the device can read arguments, and JetAnvil would remember them. */
export const looksSecret = (args: readonly string[]) =>
  args.some((value) =>
    // Whole words only. Language models take --max-tokens and --tokenizer.
    /(?<![a-z])(?:pass(?:word|wd|phrase)?|secret|token|api[-_]?key|credentials?)(?![a-z])/iu.test(value),
  );

/** For rows and tooltips. A value that looks like a secret stays hidden, also when it is in jetanvil.yaml. */
export function displayArguments(args: readonly string[]) {
  let hide = false;
  return args
    .map((value) => {
      const redact = hide;
      const secret = looksSecret([value]);
      const equals = value.indexOf("=");
      // A value can itself contain "token" or "secret". Never reveal it as another option.
      hide = secret && equals < 0 && (!redact || value.startsWith("-"));
      if (redact) return "•••";
      if (secret && equals >= 0) return formatArguments([value.slice(0, equals)]) + "=•••";
      return formatArguments([value]);
    })
    .join(" ");
}

/** Give arguments the name the project knows them by, so a preset stays a preset after editing. */
export function nameArguments(runtime: Runtime | undefined, args: readonly string[]): LaunchArguments {
  if (equal(args, runtime?.args ?? [])) return { args, source: "default" };
  const preset = Object.entries(runtime?.presets ?? {}).find(([, value]) => equal(value, args))?.[0];
  return preset ? { args, source: "preset", preset } : { args, source: "own" };
}

/** What a restart uses. An edited default or preset takes effect, the user's own arguments stay. */
export function keepArguments(runtime: Runtime | undefined, used?: LaunchArguments): LaunchArguments {
  const preset = used?.source === "preset" ? used.preset : undefined;
  const args = preset === undefined ? undefined : runtime?.presets?.[preset];
  if (args) return { args, source: "preset", preset };
  return !used || used.source === "default"
    ? { args: runtime?.args ?? [], source: "default" }
    : nameArguments(runtime, used.args);
}

/** Short enough for a tree row. The project default needs no name. */
export const argumentsTag = ({ source, preset }: Pick<LaunchArguments, "source" | "preset">) =>
  source === "default" ? undefined : (preset ?? "own arguments");

/** The last own arguments of each project and environment. Kept in this VS Code workspace only. */
export class ArgumentHistory {
  constructor(private readonly store: Pick<Memento, "get" | "update">) {}
  private id(key: string) {
    return "launchArguments:" + key;
  }
  list(key: string): string[][] {
    const saved = this.store.get<unknown>(this.id(key));
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((item): item is string[] => Array.isArray(item) && item.every((v) => typeof v === "string"))
      .slice(0, 5);
  }
  knows(key: string, args: readonly string[]) {
    return this.list(key).some((known) => equal(known, args));
  }
  async remember(key: string, launch: LaunchArguments) {
    if (launch.source !== "own" || looksSecret(launch.args)) return;
    const others = this.list(key).filter((args) => !equal(args, launch.args));
    await this.store.update(this.id(key), [[...launch.args], ...others].slice(0, 5));
  }
  async forget(key: string, args: readonly string[]) {
    await this.store.update(
      this.id(key),
      this.list(key).filter((known) => !equal(known, args)),
    );
  }
}
