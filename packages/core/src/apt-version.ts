/** APT arguments are plain native package names. No actions, globs, archives or architecture suffixes. */
export function isAptPackageName(value: unknown): value is string {
  // The compiler package is literally g++. Keep arbitrary trailing APT actions disallowed.
  if (value === "g++") return true;
  return typeof value === "string" && /^[a-z0-9][a-z0-9+.-]{0,126}[a-z0-9.]$/.test(value);
}

// Only the first colon and the final hyphen are separators. A colon in the
// upstream version is unambiguous only when an explicit epoch precedes it.
function parts(version: string) {
  const colon = version.indexOf(":");
  const rest = version.slice(colon + 1);
  const dash = rest.lastIndexOf("-");
  return {
    epoch: colon < 0 ? "0" : version.slice(0, colon),
    upstream: dash < 0 ? rest : rest.slice(0, dash),
    revision: dash < 0 ? "0" : rest.slice(dash + 1),
  };
}

export function isDebianVersion(value: unknown): value is string {
  if (typeof value !== "string" || !value.length || value.length > 128) return false;
  const { epoch, upstream, revision } = parts(value);
  return (
    /^[0-9]+$/.test(epoch) &&
    Number(epoch) <= 2147483647 &&
    /^[0-9][a-zA-Z0-9.+:~-]*$/.test(upstream) &&
    /^[a-zA-Z0-9.+~]+$/.test(revision)
  );
}

function digit(value: string | undefined) {
  return value !== undefined && value >= "0" && value <= "9";
}

// Tilde comes before even the end of a component. Letters precede punctuation.
function order(value: string | undefined) {
  if (value === "~") return -1;
  if (!value || digit(value)) return 0;
  return value.charCodeAt(0) + (/[a-zA-Z]/.test(value) ? 0 : 256);
}

function comparePart(a: string, b: string) {
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    while ((i < a.length && !digit(a[i])) || (j < b.length && !digit(b[j]))) {
      const difference = order(a[i]) - order(b[j]);
      if (difference) return Math.sign(difference);
      i++;
      j++;
    }
    // Compare decimal runs without converting potentially long runs to JS numbers.
    while (a[i] === "0") i++;
    while (b[j] === "0") j++;
    const startA = i,
      startB = j;
    while (digit(a[i])) i++;
    while (digit(b[j])) j++;
    const length = i - startA - (j - startB);
    if (length) return Math.sign(length);
    const x = a.slice(startA, i),
      y = b.slice(startB, j);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Compare Project v2 declarations before connecting. The target's APT still selects the candidate. */
export function compareDebianVersions(a: string, b: string): number {
  if (!isDebianVersion(a) || !isDebianVersion(b)) throw Error("Invalid Debian version.");
  const x = parts(a),
    y = parts(b);
  return (
    Math.sign(Number(x.epoch) - Number(y.epoch)) ||
    comparePart(x.upstream, y.upstream) ||
    comparePart(x.revision, y.revision)
  );
}

/** Accept common YAML spellings but only emit explicit Debian relationship operators. */
export function parseAptConstraints(version?: string): string[] | undefined {
  if (version === undefined) return [];
  if (typeof version !== "string" || version.length > 1024) return;
  const constraints = new Set<string>();
  for (const clause of version.split(",")) {
    const match = /^ *(<=|>=|<<|>>|==|=|<|>)? *([0-9][a-zA-Z0-9.+:~-]*) *$/.exec(clause);
    if (!match || !isDebianVersion(match[2])) return;
    const op = match[1] ?? "=";
    const normalized = op === "==" ? "=" : op === "<" || op === ">" ? op + op : op;
    constraints.add(normalized + match[2]);
    if (constraints.size > 32) return;
  }
  return [...constraints].sort();
}

type Bound = { version: string; strict: boolean };
/** Nonempty intersection of normalized constraints. Package availability is checked separately. */
export function aptConstraintsCompatible(constraints: readonly string[]): boolean {
  let low: Bound | undefined, high: Bound | undefined;
  for (const clause of constraints) {
    const match = /^(<=|>=|<<|>>|=)(.+)$/.exec(clause);
    if (!match || !isDebianVersion(match[2])) return false;
    const op = match[1]!;
    const bound = { version: match[2], strict: op === "<<" || op === ">>" };
    if (op[0] !== "<") {
      const diff = low && compareDebianVersions(bound.version, low.version);
      if (diff === undefined || diff > 0 || (!diff && bound.strict)) low = bound;
    }
    if (op[0] !== ">") {
      const diff = high && compareDebianVersions(bound.version, high.version);
      if (diff === undefined || diff < 0 || (!diff && bound.strict)) high = bound;
    }
  }
  if (!low || !high) return true;
  const result = compareDebianVersions(low.version, high.version);
  return result < 0 || (result === 0 && !low.strict && !high.strict);
}
