/** Parts of a project that only one kind of processor can use, and the libraries that CMake looks for.
 * Files are read, never executed. */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname, join } from "node:path";

export type Machine = "x86-64" | "x86" | "arm64" | "arm";
export type CMakeLibrary = {
  name: string;
  /** find_package, pkg-config or a plain library name. */
  kind: "package" | "pkgconfig" | "library";
  required: boolean;
  path: string;
  line: number;
};
export type NativeNeeds = {
  libraries: CMakeLibrary[];
  binaries: { path: string; machine: Machine; at?: string }[];
  /** Source files with instructions or compiler flags that only x86 has. */
  instructions: { path: string; lines: number[] }[];
};

const machines = new Map<number, Machine>([
  [3, "x86"],
  [40, "arm"],
  [62, "x86-64"],
  [183, "arm64"],
]);
/** The processor of a compiled program or library, taken from its header. */
export async function binaryMachine(path: string, { noFollow = false } = {}): Promise<Machine | undefined> {
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (noFollow ? constants.O_NOFOLLOW : 0);
  const file = await open(path, flags).catch(() => undefined);
  if (!file) return;
  try {
    if (!(await file.stat()).isFile()) return;
    const read = async (at: number, length: number) => {
      const data = Buffer.alloc(length);
      return data.subarray(0, (await file.read(data, 0, length, at)).bytesRead);
    };
    const machine = (data: Buffer) =>
      data.length >= 20 && data.readUInt32BE() === 0x7f454c46
        ? machines.get(data[5] === 2 ? data.readUInt16BE(18) : data.readUInt16LE(18))
        : undefined;
    const head = await read(0, 20);
    if (head.toString("latin1", 0, 8) !== "!<arch>\n") return machine(head);
    // A static library is a list of object files. The first real one speaks for all.
    for (let at = 8, i = 0; i < 16; i++) {
      const entry = await read(at, 80);
      const size = Number(entry.toString("latin1", 48, 58).trim());
      if (entry.length < 80 || !Number.isInteger(size)) return;
      const found = machine(entry.subarray(60));
      if (found) return found;
      at += 60 + size + (size % 2);
    }
  } finally {
    await file.close();
  }
}

const x86 =
  /__(?:x86_64|amd64|i[3-6]86|SSE|AVX|FMA|BMI|MMX|F16C|POPCNT)|_M_(?:X64|AMD64|IX86)|\w*(?:SSE|AVX)\w*/i;
const arm = /__(?:aarch64|arm)|_M_ARM|\w*NEON\w*/i;
/** Lines that only an x86 compiler accepts. Code behind a check of the processor does not count. */
export function x86Lines(source: string): number[] {
  if (/sse2neon\.h|\bsimde\//.test(source)) return [];
  const text = source.replace(/\/\*[^]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const branches: { guarded: boolean; rest: boolean }[] = [];
  const lines: number[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.replace(/\/\/.*$/, "");
    const [, word, condition = ""] = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/.exec(line) ?? [];
    if (word) {
      const top = branches.at(-1);
      if (word === "endif") branches.pop();
      else if (word === "else") {
        if (top) top.guarded = top.rest;
      } else {
        const negative = word === "ifndef" || /^\s*!\s*(?:defined\b)?/.test(condition);
        const only = x86.test(condition) ? !negative : arm.test(condition) ? negative : false;
        // The other branch of "#if ARM" is for x86, the other branch of "#if x86" is not.
        const rest = x86.test(condition) ? negative : arm.test(condition) ? !negative : false;
        if (word === "elif" && top) Object.assign(top, { guarded: only, rest: top.rest || rest });
        else branches.push({ guarded: only, rest });
      }
      continue;
    }
    if (
      !branches.some((b) => b.guarded) &&
      (/^\s*#\s*include\s*[<"](?:[a-z0-9]*mmintrin|x86intrin|cpuid)\.h[>"]/.test(line) ||
        /\b_mm(?:256|512)?_\w+\s*\(|\b__m(?:64|128|256|512)[id]?\b/.test(line))
    )
      lines.push(index + 1);
  }
  return lines;
}

const builtIn = new Set(
  "pthread m dl rt c stdc++ stdc++fs gcc gcc_s atomic util gomp general debug optimized PUBLIC PRIVATE INTERFACE LINK_PUBLIC LINK_PRIVATE".split(
    " ",
  ),
);
/** Libraries that the build looks for on the system, with the place in CMakeLists.txt. */
export function cmakeLibraries(files: ReadonlyMap<string, string>) {
  const libraries = new Map<string, CMakeLibrary>();
  const instructions: NativeNeeds["instructions"] = [];
  const mentions = new Map<string, string>();
  const targets = new Set<string>();
  const links: CMakeLibrary[] = [];
  const provided = new Set(
    [...files.keys()].flatMap((path) => /^Find(.+)\.cmake$/.exec(basename(path))?.[1] ?? []),
  );
  for (const [path, source] of files) {
    const text = source.replace(/(^|[^\\"])#(?!\[)[^\n]*/g, (all, start: string) => start.padEnd(all.length));
    const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
    const flagged: number[] = [];
    for (const match of text.matchAll(/\b([a-z_]+)\s*\(((?:[^()"]|"(?:[^"\\]|\\[^])*"|\([^()]*\))*)\)/gi)) {
      const command = match[1]!.toLowerCase();
      const args = [...match[2]!.matchAll(/"((?:[^"\\]|\\[^])*)"|[^\s"]+/g)].map((m) => m[1] ?? m[0]);
      const line = lineAt(match.index);
      const add = (name: string, kind: CMakeLibrary["kind"], required: boolean) => {
        if (!/^[\w.+-]+$/.test(name)) return;
        // A quiet probe can precede a required lookup with an installation hint.
        const previous = libraries.get(kind + name);
        if (!previous || (required && !previous.required))
          libraries.set(kind + name, { name, kind, required, path, line });
      };
      if (command === "find_package" && args[0] && !provided.has(args[0]))
        add(args[0], "package", args.includes("REQUIRED"));
      else if (/^pkg_(?:check_modules|search_module)$/.test(command)) {
        const options = new Set([
          "REQUIRED",
          "QUIET",
          "NO_CMAKE_PATH",
          "NO_CMAKE_ENVIRONMENT_PATH",
          "IMPORTED_TARGET",
          "GLOBAL",
        ]);
        for (const item of args.slice(1))
          if (!options.has(item)) add(item.split(/[<>=]/, 1)[0]!, "pkgconfig", args.includes("REQUIRED"));
      } else if (/^add_(?:library|executable)$/.test(command) && args[0]) targets.add(args[0]);
      else if (/link_libraries$/.test(command))
        for (const item of args.slice(command === "target_link_libraries" ? 1 : 0)) {
          const name = item.replace(/^-l/, "");
          if (/^[\w.+-]+$/.test(name) && !builtIn.has(name) && !/\.(?:so|a)\b/.test(name))
            links.push({ name, kind: "library", required: true, path, line });
        }
      for (const item of args) {
        const file = /[^/\\]+\.(?:so(?:\.\d+)*|a)$/.exec(item)?.[0];
        if (file && !mentions.has(file))
          mentions.set(file, path + ":" + lineAt(match.index + match[0].indexOf(file)));
      }
      if (
        !/CMAKE_(?:SYSTEM|HOST_SYSTEM)_PROCESSOR/.test(text) &&
        args.some((item) =>
          /(?:^|\s)-m(?:avx|sse|ssse|fma|bmi|64$|64\s|32$|32\s|arch=(?!native|armv8))/.test(item),
        )
      )
        flagged.push(line);
    }
    if (flagged.length) instructions.push({ path, lines: [...new Set(flagged)] });
  }
  // find_package(yaml-cpp) also links yaml-cpp. That is one library, not two.
  const found = new Set([...libraries.values()].map((library) => library.name));
  for (const link of links)
    if (!targets.has(link.name) && !found.has(link.name)) libraries.set("library" + link.name, link);
  return { libraries: [...libraries.values()], instructions, mentions };
}

const sourceFile = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inl|ipp|cu|cuh)$/i;
const cmakeFile = /(?:^|\/)CMakeLists\.txt$|\.cmake$/;

export async function nativeNeeds(
  root: string,
  files: readonly { path: string; size: number }[],
): Promise<NativeNeeds> {
  const texts = new Map<string, string>();
  const binaries: NativeNeeds["binaries"] = [];
  const instructions: NativeNeeds["instructions"] = [];
  let budget = 64 * 1024 * 1024;
  for (const { path, size } of files) {
    const name = basename(path);
    if (sourceFile.test(name) || cmakeFile.test(path)) {
      if (size > 2 * 1024 * 1024 || (budget -= size) < 0) continue;
      const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW).catch(
        () => undefined,
      );
      if (!file) continue;
      const text = await file.readFile("utf8").finally(() => file.close());
      if (cmakeFile.test(path)) texts.set(path, text);
      else {
        const lines = x86Lines(text);
        if (lines.length) instructions.push({ path, lines });
      }
    } else if (/\.(?:so(?:\.\d+)*|a|o)$/.test(name) || (!extname(name) && size > 64)) {
      const machine = await binaryMachine(join(root, path));
      if (machine) binaries.push({ path, machine });
    }
  }
  const cmake = cmakeLibraries(texts);
  return {
    libraries: cmake.libraries,
    binaries: binaries.map((item) => {
      const at = cmake.mentions.get(basename(item.path));
      return at ? { ...item, at } : item;
    }),
    instructions: [...instructions, ...cmake.instructions],
  };
}
