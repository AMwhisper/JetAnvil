import { isDeepStrictEqual } from "node:util";
import * as vscode from "vscode";
import { isMap, isScalar, parseDocument, stringify, type Document, type YAMLMap } from "yaml";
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
  // A short list reads best on the line of its name. JSON strings are YAML too.
  const tail = Array.isArray(value)
    ? " [" + value.map((item) => JSON.stringify(item)).join(", ") + "]"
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

/** Set one value of the selected environment in jetanvil.yaml. Comments and layout stay, and the whole
 * document is validated before a single byte changes. */
export async function editProject(
  target: { file: string; project: ProjectDocument; env: string },
  path: readonly string[],
  value: unknown,
  { current, unsaved }: { current: () => boolean; unsaved: string },
): Promise<boolean> {
  const uri = vscode.Uri.file(target.file);
  const doc = await vscode.workspace.openTextDocument(uri);
  const original = await readManifest(target.file);
  if (!current() || !vscode.workspace.isTrusted) return false;
  if (doc.isDirty) throw Error(unsaved);
  const project = parseProjectV2(original);
  if (original !== doc.getText() || !isDeepStrictEqual(project.source, target.project.source))
    throw Error(projectChanged);
  const yaml = parseDocument(original, options);
  const full = [...("environments" in project.source ? ["environments", target.env] : []), ...path];
  const inserted = insertEntry(original, yaml, full, value);
  yaml.setIn(full, value);
  const updated =
    inserted !== undefined && isDeepStrictEqual(parseDocument(inserted, options).toJS(), yaml.toJS())
      ? inserted
      : yaml.toString({ lineWidth: 0 });
  // Validate every inheriting environment as well.
  parseProjectV2(updated);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(original.length)), updated);
  const saved = (text: string) => text.replaceAll("\r\n", "\n");
  if (!(await vscode.workspace.applyEdit(edit)) || saved(doc.getText()) !== saved(updated))
    throw Error("The edit was interrupted. Review jetanvil.yaml before saving.");
  if (!(await doc.save())) throw Error("Could not save jetanvil.yaml. Review the editor for changes.");
  return true;
}
