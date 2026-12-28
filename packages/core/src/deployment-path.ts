/** Shared lexical rules for the directory picker and SSH client. The Runner verifies ownership on disk. */
const systemDirectories = new Set(
  "bin boot dev etc lib lib32 lib64 libx32 proc root run sbin snap sys usr var".split(" "),
);

export function checkDeploymentDirectory(path: string, managed?: { projectId: string; environment: string }) {
  if (
    typeof path !== "string" ||
    !path ||
    !path.isWellFormed() ||
    path.trim() !== path ||
    [...path].length > 1024 ||
    /[:\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)
  )
    throw Error("Invalid deployment directory.");
  const absolute = path.startsWith("/");
  const components = path.replace(/^\//, "").split("/");
  if (absolute && (components.length < 2 || systemDirectories.has(components[0]!)))
    throw Error("Choose a dedicated directory outside system paths.");
  const prefix = managed && [".jetanvil", "projects", managed.projectId, managed.environment];
  const underManaged = !absolute && prefix?.every((part, i) => components[i] === part);
  if (
    components.length > 64 ||
    components[0]!.startsWith("~") ||
    components.some(
      (p, i) => !p || Buffer.byteLength(p) > 255 || (p.startsWith(".") && !(i === 0 && underManaged)),
    )
  )
    throw Error(
      "Use a dedicated directory without hidden components, ~, or traversal. Relative paths start at the SSH home.",
    );
}
