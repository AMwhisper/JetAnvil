import { expect, it } from "vitest";
import { ProjectConfigError, readYaml, type ProjectIssue } from "../src/yaml.ts";

function issue(text: string): ProjectIssue {
  try {
    readYaml(text);
  } catch (err) {
    if (!(err instanceof ProjectConfigError)) throw err;
    const first = err.issues[0]!;
    expect(first.line).toBeGreaterThan(0);
    expect(first.column).toBeGreaterThan(0);
    expect(err.message).toContain(`${first.line}:${first.column}`);
    return first;
  }
  throw new Error("Expected invalid YAML to be rejected");
}

it("preserves YAML 1.2 core scalars and treats paths and dates as data", () => {
  const { value } = readYaml(
    "%YAML 1.2\n---\nrelease: 6.2.1\nwhen: 2026-12-28\nflags: [off, true, NO, 8, 1.5, null]\npath: '${HOME}/demo.onnx'\n",
  );
  expect(value).toStrictEqual({
    release: "6.2.1",
    when: "2026-12-28",
    flags: ["off", true, "NO", 8, 1.5, null],
    path: "${HOME}/demo.onnx",
  });
});

it("maps values and missing fields to one-based source positions via escaped JSON pointers", () => {
  const result = readYaml("# sample\r\nmodels:\r\n  - a/b~c: foo\r\n  - next: {enabled: true}\r\n");
  expect(result.locate("")).toEqual({ line: 2, column: 1 });
  expect(result.locate("/models/0/a~1b~0c")).toEqual({ line: 3, column: 12 });
  expect(result.locate("/models/1/next/enabled")).toEqual({ line: 4, column: 21 });
  expect(result.locate("/models/1/next/missing/deep")).toEqual(result.locate("/models/1/next"));
  expect(result.locate("/unknown")).toEqual(result.locate(""));
});

it("reports the second key, including a collision after YAML unescaping", () => {
  const result = issue('env:\n  a/b: true\n  "a\\x2fb": 0\n');
  expect(result).toMatchObject({ code: "yaml-duplicate", path: "/env/a~1b", line: 3, column: 3 });
});

it.each([
  ["", "yaml-document", ""],
  ["# empty\n---", "yaml-document", ""],
  ["a: 1\n---\nb: 2", "yaml-document", ""],
  ["%YAML 1.1\n---\nkey: yes", "yaml-version", ""],
  ["foo: [unterminated", "yaml-syntax", ""],
  ["env: {<<: {base: 1}}", "yaml-merge", "/env/<<"],
  ["env: &e [*e]", "yaml-anchor", "/env"],
  ["env: *outside", "yaml-alias", "/env"],
  ["env: !file demo", "yaml-tag", "/env"],
  ["foo: !!timestamp 2026-12-28", "yaml-tag", "/foo"],
  ["%TAG !e! tag:example.com,2026:\n---\nx: y", "yaml-tag", ""],
  ["!!str foo: x", "yaml-tag", "/foo"],
  ["env:\n  true: bad", "yaml-key", "/env"],
  ["? [foo, bar]\n: value", "yaml-key", ""],
  ["__proto__: {polluted: true}", "yaml-key", "/__proto__"],
  ["x: {constructor: {}}", "yaml-key", "/x/constructor"],
  ["x: {prototype: 1}", "yaml-key", "/x/prototype"],
  ["foo: .nan", "yaml-value", "/foo"],
  ["foo: 9007199254740992", "yaml-value", "/foo"],
  ["foo: [1, .inf]", "yaml-value", "/foo/1"],
  ['key: "\\uD800"', "yaml-value", "/key"],
  ['key: "\\0"', "yaml-value", "/key"],
])("rejects unsupported input %s", (source, code, path) => {
  expect(issue(source)).toMatchObject({ code, path });
});

it("bounds UTF-8 bytes, nesting and the number of decoded values", () => {
  expect(issue("#" + "数".repeat(90000)).code).toBe("yaml-limit");
  expect(issue("[".repeat(33) + "0" + "]".repeat(33)).code).toBe("yaml-limit");
  expect(issue("[" + "0,".repeat(10000) + "]").code).toBe("yaml-limit");
});
