export type ArtifactRole = "model" | "application" | "engine";
export type Artifact = { role: ArtifactRole; size: number; sha256: string };
export type ArtifactPlan = {
  files: Artifact[];
  needed: ArtifactRole[];
  current: boolean;
  uploaded?: ArtifactRole[];
};

export const artifactMethods = [
  "artifact.status",
  "artifact.begin",
  "artifact.chunk",
  "artifact.commit",
  "artifact.abort",
] as const;
export const maxChunk = 256 * 1024;
export const maxFile = 8 * 1024 ** 3;
/** The Runner has already discarded its transaction on an RPC error. */
export class ArtifactRejected extends Error {}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function checkRoles(roles: unknown[]) {
  if (
    roles.length !== 2 ||
    !(
      (roles[0] === "model" && roles[1] === "application") ||
      (roles[0] === "application" && roles[1] === "engine")
    )
  )
    throw new Error("Expected model and application, or application and engine, in that order.");
}

/** Only role, byte count and digest may cross the wire. */
export function manifest(files: Artifact[]): Artifact[] {
  if (!Array.isArray(files)) throw new Error("Invalid artifact manifest.");
  checkRoles(files.map((file) => file?.role));
  return files.map(({ role, size, sha256 }) => {
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > maxFile ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new Error("Invalid artifact size or SHA-256.");
    return { role, size, sha256 };
  });
}

export function sameFiles(files: Artifact[], other: unknown) {
  return (
    Array.isArray(other) &&
    files.length === other.length &&
    files.every(({ role, size, sha256 }, i) => {
      const item = other[i];
      return record(item) && item.role === role && item.size === size && item.sha256 === sha256;
    })
  );
}

export function token(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value))
    throw new Error("Invalid artifact transaction token.");
  return value;
}

export function artifactResult(
  method: "artifact.status" | "artifact.begin" | "artifact.commit",
  files: Artifact[],
  value: unknown,
): ArtifactPlan & { token?: string } {
  if (!record(value) || !sameFiles(files, value.files))
    throw new Error("Unexpected SSH Runner artifact manifest.");
  const { needed, current } = value;
  // A valid delta is an ordered subset without duplicates.
  const roles = files.map((f) => f.role);
  const delta = roles.filter((role) => Array.isArray(needed) && needed.includes(role));
  const starts = method === "artifact.begin" && current === false;
  if (
    typeof current !== "boolean" ||
    !Array.isArray(needed) ||
    needed.length !== delta.length ||
    needed.some((role, i) => role !== delta[i]) ||
    (current && needed.length > 0) ||
    (method === "artifact.commit" && !current) ||
    (!starts && "token" in value)
  )
    throw new Error("Unexpected SSH Runner artifact state.");
  return { files, needed: delta, current, ...(starts ? { token: token(value.token) } : {}) };
}
