import { normalizeName, type PythonFile, type PythonIndex } from "@jetanvil/core";

const origin = "https://pypi.org";
const files = "https://files.pythonhosted.org/";
const limit = 64 * 1024 * 1024;

/** The headers of a METADATA file. A long value continues on lines that start with a space. */
export function requiresDist(metadata: string) {
  const [head] = metadata.replaceAll("\r\n", "\n").split("\n\n", 1);
  return head!
    .replace(/\n[ \t]+/g, " ")
    .split("\n")
    .flatMap((line) => /^requires-dist:\s*(.+)$/i.exec(line)?.[1] ?? []);
}

/** Reads names, file lists and metadata from PyPI. It never downloads a package, and nothing about the
 * project except the names of its packages leaves this computer. */
export class PyPI implements PythonIndex {
  readonly #signal: AbortSignal | undefined;
  readonly #fetch: typeof fetch;
  #free = 16;
  readonly #waiting: (() => void)[] = [];
  readonly #answers = new Map<string, Promise<unknown>>();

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
  requires(file: PythonFile) {
    return this.#once("requires " + file.url, () => this.#requires(file));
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
      const { filename, url, size, yanked } = file;
      if (typeof filename !== "string" || typeof url !== "string" || !url.startsWith(files)) return [];
      const python = file["requires-python"];
      return [
        {
          filename,
          url,
          ...(typeof size === "number" && { size }),
          ...(typeof python === "string" && { requiresPython: python }),
          ...(!!yanked && { yanked: true }),
        },
      ];
    });
  }

  async #requires({ url, filename }: PythonFile) {
    const metadata = await this.#get(url + ".metadata", "*/*");
    if (metadata !== undefined) return requiresDist(metadata);
    // Very old uploads have no separate metadata file.
    const [name, version] = filename.split("-");
    const text = await this.#get(origin + "/pypi/" + name + "/" + version + "/json", "application/json");
    const list = text && (JSON.parse(text) as { info?: { requires_dist?: unknown } }).info?.requires_dist;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  }
}
