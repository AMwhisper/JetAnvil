import { isDeepStrictEqual } from "node:util";
import * as vscode from "vscode";
import { dirtyFiles, editorFor, localPath } from "./local-paths.ts";
import {
  Document,
  isCollection,
  isMap,
  isNode,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
  type Node,
  type YAMLMap,
} from "yaml";
import { parseProjectV2, type ProjectDocument } from "@jetanvil/core";
import { readManifest } from "@jetanvil/discovery/import";

export const projectChanged = "The project changed. Refresh the project and try again.";
const options = { version: "1.2", schema: "core", resolveKnownTags: false } as const;

/** Add an entry as text. Printing the document again would also reformat lines that nobody touched. Returns
 * nothing when the place is not a plain block mapping. */
function insertEntry(original: string, yaml: Document, path: readonly string[], value: unknown) {
  let map = yaml.contents;
  let rest = [...path];
  while (isMap(map) && !map.flow && map.items.length && rest.length > 1) {
    const pair = map.items.find(({ key }) => isScalar(key) && key.value === rest[0]);
    if (!pair) break;
    if (!isMap(pair.value)) return;
    map = pair.value as YAMLMap;
    rest = rest.slice(1);
  }
  if (!isMap(map) || map.flow || !map.items.length || map.has(rest[0]!)) return;
  const first = map.items[0]!.key;
  const last = map.items.at(-1)!;
  const start = isScalar(first) ? first.range?.[0] : undefined;
  const range = (isScalar(last.value) || isMap(last.value) ? last.value : (last.value as YAMLMap | null))
    ?.range;
  const end = range?.[2] ?? (isScalar(last.key) ? last.key.range?.[2] : undefined);
  if (start === undefined || end === undefined) return;
  const indent = original.slice(original.lastIndexOf("\n", start - 1) + 1, start);
  if (indent.trim()) return;
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const name = (key: string) =>
    /^(?:true|false|null|yes|no|on|off|y|n)$/i.test(key) ? JSON.stringify(key) : key;
  // A short list or a single value reads best on the line of its name. JSON strings are YAML too.
  const plain = value === null || typeof value !== "object" || !Object.keys(value).length;
  const tail = Array.isArray(value)
    ? " [" + value.map((item) => JSON.stringify(item)).join(", ") + "]"
    : plain
      ? " " + stringify(value, { lineWidth: 0 }).trimEnd()
      : "\n" +
        stringify(value, { lineWidth: 0 })
          .trimEnd()
          .split("\n")
          .map((line) => indent + "  ".repeat(rest.length) + line)
          .join("\n");
  const entry =
    rest.map((key, depth) => indent + "  ".repeat(depth) + name(key) + ":").join("\n") + tail + "\n";
  // The last entry can end in the middle of a line or without a line break at the end of the file.
  const line = original[end - 1] === "\n" ? end : original.indexOf("\n", end) + 1;
  const [before, after] = line ? [original.slice(0, line), original.slice(line)] : [original + eol, ""];
  return before + entry.replaceAll("\n", eol) + after;
}

/** Lists of packages and similar entries keep the nodes, and so the comments, of everything that stays. */
function merge(doc: Document, node: unknown, value: unknown): unknown {
  if (isMap(node) && value && typeof value === "object" && !Array.isArray(value)) {
    for (const pair of [...node.items])
      if (!Object.hasOwn(value, String(isScalar(pair.key) ? pair.key.value : pair.key)))
        node.delete(pair.key);
    for (const [key, item] of Object.entries(value)) {
      const old = node.get(key, true);
      if (old === undefined) node.set(key, doc.createNode(item));
      else if (isCollection(old)) node.set(key, merge(doc, old, item));
      else if (!isDeepStrictEqual((old as Node).toJS(doc), item)) node.set(key, item);
    }
    return node;
  }
  if (isSeq(node) && Array.isArray(value)) {
    const name = (item: unknown) => {
      const { kind, name } = (item ?? {}) as Record<string, unknown>;
      return typeof name === "string" ? kind + ":" + name.toLowerCase().replace(/[-_.]+/g, "-") : undefined;
    };
    const old = node.items.map((item) => ({ item: item as Node, key: name((item as Node).toJS(doc)) }));
    node.items = value.map((item) => {
      const match = old.find(({ key }) => key !== undefined && key === name(item));
      return match ? (merge(doc, match.item, item) as Node) : doc.createNode(item);
    });
    return node;
  }
  return doc.createNode(value);
}

/** Replace the text of one entry. Lines outside of it stay exactly as the user wrote them. */
function replaceEntry(original: string, path: readonly string[], value: unknown) {
  const yaml = parseDocument(original, options);
  const parent = path.length > 1 ? yaml.getIn(path.slice(0, -1), true) : yaml.contents;
  if (!isMap(parent) || parent.flow) return;
  const pair = parent.items.find(({ key }) => isScalar(key) && key.value === path.at(-1));
  const { key, value: node } = pair ?? {};
  if (
    isScalar(node) &&
    node.range &&
    node.range[1] > node.range[0] &&
    (value === null || typeof value !== "object")
  )
    return original.slice(0, node.range[0]) + stringify(value).trimEnd() + original.slice(node.range[1]);
  if (!isScalar(key) || !isCollection(node) || node.flow || !key.range || !node.range) return;
  const start = original.lastIndexOf("\n", key.range[0] - 1) + 1;
  const indent = original.slice(start, key.range[0]);
  const end = node.range[1];
  if (indent.trim() || (end < original.length && original[end - 1] !== "\n")) return;
  const part = new Document(null, options);
  part.contents = merge(yaml, node, value) as typeof part.contents;
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const body = part
    .toString({ lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => line && indent + "  " + line)
    .join(eol);
  return original.slice(0, start) + indent + String(key.value) + ":" + eol + body + eol + original.slice(end);
}

export type ProjectEdit = { original: string; updated: string; save: () => Promise<boolean> };

type Target = { file: string; project: ProjectDocument; env: string };
type Options = { current: () => boolean; unsaved: string };

/** Prepare changes of the selected environment in jetanvil.yaml, so that the user can look at them first.
 * Comments and layout stay, and the whole document is validated before a single byte changes. */
export async function prepareEdit(
  target: Target,
  changes: readonly (readonly [path: readonly string[], value: unknown])[],
  { current, unsaved }: Options,
): Promise<ProjectEdit | undefined> {
  const file = localPath(target.file);
  const uri = editorFor(vscode.workspace.textDocuments, file)?.uri ?? vscode.Uri.file(target.file);
  const doc = await vscode.workspace.openTextDocument(uri);
  const original = await readManifest(target.file);
  if (!current() || !vscode.workspace.isTrusted) return;
  if (doc.isDirty) throw Error(unsaved);
  const project = parseProjectV2(original);
  if (original !== doc.getText() || !isDeepStrictEqual(project.source, target.project.source))
    throw Error(projectChanged);
  const yaml = parseDocument(original, options);
  let text: string | undefined = original;
  for (const [path, value] of changes) {
    const full = [...("environments" in project.source ? ["environments", target.env] : []), ...path];
    const now = yaml.getIn(full, true);
    if (isNode(now) && isDeepStrictEqual(now.toJS(yaml), value)) continue;
    if (text !== undefined)
      text = insertEntry(text, parseDocument(text, options), full, value) ?? replaceEntry(text, full, value);
    yaml.setIn(full, value);
  }
  const updated =
    text !== undefined && isDeepStrictEqual(parseDocument(text, options).toJS(), yaml.toJS())
      ? text
      : yaml.toString({ lineWidth: 0 });
  // Validate every inheriting environment as well.
  parseProjectV2(updated);
  const save = async () => {
    if (!current() || !vscode.workspace.isTrusted) return false;
    if (doc.isDirty || dirtyFiles(vscode.workspace.textDocuments, [file])) throw Error(unsaved);
    // Another program can write the file while the user looks at the change.
    if ((await readManifest(target.file)) !== original || doc.getText() !== original)
      throw Error(projectChanged);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(original.length)), updated);
    const saved = (text: string) => text.replaceAll("\r\n", "\n");
    if (localPath(uri.fsPath) !== file || localPath(target.file) !== file) throw Error(projectChanged);
    if (!(await vscode.workspace.applyEdit(edit)) || saved(doc.getText()) !== saved(updated))
      throw Error("The edit was interrupted. Review jetanvil.yaml before saving.");
    if (!(await doc.save())) throw Error("Could not save jetanvil.yaml. Review the editor for changes.");
    return true;
  };
  return { original, updated, save };
}

/** Set one value without a preview, for a choice that the user just made. */
export async function editProject(
  target: Target,
  path: readonly string[],
  value: unknown,
  options: Options,
): Promise<boolean> {
  return (await (await prepareEdit(target, [[path, value]], options))?.save()) ?? false;
}
