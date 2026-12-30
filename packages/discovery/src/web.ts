import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import type { FileSelection } from "@jetanvil/contracts";
import { readYaml } from "@jetanvil/core";
import { previewFiles, readDocument, type FilePreview } from "./files.ts";
import { inspectMetadata } from "./metadata.ts";

/** A suggestion is source evidence, never proof of a live process or port ownership. */
export interface WebAppSuggestion {
  name: string;
  port: number;
  path: string;
  source: string;
  line: number;
}

const compose = /^(?:docker-)?compose\.ya?ml$/;
const script = /\.[cm]?[jt]s$/;
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function composeApps(text: string, add: (name: string, port: number, line: number) => void) {
  const { value, locate } = readYaml(text);
  if (!record(value) || !record(value.services)) return;
  for (const [key, service] of Object.entries(value.services)) {
    if (!record(service) || !Array.isArray(service.ports)) continue;
    if (!/^(web|api|dashboard|frontend|http|ui)(?:[-_.][a-z0-9_-]+)?$/i.test(key)) continue;
    for (const [i, item] of service.ports.entries()) {
      // Use only published TCP ports reachable from the device's loopback.
      const port =
        typeof item === "string"
          ? /^(?:(?:127\.0\.0\.1|0\.0\.0\.0):)?(\d{1,5}):\d{1,5}(?:\/tcp)?$/.exec(item)?.[1]
          : record(item) &&
              (item.protocol ?? "tcp") === "tcp" &&
              (!item.host_ip || item.host_ip === "127.0.0.1" || item.host_ip === "0.0.0.0")
            ? item.published
            : undefined;
      if ((typeof port === "number" || typeof port === "string") && /^\d{1,5}$/.test(String(port)))
        add("Compose " + key, Number(port), locate("/services/" + key + "/ports/" + i).line);
    }
  }
}

export async function webSuggestions(
  input: string,
  files: FilePreview,
  python?: WebAppSuggestion[],
): Promise<WebAppSuggestion[]> {
  const root = await realpath(input);
  const sources: Record<string, string> = Object.create(null);
  const suggestions: WebAppSuggestion[] = [];
  let remaining = 4 * 1024 * 1024;
  for (const { path: source, size } of files.selected) {
    if (suggestions.length >= 128 || remaining === 0) break;
    const file = basename(source);
    const inspectPython = python === undefined && file.endsWith(".py");
    if (!inspectPython && !compose.test(file) && !script.test(file)) continue;
    if (!size || size > Math.min(256 * 1024, remaining)) continue;
    const add = (name: string, port: number, line: number) => {
      if (port > 0 && port <= 65535 && suggestions.length < 128)
        suggestions.push({ name, port, path: "/", source, line });
    };
    try {
      const text = await readDocument(root, source, Math.min(256 * 1024, remaining));
      remaining -= Buffer.byteLength(text);
      if (inspectPython) sources[source] = text;
      else if (compose.test(file)) composeApps(text, add);
      else {
        for (const [line, raw] of text.split("\n").entries()) {
          const port = /^\s*(?:app|server|httpServer)\.listen\(\s*(\d{1,5})\s*[,)]/.exec(raw)?.[1];
          if (port) add("Node.js", Number(port), line + 1);
        }
      }
    } catch {
      // Ignore unreadable or unsupported files. Never fall back to executing project code.
    }
  }
  if (!python && Object.keys(sources).length) python = (await inspectMetadata(sources, [])).webApps;
  // Multiple candidates in one source may refer to alternate launch branches.
  const unique = new Map<number, WebAppSuggestion>();
  for (const hint of [...(python ?? []), ...suggestions]) {
    if (!unique.has(hint.port)) unique.set(hint.port, hint);
  }
  return [...unique.values()].slice(0, 128);
}

export async function detectWebApps(root: string, files?: FileSelection): Promise<WebAppSuggestion[]> {
  const base = await realpath(root);
  const preview = await previewFiles(base, { ...files, followSymlinks: false });
  return webSuggestions(base, preview);
}
