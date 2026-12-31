import { createHash } from "node:crypto";
import {
  normalizeName,
  parseSpecifiers,
  parseVersion,
  satisfies,
  type PythonFile,
  type PythonIndex,
  type PythonTarget,
} from "@jetanvil/core";

const origin = "https://pypi.org";
const files = "https://files.pythonhosted.org/";
const limit = 64 * 1024 * 1024;

function sha256(value: unknown) {
  if (value && typeof value === "object" && "sha256" in value && typeof value.sha256 === "string")
    return value.sha256;
}

/** The headers of a METADATA file. A long value continues on lines that start with a space. */
function headers(metadata: string) {
  const [head] = metadata.replaceAll("\r\n", "\n").split("\n\n", 1);
  return head!.replace(/\n[ \t]+/g, " ").split("\n");
}
export function requiresDist(metadata: string) {
  return headers(metadata).flatMap((line) => /^requires-dist:\s*(.+)$/i.exec(line)?.[1] ?? []);
}

/** Reads names, file lists and metadata from PyPI. It never downloads a package, and nothing about the
 * project except the names of its packages leaves this computer. */
export class PyPI implements PythonIndex {
  readonly #signal: AbortSignal | undefined;
  readonly #fetch: typeof fetch;
  #free = 16;
  readonly #waiting: (() => void)[] = [];
  readonly #answers = new Map<string, Promise<unknown>>();
  readonly #metadataHashes = new Map<string, string>();

  constructor(signal?: AbortSignal, request: typeof fetch = fetch) {
    this.#signal = signal;
    this.#fetch = request;
  }

  async #get(url: string, accept: string): Promise<string | undefined> {
    if (this.#free) this.#free--;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      for (let attempt = 0; ; attempt++) {
        this.#signal?.throwIfAborted();
        try {
          const timeout = AbortSignal.timeout(20_000);
          const response = await this.#fetch(url, {
            headers: { Accept: accept },
            redirect: "error",
            signal: this.#signal ? AbortSignal.any([this.#signal, timeout]) : timeout,
          });
          if (response.status === 404) return;
          if (!response.ok) throw Error("PyPI answered with status " + response.status + ".");
          if (Number(response.headers.get("content-length") ?? 0) > limit)
            throw Error("PyPI sent too much data.");
          return await response.text();
        } catch (error) {
          this.#signal?.throwIfAborted();
          if (attempt)
            throw Error("Could not read from pypi.org. Check the network of this computer.", {
              cause: error,
            });
        }
      }
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    }
  }

  /** One answer serves a whole check, which asks again after every decision of the user. */
  #once<T>(key: string, read: () => Promise<T>) {
    let result = this.#answers.get(key) as Promise<T> | undefined;
    if (!result) {
      result = read();
      this.#answers.set(key, result);
      result.catch(() => this.#answers.delete(key));
    }
    return result;
  }

  files(name: string) {
    return this.#once("files " + name, () => this.#files(name));
  }
  requires(file: PythonFile, strict = false, target?: PythonTarget) {
    const key = strict ? "wheel " + target?.python + " " : "requires ";
    return this.#once(key + file.url, () => this.#requires(file, strict, target));
  }

  async #files(name: string): Promise<PythonFile[] | undefined> {
    const text = await this.#get(
      origin + "/simple/" + encodeURIComponent(normalizeName(name)) + "/",
      "application/vnd.pypi.simple.v1+json",
    );
    if (text === undefined) return;
    const list = (JSON.parse(text) as { files?: unknown }).files;
    if (!Array.isArray(list)) throw Error("PyPI sent an unexpected answer for " + name + ".");
    return list.flatMap((file: Record<string, unknown>): PythonFile[] => {
      if (!file || typeof file !== "object") return [];
      const { filename, url, size, yanked } = file;
      if (typeof filename !== "string" || typeof url !== "string" || !url.startsWith(files)) return [];
      const python = file["requires-python"];
      const hash = sha256(file.hashes);
      const metadata = sha256(file["core-metadata"] ?? file["dist-info-metadata"]);
      if (metadata !== undefined) this.#metadataHashes.set(url, metadata);
      return [
        {
          filename,
          url,
          ...(hash !== undefined && { sha256: hash }),
          ...(typeof size === "number" && { size }),
          ...(typeof python === "string" && { requiresPython: python }),
          ...((typeof yanked === "string" || !!yanked) && { yanked: true }),
        },
      ];
    });
  }

  async #requires({ url, filename }: PythonFile, strict: boolean, target?: PythonTarget) {
    if (!url.startsWith(files) || url.includes("?") || url.includes("#"))
      throw Error("Untrusted wheel metadata address.");
    const metadata = await this.#get(url + ".metadata", "*/*");
    const [name, version] = filename.split("-");
    if (strict) {
      // A release's JSON can describe a different build with different dependencies.
      if (metadata === undefined) throw Error("Wheel metadata unavailable for " + filename + ".");
      const expected = this.#metadataHashes.get(url);
      if (expected !== undefined && createHash("sha256").update(metadata).digest("hex") !== expected)
        throw Error("Wheel metadata SHA-256 mismatch for " + filename + ".");
      const lines = headers(metadata);
      const names = lines.filter((line) => /^name:/i.test(line));
      const versions = lines.filter((line) => /^version:/i.test(line));
      const python = lines.filter((line) => /^requires-python:/i.test(line));
      if (python.length) {
        const bounds = parseSpecifiers(python[0]!.slice("requires-python:".length).trim());
        if (python.length !== 1 || !bounds || !target || !satisfies(parseVersion(target.python)!, bounds))
          throw Error("Incompatible Requires-Python metadata for " + filename + ".");
      }
      if (
        names.length !== 1 ||
        versions.length !== 1 ||
        normalizeName(names[0]!.slice(5).trim()) !== normalizeName(name!) ||
        versions[0]!.slice(8).trim() !== version ||
        lines.some((line) => /^requires-dist:\s*$/i.test(line))
      )
        throw Error("Invalid wheel metadata for " + filename + ".");
    }
    if (metadata !== undefined) return requiresDist(metadata);
    // Very old uploads have no separate metadata file.
    const text = await this.#get(origin + "/pypi/" + name + "/" + version + "/json", "application/json");
    const list = text && (JSON.parse(text) as { info?: { requires_dist?: unknown } }).info?.requires_dist;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  }
}
