/** Decode one configuration document without following aliases or invoking custom tags. */
import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument, type ParsedNode } from "yaml";

export type ProjectIssue = {
  code: string;
  path: string;
  message: string;
  line?: number;
  column?: number;
};

export class ProjectConfigError extends Error {
  readonly issues: ProjectIssue[];

  constructor(issues: ProjectIssue[]) {
    super(
      issues
        .map((issue) => {
          const at = issue.line ? `${issue.line}:${issue.column ?? 1} ` : "";
          return `${at}${issue.path || "/"} [${issue.code}] ${issue.message}`;
        })
        .join("\n"),
    );
    this.name = "ProjectConfigError";
    this.issues = issues;
  }
}

type Position = { line: number; column: number };

export function readYaml(text: string): { value: unknown; locate: (path: string) => Position } {
  const lines = new LineCounter();
  const offsets = new Map<string, number>();

  function position(offset: number): Position {
    const { line, col } = lines.linePos(offset);
    return { line: line || 1, column: col || 1 };
  }

  function fail(code: string, path: string, message: string, offset = 0): never {
    throw new ProjectConfigError([{ code, path, message, ...position(offset) }]);
  }

  if (Buffer.byteLength(text, "utf8") > 256 * 1024) {
    fail("yaml-limit", "", "Project YAML exceeds 256 KiB");
  }
  let doc;
  try {
    doc = parseDocument(text, {
      version: "1.2",
      schema: "core",
      strict: true,
      merge: false,
      resolveKnownTags: false,
      prettyErrors: false,
      lineCounter: lines,
      // Check decoded keys in the AST below to report the exact pointer in linear time.
      uniqueKeys: false,
    });
  } catch (error) {
    if (error instanceof RangeError) fail("yaml-limit", "", "YAML nesting is too deep");
    fail("yaml-syntax", "", "Cannot parse YAML");
  }

  const error = doc.errors[0];
  if (error?.code === "MULTIPLE_DOCS") {
    fail("yaml-document", "", "Expected a single YAML document", error.pos[0]);
  }
  if (error?.message.includes("Maximum call stack")) {
    fail("yaml-limit", "", "YAML nesting is too deep", error.pos[0]);
  }
  if (error) fail("yaml-syntax", "", error.message, error.pos[0]);
  if (doc.directives.yaml.version !== "1.2") fail("yaml-version", "", "Expected YAML 1.2");
  if (
    Object.entries(doc.directives.tags).some(([name, tag]) => name !== "!!" || tag !== "tag:yaml.org,2002:")
  ) {
    fail("yaml-tag", "", "Tag directives are not supported");
  }
  if (
    !doc.contents ||
    (isScalar(doc.contents) && doc.contents.source === "" && doc.contents.value === null)
  ) {
    fail("yaml-document", "", "Empty YAML document");
  }

  function check(node: ParsedNode, path: string) {
    const start = node.range[0];
    if (isAlias(node)) fail("yaml-alias", path, "YAML aliases are not supported", start);
    if (node.anchor) fail("yaml-anchor", path, "YAML anchors are not supported", start);
    if (node.tag) fail("yaml-tag", path, "Explicit YAML tags are not supported", start);
  }

  function decode(node: ParsedNode | null, path: string, depth: number, fallback = 0): unknown {
    const start = node?.range[0] ?? fallback;
    if ((depth >= 32 && (isMap(node) || isSeq(node))) || offsets.size >= 10000) {
      fail("yaml-limit", path, "Project YAML exceeds 32 levels or 10,000 values", start);
    }
    offsets.set(path, start);
    if (!node) return null;
    check(node, path);
    if (isMap(node)) {
      const result: Record<string, unknown> = {};
      for (const { key, value } of node.items) {
        if (
          !isScalar(key) ||
          typeof key.value !== "string" ||
          !key.value ||
          key.value.length > 256 ||
          !key.value.isWellFormed() ||
          /[\u0000-\u001f]/.test(key.value)
        ) {
          fail("yaml-key", path, "Expected a nonempty string key of at most 256 characters", key.range[0]);
        }
        const name = key.value;
        const pointer = path + "/" + name.replaceAll("~", "~0").replaceAll("/", "~1");
        check(key, pointer);
        if (name === "<<")
          fail("yaml-merge", pointer, "Use project inheritance instead of YAML merge keys", key.range[0]);
        if (["__proto__", "constructor", "prototype"].includes(name)) {
          fail("yaml-key", pointer, "Reserved mapping key", key.range[0]);
        }
        if (Object.hasOwn(result, name))
          fail("yaml-duplicate", pointer, "Duplicate mapping key", key.range[0]);
        result[name] = decode(value, pointer, depth + 1, key.range[0]);
      }
      return result;
    }
    if (isSeq(node)) return node.items.map((entry, i) => decode(entry, path + "/" + i, depth + 1));
    if (isScalar(node)) {
      const value = node.value;
      if (value === null || typeof value === "boolean") return value;
      if (typeof value === "string" && value.isWellFormed() && !value.includes("\0")) return value;
      if (
        typeof value === "number" &&
        Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value))
      )
        return value;
    }
    fail(
      "yaml-value",
      path,
      "Expected a Unicode string, finite number, safe integer, boolean or null",
      start,
    );
  }

  const value = decode(doc.contents, "", 0);
  const warning = doc.warnings[0];
  if (warning) fail("yaml-syntax", "", warning.message, warning.pos[0]);
  function locate(path: string): Position {
    while (path && !offsets.has(path)) path = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    return position(offsets.get(path) ?? 0);
  }
  return { value, locate };
}
