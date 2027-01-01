import {
  analyzeDependencies,
  isolationPlan,
  pythonMode,
  type DependencyAssessment,
  type EnvironmentRequest,
} from "./isolation.ts";

export type PythonEnvironmentPlan = {
  mode: "isolated" | "system-site" | "system" | "ros2";
  requirements: string[];
  blocked?: string;
};

/** As many bytes of a program as namesPython looks at. */
export const programHead = 128;
/** Whether the first line of a program names a plain Python 3, as colcon and setuptools write it. A line with
 * options of its own is left to the system, and so is one that goes on after these bytes. */
export const namesPython = (head: string) =>
  /^#![ \t]*(?:\/usr\/bin\/env[ \t]+|\/[^\s]*\/)python3?(?:\.\d+)?[ \t]*\r?\n/.test(
    head.length < programHead ? head + "\n" : head,
  );

/** Project v2 has one interpreter per environment, shared by all phases.
 * Keep unreviewed discovery hints and non-Python packages out of pip. */
export function planPythonEnvironment(
  request: EnvironmentRequest,
  workspace: readonly DependencyAssessment[] = analyzeDependencies([request]),
): PythonEnvironmentPlan {
  const { settings } = request;
  const owner = request.projectId + "/" + request.environment;
  const policy = isolationPlan(settings);
  const mode = pythonMode(request);
  const constraints = new Map<string, Set<string>>();
  for (const phase of ["build", "deploy", "run", "verify"] as const) {
    for (const item of settings.dependencies?.[phase] ?? []) {
      if (item.kind !== "python") continue;
      if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/.test(item.name))
        return { mode, requirements: [], blocked: "Invalid Python distribution name. Review jetanvil.yaml." };
      const name = item.name.toLowerCase().replace(/[-_.]+/g, "-");
      const terms = constraints.get(name) ?? new Set<string>();
      constraints.set(name, terms);
      if (item.version === undefined) continue;
      for (const clause of item.version.split(",")) {
        const match = /^\s*(==|>=|<=|>|<)\s*([0-9]+(?:\.[0-9]+)*)\s*$/.exec(clause);
        if (!match)
          return {
            mode,
            requirements: [],
            blocked: "Unsupported Python constraint for " + name + ". Use numeric ==, >=, <=, > or < bounds.",
          };
        terms.add(match[1]! + match[2]!);
      }
    }
  }
  const requirements = [...constraints].map(([name, terms]) => name + [...terms].sort().join(",")).sort();
  const plan = { mode, requirements };
  if (!requirements.length) return plan;
  const block = (blocked: string) => ({ ...plan, blocked });
  if (requirements.length > 128 || requirements.some((r) => r.length > 256))
    return block("Select up to 128 Python packages with at most 256 characters per requirement.");
  // APT and unrelated isolated environments have separate approval and conflict checks.
  const local = analyzeDependencies([request]).find(
    (row) => row.key.startsWith("python:") && (row.status === "Conflict" || row.status === "Blocked"),
  );
  if (local) return block(local.key + " · " + local.reason);
  const shared = workspace.find(
    (row) =>
      row.status === "Blocked" &&
      (row.key.startsWith("platform:") ||
        row.requirements.some((r) => r.kind === "python" && r.owner === owner && r.scope === "device")),
  );
  if (shared) return block(shared.key + " · " + shared.reason);
  if (policy.strategy !== "native") return block("Container Python environments require a separate runtime.");
  const interpreter = settings.isolation?.python?.interpreter;
  if (interpreter && interpreter !== "/usr/bin/python3" && interpreter !== "python3")
    return block("This runner supports /usr/bin/python3 only. Review the interpreter setting.");
  // Frozen and automatic deployments share a plan. The host verifies a matching lock before use.
  return plan;
}
