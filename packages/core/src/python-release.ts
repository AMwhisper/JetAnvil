/** Packaging rules of Python: versions (PEP 440), requirements with markers (PEP 508) and wheel names
 * (PEP 427). They decide whether a published package fits another computer. Nothing here runs Python. */

export type PythonVersion = {
  text: string;
  epoch: number;
  release: number[];
  pre?: readonly [stage: "a" | "b" | "rc", number: number];
  post?: number;
  dev?: number;
  local?: (number | string)[];
};
export type Specifier = {
  op: "===" | "~=" | "==" | "!=" | "<=" | ">=" | "<" | ">";
  version: PythonVersion;
  /** "==1.2.*" matches every version that starts with 1.2. */
  prefix: boolean;
};
export type PythonRequirement = {
  name: string;
  extras: string[];
  specifiers: Specifier[];
  url?: string;
  marker?: string;
};
/** The computer that will use a package. */
export type PythonTarget = {
  python: string;
  machine: string;
  glibc: readonly [major: number, minor: number];
};

const versionPattern =
  /^v?(?:(\d{1,9})!)?(\d{1,15}(?:\.\d{1,15}){0,15})(?:[-_.]?(alpha|a|beta|b|preview|pre|c|rc)[-_.]?(\d{0,15}))?(?:-(\d{1,15})|[-_.]?(post|rev|r)[-_.]?(\d{0,15}))?(?:[-_.]?(dev)[-_.]?(\d{0,15}))?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/;
const stages = {
  a: "a",
  alpha: "a",
  b: "b",
  beta: "b",
  c: "rc",
  rc: "rc",
  pre: "rc",
  preview: "rc",
} as const;

export const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

export function parseVersion(input: string): PythonVersion | undefined {
  const text = input.trim();
  const m = text.length <= 256 && versionPattern.exec(text.toLowerCase());
  if (!m) return;
  const [, epoch, release, stage, pre, implicit, post, postNumber, dev, devNumber, local] = m;
  return {
    text,
    epoch: Number(epoch ?? 0),
    release: release!.split(".").map(Number),
    ...(stage && { pre: [stages[stage as keyof typeof stages], Number(pre || 0)] as const }),
    ...((implicit ?? post) && { post: Number(implicit ?? (postNumber || 0)) }),
    ...(dev && { dev: Number(devNumber || 0) }),
    ...(local && { local: local.split(/[-_.]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part)) }),
  };
}

const sign = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
function compareReleases(a: readonly number[], b: readonly number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = sign(a[i] ?? 0, b[i] ?? 0);
    if (order) return order;
  }
  return 0;
}
/** Development releases come first, then a, b and rc, the final release and its post releases. */
function stageOf({ pre, post, dev }: PythonVersion) {
  if (pre) return { a: 0, b: 1, rc: 2 }[pre[0]];
  return dev !== undefined && post === undefined ? -1 : 3;
}
function compareLocal(a: PythonVersion["local"], b: PythonVersion["local"]) {
  if (!a || !b) return sign(a ? 1 : 0, b ? 1 : 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i],
      y = b[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (typeof x !== typeof y) return typeof x === "number" ? 1 : -1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export function compareVersions(a: PythonVersion, b: PythonVersion) {
  return (
    sign(a.epoch, b.epoch) ||
    compareReleases(a.release, b.release) ||
    sign(stageOf(a), stageOf(b)) ||
    sign(a.pre?.[1] ?? 0, b.pre?.[1] ?? 0) ||
    sign(a.post ?? -1, b.post ?? -1) ||
    sign(a.dev ?? Infinity, b.dev ?? Infinity) ||
    compareLocal(a.local, b.local)
  );
}

export const isPrerelease = ({ pre, dev }: PythonVersion) => !!pre || dev !== undefined;
/** Without the part after "+", which names a build such as cu128 and never exists on PyPI. */
export function publicVersion(version: PythonVersion): PythonVersion {
  const { local, ...rest } = version;
  return local ? { ...rest, text: version.text.split("+", 1)[0]! } : version;
}

export function parseSpecifiers(text: string): Specifier[] | undefined {
  const result: Specifier[] = [];
  for (const part of text.split(",")) {
    if (!part.trim()) continue;
    const m = /^(===|~=|==|!=|<=|>=|<|>)\s*(\S+)$/.exec(part.trim());
    if (!m) return;
    const op = m[1] as Specifier["op"];
    const prefix = (op === "==" || op === "!=") && m[2]!.endsWith(".*");
    const version = parseVersion(prefix ? m[2]!.slice(0, -2) : m[2]!);
    if (!version || (op === "~=" && version.release.length < 2)) return;
    result.push({ op, version, prefix });
  }
  return result;
}

const startsWith = (value: PythonVersion, prefix: PythonVersion, length = prefix.release.length) =>
  value.epoch === prefix.epoch &&
  prefix.release.slice(0, length).every((part, i) => part === (value.release[i] ?? 0));

export function satisfies(version: PythonVersion, specifiers: readonly Specifier[]) {
  return specifiers.every(({ op, version: bound, prefix }) => {
    if (op === "===") return version.text.toLowerCase() === bound.text.toLowerCase();
    const value = bound.local ? version : publicVersion(version);
    const order = compareVersions(value, bound);
    switch (op) {
      case "==":
        return prefix ? startsWith(value, bound) : order === 0;
      case "!=":
        return prefix ? !startsWith(value, bound) : order !== 0;
      case ">=":
        return order >= 0;
      case "<=":
        return order <= 0;
      case "~=":
        return order >= 0 && startsWith(value, bound, bound.release.length - 1);
    }
    const same = value.epoch === bound.epoch && !compareReleases(value.release, bound.release);
    // "<3" excludes 3.0rc1 and ">3" excludes 3.0.post1.
    if (op === "<") return order < 0 && !(same && isPrerelease(value) && !isPrerelease(bound));
    return order > 0 && !(same && value.post !== undefined && bound.post === undefined);
  });
}

export function parseRequirement(input: string): PythonRequirement | undefined {
  const text = input.trim();
  if (text.length > 4096) return;
  const head = /^([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)\s*(?:\[([a-z0-9._,\s-]*)\])?\s*/i.exec(text);
  if (!head) return;
  const rest = text.slice(head[0].length);
  const requirement: PythonRequirement = {
    name: normalizeName(head[1]!),
    extras: (head[2] ?? "")
      .split(",")
      .map((extra) => normalizeName(extra.trim()))
      .filter(Boolean),
    specifiers: [],
  };
  if (rest.startsWith("@")) {
    // A URL can contain a semicolon. Only one after a space starts the marker.
    const [, url, marker] = /^@\s*(\S+)(?:\s+;\s*(.+))?$/.exec(rest) ?? [];
    return url ? { ...requirement, url, ...(marker && { marker }) } : undefined;
  }
  const split = rest.indexOf(";");
  const bounds = (split < 0 ? rest : rest.slice(0, split)).trim().replace(/^\((.*)\)$/, "$1");
  const marker = split < 0 ? "" : rest.slice(split + 1).trim();
  const specifiers = parseSpecifiers(bounds);
  return specifiers && { ...requirement, specifiers, ...(marker && { marker }) };
}

export function markerEnvironment({ python, machine }: PythonTarget): Record<string, string> {
  return {
    python_version: python.split(".").slice(0, 2).join("."),
    python_full_version: python,
    implementation_version: python,
    implementation_name: "cpython",
    platform_python_implementation: "CPython",
    platform_machine: machine,
    platform_system: "Linux",
    platform_release: "",
    platform_version: "",
    sys_platform: "linux",
    os_name: "posix",
  };
}

/** Evaluates a marker such as python_version < "3.11" and platform_machine == "aarch64". An unreadable
 * marker counts as true, so that a dependency is never dropped silently. */
export function matchesMarker(
  marker: string,
  environment: Record<string, string>,
  extra = "",
  strict = false,
): boolean {
  const matches = [
    ...marker.matchAll(/\s*(\(|\)|not\s+in\b|[<>=!~]{1,3}|"[^"]*"|'[^']*'|[a-z][a-z0-9_.]*)/gi),
  ];
  if (strict && matches.map((m) => m[0]).join("") !== marker)
    throw Error("Unsupported Python dependency marker.");
  const tokens = matches.map((m) => m[1]!);
  let at = 0;
  const values: Record<string, string> = { ...environment, extra: normalizeName(extra) };
  const operand = () => {
    const token = tokens[at++];
    if (token === undefined) throw Error();
    if (/^["']/.test(token)) return { text: token.slice(1, -1) };
    const name = token
      .replaceAll(".", "_")
      .replace(/^python_implementation$/, "platform_python_implementation");
    if (!Object.hasOwn(values, name) || (strict && name !== "extra" && !values[name])) throw Error();
    return { text: values[name]!, name };
  };
  const comparison = (): boolean => {
    if (tokens[at] === "(") {
      at++;
      const result = either();
      if (tokens[at++] !== ")") throw Error();
      return result;
    }
    const left = operand();
    const op = tokens[at++]?.replace(/\s+/g, " ").toLowerCase();
    const right = operand();
    if (op === "in" || op === "not in") return right.text.includes(left.text) === (op === "in");
    const variable = left.name ?? right.name;
    if (variable === "extra") {
      if (strict && op !== "==" && op !== "!=") throw Error();
      const equal = normalizeName(left.text) === normalizeName(right.text);
      return op === "!=" ? !equal : equal;
    }
    if (/version$/.test(variable ?? "") && variable !== "platform_version") {
      // The variable can stand on either side.
      const flipped = left.name ? op : op?.replace(/[<>]/, (sign) => (sign === "<" ? ">" : "<"));
      const value = parseVersion(left.name ? left.text : right.text);
      const bounds = parseSpecifiers(flipped + (left.name ? right.text : left.text));
      if (value && bounds) return satisfies(value, bounds);
    }
    switch (op) {
      case "==":
      case "===":
        return left.text === right.text;
      case "!=":
        return left.text !== right.text;
      case "<":
        return left.text < right.text;
      case "<=":
        return left.text <= right.text;
      case ">":
        return left.text > right.text;
      case ">=":
        return left.text >= right.text;
    }
    throw Error();
  };
  const chain = (word: "and" | "or", next: () => boolean) => {
    let result = next();
    while (tokens[at]?.toLowerCase() === word) {
      at++;
      const value = next();
      result = word === "and" ? result && value : result || value;
    }
    return result;
  };
  const both = () => chain("and", comparison);
  const either = (): boolean => chain("or", both);
  try {
    const result = either();
    if (at !== tokens.length) throw Error();
    return result;
  } catch {
    if (strict) throw Error("Unsupported Python dependency marker.");
    return true;
  }
}

/** The version in the name of a wheel or source archive. */
export function fileVersion(filename: string): PythonVersion | undefined {
  if (filename.endsWith(".whl")) return parseVersion(filename.split("-")[1]?.replaceAll("_", "-") ?? "");
  const base = /^(.+)\.(?:tar\.(?:gz|bz2|xz)|zip|tgz)$/.exec(filename)?.[1];
  const at = base?.search(/-(?=\d[^-]*(?:-\d+)?$)/) ?? -1;
  return at < 0 ? undefined : parseVersion(base!.slice(at + 1));
}

const legacy: Record<string, number> = { manylinux1: 5, manylinux2010: 12, manylinux2014: 17 };

/** The device runs regular CPython on Linux. Rank native interpreter/ABI pairs before generic
 * ones, and newer compatible manylinux baselines before older ones within each pair. The
 * platform-independent tags come last. Keep the two axes separate even for large version numbers. */
export function wheelPreference({ python, machine, glibc }: PythonTarget) {
  const minor = Number(python.split(".")[1]);
  const cp = "cp3" + minor;
  const platforms = new Map<string, number>();
  const add = (tag: string) => platforms.set(tag + "_" + machine, platforms.size);
  const minimum = machine === "x86_64" || machine === "i686" ? 5 : 17;
  if (glibc[0] === 2) {
    for (let level = glibc[1]; level >= minimum; level--) {
      add("manylinux_2_" + level);
      for (const [alias, baseline] of Object.entries(legacy)) if (level === baseline) add(alias);
    }
  }
  add("linux");

  const generic = ["py3" + minor + "-none", "py3-none"];
  for (let n = minor - 1; n >= 0; n--) generic.push("py3" + n + "-none");
  const native = [cp + "-" + cp, cp + "-abi3", cp + "-none"];
  for (let n = minor - 1; n >= 2; n--) native.push("cp3" + n + "-abi3");
  const pairs = new Map([...native, ...generic].map((pair, i) => [pair, i]));
  const portable = new Map(
    [cp + "-none", ...generic].map((pair, i) => [pair, pairs.size * platforms.size + i]),
  );

  return (filename: string) => {
    const [tags, abis, targets] = filename
      .slice(0, -4)
      .split("-")
      .slice(-3)
      .map((part) => part.split("."));
    let platform = Infinity;
    for (const t of targets!) platform = Math.min(platform, platforms.get(t) ?? Infinity);
    let best = Infinity;
    for (const tag of tags!)
      for (const abi of abis!) {
        const pair = tag + "-" + abi;
        const rank = pairs.get(pair);
        if (rank !== undefined) best = Math.min(best, rank * platforms.size + platform);
        if (targets!.includes("any")) best = Math.min(best, portable.get(pair) ?? Infinity);
      }
    return best;
  };
}

export function fitsTarget(filename: string, { python, machine, glibc }: PythonTarget) {
  const parts = filename.endsWith(".whl") ? filename.slice(0, -4).split("-") : [];
  if (parts.length < 5) return false;
  const [interpreters, abis, platforms] = parts.slice(-3).map((part) => part.split("."));
  const [major, minor] = python.split(".").map(Number) as [number, number];
  const current = "cp" + major + minor;
  const upTo = (tag: string, prefix: string) =>
    tag.startsWith(prefix + major) && (tag === prefix + major || Number(tag.slice(3)) <= minor);
  const usable = interpreters!.some((tag) =>
    abis!.some((abi) =>
      abi === "none"
        ? upTo(tag, "py") || tag === current
        : abi === "abi3"
          ? tag !== "cp" + major && upTo(tag, "cp")
          : abi === current && tag === current,
    ),
  );
  return (
    usable &&
    platforms!.some((platform) => {
      if (platform === "any" || platform === "linux_" + machine) return true;
      const m = /^(?:manylinux_(\d+)_(\d+)|(manylinux\w+?))_(.+)$/.exec(platform);
      if (!m || m[4] !== machine) return false;
      const needed = m[3] ? [2, legacy[m[3]] ?? Infinity] : [Number(m[1]), Number(m[2])];
      return needed[0] === glibc[0] && needed[1]! <= glibc[1];
    })
  );
}
