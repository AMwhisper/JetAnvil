import { expect, it } from "vitest";
import {
  ArgumentHistory,
  argumentsTag,
  displayArguments,
  formatArguments,
  keepArguments,
  looksSecret,
  nameArguments,
  parseArguments,
  shellCharacter,
} from "../src/arguments.ts";

const runtime = {
  args: ["--source", "sample.mp4"],
  presets: { night: ["--source", "night.mp4", "--conf", "0.35"], empty: [] },
};

it.each([
  ["", []],
  ["  --a   1 ", ["--a", "1"]],
  [`--source "my clips/day 2.mp4"`, ["--source", "my clips/day 2.mp4"]],
  [`'a "b"' "c 'd'"`, ['a "b"', "c 'd'"]],
  [`a\\ b "x\\"y" 'p\\q'`, ["a b", 'x"y', "p\\q"]],
  [`"" --empty=''`, ["", "--empty="]],
  // A pattern keeps its backslashes inside double quotes, but not without quotes.
  [`"\\d+\\.png" \\d+ "\\$HOME \\\\ \\\`"`, ["\\d+\\.png", "d+", "$HOME \\ `"]],
  ["$HOME *.mp4 | tee > out", ["$HOME", "*.mp4", "|", "tee", ">", "out"]],
  ["--name 夜间.mp4", ["--name", "夜间.mp4"]],
])("splits %j without a shell", (text, args) => {
  expect(parseArguments(text)).toEqual({ args });
  expect(parseArguments(formatArguments(args))).toEqual({ args });
});

it("names what is wrong before anything starts", () => {
  expect(parseArguments(`--a "open`).error).toBe("Close the double quote.");
  expect(parseArguments(`--a 'open`).error).toBe("Close the single quote.");
  expect(parseArguments("--a \\").error).toBe("Type a character after the backslash.");
  expect(parseArguments(Array(129).fill("a").join(" ")).error).toMatch(/at most 128/);
  expect(parseArguments("é".repeat(2049)).error).toMatch(/4096 bytes/);
  expect(parseArguments('"a\u0007b"').error).toMatch(/control character/);
});

it("points out characters that only a shell would treat specially", () => {
  expect(shellCharacter("--glob *.png")).toBe("*");
  expect(shellCharacter("--home $HOME")).toBe("$");
  expect(shellCharacter(`--source "$HOME/clip.mp4"`)).toBe("$");
  expect(shellCharacter(`--glob '*.png' '$b' "*.mp4 \\" \\$b" \\*`)).toBeUndefined();
  expect(shellCharacter("--conf 0.5")).toBeUndefined();
});

it("keeps the name of a preset or the default when the text matches again", () => {
  expect(nameArguments(runtime, ["--source", "sample.mp4"])).toMatchObject({ source: "default" });
  expect(nameArguments(runtime, runtime.presets.night)).toMatchObject({ source: "preset", preset: "night" });
  expect(nameArguments(runtime, [])).toMatchObject({ source: "preset", preset: "empty" });
  expect(nameArguments(undefined, [])).toMatchObject({ source: "default" });
  const own = nameArguments(runtime, ["--source", "x"]);
  expect([own.source, argumentsTag(own)]).toEqual(["own", "own arguments"]);
  expect(argumentsTag(nameArguments(runtime, runtime.presets.night))).toBe("night");
  expect(argumentsTag(nameArguments(runtime, runtime.args))).toBeUndefined();
});

it("remembers five own argument lists and never a secret, a preset or the default", async () => {
  const saved = new Map<string, unknown>();
  const history = new ArgumentHistory({
    get: <T>(id: string) => saved.get(id) as T,
    update: async (id, value) => void saved.set(id, value),
  });
  for (let i = 0; i < 7; i++) await history.remember("p/dev", { args: ["--n", String(i)], source: "own" });
  await history.remember("p/dev", { args: ["--n", "5"], source: "own" });
  await history.remember("p/dev", { args: ["--password", "x"], source: "own" });
  await history.remember("p/dev", nameArguments(runtime, runtime.presets.night));
  expect(history.list("p/dev").map(([, n]) => n)).toEqual(["5", "6", "4", "3", "2"]);
  expect(history.list("other/dev")).toEqual([]);
  // Arguments that never worked leave the list again.
  expect(history.knows("p/dev", ["--n", "6"])).toBe(true);
  await history.forget("p/dev", ["--n", "6"]);
  expect(history.knows("p/dev", ["--n", "6"])).toBe(false);
  expect(history.list("p/dev").map(([, n]) => n)).toEqual(["5", "4", "3", "2"]);
  saved.set("launchArguments:p/dev", [["ok"], "bad", [1]]);
  expect(history.list("p/dev")).toEqual([["ok"]]);
});

it("hides values that look like secrets wherever arguments are only shown", () => {
  expect(displayArguments(["--source", "a b.mp4"])).toBe("--source 'a b.mp4'");
  expect(displayArguments(["--token", "abc", "--conf", "0.5"])).toBe("--token ••• --conf 0.5");
  expect(displayArguments(["--password=hunter2", "DB_PASS=x"])).toBe("--password=••• DB_PASS=•••");
  expect(displayArguments(["--video", "a b.mp4", "--token=abc", ""])).toBe(
    "--video 'a b.mp4' --token=••• ''",
  );
  expect(displayArguments(["--token", "my-secret-token", "--video", "a b.mp4"])).toBe(
    "--token ••• --video 'a b.mp4'",
  );
  expect(displayArguments(["--token", "secret=abc", "--password", "pass"])).toBe(
    "--token ••• --password •••",
  );
  expect(displayArguments(["--token", "--password", "abc"])).toBe("--token ••• •••");
  expect(displayArguments([])).toBe("");
});

it("recognizes likely secrets but not ordinary words", () => {
  for (const args of [
    ["--password=x"],
    ["--api-key", "x"],
    ["HF_TOKEN=x"],
    ["DB_PASS=x"],
    ["--client-secret"],
  ])
    expect(looksSecret(args), args.join(" ")).toBe(true);
  for (const args of [
    ["--passes", "3"],
    ["--bypass"],
    ["--source", "compass.mp4"],
    ["--max-tokens", "64"],
    ["--tokenizer", "bpe"],
  ])
    expect(looksSecret(args), args.join(" ")).toBe(false);
});

it("keeps the arguments of a restart but follows edited defaults and presets", () => {
  const runtime = { args: ["--conf", "0.6"], presets: { night: ["--source", "night2.mp4"] } };
  expect(keepArguments(runtime)).toEqual({ args: ["--conf", "0.6"], source: "default" });
  expect(keepArguments(runtime, { args: ["--conf", "0.5"], source: "default" }).args).toEqual([
    "--conf",
    "0.6",
  ]);
  expect(
    keepArguments(runtime, { args: ["--source", "night.mp4"], source: "preset", preset: "night" }),
  ).toEqual({
    args: ["--source", "night2.mp4"],
    source: "preset",
    preset: "night",
  });
  // A deleted preset must not switch a running program to other arguments.
  expect(keepArguments(runtime, { args: ["--rain"], source: "preset", preset: "rain" })).toEqual({
    args: ["--rain"],
    source: "own",
  });
  expect(keepArguments(runtime, { args: ["--mine"], source: "own" })).toEqual({
    args: ["--mine"],
    source: "own",
  });
});
